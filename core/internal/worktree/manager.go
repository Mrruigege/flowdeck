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

// CommitAll stages and commits all current modifications inside a worktree.
func (m *Manager) CommitAll(ctx context.Context, worktreePath, message string) (string, error) {
	if strings.TrimSpace(worktreePath) == "" {
		return "", fmt.Errorf("worktreePath is empty")
	}
	msg := strings.TrimSpace(message)
	if msg == "" {
		return "", fmt.Errorf("commit message is required")
	}
	if _, err := runGit(ctx, worktreePath, "add", "-A"); err != nil {
		return "", fmt.Errorf("git add failed: %w", err)
	}
	if _, err := runGit(ctx, worktreePath, "commit", "-m", msg); err != nil {
		return "", fmt.Errorf("git commit failed: %w", err)
	}
	sha, _ := runGit(ctx, worktreePath, "rev-parse", "--short", "HEAD")
	return strings.TrimSpace(sha), nil
}

// DetectRepo validates a local Git directory and returns its root path, folder name, and current branch.
func (m *Manager) DetectRepo(ctx context.Context, path string) (root, name, branch string, err error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", "", "", fmt.Errorf("repo path is empty")
	}
	rootOut, err := runGit(ctx, path, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", "", "", fmt.Errorf("not a valid git repository (%s): %w", path, err)
	}
	root = strings.TrimSpace(rootOut)
	name = filepath.Base(root)
	brOut, brErr := runGit(ctx, root, "rev-parse", "--abbrev-ref", "HEAD")
	if brErr == nil {
		branch = strings.TrimSpace(brOut)
	}
	if branch == "" || branch == "HEAD" {
		branch = "main"
	}
	return root, name, branch, nil
}

// WriteContextOverlay writes merged Team+Local capabilities (.flowdeck/context.md & .flowdeck/mcp-gateway.json)
// into a worktree and registers `.flowdeck/` in git's local exclude file so `git diff` stays clean.
func (m *Manager) WriteContextOverlay(ctx context.Context, worktreePath, contextMD, mcpJSON string) error {
	if strings.TrimSpace(worktreePath) == "" {
		return nil
	}
	dir := filepath.Join(worktreePath, ".flowdeck")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if contextMD != "" {
		_ = os.WriteFile(filepath.Join(dir, "context.md"), []byte(contextMD), 0o644)
	}
	if mcpJSON != "" {
		_ = os.WriteFile(filepath.Join(dir, "mcp-gateway.json"), []byte(mcpJSON), 0o644)
	}
	// Exclude .flowdeck/ via git info/exclude so git status & diff remain completely clean.
	gitDirOut, err := runGit(ctx, worktreePath, "rev-parse", "--git-common-dir")
	if err == nil {
		gitDir := strings.TrimSpace(gitDirOut)
		if !filepath.IsAbs(gitDir) {
			gitDir = filepath.Join(worktreePath, gitDir)
		}
		excludePath := filepath.Join(gitDir, "info", "exclude")
		_ = os.MkdirAll(filepath.Dir(excludePath), 0o755)
		existing, _ := os.ReadFile(excludePath)
		if !strings.Contains(string(existing), ".flowdeck/") {
			f, openErr := os.OpenFile(excludePath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
			if openErr == nil {
				_, _ = f.WriteString("\n# FlowDeck runtime capability overlay\n.flowdeck/\n")
				_ = f.Close()
			}
		}
	}
	return nil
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
