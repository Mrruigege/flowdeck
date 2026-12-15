package worktree

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestApplyToRepoCommitsAndMergesCleanly(t *testing.T) {
	ctx := context.Background()
	repoDir := t.TempDir()
	dataDir := t.TempDir()

	if _, err := runGit(ctx, repoDir, "init", "-b", "main"); err != nil {
		t.Fatalf("git init: %v", err)
	}
	_, _ = runGit(ctx, repoDir, "config", "user.email", "test@flowdeck.dev")
	_, _ = runGit(ctx, repoDir, "config", "user.name", "FlowDeck Test")
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("# demo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _ = runGit(ctx, repoDir, "add", ".")
	if _, err := runGit(ctx, repoDir, "commit", "-m", "initial commit"); err != nil {
		t.Fatalf("git commit: %v", err)
	}

	mgr := NewManager(dataDir)
	ws, err := mgr.Create(ctx, repoDir, "run_apply_ok")
	if err != nil {
		t.Fatalf("Create worktree: %v", err)
	}

	// Simulate an AI Bot writing a brand-new controller file inside the isolated worktree
	newFile := filepath.Join(ws.WorktreePath, "hello.go")
	if err := os.WriteFile(newFile, []byte("package main\nfunc Hello() string { return \"world\" }\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Apply back to original repo
	res, err := mgr.ApplyToRepo(ctx, ws.RepoRoot, ws.WorktreePath, ws.BranchName, "feat(FD-101): add hello")
	if err != nil {
		t.Fatalf("ApplyToRepo failed: %v", err)
	}
	if !res.Merged || res.NeedsManual || res.FilesChanged != 1 || res.CommitSHA == "" {
		t.Fatalf("unexpected ApplyResult: %+v", res)
	}

	// Verify hello.go now exists directly in the original repository!
	gotBytes, err := os.ReadFile(filepath.Join(repoDir, "hello.go"))
	if err != nil {
		t.Fatalf("expected hello.go to be merged into original repo: %v", err)
	}
	if !strings.Contains(string(gotBytes), `return "world"`) {
		t.Fatalf("unexpected merged file content: %s", string(gotBytes))
	}
}

func TestApplyToRepoProtectsDirtyOriginalRepo(t *testing.T) {
	ctx := context.Background()
	repoDir := t.TempDir()
	dataDir := t.TempDir()

	_, _ = runGit(ctx, repoDir, "init", "-b", "main")
	_, _ = runGit(ctx, repoDir, "config", "user.email", "test@flowdeck.dev")
	_, _ = runGit(ctx, repoDir, "config", "user.name", "FlowDeck Test")
	_ = os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("# demo\n"), 0o644)
	_, _ = runGit(ctx, repoDir, "add", ".")
	_, _ = runGit(ctx, repoDir, "commit", "-m", "init")

	mgr := NewManager(dataDir)
	ws, err := mgr.Create(ctx, repoDir, "run_apply_dirty")
	if err != nil {
		t.Fatalf("Create worktree: %v", err)
	}
	_ = os.WriteFile(filepath.Join(ws.WorktreePath, "feature.go"), []byte("package main\n"), 0o644)

	// User has uncommitted tracked edits in the original repo
	_ = os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("# dirty local edit\n"), 0o644)

	res, err := mgr.ApplyToRepo(ctx, ws.RepoRoot, ws.WorktreePath, ws.BranchName, "feat: add feature")
	if err != nil {
		t.Fatalf("ApplyToRepo failed: %v", err)
	}
	if res.Merged || !res.NeedsManual || res.CommitSHA == "" {
		t.Fatalf("expected safe NeedsManual=true for dirty repo, got: %+v", res)
	}
	// Verify user's dirty edit in original repo is untouched
	raw, _ := os.ReadFile(filepath.Join(repoDir, "README.md"))
	if string(raw) != "# dirty local edit\n" {
		t.Fatalf("original repo dirty edit was altered: %q", string(raw))
	}
}
