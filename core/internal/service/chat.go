package service

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ActiveChatStream describes an in-flight background Agent chat response for tab-switch recovery.
type ActiveChatStream struct {
	StreamID   string    `json:"streamId"`
	SessionUID string    `json:"sessionUid"`
	BotUID     string    `json:"botUid"`
	BotName    string    `json:"botName"`
	RoleKey    string    `json:"roleKey,omitempty"`
	StartedAt  time.Time `json:"startedAt"`
}

// AsyncChatMessageResult returns immediately after saving the user message and launching streaming execution.
type AsyncChatMessageResult struct {
	UserMessage domain.ChatMessage  `json:"userMessage"`
	Session     domain.ChatSession  `json:"session"`
	StreamID    string              `json:"streamId"`
	BotName     string              `json:"botName"`
	RoleKey     string              `json:"roleKey,omitempty"`
}

// ChatService provides interactive multi-turn persistent AI Chat sessions bound to any BotAgent.
type ChatService struct {
	db                 *gorm.DB
	registry           *executor.Registry
	broker             *EventBroker
	localGatewayRPCURL string

	bgWG      sync.WaitGroup
	activeMu  sync.RWMutex
	activeMap map[string]*ActiveChatStream
}

func NewChatService(db *gorm.DB, reg *executor.Registry) *ChatService {
	if reg == nil {
		reg = executor.NewRegistry()
	}
	return &ChatService{
		db:                 db,
		registry:           reg,
		broker:             NewEventBroker(),
		localGatewayRPCURL: mcp.ResolveLocalGatewayRPCURL(os.Getenv("FLOWDECK_ADDR")),
		activeMap:          make(map[string]*ActiveChatStream),
	}
}

func (c *ChatService) SetLocalGatewayRPCURL(rpcURL string) {
	if strings.TrimSpace(rpcURL) != "" {
		c.localGatewayRPCURL = strings.TrimSpace(rpcURL)
	}
}

func (c *ChatService) Broker() *EventBroker {
	return c.broker
}

func (c *ChatService) GetActiveStream(sessionUID string) *ActiveChatStream {
	c.activeMu.RLock()
	defer c.activeMu.RUnlock()
	cur := c.activeMap[strings.TrimSpace(sessionUID)]
	if cur == nil {
		return nil
	}
	cp := *cur
	return &cp
}

func (c *ChatService) setActiveStream(sessionUID string, info *ActiveChatStream) {
	c.activeMu.Lock()
	defer c.activeMu.Unlock()
	if c.activeMap == nil {
		c.activeMap = make(map[string]*ActiveChatStream)
	}
	c.activeMap[strings.TrimSpace(sessionUID)] = info
}

func (c *ChatService) clearActiveStream(sessionUID, streamID string) {
	c.activeMu.Lock()
	defer c.activeMu.Unlock()
	if cur, ok := c.activeMap[strings.TrimSpace(sessionUID)]; ok && cur.StreamID == streamID {
		delete(c.activeMap, strings.TrimSpace(sessionUID))
	}
}

func (c *ChatService) writeBotMCPConfig(bot *domain.BotAgent) string {
	if bot == nil {
		return ""
	}
	var servers []domain.MCPServer
	if strings.TrimSpace(bot.MCPServerUIDsCSV) != "" {
		var uids []string
		for _, part := range strings.Split(bot.MCPServerUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uids = append(uids, u)
			}
		}
		if len(uids) > 0 {
			_ = c.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&servers).Error
		}
	}
	var httpTools []domain.MCPTool
	if strings.TrimSpace(bot.MCPToolUIDsCSV) != "" {
		var uids []string
		for _, part := range strings.Split(bot.MCPToolUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uids = append(uids, u)
			}
		}
		if len(uids) > 0 {
			_ = c.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&httpTools).Error
		}
	}
	if len(servers) == 0 && len(httpTools) == 0 {
		return ""
	}
	cfgPath, err := mcp.WriteTempBotMCPConfig(servers, c.localGatewayRPCURL, httpTools)
	if err != nil {
		return ""
	}
	return cfgPath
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

func (c *ChatService) UpdateSession(sessionUID string, title *string, projectUID *string) (*domain.ChatSession, error) {
	var sess domain.ChatSession
	if err := c.db.Where("uid = ?", sessionUID).First(&sess).Error; err != nil {
		return nil, fmt.Errorf("chat session not found")
	}
	updates := map[string]any{}
	if title != nil && strings.TrimSpace(*title) != "" {
		updates["title"] = strings.TrimSpace(*title)
	}
	if projectUID != nil {
		nextProj := strings.TrimSpace(*projectUID)
		if nextProj != sess.ProjectUID {
			updates["project_uid"] = nextProj
			// Directory changed -> reset native CLI session so next turn starts cleanly in the new repo.
			updates["native_session_id"] = ""
			updates["native_session_provider"] = ""
			updates["native_session_work_dir"] = ""
		}
	}
	if len(updates) > 0 {
		if err := c.db.Model(&sess).Updates(updates).Error; err != nil {
			return nil, err
		}
		_ = c.db.Where("uid = ?", sessionUID).First(&sess).Error
	}
	return &sess, nil
}

// ResetNativeSession clears the cached native CLI session ID so the next turn starts a fresh CLI session
// while retaining FlowDeck's visible chat history.
func (c *ChatService) ResetNativeSession(sessionUID string) (*domain.ChatSession, error) {
	var sess domain.ChatSession
	if err := c.db.Where("uid = ?", sessionUID).First(&sess).Error; err != nil {
		return nil, fmt.Errorf("chat session not found")
	}
	updates := map[string]any{
		"native_session_id":       "",
		"native_session_provider": "",
		"native_session_work_dir": "",
	}
	if err := c.db.Model(&sess).Updates(updates).Error; err != nil {
		return nil, err
	}
	sess.NativeSessionID = ""
	sess.NativeSessionProvider = ""
	sess.NativeSessionWorkDir = ""
	return &sess, nil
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
	return c.SendMessageWithAttachments(ctx, sessionUID, content, nil, dryRun, emit)
}

func (c *ChatService) SendMessageWithAttachments(
	ctx context.Context,
	sessionUID, content string,
	attachments []executor.AttachmentRef,
	dryRun bool,
	emit func(executor.StreamEvent),
) (*domain.ChatMessage, error) {
	content = strings.TrimSpace(content)
	if content == "" && len(attachments) == 0 {
		return nil, fmt.Errorf("message content is required")
	}
	if content == "" {
		content = "请查看并分析附加的文件/图片。"
	}
	var sess domain.ChatSession
	if err := c.db.Where("uid = ?", sessionUID).First(&sess).Error; err != nil {
		return nil, fmt.Errorf("chat session not found")
	}
	var bot domain.BotAgent
	if err := c.db.Where("uid = ?", sess.BotUID).First(&bot).Error; err != nil {
		return nil, fmt.Errorf("bound bot not found")
	}

	if _, err := c.createUserMessageAndAutoTitle(&sess, content, attachments); err != nil {
		return nil, err
	}
	return c.executeAssistantTurn(ctx, &sess, &bot, content, attachments, dryRun, emit, nil)
}

// StartMessageAsync persists the user message immediately and launches the Bot response
// in the background publishing structured SSE events to EventBroker for native EventSource streaming.
func (c *ChatService) StartMessageAsync(sessionUID, content string, dryRun bool) (*AsyncChatMessageResult, error) {
	return c.StartMessageAsyncWithAttachments(sessionUID, content, nil, dryRun)
}

func (c *ChatService) StartMessageAsyncWithAttachments(sessionUID, content string, attachments []executor.AttachmentRef, dryRun bool) (*AsyncChatMessageResult, error) {
	content = strings.TrimSpace(content)
	if content == "" && len(attachments) == 0 {
		return nil, fmt.Errorf("message content is required")
	}
	if content == "" {
		content = "请查看并分析附加的文件/图片。"
	}
	var sess domain.ChatSession
	if err := c.db.Where("uid = ?", sessionUID).First(&sess).Error; err != nil {
		return nil, fmt.Errorf("chat session not found")
	}
	var bot domain.BotAgent
	if err := c.db.Where("uid = ?", sess.BotUID).First(&bot).Error; err != nil {
		return nil, fmt.Errorf("bound bot not found")
	}

	userMsg, err := c.createUserMessageAndAutoTitle(&sess, content, attachments)
	if err != nil {
		return nil, err
	}

	streamID := "cstr_" + uuid.NewString()[:10]
	publishEvent := func(eventType string, payload any) {
		meta, _ := payload.(map[string]any)
		if meta == nil && payload != nil {
			if raw, mErr := json.Marshal(payload); mErr == nil {
				_ = json.Unmarshal(raw, &meta)
			}
		}
		c.broker.Publish(streamID, RunEvent{
			Type: eventType,
			Meta: meta,
		})
	}

	publishEvent("agent_start", map[string]any{
		"botUid":       bot.UID,
		"botName":      bot.Name,
		"roleKey":      bot.RoleKey,
		"executorKind": string(bot.ExecutorKind),
		"provider":     bot.Provider,
		"model":        bot.Model,
	})

	c.setActiveStream(sess.UID, &ActiveChatStream{
		StreamID:   streamID,
		SessionUID: sess.UID,
		BotUID:     bot.UID,
		BotName:    bot.Name,
		RoleKey:    bot.RoleKey,
		StartedAt:  time.Now().UTC(),
	})

	sessCopy := sess
	botCopy := bot
	userMsgCopy := *userMsg
	attCopy := append([]executor.AttachmentRef(nil), attachments...)

	c.bgWG.Add(1)
	go func() {
		defer c.bgWG.Done()
		defer c.clearActiveStream(sessCopy.UID, streamID)
		assistantMsg, execErr := c.executeAssistantTurn(context.Background(), &sessCopy, &botCopy, content, attCopy, dryRun, nil, publishEvent)
		if execErr != nil && assistantMsg == nil {
			publishEvent("error", map[string]any{"error": execErr.Error()})
			return
		}
		publishEvent("done", map[string]any{
			"userMessage":      userMsgCopy,
			"assistantMessage": assistantMsg,
			"session":          sessCopy,
		})
	}()

	return &AsyncChatMessageResult{
		UserMessage: *userMsg,
		Session:     sess,
		StreamID:    streamID,
		BotName:     bot.Name,
		RoleKey:     bot.RoleKey,
	}, nil
}

func (c *ChatService) createUserMessageAndAutoTitle(sess *domain.ChatSession, content string, attachments []executor.AttachmentRef) (*domain.ChatMessage, error) {
	var metaJSON string
	if len(attachments) > 0 {
		if b, err := json.Marshal(map[string]any{"attachments": attachments}); err == nil {
			metaJSON = string(b)
		}
	}
	userMsg := domain.ChatMessage{
		UID:            "msg_" + uuid.NewString()[:8],
		SessionUID:     sess.UID,
		Role:           "user",
		Content:        content,
		ToolEventsJSON: metaJSON,
		Status:         "DONE",
	}
	if err := c.db.Create(&userMsg).Error; err != nil {
		return nil, err
	}

	// Set a clean temporary topic placeholder on first turn; final concise topic will be distilled once the Agent replies.
	if sess.MessageCount == 0 && (strings.TrimSpace(sess.Title) == "" || strings.HasPrefix(sess.Title, "新对话")) {
		tempTitle := deriveConciseTopic(content, "")
		if tempTitle != "" {
			_ = c.db.Model(sess).Update("title", tempTitle).Error
			sess.Title = tempTitle
		}
	}
	return &userMsg, nil
}

var (
	chatTitleTagRe    = regexp.MustCompile(`(?is)\s*<!--\s*TITLE\s*:\s*([^<>]+?)\s*-->\s*`)
	codeFenceStripRe  = regexp.MustCompile("(?s)```.*?```")
	urlStripRe        = regexp.MustCompile(`https?://\S+`)
	leadingFluffRe    = regexp.MustCompile(`^(?:你好[，,！!\s]*|您好[，,！!\s]*|hi[,\s]*|hello[,\s]*|请问[，,\s]*|麻烦[你您]?|请[你您]?|帮我|帮忙|能不能|可以帮我|我想让你|我想|我需要|想要|现在需要|看一下|看看|查一下|查查)+`)
	genericHeadingSet = map[string]bool{
		"总结": true, "结论": true, "回答": true, "说明": true, "回复": true,
		"概述": true, "分析": true, "建议": true, "方案": true, "结果": true,
		"summary": true, "overview": true, "conclusion": true, "answer": true,
	}
)

// extractAndStripTitleTag parses a trailing `<!--TITLE:...-->` marker produced by the LLM
// and returns (cleanedReply, extractedTitle).
func extractAndStripTitleTag(reply string) (string, string) {
	m := chatTitleTagRe.FindStringSubmatch(reply)
	if len(m) < 2 {
		return reply, ""
	}
	cleaned := strings.TrimSpace(chatTitleTagRe.ReplaceAllString(reply, "\n"))
	title := sanitizeTopicTitle(m[1])
	return cleaned, title
}

func sanitizeTopicTitle(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, "\"'“”‘’《》【】[]()（）#*-：:。！？!?., ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.Join(strings.Fields(s), " ")
	runes := []rune(s)
	if len(runes) > 22 {
		s = string(runes[:22])
	}
	return strings.TrimSpace(s)
}

// deriveConciseTopic distills a clean, human-readable conversation topic from the first exchange
// instead of displaying raw truncated user input.
func deriveConciseTopic(userText, assistantReply string) string {
	// 1. Prefer a meaningful Markdown heading from the assistant's reply if present.
	if strings.TrimSpace(assistantReply) != "" {
		for _, line := range strings.Split(assistantReply, "\n") {
			trimmed := strings.TrimSpace(line)
			if strings.HasPrefix(trimmed, "#") {
				heading := strings.TrimSpace(strings.TrimLeft(trimmed, "#"))
				heading = sanitizeTopicTitle(heading)
				if heading != "" && len([]rune(heading)) >= 3 && !genericHeadingSet[strings.ToLower(heading)] {
					return heading
				}
			}
		}
	}

	// 2. Clean conversational fluff, code blocks, and URLs from user input to extract the core topic.
	s := codeFenceStripRe.ReplaceAllString(userText, " ")
	s = urlStripRe.ReplaceAllString(s, " ")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	// Take first non-empty line
	firstLine := ""
	for _, l := range strings.Split(s, "\n") {
		if t := strings.TrimSpace(l); t != "" {
			firstLine = t
			break
		}
	}
	if firstLine == "" {
		return "新对话"
	}
	// Strip leading conversational filler repeatedly
	cleaned := firstLine
	for i := 0; i < 4; i++ {
		next := strings.TrimSpace(leadingFluffRe.ReplaceAllString(cleaned, ""))
		if next == cleaned || next == "" {
			break
		}
		cleaned = next
	}
	// Trim at the first strong sentence boundary if the clause is already descriptive
	for _, sep := range []string{"。", "？", "?", "！", "!", "；", ";"} {
		if idx := strings.Index(cleaned, sep); idx > 0 {
			cand := strings.TrimSpace(cleaned[:idx])
			if len([]rune(cand)) >= 4 {
				cleaned = cand
				break
			}
		}
	}
	cleaned = sanitizeTopicTitle(cleaned)
	if cleaned == "" {
		return "新对话"
	}
	return cleaned
}

func (c *ChatService) executeAssistantTurn(
	ctx context.Context,
	sess *domain.ChatSession,
	bot *domain.BotAgent,
	content string,
	attachments []executor.AttachmentRef,
	dryRun bool,
	rawEmit func(executor.StreamEvent),
	uiEmit func(eventType string, payload any),
) (*domain.ChatMessage, error) {
	// Build conversation history + project rules + skills + memories
	var history []domain.ChatMessage
	_ = c.db.Where("session_uid = ?", sess.UID).Order("id ASC").Find(&history).Error

	var workDir string
	var projectRules string
	var projectName string
	if sess.ProjectUID != "" {
		var proj domain.Project
		if c.db.Where("uid = ?", sess.ProjectUID).First(&proj).Error == nil {
			workDir = proj.RepoPath
			projectRules = strings.TrimSpace(proj.ProjectRules)
			projectName = proj.Name
		}
	}

	buildFullPrompt := func(includeHistory bool) string {
		var promptBuf strings.Builder
		if !includeHistory {
			return content
		}
		if projectRules != "" {
			promptBuf.WriteString("## 项目规范 (" + projectName + ")\n" + projectRules + "\n\n")
		}
		if len(history) > 1 {
			promptBuf.WriteString("## 近期对话上下文\n")
			startIdx := 0
			if len(history) > 16 {
				startIdx = len(history) - 16
			}
			for _, m := range history[startIdx : len(history)-1] {
				body := m.Content
				if len([]rune(body)) > 1200 {
					body = string([]rune(body)[:1200]) + "…"
				}
				promptBuf.WriteString(fmt.Sprintf("[%s]: %s\n", m.Role, body))
			}
			promptBuf.WriteString("\n")
		}
		promptBuf.WriteString("## 当前提问\n" + content)
		return promptBuf.String()
	}

	normProvider := strings.ToLower(strings.TrimSpace(bot.Provider))
	if normProvider == "" {
		normProvider = "claude"
	}
	canResume := bot.ExecutorKind == domain.ExecutorLocalCLI &&
		!dryRun &&
		strings.TrimSpace(sess.NativeSessionID) != "" &&
		strings.EqualFold(sess.NativeSessionProvider, normProvider) &&
		sess.NativeSessionWorkDir == workDir

	isFirstTurn := sess.MessageCount == 0
	sysPrompt := composeBotSystemPromptForProject(c.db, bot, sess.ProjectUID)
	if isFirstTurn {
		titleHint := "【首轮会话主题提炼要求】请在完成正常回答后，在回复的最末尾单独另起一行附加隐藏主题标签：`<!--TITLE:6到16字精炼中文主题-->`，用来高度概括本次对话的核心议题（例如「排查 Jenkins 构建失败」「设计订单缓存方案」），禁止照搬用户原话。"
		if sysPrompt != "" {
			sysPrompt += "\n\n" + titleHint
		} else {
			sysPrompt = titleHint
		}
	}
	execImpl, err := c.registry.Resolve(bot.ExecutorKind, dryRun)
	if err != nil {
		return nil, err
	}

	mcpConfigPath := c.writeBotMCPConfig(bot)
	if mcpConfigPath != "" {
		defer os.Remove(mcpConfigPath)
	}

	var textBuf strings.Builder
	var promptTokens, completionTokens int
	var observedSessionID string
	trace := NewTraceCollector()
	start := time.Now()

	runExec := func(resumeID string, includeHistory bool) error {
		return execImpl.Execute(ctx, executor.ExecutionRequest{
			RunUID:          sess.UID,
			NodeKey:         "chat",
			NodeName:        bot.Name,
			Prompt:          buildFullPrompt(includeHistory),
			WorkDir:         workDir,
			SystemPrompt:    sysPrompt,
			Provider:        bot.Provider,
			Model:           bot.Model,
			BaseURL:         bot.BaseURL,
			APIKeyEnv:       bot.APIKeyEnv,
			MCPConfigPath:   mcpConfigPath,
			ResumeSessionID: resumeID,
			Attachments:     attachments,
			DryRun:          dryRun,
			Attempt:         1,
		}, func(ev executor.StreamEvent) {
			trace.Observe(ev)
			switch ev.Type {
			case "session_id":
				if sid := strings.TrimSpace(ev.Content); sid != "" {
					observedSessionID = sid
				}
			case "text":
				textBuf.WriteString(ev.Content)
				if uiEmit != nil {
					uiEmit("text", map[string]any{"delta": ev.Content})
				}
			case "thinking":
				if uiEmit != nil && !strings.HasPrefix(ev.Content, "[stderr]") {
					uiEmit("thinking", map[string]any{"delta": ev.Content})
				}
			case "tool_call":
				if uiEmit != nil {
					if internal, ok := ev.Meta["internal"].(bool); !ok || !internal {
						uiEmit("tool_call", map[string]any{
							"id":      ev.Meta["id"],
							"kind":    ev.Meta["kind"],
							"server":  ev.Meta["server"],
							"name":    ev.Meta["tool"],
							"summary": ev.Meta["summary"],
							"status":  ev.Meta["status"],
							"content": ev.Content,
						})
					}
				}
			case "tool_result":
				if uiEmit != nil {
					uiEmit("tool_result", map[string]any{
						"id":      ev.Meta["id"],
						"status":  ev.Meta["status"],
						"isError": ev.Meta["isError"],
						"output":  ev.Content,
					})
				}
			case "usage":
				if pt, ok := ev.Meta["promptTokens"].(int); ok {
					promptTokens = pt
				}
				if ct, ok := ev.Meta["completionTokens"].(int); ok {
					completionTokens = ct
				}
				if uiEmit != nil {
					uiEmit("usage", map[string]any{
						"promptTokens":     promptTokens,
						"completionTokens": completionTokens,
					})
				}
			}
			if rawEmit != nil {
				rawEmit(ev)
			}
		})
	}

	var execErr error
	if canResume {
		execErr = runExec(sess.NativeSessionID, false)
		// If native session resume failed cleanly before producing any reply (e.g. expired CLI session),
		// transparently fall back to a fresh session with history replay.
		if execErr != nil && textBuf.Len() == 0 {
			sess.NativeSessionID = ""
			observedSessionID = ""
			trace = NewTraceCollector()
			execErr = runExec("", true)
		}
	} else {
		execErr = runExec("", true)
	}

	elapsed := time.Since(start).Milliseconds()
	toolSteps, thinkingText := trace.Finalize(execErr != nil)
	traceJSON, _ := json.Marshal(map[string]any{
		"toolSteps": toolSteps,
		"thinking":  thinkingText,
	})
	status := "DONE"
	errMsg := ""
	replyText := strings.TrimSpace(textBuf.String())
	replyText, aiExtractedTitle := extractAndStripTitleTag(replyText)
	if execErr != nil {
		status = "FAILED"
		errMsg = execErr.Error()
		if replyText == "" {
			replyText = "执行失败：" + errMsg
		} else {
			replyText += "\n\n（执行出错：" + errMsg + "）"
		}
	}
	if replyText == "" {
		replyText = "已收到，已完成处理。"
	}

	assistantMsg := domain.ChatMessage{
		UID:              "msg_" + uuid.NewString()[:8],
		SessionUID:       sess.UID,
		Role:             "assistant",
		Content:          replyText,
		ToolEventsJSON:   string(traceJSON),
		ElapsedMs:        elapsed,
		PromptTokens:     promptTokens,
		CompletionTokens: completionTokens,
		ModelName:        fallback(bot.Model, bot.Provider),
		Status:           status,
		ErrorMessage:     errMsg,
	}
	_ = c.db.Create(&assistantMsg).Error
	now := time.Now().UTC()
	sessUpdates := map[string]any{
		"message_count":   gorm.Expr("message_count + ?", 2),
		"last_message_at": &now,
	}
	if isFirstTurn {
		finalTitle := aiExtractedTitle
		if finalTitle == "" {
			finalTitle = deriveConciseTopic(content, replyText)
		}
		if finalTitle != "" {
			sessUpdates["title"] = finalTitle
			sess.Title = finalTitle
		}
	}
	if observedSessionID != "" {
		sessUpdates["native_session_id"] = observedSessionID
		sessUpdates["native_session_provider"] = normProvider
		sessUpdates["native_session_work_dir"] = workDir
		sess.NativeSessionID = observedSessionID
		sess.NativeSessionProvider = normProvider
		sess.NativeSessionWorkDir = workDir
	}
	_ = c.db.Model(sess).Updates(sessUpdates).Error
	sess.MessageCount += 2
	sess.LastMessageAt = &now

	return &assistantMsg, execErr
}

// ComposeMemoryRulesBlock loads all pinned Global memories plus optional project-specific memories
// formatted as mandatory system-level rules so every Bot (in workflows, group @chat, and online test)
// consistently obeys user preferences, coding standards, and project pitfall memories.
func ComposeMemoryRulesBlock(db *gorm.DB, projectUID string) string {
	if db == nil {
		return ""
	}
	var memories []domain.MemoryItem
	q := db.Where("pinned = ?", true)
	projectUID = strings.TrimSpace(projectUID)
	if projectUID != "" {
		q = q.Where("(project_uid IS NULL OR project_uid = '' OR project_uid = ?)", projectUID)
	} else {
		q = q.Where("(project_uid IS NULL OR project_uid = '')")
	}
	if err := q.Order("id ASC").Find(&memories).Error; err != nil || len(memories) == 0 {
		return ""
	}

	var b strings.Builder
	b.WriteString("## 规范记忆（必须严格遵守的全局偏好与项目约束）\n")
	for _, m := range memories {
		scopeTag := "全局"
		if strings.TrimSpace(m.ProjectUID) != "" {
			scopeTag = "项目专属"
		}
		b.WriteString(fmt.Sprintf("- [%s/%s] %s：%s\n", scopeTag, fallback(m.Category, "GUIDELINE"), strings.TrimSpace(m.Title), strings.TrimSpace(m.Content)))
	}
	return strings.TrimSpace(b.String())
}

// composeBotSystemPrompt merges bot.SystemPrompt, mounted Skills, and pinned Global memories.
func composeBotSystemPrompt(db *gorm.DB, bot *domain.BotAgent) string {
	return composeBotSystemPromptForProject(db, bot, "")
}

// composeBotSystemPromptForProject merges bot.SystemPrompt, mounted Skills, and pinned Global + Project memories.
func composeBotSystemPromptForProject(db *gorm.DB, bot *domain.BotAgent, projectUID string) string {
	if bot == nil {
		return ComposeMemoryRulesBlock(db, projectUID)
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
				if b.Len() > 0 {
					b.WriteString("\n\n")
				}
				b.WriteString("## Mounted Skill: " + sk.Name + "\n")
				b.WriteString(sk.ContentMd)
			}
		}
	}
	if memBlock := ComposeMemoryRulesBlock(db, projectUID); memBlock != "" {
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString(memBlock)
	}
	return b.String()
}
