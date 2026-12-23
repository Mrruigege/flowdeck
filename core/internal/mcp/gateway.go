package mcp

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/netguard"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

var (
	placeholderRe = regexp.MustCompile(`\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}`)
	envExpandRe   = regexp.MustCompile(`\$\{([A-Za-z0-9_]+)\}`)
)

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string    `json:"jsonrpc"`
	ID      any       `json:"id,omitempty"`
	Result  any       `json:"result,omitempty"`
	Error   *rpcError `json:"error,omitempty"`
}

type InvokeResult struct {
	StatusCode int    `json:"statusCode"`
	Body       string `json:"body"`
	IsError    bool   `json:"isError"`
}

// InferToolGroupSlug derives a clean service group slug from a tool name (e.g. "jenkins_list_jobs" -> "jenkins").
func InferToolGroupSlug(name string) string {
	n := strings.ToLower(strings.TrimSpace(name))
	if n == "" {
		return "default"
	}
	for _, sep := range []string{"_", "-", ".", "/"} {
		if idx := strings.Index(n, sep); idx > 0 {
			cand := n[:idx]
			if len(cand) >= 2 && len(cand) <= 32 {
				return cand
			}
		}
	}
	return "default"
}

// EffectiveToolGroup returns the tool's explicit group name or infers one from its name.
func EffectiveToolGroup(tool domain.MCPTool) string {
	if g := strings.ToLower(strings.TrimSpace(tool.GroupName)); g != "" {
		return g
	}
	return InferToolGroupSlug(tool.Name)
}

// ExtractEnvVarNames returns sorted unique ${VAR_NAME} references found in the given strings.
func ExtractEnvVarNames(inputs ...string) []string {
	seen := map[string]struct{}{}
	for _, s := range inputs {
		for _, m := range envExpandRe.FindAllStringSubmatch(s, -1) {
			if len(m) >= 2 && m[1] != "" {
				seen[m[1]] = struct{}{}
			}
		}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Gateway exposes configured HTTP endpoints as standard MCP JSON-RPC 2.0 tools with zero glue code.
type Gateway struct {
	db     *gorm.DB
	client *http.Client
}

func NewGateway(db *gorm.DB, client *http.Client) *Gateway {
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	return &Gateway{db: db, client: client}
}

func splitCSVQuery(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if v := strings.TrimSpace(p); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func (g *Gateway) filterToolsQuery(r *http.Request) *gorm.DB {
	q := g.db.Where("enabled = ?", true)
	if r == nil {
		return q
	}
	if toolUIDs := splitCSVQuery(r.URL.Query().Get("tools")); len(toolUIDs) > 0 {
		q = q.Where("uid IN ?", toolUIDs)
	}
	if groups := splitCSVQuery(r.URL.Query().Get("group")); len(groups) > 0 {
		lowerGroups := make([]string, 0, len(groups))
		for _, grp := range groups {
			lowerGroups = append(lowerGroups, strings.ToLower(grp))
		}
		q = q.Where("LOWER(group_name) IN ?", lowerGroups)
	}
	return q
}

func (g *Gateway) HandleRPC(w http.ResponseWriter, r *http.Request) {
	var req rpcRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024)).Decode(&req); err != nil {
		writeRPC(w, rpcResponse{
			JSONRPC: "2.0",
			Error:   &rpcError{Code: -32700, Message: "invalid JSON-RPC payload"},
		})
		return
	}

	switch req.Method {
	case "initialize":
		writeRPC(w, rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": "2024-11-05",
				"capabilities": map[string]any{
					"tools": map[string]any{"listChanged": true},
				},
				"serverInfo": map[string]string{
					"name":    "flowdeck-mcp-gateway",
					"version": "0.5.0",
				},
			},
		})

	case "notifications/initialized":
		w.WriteHeader(http.StatusNoContent)

	case "tools/list":
		var tools []domain.MCPTool
		if err := g.filterToolsQuery(r).Order("id ASC").Find(&tools).Error; err != nil {
			writeRPC(w, rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32603, Message: err.Error()},
			})
			return
		}
		out := make([]map[string]any, 0, len(tools))
		for _, t := range tools {
			var schema any = map[string]any{"type": "object", "properties": map[string]any{}}
			if strings.TrimSpace(t.InputSchemaJSON) != "" {
				var parsed any
				if json.Unmarshal([]byte(t.InputSchemaJSON), &parsed) == nil {
					schema = parsed
				}
			}
			out = append(out, map[string]any{
				"name":        t.Name,
				"description": t.Description,
				"inputSchema": schema,
			})
		}
		writeRPC(w, rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"tools": out},
		})

	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			writeRPC(w, rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "tools/call requires params.name"},
			})
			return
		}
		var tool domain.MCPTool
		if err := g.filterToolsQuery(r).Where("name = ?", params.Name).First(&tool).Error; err != nil {
			writeRPC(w, rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: fmt.Sprintf("unknown MCP tool %q", params.Name)},
			})
			return
		}
		res, err := g.InvokeToolWithSource(r.Context(), tool, params.Arguments, "MCP_RPC")
		if err != nil {
			writeRPC(w, rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"isError": true,
					"content": []map[string]string{{"type": "text", "text": err.Error()}},
				},
			})
			return
		}
		writeRPC(w, rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"isError": res.IsError,
				"content": []map[string]string{{"type": "text", "text": res.Body}},
				"meta":    map[string]any{"statusCode": res.StatusCode},
			},
		})

	default:
		writeRPC(w, rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: -32601, Message: fmt.Sprintf("method %q not supported", req.Method)},
		})
	}
}

func (g *Gateway) InvokeTool(ctx context.Context, tool domain.MCPTool, args map[string]any) (*InvokeResult, error) {
	return g.InvokeToolWithSource(ctx, tool, args, "UI_TEST")
}

func (g *Gateway) loadGroupForTool(tool domain.MCPTool) (*domain.MCPHttpGroup, string) {
	slug := EffectiveToolGroup(tool)
	if g.db == nil {
		return nil, slug
	}
	var grp domain.MCPHttpGroup
	if err := g.db.Where("LOWER(slug) = ?", slug).First(&grp).Error; err == nil {
		return &grp, slug
	}
	return nil, slug
}

func resolveGroupAuthHeader(grp *domain.MCPHttpGroup, lookup func(string) (string, bool)) (headerKey, headerVal string, missing []string) {
	if grp == nil {
		return "", "", nil
	}
	authType := strings.ToLower(strings.TrimSpace(grp.AuthType))
	if authType == "" || authType == "none" {
		return "", "", nil
	}
	secretRaw, miss := expandWithLookup(strings.TrimSpace(grp.AuthSecret), lookup)
	if len(miss) > 0 {
		return "", "", miss
	}
	switch authType {
	case "bearer":
		if secretRaw == "" {
			return "", "", nil
		}
		key := strings.TrimSpace(grp.AuthHeaderName)
		if key == "" {
			key = "Authorization"
		}
		val := secretRaw
		if !strings.HasPrefix(strings.ToLower(val), "bearer ") {
			val = "Bearer " + val
		}
		return key, val, nil
	case "basic":
		user := strings.TrimSpace(grp.AuthUsername)
		if user == "" && secretRaw == "" {
			return "", "", nil
		}
		var encoded string
		if user != "" {
			encoded = base64.StdEncoding.EncodeToString([]byte(user + ":" + secretRaw))
		} else if strings.Contains(secretRaw, ":") {
			encoded = base64.StdEncoding.EncodeToString([]byte(secretRaw))
		} else {
			encoded = strings.TrimPrefix(strings.TrimPrefix(secretRaw, "Basic "), "basic ")
		}
		key := strings.TrimSpace(grp.AuthHeaderName)
		if key == "" {
			key = "Authorization"
		}
		return key, "Basic " + encoded, nil
	case "api_key":
		if secretRaw == "" {
			return "", "", nil
		}
		key := strings.TrimSpace(grp.AuthHeaderName)
		if key == "" {
			key = "X-API-Key"
		}
		return key, secretRaw, nil
	default:
		return "", "", nil
	}
}

func (g *Gateway) InvokeToolWithSource(ctx context.Context, tool domain.MCPTool, args map[string]any, source string) (*InvokeResult, error) {
	if args == nil {
		args = map[string]any{}
	}
	start := time.Now()
	grp, groupSlug := g.loadGroupForTool(tool)

	groupVars := map[string]string{}
	if grp != nil && strings.TrimSpace(grp.VariablesJSON) != "" {
		_ = json.Unmarshal([]byte(grp.VariablesJSON), &groupVars)
	}
	lookupVar := func(name string) (string, bool) {
		if v, ok := groupVars[name]; ok && v != "" {
			return v, true
		}
		if v, ok := os.LookupEnv(name); ok && v != "" {
			return v, true
		}
		return "", false
	}

	rawURLTemplate := strings.TrimSpace(tool.URLTemplate)
	if strings.HasPrefix(rawURLTemplate, "/") && grp != nil && strings.TrimSpace(grp.BaseURL) != "" {
		rawURLTemplate = strings.TrimRight(strings.TrimSpace(grp.BaseURL), "/") + rawURLTemplate
	}
	expandedURLTemplate, missingURLVars := expandWithLookup(rawURLTemplate, lookupVar)
	targetURL, usedArgKeys := interpolateURLTrack(expandedURLTemplate, args)

	method := strings.ToUpper(strings.TrimSpace(tool.Method))
	if method == "" {
		method = http.MethodGet
	}
	argsRaw, _ := json.Marshal(args)
	logEntry := domain.MCPToolCallLog{
		UID:             "mcl_" + uuid.NewString()[:8],
		ToolUID:         tool.UID,
		ToolName:        tool.Name,
		CallerSource:    source,
		HTTPMethod:      method,
		ResolvedURL:     targetURL,
		RequestArgsJSON: string(argsRaw),
	}
	saveLog := func() {
		logEntry.ElapsedMs = time.Since(start).Milliseconds()
		if g.db != nil {
			_ = g.db.Create(&logEntry).Error
		}
	}

	if len(missingURLVars) > 0 {
		err := fmt.Errorf("缺少 URL 变量 %s：请在「MCP 中心 → HTTP 接口转 MCP → %s 分组 → 鉴权与变量配置」中注入该变量", formatMissingVars(missingURLVars), groupSlug)
		logEntry.ErrorMessage = err.Error()
		saveLog()
		return nil, err
	}

	var bodyReader io.Reader
	if method != http.MethodGet && method != http.MethodHead {
		if strings.TrimSpace(tool.BodyTemplate) != "" {
			expandedBody, missingBodyVars := expandWithLookup(tool.BodyTemplate, lookupVar)
			if len(missingBodyVars) > 0 {
				err := fmt.Errorf("缺少请求体变量 %s：请在「MCP 中心 → HTTP 接口转 MCP → %s 分组 → 鉴权与变量配置」中注入该变量", formatMissingVars(missingBodyVars), groupSlug)
				logEntry.ErrorMessage = err.Error()
				saveLog()
				return nil, err
			}
			rendered := interpolateBody(expandedBody, args)
			bodyReader = strings.NewReader(rendered)
		} else if len(args) > 0 {
			remaining := map[string]any{}
			for k, v := range args {
				if !usedArgKeys[k] {
					remaining[k] = v
				}
			}
			if len(remaining) > 0 {
				b, _ := json.Marshal(remaining)
				bodyReader = bytes.NewReader(b)
			}
		}
	}

	httpReq, err := http.NewRequestWithContext(ctx, method, targetURL, bodyReader)
	if err != nil {
		logEntry.ErrorMessage = err.Error()
		saveLog()
		return nil, fmt.Errorf("build upstream request: %w", err)
	}
	if bodyReader != nil {
		httpReq.Header.Set("Content-Type", "application/json")
	}

	// Layer 1: Group shared default headers
	if grp != nil && strings.TrimSpace(grp.HeadersJSON) != "" {
		var grpHdrs map[string]string
		if json.Unmarshal([]byte(grp.HeadersJSON), &grpHdrs) == nil {
			for k, v := range grpHdrs {
				val, miss := expandWithLookup(v, lookupVar)
				if len(miss) > 0 {
					err := fmt.Errorf("分组公共请求头 %q 缺少变量 %s：请在「MCP 中心 → HTTP 接口转 MCP → %s 分组 → 鉴权与变量配置」中配置", k, formatMissingVars(miss), groupSlug)
					logEntry.ErrorMessage = err.Error()
					saveLog()
					return nil, err
				}
				httpReq.Header.Set(k, interpolateBody(val, args))
			}
		}
	}

	// Layer 2: Group structured Auth (Bearer Token / Basic Auth / API Key)
	groupAuthKey, groupAuthVal, authMiss := resolveGroupAuthHeader(grp, lookupVar)
	if len(authMiss) > 0 {
		err := fmt.Errorf("分组鉴权缺少变量 %s：请在「MCP 中心 → HTTP 接口转 MCP → %s 分组 → 鉴权与变量配置」中配置", formatMissingVars(authMiss), groupSlug)
		logEntry.ErrorMessage = err.Error()
		saveLog()
		return nil, err
	}
	if groupAuthKey != "" && groupAuthVal != "" {
		httpReq.Header.Set(groupAuthKey, groupAuthVal)
	}

	// Layer 3: Tool-specific headers.
	// When Group Unified Auth explicitly configured a header (e.g. Authorization via Basic/Bearer),
	// it takes precedence over legacy ${VAR} template headers on the same key so users never get
	// clobbered by accidentally filling both Group Auth and a legacy variable.
	if strings.TrimSpace(tool.HeadersJSON) != "" {
		var hdrs map[string]string
		if json.Unmarshal([]byte(tool.HeadersJSON), &hdrs) == nil {
			for k, v := range hdrs {
				if groupAuthKey != "" && groupAuthVal != "" && strings.EqualFold(k, groupAuthKey) && envExpandRe.MatchString(v) {
					continue
				}
				val, miss := expandWithLookup(v, lookupVar)
				if len(miss) > 0 {
					if groupAuthKey != "" && groupAuthVal != "" && strings.EqualFold(k, groupAuthKey) {
						continue
					}
					err := fmt.Errorf("请求头 %q 缺少变量 %s：请在「MCP 中心 → HTTP 接口转 MCP → %s 分组 → 鉴权与变量配置」中配置统一鉴权（Bearer / Basic）或注入该变量", k, formatMissingVars(miss), groupSlug)
					logEntry.ErrorMessage = err.Error()
					saveLog()
					return nil, err
				}
				httpReq.Header.Set(k, interpolateBody(val, args))
			}
		}
	}

	resp, err := g.client.Do(httpReq)
	if err != nil {
		logEntry.ErrorMessage = err.Error()
		saveLog()
		return nil, fmt.Errorf("upstream HTTP call failed: %w", err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		logEntry.ErrorMessage = err.Error()
		saveLog()
		return nil, err
	}
	isErr := resp.StatusCode < 200 || resp.StatusCode >= 300
	preview := string(raw)
	if len(preview) > 1200 {
		preview = preview[:1200] + "...(truncated)"
	}
	logEntry.StatusCode = resp.StatusCode
	logEntry.Success = !isErr
	logEntry.ResponsePreview = preview
	if isErr {
		logEntry.ErrorMessage = fmt.Sprintf("HTTP %d", resp.StatusCode)
	}
	saveLog()

	return &InvokeResult{
		StatusCode: resp.StatusCode,
		Body:       string(raw),
		IsError:    isErr,
	}, nil
}

func formatMissingVars(vars []string) string {
	out := make([]string, 0, len(vars))
	for _, v := range vars {
		out = append(out, "${"+v+"}")
	}
	return strings.Join(out, ", ")
}

func expandWithLookup(v string, lookup func(string) (string, bool)) (string, []string) {
	missingSet := map[string]struct{}{}
	res := envExpandRe.ReplaceAllStringFunc(v, func(match string) string {
		m := envExpandRe.FindStringSubmatch(match)
		if len(m) < 2 {
			return match
		}
		if val, ok := lookup(m[1]); ok {
			return val
		}
		missingSet[m[1]] = struct{}{}
		return ""
	})
	if len(missingSet) == 0 {
		return res, nil
	}
	missing := make([]string, 0, len(missingSet))
	for k := range missingSet {
		missing = append(missing, k)
	}
	sort.Strings(missing)
	return res, missing
}

func interpolateURLTrack(tpl string, args map[string]any) (string, map[string]bool) {
	used := map[string]bool{}
	res := placeholderRe.ReplaceAllStringFunc(tpl, func(match string) string {
		m := placeholderRe.FindStringSubmatch(match)
		if len(m) < 2 {
			return match
		}
		used[m[1]] = true
		if val, ok := args[m[1]]; ok && val != nil {
			return url.PathEscape(fmt.Sprint(val))
		}
		return ""
	})
	return res, used
}

func interpolateBody(tpl string, args map[string]any) string {
	return placeholderRe.ReplaceAllStringFunc(tpl, func(match string) string {
		m := placeholderRe.FindStringSubmatch(match)
		if len(m) < 2 {
			return match
		}
		if val, ok := args[m[1]]; ok && val != nil {
			return fmt.Sprint(val)
		}
		return ""
	})
}

func expandEnv(v string) string {
	return envExpandRe.ReplaceAllStringFunc(v, func(match string) string {
		m := envExpandRe.FindStringSubmatch(match)
		if len(m) < 2 {
			return match
		}
		if netguard.IsSensitiveEnvKey(m[1]) {
			return ""
		}
		return os.Getenv(m[1])
	})
}

func writeRPC(w http.ResponseWriter, resp rpcResponse) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(resp)
}
