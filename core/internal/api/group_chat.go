package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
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
	// Flush a 2KB SSE comment prelude so WebKit/WKWebView fetch() never buffers initial small events.
	_, _ = fmt.Fprintf(w, ":%s\n\n", strings.Repeat(" ", 2048))
	flusher.Flush()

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

// POST /api/v1/requirements/{uid}/messages/async — persists user message and kicks off background
// @Bot execution into EventBroker, returning streamId immediately so native EventSource clients stream live.
func (s *Server) handlePostRequirementMessageAsync(w http.ResponseWriter, r *http.Request) {
	reqUID := r.PathValue("uid")
	var in struct {
		Content        string                   `json:"content"`
		MentionBotUID  string                   `json:"mentionBotUid"`
		Attachments    []executor.AttachmentRef `json:"attachments"`
		PermissionMode string                   `json:"permissionMode"`
		DryRun         bool                     `json:"dryRun"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	sender := "你"
	res, err := s.workflow.StartGroupMessageAsync(service.PostGroupMessageInput{
		RequirementUID: reqUID,
		SenderName:     sender,
		Content:        in.Content,
		MentionBotUID:  in.MentionBotUID,
		Attachments:    in.Attachments,
		PermissionMode: executor.NormalizePermissionMode(in.PermissionMode, false),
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

// GET /api/v1/requirements/{uid}/active-mention — returns any in-flight @Bot stream for this room
// so navigating away and returning seamlessly re-attaches to the live EventSource card.
func (s *Server) handleGetActiveMention(w http.ResponseWriter, r *http.Request) {
	reqUID := strings.TrimSpace(r.PathValue("uid"))
	writeOK(w, map[string]any{
		"active": s.workflow.GetActiveMention(reqUID),
	})
}

func (s *Server) handleStopRequirementMention(w http.ResponseWriter, r *http.Request) {
	reqUID := strings.TrimSpace(r.PathValue("uid"))
	stopped := s.workflow.StopActiveMention(reqUID)
	writeOK(w, map[string]any{"stopped": stopped})
}

// GET /api/v1/mentions/{streamId}/stream — native SSE EventSource stream for real-time @Bot cards.
func (s *Server) handleStreamMention(w http.ResponseWriter, r *http.Request) {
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

	history, ch, unsub := s.workflow.Broker().Subscribe(streamID)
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
		AssigneeUID      string            `json:"assigneeUid"`
		Assignee         string            `json:"assignee"`
		ReviewerUID      string            `json:"reviewerUid"`
		RepoPath         string            `json:"repoPath"`
		TemplateUID      string            `json:"templateUid"`
		NodeBotOverrides map[string]string `json:"nodeBotOverrides"`
		RunMode          string            `json:"runMode"` // PIPELINE | AUTONOMOUS
		RefereeBotUID    string            `json:"refereeBotUid"`
		MemberBotUIDs    []string          `json:"memberBotUids"`
		MaxTurns         int               `json:"maxTurns"`
		AutonomousGoal   string            `json:"autonomousGoal"`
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
	if space.ID == 0 {
		if err := s.db.Where("scope = ?", domain.ScopePersonal).First(&space).Error; err != nil {
			_ = s.db.Order("id ASC").First(&space).Error
		}
	}
	if projectUID == "" && space.ID != 0 {
		if s.db.Order("id ASC").First(&proj).Error == nil {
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
	assignee := strings.TrimSpace(in.Assignee)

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
		SpaceUID:      fallback(space.UID, "spc_personal_default"),
		ProjectUID:    projectUID,
		Scope:         domain.ScopePersonal,
		Title:         title,
		Description:   desc,
		Status:        "BACKLOG",
		Priority:      fallback(strings.ToUpper(strings.TrimSpace(in.Priority)), "MEDIUM"),
		SourceType:    "MANUAL",
		Assignee:      assignee,
		RepoPath:      repoPath,
		ExecutionMode: "LOCAL",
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
		if strings.EqualFold(strings.TrimSpace(in.RunMode), service.RunModeAutonomous) {
			run, err := s.workflow.StartAutonomousRun(r.Context(), service.StartAutonomousRunInput{
				RequirementUID: req.UID,
				RefereeBotUID:  in.RefereeBotUID,
				MemberBotUIDs:  in.MemberBotUIDs,
				MaxTurns:       in.MaxTurns,
				Goal:           in.AutonomousGoal,
				RepoPath:       repoPath,
				DryRun:         in.DryRun,
			})
			if err != nil {
				writeErr(w, http.StatusBadRequest, err.Error())
				return
			}
			startedRun = run
		} else {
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
		}
		_ = s.db.Where("uid = ?", req.UID).First(&req).Error
	}

	msgs, _ := s.workflow.ListGroupMessages(req.UID)
	writeOK(w, map[string]any{
		"requirement": req,
		"run":         startedRun,
		"messages":    msgs,
	})
}

// POST /api/v1/requirements/{uid}/autonomous/start — starts or upgrades any requirement group into Referee Autonomous Mode.
func (s *Server) handleStartAutonomousRun(w http.ResponseWriter, r *http.Request) {
	reqUID := r.PathValue("uid")
	var in struct {
		RefereeBotUID string   `json:"refereeBotUid"`
		MemberBotUIDs []string `json:"memberBotUids"`
		MaxTurns      int      `json:"maxTurns"`
		Goal          string   `json:"goal"`
		RepoPath      string   `json:"repoPath"`
		DryRun        bool     `json:"dryRun"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	run, err := s.workflow.StartAutonomousRun(r.Context(), service.StartAutonomousRunInput{
		RequirementUID: reqUID,
		RefereeBotUID:  in.RefereeBotUID,
		MemberBotUIDs:  in.MemberBotUIDs,
		MaxTurns:       in.MaxTurns,
		Goal:           in.Goal,
		RepoPath:       in.RepoPath,
		DryRun:         in.DryRun,
	})
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, run)
}

// POST /api/v1/runs/{uid}/autonomous/pause — immediately pauses/stops a running autonomous referee loop.
func (s *Server) handlePauseAutonomousRun(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	var in struct {
		Reason string `json:"reason"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	run, err := s.workflow.PauseAutonomousRun(runUID, in.Reason)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, run)
}

// POST /api/v1/runs/{uid}/autonomous/resume — resumes a paused autonomous referee run with optional human guidance and extra turns.
func (s *Server) handleResumeAutonomousRun(w http.ResponseWriter, r *http.Request) {
	runUID := r.PathValue("uid")
	var in struct {
		ExtraTurns int    `json:"extraTurns"`
		HumanNote  string `json:"humanNote"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	author := "你"
	run, err := s.workflow.ResumeAutonomousRun(r.Context(), runUID, in.ExtraTurns, in.HumanNote, author)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, run)
}

// POST /api/v1/requirements/refine — asks a read-only local Agent to inspect the project repository
// and enrich a brief requirement idea into a structured title & description before launch.
func (s *Server) handleRefineRequirement(w http.ResponseWriter, r *http.Request) {
	var in service.RefineRequirementInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	res, err := s.workflow.RefineRequirement(r.Context(), in)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, res)
}
