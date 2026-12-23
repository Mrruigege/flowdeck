package service

import (
	"context"
	"encoding/json"
	"errors"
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

// ActiveChatStream describes an in-flight background Agent chat response for tab-switch recovery & stop.
type ActiveChatStream struct {
	StreamID   string             `json:"streamId"`
	SessionUID string             `json:"sessionUid"`
	BotUID     string             `json:"botUid"`
	BotName    string             `json:"botName"`
	RoleKey    string             `json:"roleKey,omitempty"`
	StartedAt  time.Time          `json:"startedAt"`
	cancel     context.CancelFunc `json:"-"`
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

	bgWG           sync.WaitGroup
	activeMu       sync.RWMutex
	activeMap      map[string]*ActiveChatStream
	streamSessions map[string]string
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
		streamSessions:     make(map[string]string),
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
	key := strings.TrimSpace(sessionUID)
	var prevCancel context.CancelFunc
	c.activeMu.Lock()
	if c.activeMap == nil {
		c.activeMap = make(map[string]*ActiveChatStream)
	}
	if prev, ok := c.activeMap[key]; ok && prev != nil && prev.StreamID != info.StreamID {
		prevCancel = prev.cancel
	}
	c.activeMap[key] = info
	if c.streamSessions == nil {
		c.streamSessions = make(map[string]string)
	}
	if info != nil && info.StreamID != "" {
		c.streamSessions[info.StreamID] = key
	}
	c.activeMu.Unlock()
	if prevCancel != nil {
		prevCancel()
	}
}

func (c *ChatService) SessionUIDForStream(streamID string) string {
	c.activeMu.RLock()
	defer c.activeMu.RUnlock()
	return c.streamSessions[strings.TrimSpace(streamID)]
}

func (c *ChatService) clearActiveStream(sessionUID, streamID string) {
	c.activeMu.Lock()
	defer c.activeMu.Unlock()
	if cur, ok := c.activeMap[strings.TrimSpace(sessionUID)]; ok && cur.StreamID == streamID {
		delete(c.activeMap, strings.TrimSpace(sessionUID))
	}
}

// StopActiveStream cancels the currently streaming Agent execution for a chat session.
func (c *ChatService) StopActiveStream(sessionUID string) bool {
	c.activeMu.RLock()
	cur := c.activeMap[strings.TrimSpace(sessionUID)]
	var cancelFn context.CancelFunc
	if cur != nil {
		cancelFn = cur.cancel
	}
	c.activeMu.RUnlock()
	if cancelFn == nil {
		return false
	}
	cancelFn()
	return true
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

func (c *ChatService) CreateSession(botUID, projectUID, title string) (*domain.ChatSession, error) {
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
	sess := domain.ChatSession{
		UID:        "cht_" + uuid.NewString()[:8],
		SpaceUID:   "spc_personal_default",
		Scope:      domain.ScopePersonal,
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
	if err != nil || len(list) == 0 {
		return list, err
	}
	// Lazily backfill missing conversation summaries for legacy sessions so the history list always shows a clean gist.
	missingUIDs := make([]string, 0)
	for _, s := range list {
		if strings.TrimSpace(s.Summary) == "" && s.MessageCount > 0 {
			missingUIDs = append(missingUIDs, s.UID)
		}
	}
	if len(missingUIDs) > 0 {
		var msgs []domain.ChatMessage
		if c.db.Where("session_uid IN ? AND role IN ?", missingUIDs, []string{"user", "assistant"}).
			Order("id DESC").
			Find(&msgs).Error == nil {
			latestUser := map[string]string{}
			latestAsst := map[string]string{}
			for _, m := range msgs {
				if m.Role == "user" {
					if _, ok := latestUser[m.SessionUID]; !ok {
						latestUser[m.SessionUID] = m.Content
					}
				} else if m.Role == "assistant" {
					if _, ok := latestAsst[m.SessionUID]; !ok {
						latestAsst[m.SessionUID] = m.Content
					}
				}
			}
			for i := range list {
				if strings.TrimSpace(list[i].Summary) != "" {
					continue
				}
				uTxt := latestUser[list[i].UID]
				aTxt := latestAsst[list[i].UID]
				if uTxt == "" && aTxt == "" {
					continue
				}
				gist := deriveConversationSummary(uTxt, aTxt)
				if gist != "" {
					list[i].Summary = gist
					_ = c.db.Model(&domain.ChatSession{}).Where("uid = ?", list[i].UID).Update("summary", gist).Error
				}
			}
		}
	}
	return list, nil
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

// SwitchSessionBot switches the active BotAgent of a persistent ChatSession mid-conversation.
// When carryContext is true, prior messages after ContextStartMsgID are handed off cleanly to the
// incoming Agent (while clearing the old CLI native session ID to avoid cross-provider session clashes).
// When carryContext is false, ContextStartMsgID is advanced to the latest message so the incoming
// Agent starts with a clean context while keeping earlier messages visible in the timeline.
func (c *ChatService) SwitchSessionBot(sessionUID, nextBotUID string, carryContext bool) (*domain.ChatSession, *domain.ChatMessage, error) {
	if c.GetActiveStream(sessionUID) != nil {
		return nil, nil, fmt.Errorf("当前对话正在回复中，请等待本轮完成后再切换 Agent")
	}
	var sess domain.ChatSession
	if err := c.db.Where("uid = ?", sessionUID).First(&sess).Error; err != nil {
		return nil, nil, fmt.Errorf("chat session not found")
	}
	var nextBot domain.BotAgent
	if err := c.db.Where("uid = ?", strings.TrimSpace(nextBotUID)).First(&nextBot).Error; err != nil {
		return nil, nil, fmt.Errorf("target bot not found")
	}

	prevBotUID := sess.BotUID
	prevBotName := sess.BotName
	if prevBotUID == nextBot.UID && carryContext {
		return &sess, nil, nil
	}

	var carriedCount int64
	_ = c.db.Model(&domain.ChatMessage{}).
		Where("session_uid = ? AND role IN ? AND id > ?", sess.UID, []string{"user", "assistant"}, sess.ContextStartMsgID).
		Count(&carriedCount).Error

	updates := map[string]any{
		"bot_uid":                 nextBot.UID,
		"bot_name":                nextBot.Name,
		"native_session_id":       "",
		"native_session_provider": "",
		"native_session_work_dir": "",
	}

	var nextCtxStartID uint64 = sess.ContextStartMsgID
	if !carryContext {
		var latest domain.ChatMessage
		if err := c.db.Where("session_uid = ?", sess.UID).Order("id DESC").First(&latest).Error; err == nil {
			nextCtxStartID = latest.ID
			updates["context_start_msg_id"] = nextCtxStartID
		}
	}

	if err := c.db.Model(&sess).Updates(updates).Error; err != nil {
		return nil, nil, err
	}
	sess.BotUID = nextBot.UID
	sess.BotName = nextBot.Name
	sess.NativeSessionID = ""
	sess.NativeSessionProvider = ""
	sess.NativeSessionWorkDir = ""
	sess.ContextStartMsgID = nextCtxStartID

	var noticeMsg *domain.ChatMessage
	if sess.MessageCount > 0 || carriedCount > 0 {
		var text string
		if prevBotUID == nextBot.UID && !carryContext {
			text = fmt.Sprintf("已为「%s」开启全新上下文（不再携带此前对话）", nextBot.Name)
		} else if carryContext && carriedCount > 0 {
			turns := (carriedCount + 1) / 2
			text = fmt.Sprintf("已切换至「%s」· 自动携带前 %d 轮对话上下文", nextBot.Name, turns)
		} else if carryContext {
			text = fmt.Sprintf("已切换至「%s」", nextBot.Name)
		} else {
			text = fmt.Sprintf("已切换至「%s」· 全新上下文（不携带此前历史）", nextBot.Name)
		}
		metaJSON, _ := json.Marshal(map[string]any{
			"event":           "agent_switch",
			"fromBotUid":      prevBotUID,
			"fromBotName":     prevBotName,
			"toBotUid":        nextBot.UID,
			"toBotName":       nextBot.Name,
			"carryContext":    carryContext,
			"carriedMessages": carriedCount,
		})
		msg := domain.ChatMessage{
			UID:            "msg_" + uuid.NewString()[:8],
			SessionUID:     sess.UID,
			Role:           "system",
			BotUID:         nextBot.UID,
			BotName:        nextBot.Name,
			RoleKey:        nextBot.RoleKey,
			Content:        text,
			ToolEventsJSON: string(metaJSON),
			Status:         "DONE",
		}
		if err := c.db.Create(&msg).Error; err == nil {
			noticeMsg = &msg
		}
	}

	return &sess, noticeMsg, nil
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
	return c.executeAssistantTurn(ctx, &sess, &bot, content, attachments, executor.PermissionAuto, dryRun, emit, nil)
}

// StartMessageAsync persists the user message immediately and launches the Bot response
// in the background publishing structured SSE events to EventBroker for native EventSource streaming.
func (c *ChatService) StartMessageAsync(sessionUID, content string, dryRun bool) (*AsyncChatMessageResult, error) {
	return c.StartMessageAsyncWithOptions(sessionUID, content, nil, executor.PermissionAuto, dryRun)
}

func (c *ChatService) StartMessageAsyncWithAttachments(sessionUID, content string, attachments []executor.AttachmentRef, dryRun bool) (*AsyncChatMessageResult, error) {
	return c.StartMessageAsyncWithOptions(sessionUID, content, attachments, executor.PermissionAuto, dryRun)
}

func (c *ChatService) StartMessageAsyncWithOptions(sessionUID, content string, attachments []executor.AttachmentRef, permMode executor.PermissionMode, dryRun bool) (*AsyncChatMessageResult, error) {
	permMode = executor.NormalizePermissionMode(string(permMode), false)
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

	runCtx, cancel := context.WithCancel(context.Background())

	c.setActiveStream(sess.UID, &ActiveChatStream{
		StreamID:   streamID,
		SessionUID: sess.UID,
		BotUID:     bot.UID,
		BotName:    bot.Name,
		RoleKey:    bot.RoleKey,
		StartedAt:  time.Now().UTC(),
		cancel:     cancel,
	})

	sessCopy := sess
	botCopy := bot
	userMsgCopy := *userMsg
	attCopy := append([]executor.AttachmentRef(nil), attachments...)

	c.bgWG.Add(1)
	go func() {
		defer c.bgWG.Done()
		defer cancel()
		defer c.clearActiveStream(sessCopy.UID, streamID)
		assistantMsg, execErr := c.executeAssistantTurn(runCtx, &sessCopy, &botCopy, content, attCopy, permMode, dryRun, nil, publishEvent)
		if execErr != nil && assistantMsg == nil {
			publishEvent("error", map[string]any{"error": execErr.Error()})
			return
		}
		publishEvent("done", map[string]any{
			"userMessage":      userMsgCopy,
			"assistantMessage": assistantMsg,
			"session":          sessCopy,
			"interrupted":      errors.Is(runCtx.Err(), context.Canceled),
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

	// Set a clean temporary topic & summary placeholder on first turn; final concise topic/summary will be distilled once the Agent replies.
	sessUpdates := map[string]any{}
	if sess.MessageCount == 0 && (strings.TrimSpace(sess.Title) == "" || strings.HasPrefix(sess.Title, "新对话")) {
		tempTitle := deriveConciseTopic(content, "")
		if tempTitle != "" {
			sessUpdates["title"] = tempTitle
			sess.Title = tempTitle
		}
	}
	if strings.TrimSpace(sess.Summary) == "" {
		if tempGist := deriveConversationSummary(content, ""); tempGist != "" {
			sessUpdates["summary"] = tempGist
			sess.Summary = tempGist
		}
	}
	if len(sessUpdates) > 0 {
		_ = c.db.Model(sess).Updates(sessUpdates).Error
	}
	return &userMsg, nil
}

var (
	chatTitleTagRe    = regexp.MustCompile(`(?is)\s*<!--\s*TITLE\s*:\s*([^<>]+?)\s*-->\s*`)
	chatSummaryTagRe  = regexp.MustCompile(`(?is)\s*<!--\s*SUMMARY\s*:\s*([^<>]+?)\s*-->\s*`)
	codeFenceStripRe  = regexp.MustCompile("(?s)```.*?```")
	inlineCodeStripRe = regexp.MustCompile("`([^`]+)`")
	mdLinkStripRe     = regexp.MustCompile(`\[([^\]]+)\]\([^)]+\)`)
	urlStripRe        = regexp.MustCompile(`https?://\S+`)
	leadingFluffRe    = regexp.MustCompile(`^(?:你好[，,！!\s]*|您好[，,！!\s]*|hi[,\s]*|hello[,\s]*|请问[，,\s]*|麻烦[你您]?|请[你您]?|帮我|帮忙|能不能|可以帮我|我想让你|我想|我需要|想要|现在需要|看一下|看看|查一下|查查)+`)
	genericHeadingSet = map[string]bool{
		"总结": true, "结论": true, "回答": true, "说明": true, "回复": true,
		"概述": true, "分析": true, "建议": true, "方案": true, "结果": true,
		"summary": true, "overview": true, "conclusion": true, "answer": true,
	}
)

// extractAndStripMetaTags parses trailing `<!--TITLE:...-->` and `<!--SUMMARY:...-->` markers
// produced by the LLM and returns (cleanedReply, extractedTitle, extractedSummary).
func extractAndStripMetaTags(reply string) (string, string, string) {
	cleaned := reply
	var title, summary string
	if m := chatTitleTagRe.FindStringSubmatch(cleaned); len(m) >= 2 {
		title = sanitizeTopicTitle(m[1])
		cleaned = chatTitleTagRe.ReplaceAllString(cleaned, "\n")
	}
	if m := chatSummaryTagRe.FindStringSubmatch(cleaned); len(m) >= 2 {
		summary = sanitizeConversationSummary(m[1])
		cleaned = chatSummaryTagRe.ReplaceAllString(cleaned, "\n")
	}
	return strings.TrimSpace(cleaned), title, summary
}

// extractAndStripTitleTag keeps backwards compatibility with callers/tests expecting only title extraction.
func extractAndStripTitleTag(reply string) (string, string) {
	cleaned, title, _ := extractAndStripMetaTags(reply)
	return cleaned, title
}

func sanitizeConversationSummary(raw string) string {
	s := strings.TrimSpace(raw)
	s = codeFenceStripRe.ReplaceAllString(s, " ")
	s = mdLinkStripRe.ReplaceAllString(s, "$1")
	s = inlineCodeStripRe.ReplaceAllString(s, "$1")
	s = urlStripRe.ReplaceAllString(s, " ")
	s = strings.NewReplacer("**", "", "__", "", "###", "", "##", "", "#", "", "> ", "", "\r", " ", "\n", " ").Replace(s)
	s = strings.Join(strings.Fields(s), " ")
	s = strings.TrimLeft(s, "-*•·:： ")
	runes := []rune(s)
	if len(runes) > 68 {
		s = strings.TrimRight(string(runes[:66]), "，,、;；:： ") + "…"
	}
	return strings.TrimSpace(s)
}

// deriveConversationSummary distills a clean 1-line semantic gist of a conversation turn
// for display in the Antigravity-style conversation history list.
func deriveConversationSummary(userText, assistantReply string) string {
	// Prefer the first substantive prose line from the assistant's reply (skipping bare headings / code blocks).
	if strings.TrimSpace(assistantReply) != "" {
		stripped := codeFenceStripRe.ReplaceAllString(assistantReply, "\n")
		for _, line := range strings.Split(stripped, "\n") {
			t := strings.TrimSpace(line)
			if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "|") || strings.HasPrefix(t, "---") {
				continue
			}
			cand := sanitizeConversationSummary(t)
			if len([]rune(cand)) >= 8 {
				return cand
			}
		}
	}
	// Fallback to cleaned user intent.
	u := codeFenceStripRe.ReplaceAllString(userText, " ")
	u = strings.ReplaceAll(u, "\r\n", "\n")
	for _, line := range strings.Split(u, "\n") {
		t := strings.TrimSpace(line)
		if t == "" {
			continue
		}
		for i := 0; i < 3; i++ {
			next := strings.TrimSpace(leadingFluffRe.ReplaceAllString(t, ""))
			if next == t || next == "" {
				break
			}
			t = next
		}
		cand := sanitizeConversationSummary(t)
		if cand != "" {
			return cand
		}
	}
	return ""
}

// extractToolDigest returns a compact comma-separated list of notable tools/MCPs invoked in a saved message.
func extractToolDigest(toolEventsJSON string) string {
	if strings.TrimSpace(toolEventsJSON) == "" {
		return ""
	}
	var parsed struct {
		ToolSteps []struct {
			Kind   string `json:"kind"`
			Server string `json:"server"`
			Name   string `json:"name"`
			Status string `json:"status"`
		} `json:"toolSteps"`
	}
	if err := json.Unmarshal([]byte(toolEventsJSON), &parsed); err != nil || len(parsed.ToolSteps) == 0 {
		return ""
	}
	seen := map[string]bool{}
	names := make([]string, 0, len(parsed.ToolSteps))
	for _, st := range parsed.ToolSteps {
		label := strings.TrimSpace(st.Name)
		if st.Server != "" && label != "" {
			label = st.Server + ":" + label
		}
		if label == "" || seen[label] {
			continue
		}
		seen[label] = true
		names = append(names, label)
		if len(names) >= 6 {
			break
		}
	}
	if len(names) == 0 {
		return ""
	}
	return strings.Join(names, ", ")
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
	permMode executor.PermissionMode,
	dryRun bool,
	rawEmit func(executor.StreamEvent),
	uiEmit func(eventType string, payload any),
) (*domain.ChatMessage, error) {
	permMode = executor.NormalizePermissionMode(string(permMode), false)
	// Build conversation history (only user/assistant messages after ContextStartMsgID) + project rules + skills + memories
	var history []domain.ChatMessage
	_ = c.db.Where("session_uid = ? AND role IN ? AND id > ?", sess.UID, []string{"user", "assistant"}, sess.ContextStartMsgID).
		Order("id ASC").
		Find(&history).Error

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

	// Detect whether we are handing off from a different Agent mid-conversation.
	var prevBotName string
	wasSwitched := false
	if len(history) > 1 {
		for i := len(history) - 2; i >= 0; i-- {
			if history[i].Role == "assistant" {
				if history[i].BotUID != "" && history[i].BotUID != bot.UID {
					wasSwitched = true
					prevBotName = fallback(history[i].BotName, "前序 Agent")
				}
				break
			}
		}
	}

	buildFullPrompt := func(includeHistory bool) string {
		if !includeHistory {
			return PrependMemoryRulesToPrompt(c.db, sess.ProjectUID, content)
		}
		var promptBuf strings.Builder
		if projectRules != "" {
			promptBuf.WriteString("## 项目规范 (" + projectName + ")\n" + projectRules + "\n\n")
		}
		if len(history) > 1 {
			if wasSwitched {
				promptBuf.WriteString(fmt.Sprintf("## 跨 Agent 会话交接上下文（前序由「%s」处理，现已切换为你「%s」）\n", prevBotName, bot.Name))
				promptBuf.WriteString("用户在同一对话中将任务交接给了你。请直接继承以下历史对话中的结论、约定、上下文与前序工具操作，不要重复询问已确认的信息，并用你自身的能力（Skills / MCP / 模型）继续响应用户最新提问。\n\n")
			} else {
				promptBuf.WriteString("## 近期对话上下文\n")
			}
			startIdx := 0
			if len(history) > 20 {
				startIdx = len(history) - 20
			}
			for _, m := range history[startIdx : len(history)-1] {
				body := m.Content
				if len([]rune(body)) > 1400 {
					body = string([]rune(body)[:1400]) + "…"
				}
				speaker := "用户"
				if m.Role == "assistant" {
					if strings.TrimSpace(m.BotName) != "" {
						speaker = "Agent: " + strings.TrimSpace(m.BotName)
					} else {
						speaker = "assistant"
					}
				}
				if m.Role == "assistant" {
					if tools := extractToolDigest(m.ToolEventsJSON); tools != "" {
						promptBuf.WriteString(fmt.Sprintf("[%s] (已调用工具: %s): %s\n", speaker, tools, body))
						continue
					}
				}
				promptBuf.WriteString(fmt.Sprintf("[%s]: %s\n", speaker, body))
			}
			promptBuf.WriteString("\n")
		}
		promptBuf.WriteString("## 当前提问\n" + content)
		return PrependMemoryRulesToPrompt(c.db, sess.ProjectUID, promptBuf.String())
	}

	normProvider := strings.ToLower(strings.TrimSpace(bot.Provider))
	if normProvider == "" {
		normProvider = "claude"
	}
	canResume := bot.ExecutorKind == domain.ExecutorLocalCLI &&
		!dryRun &&
		!wasSwitched &&
		permMode != executor.PermissionReview &&
		strings.TrimSpace(sess.NativeSessionID) != "" &&
		strings.EqualFold(sess.NativeSessionProvider, normProvider) &&
		sess.NativeSessionWorkDir == workDir

	isFirstTurn := sess.MessageCount == 0
	sysPrompt := composeBotSystemPromptForProject(c.db, bot, sess.ProjectUID)
	if isFirstTurn {
		titleHint := "【首轮会话主题提炼要求】请在完成正常回答后，在回复的最末尾单独另起一行附加隐藏标签：`<!--TITLE:6到16字精炼中文主题-->` 和 `<!--SUMMARY:15到45字一句话概括本次对话核心内容-->`（例如 `<!--TITLE:排查 Jenkins 构建失败-->`），禁止照搬用户原话。"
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
	var observedModel string
	var permissionDeniedSeen bool
	trace := NewTraceCollector()
	start := time.Now()

	runExec := func(resumeID string, includeHistory bool) error {
		return execImpl.Execute(ctx, executor.ExecutionRequest{
			RunUID:              sess.UID,
			NodeKey:             "chat",
			NodeName:            bot.Name,
			Prompt:              buildFullPrompt(includeHistory),
			WorkDir:             workDir,
			SystemPrompt:        sysPrompt,
			Provider:            bot.Provider,
			Model:               bot.Model,
			BaseURL:             bot.BaseURL,
			APIKeyEnv:           bot.APIKeyEnv,
			MCPConfigPath:       mcpConfigPath,
			ResumeSessionID:     resumeID,
			Attachments:         attachments,
			ReadOnly:            permMode == executor.PermissionReview,
			PermissionMode:      permMode,
			InteractiveApproval: true,
			DryRun:              dryRun,
			Attempt:             1,
		}, func(ev executor.StreamEvent) {
			trace.Observe(ev)
			switch ev.Type {
			case "session_id":
				if sid := strings.TrimSpace(ev.Content); sid != "" {
					observedSessionID = sid
				}
			case "model":
				if m := strings.TrimSpace(ev.Content); m != "" {
					observedModel = m
				}
			case "permission_request":
				if uiEmit != nil {
					uiEmit("permission_request", map[string]any{
						"id":       ev.Meta["id"],
						"toolName": ev.Meta["toolName"],
						"toolKind": ev.Meta["toolKind"],
						"title":    ev.Meta["title"],
						"summary":  ev.Meta["summary"],
					})
				}
			case "permission_resolved":
				if uiEmit != nil {
					uiEmit("permission_resolved", map[string]any{
						"decision": ev.Meta["decision"],
						"title":    ev.Meta["title"],
					})
				}
			case "permission_denied":
				permissionDeniedSeen = true
				if uiEmit != nil {
					uiEmit("permission_denied", map[string]any{
						"toolName": ev.Meta["toolName"],
						"reason":   ev.Content,
					})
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
		// If native session resume failed cleanly before producing any reply (and was NOT user-cancelled),
		// transparently fall back to a fresh session with history replay.
		if execErr != nil && textBuf.Len() == 0 && !errors.Is(ctx.Err(), context.Canceled) {
			sess.NativeSessionID = ""
			observedSessionID = ""
			trace = NewTraceCollector()
			execErr = runExec("", true)
		}
	} else {
		execErr = runExec("", true)
	}

	elapsed := time.Since(start).Milliseconds()
	wasCancelled := errors.Is(ctx.Err(), context.Canceled)
	toolSteps, thinkingText := trace.Finalize(execErr != nil && !wasCancelled)
	status := "DONE"
	errMsg := ""
	replyText := strings.TrimSpace(textBuf.String())
	replyText, aiExtractedTitle, aiExtractedSummary := extractAndStripMetaTags(replyText)
	if wasCancelled {
		status = "CANCELLED"
		if replyText == "" {
			replyText = "（已由你中断生成）"
		} else {
			replyText += "\n\n*（已由你中断生成）*"
		}
		execErr = nil
	} else if execErr != nil {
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
	permBlocked := !wasCancelled && (permissionDeniedSeen || detectPermissionRestrictionText(replyText))
	traceJSON, _ := json.Marshal(map[string]any{
		"toolSteps":         toolSteps,
		"thinking":          thinkingText,
		"permissionMode":    string(permMode),
		"permissionBlocked": permBlocked,
		"interrupted":       wasCancelled,
	})

	assistantMsg := domain.ChatMessage{
		UID:              "msg_" + uuid.NewString()[:8],
		SessionUID:       sess.UID,
		Role:             "assistant",
		BotUID:           bot.UID,
		BotName:          bot.Name,
		RoleKey:          bot.RoleKey,
		Content:          replyText,
		ToolEventsJSON:   string(traceJSON),
		ElapsedMs:        elapsed,
		PromptTokens:     promptTokens,
		CompletionTokens: completionTokens,
		ModelName:        fallback(observedModel, strings.TrimSpace(bot.Model)),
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
	finalSummary := aiExtractedSummary
	if finalSummary == "" {
		finalSummary = deriveConversationSummary(content, replyText)
	}
	if finalSummary != "" {
		sessUpdates["summary"] = finalSummary
		sess.Summary = finalSummary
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

const memoryRulesHeader = "## 规范记忆（最高优先级约束，必须无条件严格遵守）"

// ComposeMemoryRulesBlock loads all pinned Global memories plus optional project-specific memories
// formatted as mandatory system-level rules so every Bot (in workflows, autonomous groups, group @chat,
// agent chat, autopilot, and online test) consistently obeys user preferences, language rules, and
// project pitfall memories — in BOTH internal reasoning/thinking and final replies.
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

	// Prioritize PERSONAL / PREFERENCE global rules first so language and response constraints
	// anchor the model's reasoning chain immediately from token #1.
	ordered := make([]domain.MemoryItem, 0, len(memories))
	for _, m := range memories {
		if strings.TrimSpace(m.ProjectUID) == "" && (m.Scope == domain.ScopePersonal || strings.EqualFold(m.Category, "PREFERENCE")) {
			ordered = append(ordered, m)
		}
	}
	for _, m := range memories {
		if strings.TrimSpace(m.ProjectUID) == "" && !(m.Scope == domain.ScopePersonal || strings.EqualFold(m.Category, "PREFERENCE")) {
			ordered = append(ordered, m)
		}
	}
	for _, m := range memories {
		if strings.TrimSpace(m.ProjectUID) != "" {
			ordered = append(ordered, m)
		}
	}

	var b strings.Builder
	b.WriteString(memoryRulesHeader + "\n")
	b.WriteString("请将以下全部规范同时应用于你的【内部思考/推理过程（thinking/reasoning）】与【最终输出/回复】，优先级高于默认英文系统提示词习惯；即使在连续调用工具阅读了大量英文源码、Git Diff 或英文报错后，后续每一步内部思考也必须继续保持上述规范要求的语言，不要中途漂移回英文：\n")
	for _, m := range ordered {
		scopeTag := "全局"
		if strings.TrimSpace(m.ProjectUID) != "" {
			scopeTag = "项目专属"
		}
		b.WriteString(fmt.Sprintf("- [%s/%s] %s：%s\n", scopeTag, fallback(m.Category, "GUIDELINE"), strings.TrimSpace(m.Title), strings.TrimSpace(m.Content)))
	}
	return strings.TrimSpace(b.String())
}

// PrependMemoryRulesToPrompt injects pinned Global + Project memory rules at the start of a user prompt
// and appends a concise recency-bias tail reminder so CLI agents with large built-in English system prompts
// (e.g. Claude Code `--append-system-prompt`, or `codex exec resume`) and long multi-tool reasoning chains
// immediately anchor on the user's language & engineering rules and resist drifting back to English.
func PrependMemoryRulesToPrompt(db *gorm.DB, projectUID, prompt string) string {
	memBlock := ComposeMemoryRulesBlock(db, projectUID)
	if memBlock == "" {
		return prompt
	}
	if strings.Contains(prompt, memoryRulesHeader) {
		return prompt
	}
	tailReminder := "\n\n<rules_reminder>请全程严格遵守顶部 <mandatory_rules> 中的全部全局规范（特别是语言要求：无论开头还是多轮工具调用、阅读英文源码/报错之后的后续每一步内部思考与最终回复，均保持规范要求的语言，切勿中途漂移为英文）。</rules_reminder>"
	return "<mandatory_rules>\n" + memBlock + "\n</mandatory_rules>\n\n" + prompt + tailReminder
}

// composeBotSystemPrompt merges pinned Global memories, bot.SystemPrompt, and mounted Skills.
func composeBotSystemPrompt(db *gorm.DB, bot *domain.BotAgent) string {
	return composeBotSystemPromptForProject(db, bot, "")
}

// composeBotSystemPromptForProject merges pinned Global + Project memories (FIRST for highest priority),
// bot.SystemPrompt, mounted Skills, and MCP hints.
func composeBotSystemPromptForProject(db *gorm.DB, bot *domain.BotAgent, projectUID string) string {
	if bot == nil {
		return ComposeMemoryRulesBlock(db, projectUID)
	}
	var b strings.Builder
	if memBlock := ComposeMemoryRulesBlock(db, projectUID); memBlock != "" {
		b.WriteString(memBlock)
	}
	if strings.TrimSpace(bot.SystemPrompt) != "" {
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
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
	// List mounted MCP servers & HTTP-to-MCP groups so the Agent immediately knows what MCP tools are available.
	var mcpLines []string
	if strings.TrimSpace(bot.MCPServerUIDsCSV) != "" {
		uids := make([]string, 0)
		for _, part := range strings.Split(bot.MCPServerUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uids = append(uids, u)
			}
		}
		if len(uids) > 0 {
			var servers []domain.MCPServer
			_ = db.Where("uid IN ? AND enabled = ?", uids, true).Find(&servers).Error
			for _, srv := range servers {
				key := mcp.SanitizeMCPServerKey(srv.Name, srv.UID)
				mcpLines = append(mcpLines, fmt.Sprintf("- %s (key=`%s`, %s, %d 个工具)", srv.Name, key, srv.Transport, srv.ToolCount))
			}
		}
	}
	if strings.TrimSpace(bot.MCPToolUIDsCSV) != "" {
		uids := make([]string, 0)
		for _, part := range strings.Split(bot.MCPToolUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uids = append(uids, u)
			}
		}
		if len(uids) > 0 {
			var httpTools []domain.MCPTool
			_ = db.Where("uid IN ? AND enabled = ?", uids, true).Find(&httpTools).Error
			if len(httpTools) > 0 {
				groupCounts := map[string]int{}
				for _, tl := range httpTools {
					groupCounts[mcp.EffectiveToolGroup(tl)]++
				}
				for slug, cnt := range groupCounts {
					mcpLines = append(mcpLines, fmt.Sprintf("- flowdeck-%s (HTTP聚合MCP, %d 个工具)", slug, cnt))
				}
			}
		}
	}
	if len(mcpLines) > 0 {
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString("## 已挂载 MCP 工具服务（可直接调用）\n")
		b.WriteString(strings.Join(mcpLines, "\n"))
	}
	return b.String()
}

// detectPermissionRestrictionText checks whether an Agent's reply indicates it was blocked
// by a read-only sandbox, plan mode, or missing write/shell approval so the UI can surface
// a one-click "Authorize & Continue" escalation action bar.
func detectPermissionRestrictionText(reply string) bool {
	low := strings.ToLower(strings.TrimSpace(reply))
	if low == "" {
		return false
	}
	markers := []string{
		"没有权限", "无权限", "权限不足", "权限受限", "需人工审批", "需要审批", "请授予", "无法写入", "写不进去",
		"只读模式", "只读沙箱", "只读权限", "只读环境",
		"requires approval", "permission denied", "read-only sandbox", "read-only mode",
		"cannot write", "operation not permitted", "write access", "approval required",
	}
	for _, m := range markers {
		if strings.Contains(low, m) {
			return true
		}
	}
	return false
}
