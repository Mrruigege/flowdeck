package worktree

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

type Workspace struct {
	RepoRoot     string
	WorktreePath string
	BranchName   string
	BaseCommit   string
}

type DiffFileStat struct {
	Path      string `json:"path"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
}

type DiffSnapshot struct {
	UnifiedDiff  string         `json:"unifiedDiff"`
	FilesChanged int            `json:"filesChanged"`
	Additions    int            `json:"additions"`
	Deletions    int            `json:"deletions"`
	Files        []DiffFileStat `json:"files"`
}

type Manager struct {
	BaseDir string
}

func NewManager(dataDir string) *Manager {
	return &Manager{
		BaseDir: filepath.Join(dataDir, "worktrees"),
	}
}

// Create provisions an isolated git worktree on a dedicated branch `flowdeck/<runUID>`.
func (m *Manager) Create(ctx context.Context, repoPath, runUID string) (*Workspace, error) {
	repoPath = strings.TrimSpace(repoPath)
	if repoPath == "" {
		return nil, fmt.Errorf("repoPath is empty")
	}
	root, err := runGit(ctx, repoPath, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, fmt.Errorf("not a git repository (%s): %w", repoPath, err)
	}
	root = strings.TrimSpace(root)

	baseCommit, err := runGit(ctx, root, "rev-parse", "HEAD")
	if err != nil {
		return nil, fmt.Errorf("git repo has no commits yet (%s): %w", root, err)
	}
	baseCommit = strings.TrimSpace(baseCommit)

	if err := os.MkdirAll(m.BaseDir, 0o755); err != nil {
		return nil, fmt.Errorf("mkdir worktrees dir: %w", err)
	}

	safeName := strings.NewReplacer("/", "-", " ", "-", "..", "").Replace(runUID)
	wtPath := filepath.Join(m.BaseDir, safeName)
	branch := "flowdeck/" + safeName

	// Remove stale directory if left over from an earlier crash.
	if _, statErr := os.Stat(wtPath); statErr == nil {
		_, _ = runGit(ctx, root, "worktree", "remove", "--force", wtPath)
		_ = os.RemoveAll(wtPath)
	}

	if _, err := runGit(ctx, root, "worktree", "add", "-B", branch, wtPath, baseCommit); err != nil {
		return nil, fmt.Errorf("git worktree add failed: %w", err)
	}

	return &Workspace{
		RepoRoot:     root,
		WorktreePath: wtPath,
		BranchName:   branch,
		BaseCommit:   baseCommit,
	}, nil
}

// CaptureDiff captures the full unified diff (including newly created untracked files) in worktreePath.
func (m *Manager) CaptureDiff(ctx context.Context, worktreePath, baseCommit string) (*DiffSnapshot, error) {
	if strings.TrimSpace(worktreePath) == "" {
		return &DiffSnapshot{}, nil
	}
	// Mark untracked files with intent-to-add so `git diff` includes them cleanly without committing.
	_, _ = runGit(ctx, worktreePath, "add", "-N", ".")

	ref := strings.TrimSpace(baseCommit)
	if ref == "" {
		ref = "HEAD"
	}

	diffText, err := runGit(ctx, worktreePath, "diff", "--no-color", ref)
	if err != nil {
		return nil, fmt.Errorf("git diff failed: %w", err)
	}

	numstatRaw, _ := runGit(ctx, worktreePath, "diff", "--numstat", ref)
	snap := &DiffSnapshot{
		UnifiedDiff: diffText,
		Files:       []DiffFileStat{},
	}
	for _, line := range strings.Split(strings.TrimSpace(numstatRaw), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) < 3 {
			continue
		}
		add, _ := strconv.Atoi(parts[0])
		del, _ := strconv.Atoi(parts[1])
		snap.Files = append(snap.Files, DiffFileStat{
			Path:      parts[2],
			Additions: add,
			Deletions: del,
		})
		snap.Additions += add
		snap.Deletions += del
	}
	snap.FilesChanged = len(snap.Files)
	return snap, nil
}

// Remove deletes a worktree directory and unregisters it from git.
func (m *Manager) Remove(ctx context.Context, repoRoot, worktreePath string) error {
	if strings.TrimSpace(worktreePath) == "" {
		return nil
	}
	if strings.TrimSpace(repoRoot) != "" {
		_, _ = runGit(ctx, repoRoot, "worktree", "remove", "--force", worktreePath)
	}
	return os.RemoveAll(worktreePath)
}

func runGit(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return "", fmt.Errorf("%w: %s", err, msg)
		}
		return "", err
	}
	return stdout.String(), nil
}
