package service

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/google/uuid"
)

// GroupMessageInput defines parameters for appending a structured message into a Requirement group room.
type GroupMessageInput struct {
	RequirementUID string
	RunUID         string
	StageUID       string
	NodeKey        string
	MsgKind        string // text | stage_event | gate_card | system
	SenderType     string // user | agent | system
	SenderName     string
	RoleKey        string
	BotUID         string
	ExecutorKind   string
	Content        string
	Meta           map[string]any
}

// PostGroupMessageInput is sent when a human posts a message (optionally @mentioning a BotAgent) in the requirement group.
type PostGroupMessageInput struct {
	RequirementUID string
	SenderName     string
	Content        string
	MentionBotUID  string
	DryRun         bool
}

// PostGroupMessageResult returns the persisted user message and optional immediate @Bot reply.
type PostGroupMessageResult struct {
	UserMessage  domain.RequirementMessage  `json:"userMessage"`
	AgentMessage *domain.RequirementMessage `json:"agentMessage,omitempty"`
}

func (s *WorkflowService) AppendGroupMessage(in GroupMessageInput) (*domain.RequirementMessage, error) {
	if strings.TrimSpace(in.RequirementUID) == "" || strings.TrimSpace(in.Content) == "" {
		return nil, fmt.Errorf("requirementUid and content are required")
	}
	metaJSON := ""
	if len(in.Meta) > 0 {
		if b, err := json.Marshal(in.Meta); err == nil {
			metaJSON = string(b)
		}
	}
	msg := domain.RequirementMessage{
		UID:            "gmsg_" + uuid.NewString()[:8],
		RequirementUID: in.RequirementUID,
		RunUID:         in.RunUID,
		StageUID:       in.StageUID,
		NodeKey:        in.NodeKey,
		MsgKind:        fallback(strings.TrimSpace(in.MsgKind), "text"),
		SenderType:     fallback(strings.TrimSpace(in.SenderType), "system"),
		SenderName:     fallback(strings.TrimSpace(in.SenderName), "系统"),
		RoleKey:        strings.TrimSpace(in.RoleKey),
		BotUID:         strings.TrimSpace(in.BotUID),
		ExecutorKind:   strings.TrimSpace(in.ExecutorKind),
		Content:        in.Content,
		MetaJSON:       metaJSON,
	}
	if err := s.db.Create(&msg).Error; err != nil {
		return nil, err
	}
	if in.RunUID != "" {
		s.broker.Publish(in.RunUID, RunEvent{
			StageUID: in.StageUID,
			NodeKey:  in.NodeKey,
			Type:     "group_message",
			Content:  in.Content,
			Meta: map[string]any{
				"messageUid": msg.UID,
				"msgKind":    msg.MsgKind,
				"senderType": msg.SenderType,
				"senderName": msg.SenderName,
				"botUid":     msg.BotUID,
			},
		})
	}
	return &msg, nil
}

func (s *WorkflowService) ListGroupMessages(reqUID string) ([]domain.RequirementMessage, error) {
	var list []domain.RequirementMessage
	if err := s.db.Where("requirement_uid = ?", reqUID).Order("id ASC").Find(&list).Error; err != nil {
		return nil, err
	}
	return list, nil
}

// PostGroupMessage persists a user message in the requirement group chat and, when a bot is @mentioned,
// invokes that bot synchronously (kept for non-streaming callers/tests).
func (s *WorkflowService) PostGroupMessage(ctx context.Context, in PostGroupMessageInput) (*PostGroupMessageResult, error) {
	return s.PostGroupMessageStream(ctx, in, nil)
}

// PostGroupMessageStream persists a user message and streams real-time agent status, thinking,
// tool/MCP invocations, and text deltas through onEvent before persisting the structured Agent card.
func (s *WorkflowService) PostGroupMessageStream(
	ctx context.Context,
	in PostGroupMessageInput,
	onEvent func(eventType string, payload any),
) (*PostGroupMessageResult, error) {
	emit := func(eventType string, payload any) {
		if onEvent != nil {
			onEvent(eventType, payload)
		}
	}

	content := strings.TrimSpace(in.Content)
	if content == "" {
		return nil, fmt.Errorf("message content is required")
	}
	var req domain.Requirement
	if err := s.db.Where("uid = ?", in.RequirementUID).First(&req).Error; err != nil {
		return nil, fmt.Errorf("requirement not found")
	}

	var latestRun domain.WorkflowRun
	_ = s.db.Where("requirement_uid = ?", req.UID).Order("id DESC").First(&latestRun).Error

	targetBot := s.resolveMentionedBot(in.MentionBotUID, content)
	userMeta := map[string]any{}
	if targetBot != nil {
		userMeta["mentionBotUid"] = targetBot.UID
		userMeta["mentionBotName"] = targetBot.Name
	}

	userMsg, err := s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         latestRun.UID,
		MsgKind:        "text",
		SenderType:     "user",
		SenderName:     fallback(strings.TrimSpace(in.SenderName), "你"),
		Content:        content,
		Meta:           userMeta,
	})
	if err != nil {
		return nil, err
	}
	emit("user_message", userMsg)

	res := &PostGroupMessageResult{UserMessage: *userMsg}
	if targetBot == nil {
		emit("done", res)
		return res, nil
	}

	emit("agent_start", map[string]any{
		"botUid":       targetBot.UID,
		"botName":      targetBot.Name,
		"roleKey":      targetBot.RoleKey,
		"executorKind": string(targetBot.ExecutorKind),
		"provider":     targetBot.Provider,
		"model":        targetBot.Model,
	})

	// Build rich group-aware prompt for the mentioned BotAgent.
	prompt := s.buildGroupMentionPrompt(&req, &latestRun, targetBot, content)
	useDryRun := in.DryRun
	execImpl, resolveErr := s.registry.Resolve(targetBot.ExecutorKind, useDryRun)
	if resolveErr != nil {
		agentMsg, _ := s.AppendGroupMessage(GroupMessageInput{
			RequirementUID: req.UID,
			RunUID:         latestRun.UID,
			MsgKind:        "text",
			SenderType:     "agent",
			SenderName:     targetBot.Name,
			RoleKey:        targetBot.RoleKey,
			BotUID:         targetBot.UID,
			ExecutorKind:   string(targetBot.ExecutorKind),
			Content:        fmt.Sprintf("执行器不可用：%v", resolveErr),
			Meta:           map[string]any{"status": "FAILED"},
		})
		res.AgentMessage = agentMsg
		emit("done", res)
		return res, nil
	}

	env := map[string]string{
		"FLOWDECK_OWNER_USER": fallback(req.Assignee, in.SenderName),
	}
	if targetBot.RunnerTag != "" {
		env["FLOWDECK_TARGET_RUNNER_TAG"] = targetBot.RunnerTag
	}
	workDir := fallback(latestRun.WorktreePath, fallback(latestRun.RepoPath, req.RepoPath))

	mcpConfigPath := s.writeBotMCPConfig(targetBot)
	if mcpConfigPath != "" {
		defer os.Remove(mcpConfigPath)
	}

	execReq := executor.ExecutionRequest{
		RunUID:        latestRun.UID,
		NodeKey:       "group_mention",
		NodeName:      "群聊 @对话 — " + targetBot.Name,
		Prompt:        prompt,
		SystemPrompt:  composeBotSystemPrompt(s.db, targetBot),
		WorkDir:       workDir,
		Provider:      targetBot.Provider,
		Model:         targetBot.Model,
		BaseURL:       targetBot.BaseURL,
		APIKeyEnv:     targetBot.APIKeyEnv,
		MCPConfigPath: mcpConfigPath,
		DryRun:        useDryRun,
		Attempt:       1,
		Env:           env,
	}

	var textBuf strings.Builder
	var promptTokens, completionTokens int
	trace := NewTraceCollector()
	start := time.Now()
	execErr := execImpl.Execute(ctx, execReq, func(ev executor.StreamEvent) {
		trace.Observe(ev)
		switch ev.Type {
		case "text":
			textBuf.WriteString(ev.Content)
			emit("text", map[string]any{"delta": ev.Content})
		case "thinking":
			if !strings.HasPrefix(ev.Content, "[stderr]") {
				emit("thinking", map[string]any{"delta": ev.Content})
			}
		case "tool_call":
			if internal, ok := ev.Meta["internal"].(bool); ok && internal {
				return
			}
			emit("tool_call", map[string]any{
				"id":      ev.Meta["id"],
				"kind":    ev.Meta["kind"],
				"server":  ev.Meta["server"],
				"name":    ev.Meta["tool"],
				"summary": ev.Meta["summary"],
				"status":  ev.Meta["status"],
				"content": ev.Content,
			})
		case "tool_result":
			emit("tool_result", map[string]any{
				"id":      ev.Meta["id"],
				"status":  ev.Meta["status"],
				"isError": ev.Meta["isError"],
				"output":  ev.Content,
			})
		case "usage":
			if pt, ok := ev.Meta["promptTokens"].(int); ok {
				promptTokens = pt
			}
			if ct, ok := ev.Meta["completionTokens"].(int); ok {
				completionTokens = ct
			}
			emit("usage", map[string]any{
				"promptTokens":     promptTokens,
				"completionTokens": completionTokens,
			})
		}
	})
	durMs := time.Since(start).Milliseconds()
	toolSteps, thinkingText := trace.Finalize(execErr != nil)

	replyText := strings.TrimSpace(textBuf.String())
	status := "DONE"
	if execErr != nil {
		status = "FAILED"
		if replyText == "" {
			replyText = fmt.Sprintf("执行失败：%v", execErr)
		} else {
			replyText += fmt.Sprintf("\n\n（执行出错：%v）", execErr)
		}
	}
	if replyText == "" {
		replyText = "已收到，已完成处理。"
	}

	agentMsg, err := s.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		RunUID:         latestRun.UID,
		MsgKind:        "text",
		SenderType:     "agent",
		SenderName:     targetBot.Name,
		RoleKey:        targetBot.RoleKey,
		BotUID:         targetBot.UID,
		ExecutorKind:   string(targetBot.ExecutorKind),
		Content:        replyText,
		Meta: map[string]any{
			"status":           status,
			"durationMs":       durMs,
			"promptTokens":     promptTokens,
			"completionTokens": completionTokens,
			"model":            targetBot.Model,
			"provider":         targetBot.Provider,
			"toolSteps":        toolSteps,
			"thinking":         thinkingText,
		},
	})
	if err != nil {
		return res, err
	}
	res.AgentMessage = agentMsg
	emit("done", res)
	return res, nil
}

func (s *WorkflowService) resolveMentionedBot(explicitUID, content string) *domain.BotAgent {
	explicitUID = strings.TrimSpace(explicitUID)
	if explicitUID != "" {
		var bot domain.BotAgent
		if s.db.Where("uid = ?", explicitUID).First(&bot).Error == nil {
			return &bot
		}
	}
	lower := strings.ToLower(content)
	if !strings.Contains(lower, "@") {
		return nil
	}
	var bots []domain.BotAgent
	_ = s.db.Where("enabled = ?", true).Order("id ASC").Find(&bots).Error
	for i := range bots {
		b := &bots[i]
		if b.RoleKey != "" && strings.Contains(lower, "@"+strings.ToLower(b.RoleKey)) {
			return b
		}
		if b.Name != "" && strings.Contains(lower, "@"+strings.ToLower(b.Name)) {
			return b
		}
	}
	return nil
}

func (s *WorkflowService) buildGroupMentionPrompt(req *domain.Requirement, run *domain.WorkflowRun, bot *domain.BotAgent, latestMsg string) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("# 需求群聊室 [%s] %s\n", req.Code, req.Title))
	if req.Description != "" {
		b.WriteString(req.Description + "\n")
	}
	if req.ProjectUID != "" {
		var proj domain.Project
		if s.db.Where("uid = ?", req.ProjectUID).First(&proj).Error == nil {
			b.WriteString(fmt.Sprintf("\n所属项目: %s (%s)\n", proj.Name, proj.Code))
			if strings.TrimSpace(proj.ProjectRules) != "" {
				b.WriteString("## 项目规范\n" + proj.ProjectRules + "\n")
			}
		}
	}
	if run != nil && run.ID != 0 {
		b.WriteString(fmt.Sprintf("\n当前流水线状态: %s (当前阶段: %s, 分支: %s)\n", run.Status, fallback(run.CurrentNodeKey, "-"), fallback(run.BranchName, "-")))
	}

	var recent []domain.RequirementMessage
	_ = s.db.Where("requirement_uid = ?", req.UID).Order("id DESC").Limit(12).Find(&recent).Error
	if len(recent) > 1 {
		b.WriteString("\n## 最近群聊上下文\n")
		for i := len(recent) - 1; i >= 0; i-- {
			m := recent[i]
			body := m.Content
			if len(body) > 600 {
				body = body[:600] + "…"
			}
			b.WriteString(fmt.Sprintf("- [%s] %s: %s\n", m.SenderType, m.SenderName, body))
		}
	}

	b.WriteString(fmt.Sprintf("\n## 用户在群里 @你 (%s / %s) 的最新消息\n%s\n", bot.Name, bot.RoleKey, latestMsg))
	return b.String()
}
