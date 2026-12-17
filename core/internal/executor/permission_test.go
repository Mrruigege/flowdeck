package executor

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestBuildCommand_PermissionModes(t *testing.T) {
	exec := NewLocalCLIExecutor()

	// Claude: review -> plan, auto -> bypassPermissions, turbo -> --dangerously-skip-permissions
	_, claudeReview := exec.buildCommand("claude", ExecutionRequest{Prompt: "hi", PermissionMode: PermissionReview})
	if !slices.Contains(claudeReview, "plan") {
		t.Fatalf("expected claude review mode to use plan, got %v", claudeReview)
	}
	_, claudeAuto := exec.buildCommand("claude", ExecutionRequest{Prompt: "hi", PermissionMode: PermissionAuto})
	if !slices.Contains(claudeAuto, "bypassPermissions") {
		t.Fatalf("expected claude auto mode to use bypassPermissions, got %v", claudeAuto)
	}
	_, claudeTurbo := exec.buildCommand("claude", ExecutionRequest{Prompt: "hi", PermissionMode: PermissionTurbo})
	if !slices.Contains(claudeTurbo, "--dangerously-skip-permissions") {
		t.Fatalf("expected claude turbo mode to use --dangerously-skip-permissions, got %v", claudeTurbo)
	}

	// Codex: review -> read-only, auto -> workspace-write (even with empty WorkDir!), turbo -> dangerously-bypass
	_, codexReview := exec.buildCommand("codex", ExecutionRequest{Prompt: "hi", PermissionMode: PermissionReview})
	if !slices.Contains(codexReview, "read-only") {
		t.Fatalf("expected codex review mode to use read-only, got %v", codexReview)
	}
	_, codexAuto := exec.buildCommand("codex", ExecutionRequest{Prompt: "hi", PermissionMode: PermissionAuto})
	if !slices.Contains(codexAuto, "workspace-write") {
		t.Fatalf("expected codex auto mode to always pass workspace-write even with empty WorkDir, got %v", codexAuto)
	}
	_, codexTurbo := exec.buildCommand("codex", ExecutionRequest{Prompt: "hi", PermissionMode: PermissionTurbo})
	if !slices.Contains(codexTurbo, "--dangerously-bypass-approvals-and-sandbox") {
		t.Fatalf("expected codex turbo mode to bypass sandbox, got %v", codexTurbo)
	}
	_, codexResumeTurbo := exec.buildCommand("codex", ExecutionRequest{
		Prompt:          "continue",
		ResumeSessionID: "thr_123",
		PermissionMode:  PermissionTurbo,
	})
	if !slices.Contains(codexResumeTurbo, "--dangerously-bypass-approvals-and-sandbox") {
		t.Fatalf("expected codex resume turbo mode to bypass sandbox, got %v", codexResumeTurbo)
	}
}

func TestPermissionBroker_InteractiveDecision(t *testing.T) {
	broker := &PermissionBroker{pending: make(map[string]*PendingPermission)}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	createdID := make(chan string, 1)
	decCh := make(chan PermissionDecision, 1)
	go func() {
		dec := broker.Request(ctx, PendingPermission{
			RunUID:   "cht_1",
			ToolName: "edit_file",
			Title:    "修改 main.go",
		}, func(p PendingPermission) {
			createdID <- p.ID
		})
		decCh <- dec
	}()

	id := <-createdID
	if !broker.Decide(id, DecisionAllowOnce) {
		t.Fatalf("expected Decide(%s) to succeed", id)
	}
	if got := <-decCh; got != DecisionAllowOnce {
		t.Fatalf("expected DecisionAllowOnce, got %s", got)
	}
}
