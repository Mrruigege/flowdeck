package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/google/uuid"
)

func (s *Server) personalSpaceUID() string {
	var sp domain.Space
	if err := s.db.Where("scope = ?", domain.ScopePersonal).Order("id ASC").First(&sp).Error; err == nil {
		return sp.UID
	}
	return "spc_personal_default"
}

// POST /api/v1/local/import-from-team/template
// Downloads a Team WorkflowTemplate into the local PERSONAL space so developers can freely mount local bots onto its nodes.
func (s *Server) handleImportTeamTemplateToLocal(w http.ResponseWriter, r *http.Request) {
	var in struct {
		OriginUID   string `json:"originUid"`
		Name        string `json:"name"`
		Description string `json:"description"`
		GraphJSON   string `json:"graphJson"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.GraphJSON) == "" {
		writeErr(w, http.StatusBadRequest, "name and graphJson are required")
		return
	}

	spaceUID := s.personalSpaceUID()
	originUID := strings.TrimSpace(in.OriginUID)
	if originUID != "" {
		var existing domain.WorkflowTemplate
		if s.db.Where("origin_uid = ? AND scope = ?", originUID, domain.ScopePersonal).First(&existing).Error == nil {
			_ = s.db.Model(&existing).Updates(map[string]any{
				"name":        strings.TrimSpace(in.Name),
				"description": strings.TrimSpace(in.Description),
				"graph_json":  strings.TrimSpace(in.GraphJSON),
			}).Error
			_ = s.db.Where("uid = ?", existing.UID).First(&existing).Error
			writeOK(w, map[string]any{"template": existing, "updated": true})
			return
		}
	}

	tpl := domain.WorkflowTemplate{
		UID:         "wft_loc_" + uuid.NewString()[:8],
		SpaceUID:    spaceUID,
		Scope:       domain.ScopePersonal,
		Name:        strings.TrimSpace(in.Name),
		Description: strings.TrimSpace(in.Description),
		GraphJSON:   strings.TrimSpace(in.GraphJSON),
		OriginUID:   originUID,
	}
	if err := s.db.Create(&tpl).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"template": tpl, "updated": false})
}

// POST /api/v1/local/import-from-team/bot
// Downloads a remote Team BotAgent configuration into local PERSONAL space and optionally rebinds it to a local CLI (claude / codex / gemini / ollama).
func (s *Server) handleImportTeamBotToLocal(w http.ResponseWriter, r *http.Request) {
	var in struct {
		OriginUID      string `json:"originUid"`
		Name           string `json:"name"`
		RoleKey        string `json:"roleKey"`
		Description    string `json:"description"`
		ExecutorKind   string `json:"executorKind"`
		Provider       string `json:"provider"`
		Model          string `json:"model"`
		BaseURL        string `json:"baseUrl"`
		APIKeyEnv      string `json:"apiKeyEnv"`
		SystemPrompt   string `json:"systemPrompt"`
		SkillUIDsCSV   string `json:"skillUidsCsv"`
		MCPToolUIDsCSV string `json:"mcpToolUidsCsv"`
		BindLocalCLI   string `json:"bindLocalCli"` // keep | claude | codex | gemini | ollama
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" {
		writeErr(w, http.StatusBadRequest, "name is required")
		return
	}

	execKind := domain.ExecutorKind(strings.TrimSpace(in.ExecutorKind))
	provider := strings.TrimSpace(in.Provider)
	model := strings.TrimSpace(in.Model)
	botName := strings.TrimSpace(in.Name)

	switch strings.ToLower(strings.TrimSpace(in.BindLocalCLI)) {
	case "claude":
		execKind = domain.ExecutorLocalCLI
		provider = "claude"
		if !strings.Contains(strings.ToLower(botName), "claude") {
			botName = botName + " (本地 Claude)"
		}
	case "codex":
		execKind = domain.ExecutorLocalCLI
		provider = "codex"
		if !strings.Contains(strings.ToLower(botName), "codex") {
			botName = botName + " (本地 Codex)"
		}
	case "gemini":
		execKind = domain.ExecutorLocalCLI
		provider = "gemini"
		if !strings.Contains(strings.ToLower(botName), "gemini") {
			botName = botName + " (本地 Gemini)"
		}
	case "ollama":
		execKind = domain.ExecutorLocalOllama
		provider = "ollama"
		if model == "" {
			model = "qwen2.5-coder:14b"
		}
		if !strings.Contains(strings.ToLower(botName), "ollama") {
			botName = botName + " (本地 Ollama)"
		}
	default:
		if execKind == "" {
			execKind = domain.ExecutorLocalCLI
		}
	}

	roleKey := strings.TrimSpace(in.RoleKey)
	if roleKey == "" {
		roleKey = "local-bot-" + uuid.NewString()[:4]
	}

	bot := domain.BotAgent{
		UID:            "bot_loc_" + uuid.NewString()[:8],
		SpaceUID:       s.personalSpaceUID(),
		Scope:          domain.ScopePersonal,
		RoleKey:        roleKey,
		Name:           botName,
		Description:    strings.TrimSpace(in.Description),
		ExecutorKind:   execKind,
		Provider:       provider,
		Model:          model,
		BaseURL:        strings.TrimSpace(in.BaseURL),
		APIKeyEnv:      strings.TrimSpace(in.APIKeyEnv),
		SystemPrompt:   strings.TrimSpace(in.SystemPrompt),
		SkillUIDsCSV:   strings.TrimSpace(in.SkillUIDsCSV),
		MCPToolUIDsCSV: strings.TrimSpace(in.MCPToolUIDsCSV),
		Enabled:        true,
	}
	if err := s.db.Create(&bot).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"bot": bot})
}

// POST /api/v1/local/import-from-team/skill
// Downloads a Team Skill into the local PERSONAL space as an editable local copy.
func (s *Server) handleImportTeamSkillToLocal(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code        string `json:"code"`
		Name        string `json:"name"`
		Description string `json:"description"`
		ContentMd   string `json:"contentMd"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.ContentMd) == "" {
		writeErr(w, http.StatusBadRequest, "name and contentMd are required")
		return
	}

	code := strings.TrimSpace(in.Code)
	if code == "" {
		code = "skill-" + uuid.NewString()[:6]
	}
	var existing domain.SkillDefinition
	if s.db.Where("code = ?", code).First(&existing).Error == nil {
		_ = s.db.Model(&existing).Updates(map[string]any{
			"name":        strings.TrimSpace(in.Name),
			"description": strings.TrimSpace(in.Description),
			"content_md":  strings.TrimSpace(in.ContentMd),
			"scope":       domain.ScopePersonal,
			"space_uid":   s.personalSpaceUID(),
			"team_synced": true,
		}).Error
		_ = s.db.Where("uid = ?", existing.UID).First(&existing).Error
		writeOK(w, map[string]any{"skill": existing, "updated": true})
		return
	}

	sk := domain.SkillDefinition{
		UID:         "skl_loc_" + uuid.NewString()[:8],
		Code:        code,
		SpaceUID:    s.personalSpaceUID(),
		Scope:       domain.ScopePersonal,
		Name:        strings.TrimSpace(in.Name),
		Description: strings.TrimSpace(in.Description),
		ContentMd:   strings.TrimSpace(in.ContentMd),
		SourceType:  "TEAM_DOWNLOAD",
		TeamSynced:  true,
		Enabled:     true,
	}
	if err := s.db.Create(&sk).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"skill": sk, "updated": false})
}

// POST /api/v1/local/import-from-team/mcp
// Downloads a Team HTTP->MCP tool definition into the local PERSONAL space.
func (s *Server) handleImportTeamMCPToLocal(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name            string `json:"name"`
		Description     string `json:"description"`
		Method          string `json:"method"`
		URLTemplate     string `json:"urlTemplate"`
		HeadersJSON     string `json:"headersJson"`
		InputSchemaJSON string `json:"inputSchemaJson"`
		BodyTemplate    string `json:"bodyTemplate"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.URLTemplate) == "" {
		writeErr(w, http.StatusBadRequest, "name and urlTemplate are required")
		return
	}

	name := strings.TrimSpace(in.Name)
	var existing domain.MCPTool
	if s.db.Where("name = ?", name).First(&existing).Error == nil {
		_ = s.db.Model(&existing).Updates(map[string]any{
			"description":       strings.TrimSpace(in.Description),
			"method":            fallback(strings.ToUpper(strings.TrimSpace(in.Method)), "GET"),
			"url_template":      strings.TrimSpace(in.URLTemplate),
			"headers_json":      strings.TrimSpace(in.HeadersJSON),
			"input_schema_json": fallback(strings.TrimSpace(in.InputSchemaJSON), `{"type":"object","properties":{}}`),
			"body_template":     strings.TrimSpace(in.BodyTemplate),
			"scope":             domain.ScopePersonal,
			"space_uid":         s.personalSpaceUID(),
			"team_synced":       true,
		}).Error
		_ = s.db.Where("uid = ?", existing.UID).First(&existing).Error
		writeOK(w, map[string]any{"tool": existing, "updated": true})
		return
	}

	tl := domain.MCPTool{
		UID:             "mcp_loc_" + uuid.NewString()[:8],
		SpaceUID:        s.personalSpaceUID(),
		Scope:           domain.ScopePersonal,
		Name:            name,
		Description:     fallback(strings.TrimSpace(in.Description), "Downloaded from Team MCP"),
		Method:          fallback(strings.ToUpper(strings.TrimSpace(in.Method)), "GET"),
		URLTemplate:     strings.TrimSpace(in.URLTemplate),
		HeadersJSON:     strings.TrimSpace(in.HeadersJSON),
		InputSchemaJSON: fallback(strings.TrimSpace(in.InputSchemaJSON), `{"type":"object","properties":{}}`),
		BodyTemplate:    strings.TrimSpace(in.BodyTemplate),
		TeamSynced:      true,
		Enabled:         true,
	}
	if err := s.db.Create(&tl).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"tool": tl, "updated": false})
}

// POST /api/v1/local/import-from-team/mcp-server
// Downloads a Team Standard MCP Server OR binds a Team HTTP->MCP Gateway Group as a local remote HTTP MCP server
// (Option A: authenticates to the Team Server's /api/v1/mcp/rpc?group=<slug> via user's Bearer token so company
// downstream secrets never leave the Team Server).
func (s *Server) handleImportTeamMCPServerToLocal(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Transport   string `json:"transport"` // http | sse | stdio
		Command     string `json:"command"`
		ArgsJSON    string `json:"argsJson"`
		EnvJSON     string `json:"envJson"`
		URL         string `json:"url"`
		HeadersJSON string `json:"headersJson"`
		BearerToken string `json:"bearerToken"`
		AutoSync    *bool  `json:"autoSync"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		writeErr(w, http.StatusBadRequest, "name is required")
		return
	}
	transport := strings.ToLower(strings.TrimSpace(in.Transport))
	if transport == "" {
		if strings.TrimSpace(in.URL) != "" {
			transport = "http"
		} else {
			transport = "stdio"
		}
	}
	if transport == "stdio" && strings.TrimSpace(in.Command) == "" {
		writeErr(w, http.StatusBadRequest, "command is required for stdio MCP server")
		return
	}
	if (transport == "http" || transport == "sse") && strings.TrimSpace(in.URL) == "" {
		writeErr(w, http.StatusBadRequest, "url is required for remote MCP server")
		return
	}

	headersJSON := strings.TrimSpace(in.HeadersJSON)
	if tok := strings.TrimSpace(in.BearerToken); tok != "" {
		hdrs := map[string]string{}
		if headersJSON != "" {
			_ = json.Unmarshal([]byte(headersJSON), &hdrs)
		}
		hdrs["Authorization"] = "Bearer " + tok
		if b, err := json.Marshal(hdrs); err == nil {
			headersJSON = string(b)
		}
	}

	var srv domain.MCPServer
	updated := false
	if s.db.Where("name = ? AND scope = ?", name, domain.ScopePersonal).First(&srv).Error == nil {
		updated = true
		_ = s.db.Model(&srv).Updates(map[string]any{
			"description":  strings.TrimSpace(in.Description),
			"transport":    transport,
			"command":      strings.TrimSpace(in.Command),
			"args_json":    strings.TrimSpace(in.ArgsJSON),
			"env_json":     strings.TrimSpace(in.EnvJSON),
			"url":          strings.TrimSpace(in.URL),
			"headers_json": headersJSON,
			"enabled":      true,
		}).Error
		_ = s.db.Where("uid = ?", srv.UID).First(&srv).Error
	} else {
		srv = domain.MCPServer{
			UID:         "mcps_loc_" + uuid.NewString()[:8],
			SpaceUID:    s.personalSpaceUID(),
			Scope:       domain.ScopePersonal,
			Name:        name,
			Description: fallback(strings.TrimSpace(in.Description), "从团队空间接入的 MCP 服务"),
			Transport:   transport,
			Command:     strings.TrimSpace(in.Command),
			ArgsJSON:    strings.TrimSpace(in.ArgsJSON),
			EnvJSON:     strings.TrimSpace(in.EnvJSON),
			URL:         strings.TrimSpace(in.URL),
			HeadersJSON: headersJSON,
			Enabled:     true,
			Status:      "idle",
		}
		if err := s.db.Create(&srv).Error; err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}

	doSync := in.AutoSync == nil || *in.AutoSync
	if doSync && s.mcpClient != nil && (transport == "http" || transport == "sse") {
		syncCtx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		if res, err := s.mcpClient.SyncServer(syncCtx, srv); err == nil {
			now := time.Now().UTC()
			toolsJSON, _ := json.Marshal(res.Tools)
			infoJSON, _ := json.Marshal(res.ServerInfo)
			_ = s.db.Model(&srv).Updates(map[string]any{
				"status":                "connected",
				"last_error":            "",
				"server_info_json":      string(infoJSON),
				"discovered_tools_json": string(toolsJSON),
				"tool_count":            len(res.Tools),
				"last_synced_at":        &now,
			}).Error
			_ = s.db.Where("uid = ?", srv.UID).First(&srv).Error
		}
	}

	writeOK(w, map[string]any{"server": srv, "updated": updated})
}

// POST /api/v1/local/import-from-team/memory
// Downloads a Team Memory item into the local PERSONAL space as an editable local rule.
func (s *Server) handleImportTeamMemoryToLocal(w http.ResponseWriter, r *http.Request) {
	var in struct {
		OriginUID string `json:"originUid"`
		Category  string `json:"category"`
		Title     string `json:"title"`
		Content   string `json:"content"`
		Pinned    *bool  `json:"pinned"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.Title) == "" || strings.TrimSpace(in.Content) == "" {
		writeErr(w, http.StatusBadRequest, "title and content are required")
		return
	}
	pinned := true
	if in.Pinned != nil {
		pinned = *in.Pinned
	}
	originUID := strings.TrimSpace(in.OriginUID)
	if originUID != "" {
		var existing domain.MemoryItem
		if s.db.Where("origin_uid = ? AND scope = ?", originUID, domain.ScopePersonal).First(&existing).Error == nil {
			_ = s.db.Model(&existing).Updates(map[string]any{
				"category":    fallback(strings.ToUpper(strings.TrimSpace(in.Category)), "GUIDELINE"),
				"title":       strings.TrimSpace(in.Title),
				"content":     strings.TrimSpace(in.Content),
				"pinned":      pinned,
				"team_synced": true,
			}).Error
			_ = s.db.Where("uid = ?", existing.UID).First(&existing).Error
			writeOK(w, map[string]any{"memory": existing, "updated": true})
			return
		}
	}
	mem := domain.MemoryItem{
		UID:        "mem_loc_" + uuid.NewString()[:8],
		SpaceUID:   s.personalSpaceUID(),
		Scope:      domain.ScopePersonal,
		Layer:      "PERSONAL",
		Category:   fallback(strings.ToUpper(strings.TrimSpace(in.Category)), "GUIDELINE"),
		Title:      strings.TrimSpace(in.Title),
		Content:    strings.TrimSpace(in.Content),
		Pinned:     pinned,
		OriginUID:  originUID,
		TeamSynced: true,
	}
	if err := s.db.Create(&mem).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"memory": mem, "updated": false})
}
