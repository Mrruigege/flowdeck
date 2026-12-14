package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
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
	TeamServerURL      string                   `json:"teamServerUrl,omitempty"`
	Skills             []domain.SkillDefinition `json:"skills"`
	MCPTools           []domain.MCPTool         `json:"mcpTools"`
	Memories           []domain.MemoryItem      `json:"memories"`
	GeneratedContextMD string                   `json:"generatedContextMd"`
	GeneratedMCPJSON   string                   `json:"generatedMcpJson"`
}

type TeamSyncResult struct {
	ServerURL      string `json:"serverUrl"`
	SyncedSkills   int    `json:"syncedSkills"`
	SyncedMCPTools int    `json:"syncedMcpTools"`
	SyncedMemories int    `json:"syncedMemories"`
	SyncedProjects int    `json:"syncedProjects"`
	SyncedAt       string `json:"syncedAt"`
}

type SessionSnapshot struct {
	Session  domain.WorkspaceSession `json:"session"`
	Diff     *worktree.DiffSnapshot  `json:"diff"`
	Comments []domain.DiffComment    `json:"comments"`
}

// WorkspaceService powers the local Orca-style Worktree workbench AND its integration with Team Control Plane
// (Capability Pull/Overlay, Task Checkout Team->Local, and Session Publish Local->Team).
type WorkspaceService struct {
	db       *gorm.DB
	dataDir  string
	wtMgr    *worktree.Manager
	registry *executor.Registry
	client   *http.Client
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
		client:   &http.Client{Timeout: 15 * time.Second},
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

func (w *WorkspaceService) CreateSession(ctx context.Context, in CreateSessionInput, localAddr, teamURL string) (*domain.WorkspaceSession, error) {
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

	// Materialize merged Team Baseline + Local Overlay into `.flowdeck/` (git-excluded!)
	resolved := w.GetResolvedCapabilities(localAddr, teamURL)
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
	localAddr, teamURL string,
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

	resolved := w.GetResolvedCapabilities(localAddr, teamURL)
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
		Prompt:       promptBuf.String(),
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

// ==================== Team <-> Local Integration (Sync, Overlay, Checkout, Publish) ====================

// GetResolvedCapabilities computes the live merged Team Baseline + Local Personal Overlay.
func (w *WorkspaceService) GetResolvedCapabilities(localAddr, teamURL string) ResolvedCapabilities {
	var skills []domain.SkillDefinition
	_ = w.db.Where("enabled = ?", true).Order("CASE WHEN scope = 'TEAM' THEN 0 ELSE 1 END, id ASC").Find(&skills).Error

	var tools []domain.MCPTool
	_ = w.db.Where("enabled = ?", true).Order("CASE WHEN scope = 'TEAM' THEN 0 ELSE 1 END, id ASC").Find(&tools).Error

	var memories []domain.MemoryItem
	_ = w.db.Where("pinned = ?", true).
		Order("CASE WHEN layer = 'TEAM_GLOBAL' THEN 0 WHEN layer = 'TEAM_PROJECT' THEN 1 ELSE 2 END, id ASC").
		Find(&memories).Error

	var ctxBuf strings.Builder
	ctxBuf.WriteString("# FlowDeck Resolved Runtime Context (Team Baseline + Local Overlay)\n")
	if len(memories) > 0 {
		ctxBuf.WriteString("\n## Layered Memories (TEAM_GLOBAL -> TEAM_PROJECT -> PERSONAL)\n")
		for _, m := range memories {
			ctxBuf.WriteString(fmt.Sprintf("- **[%s]** %s: %s\n", fallback(m.Layer, string(m.Scope)), m.Title, m.Content))
		}
	}
	if len(skills) > 0 {
		ctxBuf.WriteString("\n## Active Skills\n")
		for _, sk := range skills {
			origin := "Local"
			if sk.Scope == domain.ScopeTeam || sk.TeamSynced {
				origin = "Team"
			}
			ctxBuf.WriteString(fmt.Sprintf("\n### [%s] %s (`%s`)\n%s\n", origin, sk.Name, sk.Code, sk.ContentMd))
		}
	}

	mcpServers := map[string]any{
		"flowdeck-local": map[string]any{
			"type": "http",
			"url":  fmt.Sprintf("http://%s/api/v1/mcp/rpc", fallback(localAddr, "127.0.0.1:18420")),
		},
	}
	if strings.TrimSpace(teamURL) != "" {
		mcpServers["flowdeck-team"] = map[string]any{
			"type": "http",
			"url":  strings.TrimRight(teamURL, "/") + "/api/v1/mcp/rpc",
		}
	}
	mcpBytes, _ := json.MarshalIndent(map[string]any{"mcpServers": mcpServers}, "", "  ")

	return ResolvedCapabilities{
		TeamServerURL:      teamURL,
		Skills:             skills,
		MCPTools:           tools,
		Memories:           memories,
		GeneratedContextMD: ctxBuf.String(),
		GeneratedMCPJSON:   string(mcpBytes),
	}
}

// SyncFromTeam pulls Team-governed Skills, MCP tools, Memories, and Projects into local read-only baseline cache.
func (w *WorkspaceService) SyncFromTeam(ctx context.Context, serverURL, token string) (*TeamSyncResult, error) {
	base := strings.TrimRight(strings.TrimSpace(serverURL), "/")
	if base == "" {
		return nil, fmt.Errorf("team server URL is empty")
	}

	res := &TeamSyncResult{
		ServerURL: base,
		SyncedAt:  time.Now().UTC().Format(time.RFC3339),
	}

	var teamSkills []domain.SkillDefinition
	if err := w.fetchJSON(ctx, base+"/api/v1/skills", token, &teamSkills); err == nil {
		for _, sk := range teamSkills {
			if sk.Scope != domain.ScopeTeam {
				continue
			}
			sk.ID = 0
			sk.TeamSynced = true
			var existing domain.SkillDefinition
			if w.db.Where("code = ?", sk.Code).First(&existing).Error == nil {
				_ = w.db.Model(&existing).Updates(map[string]any{
					"name":        sk.Name,
					"description": sk.Description,
					"content_md":  sk.ContentMd,
					"team_synced": true,
					"scope":       domain.ScopeTeam,
				}).Error
			} else {
				_ = w.db.Create(&sk).Error
			}
			res.SyncedSkills++
		}
	}

	var teamTools []domain.MCPTool
	if err := w.fetchJSON(ctx, base+"/api/v1/mcp/tools", token, &teamTools); err == nil {
		for _, tl := range teamTools {
			if tl.Scope != domain.ScopeTeam {
				continue
			}
			tl.ID = 0
			tl.TeamSynced = true
			var existing domain.MCPTool
			if w.db.Where("name = ?", tl.Name).First(&existing).Error == nil {
				_ = w.db.Model(&existing).Updates(map[string]any{
					"description":       tl.Description,
					"method":            tl.Method,
					"url_template":      tl.URLTemplate,
					"headers_json":      tl.HeadersJSON,
					"input_schema_json": tl.InputSchemaJSON,
					"body_template":     tl.BodyTemplate,
					"team_synced":       true,
					"scope":             domain.ScopeTeam,
				}).Error
			} else {
				_ = w.db.Create(&tl).Error
			}
			res.SyncedMCPTools++
		}
	}

	var teamMems []domain.MemoryItem
	if err := w.fetchJSON(ctx, base+"/api/v1/memories?scope=TEAM", token, &teamMems); err == nil {
		for _, m := range teamMems {
			m.ID = 0
			m.TeamSynced = true
			var existing domain.MemoryItem
			if w.db.Where("title = ? AND scope = ?", m.Title, domain.ScopeTeam).First(&existing).Error == nil {
				_ = w.db.Model(&existing).Updates(map[string]any{
					"layer":       m.Layer,
					"category":    m.Category,
					"content":     m.Content,
					"pinned":      m.Pinned,
					"team_synced": true,
				}).Error
			} else {
				_ = w.db.Create(&m).Error
			}
			res.SyncedMemories++
		}
	}

	var teamProjs []domain.Project
	if err := w.fetchJSON(ctx, base+"/api/v1/projects?scope=TEAM", token, &teamProjs); err == nil {
		for _, p := range teamProjs {
			p.ID = 0
			var existing domain.Project
			if w.db.Where("code = ?", p.Code).First(&existing).Error == nil {
				_ = w.db.Model(&existing).Updates(map[string]any{
					"name":          p.Name,
					"description":   p.Description,
					"base_branch":   p.BaseBranch,
					"project_rules": p.ProjectRules,
				}).Error
			} else {
				_ = w.db.Create(&p).Error
			}
			res.SyncedProjects++
		}
	}

	return res, nil
}

// CheckoutTeamTask pulls a Team Requirement directly into a local isolated Git Worktree session!
func (w *WorkspaceService) CheckoutTeamTask(ctx context.Context, reqUID, repoPath, agentCmd, localAddr, teamURL string) (*domain.WorkspaceSession, error) {
	var req domain.Requirement
	if err := w.db.Where("uid = ?", reqUID).First(&req).Error; err != nil {
		return nil, fmt.Errorf("team requirement not found")
	}
	if strings.TrimSpace(repoPath) == "" {
		repoPath = req.RepoPath
		if repoPath == "" && req.ProjectUID != "" {
			var proj domain.Project
			if w.db.Where("uid = ?", req.ProjectUID).First(&proj).Error == nil {
				repoPath = proj.RepoPath
			}
		}
	}

	extraCtx := fmt.Sprintf("# Checked-Out Team Task [%s] %s\n\n%s\n", req.Code, req.Title, req.Description)
	sess, err := w.CreateSession(ctx, CreateSessionInput{
		Title:           fmt.Sprintf("[%s] %s", req.Code, req.Title),
		RepoPath:        repoPath,
		AgentCommand:    fallback(agentCmd, "shell"),
		Mode:            "TEAM_TASK",
		ProjectUID:      req.ProjectUID,
		RequirementUID:  req.UID,
		RequirementCode: req.Code,
		ExtraContextMD:  extraCtx,
	}, localAddr, teamURL)
	if err != nil {
		return nil, err
	}
	_ = w.db.Model(&req).Update("status", "RUNNING").Error
	return sess, nil
}

// PublishSessionToTeam converges a local free-form Worktree session's Diff & summary into the Team Space for review!
func (w *WorkspaceService) PublishSessionToTeam(ctx context.Context, sessUID, summary, author string) (*domain.Requirement, *domain.Artifact, error) {
	sess, err := w.GetSession(sessUID)
	if err != nil {
		return nil, nil, err
	}
	diff, _ := w.wtMgr.CaptureDiff(ctx, sess.WorktreePath, sess.BaseCommit)
	if diff == nil {
		diff = &worktree.DiffSnapshot{}
	}

	var teamSpace domain.Space
	_ = w.db.Where("scope = ?", domain.ScopeTeam).First(&teamSpace).Error

	var req domain.Requirement
	if sess.RequirementUID != "" && w.db.Where("uid = ?", sess.RequirementUID).First(&req).Error == nil {
		_ = w.db.Model(&req).Update("status", "WAITING_REVIEW").Error
		req.Status = "WAITING_REVIEW"
	} else {
		var total int64
		w.db.Model(&domain.Requirement{}).Count(&total)
		req = domain.Requirement{
			UID:           "req_" + uuid.NewString()[:8],
			Code:          fmt.Sprintf("FD-%d", 101+total),
			SpaceUID:      fallback(teamSpace.UID, "spc_team_default"),
			ProjectUID:    fallback(sess.ProjectUID, "prj_flowdeck_core"),
			Scope:         domain.ScopeTeam,
			Title:         sess.Title,
			Description:   fallback(strings.TrimSpace(summary), fmt.Sprintf("由本地 Worktree 分支 `%s` 发布至团队审阅（%d files, +%d/-%d）。", sess.BranchName, diff.FilesChanged, diff.Additions, diff.Deletions)),
			Status:        "WAITING_REVIEW",
			Priority:      "MEDIUM",
			SourceType:    "LOCAL_SESSION",
			SourceRef:     sess.BranchName,
			Assignee:      fallback(author, "developer"),
			RepoPath:      sess.RepoPath,
			ExecutionMode: "HYBRID",
		}
		if err := w.db.Create(&req).Error; err != nil {
			return nil, nil, err
		}
	}

	art := domain.Artifact{
		UID:            "art_" + uuid.NewString()[:8],
		RunUID:         sess.UID,
		RequirementUID: req.UID,
		SpaceUID:       req.SpaceUID,
		Scope:          domain.ScopeTeam,
		Kind:           "GIT_DIFF",
		Title:          fmt.Sprintf("Local Worktree Diff (%s: %d files, +%d/-%d)", sess.BranchName, diff.FilesChanged, diff.Additions, diff.Deletions),
		Content:        diff.UnifiedDiff,
	}
	_ = w.db.Create(&art).Error

	_ = w.db.Model(sess).Updates(map[string]any{
		"status":               "WAITING_REVIEW",
		"team_requirement_uid": req.UID,
		"requirement_uid":      req.UID,
		"requirement_code":     req.Code,
	}).Error

	_ = w.db.Create(&domain.InboxItem{
		UID:      "ibx_" + uuid.NewString()[:8],
		SpaceUID: req.SpaceUID,
		Scope:    domain.ScopeTeam,
		Category: "APPROVAL",
		Severity: "WARNING",
		Title:    fmt.Sprintf("本地成果待团队审阅 [%s] %s", req.Code, req.Title),
		Body:     fmt.Sprintf("来自本地分支 `%s`（%d 个文件变更，+%d/-%d）。", sess.BranchName, diff.FilesChanged, diff.Additions, diff.Deletions),
		RefType:  "REQUIREMENT",
		RefUID:   req.UID,
		Status:   "UNREAD",
	}).Error

	return &req, &art, nil
}

func (w *WorkspaceService) fetchJSON(ctx context.Context, url, token string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	if strings.TrimSpace(token) != "" {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(token))
	}
	resp, err := w.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var env struct {
		OK   bool            `json:"ok"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil || !env.OK {
		return fmt.Errorf("invalid envelope")
	}
	return json.Unmarshal(env.Data, out)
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
