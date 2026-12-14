package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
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

func (s *Server) handleUpdateMCPTool(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var existing domain.MCPTool
	if err := s.db.Where("uid = ?", uid).First(&existing).Error; err != nil {
		writeErr(w, http.StatusNotFound, "MCP tool not found")
		return
	}
	var in struct {
		Name            *string `json:"name"`
		Description     *string `json:"description"`
		Method          *string `json:"method"`
		URLTemplate     *string `json:"urlTemplate"`
		HeadersJSON     *string `json:"headersJson"`
		InputSchemaJSON *string `json:"inputSchemaJson"`
		BodyTemplate    *string `json:"bodyTemplate"`
		Enabled         *bool   `json:"enabled"`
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
	if in.Method != nil && strings.TrimSpace(*in.Method) != "" {
		updates["method"] = strings.ToUpper(strings.TrimSpace(*in.Method))
	}
	if in.URLTemplate != nil && strings.TrimSpace(*in.URLTemplate) != "" {
		updates["url_template"] = strings.TrimSpace(*in.URLTemplate)
	}
	if in.HeadersJSON != nil {
		updates["headers_json"] = strings.TrimSpace(*in.HeadersJSON)
	}
	if in.InputSchemaJSON != nil && strings.TrimSpace(*in.InputSchemaJSON) != "" {
		updates["input_schema_json"] = strings.TrimSpace(*in.InputSchemaJSON)
	}
	if in.BodyTemplate != nil {
		updates["body_template"] = strings.TrimSpace(*in.BodyTemplate)
	}
	if in.Enabled != nil {
		updates["enabled"] = *in.Enabled
	}
	if len(updates) > 0 {
		if err := s.db.Model(&existing).Updates(updates).Error; err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		_ = s.db.Where("uid = ?", uid).First(&existing).Error
	}
	writeOK(w, existing)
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

var openAPIPathParamRe = regexp.MustCompile(`\{([a-zA-Z0-9_.-]+)\}`)

// handleImportOpenAPITools parses an OpenAPI 3.0 / Swagger JSON spec and batch-registers HTTP->MCP tools.
func (s *Server) handleImportOpenAPITools(w http.ResponseWriter, r *http.Request) {
	var in struct {
		BaseURL     string `json:"baseUrl"`
		HeadersJSON string `json:"headersJson"`
		Prefix      string `json:"prefix"`
		SpecJSON    string `json:"specJson"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.SpecJSON) == "" {
		writeErr(w, http.StatusBadRequest, "specJson is required")
		return
	}
	var doc struct {
		Servers []struct {
			URL string `json:"url"`
		} `json:"servers"`
		Paths map[string]map[string]struct {
			OperationID string `json:"operationId"`
			Summary     string `json:"summary"`
			Description string `json:"description"`
			Parameters  []struct {
				Name        string `json:"name"`
				In          string `json:"in"`
				Required    bool   `json:"required"`
				Description string `json:"description"`
				Schema      struct {
					Type string `json:"type"`
				} `json:"schema"`
			} `json:"parameters"`
		} `json:"paths"`
	}
	if err := json.Unmarshal([]byte(in.SpecJSON), &doc); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid OpenAPI JSON: "+err.Error())
		return
	}
	baseURL := strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	if baseURL == "" && len(doc.Servers) > 0 {
		baseURL = strings.TrimRight(strings.TrimSpace(doc.Servers[0].URL), "/")
	}
	if baseURL == "" {
		writeErr(w, http.StatusBadRequest, "baseUrl is required (or provide servers[0].url in OpenAPI spec)")
		return
	}

	imported := make([]domain.MCPTool, 0)
	for rawPath, methods := range doc.Paths {
		for method, op := range methods {
			mUpper := strings.ToUpper(strings.TrimSpace(method))
			if mUpper != "GET" && mUpper != "POST" && mUpper != "PUT" && mUpper != "PATCH" && mUpper != "DELETE" {
				continue
			}
			// Convert /orders/{id} -> /orders/{{id}}
			tplPath := openAPIPathParamRe.ReplaceAllString(rawPath, `{{$1}}`)
			props := map[string]any{}
			required := make([]string, 0)
			queryPairs := make([]string, 0)

			for _, p := range op.Parameters {
				pType := fallback(p.Schema.Type, "string")
				props[p.Name] = map[string]any{
					"type":        pType,
					"description": p.Description,
				}
				if p.Required {
					required = append(required, p.Name)
				}
				if strings.EqualFold(p.In, "query") {
					queryPairs = append(queryPairs, fmt.Sprintf("%s={{%s}}", p.Name, p.Name))
				}
			}
			fullURL := baseURL + tplPath
			if len(queryPairs) > 0 {
				fullURL += "?" + strings.Join(queryPairs, "&")
			}

			name := strings.TrimSpace(op.OperationID)
			if name == "" {
				cleanPath := strings.NewReplacer("/", "_", "{", "", "}", "", "-", "_").Replace(strings.Trim(rawPath, "/"))
				name = strings.ToLower(mUpper + "_" + cleanPath)
			}
			if pref := strings.TrimSpace(in.Prefix); pref != "" {
				name = pref + "_" + name
			}
			schemaBytes, _ := json.Marshal(map[string]any{
				"type":       "object",
				"properties": props,
				"required":   required,
			})
			desc := fallback(strings.TrimSpace(op.Summary), fallback(strings.TrimSpace(op.Description), mUpper+" "+rawPath))

			var existing domain.MCPTool
			if s.db.Where("name = ?", name).First(&existing).Error == nil {
				_ = s.db.Model(&existing).Updates(map[string]any{
					"description":       desc,
					"method":            mUpper,
					"url_template":      fullURL,
					"headers_json":      strings.TrimSpace(in.HeadersJSON),
					"input_schema_json": string(schemaBytes),
				}).Error
				_ = s.db.Where("uid = ?", existing.UID).First(&existing).Error
				imported = append(imported, existing)
			} else {
				rec := domain.MCPTool{
					UID:             "mcp_" + uuid.NewString()[:8],
					SpaceUID:        "spc_team_default",
					Scope:           domain.ScopeTeam,
					Name:            name,
					Description:     desc,
					Method:          mUpper,
					URLTemplate:     fullURL,
					HeadersJSON:     strings.TrimSpace(in.HeadersJSON),
					InputSchemaJSON: string(schemaBytes),
					Enabled:         true,
				}
				if err := s.db.Create(&rec).Error; err == nil {
					imported = append(imported, rec)
				}
			}
		}
	}
	writeOK(w, map[string]any{"importedCount": len(imported), "tools": imported})
}

// handleImportLocalSkill imports a SKILL.md file from the local filesystem into the Skills Center.
func (s *Server) handleImportLocalSkill(w http.ResponseWriter, r *http.Request) {
	var in struct {
		LocalPath string       `json:"localPath"`
		Name      string       `json:"name"`
		Code      string       `json:"code"`
		Scope     domain.Scope `json:"scope"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	p := strings.TrimSpace(in.LocalPath)
	if p == "" {
		writeErr(w, http.StatusBadRequest, "localPath is required")
		return
	}
	if strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			p = filepath.Join(home, p[2:])
		}
	}
	info, err := os.Stat(p)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "path not found: "+err.Error())
		return
	}
	targetFile := p
	if info.IsDir() {
		targetFile = filepath.Join(p, "SKILL.md")
	}
	raw, err := os.ReadFile(targetFile)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "failed to read SKILL.md: "+err.Error())
		return
	}
	content := strings.TrimSpace(string(raw))
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = filepath.Base(filepath.Dir(targetFile))
		if name == "." || name == "/" {
			name = strings.TrimSuffix(filepath.Base(targetFile), filepath.Ext(targetFile))
		}
	}
	code := strings.TrimSpace(in.Code)
	if code == "" {
		code = strings.ToLower(strings.NewReplacer(" ", "-", "_", "-").Replace(name))
	}
	scope := in.Scope
	if scope != domain.ScopePersonal {
		scope = domain.ScopeTeam
	}
	spaceUID := "spc_team_default"
	if scope == domain.ScopePersonal {
		spaceUID = "spc_personal_default"
	}
	sk := domain.SkillDefinition{
		UID:         "skl_" + uuid.NewString()[:8],
		Code:        code + "-" + uuid.NewString()[:4],
		SpaceUID:    spaceUID,
		Scope:       scope,
		Name:        name,
		Description: "本地导入自 " + targetFile,
		ContentMd:   content,
		SourceType:  "LOCAL_IMPORT",
		SourcePath:  targetFile,
		Enabled:     true,
	}
	if err := s.db.Create(&sk).Error; err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeOK(w, sk)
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
