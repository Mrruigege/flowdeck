package service

import (
	"context"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

type captureExecutor struct {
	kind     domain.ExecutorKind
	requests []executor.ExecutionRequest
	replyFn  func(req executor.ExecutionRequest, emit func(executor.StreamEvent))
}

func (f *captureExecutor) Kind() domain.ExecutorKind { return f.kind }

func (f *captureExecutor) Execute(_ context.Context, req executor.ExecutionRequest, emit func(executor.StreamEvent)) error {
	f.requests = append(f.requests, req)
	if f.replyFn != nil {
		f.replyFn(req, emit)
	}
	return nil
}

func TestSwitchSessionBot_CarryContextAndFreshContext(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}

	botA := domain.BotAgent{
		UID:          "bot_claude_arch",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "architect",
		Name:         "Claude 架构师",
		ExecutorKind: domain.ExecutorLocalCLI,
		Provider:     "claude",
		Model:        "claude-sonnet-4-5",
		Enabled:      true,
	}
	botB := domain.BotAgent{
		UID:          "bot_codex_dev",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "coder",
		Name:         "Codex 实现专家",
		ExecutorKind: domain.ExecutorLocalCLI,
		Provider:     "codex",
		Model:        "gpt-5-codex",
		Enabled:      true,
	}
	_ = db.Create(&botA).Error
	_ = db.Create(&botB).Error

	capExec := &captureExecutor{
		kind: domain.ExecutorLocalCLI,
		replyFn: func(req executor.ExecutionRequest, emit func(executor.StreamEvent)) {
			if req.Provider == "claude" {
				emit(executor.StreamEvent{Type: "session_id", Content: "claude_sess_001"})
				emit(executor.StreamEvent{
					Type:    "tool_call",
					Content: "Read server.go",
					Meta:    map[string]any{"id": "tc1", "kind": "tool", "tool": "Read", "status": "running"},
				})
				emit(executor.StreamEvent{
					Type:    "tool_result",
					Content: "ok",
					Meta:    map[string]any{"id": "tc1", "status": "done"},
				})
				emit(executor.StreamEvent{
					Type:    "text",
					Content: "我已确认需要将登录限流改为 Redis 滑动窗口。\n\n<!--TITLE:设计登录滑动窗口限流-->\n<!--SUMMARY:完成 Redis 滑动窗口限流方案设计，待进入代码实现-->",
				})
				return
			}
			emit(executor.StreamEvent{Type: "session_id", Content: "codex_sess_002"})
			emit(executor.StreamEvent{Type: "text", Content: "收到，已基于交接方案开始编写限流中间件代码。"})
		},
	}

	reg := executor.NewRegistry()
	reg.Register(capExec)
	chatSvc := NewChatService(db, reg)

	sess, err := chatSvc.CreateSession("usr_1", botA.UID, "", "", domain.ScopePersonal)
	if err != nil {
		t.Fatalf("CreateSession failed: %v", err)
	}

	// Turn 1 with Bot A
	msg1, err := chatSvc.SendMessage(context.Background(), sess.UID, "帮我设计一个登录接口限流方案", false, nil)
	if err != nil {
		t.Fatalf("Turn 1 SendMessage failed: %v", err)
	}
	if msg1.BotUID != botA.UID || msg1.BotName != botA.Name {
		t.Fatalf("expected message attributed to botA, got uid=%q name=%q", msg1.BotUID, msg1.BotName)
	}

	var refreshed domain.ChatSession
	_ = db.Where("uid = ?", sess.UID).First(&refreshed).Error
	if refreshed.Title != "设计登录滑动窗口限流" {
		t.Fatalf("expected extracted title, got %q", refreshed.Title)
	}
	if refreshed.Summary != "完成 Redis 滑动窗口限流方案设计，待进入代码实现" {
		t.Fatalf("expected extracted summary, got %q", refreshed.Summary)
	}
	if refreshed.NativeSessionID != "claude_sess_001" {
		t.Fatalf("expected native session id saved, got %q", refreshed.NativeSessionID)
	}

	// Switch to Bot B WITH context handoff
	switched, notice, err := chatSvc.SwitchSessionBot(sess.UID, botB.UID, true)
	if err != nil {
		t.Fatalf("SwitchSessionBot(carry=true) failed: %v", err)
	}
	if switched.BotUID != botB.UID || switched.NativeSessionID != "" {
		t.Fatalf("expected bot switched and native session cleared, got %+v", switched)
	}
	if notice == nil || notice.Role != "system" || !strings.Contains(notice.Content, "携带") {
		t.Fatalf("expected system handoff notice, got %+v", notice)
	}

	// Turn 2 with Bot B -> must receive cross-agent handoff prompt with Bot A's reply & tool digest
	msg2, err := chatSvc.SendMessage(context.Background(), sess.UID, "请按刚刚的方案把代码写出来", false, nil)
	if err != nil {
		t.Fatalf("Turn 2 SendMessage failed: %v", err)
	}
	if msg2.BotUID != botB.UID || msg2.BotName != botB.Name {
		t.Fatalf("expected Turn 2 attributed to botB, got uid=%q name=%q", msg2.BotUID, msg2.BotName)
	}
	if len(capExec.requests) != 2 {
		t.Fatalf("expected 2 executor calls, got %d", len(capExec.requests))
	}
	req2 := capExec.requests[1]
	if req2.ResumeSessionID != "" {
		t.Fatalf("expected fresh session (no cross-provider resume) after bot switch, got %q", req2.ResumeSessionID)
	}
	if !strings.Contains(req2.Prompt, "跨 Agent 会话交接上下文") ||
		!strings.Contains(req2.Prompt, "Claude 架构师") ||
		!strings.Contains(req2.Prompt, "Redis 滑动窗口") ||
		!strings.Contains(req2.Prompt, "Read") {
		t.Fatalf("expected cross-agent handoff prompt with previous context & tool digest, got:\n%s", req2.Prompt)
	}

	// Switch back to Bot A WITHOUT context (fresh context boundary)
	switchedFresh, noticeFresh, err := chatSvc.SwitchSessionBot(sess.UID, botA.UID, false)
	if err != nil {
		t.Fatalf("SwitchSessionBot(carry=false) failed: %v", err)
	}
	if switchedFresh.ContextStartMsgID == 0 {
		t.Fatalf("expected ContextStartMsgID > 0 after fresh context switch")
	}
	if noticeFresh == nil || !strings.Contains(noticeFresh.Content, "全新上下文") {
		t.Fatalf("expected fresh context notice, got %+v", noticeFresh)
	}

	// Turn 3 with Bot A -> must NOT contain previous Redis history!
	_, err = chatSvc.SendMessage(context.Background(), sess.UID, "现在换一个话题：帮我写个 Makefile", false, nil)
	if err != nil {
		t.Fatalf("Turn 3 SendMessage failed: %v", err)
	}
	req3 := capExec.requests[2]
	if strings.Contains(req3.Prompt, "Redis 滑动窗口") {
		t.Fatalf("expected pre-reset history excluded in fresh context mode, got:\n%s", req3.Prompt)
	}
	if !strings.Contains(req3.Prompt, "Makefile") {
		t.Fatalf("expected current question in Turn 3 prompt, got:\n%s", req3.Prompt)
	}
}

func TestListSessions_BackfillsLegacySummary(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	legacy := domain.ChatSession{
		UID:          "cht_legacy_1",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		BotUID:       "bot_1",
		BotName:      "Claude",
		Title:        "老对话标题",
		Summary:      "",
		MessageCount: 2,
	}
	_ = db.Create(&legacy).Error
	_ = db.Create(&domain.ChatMessage{
		UID:        "msg_u1",
		SessionUID: legacy.UID,
		Role:       "user",
		Content:    "请帮我排查下为什么数据库连接池耗尽",
		Status:     "DONE",
	}).Error
	_ = db.Create(&domain.ChatMessage{
		UID:        "msg_a1",
		SessionUID: legacy.UID,
		Role:       "assistant",
		Content:    "## 根因定位\n连接池耗尽是因为慢查询未释放事务连接，建议调大超时并补充索引。",
		Status:     "DONE",
	}).Error

	chatSvc := NewChatService(db, executor.NewRegistry())
	list, err := chatSvc.ListSessions()
	if err != nil || len(list) != 1 {
		t.Fatalf("ListSessions failed: len=%d err=%v", len(list), err)
	}
	if !strings.Contains(list[0].Summary, "连接池耗尽") {
		t.Fatalf("expected backfilled summary from assistant prose, got %q", list[0].Summary)
	}
}

type blockingStreamExecutor struct {
	started chan struct{}
}

func (b *blockingStreamExecutor) Kind() domain.ExecutorKind { return domain.ExecutorLocalCLI }

func (b *blockingStreamExecutor) Execute(ctx context.Context, _ executor.ExecutionRequest, emit func(executor.StreamEvent)) error {
	emit(executor.StreamEvent{Type: "text", Content: "我已经分析了前半部分代码"})
	close(b.started)
	<-ctx.Done()
	return ctx.Err()
}

func TestStopActiveStream_PreservesPartialReply(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	bot := domain.BotAgent{
		UID:          "bot_stop_1",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "coder",
		Name:         "可中断 Bot",
		ExecutorKind: domain.ExecutorLocalCLI,
		Provider:     "claude",
		Enabled:      true,
	}
	_ = db.Create(&bot).Error

	blk := &blockingStreamExecutor{started: make(chan struct{})}
	reg := executor.NewRegistry()
	reg.Register(blk)
	chatSvc := NewChatService(db, reg)

	sess, err := chatSvc.CreateSession("usr_1", bot.UID, "", "", domain.ScopePersonal)
	if err != nil {
		t.Fatalf("CreateSession failed: %v", err)
	}
	if _, err := chatSvc.StartMessageAsync(sess.UID, "帮我分析整个项目", false); err != nil {
		t.Fatalf("StartMessageAsync failed: %v", err)
	}

	<-blk.started
	if !chatSvc.StopActiveStream(sess.UID) {
		t.Fatalf("expected StopActiveStream to return true for active stream")
	}
	chatSvc.bgWG.Wait()

	msgs, err := chatSvc.ListMessages(sess.UID)
	if err != nil || len(msgs) != 2 {
		t.Fatalf("expected 2 messages after interrupt, got %d (err=%v)", len(msgs), err)
	}
	asst := msgs[1]
	if asst.Status != "CANCELLED" {
		t.Fatalf("expected CANCELLED status, got %q", asst.Status)
	}
	if !strings.Contains(asst.Content, "前半部分代码") || !strings.Contains(asst.Content, "已由你中断生成") {
		t.Fatalf("expected partial reply preserved with interrupt note, got %q", asst.Content)
	}
}
