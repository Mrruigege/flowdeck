package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/auth"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/service"
)

// ==================== Local Repos ====================

func (s *Server) handleListLocalRepos(w http.ResponseWriter, r *http.Request) {
	list, err := s.workspace.ListLocalRepos()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleAddLocalRepo(w http.ResponseWriter, r *http.Request) {
	var in struct {
		RepoPath   string `json:"repoPath"`
		ProjectUID string `json:"projectUid"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	repo, err := s.workspace.AddLocalRepo(r.Context(), in.RepoPath, in.ProjectUID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, repo)
}

func (s *Server) handleDeleteLocalRepo(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	_ = s.workspace.DeleteLocalRepo(uid)
	writeOK(w, map[string]any{"deleted": uid})
}

// ==================== First-Class Workspace Sessions (Orca Worktrees) ====================

func (s *Server) handleListWorkspaceSessions(w http.ResponseWriter, r *http.Request) {
	list, err := s.workspace.ListSessions()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateWorkspaceSession(w http.ResponseWriter, r *http.Request) {
	var in service.CreateSessionInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	teamURL := s.bridge.Status().ServerURL
	sess, err := s.workspace.CreateSession(r.Context(), in, s.cfg.Addr, teamURL)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, sess)
}

func (s *Server) handleGetSessionSnapshot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	snap, err := s.workspace.GetSessionSnapshot(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, snap)
}

func (s *Server) handleDeleteWorkspaceSession(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	s.ptyMgr.Kill(uid)
	removeWT := r.URL.Query().Get("removeWorktree") != "0"
	if err := s.workspace.DeleteSession(r.Context(), uid, removeWT); err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

func (s *Server) handleSessionTerminalWS(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	sess, err := s.workspace.GetSession(uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	initCmd := strings.TrimSpace(r.URL.Query().Get("cmd"))
	if initCmd == "" {
		initCmd = sess.AgentCommand
	}
	extraEnv := map[string]string{
		"FLOWDECK_WORKTREE":     sess.WorktreePath,
		"FLOWDECK_BRANCH":       sess.BranchName,
		"FLOWDECK_CONTEXT_FILE": sess.WorktreePath + "/.flowdeck/context.md",
		"FLOWDECK_MCP_CONFIG":   sess.WorktreePath + "/.flowdeck/mcp-gateway.json",
	}
	s.ptyMgr.HandleWebSocket(w, r, sess.UID, sess.WorktreePath, initCmd, extraEnv)
}

func (s *Server) handleSessionCommit(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		Message string `json:"message"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	sha, err := s.workspace.CommitSession(r.Context(), uid, in.Message)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]any{"commitSha": sha})
}

func (s *Server) handleAddSessionComment(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		FilePath   string `json:"filePath"`
		LineNumber int    `json:"lineNumber"`
		Side       string `json:"side"`
		Author     string `json:"author"`
		Body       string `json:"body"`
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
	c, err := s.workspace.AddSessionComment(uid, in.FilePath, in.LineNumber, in.Side, author, in.Body)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, c)
}

func (s *Server) handleRunSessionAgent(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		BotUID string `json:"botUid"`
		Prompt string `json:"prompt"`
		DryRun bool   `json:"dryRun"`
		Stream bool   `json:"stream"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	teamURL := s.bridge.Status().ServerURL

	if in.Stream || strings.Contains(r.Header.Get("Accept"), "text/event-stream") {
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeErr(w, http.StatusInternalServerError, "streaming unsupported")
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		out, err := s.workspace.RunSessionAgent(r.Context(), uid, in.BotUID, in.Prompt, in.DryRun, s.cfg.Addr, teamURL, func(ev executor.StreamEvent) {
			raw, _ := json.Marshal(ev)
			_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, string(raw))
			flusher.Flush()
		})
		donePayload, _ := json.Marshal(map[string]any{"output": out, "error": errString(err)})
		_, _ = fmt.Fprintf(w, "event: done\ndata: %s\n\n", string(donePayload))
		flusher.Flush()
		return
	}

	out, err := s.workspace.RunSessionAgent(r.Context(), uid, in.BotUID, in.Prompt, in.DryRun, s.cfg.Addr, teamURL, nil)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]any{"output": out})
}

func (s *Server) handlePublishSessionToTeam(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		Summary string `json:"summary"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	author := "developer"
	if u := auth.UserFromContext(r.Context()); u != nil {
		author = u.Username
	}
	req, art, err := s.workspace.PublishSessionToTeam(r.Context(), uid, in.Summary, author)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, map[string]any{"requirement": req, "artifact": art})
}

// ==================== Team <-> Local Integration APIs ====================

func (s *Server) handleResolvedCapabilities(w http.ResponseWriter, r *http.Request) {
	teamURL := strings.TrimSpace(r.URL.Query().Get("teamUrl"))
	if teamURL == "" {
		teamURL = s.bridge.Status().ServerURL
	}
	writeOK(w, s.workspace.GetResolvedCapabilities(s.cfg.Addr, teamURL))
}

func (s *Server) handleSyncFromTeam(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ServerURL string `json:"serverUrl"`
		Token     string `json:"token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	res, err := s.workspace.SyncFromTeam(r.Context(), in.ServerURL, in.Token)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeOK(w, res)
}

func (s *Server) handleCheckoutTeamTask(w http.ResponseWriter, r *http.Request) {
	var in struct {
		RequirementUID string `json:"requirementUid"`
		RepoPath       string `json:"repoPath"`
		AgentCommand   string `json:"agentCommand"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	teamURL := s.bridge.Status().ServerURL
	sess, err := s.workspace.CheckoutTeamTask(r.Context(), in.RequirementUID, in.RepoPath, in.AgentCommand, s.cfg.Addr, teamURL)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, sess)
}
