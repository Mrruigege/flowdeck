package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/auth"
	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/service"
	"github.com/google/uuid"
)

// ==================== Projects & Multi-Repo ====================

func (s *Server) handleListProjects(w http.ResponseWriter, r *http.Request) {
	q := s.db.Model(&domain.Project{}).Order("id ASC")
	if scope := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("scope"))); scope == "PERSONAL" || scope == "TEAM" {
		q = q.Where("scope = ?", scope)
	}
	var list []domain.Project
	if err := q.Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	for i := range list {
		var repos []domain.ProjectRepository
		_ = s.db.Where("project_uid = ?", list[i].UID).Order("is_primary DESC, id ASC").Find(&repos).Error
		list[i].Repositories = repos
	}
	writeOK(w, list)
}

func (s *Server) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SpaceUID      string       `json:"spaceUid"`
		Scope         domain.Scope `json:"scope"`
		Code          string       `json:"code"`
		Name          string       `json:"name"`
		Description   string       `json:"description"`
		RepoPath      string       `json:"repoPath"`
		GitRemoteURL  string       `json:"gitRemoteUrl"`
		BaseBranch    string       `json:"baseBranch"`
		BranchPrefix  string       `json:"branchPrefix"`
		MergeStrategy string       `json:"mergeStrategy"`
		OwnerUID      string       `json:"ownerUid"`
		ProjectRules  string       `json:"projectRules"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" {
		writeErr(w, http.StatusBadRequest, "project name is required")
		return
	}
	scope := in.Scope
	if scope != domain.ScopePersonal {
		scope = domain.ScopeTeam
	}
	spaceUID := strings.TrimSpace(in.SpaceUID)
	if spaceUID == "" {
		var sp domain.Space
		if err := s.db.Where("scope = ?", scope).First(&sp).Error; err == nil {
			spaceUID = sp.UID
		}
	}
	code := strings.TrimSpace(in.Code)
	if code == "" {
		code = "prj-" + uuid.NewString()[:6]
	}
	ownerUID, ownerName := s.resolveUserLabel(in.OwnerUID)
	if ownerUID == "" {
		if u := auth.UserFromContext(r.Context()); u != nil {
			ownerUID = u.UID
			ownerName = fallback(u.DisplayName, u.Username)
		}
	}
	proj := domain.Project{
		UID:           "prj_" + uuid.NewString()[:8],
		Code:          code,
		SpaceUID:      spaceUID,
		Scope:         scope,
		Name:          strings.TrimSpace(in.Name),
		Description:   strings.TrimSpace(in.Description),
		RepoPath:      strings.TrimSpace(in.RepoPath),
		GitRemoteURL:  strings.TrimSpace(in.GitRemoteURL),
		BaseBranch:    fallback(strings.TrimSpace(in.BaseBranch), "main"),
		BranchPrefix:  fallback(strings.TrimSpace(in.BranchPrefix), "flowdeck/"),
		MergeStrategy: fallback(strings.ToUpper(strings.TrimSpace(in.MergeStrategy)), "CREATE_MR"),
		OwnerUID:      ownerUID,
		OwnerName:     ownerName,
		ProjectRules:  strings.TrimSpace(in.ProjectRules),
	}
	if err := s.db.Create(&proj).Error; err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, proj)
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var proj domain.Project
	if err := s.db.Where("uid = ?", uid).First(&proj).Error; err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	var in struct {
		Name          *string `json:"name"`
		Description   *string `json:"description"`
		RepoPath      *string `json:"repoPath"`
		GitRemoteURL  *string `json:"gitRemoteUrl"`
		BaseBranch    *string `json:"baseBranch"`
		BranchPrefix  *string `json:"branchPrefix"`
		MergeStrategy *string `json:"mergeStrategy"`
		OwnerUID      *string `json:"ownerUid"`
		ProjectRules  *string `json:"projectRules"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updates := map[string]any{}
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		updates["name"] = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		updates["description"] = strings.TrimSpace(*in.Description)
	}
	if in.RepoPath != nil {
		updates["repo_path"] = strings.TrimSpace(*in.RepoPath)
	}
	if in.GitRemoteURL != nil {
		updates["git_remote_url"] = strings.TrimSpace(*in.GitRemoteURL)
	}
	if in.BaseBranch != nil && strings.TrimSpace(*in.BaseBranch) != "" {
		updates["base_branch"] = strings.TrimSpace(*in.BaseBranch)
	}
	if in.BranchPrefix != nil {
		updates["branch_prefix"] = strings.TrimSpace(*in.BranchPrefix)
	}
	if in.MergeStrategy != nil {
		updates["merge_strategy"] = strings.ToUpper(strings.TrimSpace(*in.MergeStrategy))
	}
	if in.OwnerUID != nil {
		oUID, oName := s.resolveUserLabel(*in.OwnerUID)
		updates["owner_uid"] = oUID
		updates["owner_name"] = oName
	}
	if in.ProjectRules != nil {
		updates["project_rules"] = strings.TrimSpace(*in.ProjectRules)
	}
	if len(updates) > 0 {
		_ = s.db.Model(&proj).Updates(updates).Error
		_ = s.db.Where("uid = ?", uid).First(&proj).Error
	}
	writeOK(w, proj)
}

func (s *Server) handleDeleteProject(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	_ = s.db.Where("project_uid = ?", uid).Delete(&domain.ProjectRepository{}).Error
	res := s.db.Where("uid = ?", uid).Delete(&domain.Project{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

func (s *Server) handleAddProjectRepo(w http.ResponseWriter, r *http.Request) {
	projUID := r.PathValue("uid")
	var proj domain.Project
	if err := s.db.Where("uid = ?", projUID).First(&proj).Error; err != nil {
		writeErr(w, http.StatusNotFound, "project not found")
		return
	}
	var in struct {
		Name         string `json:"name"`
		RepoRole     string `json:"repoRole"`
		RepoPath     string `json:"repoPath"`
		GitRemoteURL string `json:"gitRemoteUrl"`
		BaseBranch   string `json:"baseBranch"`
		PrimaryRepo  bool   `json:"primaryRepo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.RepoPath) == "" {
		writeErr(w, http.StatusBadRequest, "name and repoPath are required")
		return
	}
	repo := domain.ProjectRepository{
		UID:          "rep_" + uuid.NewString()[:8],
		ProjectUID:   projUID,
		Name:         strings.TrimSpace(in.Name),
		RepoRole:     fallback(strings.ToUpper(strings.TrimSpace(in.RepoRole)), "GENERAL"),
		RepoPath:     strings.TrimSpace(in.RepoPath),
		GitRemoteURL: strings.TrimSpace(in.GitRemoteURL),
		BaseBranch:   fallback(strings.TrimSpace(in.BaseBranch), proj.BaseBranch),
		PrimaryRepo:  in.PrimaryRepo,
	}
	if err := s.db.Create(&repo).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if repo.PrimaryRepo || proj.RepoPath == "" {
		_ = s.db.Model(&proj).Update("repo_path", repo.RepoPath).Error
	}
	writeOK(w, repo)
}

func (s *Server) handleDeleteProjectRepo(w http.ResponseWriter, r *http.Request) {
	repoUID := r.PathValue("repoUid")
	_ = s.db.Where("uid = ?", repoUID).Delete(&domain.ProjectRepository{}).Error
	writeOK(w, map[string]any{"deleted": repoUID})
}

// ==================== Workflow Templates CRUD ====================

func (s *Server) handleCreateTemplate(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Scope       domain.Scope `json:"scope"`
		Name        string       `json:"name"`
		Description string       `json:"description"`
		GraphJSON   string       `json:"graphJson"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.GraphJSON) == "" {
		writeErr(w, http.StatusBadRequest, "name and graphJson are required")
		return
	}
	scope := in.Scope
	if scope != domain.ScopePersonal {
		scope = domain.ScopeTeam
	}
	spaceUID := "spc_team_default"
	if scope == domain.ScopePersonal {
		spaceUID = "spc_personal_default"
	}
	tpl := domain.WorkflowTemplate{
		UID:         "wft_" + uuid.NewString()[:8],
		SpaceUID:    spaceUID,
		Scope:       scope,
		Name:        strings.TrimSpace(in.Name),
		Description: strings.TrimSpace(in.Description),
		GraphJSON:   strings.TrimSpace(in.GraphJSON),
	}
	if err := s.db.Create(&tpl).Error; err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, tpl)
}

func (s *Server) handleUpdateTemplate(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var tpl domain.WorkflowTemplate
	if err := s.db.Where("uid = ?", uid).First(&tpl).Error; err != nil {
		writeErr(w, http.StatusNotFound, "template not found")
		return
	}
	var in struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		GraphJSON   *string `json:"graphJson"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updates := map[string]any{}
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		updates["name"] = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		updates["description"] = strings.TrimSpace(*in.Description)
	}
	if in.GraphJSON != nil && strings.TrimSpace(*in.GraphJSON) != "" {
		updates["graph_json"] = strings.TrimSpace(*in.GraphJSON)
	}
	if len(updates) > 0 {
		_ = s.db.Model(&tpl).Updates(updates).Error
		_ = s.db.Where("uid = ?", uid).First(&tpl).Error
	}
	writeOK(w, tpl)
}

func (s *Server) handleDeleteTemplate(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.WorkflowTemplate{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "template not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

// ==================== Skills Center & MCP Call Logs ====================

func (s *Server) handleListSkills(w http.ResponseWriter, r *http.Request) {
	var list []domain.SkillDefinition
	if err := s.db.Order("id ASC").Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateSkill(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Scope       domain.Scope `json:"scope"`
		Code        string       `json:"code"`
		Name        string       `json:"name"`
		Description string       `json:"description"`
		ContentMd   string       `json:"contentMd"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.ContentMd) == "" {
		writeErr(w, http.StatusBadRequest, "name and contentMd are required")
		return
	}
	scope := in.Scope
	if scope != domain.ScopePersonal {
		scope = domain.ScopeTeam
	}
	spaceUID := "spc_team_default"
	if scope == domain.ScopePersonal {
		spaceUID = "spc_personal_default"
	}
	code := strings.TrimSpace(in.Code)
	if code == "" {
		code = "skill-" + uuid.NewString()[:6]
	}
	sk := domain.SkillDefinition{
		UID:         "skl_" + uuid.NewString()[:8],
		Code:        code,
		SpaceUID:    spaceUID,
		Scope:       scope,
		Name:        strings.TrimSpace(in.Name),
		Description: strings.TrimSpace(in.Description),
		ContentMd:   strings.TrimSpace(in.ContentMd),
		SourceType:  "INLINE",
		Enabled:     true,
	}
	if err := s.db.Create(&sk).Error; err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, sk)
}

func (s *Server) handleUpdateSkill(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var sk domain.SkillDefinition
	if err := s.db.Where("uid = ?", uid).First(&sk).Error; err != nil {
		writeErr(w, http.StatusNotFound, "skill not found")
		return
	}
	var in struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		ContentMd   *string `json:"contentMd"`
		Enabled     *bool   `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updates := map[string]any{}
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		updates["name"] = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		updates["description"] = strings.TrimSpace(*in.Description)
	}
	if in.ContentMd != nil {
		updates["content_md"] = strings.TrimSpace(*in.ContentMd)
	}
	if in.Enabled != nil {
		updates["enabled"] = *in.Enabled
	}
	if len(updates) > 0 {
		_ = s.db.Model(&sk).Updates(updates).Error
		_ = s.db.Where("uid = ?", uid).First(&sk).Error
	}
	writeOK(w, sk)
}

func (s *Server) handleDeleteSkill(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.SkillDefinition{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "skill not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

func (s *Server) handleListMCPLogs(w http.ResponseWriter, r *http.Request) {
	var list []domain.MCPToolCallLog
	if err := s.db.Order("id DESC").Limit(50).Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

// ==================== AI Chat Workbench ====================

func (s *Server) handleListChatSessions(w http.ResponseWriter, r *http.Request) {
	userFilter := ""
	if s.cfg.Mode == config.ModeServer {
		if u := auth.UserFromContext(r.Context()); u != nil {
			userFilter = u.UID
		}
	}
	list, err := s.chat.ListSessionsForUser(userFilter)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateChatSession(w http.ResponseWriter, r *http.Request) {
	var in struct {
		BotUID     string       `json:"botUid"`
		ProjectUID string       `json:"projectUid"`
		Title      string       `json:"title"`
		Scope      domain.Scope `json:"scope"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	userUID := ""
	if u := auth.UserFromContext(r.Context()); u != nil {
		userUID = u.UID
	}
	scope := in.Scope
	if s.cfg.Mode == config.ModeServer {
		scope = domain.ScopeTeam
	}
	sess, err := s.chat.CreateSession(userUID, in.BotUID, in.ProjectUID, in.Title, scope)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, sess)
}

func (s *Server) ensureChatSessionAccess(w http.ResponseWriter, r *http.Request, sessionUID string) bool {
	if s.cfg.Mode != config.ModeServer {
		return true
	}
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeErr(w, http.StatusUnauthorized, "authentication required")
		return false
	}
	var sess domain.ChatSession
	if err := s.db.Where("uid = ?", sessionUID).First(&sess).Error; err != nil {
		writeErr(w, http.StatusNotFound, "chat session not found")
		return false
	}
	if sess.UserUID != "" && sess.UserUID != user.UID && user.Role != domain.RoleAdmin {
		writeErr(w, http.StatusForbidden, "无权访问其他成员的私有对话")
		return false
	}
	return true
}

func (s *Server) handleUpdateChatSession(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	if !s.ensureChatSessionAccess(w, r, uid) {
		return
	}
	var in struct {
		Title      *string `json:"title"`
		ProjectUID *string `json:"projectUid"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	sess, err := s.chat.UpdateSession(uid, in.Title, in.ProjectUID)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, sess)
}

func (s *Server) handleSwitchChatSessionBot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		BotUID       string `json:"botUid"`
		CarryContext *bool  `json:"carryContext"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.BotUID) == "" {
		writeErr(w, http.StatusBadRequest, "botUid is required")
		return
	}
	carry := true
	if in.CarryContext != nil {
		carry = *in.CarryContext
	}
	sess, notice, err := s.chat.SwitchSessionBot(uid, in.BotUID, carry)
	if err != nil {
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "not found") {
			status = http.StatusNotFound
		}
		writeErr(w, status, err.Error())
		return
	}
	writeOK(w, map[string]any{
		"session":       sess,
		"noticeMessage": notice,
	})
}

func (s *Server) handleDeleteChatSession(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	if !s.ensureChatSessionAccess(w, r, uid) {
		return
	}
	if err := s.chat.DeleteSession(uid); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

func (s *Server) handleSendChatMessageAsync(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	if !s.ensureChatSessionAccess(w, r, uid) {
		return
	}
	var in struct {
		Content        string                   `json:"content"`
		Attachments    []executor.AttachmentRef `json:"attachments"`
		PermissionMode string                   `json:"permissionMode"`
		DryRun         bool                     `json:"dryRun"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	permMode := executor.NormalizePermissionMode(in.PermissionMode, false)
	res, err := s.chat.StartMessageAsyncWithOptions(uid, in.Content, in.Attachments, permMode, in.DryRun)
	if err != nil {
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "not found") {
			status = http.StatusNotFound
		}
		writeErr(w, status, err.Error())
		return
	}
	writeOK(w, res)
}

func (s *Server) handleGetActiveChatStream(w http.ResponseWriter, r *http.Request) {
	uid := strings.TrimSpace(r.PathValue("uid"))
	writeOK(w, map[string]any{
		"active": s.chat.GetActiveStream(uid),
	})
}

func (s *Server) handleStopChatStream(w http.ResponseWriter, r *http.Request) {
	uid := strings.TrimSpace(r.PathValue("uid"))
	stopped := s.chat.StopActiveStream(uid)
	writeOK(w, map[string]any{"stopped": stopped})
}

func (s *Server) handleStreamChat(w http.ResponseWriter, r *http.Request) {
	streamID := strings.TrimSpace(r.PathValue("streamId"))
	if streamID == "" {
		writeErr(w, http.StatusBadRequest, "streamId is required")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	history, ch, unsub := s.chat.Broker().Subscribe(streamID)
	defer unsub()

	sendEv := func(ev service.RunEvent) bool {
		payload := ev.Meta
		if payload == nil {
			payload = map[string]any{}
		}
		raw, err := json.Marshal(payload)
		if err != nil {
			return false
		}
		_, _ = fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.Seq, ev.Type, string(raw))
		flusher.Flush()
		return ev.Type == "done" || ev.Type == "error"
	}

	for _, ev := range history {
		if sendEv(ev) {
			return
		}
	}

	ticker := time.NewTicker(12 * time.Second)
	defer ticker.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-ch:
			if sendEv(ev) {
				return
			}
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) handleListChatMessages(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	if !s.ensureChatSessionAccess(w, r, uid) {
		return
	}
	msgs, err := s.chat.ListMessages(uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, msgs)
}

func (s *Server) handleSendChatMessage(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		Content string `json:"content"`
		DryRun  bool   `json:"dryRun"`
		Stream  bool   `json:"stream"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	if in.Stream || strings.Contains(r.Header.Get("Accept"), "text/event-stream") {
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeErr(w, http.StatusInternalServerError, "streaming unsupported")
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")

		msg, err := s.chat.SendMessage(r.Context(), uid, in.Content, in.DryRun, func(ev executor.StreamEvent) {
			raw, _ := json.Marshal(ev)
			_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, string(raw))
			flusher.Flush()
		})
		donePayload, _ := json.Marshal(map[string]any{
			"message": msg,
			"error":   errString(err),
		})
		_, _ = fmt.Fprintf(w, "event: done\ndata: %s\n\n", string(donePayload))
		flusher.Flush()
		return
	}

	msg, err := s.chat.SendMessage(r.Context(), uid, in.Content, in.DryRun, nil)
	if err != nil && msg == nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, msg)
}

// ==================== Autopilot Jobs & Runs ====================

func (s *Server) handleListAutopilots(w http.ResponseWriter, r *http.Request) {
	var list []domain.AutopilotJob
	if err := s.db.Order("id DESC").Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateAutopilot(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Scope       domain.Scope `json:"scope"`
		Name        string       `json:"name"`
		Description string       `json:"description"`
		Runbook     string       `json:"runbook"`
		BotUID      string       `json:"botUid"`
		ProjectUID  string       `json:"projectUid"`
		TriggerType string       `json:"triggerType"`
		CronExpr    string       `json:"cronExpr"`
		DryRun      *bool        `json:"dryRun"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.Runbook) == "" {
		writeErr(w, http.StatusBadRequest, "name and runbook are required")
		return
	}
	scope := in.Scope
	if scope != domain.ScopePersonal {
		scope = domain.ScopeTeam
	}
	spaceUID := "spc_team_default"
	if scope == domain.ScopePersonal {
		spaceUID = "spc_personal_default"
	}
	var bot domain.BotAgent
	if strings.TrimSpace(in.BotUID) != "" {
		_ = s.db.Where("uid = ?", in.BotUID).First(&bot).Error
	}
	if bot.ID == 0 {
		_ = s.db.Where("enabled = ?", true).Order("id ASC").First(&bot).Error
	}
	dryRun := true
	if in.DryRun != nil {
		dryRun = *in.DryRun
	}
	job := domain.AutopilotJob{
		UID:          "apj_" + uuid.NewString()[:8],
		Code:         "ap-" + uuid.NewString()[:6],
		SpaceUID:     spaceUID,
		Scope:        scope,
		Name:         strings.TrimSpace(in.Name),
		Description:  strings.TrimSpace(in.Description),
		Runbook:      strings.TrimSpace(in.Runbook),
		BotUID:       bot.UID,
		BotName:      bot.Name,
		ProjectUID:   strings.TrimSpace(in.ProjectUID),
		TriggerType:  fallback(strings.ToUpper(strings.TrimSpace(in.TriggerType)), "CRON"),
		CronExpr:     strings.TrimSpace(in.CronExpr),
		WebhookToken: "whk_" + uuid.NewString()[:12],
		DryRun:       dryRun,
		Enabled:      true,
	}
	if err := s.db.Create(&job).Error; err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, job)
}

func (s *Server) handleUpdateAutopilot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var job domain.AutopilotJob
	if err := s.db.Where("uid = ?", uid).First(&job).Error; err != nil {
		writeErr(w, http.StatusNotFound, "autopilot job not found")
		return
	}
	var in struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		BotUID      *string `json:"botUid"`
		ProjectUID  *string `json:"projectUid"`
		TriggerType *string `json:"triggerType"`
		Enabled     *bool   `json:"enabled"`
		DryRun      *bool   `json:"dryRun"`
		CronExpr    *string `json:"cronExpr"`
		Runbook     *string `json:"runbook"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	updates := map[string]any{}
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		updates["name"] = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		updates["description"] = strings.TrimSpace(*in.Description)
	}
	if in.BotUID != nil && strings.TrimSpace(*in.BotUID) != "" {
		var bot domain.BotAgent
		if s.db.Where("uid = ?", strings.TrimSpace(*in.BotUID)).First(&bot).Error == nil {
			updates["bot_uid"] = bot.UID
			updates["bot_name"] = bot.Name
		}
	}
	if in.ProjectUID != nil {
		updates["project_uid"] = strings.TrimSpace(*in.ProjectUID)
	}
	if in.TriggerType != nil && strings.TrimSpace(*in.TriggerType) != "" {
		updates["trigger_type"] = strings.ToUpper(strings.TrimSpace(*in.TriggerType))
	}
	if in.Enabled != nil {
		updates["enabled"] = *in.Enabled
	}
	if in.DryRun != nil {
		updates["dry_run"] = *in.DryRun
	}
	if in.CronExpr != nil {
		updates["cron_expr"] = strings.TrimSpace(*in.CronExpr)
	}
	if in.Runbook != nil && strings.TrimSpace(*in.Runbook) != "" {
		updates["runbook"] = strings.TrimSpace(*in.Runbook)
	}
	if len(updates) > 0 {
		_ = s.db.Model(&job).Updates(updates).Error
		_ = s.db.Where("uid = ?", uid).First(&job).Error
	}
	writeOK(w, job)
}

func (s *Server) handleDeleteAutopilot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	_ = s.db.Where("job_uid = ?", uid).Delete(&domain.AutopilotRun{}).Error
	res := s.db.Where("uid = ?", uid).Delete(&domain.AutopilotJob{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "autopilot job not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

func (s *Server) handleTriggerAutopilot(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var in struct {
		Payload string `json:"payload"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	run, err := s.autopilot.TriggerJob(uid, "MANUAL", in.Payload)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, run)
}

func (s *Server) handleAutopilotWebhook(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 512*1024))
	run, err := s.autopilot.TriggerByWebhookToken(token, string(raw))
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeOK(w, run)
}

func (s *Server) handleListAutopilotRuns(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var list []domain.AutopilotRun
	if err := s.db.Where("job_uid = ?", uid).Order("id DESC").Limit(30).Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

// ==================== Unified Inbox ====================

func (s *Server) handleListInbox(w http.ResponseWriter, r *http.Request) {
	q := s.db.Model(&domain.InboxItem{}).Order("id DESC").Limit(100)
	if status := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status"))); status == "UNREAD" || status == "READ" {
		q = q.Where("status = ?", status)
	}
	if cat := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("category"))); cat != "" && cat != "ALL" {
		q = q.Where("category = ?", cat)
	}
	var list []domain.InboxItem
	if err := q.Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleInboxUnreadCount(w http.ResponseWriter, r *http.Request) {
	var cnt int64
	s.db.Model(&domain.InboxItem{}).Where("status = ?", "UNREAD").Count(&cnt)
	writeOK(w, map[string]any{"unreadCount": cnt})
}

func (s *Server) handleMarkInboxRead(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	_ = s.db.Model(&domain.InboxItem{}).Where("uid = ?", uid).Update("status", "READ").Error
	writeOK(w, map[string]any{"uid": uid, "status": "READ"})
}

func (s *Server) handleMarkAllInboxRead(w http.ResponseWriter, r *http.Request) {
	_ = s.db.Model(&domain.InboxItem{}).Where("status = ?", "UNREAD").Update("status", "READ").Error
	writeOK(w, map[string]any{"ok": true})
}

// ==================== Delivery & AI Analytics ====================

func (s *Server) handleAnalyticsOverview(w http.ResponseWriter, r *http.Request) {
	days := 0
	if raw := strings.TrimSpace(r.URL.Query().Get("days")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			days = n
		}
	}
	overview, err := service.ComputeAnalyticsWithWindow(s.db, days)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, overview)
}

func (s *Server) handleAnalyticsCalls(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	days := 0
	if raw := strings.TrimSpace(q.Get("days")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			days = n
		}
	}
	page := 1
	if raw := strings.TrimSpace(q.Get("page")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			page = n
		}
	}
	pageSize := 10
	if raw := strings.TrimSpace(q.Get("pageSize")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			pageSize = n
		}
	}
	res, err := service.QueryUsageCalls(s.db, service.UsageCallsQuery{
		WindowDays: days,
		Source:     strings.TrimSpace(q.Get("source")),
		Query:      strings.TrimSpace(q.Get("q")),
		Page:       page,
		PageSize:   pageSize,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, res)
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
