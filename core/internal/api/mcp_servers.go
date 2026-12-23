package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/Mrruigege/flowdeck/core/internal/netguard"
	"github.com/google/uuid"
)

func (s *Server) handleListMCPServers(w http.ResponseWriter, r *http.Request) {
	var servers []domain.MCPServer
	if err := s.db.Order("id DESC").Find(&servers).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, servers)
}

func (s *Server) handleCreateMCPServer(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Scope       domain.Scope      `json:"scope"`
		Name        string            `json:"name"`
		Description string            `json:"description"`
		Transport   string            `json:"transport"` // stdio | http | sse
		Command     string            `json:"command"`
		Args        []string          `json:"args"`
		ArgsJSON    string            `json:"argsJson"`
		Env         map[string]string `json:"env"`
		EnvJSON     string            `json:"envJson"`
		URL         string            `json:"url"`
		Headers     map[string]string `json:"headers"`
		HeadersJSON string            `json:"headersJson"`
		Enabled     *bool             `json:"enabled"`
		AutoSync    bool              `json:"autoSync"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		writeErr(w, http.StatusBadRequest, "服务名称 name 不能为空")
		return
	}
	transport := normalizeMCPTransport(in.Transport, in.Command, in.URL)
	if transport == "stdio" && strings.TrimSpace(in.Command) == "" {
		writeErr(w, http.StatusBadRequest, "Stdio 类型必须填写启动命令 command（如 npx / uvx / node）")
		return
	}
	if (transport == "http" || transport == "sse") && strings.TrimSpace(in.URL) == "" {
		writeErr(w, http.StatusBadRequest, "HTTP / SSE 类型必须填写服务地址 url")
		return
	}
	if transport == "http" || transport == "sse" {
		if err := netguard.ValidateURL(in.URL, true); err != nil {
			writeErr(w, http.StatusBadRequest, "无效或不安全的 MCP URL: "+err.Error())
			return
		}
	}

	argsJSON := strings.TrimSpace(in.ArgsJSON)
	if argsJSON == "" && len(in.Args) > 0 {
		b, _ := json.Marshal(in.Args)
		argsJSON = string(b)
	}
	envJSON := strings.TrimSpace(in.EnvJSON)
	if envJSON == "" && len(in.Env) > 0 {
		b, _ := json.Marshal(in.Env)
		envJSON = string(b)
	}
	headersJSON := strings.TrimSpace(in.HeadersJSON)
	if headersJSON == "" && len(in.Headers) > 0 {
		b, _ := json.Marshal(in.Headers)
		headersJSON = string(b)
	}

	scope := domain.ScopePersonal
	spaceUID := s.resolveDefaultSpaceUID(scope)
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	srv := domain.MCPServer{
		UID:         "mcps_" + uuid.NewString()[:8],
		SpaceUID:    spaceUID,
		Scope:       scope,
		Name:        name,
		Description: strings.TrimSpace(in.Description),
		Transport:   transport,
		Command:     strings.TrimSpace(in.Command),
		ArgsJSON:    argsJSON,
		EnvJSON:     envJSON,
		URL:         strings.TrimSpace(in.URL),
		HeadersJSON: headersJSON,
		Enabled:     enabled,
		Status:      "idle",
	}
	if err := s.db.Create(&srv).Error; err != nil {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("创建 MCP 服务失败（名称可能重复）: %v", err))
		return
	}

	if in.AutoSync {
		s.syncMCPServerIntoDB(r.Context(), &srv)
	}
	writeOK(w, srv)
}

func (s *Server) handleUpdateMCPServer(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var srv domain.MCPServer
	if err := s.db.Where("uid = ?", uid).First(&srv).Error; err != nil {
		writeErr(w, http.StatusNotFound, "MCP server not found")
		return
	}
	var in struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Transport   *string `json:"transport"`
		Command     *string `json:"command"`
		ArgsJSON    *string `json:"argsJson"`
		EnvJSON     *string `json:"envJson"`
		URL         *string `json:"url"`
		HeadersJSON *string `json:"headersJson"`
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
	if in.Transport != nil && strings.TrimSpace(*in.Transport) != "" {
		updates["transport"] = normalizeMCPTransport(*in.Transport, srv.Command, srv.URL)
	}
	if in.Command != nil {
		updates["command"] = strings.TrimSpace(*in.Command)
	}
	if in.ArgsJSON != nil {
		updates["args_json"] = strings.TrimSpace(*in.ArgsJSON)
	}
	if in.EnvJSON != nil {
		updates["env_json"] = strings.TrimSpace(*in.EnvJSON)
	}
	if in.URL != nil {
		updates["url"] = strings.TrimSpace(*in.URL)
	}
	if in.HeadersJSON != nil {
		updates["headers_json"] = strings.TrimSpace(*in.HeadersJSON)
	}
	if in.Enabled != nil {
		updates["enabled"] = *in.Enabled
	}
	if len(updates) > 0 {
		if err := s.db.Model(&srv).Updates(updates).Error; err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		_ = s.db.Where("uid = ?", uid).First(&srv).Error
	}
	writeOK(w, srv)
}

func (s *Server) handleDeleteMCPServer(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	res := s.db.Where("uid = ?", uid).Delete(&domain.MCPServer{})
	if res.RowsAffected == 0 {
		writeErr(w, http.StatusNotFound, "MCP server not found")
		return
	}
	writeOK(w, map[string]any{"deleted": uid})
}

// POST /api/v1/mcp/servers/import-json — parses standard Claude Desktop / Cursor {"mcpServers": {...}} JSON.
func (s *Server) handleImportMCPServersJSON(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ConfigJSON string       `json:"configJson"`
		Scope      domain.Scope `json:"scope"`
		Overwrite  bool         `json:"overwrite"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	raw := strings.TrimSpace(in.ConfigJSON)
	if raw == "" {
		writeErr(w, http.StatusBadRequest, "请粘贴 mcpServers JSON 配置")
		return
	}

	var top map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &top); err != nil {
		writeErr(w, http.StatusBadRequest, "JSON 格式无效: "+err.Error())
		return
	}

	serversMap := top
	if nested, ok := top["mcpServers"]; ok {
		var inner map[string]json.RawMessage
		if err := json.Unmarshal(nested, &inner); err != nil {
			writeErr(w, http.StatusBadRequest, "mcpServers 字段格式无效: "+err.Error())
			return
		}
		serversMap = inner
	}
	if len(serversMap) == 0 {
		writeErr(w, http.StatusBadRequest, "未在 JSON 中找到任何 MCP 服务定义")
		return
	}

	scope := domain.ScopePersonal
	spaceUID := s.resolveDefaultSpaceUID(scope)

	var imported []domain.MCPServer
	var skipped []string

	for name, entryRaw := range serversMap {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		var cfg struct {
			Type        string            `json:"type"`
			Transport   string            `json:"transport"`
			Description string            `json:"description"`
			Command     string            `json:"command"`
			Args        []string          `json:"args"`
			Env         map[string]string `json:"env"`
			URL         string            `json:"url"`
			ServerURL   string            `json:"serverUrl"`
			Headers     map[string]string `json:"headers"`
		}
		if err := json.Unmarshal(entryRaw, &cfg); err != nil {
			skipped = append(skipped, name+" (解析失败)")
			continue
		}
		targetURL := strings.TrimSpace(cfg.URL)
		if targetURL == "" {
			targetURL = strings.TrimSpace(cfg.ServerURL)
		}
		rawTransport := strings.TrimSpace(cfg.Type)
		if rawTransport == "" {
			rawTransport = strings.TrimSpace(cfg.Transport)
		}
		transport := normalizeMCPTransport(rawTransport, cfg.Command, targetURL)
		if transport == "stdio" && strings.TrimSpace(cfg.Command) == "" {
			skipped = append(skipped, name+" (缺少 command 或 url)")
			continue
		}

		argsJSON := ""
		if len(cfg.Args) > 0 {
			b, _ := json.Marshal(cfg.Args)
			argsJSON = string(b)
		}
		envJSON := ""
		if len(cfg.Env) > 0 {
			b, _ := json.Marshal(cfg.Env)
			envJSON = string(b)
		}
		headersJSON := ""
		if len(cfg.Headers) > 0 {
			b, _ := json.Marshal(cfg.Headers)
			headersJSON = string(b)
		}

		var existing domain.MCPServer
		err := s.db.Where("name = ?", name).First(&existing).Error
		if err == nil {
			if !in.Overwrite {
				skipped = append(skipped, name+" (已存在)")
				continue
			}
			_ = s.db.Model(&existing).Updates(map[string]any{
				"description":  strings.TrimSpace(cfg.Description),
				"transport":    transport,
				"command":      strings.TrimSpace(cfg.Command),
				"args_json":    argsJSON,
				"env_json":     envJSON,
				"url":          targetURL,
				"headers_json": headersJSON,
				"status":       "idle",
				"last_error":   "",
			}).Error
			_ = s.db.Where("uid = ?", existing.UID).First(&existing).Error
			imported = append(imported, existing)
			continue
		}

		srv := domain.MCPServer{
			UID:         "mcps_" + uuid.NewString()[:8],
			SpaceUID:    spaceUID,
			Scope:       scope,
			Name:        name,
			Description: strings.TrimSpace(cfg.Description),
			Transport:   transport,
			Command:     strings.TrimSpace(cfg.Command),
			ArgsJSON:    argsJSON,
			EnvJSON:     envJSON,
			URL:         targetURL,
			HeadersJSON: headersJSON,
			Enabled:     true,
			Status:      "idle",
		}
		if err := s.db.Create(&srv).Error; err != nil {
			skipped = append(skipped, name+" ("+err.Error()+")")
			continue
		}
		imported = append(imported, srv)
	}

	writeOK(w, map[string]any{
		"importedCount": len(imported),
		"skippedCount":  len(skipped),
		"skipped":       skipped,
		"servers":       imported,
	})
}

// POST /api/v1/mcp/servers/{uid}/sync — connects to the real MCP Server, runs initialize + tools/list.
func (s *Server) handleSyncMCPServer(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var srv domain.MCPServer
	if err := s.db.Where("uid = ?", uid).First(&srv).Error; err != nil {
		writeErr(w, http.StatusNotFound, "MCP server not found")
		return
	}
	res, err := s.syncMCPServerIntoDB(r.Context(), &srv)
	if err != nil {
		writeOK(w, map[string]any{
			"server": srv,
			"ok":     false,
			"error":  err.Error(),
		})
		return
	}
	writeOK(w, map[string]any{
		"server":     srv,
		"ok":         true,
		"serverInfo": res.ServerInfo,
		"tools":      res.Tools,
		"elapsedMs":  res.ElapsedMs,
	})
}

// POST /api/v1/mcp/servers/{uid}/call — executes real `tools/call` against a standard MCP Server.
func (s *Server) handleCallMCPServerTool(w http.ResponseWriter, r *http.Request) {
	uid := r.PathValue("uid")
	var srv domain.MCPServer
	if err := s.db.Where("uid = ?", uid).First(&srv).Error; err != nil {
		writeErr(w, http.StatusNotFound, "MCP server not found")
		return
	}
	var in struct {
		ToolName  string         `json:"toolName"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if strings.TrimSpace(in.ToolName) == "" {
		writeErr(w, http.StatusBadRequest, "toolName is required")
		return
	}

	res, err := s.mcpClient.CallTool(r.Context(), srv, strings.TrimSpace(in.ToolName), in.Arguments)
	argsRaw, _ := json.Marshal(in.Arguments)
	targetRef := srv.URL
	if srv.Transport == "stdio" {
		targetRef = srv.Command + " " + srv.ArgsJSON
	}
	logEntry := domain.MCPToolCallLog{
		UID:             "mcl_" + uuid.NewString()[:8],
		ToolUID:         srv.UID,
		ToolName:        srv.Name + "/" + strings.TrimSpace(in.ToolName),
		CallerSource:    "MCP_SERVER_UI",
		HTTPMethod:      strings.ToUpper(srv.Transport),
		ResolvedURL:     targetRef,
		RequestArgsJSON: string(argsRaw),
	}
	if err != nil {
		logEntry.Success = false
		logEntry.ErrorMessage = err.Error()
		_ = s.db.Create(&logEntry).Error
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	logEntry.Success = !res.IsError
	logEntry.StatusCode = 200
	logEntry.ElapsedMs = res.ElapsedMs
	preview := res.RawText
	if len(preview) > 1200 {
		preview = preview[:1200] + "...(truncated)"
	}
	logEntry.ResponsePreview = preview
	_ = s.db.Create(&logEntry).Error
	writeOK(w, res)
}

// GET /api/v1/mcp/servers/export-config — returns standard {"mcpServers": {...}} JSON with secrets redacted.
func (s *Server) handleExportMCPServersConfig(w http.ResponseWriter, r *http.Request) {
	var servers []domain.MCPServer
	_ = s.db.Where("enabled = ?", true).Order("id ASC").Find(&servers).Error
	writeOK(w, mcp.BuildMCPConfigMapRedacted(servers))
}

func (s *Server) syncMCPServerIntoDB(ctx interface{ Deadline() (time.Time, bool); Done() <-chan struct{}; Err() error; Value(any) any }, srv *domain.MCPServer) (*mcp.SyncResult, error) {
	res, err := s.mcpClient.SyncServer(ctx, *srv)
	now := time.Now().UTC()
	if err != nil {
		_ = s.db.Model(srv).Updates(map[string]any{
			"status":         "error",
			"last_error":     err.Error(),
			"last_synced_at": &now,
		}).Error
		_ = s.db.Where("uid = ?", srv.UID).First(srv).Error
		return nil, err
	}
	infoJSON, _ := json.Marshal(res.ServerInfo)
	toolsJSON, _ := json.Marshal(res.Tools)
	_ = s.db.Model(srv).Updates(map[string]any{
		"status":                "connected",
		"last_error":            "",
		"server_info_json":      string(infoJSON),
		"discovered_tools_json": string(toolsJSON),
		"tool_count":            len(res.Tools),
		"last_synced_at":        &now,
	}).Error
	_ = s.db.Where("uid = ?", srv.UID).First(srv).Error
	return res, nil
}

func (s *Server) resolveDefaultSpaceUID(scope domain.Scope) string {
	var sp domain.Space
	if err := s.db.Where("scope = ?", domain.ScopePersonal).First(&sp).Error; err == nil {
		return sp.UID
	}
	return "spc_personal_default"
}

func normalizeMCPTransport(raw, command, url string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "http", "streamable-http", "streamable_http", "streamablehttp":
		return "http"
	case "sse":
		return "sse"
	case "stdio":
		return "stdio"
	default:
		if strings.TrimSpace(command) != "" {
			return "stdio"
		}
		if strings.Contains(strings.ToLower(url), "/sse") {
			return "sse"
		}
		if strings.TrimSpace(url) != "" {
			return "http"
		}
		return "stdio"
	}
}
