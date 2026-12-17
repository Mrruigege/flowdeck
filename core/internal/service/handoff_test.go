package service

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestCrossBotContextHandoffAndGitExcludedDossier(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	dataDir := t.TempDir()
	wf := NewWorkflowService(db, dataDir, executor.NewRegistry(), NewEventBroker())

	// Create a real temp git repo to simulate an isolated Worktree with upstream code edits
	repoDir := t.TempDir()
	runGit := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-C", repoDir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	runGit("init", "-b", "main")
	runGit("config", "user.email", "test@flowdeck.dev")
	runGit("config", "user.name", "FlowDeck Test")
	if err := os.WriteFile(filepath.Join(repoDir, "app.go"), []byte("package main\nfunc main() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", ".")
	runGit("commit", "-m", "init")
	baseOut, _ := exec.Command("git", "-C", repoDir, "rev-parse", "HEAD").Output()
	baseCommit := strings.TrimSpace(string(baseOut))

	// Upstream bot (Claude) edited app.go in the Worktree
	if err := os.WriteFile(filepath.Join(repoDir, "app.go"), []byte("package main\n// added by claude\nfunc main() { println(\"hi\") }\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	req := domain.Requirement{
		UID:         "req_handoff_1",
		Code:        "FD-901",
		SpaceUID:    "spc_personal_default",
		Scope:       domain.ScopePersonal,
		Title:       "新增欢迎语接口",
		Description: "返回 JSON 欢迎语并校验长度",
	}
	_ = db.Create(&req).Error

	run := domain.WorkflowRun{
		UID:            "run_handoff_1",
		RequirementUID: req.UID,
		TemplateUID:    "wft_mvp_3stage",
		SpaceUID:       req.SpaceUID,
		Scope:          req.Scope,
		RepoPath:       repoDir,
		WorktreePath:   repoDir,
		BranchName:     "flowdeck/run_handoff_1",
		BaseCommit:     baseCommit,
	}
	_ = db.Create(&run).Error

	// Stage 1 (Claude) completed
	_ = db.Create(&domain.StageExecution{
		UID:           "stg_claude_1",
		RunUID:        run.UID,
		NodeKey:       "implement",
		NodeName:      "编码实现",
		NodeType:      "ai",
		BotName:       "本机 Claude Code 工程师",
		Provider:      "claude",
		Status:        "COMPLETED",
		Attempt:       1,
		OutputSummary: "Claude 已在 app.go 中实现欢迎语逻辑，并遵循错误码规范 E-1001。",
	}).Error

	// User also added a mid-flight clarification in the group chat
	_, _ = wf.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		MsgKind:        "text",
		SenderType:     "user",
		SenderName:     "你",
		Content:        "开场需求说明",
	})
	_, _ = wf.AppendGroupMessage(GroupMessageInput{
		RequirementUID: req.UID,
		MsgKind:        "text",
		SenderType:     "user",
		SenderName:     "你",
		Content:        "补充要求：空名称时默认返回访客，不允许返回 500",
	})

	// Stage 2 (Codex review) builds its handoff prompt
	prompt := wf.buildStagePrompt(&run, &req, GraphNode{Key: "review", Name: "代码审查", Type: "ai"}, "")

	for _, want := range []string{
		"本机 Claude Code 工程师 · claude",
		"遵循错误码规范 E-1001",
		"空名称时默认返回访客",
		"added by claude",
		".flowdeck/handoff.md",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("expected downstream prompt to contain %q, got:\n%s", want, prompt)
		}
	}

	// Verify `.flowdeck/handoff.md` exists and is excluded from `git status`
	dossierBytes, err := os.ReadFile(filepath.Join(repoDir, ".flowdeck", "handoff.md"))
	if err != nil {
		t.Fatalf("expected .flowdeck/handoff.md to be written: %v", err)
	}
	if !strings.Contains(string(dossierBytes), "遵循错误码规范 E-1001") {
		t.Fatalf("handoff dossier missing upstream output")
	}
	statusOut, _ := exec.Command("git", "-C", repoDir, "status", "--short").Output()
	if strings.Contains(string(statusOut), ".flowdeck") {
		t.Fatalf("expected .flowdeck to be git-excluded, got git status:\n%s", string(statusOut))
	}
}

func TestIntermediateAndFinalHumanGateApproveRejectFlow(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	wf := NewWorkflowService(db, t.TempDir(), executor.NewRegistry(), NewEventBroker())

	tpl := domain.WorkflowTemplate{
		UID:      "wft_dual_gate_test",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Name:     "双人工卡点测试模板",
		GraphJSON: `{"nodes":[` +
			`{"key":"design","name":"技术方案设计","type":"ai","role":"architect","artifactKind":"TECH_PLAN"},` +
			`{"key":"design_confirm","name":"方案人工确认","type":"human_gate","diffReview":false,"rejectTarget":"design"},` +
			`{"key":"implement","name":"编码实现","type":"ai","role":"local-coder","artifactKind":"SUMMARY"},` +
			`{"key":"approve","name":"最终审批完结","type":"human_gate","diffReview":true,"rejectTarget":"implement"}` +
			`]}`,
	}
	_ = db.Create(&tpl).Error

	req := domain.Requirement{
		UID:      "req_dual_gate",
		Code:     "FD-902",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Title:    "双卡点测试需求",
	}
	_ = db.Create(&req).Error

	run, err := wf.StartRun(context.Background(), StartRunInput{
		RequirementUID: req.UID,
		TemplateUID:    tpl.UID,
		DryRun:         true,
	})
	if err != nil {
		t.Fatalf("StartRun failed: %v", err)
	}
	wf.WaitIdle()

	// 1. Paused at intermediate human gate `design_confirm`
	detail, _ := wf.GetRunDetail(run.UID)
	if detail.Run.Status != "WAITING_APPROVAL" || detail.Run.CurrentNodeKey != "design_confirm" {
		t.Fatalf("expected WAITING_APPROVAL at design_confirm, got %s @ %s", detail.Run.Status, detail.Run.CurrentNodeKey)
	}
	var gateMsg domain.RequirementMessage
	_ = db.Where("requirement_uid = ? AND msg_kind = ?", req.UID, "gate_card").Order("id DESC").First(&gateMsg).Error
	var meta map[string]any
	_ = json.Unmarshal([]byte(gateMsg.MetaJSON), &meta)
	if meta["isFinalGate"] != false || meta["nextStageName"] != "编码实现" || meta["rejectTarget"] != "design" {
		t.Fatalf("unexpected intermediate gate meta: %+v", meta)
	}

	// 2. Reject at design_confirm -> returns to `design` and pauses at `design_confirm` again
	if _, err := wf.DecideHumanGate(context.Background(), run.UID, "REJECT", "补充鉴权设计", "reviewer"); err != nil {
		t.Fatalf("Reject at design_confirm failed: %v", err)
	}
	wf.WaitIdle()
	detail, _ = wf.GetRunDetail(run.UID)
	if detail.Run.Status != "WAITING_APPROVAL" || detail.Run.CurrentNodeKey != "design_confirm" {
		t.Fatalf("expected WAITING_APPROVAL at design_confirm after redesign, got %s @ %s", detail.Run.Status, detail.Run.CurrentNodeKey)
	}
	var designAttempts int64
	db.Model(&domain.StageExecution{}).Where("run_uid = ? AND node_key = ?", run.UID, "design").Count(&designAttempts)
	if designAttempts != 2 {
		t.Fatalf("expected 2 design attempts after reject, got %d", designAttempts)
	}

	// 3. Approve at design_confirm -> advances to `implement` and pauses at final gate `approve`
	if _, err := wf.DecideHumanGate(context.Background(), run.UID, "APPROVE", "方案通过", "reviewer"); err != nil {
		t.Fatalf("Approve at design_confirm failed: %v", err)
	}
	wf.WaitIdle()
	detail, _ = wf.GetRunDetail(run.UID)
	if detail.Run.Status != "WAITING_APPROVAL" || detail.Run.CurrentNodeKey != "approve" {
		t.Fatalf("expected WAITING_APPROVAL at final gate approve, got %s @ %s", detail.Run.Status, detail.Run.CurrentNodeKey)
	}
	var finalGateMsg domain.RequirementMessage
	_ = db.Where("requirement_uid = ? AND msg_kind = ?", req.UID, "gate_card").Order("id DESC").First(&finalGateMsg).Error
	meta = map[string]any{}
	_ = json.Unmarshal([]byte(finalGateMsg.MetaJSON), &meta)
	if meta["isFinalGate"] != true {
		t.Fatalf("expected final gate isFinalGate=true, got %+v", meta)
	}

	// 4. Approve at final gate -> run APPROVED & requirement DONE
	if _, err := wf.DecideHumanGate(context.Background(), run.UID, "APPROVE", "确认完结", "reviewer"); err != nil {
		t.Fatalf("Approve at final gate failed: %v", err)
	}
	wf.WaitIdle()
	detail, _ = wf.GetRunDetail(run.UID)
	if detail.Run.Status != "APPROVED" || detail.Requirement.Status != "DONE" {
		t.Fatalf("expected APPROVED/DONE after final approval, got run=%s req=%s", detail.Run.Status, detail.Requirement.Status)
	}
}

func TestStagePolicyInferenceAndPromptInjection(t *testing.T) {
	design := resolveStagePolicy(GraphNode{Key: "design", Name: "技术方案设计", Type: "ai", TaskKind: "design"})
	if design.AllowWrite || design.DefaultArtifactKind != "TECH_PLAN" || !strings.Contains(design.Prompt, "严禁在本阶段直接修改") {
		t.Fatalf("unexpected design policy: %+v", design)
	}

	impl := resolveStagePolicy(GraphNode{Key: "implement", Name: "编码实现", Type: "ai", TaskKind: "implement"})
	if !impl.AllowWrite || !strings.Contains(impl.Prompt, "隔离 Git Worktree") {
		t.Fatalf("unexpected implement policy: %+v", impl)
	}

	custom := resolveStagePolicy(GraphNode{
		Key:         "sql_audit",
		Name:        "SQL 审计",
		Type:        "ai",
		TaskKind:    "custom",
		StagePrompt: "只检查慢查询与缺失索引，输出 SQL 优化建议。",
	})
	if custom.Prompt != "只检查慢查询与缺失索引，输出 SQL 优化建议。" {
		t.Fatalf("expected custom stagePrompt preserved, got %q", custom.Prompt)
	}
}
