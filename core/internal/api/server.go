package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/Mrruigege/flowdeck/core/internal/netguard"
	"github.com/Mrruigege/flowdeck/core/internal/ptyterm"
	"github.com/Mrruigege/flowdeck/core/internal/service"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type Server struct {
	cfg        *config.Config
	db         *gorm.DB
	ptyMgr     *ptyterm.Manager
	workspace  *service.WorkspaceService
	workflow   *service.WorkflowService
	chat       *service.ChatService
	autopilot  *service.AutopilotService
	mcpGateway *mcp.Gateway
	mcpClient  *mcp.Client
	mux        *http.ServeMux
}

func NewServer(cfg *config.Config, db *gorm.DB) *Server {
	reg := executor.NewRegistry()

	wf := service.NewWorkflowService(db, cfg.DataDir, reg, service.NewEventBroker())
	rpcURL := mcp.ResolveLocalGatewayRPCURL(cfg.Addr)
	wf.SetLocalGatewayRPCURL(rpcURL)
	chatSvc := service.NewChatService(db, reg)
	chatSvc.SetLocalGatewayRPCURL(rpcURL)
	autopilotSvc := service.NewAutopilotService(db, reg)
	autopilotSvc.SetLocalGatewayRPCURL(rpcURL)
	safeHTTP := netguard.SafeHTTPClient(25*time.Second, true)
	s := &Server{
		cfg:        cfg,
		db:         db,
		ptyMgr:     ptyterm.NewManager(),
		workspace:  service.NewWorkspaceService(db, cfg.DataDir, reg),
		workflow:   wf,
		chat:       chatSvc,
		autopilot:  autopilotSvc,
		mcpGateway: mcp.NewGateway(db, safeHTTP),
		mcpClient:  mcp.NewClient(safeHTTP),
		mux:        http.NewServeMux(),
	}
	s.routes()
	s.syncLocalCodexSkills()
	return s
}

func (s *Server) syncLocalCodexSkills() {
	if s.cfg == nil {
		return
	}
	// Keep unit tests (whose DataDir lives under os.TempDir()) strictly isolated from user's real ~/.codex/skills.
	tmpDir := filepath.Clean(os.TempDir())
	dataDir := filepath.Clean(strings.TrimSpace(s.cfg.DataDir))
	if dataDir != "" && dataDir != "." && strings.HasPrefix(dataDir, tmpDir) {
		_ = service.SyncCodexMountedSkillsToDir(s.db, filepath.Join(dataDir, "codex-skills"))
		return
	}
	_ = service.SyncCodexMountedSkills(s.db)
}

func (s *Server) AutopilotService() *service.AutopilotService {
	return s.autopilot
}

func (s *Server) Close() {
	if s.ptyMgr != nil {
		s.ptyMgr.CloseAll()
	}
}

func (s *Server) WorkflowService() *service.WorkflowService {
	return s.workflow
}

func (s *Server) Handler() http.Handler {
	return withCORS(s.mux)
}

func (s *Server) routes() {
	// Health, webhooks, local capabilities & spaces
	s.mux.HandleFunc("GET /api/v1/health", s.handleHealth)
	s.mux.HandleFunc("POST /api/v1/intake/webhooks/{provider}", s.handleWebhookIntake)
	s.mux.HandleFunc("GET /api/v1/capabilities/local", s.handleLocalCapabilities)
	s.mux.HandleFunc("POST /api/v1/system/pick-directory", s.handlePickLocalDirectory)
	s.mux.HandleFunc("GET /api/v1/spaces", s.handleListSpaces)

	// Requirements & Group Chat Orchestration
	s.mux.HandleFunc("GET /api/v1/requirements", s.handleListRequirements)
	s.mux.HandleFunc("POST /api/v1/requirements", s.handleCreateRequirement)
	s.mux.HandleFunc("POST /api/v1/requirements/refine", s.handleRefineRequirement)
	s.mux.HandleFunc("POST /api/v1/requirements/launch-group", s.handleLaunchRequirementGroup)
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/autonomous/start", s.handleStartAutonomousRun)
	s.mux.HandleFunc("PATCH /api/v1/requirements/{uid}", s.handleUpdateRequirement)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/autonomous/pause", s.handlePauseAutonomousRun)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/autonomous/resume", s.handleResumeAutonomousRun)
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/runs", s.handleStartRun)
	s.mux.HandleFunc("GET /api/v1/requirements/{uid}/messages", s.handleListRequirementMessages)
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/messages", s.handlePostRequirementMessage)
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/messages/stream", s.handlePostRequirementMessageStream)
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/messages/async", s.handlePostRequirementMessageAsync)
	s.mux.HandleFunc("GET /api/v1/requirements/{uid}/active-mention", s.handleGetActiveMention)
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/mentions/stop", s.handleStopRequirementMention)
	s.mux.HandleFunc("GET /api/v1/mentions/{streamId}/stream", s.handleStreamMention)

	// Bots, Templates, Memories, Artifacts
	s.mux.HandleFunc("GET /api/v1/bots", s.handleListBots)
	s.mux.HandleFunc("POST /api/v1/bots", s.handleCreateBot)
	s.mux.HandleFunc("PATCH /api/v1/bots/{uid}", s.handleUpdateBot)
	s.mux.HandleFunc("DELETE /api/v1/bots/{uid}", s.handleDeleteBot)
	s.mux.HandleFunc("POST /api/v1/bots/{uid}/test", s.handleTestBot)
	s.mux.HandleFunc("POST /api/v1/bots/{uid}/test/stream", s.handleTestBotStream)
	s.mux.HandleFunc("GET /api/v1/templates", s.handleListTemplates)
	s.mux.HandleFunc("GET /api/v1/memories", s.handleListMemories)
	s.mux.HandleFunc("POST /api/v1/memories", s.handleCreateMemory)
	s.mux.HandleFunc("PATCH /api/v1/memories/{uid}", s.handleUpdateMemory)
	s.mux.HandleFunc("DELETE /api/v1/memories/{uid}", s.handleDeleteMemory)
	s.mux.HandleFunc("GET /api/v1/artifacts", s.handleListArtifacts)
	s.mux.HandleFunc("POST /api/v1/artifacts/{uid}/reveal", s.handleRevealArtifact)

	// Workflow Runs, SSE Stream, Diff Review & Human Gate Decisions
	s.mux.HandleFunc("GET /api/v1/runs", s.handleListRuns)
	s.mux.HandleFunc("GET /api/v1/runs/{uid}", s.handleGetRun)
	s.mux.HandleFunc("GET /api/v1/runs/{uid}/stream", s.handleStreamRun)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/comments", s.handleAddDiffComment)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/comments/{commentUid}/resolve", s.handleToggleDiffComment)
	s.mux.HandleFunc("DELETE /api/v1/runs/{uid}/comments/{commentUid}", s.handleDeleteDiffComment)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/decision", s.handleDecideHumanGate)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/cancel", s.handleCancelRun)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/diff/refresh", s.handleRefreshDiff)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/apply", s.handleApplyRunToRepo)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/git/commit-draft", s.handleRunGitCommitDraft)
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/git/commit-push", s.handleRunGitCommitPush)

	// File & Screenshot Attachments
	s.mux.HandleFunc("POST /api/v1/attachments", s.handleUploadAttachment)
	s.mux.HandleFunc("GET /api/v1/attachments/{uid}", s.handleGetAttachment)

	// Workflow Packs, MCP Servers & HTTP->MCP Zero-Code Gateway, Notification Channels
	s.mux.HandleFunc("GET /api/v1/packs/export", s.handleExportPack)
	s.mux.HandleFunc("POST /api/v1/packs/import", s.handleImportPack)
	s.mux.HandleFunc("GET /api/v1/mcp/servers", s.handleListMCPServers)
	s.mux.HandleFunc("POST /api/v1/mcp/servers", s.handleCreateMCPServer)
	s.mux.HandleFunc("POST /api/v1/mcp/servers/import-json", s.handleImportMCPServersJSON)
	s.mux.HandleFunc("GET /api/v1/mcp/servers/export-config", s.handleExportMCPServersConfig)
	s.mux.HandleFunc("PATCH /api/v1/mcp/servers/{uid}", s.handleUpdateMCPServer)
	s.mux.HandleFunc("DELETE /api/v1/mcp/servers/{uid}", s.handleDeleteMCPServer)
	s.mux.HandleFunc("POST /api/v1/mcp/servers/{uid}/sync", s.handleSyncMCPServer)
	s.mux.HandleFunc("POST /api/v1/mcp/servers/{uid}/call", s.handleCallMCPServerTool)

	s.mux.HandleFunc("POST /api/v1/mcp/rpc", s.handleMCPRPC)
	s.mux.HandleFunc("GET /api/v1/mcp/http-groups", s.handleListMCPHttpGroups)
	s.mux.HandleFunc("POST /api/v1/mcp/http-groups", s.handleCreateMCPHttpGroup)
	s.mux.HandleFunc("PUT /api/v1/mcp/http-groups/{slug}", s.handleUpdateMCPHttpGroup)
	s.mux.HandleFunc("DELETE /api/v1/mcp/http-groups/{slug}", s.handleDeleteMCPHttpGroup)
	s.mux.HandleFunc("GET /api/v1/mcp/tools", s.handleListMCPTools)
	s.mux.HandleFunc("POST /api/v1/mcp/tools", s.handleCreateMCPTool)
	s.mux.HandleFunc("PATCH /api/v1/mcp/tools/{uid}", s.handleUpdateMCPTool)
	s.mux.HandleFunc("POST /api/v1/mcp/tools/import-openapi/preview", s.handlePreviewOpenAPITools)
	s.mux.HandleFunc("POST /api/v1/mcp/tools/import-openapi", s.handleImportOpenAPITools)
	s.mux.HandleFunc("DELETE /api/v1/mcp/tools/{uid}", s.handleDeleteMCPTool)
	s.mux.HandleFunc("POST /api/v1/mcp/tools/{uid}/invoke", s.handleInvokeMCPTool)
	s.mux.HandleFunc("GET /api/v1/mcp/logs", s.handleListMCPLogs)
	s.mux.HandleFunc("GET /api/v1/channels", s.handleListChannels)
	s.mux.HandleFunc("POST /api/v1/channels", s.handleCreateChannel)
	s.mux.HandleFunc("DELETE /api/v1/channels/{uid}", s.handleDeleteChannel)
	s.mux.HandleFunc("POST /api/v1/channels/{uid}/test", s.handleTestChannel)

	// Projects, Templates CRUD, Skills, AI Chat, Autopilots, Inbox, Analytics
	s.mux.HandleFunc("GET /api/v1/projects", s.handleListProjects)
	s.mux.HandleFunc("POST /api/v1/projects", s.handleCreateProject)
	s.mux.HandleFunc("PATCH /api/v1/projects/{uid}", s.handleUpdateProject)
	s.mux.HandleFunc("DELETE /api/v1/projects/{uid}", s.handleDeleteProject)
	s.mux.HandleFunc("POST /api/v1/projects/{uid}/repos", s.handleAddProjectRepo)
	s.mux.HandleFunc("DELETE /api/v1/projects/{uid}/repos/{repoUid}", s.handleDeleteProjectRepo)

	s.mux.HandleFunc("POST /api/v1/templates", s.handleCreateTemplate)
	s.mux.HandleFunc("PATCH /api/v1/templates/{uid}", s.handleUpdateTemplate)
	s.mux.HandleFunc("DELETE /api/v1/templates/{uid}", s.handleDeleteTemplate)

	s.mux.HandleFunc("GET /api/v1/skills", s.handleListSkills)
	s.mux.HandleFunc("POST /api/v1/skills", s.handleCreateSkill)
	s.mux.HandleFunc("POST /api/v1/skills/import-local", s.handleImportLocalSkill)
	s.mux.HandleFunc("PATCH /api/v1/skills/{uid}", s.handleUpdateSkill)
	s.mux.HandleFunc("DELETE /api/v1/skills/{uid}", s.handleDeleteSkill)

	s.mux.HandleFunc("GET /api/v1/chat/sessions", s.handleListChatSessions)
	s.mux.HandleFunc("POST /api/v1/chat/sessions", s.handleCreateChatSession)
	s.mux.HandleFunc("PATCH /api/v1/chat/sessions/{uid}", s.handleUpdateChatSession)
	s.mux.HandleFunc("DELETE /api/v1/chat/sessions/{uid}", s.handleDeleteChatSession)
	s.mux.HandleFunc("GET /api/v1/chat/sessions/{uid}/messages", s.handleListChatMessages)
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/messages", s.handleSendChatMessage)
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/messages/async", s.handleSendChatMessageAsync)
	s.mux.HandleFunc("GET /api/v1/chat/sessions/{uid}/active-stream", s.handleGetActiveChatStream)
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/stop", s.handleStopChatStream)
	s.mux.HandleFunc("GET /api/v1/chat/streams/{streamId}/stream", s.handleStreamChat)
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/reset-native", s.handleResetChatNativeSession)
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/switch-bot", s.handleSwitchChatSessionBot)
	s.mux.HandleFunc("POST /api/v1/permissions/{id}/decide", s.handleDecidePermission)
	s.mux.HandleFunc("GET /api/v1/chat/sessions/{uid}/terminal/ws", s.handleChatTerminalWS)

	s.mux.HandleFunc("GET /api/v1/autopilots", s.handleListAutopilots)
	s.mux.HandleFunc("POST /api/v1/autopilots", s.handleCreateAutopilot)
	s.mux.HandleFunc("PATCH /api/v1/autopilots/{uid}", s.handleUpdateAutopilot)
	s.mux.HandleFunc("DELETE /api/v1/autopilots/{uid}", s.handleDeleteAutopilot)
	s.mux.HandleFunc("POST /api/v1/autopilots/{uid}/trigger", s.handleTriggerAutopilot)
	s.mux.HandleFunc("GET /api/v1/autopilots/{uid}/runs", s.handleListAutopilotRuns)
	s.mux.HandleFunc("POST /api/v1/intake/autopilot/{token}", s.handleAutopilotWebhook)

	s.mux.HandleFunc("GET /api/v1/inbox", s.handleListInbox)
	s.mux.HandleFunc("GET /api/v1/inbox/unread-count", s.handleInboxUnreadCount)
	s.mux.HandleFunc("POST /api/v1/inbox/{uid}/read", s.handleMarkInboxRead)
	s.mux.HandleFunc("POST /api/v1/inbox/read-all", s.handleMarkAllInboxRead)

	// Local Worktree Sessions, PTY Terminal & Capability Overlay
	s.mux.HandleFunc("GET /api/v1/local-repos", s.handleListLocalRepos)
	s.mux.HandleFunc("POST /api/v1/local-repos", s.handleAddLocalRepo)
	s.mux.HandleFunc("DELETE /api/v1/local-repos/{uid}", s.handleDeleteLocalRepo)

	s.mux.HandleFunc("GET /api/v1/sessions", s.handleListWorkspaceSessions)
	s.mux.HandleFunc("POST /api/v1/sessions", s.handleCreateWorkspaceSession)
	s.mux.HandleFunc("GET /api/v1/sessions/{uid}", s.handleGetSessionSnapshot)
	s.mux.HandleFunc("DELETE /api/v1/sessions/{uid}", s.handleDeleteWorkspaceSession)
	s.mux.HandleFunc("GET /api/v1/sessions/{uid}/terminal/ws", s.handleSessionTerminalWS)
	s.mux.HandleFunc("POST /api/v1/sessions/{uid}/commit", s.handleSessionCommit)
	s.mux.HandleFunc("POST /api/v1/sessions/{uid}/comments", s.handleAddSessionComment)
	s.mux.HandleFunc("POST /api/v1/sessions/{uid}/agent", s.handleRunSessionAgent)

	s.mux.HandleFunc("GET /api/v1/capabilities/resolved", s.handleResolvedCapabilities)
	s.mux.HandleFunc("GET /api/v1/analytics/overview", s.handleAnalyticsOverview)
	s.mux.HandleFunc("GET /api/v1/analytics/calls", s.handleAnalyticsCalls)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeOK(w, map[string]any{
		"status":    "UP",
		"service":   "flowdeck-core",
		"version":   "0.5.0",
		"mode":      "local",
		"dbDriver":  "sqlite",
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *Server) handleLocalCapabilities(w http.ResponseWriter, r *http.Request) {
	writeOK(w, executor.ProbeLocalCapabilities())
}

func (s *Server) handleListSpaces(w http.ResponseWriter, r *http.Request) {
	var spaces []domain.Space
	if err := s.db.Order("id ASC").Find(&spaces).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, spaces)
}

func (s *Server) handleListRequirements(w http.ResponseWriter, r *http.Request) {
	q := s.db.Model(&domain.Requirement{}).Order("id DESC")
	if scope := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("scope"))); scope == "PERSONAL" || scope == "TEAM" {
		q = q.Where("scope = ?", scope)
	}
	if spaceUID := strings.TrimSpace(r.URL.Query().Get("spaceUid")); spaceUID != "" {
		q = q.Where("space_uid = ?", spaceUID)
	}
	var list []domain.Requirement
	if err := q.Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateRequirement(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SpaceUID      string `json:"spaceUid"`
		ProjectUID    string `json:"projectUid"`
		Title         string `json:"title"`
		Description   string `json:"description"`
		Priority      string `json:"priority"`
		SourceType    string `json:"sourceType"`
		SourceRef     string `json:"sourceRef"`
		AssigneeUID   string `json:"assigneeUid"`
		Assignee      string `json:"assignee"`
		ReviewerUID   string `json:"reviewerUid"`
		RepoPath      string `json:"repoPath"`
		ExecutionMode string `json:"executionMode"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Title) == "" {
		writeErr(w, http.StatusBadRequest, "title is required")
		return
	}
	var space domain.Space
	if strings.TrimSpace(in.SpaceUID) != "" {
		if err := s.db.Where("uid = ?", in.SpaceUID).First(&space).Error; err != nil {
			writeErr(w, http.StatusBadRequest, "space not found")
			return
		}
	} else if strings.TrimSpace(in.ProjectUID) != "" {
		var proj domain.Project
		if err := s.db.Where("uid = ?", in.ProjectUID).First(&proj).Error; err == nil {
			_ = s.db.Where("uid = ?", proj.SpaceUID).First(&space).Error
		}
	}
	if space.ID == 0 {
		if err := s.db.Where("scope = ?", domain.ScopePersonal).First(&space).Error; err != nil {
			writeErr(w, http.StatusInternalServerError, "default personal space missing")
			return
		}
	}

	projectUID := strings.TrimSpace(in.ProjectUID)
	if projectUID == "" {
		var defProj domain.Project
		if s.db.Where("scope = ?", space.Scope).Order("id ASC").First(&defProj).Error == nil {
			projectUID = defProj.UID
		}
	}

	var total int64
	s.db.Model(&domain.Requirement{}).Count(&total)
	req := domain.Requirement{
		UID:           "req_" + uuid.NewString()[:8],
		Code:          fmt.Sprintf("FD-%d", 101+total),
		SpaceUID:      space.UID,
		ProjectUID:    projectUID,
		Scope:         domain.ScopePersonal,
		Title:         strings.TrimSpace(in.Title),
		Description:   strings.TrimSpace(in.Description),
		Status:        "BACKLOG",
		Priority:      fallback(strings.ToUpper(strings.TrimSpace(in.Priority)), "MEDIUM"),
		SourceType:    fallback(strings.ToUpper(strings.TrimSpace(in.SourceType)), "MANUAL"),
		SourceRef:     strings.TrimSpace(in.SourceRef),
		Assignee:      strings.TrimSpace(in.Assignee),
		RepoPath:      strings.TrimSpace(in.RepoPath),
		ExecutionMode: fallback(strings.ToUpper(strings.TrimSpace(in.ExecutionMode)), "LOCAL"),
	}
	if err := s.db.Create(&req).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, req)
}

func (s *Server) handleUpdateRequirement(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var req domain.Requirement
	if err := s.db.Where("uid = ?", uid).First(&req).Error; err != nil {
		writeErr(w, http.StatusNotFound, "requirement not found")
		return
	}
	var in struct {
		Title       *string `json:"title"`
		Description *string `json:"description"`
		Priority    *string `json:"priority"`
		RepoPath    *string `json:"repoPath"`
		Assignee    *string `json:"assignee"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updates := map[string]any{}
	if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
		updates["title"] = strings.TrimSpace(*in.Title)
	}
	if in.Description != nil {
		updates["description"] = strings.TrimSpace(*in.Description)
	}
	if in.Priority != nil && strings.TrimSpace(*in.Priority) != "" {
		updates["priority"] = strings.ToUpper(strings.TrimSpace(*in.Priority))
	}
	if in.RepoPath != nil {
		updates["repo_path"] = strings.TrimSpace(*in.RepoPath)
	}
	if in.Assignee != nil {
		updates["assignee"] = strings.TrimSpace(*in.Assignee)
	}
	if len(updates) > 0 {
		if err := s.db.Model(&req).Updates(updates).Error; err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		_ = s.db.Where("uid = ?", uid).First(&req).Error
	}
	writeOK(w, req)
}

func (s *Server) handleListBots(w http.ResponseWriter, r *http.Request) {
	var bots []domain.BotAgent
	if err := s.db.Order("id ASC").Find(&bots).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, bots)
}

func (s *Server) handleCreateBot(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SpaceUID     string              `json:"spaceUid"`
		Scope        domain.Scope        `json:"scope"`
		RoleKey      string              `json:"roleKey"`
		Name         string              `json:"name"`
		Avatar       string              `json:"avatar"`
		Description  string              `json:"description"`
		ExecutorKind domain.ExecutorKind `json:"executorKind"`
		Provider     string              `json:"provider"`
		Model        string              `json:"model"`
		BaseURL      string              `json:"baseUrl"`
		APIKeyEnv    string              `json:"apiKeyEnv"`
		SystemPrompt     string              `json:"systemPrompt"`
		RunnerTag        string              `json:"runnerTag"`
		SkillUIDsCSV     string              `json:"skillUidsCsv"`
		MCPServerUIDsCSV string              `json:"mcpServerUidsCsv"`
		MCPToolUIDsCSV   string              `json:"mcpToolUidsCsv"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.RoleKey) == "" {
		writeErr(w, http.StatusBadRequest, "name and roleKey are required")
		return
	}
	scope := domain.ScopePersonal
	spaceUID := strings.TrimSpace(in.SpaceUID)
	if spaceUID == "" {
		spaceUID = "spc_personal_default"
	}
	kind := in.ExecutorKind
	if kind == "" {
		kind = domain.ExecutorBuiltinAPI
	}
	if len(in.Avatar) > 400*1024 {
		writeErr(w, http.StatusBadRequest, "avatar image is too large (max 400KB)")
		return
	}
	bot := domain.BotAgent{
		UID:              "bot_" + uuid.NewString()[:8],
		SpaceUID:         spaceUID,
		Scope:            scope,
		RoleKey:          strings.TrimSpace(in.RoleKey),
		Name:             strings.TrimSpace(in.Name),
		Avatar:           strings.TrimSpace(in.Avatar),
		Description:      strings.TrimSpace(in.Description),
		ExecutorKind:     kind,
		Provider:         strings.TrimSpace(in.Provider),
		Model:            strings.TrimSpace(in.Model),
		BaseURL:          strings.TrimSpace(in.BaseURL),
		APIKeyEnv:        strings.TrimSpace(in.APIKeyEnv),
		SystemPrompt:     strings.TrimSpace(in.SystemPrompt),
		SkillUIDsCSV:     strings.TrimSpace(in.SkillUIDsCSV),
		MCPServerUIDsCSV: strings.TrimSpace(in.MCPServerUIDsCSV),
		MCPToolUIDsCSV:   strings.TrimSpace(in.MCPToolUIDsCSV),
		Enabled:          true,
	}
	if err := s.db.Create(&bot).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.syncLocalCodexSkills()
	writeOK(w, bot)
}

func (s *Server) handleUpdateBot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var bot domain.BotAgent
	if err := s.db.Where("uid = ?", uid).First(&bot).Error; err != nil {
		writeErr(w, http.StatusNotFound, "bot not found")
		return
	}
	var in struct {
		Name           *string              `json:"name"`
		Avatar         *string              `json:"avatar"`
		RoleKey        *string              `json:"roleKey"`
		Description    *string              `json:"description"`
		ExecutorKind   *domain.ExecutorKind `json:"executorKind"`
		Provider       *string              `json:"provider"`
		Model          *string              `json:"model"`
		BaseURL        *string              `json:"baseUrl"`
		APIKeyEnv      *string              `json:"apiKeyEnv"`
		SystemPrompt     *string              `json:"systemPrompt"`
		SkillUIDsCSV     *string              `json:"skillUidsCsv"`
		MCPServerUIDsCSV *string              `json:"mcpServerUidsCsv"`
		MCPToolUIDsCSV   *string              `json:"mcpToolUidsCsv"`
		Enabled          *bool                `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updates := map[string]any{}
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		updates["name"] = strings.TrimSpace(*in.Name)
	}
	if in.Avatar != nil {
		av := strings.TrimSpace(*in.Avatar)
		if len(av) > 400*1024 {
			writeErr(w, http.StatusBadRequest, "avatar image is too large (max 400KB)")
			return
		}
		updates["avatar"] = av
	}
	if in.RoleKey != nil && strings.TrimSpace(*in.RoleKey) != "" {
		updates["role_key"] = strings.TrimSpace(*in.RoleKey)
	}
	if in.Description != nil {
		updates["description"] = strings.TrimSpace(*in.Description)
	}
	if in.ExecutorKind != nil {
		updates["executor_kind"] = *in.ExecutorKind
	}
	if in.Provider != nil {
		updates["provider"] = strings.TrimSpace(*in.Provider)
	}
	if in.Model != nil {
		updates["model"] = strings.TrimSpace(*in.Model)
	}
	if in.BaseURL != nil {
		updates["base_url"] = strings.TrimSpace(*in.BaseURL)
	}
	if in.APIKeyEnv != nil {
		updates["api_key_env"] = strings.TrimSpace(*in.APIKeyEnv)
	}
	if in.SystemPrompt != nil {
		updates["system_prompt"] = strings.TrimSpace(*in.SystemPrompt)
	}
	if in.SkillUIDsCSV != nil {
		updates["skill_uids_csv"] = strings.TrimSpace(*in.SkillUIDsCSV)
	}
	if in.MCPServerUIDsCSV != nil {
		updates["mcp_server_uids_csv"] = strings.TrimSpace(*in.MCPServerUIDsCSV)
	}
	if in.MCPToolUIDsCSV != nil {
		updates["mcp_tool_uids_csv"] = strings.TrimSpace(*in.MCPToolUIDsCSV)
	}
	if in.Enabled != nil {
		updates["enabled"] = *in.Enabled
	}
	if len(updates) > 0 {
		if err := s.db.Model(&bot).Updates(updates).Error; err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		_ = s.db.Where("uid = ?", uid).First(&bot).Error
		// Whenever a Bot's equipment (MCP / Skills / Prompt / Provider / Model) changes,
		// invalidate cached native CLI session IDs on its chat sessions so the very next turn
		// spawns a fresh process carrying the newly mounted MCP servers & Skills (preserving chat history).
		equipChanged := in.SkillUIDsCSV != nil ||
			in.MCPServerUIDsCSV != nil ||
			in.MCPToolUIDsCSV != nil ||
			in.SystemPrompt != nil ||
			in.Provider != nil ||
			in.Model != nil ||
			in.ExecutorKind != nil ||
			in.Enabled != nil
		if equipChanged {
			_ = s.db.Model(&domain.ChatSession{}).
				Where("bot_uid = ? AND native_session_id <> ''", bot.UID).
				Updates(map[string]any{
					"native_session_id":       "",
					"native_session_provider": "",
				}).Error
			s.syncLocalCodexSkills()
		}
	}
	writeOK(w, bot)
}

func (s *Server) handleListTemplates(w http.ResponseWriter, r *http.Request) {
	var list []domain.WorkflowTemplate
	if err := s.db.Order("id ASC").Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleListMemories(w http.ResponseWriter, r *http.Request) {
	q := s.db.Model(&domain.MemoryItem{}).Order("id DESC")
	if scope := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("scope"))); scope == "PERSONAL" || scope == "TEAM" {
		q = q.Where("scope = ?", scope)
	}
	var list []domain.MemoryItem
	if err := q.Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateMemory(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SpaceUID   string       `json:"spaceUid"`
		ProjectUID string       `json:"projectUid"`
		Scope      domain.Scope `json:"scope"`
		Layer      string       `json:"layer"`
		Category   string       `json:"category"`
		Title      string       `json:"title"`
		Content    string       `json:"content"`
		Pinned     *bool        `json:"pinned"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Title) == "" || strings.TrimSpace(in.Content) == "" {
		writeErr(w, http.StatusBadRequest, "title and content are required")
		return
	}
	scope := domain.ScopePersonal
	layer := "PERSONAL"
	spaceUID := fallback(strings.TrimSpace(in.SpaceUID), "spc_personal_default")
	pinned := true
	if in.Pinned != nil {
		pinned = *in.Pinned
	}
	item := domain.MemoryItem{
		UID:        "mem_" + uuid.NewString()[:8],
		SpaceUID:   spaceUID,
		ProjectUID: strings.TrimSpace(in.ProjectUID),
		Scope:      scope,
		Layer:      layer,
		Category:   fallback(strings.ToUpper(strings.TrimSpace(in.Category)), "GUIDELINE"),
		Title:      strings.TrimSpace(in.Title),
		Content:    strings.TrimSpace(in.Content),
		Pinned:     pinned,
	}
	if err := s.db.Create(&item).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, item)
}

func (s *Server) handleListArtifacts(w http.ResponseWriter, r *http.Request) {
	q := s.db.Model(&domain.Artifact{}).Order("id DESC")
	if reqUID := strings.TrimSpace(r.URL.Query().Get("requirementUid")); reqUID != "" {
		q = q.Where("requirement_uid = ?", reqUID)
	}
	if runUID := strings.TrimSpace(r.URL.Query().Get("runUid")); runUID != "" {
		q = q.Where("run_uid = ?", runUID)
	}
	var list []domain.Artifact
	if err := q.Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleRevealArtifact(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	filePath, art, err := s.workflow.EnsureArtifactFile(uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	revealed := false
	if s.cfg.Mode != "server" {
		var cmd *exec.Cmd
		switch runtime.GOOS {
		case "darwin":
			cmd = exec.Command("open", "-R", filePath)
		case "windows":
			cmd = exec.Command("explorer", "/select,"+filePath)
		default:
			cmd = exec.Command("xdg-open", filepath.Dir(filePath))
		}
		if cmd != nil && cmd.Start() == nil {
			revealed = true
		}
	}
	writeOK(w, map[string]any{
		"uid":      art.UID,
		"filePath": filePath,
		"revealed": revealed,
	})
}

func (s *Server) handleListRuns(w http.ResponseWriter, r *http.Request) {
	q := s.db.Model(&domain.WorkflowRun{}).Order("id DESC")
	if reqUID := strings.TrimSpace(r.URL.Query().Get("requirementUid")); reqUID != "" {
		q = q.Where("requirement_uid = ?", reqUID)
	}
	if spaceUID := strings.TrimSpace(r.URL.Query().Get("spaceUid")); spaceUID != "" {
		q = q.Where("space_uid = ?", spaceUID)
	}
	var list []domain.WorkflowRun
	if err := q.Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleStartRun(w http.ResponseWriter, r *http.Request) {
	reqUID := r.PathValue("uid")
	var in struct {
		TemplateUID      string            `json:"templateUid"`
		RepoPath         string            `json:"repoPath"`
		DryRun           bool              `json:"dryRun"`
		NodeBotOverrides map[string]string `json:"nodeBotOverrides"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)

	run, err := s.workflow.StartRun(r.Context(), service.StartRunInput{
		RequirementUID:   reqUID,
		TemplateUID:      in.TemplateUID,
		RepoPath:         in.RepoPath,
		DryRun:           in.DryRun,
		NodeBotOverrides: in.NodeBotOverrides,
	})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, run)
}

func (s *Server) handleGetRun(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	detail, err := s.workflow.GetRunDetail(uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, detail)
}

func (s *Server) handleStreamRun(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var run domain.WorkflowRun
	if err := s.db.Where("uid = ?", uid).First(&run).Error; err != nil {
		writeErr(w, http.StatusNotFound, "workflow run not found")
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	history, ch, unsub := s.workflow.Broker().Subscribe(uid)
	defer unsub()

	var afterSeq int64
	if raw := strings.TrimSpace(r.URL.Query().Get("afterSeq")); raw != "" {
		if n, err := strconv.ParseInt(raw, 10, 64); err == nil && n > 0 {
			afterSeq = n
		}
	} else if raw := strings.TrimSpace(r.Header.Get("Last-Event-ID")); raw != "" {
		if n, err := strconv.ParseInt(raw, 10, 64); err == nil && n > 0 {
			afterSeq = n
		}
	}
	liveOnly := r.URL.Query().Get("liveOnly") == "1"

	sendEvent := func(ev service.RunEvent) {
		raw, err := json.Marshal(ev)
		if err != nil {
			return
		}
		_, _ = fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.Seq, ev.Type, string(raw))
		flusher.Flush()
	}

	if !liveOnly {
		for _, ev := range history {
			if ev.Seq <= afterSeq {
				continue
			}
			sendEvent(ev)
		}
	}

	if r.URL.Query().Get("once") == "1" {
		return
	}

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-ch:
			sendEvent(ev)
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) handleAddDiffComment(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	var in struct {
		ArtifactUID string `json:"artifactUid"`
		FilePath    string `json:"filePath"`
		LineNumber  int    `json:"lineNumber"`
		Side        string `json:"side"`
		Author      string `json:"author"`
		Body        string `json:"body"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	author := fallback(strings.TrimSpace(in.Author), "reviewer")
	c, err := s.workflow.AddDiffComment(runUID, in.ArtifactUID, in.FilePath, in.LineNumber, in.Side, author, in.Body)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, c)
}

func (s *Server) handleToggleDiffComment(w http.ResponseWriter, r *http.Request) {
	commentUID := r.PathValue("commentUid")
	c, err := s.workflow.ToggleDiffCommentResolved(commentUID)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, c)
}

func (s *Server) handleDeleteDiffComment(w http.ResponseWriter, r *http.Request) {
	commentUID := r.PathValue("commentUid")
	if err := s.workflow.DeleteDiffComment(commentUID); err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, map[string]any{"deleted": commentUID})
}

func (s *Server) handleDecideHumanGate(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	var in struct {
		Decision string `json:"decision"`
		Comment  string `json:"comment"`
		Author   string `json:"author"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	author := fallback(strings.TrimSpace(in.Author), "reviewer")
	run, err := s.workflow.DecideHumanGate(r.Context(), runUID, in.Decision, in.Comment, author)
	if err != nil {
		status := http.StatusBadRequest
		if strings.Contains(strings.ToLower(err.Error()), "already") || strings.Contains(strings.ToLower(err.Error()), "conflict") || strings.Contains(err.Error(), "not waiting") {
			status = http.StatusConflict
		}
		writeErr(w, status, err.Error())
		return
	}
	writeOK(w, run)
}

func (s *Server) handleCancelRun(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	run, err := s.workflow.CancelRun(runUID, "用户手动中止任务")
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, run)
}

func (s *Server) handleRefreshDiff(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	art, err := s.workflow.RefreshDiff(r.Context(), runUID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, art)
}

func writeOK(w http.ResponseWriter, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "data": data})
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": msg})
}

func fallback(v, def string) string {
	if v == "" {
		return def
	}
	return v
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" {
			if netguard.IsAllowedOrigin(origin) {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Hub-Signature-256, X-Gitee-Token, X-FlowDeck-Signature")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			}
			if r.Method == http.MethodOptions {
				if !netguard.IsAllowedOrigin(origin) {
					w.WriteHeader(http.StatusForbidden)
					return
				}
				w.WriteHeader(http.StatusNoContent)
				return
			}
		} else if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
