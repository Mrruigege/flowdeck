package service

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestStageArtifactMarkdownPersistenceAndEnsureFile(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	dataDir := t.TempDir()
	wf := NewWorkflowService(db, dataDir, executor.NewRegistry(), NewEventBroker())

	proj := domain.Project{
		UID:      "prj_art_1",
		Code:     "flowdeck-demo",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Name:     "FlowDeck Demo",
	}
	_ = db.Create(&proj).Error

	req := domain.Requirement{
		UID:        "req_art_1",
		Code:       "FD-108",
		ProjectUID: proj.UID,
		SpaceUID:   "spc_personal_default",
		Scope:      domain.ScopePersonal,
		Title:      "设计缓存预热方案",
	}
	_ = db.Create(&req).Error

	wtDir := t.TempDir()
	run := domain.WorkflowRun{
		UID:            "run_art_1",
		RequirementUID: req.UID,
		TemplateUID:    "wft_mvp_3stage",
		SpaceUID:       req.SpaceUID,
		Scope:          req.Scope,
		WorktreePath:   wtDir,
		BranchName:     "flowdeck/fd-108",
	}
	_ = db.Create(&run).Error

	stage := domain.StageExecution{
		UID:      "stg_art_1",
		RunUID:   run.UID,
		NodeKey:  "design",
		NodeName: "方案设计",
		NodeType: "ai",
		BotName:  "架构师 Bot",
		Attempt:  1,
	}
	_ = db.Create(&stage).Error

	path := wf.writeStageArtifactMarkdown(&run, &req, &stage, "TECH_PLAN", "方案设计（Attempt #1）", "## 架构设计\n\n采用两级缓存策略。", 1)
	if path == "" {
		t.Fatalf("expected non-empty markdown file path")
	}
	if !strings.HasPrefix(path, filepath.Join(dataDir, "artifacts", "flowdeck-demo", "FD-108_run_art_1")) {
		t.Fatalf("unexpected archive path: %s", path)
	}
	if !strings.HasSuffix(path, "01-design-tech_plan.md") {
		t.Fatalf("unexpected filename: %s", path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read persisted markdown: %v", err)
	}
	if !strings.Contains(string(raw), "采用两级缓存策略") || !strings.Contains(string(raw), "架构师 Bot") {
		t.Fatalf("markdown missing expected metadata or body:\n%s", string(raw))
	}

	// Verify worktree mirror copy was also written
	wtCopy := filepath.Join(wtDir, ".flowdeck", "artifacts", "01-design-tech_plan.md")
	if _, err := os.Stat(wtCopy); err != nil {
		t.Fatalf("expected worktree mirror markdown at %s: %v", wtCopy, err)
	}

	// Verify EnsureArtifactFile backfills a legacy artifact without FilePath
	legacy := domain.Artifact{
		UID:            "art_legacy_1",
		RunUID:         run.UID,
		StageUID:       stage.UID,
		RequirementUID: req.UID,
		SpaceUID:       run.SpaceUID,
		Scope:          run.Scope,
		Kind:           "PRD",
		Title:          "历史需求文档",
		Content:        "旧记录正文内容",
	}
	_ = db.Create(&legacy).Error

	ensuredPath, updatedArt, err := wf.EnsureArtifactFile(legacy.UID)
	if err != nil {
		t.Fatalf("EnsureArtifactFile failed: %v", err)
	}
	if ensuredPath == "" || updatedArt.FilePath != ensuredPath {
		t.Fatalf("expected FilePath persisted on artifact, got %q", ensuredPath)
	}
	ensuredBytes, err := os.ReadFile(ensuredPath)
	if err != nil {
		t.Fatalf("read backfilled markdown: %v", err)
	}
	if !strings.Contains(string(ensuredBytes), "旧记录正文内容") {
		t.Fatalf("backfilled markdown missing content: %s", string(ensuredBytes))
	}
}

func TestComposeBotSystemPromptIncludesGlobalAndProjectMemories(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	_ = db.Create(&domain.MemoryItem{
		UID:      "mem_global_cn",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Layer:    "PERSONAL",
		Category: "PREFERENCE",
		Title:    "消息输出",
		Content:  "你的消息输出，包括思考过程，都用中文输出",
		Pinned:   true,
	}).Error
	_ = db.Create(&domain.MemoryItem{
		UID:        "mem_proj_a",
		SpaceUID:   "spc_personal_default",
		ProjectUID: "prj_A",
		Scope:      domain.ScopePersonal,
		Layer:      "PERSONAL",
		Category:   "DEPLOY",
		Title:      "项目A部署规范",
		Content:    "发布前必须先同步镜像仓库",
		Pinned:     true,
	}).Error
	_ = db.Create(&domain.MemoryItem{
		UID:        "mem_proj_b",
		SpaceUID:   "spc_personal_default",
		ProjectUID: "prj_B",
		Scope:      domain.ScopePersonal,
		Layer:      "PERSONAL",
		Category:   "DEPLOY",
		Title:      "项目B部署规范",
		Content:    "不应出现在项目A中",
		Pinned:     true,
	}).Error

	bot := &domain.BotAgent{
		UID:          "bot_1",
		Name:         "Claude 工程师",
		SystemPrompt: "你是资深工程师。",
	}
	sysA := composeBotSystemPromptForProject(db, bot, "prj_A")
	if !strings.Contains(sysA, "消息输出") || !strings.Contains(sysA, "都用中文输出") {
		t.Fatalf("expected global memory in system prompt, got:\n%s", sysA)
	}
	if strings.Index(sysA, "消息输出") > strings.Index(sysA, "你是资深工程师。") {
		t.Fatalf("expected global memory to appear BEFORE bot system prompt for highest priority, got:\n%s", sysA)
	}
	if !strings.Contains(sysA, "项目A部署规范") {
		t.Fatalf("expected project A memory in system prompt, got:\n%s", sysA)
	}
	if strings.Contains(sysA, "项目B部署规范") {
		t.Fatalf("did not expect project B memory in project A system prompt:\n%s", sysA)
	}

	prepended := PrependMemoryRulesToPrompt(db, "prj_A", "请帮我检查这段代码")
	if !strings.HasPrefix(prepended, "<mandatory_rules>\n") || !strings.Contains(prepended, "都用中文输出") {
		t.Fatalf("expected mandatory_rules block prepended to user prompt, got:\n%s", prepended)
	}
	if PrependMemoryRulesToPrompt(db, "prj_A", prepended) != prepended {
		t.Fatalf("PrependMemoryRulesToPrompt must be idempotent")
	}
}

func TestActiveMentionStreamLifecycle(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	wf := NewWorkflowService(db, t.TempDir(), executor.NewRegistry(), NewEventBroker())

	req := domain.Requirement{
		UID:      "req_m_1",
		Code:     "FD-201",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Title:    "测试切页恢复流式卡片",
	}
	_ = db.Create(&req).Error

	bot := domain.BotAgent{
		UID:          "bot_m_1",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "coder",
		Name:         "测试 Bot",
		ExecutorKind: domain.ExecutorBuiltinAPI,
		Provider:     "anthropic",
		Enabled:      true,
	}
	_ = db.Create(&bot).Error

	res, err := wf.StartGroupMessageAsync(PostGroupMessageInput{
		RequirementUID: req.UID,
		SenderName:     "你",
		Content:        "@测试 Bot 帮我检查一下",
		MentionBotUID:  bot.UID,
		DryRun:         true,
	})
	if err != nil {
		t.Fatalf("StartGroupMessageAsync failed: %v", err)
	}
	if res.StreamID == "" || res.TargetBot == nil || res.TargetBot.UID != bot.UID {
		t.Fatalf("expected non-empty streamId and targetBot, got %+v", res)
	}

	// Wait for background goroutine to finish and verify active mention is cleared cleanly
	wf.bgWG.Wait()
	if cur := wf.GetActiveMention(req.UID); cur != nil {
		t.Fatalf("expected active mention to be cleared after completion, got %+v", cur)
	}

	// Verify EventBroker retained history including agent_start and done
	hist, _, unsub := wf.Broker().Subscribe(res.StreamID)
	defer unsub()
	var sawStart, sawDone bool
	for _, ev := range hist {
		if ev.Type == "agent_start" {
			sawStart = true
		}
		if ev.Type == "done" {
			sawDone = true
		}
	}
	if !sawStart || !sawDone {
		t.Fatalf("expected agent_start (%v) and done (%v) in mention stream history", sawStart, sawDone)
	}
}

func TestPersistentChatSessionAsyncStreamAndRename(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	bot := domain.BotAgent{
		UID:          "bot_chat_1",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "coder",
		Name:         "持久对话 Bot",
		ExecutorKind: domain.ExecutorBuiltinAPI,
		Provider:     "anthropic",
		Enabled:      true,
	}
	_ = db.Create(&bot).Error

	chatSvc := NewChatService(db, executor.NewRegistry())
	sess, err := chatSvc.CreateSession(bot.UID, "", "")
	if err != nil {
		t.Fatalf("CreateSession failed: %v", err)
	}

	res, err := chatSvc.StartMessageAsync(sess.UID, "你好，请帮我梳理下发布流程", true)
	if err != nil {
		t.Fatalf("StartMessageAsync failed: %v", err)
	}
	if res.StreamID == "" || res.Session.Title != "梳理下发布流程" {
		t.Fatalf("expected filler-stripped initial topic '梳理下发布流程', got %+v", res.Session.Title)
	}

	cleaned, aiTitle := extractAndStripTitleTag("已定位端口冲突，建议修改为 8088。\n\n<!--TITLE:修复 Jenkins 部署端口冲突-->")
	if aiTitle != "修复 Jenkins 部署端口冲突" || strings.Contains(cleaned, "TITLE:") {
		t.Fatalf("extractAndStripTitleTag failed: title=%q cleaned=%q", aiTitle, cleaned)
	}

	chatSvc.bgWG.Wait()
	if cur := chatSvc.GetActiveStream(sess.UID); cur != nil {
		t.Fatalf("expected active chat stream cleared after completion, got %+v", cur)
	}

	msgs, err := chatSvc.ListMessages(sess.UID)
	if err != nil || len(msgs) != 2 {
		t.Fatalf("expected 2 persisted chat messages (user+assistant), got %d (err=%v)", len(msgs), err)
	}

	newTitle := "发布流程梳理"
	updated, err := chatSvc.UpdateSession(sess.UID, &newTitle, nil)
	if err != nil || updated.Title != newTitle {
		t.Fatalf("UpdateSession failed: updated=%+v err=%v", updated, err)
	}
}
