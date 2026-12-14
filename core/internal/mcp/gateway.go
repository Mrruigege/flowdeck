package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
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
					"version": "0.3.0-m3",
				},
			},
		})

	case "notifications/initialized":
		w.WriteHeader(http.StatusNoContent)

	case "tools/list":
		var tools []domain.MCPTool
		if err := g.db.Where("enabled = ?", true).Order("id ASC").Find(&tools).Error; err != nil {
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
		if err := g.db.Where("name = ? AND enabled = ?", params.Name, true).First(&tool).Error; err != nil {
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

func (g *Gateway) InvokeToolWithSource(ctx context.Context, tool domain.MCPTool, args map[string]any, source string) (*InvokeResult, error) {
	if args == nil {
		args = map[string]any{}
	}
	start := time.Now()
	targetURL := interpolateURL(tool.URLTemplate, args)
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

	var bodyReader io.Reader
	if method != http.MethodGet && method != http.MethodHead {
		if strings.TrimSpace(tool.BodyTemplate) != "" {
			rendered := interpolateBody(tool.BodyTemplate, args)
			bodyReader = strings.NewReader(rendered)
		} else if len(args) > 0 {
			b, _ := json.Marshal(args)
			bodyReader = bytes.NewReader(b)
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

	if strings.TrimSpace(tool.HeadersJSON) != "" {
		var hdrs map[string]string
		if json.Unmarshal([]byte(tool.HeadersJSON), &hdrs) == nil {
			for k, v := range hdrs {
				httpReq.Header.Set(k, expandEnv(v))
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

func interpolateURL(tpl string, args map[string]any) string {
	return placeholderRe.ReplaceAllStringFunc(tpl, func(match string) string {
		m := placeholderRe.FindStringSubmatch(match)
		if len(m) < 2 {
			return match
		}
		if val, ok := args[m[1]]; ok && val != nil {
			return url.PathEscape(fmt.Sprint(val))
		}
		return ""
	})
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
		return os.Getenv(m[1])
	})
}

func writeRPC(w http.ResponseWriter, resp rpcResponse) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(resp)
}
