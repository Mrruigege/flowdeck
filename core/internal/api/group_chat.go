package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/auth"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/service"
	"github.com/google/uuid"
)

func (s *Server) handleListRequirementMessages(w http.ResponseWriter, r *http.Request) {
	reqUID := r.PathValue("uid")
	var req domain.Requirement
	if err := s.db.Where("uid = ?", reqUID).First(&req).Error; err != nil {
		writeErr(w, http.StatusNotFound, "requirement not found")
		return
	}
	msgs, err := s.workflow.ListGroupMessages(reqUID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, msgs)
}

func (s *Server) handlePostRequirementMessage(w http.ResponseWriter, r *http.Request) {
	reqUID := r.PathValue("uid")
	var in struct {
		Content       string `json:"content"`
		MentionBotUID string `json:"mentionBotUid"`
		DryRun        bool   `json:"dryRun"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	sender := "你"
	if u := auth.UserFromContext(r.Context()); u != nil {
		sender = fallback(u.DisplayName, u.Username)
	}
	res, err := s.workflow.PostGroupMessage(r.Context(), service.PostGroupMessageInput{
		RequirementUID: reqUID,
		SenderName:     sender,
		Content:        in.Content,
		MentionBotUID:  in.MentionBotUID,
		DryRun:         in.DryRun,
	})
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

// POST /api/v1/requirements/{uid}/messages/stream — SSE streaming group message + live @Bot card updates.
func (s *Server) handlePostRequirementMessageStream(w http.ResponseWriter, r *http.Request) {
	reqUID := r.PathValue("uid")
	var in struct {
		Content       string `json:"content"`
		MentionBotUID string `json:"mentionBotUid"`
		DryRun        bool   `json:"dryRun"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	sender := "你"
	if u := auth.UserFromContext(r.Context()); u != nil {
		sender = fallback(u.DisplayName, u.Username)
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

	sendSSE := func(eventType string, payload any) {
		b, err := json.Marshal(payload)
		if err != nil {
			return
		}
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", eventType, string(b))
		flusher.Flush()
	}

	_, err := s.workflow.PostGroupMessageStream(r.Context(), service.PostGroupMessageInput{
		RequirementUID: reqUID,
		SenderName:     sender,
		Content:        in.Content,
		MentionBotUID:  in.MentionBotUID,
		DryRun:         in.DryRun,
	}, sendSSE)
	if err != nil {
		sendSSE("error", map[string]any{"error": err.Error()})
	}
}

// handleLaunchRequirementGroup creates a Requirement inside a Project, posts the opening requirement brief
// & participant roster into its Group Chat room, and optionally launches the selected WorkflowTemplate
// immediately with per-node BotAgent overrides.
func (s *Server) handleLaunchRequirementGroup(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ProjectUID       string            `json:"projectUid"`
		SpaceUID         string            `json:"spaceUid"`
		Scope            domain.Scope      `json:"scope"`
		Title            string            `json:"title"`
		Description      string            `json:"description"`
		Priority         string            `json:"priority"`
		RepoPath         string            `json:"repoPath"`
		TemplateUID      string            `json:"templateUid"`
		NodeBotOverrides map[string]string `json:"nodeBotOverrides"`
		AutoStart        *bool             `json:"autoStart"`
		DryRun           bool              `json:"dryRun"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	title := strings.TrimSpace(in.Title)
	desc := strings.TrimSpace(in.Description)
	if title == "" {
		if desc == "" {
			writeErr(w, http.StatusBadRequest, "title or description is required")
			return
		}
		runes := []rune(desc)
		if len(runes) > 48 {
			title = string(runes[:48]) + "…"
		} else {
			title = desc
		}
	}

	var space domain.Space
	var proj domain.Project
	projectUID := strings.TrimSpace(in.ProjectUID)
	if projectUID != "" {
		if err := s.db.Where("uid = ?", projectUID).First(&proj).Error; err == nil {
			_ = s.db.Where("uid = ?", proj.SpaceUID).First(&space).Error
		}
	}
	if space.ID == 0 && strings.TrimSpace(in.SpaceUID) != "" {
		_ = s.db.Where("uid = ?", in.SpaceUID).First(&space).Error
	}
	if space.ID == 0 && (in.Scope == domain.ScopePersonal || in.Scope == domain.ScopeTeam) {
		_ = s.db.Where("scope = ?", in.Scope).First(&space).Error
	}
	if space.ID == 0 {
		if err := s.db.Where("scope = ?", domain.ScopeTeam).First(&space).Error; err != nil {
			_ = s.db.Order("id ASC").First(&space).Error
		}
	}
	if projectUID == "" && space.ID != 0 {
		if s.db.Where("scope = ?", space.Scope).Order("id ASC").First(&proj).Error == nil {
			projectUID = proj.UID
		}
	}

	repoPath := strings.TrimSpace(in.RepoPath)
	if repoPath == "" && proj.ID != 0 {
		repoPath = strings.TrimSpace(proj.RepoPath)
		if repoPath == "" {
			var pr domain.ProjectRepository
			if s.db.Where("project_uid = ?", proj.UID).Order("is_primary DESC, id ASC").First(&pr).Error == nil {
				repoPath = pr.RepoPath
			}
		}
	}

	sender := "开发者"
	assignee := ""
	if u := auth.UserFromContext(r.Context()); u != nil {
		sender = fallback(u.DisplayName, u.Username)
		assignee = u.Username
	}

	var total int64
	s.db.Model(&domain.Requirement{}).Count(&total)
	code := fmt.Sprintf("FD-%d", 101+total)
	for {
		var exists int64
		s.db.Model(&domain.Requirement{}).Where("code = ?", code).Count(&exists)
		if exists == 0 {
			break
		}
		total++
		code = fmt.Sprintf("FD-%d", 101+total)
	}

	req := domain.Requirement{
		UID:           "req_" + uuid.NewString()[:8],
		Code:          code,
		SpaceUID:      space.UID,
		ProjectUID:    projectUID,
		Scope:         space.Scope,
		Title:         title,
		Description:   desc,
		Status:        "BACKLOG",
		Priority:      fallback(strings.ToUpper(strings.TrimSpace(in.Priority)), "MEDIUM"),
		SourceType:    "MANUAL",
		Assignee:      assignee,
		RepoPath:      repoPath,
		ExecutionMode: "HYBRID",
	}
	if err := s.db.Create(&req).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	// 1. Opening requirement message posted by the creator.
	opening := title
	if desc != "" && desc != title {
		opening = fmt.Sprintf("**%s**\n\n%s", title, desc)
	}
	_, _ = s.workflow.AppendGroupMessage(service.GroupMessageInput{
		RequirementUID: req.UID,
		MsgKind:        "text",
		SenderType:     "user",
		SenderName:     sender,
		Content:        opening,
		Meta: map[string]any{
			"projectUid":  projectUID,
			"projectName": proj.Name,
		},
	})

	autoStart := true
	if in.AutoStart != nil {
		autoStart = *in.AutoStart
	}

	var startedRun *domain.WorkflowRun
	if autoStart {
		run, err := s.workflow.StartRun(r.Context(), service.StartRunInput{
			RequirementUID:   req.UID,
			TemplateUID:      in.TemplateUID,
			RepoPath:         repoPath,
			DryRun:           in.DryRun,
			NodeBotOverrides: in.NodeBotOverrides,
		})
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		startedRun = run
		_ = s.db.Where("uid = ?", req.UID).First(&req).Error
	}

	msgs, _ := s.workflow.ListGroupMessages(req.UID)
	writeOK(w, map[string]any{
		"requirement": req,
		"run":         startedRun,
		"messages":    msgs,
	})
}
