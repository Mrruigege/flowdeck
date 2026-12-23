package service

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/worktree"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type ResolvedCapabilities struct {
	Skills             []domain.SkillDefinition `json:"skills"`
	MCPTools           []domain.MCPTool         `json:"mcpTools"`
	Memories           []domain.MemoryItem      `json:"memories"`
	GeneratedContextMD string                   `json:"generatedContextMd"`
	GeneratedMCPJSON   string                   `json:"generatedMcpJson"`
}

type SessionSnapshot struct {
	Session  domain.WorkspaceSession `json:"session"`
	Diff     *worktree.DiffSnapshot  `json:"diff"`
	Comments []domain.DiffComment    `json:"comments"`
}

// WorkspaceService powers the local Worktree workbench.
type WorkspaceService struct {
	db       *gorm.DB
	dataDir  string
	wtMgr    *worktree.Manager
	registry *executor.Registry
}

func NewWorkspaceService(db *gorm.DB, dataDir string, reg *executor.Registry) *WorkspaceService {
	if reg == nil {
		reg = executor.NewRegistry()
	}
	return &WorkspaceService{
		db:       db,
		dataDir:  dataDir,
		wtMgr:    worktree.NewManager(dataDir),
		registry: reg,
	}
}

func (w *WorkspaceService) WorktreeManager() *worktree.Manager {
	return w.wtMgr
}

// ==================== Local Repositories ====================

func (w *WorkspaceService) AddLocalRepo(ctx context.Context, path, projectUID string) (*domain.LocalRepo, error) {
	root, name, branch, err := w.wtMgr.DetectRepo(ctx, path)
	if err != nil {
		return nil, err
	}
	var existing domain.LocalRepo
	if w.db.Where("repo_path = ?", root).First(&existing).Error == nil {
		_ = w.db.Model(&existing).Updates(map[string]any{
			"name":        name,
			"base_branch": branch,
			"project_uid": fallback(projectUID, existing.ProjectUID),
		}).Error
		_ = w.db.Where("uid = ?", existing.UID).First(&existing).Error
		return &existing, nil
	}
	repo := domain.LocalRepo{
		UID:        "lrp_" + uuid.NewString()[:8],
		Name:       name,
		RepoPath:   root,
		BaseBranch: branch,
		ProjectUID: strings.TrimSpace(projectUID),
	}
	if err := w.db.Create(&repo).Error; err != nil {
		return nil, err
	}
	return &repo, nil
}

func (w *WorkspaceService) ListLocalRepos() ([]domain.LocalRepo, error) {
	var list []domain.LocalRepo
	err := w.db.Order("id ASC").Find(&list).Error
	return list, err
}

func (w *WorkspaceService) DeleteLocalRepo(uid string) error {
	return w.db.Where("uid = ?", uid).Delete(&domain.LocalRepo{}).Error
}

// ==================== Workspace Sessions (First-Class Orca Worktrees) ====================

type CreateSessionInput struct {
	Title           string `json:"title"`
	RepoPath        string `json:"repoPath"`
	AgentCommand    string `json:"agentCommand"` // shell | claude | codex | gemini
	Mode            string `json:"mode"`         // FREE | TEAM_TASK
	ProjectUID      string `json:"projectUid"`
	RequirementUID  string `json:"requirementUid"`
	RequirementCode string `json:"requirementCode"`
	ExtraContextMD  string `json:"extraContextMd"`
}

func (w *WorkspaceService) CreateSession(ctx context.Context, in CreateSessionInput, localAddr string) (*domain.WorkspaceSession, error) {
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = "Worktree " + time.Now().Format("15:04")
	}
	sessUID := "ws_" + uuid.NewString()[:8]

	repoPath := strings.TrimSpace(in.RepoPath)
	repoName := ""
	if repoPath == "" {
		// Provision an instant local scratch git repo so developers can explore immediately even without picking a path.
		scratchDir, err := w.initScratchRepo(ctx, sessUID, title)
		if err != nil {
			return nil, fmt.Errorf("init scratch repo: %w", err)
		}
		repoPath = scratchDir
		repoName = "scratch-lab"
	} else {
		root, name, _, err := w.wtMgr.DetectRepo(ctx, repoPath)
		if err != nil {
			return nil, err
		}
		repoPath = root
		repoName = name
		_, _ = w.AddLocalRepo(ctx, root, in.ProjectUID)
	}

	ws, err := w.wtMgr.Create(ctx, repoPath, sessUID)
	if err != nil {
		return nil, fmt.Errorf("create worktree: %w", err)
	}

	// Materialize local capability overlay into `.flowdeck/` (git-excluded!)
	resolved := w.GetResolvedCapabilities(localAddr)
	ctxMD := resolved.GeneratedContextMD
	if strings.TrimSpace(in.ExtraContextMD) != "" {
		ctxMD = in.ExtraContextMD + "\n\n---\n\n" + ctxMD
	}
	_ = w.wtMgr.WriteContextOverlay(ctx, ws.WorktreePath, ctxMD, resolved.GeneratedMCPJSON)

	now := time.Now().UTC()
	sess := domain.WorkspaceSession{
		UID:             sessUID,
		Title:           title,
		RepoName:        repoName,
		RepoPath:        ws.RepoRoot,
		WorktreePath:    ws.WorktreePath,
		BranchName:      ws.BranchName,
		BaseCommit:      ws.BaseCommit,
		Mode:            fallback(strings.ToUpper(strings.TrimSpace(in.Mode)), "FREE"),
		Status:          "ACTIVE",
		AgentCommand:    fallback(strings.TrimSpace(in.AgentCommand), "shell"),
		ProjectUID:      strings.TrimSpace(in.ProjectUID),
		RequirementUID:  strings.TrimSpace(in.RequirementUID),
		RequirementCode: strings.TrimSpace(in.RequirementCode),
		LastActiveAt:    &now,
	}
	if err := w.db.Create(&sess).Error; err != nil {
		return nil, err
	}
	return &sess, nil
}

func (w *WorkspaceService) ListSessions() ([]domain.WorkspaceSession, error) {
	var list []domain.WorkspaceSession
	err := w.db.Where("status != ?", "ARCHIVED").Order("COALESCE(last_active_at, created_at) DESC, id DESC").Find(&list).Error
	return list, err
}

func (w *WorkspaceService) GetSession(uid string) (*domain.WorkspaceSession, error) {
	var s domain.WorkspaceSession
	if err := w.db.Where("uid = ?", uid).First(&s).Error; err != nil {
		return nil, fmt.Errorf("workspace session not found")
	}
	return &s, nil
}

func (w *WorkspaceService) GetSessionSnapshot(ctx context.Context, uid string) (*SessionSnapshot, error) {
	sess, err := w.GetSession(uid)
	if err != nil {
		return nil, err
	}
	diff, err := w.wtMgr.CaptureDiff(ctx, sess.WorktreePath, sess.BaseCommit)
	if err != nil {
		diff = &worktree.DiffSnapshot{Files: []worktree.DiffFileStat{}}
	}
	var comments []domain.DiffComment
	_ = w.db.Where("run_uid = ?", sess.UID).Order("id ASC").Find(&comments).Error
	return &SessionSnapshot{
		Session:  *sess,
		Diff:     diff,
		Comments: comments,
	}, nil
}

func (w *WorkspaceService) AddSessionComment(sessUID, filePath string, lineNumber int, side, author, body string) (*domain.DiffComment, error) {
	if _, err := w.GetSession(sessUID); err != nil {
		return nil, err
	}
	if strings.TrimSpace(filePath) == "" || strings.TrimSpace(body) == "" {
		return nil, fmt.Errorf("filePath and body are required")
	}
	c := domain.DiffComment{
		UID:         "cmt_" + uuid.NewString()[:8],
		RunUID:      sessUID,
		ArtifactUID: "live_diff",
		FilePath:    strings.TrimSpace(filePath),
		LineNumber:  lineNumber,
		Side:        fallback(strings.ToUpper(strings.TrimSpace(side)), "NEW"),
		Author:      fallback(strings.TrimSpace(author), "developer"),
		Body:        strings.TrimSpace(body),
	}
	if err := w.db.Create(&c).Error; err != nil {
		return nil, err
	}
	return &c, nil
}

func (w *WorkspaceService) CommitSession(ctx context.Context, uid, message string) (string, error) {
	sess, err := w.GetSession(uid)
	if err != nil {
		return "", err
	}
	sha, err := w.wtMgr.CommitAll(ctx, sess.WorktreePath, message)
	if err != nil {
		return "", err
	}
	now := time.Now().UTC()
	_ = w.db.Model(sess).Update("last_active_at", &now).Error
	return sha, nil
}

func (w *WorkspaceService) DeleteSession(ctx context.Context, uid string, removeWorktree bool) error {
	sess, err := w.GetSession(uid)
	if err != nil {
		return err
	}
	if removeWorktree && sess.WorktreePath != "" {
		_ = w.wtMgr.Remove(ctx, sess.RepoPath, sess.WorktreePath)
	}
	return w.db.Where("uid = ?", uid).Delete(&domain.WorkspaceSession{}).Error
}

// RunSessionAgent runs an interactive coding/review prompt directly inside the Worktree
// with merged Team+Local Capabilities AND any unresolved inline Diff comments automatically injected!
func (w *WorkspaceService) RunSessionAgent(
	ctx context.Context,
	sessUID, botUID, userPrompt string,
	dryRun bool,
	localAddr string,
	emit func(executor.StreamEvent),
) (string, error) {
	sess, err := w.GetSession(sessUID)
	if err != nil {
		return "", err
	}
	var bot domain.BotAgent
	if strings.TrimSpace(botUID) != "" {
		_ = w.db.Where("uid = ?", botUID).First(&bot).Error
	}
	if bot.ID == 0 {
		_ = w.db.Where("enabled = ?", true).Order("id ASC").First(&bot).Error
	}

	resolved := w.GetResolvedCapabilities(localAddr)
	_ = w.wtMgr.WriteContextOverlay(ctx, sess.WorktreePath, resolved.GeneratedContextMD, resolved.GeneratedMCPJSON)

	var comments []domain.DiffComment
	_ = w.db.Where("run_uid = ? AND resolved = ?", sess.UID, false).Order("id ASC").Find(&comments).Error

	var promptBuf strings.Builder
	promptBuf.WriteString(fmt.Sprintf("# Worktree Session: %s (%s)\n", sess.Title, sess.BranchName))
	if len(comments) > 0 {
		promptBuf.WriteString("\n【审阅打回意见 / 未解决行内 Diff 批注】\n")
		for _, c := range comments {
			promptBuf.WriteString(fmt.Sprintf("- [%s:%d (%s)] %s\n", c.FilePath, c.LineNumber, c.Side, c.Body))
		}
	}
	promptBuf.WriteString("\n## 开发者指令\n" + strings.TrimSpace(userPrompt))

	execKind := bot.ExecutorKind
	if execKind == "" {
		execKind = domain.ExecutorLocalCLI
	}
	execImpl, err := w.registry.Resolve(execKind, dryRun)
	if err != nil {
		return "", err
	}

	var out strings.Builder
	err = execImpl.Execute(ctx, executor.ExecutionRequest{
		RunUID:       sess.UID,
		NodeKey:      "implement",
		NodeName:     sess.Title,
		Prompt:       PrependMemoryRulesToPrompt(w.db, "", promptBuf.String()),
		WorkDir:      sess.WorktreePath,
		SystemPrompt: composeBotSystemPrompt(w.db, &bot) + "\n\n" + resolved.GeneratedContextMD,
		Provider:     bot.Provider,
		Model:        bot.Model,
		BaseURL:      bot.BaseURL,
		APIKeyEnv:    bot.APIKeyEnv,
		DryRun:       dryRun,
		Attempt:      1,
	}, func(ev executor.StreamEvent) {
		if ev.Type == "text" {
			out.WriteString(ev.Content)
		}
		if emit != nil {
			emit(ev)
		}
	})
	return strings.TrimSpace(out.String()), err
}

// GetResolvedCapabilities computes the live local Skills, MCP tools, and pinned Memories overlay.
func (w *WorkspaceService) GetResolvedCapabilities(localAddr string) ResolvedCapabilities {
	var skills []domain.SkillDefinition
	_ = w.db.Where("enabled = ?", true).Order("id ASC").Find(&skills).Error

	var tools []domain.MCPTool
	_ = w.db.Where("enabled = ?", true).Order("id ASC").Find(&tools).Error

	var memories []domain.MemoryItem
	_ = w.db.Where("pinned = ?", true).
		Order("id ASC").
		Find(&memories).Error

	var ctxBuf strings.Builder
	ctxBuf.WriteString("# FlowDeck Resolved Runtime Context\n")
	if len(memories) > 0 {
		ctxBuf.WriteString("\n## Memories\n")
		for _, m := range memories {
			ctxBuf.WriteString(fmt.Sprintf("- %s: %s\n", m.Title, m.Content))
		}
	}
	if len(skills) > 0 {
		ctxBuf.WriteString("\n## Active Skills\n")
		for _, sk := range skills {
			ctxBuf.WriteString(fmt.Sprintf("\n### %s (`%s`)\n%s\n", sk.Name, sk.Code, sk.ContentMd))
		}
	}

	mcpServers := map[string]any{
		"flowdeck-local": map[string]any{
			"type": "http",
			"url":  fmt.Sprintf("http://%s/api/v1/mcp/rpc", fallback(localAddr, "127.0.0.1:18420")),
		},
	}
	mcpBytes, _ := json.MarshalIndent(map[string]any{"mcpServers": mcpServers}, "", "  ")

	return ResolvedCapabilities{
		Skills:             skills,
		MCPTools:           tools,
		Memories:           memories,
		GeneratedContextMD: ctxBuf.String(),
		GeneratedMCPJSON:   string(mcpBytes),
	}
}

func (w *WorkspaceService) initScratchRepo(ctx context.Context, sessUID, title string) (string, error) {
	repoDir := filepath.Join(w.dataDir, "scratch-repos", sessUID)
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		return "", err
	}
	readme := fmt.Sprintf("# %s\n\nLocal FlowDeck scratch worktree repository.\n", title)
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte(readme), 0o644); err != nil {
		return "", err
	}
	cmds := [][]string{
		{"init"},
		{"config", "user.email", "dev@flowdeck.local"},
		{"config", "user.name", "FlowDeck Developer"},
		{"add", "."},
		{"commit", "-m", "chore: init scratch workspace"},
	}
	for _, args := range cmds {
		cmd := exec.CommandContext(ctx, "git", args...)
		cmd.Dir = repoDir
		if out, err := cmd.CombinedOutput(); err != nil {
			return "", fmt.Errorf("git %v: %w (%s)", args, err, strings.TrimSpace(string(out)))
		}
	}
	return repoDir, nil
}
