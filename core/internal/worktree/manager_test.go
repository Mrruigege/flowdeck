package worktree

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorktreeLifecycleAndDiffCapture(t *testing.T) {
	ctx := context.Background()
	repo := t.TempDir()
	dataDir := t.TempDir()

	// Initialize a real git repo with one commit.
	mustGit := func(args ...string) {
		t.Helper()
		if _, err := runGit(ctx, repo, args...); err != nil {
			t.Fatalf("git %v failed: %v", args, err)
		}
	}
	mustGit("init")
	mustGit("config", "user.email", "test@flowdeck.dev")
	mustGit("config", "user.name", "FlowDeck Test")
	if err := os.WriteFile(filepath.Join(repo, "hello.txt"), []byte("line 1\nline 2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit("add", ".")
	mustGit("commit", "-m", "initial commit")

	mgr := NewManager(dataDir)
	ws, err := mgr.Create(ctx, repo, "run_test01")
	if err != nil {
		t.Fatalf("Create worktree failed: %v", err)
	}
	if ws.BranchName != "flowdeck/run_test01" {
		t.Fatalf("unexpected branch: %s", ws.BranchName)
	}

	// Modify an existing file and add a new untracked file in the worktree.
	if err := os.WriteFile(filepath.Join(ws.WorktreePath, "hello.txt"), []byte("line 1\nline 2 updated\nline 3\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ws.WorktreePath, "feature.go"), []byte("package demo\n\nfunc Answer() int { return 42 }\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	snap, err := mgr.CaptureDiff(ctx, ws.WorktreePath, ws.BaseCommit)
	if err != nil {
		t.Fatalf("CaptureDiff failed: %v", err)
	}
	if snap.FilesChanged != 2 {
		t.Fatalf("expected 2 files changed, got %d (%+v)", snap.FilesChanged, snap.Files)
	}
	if !strings.Contains(snap.UnifiedDiff, "+line 2 updated") || !strings.Contains(snap.UnifiedDiff, "feature.go") {
		t.Fatalf("unexpected diff content:\n%s", snap.UnifiedDiff)
	}

	// Ensure original repo stays completely clean!
	origContent, _ := os.ReadFile(filepath.Join(repo, "hello.txt"))
	if string(origContent) != "line 1\nline 2\n" {
		t.Fatalf("main repo was mutated: %q", string(origContent))
	}

	if err := mgr.Remove(ctx, ws.RepoRoot, ws.WorktreePath); err != nil {
		t.Fatalf("Remove failed: %v", err)
	}
}
