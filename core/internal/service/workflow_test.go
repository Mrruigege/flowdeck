package service

import (
	"context"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestWorkflowThreeStageRejectLoopAndPromote(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	dataDir := t.TempDir()
	svc := NewWorkflowService(db, dataDir, nil, nil)

	// Pick seeded personal requirement (FD-102)
	var personalReq domain.Requirement
	if err := db.Where("scope = ?", domain.ScopePersonal).First(&personalReq).Error; err != nil {
		t.Fatalf("find personal req: %v", err)
	}

	// 1. Start 3-stage MVP run in dryRun mode (provisions sandbox repo + real Git Worktree)
	run, err := svc.StartRun(context.Background(), StartRunInput{
		RequirementUID: personalReq.UID,
		TemplateUID:    "wft_mvp_3stage",
		DryRun:         true,
	})
	if err != nil {
		t.Fatalf("StartRun failed: %v", err)
	}
	svc.WaitIdle()

	detail, err := svc.GetRunDetail(run.UID)
	if err != nil {
		t.Fatalf("GetRunDetail failed: %v", err)
	}
	if detail.Run.Status != "WAITING_APPROVAL" {
		t.Fatalf("expected WAITING_APPROVAL, got %s (err=%s)", detail.Run.Status, detail.Run.ErrorMsg)
	}
	if detail.Run.WorktreePath == "" || detail.Run.BranchName == "" {
		t.Fatalf("expected worktree & branch to be provisioned")
	}

	// Verify GIT_DIFF artifact captured
	var diffArt *domain.Artifact
	for i := range detail.Artifacts {
		if detail.Artifacts[i].Kind == "GIT_DIFF" {
			diffArt = &detail.Artifacts[i]
			break
		}
	}
	if diffArt == nil || !strings.Contains(diffArt.Content, "run_"+run.UID[4:]) {
		t.Fatalf("expected real GIT_DIFF artifact, got %+v", diffArt)
	}

	// 2. Add an inline diff comment
	cmt, err := svc.AddDiffComment(run.UID, diffArt.UID, ".flowdeck-demo/run.md", 8, "NEW", "alice", "请补充边界条件测试说明")
	if err != nil {
		t.Fatalf("AddDiffComment failed: %v", err)
	}
	if cmt.LineNumber != 8 {
		t.Fatalf("unexpected comment: %+v", cmt)
	}

	// 3. Reject at human_gate -> should loop back to implement (Attempt #2) with inline comment injected
	if _, err := svc.DecideHumanGate(context.Background(), run.UID, "REJECT", "需要按批注补充说明", "alice"); err != nil {
		t.Fatalf("DecideHumanGate REJECT failed: %v", err)
	}
	svc.WaitIdle()

	detail2, err := svc.GetRunDetail(run.UID)
	if err != nil {
		t.Fatalf("GetRunDetail after reject: %v", err)
	}
	if detail2.Run.Status != "WAITING_APPROVAL" {
		t.Fatalf("expected WAITING_APPROVAL after rework, got %s", detail2.Run.Status)
	}
	var secondImplement *domain.StageExecution
	for i := range detail2.Stages {
		if detail2.Stages[i].NodeKey == "implement" && detail2.Stages[i].Attempt == 2 {
			secondImplement = &detail2.Stages[i]
			break
		}
	}
	if secondImplement == nil {
		t.Fatalf("expected implement attempt #2 after reject, stages=%+v", detail2.Stages)
	}
	if !strings.Contains(secondImplement.InputPrompt, "请补充边界条件测试说明") {
		t.Fatalf("expected inline comment injected into attempt #2 prompt, got:\n%s", secondImplement.InputPrompt)
	}

	// 4. Approve at human_gate
	approvedRun, err := svc.DecideHumanGate(context.Background(), run.UID, "APPROVE", "LGTM!", "alice")
	if err != nil {
		t.Fatalf("DecideHumanGate APPROVE failed: %v", err)
	}
	if approvedRun.Status != "APPROVED" {
		t.Fatalf("expected APPROVED, got %s", approvedRun.Status)
	}

	// 5. Promote Personal Requirement + Artifacts to Team Space
	teamReq, promotedArts, err := svc.PromoteRequirement(personalReq.UID, "")
	if err != nil {
		t.Fatalf("PromoteRequirement failed: %v", err)
	}
	if teamReq.Scope != domain.ScopeTeam || teamReq.OriginUID != personalReq.UID {
		t.Fatalf("unexpected promoted req: %+v", teamReq)
	}
	if promotedArts == 0 {
		t.Fatalf("expected artifacts to be converged into Team space")
	}
	var teamArtCount int64
	db.Model(&domain.Artifact{}).Where("requirement_uid = ? AND scope = ?", teamReq.UID, domain.ScopeTeam).Count(&teamArtCount)
	if int(teamArtCount) != promotedArts {
		t.Fatalf("expected %d team artifacts, got %d", promotedArts, teamArtCount)
	}
}

func TestWorkflowParallelFanOutFanIn(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	svc := NewWorkflowService(db, t.TempDir(), nil, nil)

	var req domain.Requirement
	if err := db.First(&req).Error; err != nil {
		t.Fatalf("find req: %v", err)
	}

	run, err := svc.StartRun(context.Background(), StartRunInput{
		RequirementUID: req.UID,
		TemplateUID:    "wft_hybrid_delivery",
		DryRun:         true,
	})
	if err != nil {
		t.Fatalf("StartRun hybrid parallel failed: %v", err)
	}
	svc.WaitIdle()

	detail, err := svc.GetRunDetail(run.UID)
	if err != nil {
		t.Fatalf("GetRunDetail failed: %v", err)
	}
	if detail.Run.Status != "WAITING_APPROVAL" {
		t.Fatalf("expected WAITING_APPROVAL, got %s (err=%s)", detail.Run.Status, detail.Run.ErrorMsg)
	}
	seen := map[string]string{}
	for _, st := range detail.Stages {
		seen[st.NodeKey] = st.Status
	}
	if seen["auto_check"] != "COMPLETED" || seen["peer_review"] != "COMPLETED" {
		t.Fatalf("expected both parallel branches COMPLETED, got %+v", seen)
	}
}

func TestWorkflowAutoGateRetryLoop(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	svc := NewWorkflowService(db, t.TempDir(), nil, nil)

	// Custom template: auto_gate fails on first execution (creates marker file), then succeeds on second attempt after looping back to implement!
	tpl := domain.WorkflowTemplate{
		UID:       "wft_test_retry",
		SpaceUID:  "spc_team_default",
		Scope:     domain.ScopeTeam,
		Name:      "Auto-Gate Retry Verification",
		GraphJSON: `{"nodes":[{"key":"implement","name":"编码实现","type":"ai","role":"local-coder","captureDiff":true},{"key":"unit_test","name":"单元测试门禁","type":"auto_gate","cmd":"if [ -f .gate_passed ]; then echo TESTS_OK; else touch .gate_passed; echo FAIL_MISSING_EDGE_CASE >&2; exit 1; fi","maxRetries":2,"retryTarget":"implement"}]}`,
	}
	if err := db.Create(&tpl).Error; err != nil {
		t.Fatalf("create template: %v", err)
	}

	var req domain.Requirement
	if err := db.First(&req).Error; err != nil {
		t.Fatalf("find req: %v", err)
	}

	run, err := svc.StartRun(context.Background(), StartRunInput{
		RequirementUID: req.UID,
		TemplateUID:    tpl.UID,
		DryRun:         true,
	})
	if err != nil {
		t.Fatalf("StartRun failed: %v", err)
	}
	svc.WaitIdle()

	detail, err := svc.GetRunDetail(run.UID)
	if err != nil {
		t.Fatalf("GetRunDetail failed: %v", err)
	}
	if detail.Run.Status != "APPROVED" {
		t.Fatalf("expected APPROVED after auto-retry, got %s (err=%s)", detail.Run.Status, detail.Run.ErrorMsg)
	}

	var implAttempt2 *domain.StageExecution
	var gateAttempt1, gateAttempt2 *domain.StageExecution
	for i := range detail.Stages {
		st := &detail.Stages[i]
		if st.NodeKey == "implement" && st.Attempt == 2 {
			implAttempt2 = st
		}
		if st.NodeKey == "unit_test" && st.Attempt == 1 {
			gateAttempt1 = st
		}
		if st.NodeKey == "unit_test" && st.Attempt == 2 {
			gateAttempt2 = st
		}
	}
	if gateAttempt1 == nil || gateAttempt1.Status != "FAILED" {
		t.Fatalf("expected unit_test attempt #1 FAILED, got %+v", gateAttempt1)
	}
	if implAttempt2 == nil || !strings.Contains(implAttempt2.InputPrompt, "FAIL_MISSING_EDGE_CASE") {
		t.Fatalf("expected implement attempt #2 to receive auto_gate failure log, got %+v", implAttempt2)
	}
	if gateAttempt2 == nil || gateAttempt2.Status != "COMPLETED" {
		t.Fatalf("expected unit_test attempt #2 COMPLETED, got %+v", gateAttempt2)
	}
}
