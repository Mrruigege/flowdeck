package service

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ChatService provides interactive multi-turn streaming AI Chat sessions bound to any BotAgent.
type ChatService struct {
	db       *gorm.DB
	registry *executor.Registry
}

func NewChatService(db *gorm.DB, reg *executor.Registry) *ChatService {
	if reg == nil {
		reg = executor.NewRegistry()
	}
	return &ChatService{db: db, registry: reg}
}

func (c *ChatService) CreateSession(userUID, botUID, projectUID, title string, scope domain.Scope) (*domain.ChatSession, error) {
	var bot domain.BotAgent
	if strings.TrimSpace(botUID) != "" {
		if err := c.db.Where("uid = ?", botUID).First(&bot).Error; err != nil {
			return nil, fmt.Errorf("bot not found")
		}
	} else {
		if err := c.db.Where("enabled = ?", true).Order("id ASC").First(&bot).Error; err != nil {
			return nil, fmt.Errorf("no enabled bot available")
		}
	}
	if scope != domain.ScopeTeam {
		scope = domain.ScopePersonal
	}
	spaceUID := "spc_personal_default"
	if scope == domain.ScopeTeam {
		spaceUID = "spc_team_default"
	}
	sess := domain.ChatSession{
		UID:        "cht_" + uuid.NewString()[:8],
		SpaceUID:   spaceUID,
		Scope:      scope,
		UserUID:    userUID,
		BotUID:     bot.UID,
		BotName:    bot.Name,
		ProjectUID: strings.TrimSpace(projectUID),
		Title:      fallback(strings.TrimSpace(title), "新对话 — "+bot.Name),
	}
	if err := c.db.Create(&sess).Error; err != nil {
		return nil, err
	}
	return &sess, nil
}

func (c *ChatService) ListSessions() ([]domain.ChatSession, error) {
	var list []domain.ChatSession
	err := c.db.Order("COALESCE(last_message_at, created_at) DESC, id DESC").Find(&list).Error
	return list, err
}

func (c *ChatService) ListMessages(sessionUID string) ([]domain.ChatMessage, error) {
	var list []domain.ChatMessage
	err := c.db.Where("session_uid = ?", sessionUID).Order("id ASC").Find(&list).Error
	return list, err
}

func (c *ChatService) DeleteSession(sessionUID string) error {
	return c.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("session_uid = ?", sessionUID).Delete(&domain.ChatMessage{}).Error; err != nil {
			return err
		}
		return tx.Where("uid = ?", sessionUID).Delete(&domain.ChatSession{}).Error
	})
}

func (c *ChatService) SendMessage(
	ctx context.Context,
	sessionUID, content string,
	dryRun bool,
	emit func(executor.StreamEvent),
) (*domain.ChatMessage, error) {
	content = strings.TrimSpace(content)
	if content == "" {
		return nil, fmt.Errorf("message content is required")
	}
	var sess domain.ChatSession
	if err := c.db.Where("uid = ?", sessionUID).First(&sess).Error; err != nil {
		return nil, fmt.Errorf("chat session not found")
	}
	var bot domain.BotAgent
	if err := c.db.Where("uid = ?", sess.BotUID).First(&bot).Error; err != nil {
		return nil, fmt.Errorf("bound bot not found")
	}

	userMsg := domain.ChatMessage{
		UID:        "msg_" + uuid.NewString()[:8],
		SessionUID: sess.UID,
		Role:       "user",
		Content:    content,
		Status:     "DONE",
	}
	if err := c.db.Create(&userMsg).Error; err != nil {
		return nil, err
	}

	// Auto-title session on first user prompt
	if sess.MessageCount == 0 {
		shortTitle := content
		runes := []rune(shortTitle)
		if len(runes) > 36 {
			shortTitle = string(runes[:36]) + "…"
		}
		_ = c.db.Model(&sess).Update("title", shortTitle).Error
	}

	// Build conversation history + project rules + skills
	var history []domain.ChatMessage
	_ = c.db.Where("session_uid = ?", sess.UID).Order("id ASC").Find(&history).Error

	var promptBuf strings.Builder
	var workDir string
	if sess.ProjectUID != "" {
		var proj domain.Project
		if c.db.Where("uid = ?", sess.ProjectUID).First(&proj).Error == nil {
			workDir = proj.RepoPath
			if proj.ProjectRules != "" {
				promptBuf.WriteString("## 项目规范 (" + proj.Name + ")\n" + proj.ProjectRules + "\n\n")
			}
		}
	}

	if len(history) > 1 {
		promptBuf.WriteString("## 近期对话上下文\n")
		startIdx := 0
		if len(history) > 12 {
			startIdx = len(history) - 12
		}
		for _, m := range history[startIdx : len(history)-1] {
			promptBuf.WriteString(fmt.Sprintf("[%s]: %s\n", m.Role, m.Content))
		}
		promptBuf.WriteString("\n")
	}
	promptBuf.WriteString("## 当前提问\n" + content)

	sysPrompt := composeBotSystemPrompt(c.db, &bot)
	execImpl, err := c.registry.Resolve(bot.ExecutorKind, dryRun)
	if err != nil {
		return nil, err
	}

	var textBuf strings.Builder
	var toolEvents []executor.StreamEvent
	var promptTokens, completionTokens int
	start := time.Now()

	execErr := execImpl.Execute(ctx, executor.ExecutionRequest{
		RunUID:       sess.UID,
		NodeKey:      "chat",
		NodeName:     bot.Name,
		Prompt:       promptBuf.String(),
		WorkDir:      workDir,
		SystemPrompt: sysPrompt,
		Provider:     bot.Provider,
		Model:        bot.Model,
		BaseURL:      bot.BaseURL,
		APIKeyEnv:    bot.APIKeyEnv,
		DryRun:       dryRun,
	}, func(ev executor.StreamEvent) {
		switch ev.Type {
		case "text":
			textBuf.WriteString(ev.Content)
		case "thinking", "tool_call":
			toolEvents = append(toolEvents, ev)
		case "usage":
			if pt, ok := ev.Meta["promptTokens"].(int); ok {
				promptTokens = pt
			}
			if ct, ok := ev.Meta["completionTokens"].(int); ok {
				completionTokens = ct
			}
		}
		if emit != nil {
			emit(ev)
		}
	})

	elapsed := time.Since(start).Milliseconds()
	toolJSON, _ := json.Marshal(toolEvents)
	status := "DONE"
	errMsg := ""
	replyText := strings.TrimSpace(textBuf.String())
	if execErr != nil {
		status = "FAILED"
		errMsg = execErr.Error()
		if replyText == "" {
			replyText = "执行失败：" + errMsg
		}
	}

	assistantMsg := domain.ChatMessage{
		UID:              "msg_" + uuid.NewString()[:8],
		SessionUID:       sess.UID,
		Role:             "assistant",
		Content:          replyText,
		ToolEventsJSON:   string(toolJSON),
		ElapsedMs:        elapsed,
		PromptTokens:     promptTokens,
		CompletionTokens: completionTokens,
		ModelName:        fallback(bot.Model, bot.Provider),
		Status:           status,
		ErrorMessage:     errMsg,
	}
	_ = c.db.Create(&assistantMsg).Error
	now := time.Now().UTC()
	_ = c.db.Model(&sess).Updates(map[string]any{
		"message_count":   gorm.Expr("message_count + ?", 2),
		"last_message_at": &now,
	}).Error

	return &assistantMsg, execErr
}

// composeBotSystemPrompt merges bot.SystemPrompt with any mounted Skills' Markdown content.
func composeBotSystemPrompt(db *gorm.DB, bot *domain.BotAgent) string {
	if bot == nil {
		return ""
	}
	var b strings.Builder
	if strings.TrimSpace(bot.SystemPrompt) != "" {
		b.WriteString(strings.TrimSpace(bot.SystemPrompt))
	}
	if strings.TrimSpace(bot.SkillUIDsCSV) != "" {
		uids := make([]string, 0)
		for _, part := range strings.Split(bot.SkillUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uids = append(uids, u)
			}
		}
		if len(uids) > 0 {
			var skills []domain.SkillDefinition
			_ = db.Where("uid IN ? AND enabled = ?", uids, true).Find(&skills).Error
			for _, sk := range skills {
				b.WriteString("\n\n## Mounted Skill: " + sk.Name + "\n")
				b.WriteString(sk.ContentMd)
			}
		}
	}
	return b.String()
}
