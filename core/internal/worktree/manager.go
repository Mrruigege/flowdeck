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

// ApplyResult describes the outcome of committing worktree changes and merging them back into the original repo.
type ApplyResult struct {
	BranchName   string `json:"branchName"`
	TargetBranch string `json:"targetBranch"`
	CommitSHA    string `json:"commitSha,omitempty"`
	FilesChanged int    `json:"filesChanged"`
	Merged       bool   `json:"merged"`
	NeedsManual  bool   `json:"needsManual,omitempty"`
	Message      string `json:"message"`
}

// ApplyToRepo safely commits any pending edits inside worktreePath onto branchName,
// then merges branchName back into repoRoot's current branch if repoRoot is clean.
// If repoRoot has uncommitted tracked changes or a merge conflict, it aborts cleanly
// without touching user edits and returns NeedsManual=true with exact instructions.
func (m *Manager) ApplyToRepo(ctx context.Context, repoRoot, worktreePath, branchName, commitMessage string) (*ApplyResult, error) {
	repoRoot = strings.TrimSpace(repoRoot)
	worktreePath = strings.TrimSpace(worktreePath)
	branchName = strings.TrimSpace(branchName)
	if repoRoot == "" || branchName == "" {
		return nil, fmt.Errorf("repoRoot and branchName are required")
	}

	targetBranchOut, err := runGit(ctx, repoRoot, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return nil, fmt.Errorf("inspect original repo branch: %w", err)
	}
	targetBranch := strings.TrimSpace(targetBranchOut)
	if targetBranch == "" || targetBranch == "HEAD" {
		targetBranch = "HEAD"
	}

	var commitSHA string
	if worktreePath != "" {
		if st, statErr := os.Stat(worktreePath); statErr == nil && st.IsDir() {
			statusRaw, _ := runGit(ctx, worktreePath, "status", "--porcelain")
			if strings.TrimSpace(statusRaw) != "" {
				msg := strings.TrimSpace(commitMessage)
				if msg == "" {
					msg = "feat: apply FlowDeck workflow changes"
				}
				sha, cErr := m.CommitAll(ctx, worktreePath, msg)
				if cErr != nil {
					return nil, fmt.Errorf("commit worktree changes: %w", cErr)
				}
				commitSHA = sha
			} else {
				shaOut, _ := runGit(ctx, worktreePath, "rev-parse", "--short", "HEAD")
				commitSHA = strings.TrimSpace(shaOut)
			}
		}
	}

	if commitSHA == "" {
		shaOut, _ := runGit(ctx, repoRoot, "rev-parse", "--short", branchName)
		commitSHA = strings.TrimSpace(shaOut)
	}

	// Check if branchName has commits ahead of repoRoot HEAD
	aheadRaw, err := runGit(ctx, repoRoot, "rev-list", "--count", "HEAD.."+branchName)
	if err != nil {
		return nil, fmt.Errorf("compare branch %s against HEAD: %w", branchName, err)
	}
	aheadCount, _ := strconv.Atoi(strings.TrimSpace(aheadRaw))
	if aheadCount == 0 {
		return &ApplyResult{
			BranchName:   branchName,
			TargetBranch: targetBranch,
			CommitSHA:    commitSHA,
			FilesChanged: 0,
			Merged:       true,
			Message:      fmt.Sprintf("原仓库分支 %s 已包含全部改动（或本次无新增文件变更）", targetBranch),
		}, nil
	}

	// Count changed files between HEAD and branchName
	filesRaw, _ := runGit(ctx, repoRoot, "diff", "--name-only", "HEAD..."+branchName)
	filesChanged := 0
	for _, line := range strings.Split(strings.TrimSpace(filesRaw), "\n") {
		if strings.TrimSpace(line) != "" {
			filesChanged++
		}
	}

	// Guard: do not merge if original repo has uncommitted tracked modifications
	dirtyRaw, _ := runGit(ctx, repoRoot, "status", "--porcelain", "--untracked-files=no")
	if strings.TrimSpace(dirtyRaw) != "" {
		return &ApplyResult{
			BranchName:   branchName,
			TargetBranch: targetBranch,
			CommitSHA:    commitSHA,
			FilesChanged: filesChanged,
			Merged:       false,
			NeedsManual:  true,
			Message:      fmt.Sprintf("改动已安全提交到分支 %s (%s)，但原仓库有未提交修改未自动合并；请先提交/暂存原仓库改动后点击「合并到原仓库」或执行 git merge %s", branchName, commitSHA, branchName),
		}, nil
	}

	// Merge into original repo's current branch
	if _, mergeErr := runGit(ctx, repoRoot, "merge", "--no-edit", branchName); mergeErr != nil {
		_, _ = runGit(ctx, repoRoot, "merge", "--abort")
		return &ApplyResult{
			BranchName:   branchName,
			TargetBranch: targetBranch,
			CommitSHA:    commitSHA,
			FilesChanged: filesChanged,
			Merged:       false,
			NeedsManual:  true,
			Message:      fmt.Sprintf("改动已提交到分支 %s (%s)，但自动合并到 %s 时存在冲突（已安全取消合并），请在原仓库执行 git merge %s 解决冲突", branchName, commitSHA, targetBranch, branchName),
		}, nil
	}

	newHead, _ := runGit(ctx, repoRoot, "rev-parse", "--short", "HEAD")
	if strings.TrimSpace(newHead) != "" {
		commitSHA = strings.TrimSpace(newHead)
	}
	return &ApplyResult{
		BranchName:   branchName,
		TargetBranch: targetBranch,
		CommitSHA:    commitSHA,
		FilesChanged: filesChanged,
		Merged:       true,
		Message:      fmt.Sprintf("已自动合并 %d 个文件改动到原仓库分支 %s（commit %s）", filesChanged, targetBranch, commitSHA),
	}, nil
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
