package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/auth"
	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/Mrruigege/flowdeck/core/internal/ptyterm"
	"github.com/Mrruigege/flowdeck/core/internal/runner"
	"github.com/Mrruigege/flowdeck/core/internal/service"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type Server struct {
	cfg        *config.Config
	db         *gorm.DB
	authSvc    *auth.Service
	hub        *runner.Hub
	bridge     *runner.RemoteBridge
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
	hub := runner.NewHub(db)
	reg.Register(&runner.RemoteExecutor{Hub: hub})

	wf := service.NewWorkflowService(db, cfg.DataDir, reg, service.NewEventBroker())
	rpcURL := mcp.ResolveLocalGatewayRPCURL(cfg.Addr)
	wf.SetLocalGatewayRPCURL(rpcURL)
	chatSvc := service.NewChatService(db, reg)
	chatSvc.SetLocalGatewayRPCURL(rpcURL)
	autopilotSvc := service.NewAutopilotService(db, reg)
	autopilotSvc.SetLocalGatewayRPCURL(rpcURL)
	s := &Server{
		cfg:        cfg,
		db:         db,
		authSvc:    auth.NewService(db, cfg.Mode),
		hub:        hub,
		bridge:     runner.NewRemoteBridge(cfg.DataDir, reg),
		ptyMgr:     ptyterm.NewManager(),
		workspace:  service.NewWorkspaceService(db, cfg.DataDir, reg),
		workflow:   wf,
		chat:       chatSvc,
		autopilot:  autopilotSvc,
		mcpGateway: mcp.NewGateway(db, nil),
		mcpClient:  mcp.NewClient(nil),
		mux:        http.NewServeMux(),
	}
	s.routes()
	return s
}

func (s *Server) AutopilotService() *service.AutopilotService {
	return s.autopilot
}

func (s *Server) Close() {
	if s.ptyMgr != nil {
		s.ptyMgr.CloseAll()
	}
	if s.bridge != nil {
		s.bridge.Disconnect()
	}
}

func (s *Server) WorkflowService() *service.WorkflowService {
	return s.workflow
}

func (s *Server) RunnerHub() *runner.Hub {
	return s.hub
}

func (s *Server) RemoteBridge() *runner.RemoteBridge {
	return s.bridge
}

func (s *Server) Handler() http.Handler {
	return withCORS(s.mux)
}

func (s *Server) routes() {
	// Public health, auth, and webhook endpoints
	s.mux.HandleFunc("GET /api/v1/health", s.handleHealth)
	s.mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	s.mux.HandleFunc("POST /api/v1/auth/register", s.handleRegister)
	s.mux.HandleFunc("POST /api/v1/intake/webhooks/{provider}", s.handleWebhookIntake)

	// Authenticated user & RBAC management
	s.mux.HandleFunc("GET /api/v1/auth/me", s.requireRole(domain.RoleViewer, s.handleMe))
	s.mux.HandleFunc("POST /api/v1/auth/tokens", s.requireRole(domain.RoleMember, s.handleIssueAuthToken))
	s.mux.HandleFunc("GET /api/v1/users", s.requireRole(domain.RoleViewer, s.handleListUsers))
	s.mux.HandleFunc("PATCH /api/v1/users/{uid}/role", s.requireRole(domain.RoleAdmin, s.handleUpdateUserRole))
	s.mux.HandleFunc("PATCH /api/v1/users/{uid}/active", s.requireRole(domain.RoleAdmin, s.handleUpdateUserActive))

	// Capabilities & Spaces
	s.mux.HandleFunc("GET /api/v1/capabilities/local", s.requireRole(domain.RoleViewer, s.handleLocalCapabilities))
	s.mux.HandleFunc("GET /api/v1/spaces", s.requireRole(domain.RoleViewer, s.handleListSpaces))

	// Requirements & Group Chat Orchestration
	s.mux.HandleFunc("GET /api/v1/requirements", s.requireRole(domain.RoleViewer, s.handleListRequirements))
	s.mux.HandleFunc("POST /api/v1/requirements", s.requireRole(domain.RoleMember, s.handleCreateRequirement))
	s.mux.HandleFunc("POST /api/v1/requirements/launch-group", s.requireRole(domain.RoleMember, s.handleLaunchRequirementGroup))
	s.mux.HandleFunc("PATCH /api/v1/requirements/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateRequirement))
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/promote", s.requireRole(domain.RoleMember, s.handlePromoteRequirement))
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/runs", s.requireRole(domain.RoleMember, s.handleStartRun))
	s.mux.HandleFunc("GET /api/v1/requirements/{uid}/messages", s.requireRole(domain.RoleViewer, s.handleListRequirementMessages))
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/messages", s.requireRole(domain.RoleMember, s.handlePostRequirementMessage))
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/messages/stream", s.requireRole(domain.RoleMember, s.handlePostRequirementMessageStream))
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/messages/async", s.requireRole(domain.RoleMember, s.handlePostRequirementMessageAsync))
	s.mux.HandleFunc("GET /api/v1/requirements/{uid}/active-mention", s.requireRole(domain.RoleViewer, s.handleGetActiveMention))
	s.mux.HandleFunc("POST /api/v1/requirements/{uid}/mentions/stop", s.requireRole(domain.RoleMember, s.handleStopRequirementMention))
	s.mux.HandleFunc("GET /api/v1/mentions/{streamId}/stream", s.requireRole(domain.RoleViewer, s.handleStreamMention))

	// Bots, Templates, Memories, Artifacts
	s.mux.HandleFunc("GET /api/v1/bots", s.requireRole(domain.RoleViewer, s.handleListBots))
	s.mux.HandleFunc("POST /api/v1/bots", s.requireRole(domain.RoleMember, s.handleCreateBot))
	s.mux.HandleFunc("PATCH /api/v1/bots/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateBot))
	s.mux.HandleFunc("DELETE /api/v1/bots/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteBot))
	s.mux.HandleFunc("POST /api/v1/bots/{uid}/test", s.requireRole(domain.RoleMember, s.handleTestBot))
	s.mux.HandleFunc("POST /api/v1/bots/{uid}/test/stream", s.requireRole(domain.RoleMember, s.handleTestBotStream))
	s.mux.HandleFunc("GET /api/v1/templates", s.requireRole(domain.RoleViewer, s.handleListTemplates))
	s.mux.HandleFunc("GET /api/v1/memories", s.requireRole(domain.RoleViewer, s.handleListMemories))
	s.mux.HandleFunc("POST /api/v1/memories", s.requireRole(domain.RoleMember, s.handleCreateMemory))
	s.mux.HandleFunc("PATCH /api/v1/memories/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateMemory))
	s.mux.HandleFunc("DELETE /api/v1/memories/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteMemory))
	s.mux.HandleFunc("POST /api/v1/memories/{uid}/promote", s.requireRole(domain.RoleMember, s.handlePromoteMemory))
	s.mux.HandleFunc("GET /api/v1/artifacts", s.requireRole(domain.RoleViewer, s.handleListArtifacts))
	s.mux.HandleFunc("POST /api/v1/artifacts/{uid}/reveal", s.requireRole(domain.RoleViewer, s.handleRevealArtifact))

	// Workflow Runs, SSE Stream, Diff Review & Human Gate Decisions
	s.mux.HandleFunc("GET /api/v1/runs", s.requireRole(domain.RoleViewer, s.handleListRuns))
	s.mux.HandleFunc("GET /api/v1/runs/{uid}", s.requireRole(domain.RoleViewer, s.handleGetRun))
	s.mux.HandleFunc("GET /api/v1/runs/{uid}/stream", s.requireRole(domain.RoleViewer, s.handleStreamRun))
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/comments", s.requireRole(domain.RoleMember, s.handleAddDiffComment))
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/comments/{commentUid}/resolve", s.requireRole(domain.RoleMember, s.handleToggleDiffComment))
	s.mux.HandleFunc("DELETE /api/v1/runs/{uid}/comments/{commentUid}", s.requireRole(domain.RoleMember, s.handleDeleteDiffComment))
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/decision", s.requireRole(domain.RoleMember, s.handleDecideHumanGate))
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/diff/refresh", s.requireRole(domain.RoleMember, s.handleRefreshDiff))
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/apply", s.requireRole(domain.RoleMember, s.handleApplyRunToRepo))
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/git/commit-draft", s.requireRole(domain.RoleMember, s.handleRunGitCommitDraft))
	s.mux.HandleFunc("POST /api/v1/runs/{uid}/git/commit-push", s.requireRole(domain.RoleMember, s.handleRunGitCommitPush))

	// File & Screenshot Attachments
	s.mux.HandleFunc("POST /api/v1/attachments", s.requireRole(domain.RoleMember, s.handleUploadAttachment))
	s.mux.HandleFunc("GET /api/v1/attachments/{uid}", s.requireRole(domain.RoleViewer, s.handleGetAttachment))

	// Runner Hub & Local-to-Remote Bridge
	s.mux.HandleFunc("GET /api/v1/runners", s.requireRole(domain.RoleViewer, s.handleListRunners))
	s.mux.HandleFunc("GET /api/v1/runners/ws", s.requireRole(domain.RoleMember, s.handleRunnerWS))
	s.mux.HandleFunc("GET /api/v1/remote/status", s.requireRole(domain.RoleViewer, s.handleRemoteStatus))
	s.mux.HandleFunc("POST /api/v1/remote/connect", s.requireRole(domain.RoleMember, s.handleRemoteConnect))
	s.mux.HandleFunc("POST /api/v1/remote/disconnect", s.requireRole(domain.RoleMember, s.handleRemoteDisconnect))

	// M3: Workflow Packs, HTTP->MCP Zero-Code Gateway, Pluggable Notification Channels
	s.mux.HandleFunc("GET /api/v1/packs/export", s.requireRole(domain.RoleViewer, s.handleExportPack))
	s.mux.HandleFunc("POST /api/v1/packs/import", s.requireRole(domain.RoleMember, s.handleImportPack))
	// Standard MCP Servers (stdio / Streamable HTTP / SSE)
	s.mux.HandleFunc("GET /api/v1/mcp/servers", s.requireRole(domain.RoleViewer, s.handleListMCPServers))
	s.mux.HandleFunc("POST /api/v1/mcp/servers", s.requireRole(domain.RoleMember, s.handleCreateMCPServer))
	s.mux.HandleFunc("POST /api/v1/mcp/servers/import-json", s.requireRole(domain.RoleMember, s.handleImportMCPServersJSON))
	s.mux.HandleFunc("GET /api/v1/mcp/servers/export-config", s.requireRole(domain.RoleViewer, s.handleExportMCPServersConfig))
	s.mux.HandleFunc("PATCH /api/v1/mcp/servers/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateMCPServer))
	s.mux.HandleFunc("DELETE /api/v1/mcp/servers/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteMCPServer))
	s.mux.HandleFunc("POST /api/v1/mcp/servers/{uid}/sync", s.requireRole(domain.RoleMember, s.handleSyncMCPServer))
	s.mux.HandleFunc("POST /api/v1/mcp/servers/{uid}/call", s.requireRole(domain.RoleMember, s.handleCallMCPServerTool))

	// HTTP->MCP Zero-Code Gateway & Service Groups
	s.mux.HandleFunc("POST /api/v1/mcp/rpc", s.requireRole(domain.RoleViewer, s.handleMCPRPC))
	s.mux.HandleFunc("GET /api/v1/mcp/http-groups", s.requireRole(domain.RoleViewer, s.handleListMCPHttpGroups))
	s.mux.HandleFunc("POST /api/v1/mcp/http-groups", s.requireRole(domain.RoleMember, s.handleCreateMCPHttpGroup))
	s.mux.HandleFunc("PUT /api/v1/mcp/http-groups/{slug}", s.requireRole(domain.RoleMember, s.handleUpdateMCPHttpGroup))
	s.mux.HandleFunc("DELETE /api/v1/mcp/http-groups/{slug}", s.requireRole(domain.RoleMember, s.handleDeleteMCPHttpGroup))
	s.mux.HandleFunc("GET /api/v1/mcp/tools", s.requireRole(domain.RoleViewer, s.handleListMCPTools))
	s.mux.HandleFunc("POST /api/v1/mcp/tools", s.requireRole(domain.RoleMember, s.handleCreateMCPTool))
	s.mux.HandleFunc("PATCH /api/v1/mcp/tools/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateMCPTool))
	s.mux.HandleFunc("POST /api/v1/mcp/tools/import-openapi/preview", s.requireRole(domain.RoleMember, s.handlePreviewOpenAPITools))
	s.mux.HandleFunc("POST /api/v1/mcp/tools/import-openapi", s.requireRole(domain.RoleMember, s.handleImportOpenAPITools))
	s.mux.HandleFunc("DELETE /api/v1/mcp/tools/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteMCPTool))
	s.mux.HandleFunc("POST /api/v1/mcp/tools/{uid}/invoke", s.requireRole(domain.RoleMember, s.handleInvokeMCPTool))
	s.mux.HandleFunc("GET /api/v1/mcp/logs", s.requireRole(domain.RoleViewer, s.handleListMCPLogs))
	s.mux.HandleFunc("GET /api/v1/channels", s.requireRole(domain.RoleViewer, s.handleListChannels))
	s.mux.HandleFunc("POST /api/v1/channels", s.requireRole(domain.RoleMember, s.handleCreateChannel))
	s.mux.HandleFunc("DELETE /api/v1/channels/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteChannel))
	s.mux.HandleFunc("POST /api/v1/channels/{uid}/test", s.requireRole(domain.RoleMember, s.handleTestChannel))

	// DevFlow Core Modules: Projects, Templates CRUD, Skills, AI Chat, Autopilots, Inbox, Analytics
	s.mux.HandleFunc("GET /api/v1/projects", s.requireRole(domain.RoleViewer, s.handleListProjects))
	s.mux.HandleFunc("POST /api/v1/projects", s.requireRole(domain.RoleMember, s.handleCreateProject))
	s.mux.HandleFunc("PATCH /api/v1/projects/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateProject))
	s.mux.HandleFunc("DELETE /api/v1/projects/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteProject))
	s.mux.HandleFunc("POST /api/v1/projects/{uid}/repos", s.requireRole(domain.RoleMember, s.handleAddProjectRepo))
	s.mux.HandleFunc("DELETE /api/v1/projects/{uid}/repos/{repoUid}", s.requireRole(domain.RoleMember, s.handleDeleteProjectRepo))

	s.mux.HandleFunc("POST /api/v1/templates", s.requireRole(domain.RoleMember, s.handleCreateTemplate))
	s.mux.HandleFunc("PATCH /api/v1/templates/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateTemplate))
	s.mux.HandleFunc("DELETE /api/v1/templates/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteTemplate))

	s.mux.HandleFunc("GET /api/v1/skills", s.requireRole(domain.RoleViewer, s.handleListSkills))
	s.mux.HandleFunc("POST /api/v1/skills", s.requireRole(domain.RoleMember, s.handleCreateSkill))
	s.mux.HandleFunc("POST /api/v1/skills/import-local", s.requireRole(domain.RoleMember, s.handleImportLocalSkill))
	s.mux.HandleFunc("PATCH /api/v1/skills/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateSkill))
	s.mux.HandleFunc("DELETE /api/v1/skills/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteSkill))

	s.mux.HandleFunc("GET /api/v1/chat/sessions", s.requireRole(domain.RoleViewer, s.handleListChatSessions))
	s.mux.HandleFunc("POST /api/v1/chat/sessions", s.requireRole(domain.RoleMember, s.handleCreateChatSession))
	s.mux.HandleFunc("PATCH /api/v1/chat/sessions/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateChatSession))
	s.mux.HandleFunc("DELETE /api/v1/chat/sessions/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteChatSession))
	s.mux.HandleFunc("GET /api/v1/chat/sessions/{uid}/messages", s.requireRole(domain.RoleViewer, s.handleListChatMessages))
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/messages", s.requireRole(domain.RoleMember, s.handleSendChatMessage))
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/messages/async", s.requireRole(domain.RoleMember, s.handleSendChatMessageAsync))
	s.mux.HandleFunc("GET /api/v1/chat/sessions/{uid}/active-stream", s.requireRole(domain.RoleViewer, s.handleGetActiveChatStream))
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/stop", s.requireRole(domain.RoleMember, s.handleStopChatStream))
	s.mux.HandleFunc("GET /api/v1/chat/streams/{streamId}/stream", s.requireRole(domain.RoleViewer, s.handleStreamChat))
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/reset-native", s.requireRole(domain.RoleMember, s.handleResetChatNativeSession))
	s.mux.HandleFunc("POST /api/v1/chat/sessions/{uid}/switch-bot", s.requireRole(domain.RoleMember, s.handleSwitchChatSessionBot))
	s.mux.HandleFunc("POST /api/v1/permissions/{id}/decide", s.requireRole(domain.RoleMember, s.handleDecidePermission))
	s.mux.HandleFunc("GET /api/v1/chat/sessions/{uid}/terminal/ws", s.requireRole(domain.RoleMember, s.handleChatTerminalWS))

	s.mux.HandleFunc("GET /api/v1/autopilots", s.requireRole(domain.RoleViewer, s.handleListAutopilots))
	s.mux.HandleFunc("POST /api/v1/autopilots", s.requireRole(domain.RoleMember, s.handleCreateAutopilot))
	s.mux.HandleFunc("PATCH /api/v1/autopilots/{uid}", s.requireRole(domain.RoleMember, s.handleUpdateAutopilot))
	s.mux.HandleFunc("DELETE /api/v1/autopilots/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteAutopilot))
	s.mux.HandleFunc("POST /api/v1/autopilots/{uid}/trigger", s.requireRole(domain.RoleMember, s.handleTriggerAutopilot))
	s.mux.HandleFunc("GET /api/v1/autopilots/{uid}/runs", s.requireRole(domain.RoleViewer, s.handleListAutopilotRuns))
	s.mux.HandleFunc("POST /api/v1/intake/autopilot/{token}", s.handleAutopilotWebhook)

	s.mux.HandleFunc("GET /api/v1/inbox", s.requireRole(domain.RoleViewer, s.handleListInbox))
	s.mux.HandleFunc("GET /api/v1/inbox/unread-count", s.requireRole(domain.RoleViewer, s.handleInboxUnreadCount))
	s.mux.HandleFunc("POST /api/v1/inbox/{uid}/read", s.requireRole(domain.RoleMember, s.handleMarkInboxRead))
	s.mux.HandleFunc("POST /api/v1/inbox/read-all", s.requireRole(domain.RoleMember, s.handleMarkAllInboxRead))

	// First-Class Local Worktree Sessions, PTY Terminal, Capability Overlay & Team Sync
	s.mux.HandleFunc("GET /api/v1/local-repos", s.requireRole(domain.RoleViewer, s.handleListLocalRepos))
	s.mux.HandleFunc("POST /api/v1/local-repos", s.requireRole(domain.RoleMember, s.handleAddLocalRepo))
	s.mux.HandleFunc("DELETE /api/v1/local-repos/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteLocalRepo))

	s.mux.HandleFunc("GET /api/v1/sessions", s.requireRole(domain.RoleViewer, s.handleListWorkspaceSessions))
	s.mux.HandleFunc("POST /api/v1/sessions", s.requireRole(domain.RoleMember, s.handleCreateWorkspaceSession))
	s.mux.HandleFunc("GET /api/v1/sessions/{uid}", s.requireRole(domain.RoleViewer, s.handleGetSessionSnapshot))
	s.mux.HandleFunc("DELETE /api/v1/sessions/{uid}", s.requireRole(domain.RoleMember, s.handleDeleteWorkspaceSession))
	s.mux.HandleFunc("GET /api/v1/sessions/{uid}/terminal/ws", s.requireRole(domain.RoleMember, s.handleSessionTerminalWS))
	s.mux.HandleFunc("POST /api/v1/sessions/{uid}/commit", s.requireRole(domain.RoleMember, s.handleSessionCommit))
	s.mux.HandleFunc("POST /api/v1/sessions/{uid}/comments", s.requireRole(domain.RoleMember, s.handleAddSessionComment))
	s.mux.HandleFunc("POST /api/v1/sessions/{uid}/agent", s.requireRole(domain.RoleMember, s.handleRunSessionAgent))
	s.mux.HandleFunc("POST /api/v1/sessions/{uid}/publish", s.requireRole(domain.RoleMember, s.handlePublishSessionToTeam))

	s.mux.HandleFunc("GET /api/v1/capabilities/resolved", s.requireRole(domain.RoleViewer, s.handleResolvedCapabilities))
	s.mux.HandleFunc("POST /api/v1/team/sync", s.requireRole(domain.RoleMember, s.handleSyncFromTeam))
	s.mux.HandleFunc("POST /api/v1/team/checkout", s.requireRole(domain.RoleMember, s.handleCheckoutTeamTask))
	s.mux.HandleFunc("POST /api/v1/local/import-from-team/template", s.requireRole(domain.RoleMember, s.handleImportTeamTemplateToLocal))
	s.mux.HandleFunc("POST /api/v1/local/import-from-team/bot", s.requireRole(domain.RoleMember, s.handleImportTeamBotToLocal))
	s.mux.HandleFunc("POST /api/v1/local/import-from-team/skill", s.requireRole(domain.RoleMember, s.handleImportTeamSkillToLocal))
	s.mux.HandleFunc("POST /api/v1/local/import-from-team/mcp", s.requireRole(domain.RoleMember, s.handleImportTeamMCPToLocal))
	s.mux.HandleFunc("POST /api/v1/local/import-from-team/mcp-server", s.requireRole(domain.RoleMember, s.handleImportTeamMCPServerToLocal))
	s.mux.HandleFunc("POST /api/v1/local/import-from-team/memory", s.requireRole(domain.RoleMember, s.handleImportTeamMemoryToLocal))

	s.mux.HandleFunc("GET /api/v1/analytics/overview", s.requireRole(domain.RoleViewer, s.handleAnalyticsOverview))
	s.mux.HandleFunc("GET /api/v1/analytics/calls", s.requireRole(domain.RoleViewer, s.handleAnalyticsCalls))
}

func (s *Server) requireRole(minRole domain.Role, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, err := s.authSvc.ResolveRequestUser(r)
		if err != nil || user == nil {
			writeErr(w, http.StatusUnauthorized, "authentication required")
			return
		}
		if !auth.HasMinRole(user.Role, minRole) {
			writeErr(w, http.StatusForbidden, fmt.Sprintf("insufficient role: %s requires at least %s", user.Role, minRole))
			return
		}
		next(w, r.WithContext(auth.WithUser(r.Context(), user)))
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeOK(w, map[string]any{
		"status":        "UP",
		"service":       "flowdeck-core",
		"version":       "0.5.0",
		"mode":          s.cfg.Mode,
		"dbDriver":      fallback(s.cfg.DBDriver, "sqlite"),
		"onlineRunners": s.hub.OnlineCount(),
		"timestamp":     time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	user, token, err := s.authSvc.Authenticate(in.Username, in.Password)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, err.Error())
		return
	}
	writeOK(w, map[string]any{
		"token": token,
		"user":  user,
	})
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
		Email       string `json:"email"`
		Password    string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	user, token, err := s.authSvc.Register(in.Username, in.DisplayName, in.Email, in.Password)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]any{
		"token": token,
		"user":  user,
	})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	writeOK(w, auth.UserFromContext(r.Context()))
}

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	var users []domain.User
	if err := s.db.Order("id ASC").Find(&users).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, users)
}

func (s *Server) handleUpdateUserRole(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		Role domain.Role `json:"role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	role := domain.Role(strings.ToUpper(strings.TrimSpace(string(in.Role))))
	switch role {
	case domain.RoleAdmin, domain.RoleMaintainer, domain.RoleMember, domain.RoleViewer:
	default:
		writeErr(w, http.StatusBadRequest, "invalid role (use ADMIN, MAINTAINER, MEMBER, or VIEWER)")
		return
	}
	var user domain.User
	if err := s.db.Where("uid = ?", uid).First(&user).Error; err != nil {
		writeErr(w, http.StatusNotFound, "user not found")
		return
	}
	if err := s.db.Model(&user).Update("role", role).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	user.Role = role
	writeOK(w, user)
}

func (s *Server) handleUpdateUserActive(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		Active bool `json:"active"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	cur := auth.UserFromContext(r.Context())
	if cur != nil && cur.UID == uid && !in.Active {
		writeErr(w, http.StatusBadRequest, "不能禁用当前正在登录的管理员账号")
		return
	}
	var user domain.User
	if err := s.db.Where("uid = ?", uid).First(&user).Error; err != nil {
		writeErr(w, http.StatusNotFound, "user not found")
		return
	}
	if err := s.db.Model(&user).Update("active", in.Active).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	user.Active = in.Active
	writeOK(w, user)
}

func (s *Server) handleIssueAuthToken(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeErr(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var in struct {
		Label   string `json:"label"`
		TTLDays int    `json:"ttlDays"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	label := fallback(strings.TrimSpace(in.Label), "runner-token")
	ttl := 90 * 24 * time.Hour
	if in.TTLDays > 0 && in.TTLDays <= 365 {
		ttl = time.Duration(in.TTLDays) * 24 * time.Hour
	}
	raw, err := s.authSvc.IssueToken(user.UID, label, ttl)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{
		"token": raw,
		"label": label,
	})
}

func (s *Server) handleListRunners(w http.ResponseWriter, r *http.Request) {
	var list []domain.RunnerNode
	if err := s.db.Order("CASE WHEN status = 'ONLINE' THEN 0 WHEN status = 'BUSY' THEN 1 ELSE 2 END, last_heartbeat_at DESC").Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleRunnerWS(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	s.hub.HandleWebSocket(w, r, user)
}

func (s *Server) handleRemoteStatus(w http.ResponseWriter, r *http.Request) {
	writeOK(w, s.bridge.Status())
}

func (s *Server) handleRemoteConnect(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ServerURL string   `json:"serverUrl"`
		Token     string   `json:"token"`
		Name      string   `json:"name"`
		Tags      []string `json:"tags"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.ServerURL) == "" {
		writeErr(w, http.StatusBadRequest, "serverUrl is required")
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = s.cfg.RunnerName
	}
	tags := in.Tags
	if len(tags) == 0 {
		tags = s.cfg.RunnerTags
	}
	st := s.bridge.Connect(in.ServerURL, in.Token, name, tags)
	writeOK(w, st)
}

func (s *Server) handleRemoteDisconnect(w http.ResponseWriter, r *http.Request) {
	s.bridge.Disconnect()
	writeOK(w, s.bridge.Status())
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

	var creatorUID, creatorName string
	if u := auth.UserFromContext(r.Context()); u != nil {
		creatorUID = u.UID
		creatorName = fallback(strings.TrimSpace(u.DisplayName), u.Username)
	}
	assigneeUID, assignee := s.resolveUserLabel(in.AssigneeUID)
	if assignee == "" {
		assignee = strings.TrimSpace(in.Assignee)
	}
	if assigneeUID == "" && assignee == "" && creatorUID != "" {
		assigneeUID = creatorUID
		assignee = creatorName
	}
	reviewerUID, reviewerName := s.resolveUserLabel(in.ReviewerUID)

	var total int64
	s.db.Model(&domain.Requirement{}).Count(&total)
	req := domain.Requirement{
		UID:           "req_" + uuid.NewString()[:8],
		Code:          fmt.Sprintf("FD-%d", 101+total),
		SpaceUID:      space.UID,
		ProjectUID:    projectUID,
		Scope:         space.Scope,
		Title:         strings.TrimSpace(in.Title),
		Description:   strings.TrimSpace(in.Description),
		Status:        "BACKLOG",
		Priority:      fallback(strings.ToUpper(strings.TrimSpace(in.Priority)), "MEDIUM"),
		SourceType:    fallback(strings.ToUpper(strings.TrimSpace(in.SourceType)), "MANUAL"),
		SourceRef:     strings.TrimSpace(in.SourceRef),
		AssigneeUID:   assigneeUID,
		Assignee:      assignee,
		CreatorUID:    creatorUID,
		CreatorName:   creatorName,
		ReviewerUID:   reviewerUID,
		ReviewerName:  reviewerName,
		RepoPath:      strings.TrimSpace(in.RepoPath),
		ExecutionMode: fallback(strings.ToUpper(strings.TrimSpace(in.ExecutionMode)), "HYBRID"),
	}
	if err := s.db.Create(&req).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, req)
}

func (s *Server) resolveUserLabel(userUID string) (string, string) {
	uid := strings.TrimSpace(userUID)
	if uid == "" {
		return "", ""
	}
	var u domain.User
	if err := s.db.Where("uid = ?", uid).First(&u).Error; err == nil {
		return u.UID, fallback(strings.TrimSpace(u.DisplayName), u.Username)
	}
	return uid, uid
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
		AssigneeUID *string `json:"assigneeUid"`
		Assignee    *string `json:"assignee"`
		ReviewerUID *string `json:"reviewerUid"`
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
	var changeNotes []string
	if in.AssigneeUID != nil {
		aUID, aName := s.resolveUserLabel(*in.AssigneeUID)
		if aUID != req.AssigneeUID {
			updates["assignee_uid"] = aUID
			updates["assignee"] = aName
			if aName != "" {
				changeNotes = append(changeNotes, fmt.Sprintf("负责人已变更为「%s」", aName))
			} else {
				changeNotes = append(changeNotes, "已清空负责人")
			}
		}
	} else if in.Assignee != nil {
		updates["assignee"] = strings.TrimSpace(*in.Assignee)
	}
	if in.ReviewerUID != nil {
		rUID, rName := s.resolveUserLabel(*in.ReviewerUID)
		if rUID != req.ReviewerUID {
			updates["reviewer_uid"] = rUID
			updates["reviewer_name"] = rName
			if rName != "" {
				changeNotes = append(changeNotes, fmt.Sprintf("审批人已指定为「%s」", rName))
			} else {
				changeNotes = append(changeNotes, "已清空指定审批人")
			}
		}
	}
	if len(updates) > 0 {
		if err := s.db.Model(&req).Updates(updates).Error; err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		_ = s.db.Where("uid = ?", uid).First(&req).Error
		if len(changeNotes) > 0 {
			actor := "系统"
			if u := auth.UserFromContext(r.Context()); u != nil {
				actor = fallback(u.DisplayName, u.Username)
			}
			_, _ = s.workflow.AppendGroupMessage(service.GroupMessageInput{
				RequirementUID: req.UID,
				MsgKind:        "system",
				SenderType:     "system",
				SenderName:     actor,
				Content:        fmt.Sprintf("%s：%s", actor, strings.Join(changeNotes, " · ")),
			})
		}
	}
	writeOK(w, req)
}

func (s *Server) handlePromoteRequirement(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var body struct {
		TargetSpaceUID string `json:"targetSpaceUid"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)

	promoted, _, err := s.workflow.PromoteRequirement(uid, body.TargetSpaceUID)
	if err != nil {
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "not found") {
			status = http.StatusNotFound
		}
		writeErr(w, status, err.Error())
		return
	}
	writeOK(w, promoted)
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
	scope := in.Scope
	if scope != domain.ScopeTeam {
		scope = domain.ScopePersonal
	}
	// In server mode, creating shared TEAM bots requires MAINTAINER+.
	if s.cfg.Mode == config.ModeServer && scope == domain.ScopeTeam {
		if u := auth.UserFromContext(r.Context()); u != nil && !auth.HasMinRole(u.Role, domain.RoleMaintainer) {
			writeErr(w, http.StatusForbidden, "creating shared TEAM bots requires MAINTAINER or ADMIN role")
			return
		}
	}
	spaceUID := strings.TrimSpace(in.SpaceUID)
	if spaceUID == "" {
		var sp domain.Space
		if err := s.db.Where("scope = ?", scope).First(&sp).Error; err == nil {
			spaceUID = sp.UID
		}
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
		UID:          "bot_" + uuid.NewString()[:8],
		SpaceUID:     spaceUID,
		Scope:        scope,
		RoleKey:      strings.TrimSpace(in.RoleKey),
		Name:         strings.TrimSpace(in.Name),
		Avatar:       strings.TrimSpace(in.Avatar),
		Description:  strings.TrimSpace(in.Description),
		ExecutorKind: kind,
		Provider:     strings.TrimSpace(in.Provider),
		Model:        strings.TrimSpace(in.Model),
		BaseURL:      strings.TrimSpace(in.BaseURL),
		APIKeyEnv:    strings.TrimSpace(in.APIKeyEnv),
		SystemPrompt:     strings.TrimSpace(in.SystemPrompt),
		RunnerTag:        strings.TrimSpace(in.RunnerTag),
		SkillUIDsCSV:     strings.TrimSpace(in.SkillUIDsCSV),
		MCPServerUIDsCSV: strings.TrimSpace(in.MCPServerUIDsCSV),
		MCPToolUIDsCSV:   strings.TrimSpace(in.MCPToolUIDsCSV),
		Enabled:          true,
	}
	if err := s.db.Create(&bot).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, bot)
}

func (s *Server) handleUpdateBot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var bot domain.BotAgent
	if err := s.db.Where("uid = ?", uid).First(&bot).Error; err != nil {
		writeErr(w, http.StatusNotFound, "bot not found")
		return
	}
	if s.cfg.Mode == config.ModeServer && bot.Scope == domain.ScopeTeam {
		if u := auth.UserFromContext(r.Context()); u != nil && !auth.HasMinRole(u.Role, domain.RoleMaintainer) {
			writeErr(w, http.StatusForbidden, "modifying shared TEAM bots requires MAINTAINER or ADMIN role")
			return
		}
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
	scope := in.Scope
	if scope != domain.ScopeTeam {
		scope = domain.ScopePersonal
	}
	layer := strings.ToUpper(strings.TrimSpace(in.Layer))
	if layer != "TEAM_GLOBAL" && layer != "TEAM_PROJECT" && layer != "PERSONAL" {
		if scope == domain.ScopeTeam {
			layer = "TEAM_PROJECT"
		} else {
			layer = "PERSONAL"
		}
	}
	if layer == "TEAM_GLOBAL" || layer == "TEAM_PROJECT" {
		scope = domain.ScopeTeam
	}
	spaceUID := strings.TrimSpace(in.SpaceUID)
	if spaceUID == "" {
		var sp domain.Space
		if err := s.db.Where("scope = ?", scope).First(&sp).Error; err == nil {
			spaceUID = sp.UID
		}
	}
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

func (s *Server) handlePromoteMemory(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var body struct {
		TargetSpaceUID string `json:"targetSpaceUid"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	promoted, err := s.workflow.PromoteMemory(uid, body.TargetSpaceUID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, promoted)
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
	author := strings.TrimSpace(in.Author)
	if author == "" {
		if u := auth.UserFromContext(r.Context()); u != nil {
			author = u.Username
		}
	}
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
	author := strings.TrimSpace(in.Author)
	if author == "" {
		if u := auth.UserFromContext(r.Context()); u != nil {
			author = u.Username
		}
	}
	run, err := s.workflow.DecideHumanGate(r.Context(), runUID, in.Decision, in.Comment, author)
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
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Hub-Signature-256, X-Gitee-Token, X-FlowDeck-Signature")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
