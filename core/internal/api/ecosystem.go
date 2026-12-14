package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/notify"
	"github.com/Mrruigege/flowdeck/core/internal/service"
	"github.com/google/uuid"
)

// Workflow Pack Export / Import
func (s *Server) handleExportPack(w http.ResponseWriter, r *http.Request) {
	scope := r.URL.Query().Get("scope")
	name := r.URL.Query().Get("name")
	desc := r.URL.Query().Get("description")
	pack, err := s.workflow.ExportPack(scope, name, desc)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, pack)
}

func (s *Server) handleImportPack(w http.ResponseWriter, r *http.Request) {
	var in struct {
		TargetScope    domain.Scope         `json:"targetScope"`
		TargetSpaceUID string               `json:"targetSpaceUid"`
		Pack           service.WorkflowPack `json:"pack"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid pack JSON payload")
		return
	}
	summary, err := s.workflow.ImportPack(in.Pack, in.TargetScope, in.TargetSpaceUID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, summary)
}

// HTTP -> MCP Zero-Code Gateway
func (s *Server) handleMCPRPC(w http.ResponseWriter, r *http.Request) {
	s.mcpGateway.HandleRPC(w, r)
}

func (s *Server) handleListMCPTools(w http.ResponseWriter, r *http.Request) {
	var list []domain.MCPTool
	if err := s.db.Order("id ASC").Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateMCPTool(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SpaceUID        string       `json:"spaceUid"`
		Scope           domain.Scope `json:"scope"`
		Name            string       `json:"name"`
		Description     string       `json:"description"`
		Method          string       `json:"method"`
		URLTemplate     string       `json:"urlTemplate"`
		HeadersJSON     string       `json:"headersJson"`
		InputSchemaJSON string       `json:"inputSchemaJson"`
		BodyTemplate    string       `json:"bodyTemplate"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.URLTemplate) == "" {
		writeErr(w, http.StatusBadRequest, "name and urlTemplate are required")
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
	tool := domain.MCPTool{
		UID:             "mcp_" + uuid.NewString()[:8],
		SpaceUID:        spaceUID,
		Scope:           scope,
		Name:            strings.TrimSpace(in.Name),
		Description:     fallback(strings.TrimSpace(in.Description), "Zero-code HTTP MCP tool"),
		Method:          fallback(strings.ToUpper(strings.TrimSpace(in.Method)), "GET"),
		URLTemplate:     strings.TrimSpace(in.URLTemplate),
		HeadersJSON:     strings.TrimSpace(in.HeadersJSON),
		InputSchemaJSON: fallback(strings.TrimSpace(in.InputSchemaJSON), `{"type":"object","properties":{}}`),
		BodyTemplate:    strings.TrimSpace(in.BodyTemplate),
		Enabled:         true,
	}
	if err := s.db.Create(&tool).Error; err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, tool)
}

func (s *Server) handleDeleteMCPTool(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.MCPTool{})
	if res.Error != nil {
		writeErr(w, http.StatusInternalServerError, res.Error.Error())
		return
	}
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "MCP tool not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

func (s *Server) handleInvokeMCPTool(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var tool domain.MCPTool
	if err := s.db.Where("uid = ?", uid).First(&tool).Error; err != nil {
		writeErr(w, http.StatusNotFound, "MCP tool not found")
		return
	}
	var in struct {
		Arguments map[string]any `json:"arguments"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)

	res, err := s.mcpGateway.InvokeTool(r.Context(), tool, in.Arguments)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeOK(w, res)
}

// Pluggable Notification Channels (Feishu / WeCom / DingTalk / Slack / Webhook)
func (s *Server) handleListChannels(w http.ResponseWriter, r *http.Request) {
	var list []domain.NotificationChannel
	if err := s.db.Order("id ASC").Find(&list).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, list)
}

func (s *Server) handleCreateChannel(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SpaceUID   string       `json:"spaceUid"`
		Scope      domain.Scope `json:"scope"`
		Name       string       `json:"name"`
		Provider   string       `json:"provider"`
		WebhookURL string       `json:"webhookUrl"`
		SecretEnv  string       `json:"secretEnv"`
		EventsCSV  string       `json:"eventsCsv"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.WebhookURL) == "" {
		writeErr(w, http.StatusBadRequest, "name and webhookUrl are required")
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
	ch := domain.NotificationChannel{
		UID:        "chn_" + uuid.NewString()[:8],
		SpaceUID:   spaceUID,
		Scope:      scope,
		Name:       strings.TrimSpace(in.Name),
		Provider:   fallback(strings.ToLower(strings.TrimSpace(in.Provider)), "webhook"),
		WebhookURL: strings.TrimSpace(in.WebhookURL),
		SecretEnv:  strings.TrimSpace(in.SecretEnv),
		EventsCSV:  fallback(strings.TrimSpace(in.EventsCSV), "gate_waiting,done,error"),
		Enabled:    true,
	}
	if err := s.db.Create(&ch).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, ch)
}

func (s *Server) handleDeleteChannel(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.NotificationChannel{})
	if res.Error != nil {
		writeErr(w, http.StatusInternalServerError, res.Error.Error())
		return
	}
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "channel not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

func (s *Server) handleTestChannel(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var ch domain.NotificationChannel
	if err := s.db.Where("uid = ?", uid).First(&ch).Error; err != nil {
		writeErr(w, http.StatusNotFound, "channel not found")
		return
	}
	err := s.workflow.Notifier().SendOne(r.Context(), ch, notify.EventPayload{
		EventType:        "test",
		RequirementCode:  "FD-TEST",
		RequirementTitle: "FlowDeck 外部通知渠道连通性测试",
		RunUID:           "run_ping",
		BranchName:       "flowdeck/ping",
		Status:           "TEST_OK",
		Summary:          "如果您收到此消息，说明该外部通知渠道已成功接入 FlowDeck 状态机事件流。",
	})
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeOK(w, map[string]any{"sent": true, "channelUid": ch.UID})
}
