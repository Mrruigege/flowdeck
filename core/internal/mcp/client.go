package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
)

// DiscoveredTool represents a native tool returned by a standard MCP server's `tools/list`.
type DiscoveredTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	InputSchema map[string]any `json:"inputSchema,omitempty"`
}

// ServerInfo mirrors the MCP initialize `serverInfo` object.
type ServerInfo struct {
	Name            string `json:"name,omitempty"`
	Version         string `json:"version,omitempty"`
	ProtocolVersion string `json:"protocolVersion,omitempty"`
}

// SyncResult is returned after connecting to a real MCP server and running `initialize` + `tools/list`.
type SyncResult struct {
	ServerInfo ServerInfo       `json:"serverInfo"`
	Tools      []DiscoveredTool `json:"tools"`
	ElapsedMs  int64            `json:"elapsedMs"`
}

// ToolCallResult is returned after invoking `tools/call` on a real MCP server.
type ToolCallResult struct {
	IsError   bool           `json:"isError"`
	Content   []ToolContent  `json:"content"`
	RawText   string         `json:"rawText"`
	ElapsedMs int64          `json:"elapsedMs"`
	Meta      map[string]any `json:"meta,omitempty"`
}

type ToolContent struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
	Data     string `json:"data,omitempty"`
}

type jsonRPCResp struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

// Client speaks real Model Context Protocol JSON-RPC 2.0 over stdio, Streamable HTTP, and SSE.
type Client struct {
	httpClient *http.Client
}

func NewClient(httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 30 * time.Second}
	}
	return &Client{httpClient: httpClient}
}

func (c *Client) SyncServer(ctx context.Context, srv domain.MCPServer) (*SyncResult, error) {
	start := time.Now()
	transport := strings.ToLower(strings.TrimSpace(srv.Transport))
	if transport == "" {
		transport = "stdio"
	}
	var (
		info  ServerInfo
		tools []DiscoveredTool
		err   error
	)
	switch transport {
	case "stdio":
		info, tools, err = c.syncStdio(ctx, srv)
	case "http", "streamable-http", "streamable_http":
		info, tools, err = c.syncStreamableHTTP(ctx, srv)
	case "sse":
		info, tools, err = c.syncSSE(ctx, srv)
	default:
		return nil, fmt.Errorf("不支持的 MCP 传输协议 %q（支持 stdio / http / sse）", srv.Transport)
	}
	if err != nil {
		return nil, err
	}
	return &SyncResult{
		ServerInfo: info,
		Tools:      tools,
		ElapsedMs:  time.Since(start).Milliseconds(),
	}, nil
}

func (c *Client) CallTool(ctx context.Context, srv domain.MCPServer, toolName string, args map[string]any) (*ToolCallResult, error) {
	if strings.TrimSpace(toolName) == "" {
		return nil, errors.New("toolName is required")
	}
	if args == nil {
		args = map[string]any{}
	}
	start := time.Now()
	transport := strings.ToLower(strings.TrimSpace(srv.Transport))
	if transport == "" {
		transport = "stdio"
	}
	var (
		rawResult json.RawMessage
		err       error
	)
	switch transport {
	case "stdio":
		rawResult, err = c.callStdio(ctx, srv, toolName, args)
	case "http", "streamable-http", "streamable_http":
		rawResult, err = c.callStreamableHTTP(ctx, srv, toolName, args)
	case "sse":
		rawResult, err = c.callSSE(ctx, srv, toolName, args)
	default:
		return nil, fmt.Errorf("不支持的 MCP 传输协议 %q", srv.Transport)
	}
	if err != nil {
		return nil, err
	}
	return decodeToolCallResult(rawResult, time.Since(start).Milliseconds()), nil
}

// ==================== STDIO MCP Transport ====================

type stdioSession struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	lines   chan string
	stderr  *bytes.Buffer
	errMu   sync.Mutex
	readErr error
}

func startStdioSession(ctx context.Context, srv domain.MCPServer) (*stdioSession, error) {
	executor.EnsureShellPATH()
	command := strings.TrimSpace(srv.Command)
	if command == "" {
		return nil, errors.New("stdio MCP 服务缺少启动命令 command")
	}
	binPath, err := exec.LookPath(command)
	if err != nil {
		return nil, fmt.Errorf("未在本机 PATH 找到命令 %q: %w", command, err)
	}
	var args []string
	if strings.TrimSpace(srv.ArgsJSON) != "" {
		if err := json.Unmarshal([]byte(srv.ArgsJSON), &args); err != nil {
			return nil, fmt.Errorf("解析 argsJson 失败: %w", err)
		}
	}
	cmd := exec.CommandContext(ctx, binPath, args...)
	cmd.Env = os.Environ()
	if strings.TrimSpace(srv.EnvJSON) != "" {
		var envMap map[string]string
		if err := json.Unmarshal([]byte(srv.EnvJSON), &envMap); err != nil {
			return nil, fmt.Errorf("解析 envJson 失败: %w", err)
		}
		for k, v := range envMap {
			if strings.TrimSpace(k) != "" {
				cmd.Env = append(cmd.Env, fmt.Sprintf("%s=%s", k, expandEnv(v)))
			}
		}
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderrBuf := &bytes.Buffer{}
	cmd.Stderr = stderrBuf

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("启动 MCP 进程 %s 失败: %w", command, err)
	}

	sess := &stdioSession{
		cmd:    cmd,
		stdin:  stdin,
		lines:  make(chan string, 64),
		stderr: stderrBuf,
	}

	go func() {
		defer close(sess.lines)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			sess.lines <- sc.Text()
		}
		if err := sc.Err(); err != nil {
			sess.errMu.Lock()
			sess.readErr = err
			sess.errMu.Unlock()
		}
	}()

	return sess, nil
}

func (s *stdioSession) close() {
	_ = s.stdin.Close()
	if s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	_ = s.cmd.Wait()
}

func (s *stdioSession) send(msg any) error {
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	_, err = s.stdin.Write(b)
	return err
}

func (s *stdioSession) request(ctx context.Context, id int, method string, params any) (json.RawMessage, error) {
	req := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
	}
	if params != nil {
		req["params"] = params
	}
	if err := s.send(req); err != nil {
		return nil, fmt.Errorf("写入 MCP 请求失败: %w", err)
	}

	wantID := fmt.Sprintf("%d", id)
	for {
		select {
		case <-ctx.Done():
			detail := strings.TrimSpace(s.stderr.String())
			if detail != "" {
				return nil, fmt.Errorf("等待 MCP 响应超时 (%s): %s", method, truncateStr(detail, 400))
			}
			return nil, fmt.Errorf("等待 MCP 响应超时 (%s): %w", method, ctx.Err())
		case line, ok := <-s.lines:
			if !ok {
				detail := strings.TrimSpace(s.stderr.String())
				if detail != "" {
					return nil, fmt.Errorf("MCP 进程提前退出 (%s): %s", method, truncateStr(detail, 500))
				}
				return nil, fmt.Errorf("MCP 进程提前关闭输出流 (%s)", method)
			}
			trimmed := strings.TrimSpace(line)
			if !strings.HasPrefix(trimmed, "{") {
				continue
			}
			var resp jsonRPCResp
			if err := json.Unmarshal([]byte(trimmed), &resp); err != nil {
				continue
			}
			if !matchesID(resp.ID, wantID) {
				continue
			}
			if resp.Error != nil {
				return nil, fmt.Errorf("MCP 错误 [%d]: %s", resp.Error.Code, resp.Error.Message)
			}
			return resp.Result, nil
		}
	}
}

func (s *stdioSession) initialize(ctx context.Context) (ServerInfo, error) {
	res, err := s.request(ctx, 1, "initialize", map[string]any{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]string{"name": "flowdeck", "version": "0.4.0"},
	})
	if err != nil {
		return ServerInfo{}, err
	}
	_ = s.send(map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	return parseServerInfo(res), nil
}

func (c *Client) syncStdio(ctx context.Context, srv domain.MCPServer) (ServerInfo, []DiscoveredTool, error) {
	runCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	sess, err := startStdioSession(runCtx, srv)
	if err != nil {
		return ServerInfo{}, nil, err
	}
	defer sess.close()

	info, err := sess.initialize(runCtx)
	if err != nil {
		return ServerInfo{}, nil, err
	}
	rawTools, err := sess.request(runCtx, 2, "tools/list", map[string]any{})
	if err != nil {
		return info, nil, err
	}
	tools, err := parseDiscoveredTools(rawTools)
	return info, tools, err
}

func (c *Client) callStdio(ctx context.Context, srv domain.MCPServer, toolName string, args map[string]any) (json.RawMessage, error) {
	runCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()

	sess, err := startStdioSession(runCtx, srv)
	if err != nil {
		return nil, err
	}
	defer sess.close()

	if _, err := sess.initialize(runCtx); err != nil {
		return nil, err
	}
	return sess.request(runCtx, 2, "tools/call", map[string]any{
		"name":      toolName,
		"arguments": args,
	})
}

// ==================== Streamable HTTP MCP Transport ====================

func (c *Client) postJSONRPC(ctx context.Context, endpoint string, headersJSON string, sessionID string, payload any) (json.RawMessage, string, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return nil, sessionID, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(b))
	if err != nil {
		return nil, sessionID, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if sessionID != "" {
		req.Header.Set("Mcp-Session-Id", sessionID)
	}
	applyHeaders(req, headersJSON)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, sessionID, fmt.Errorf("连接 MCP HTTP 端点失败: %w", err)
	}
	defer resp.Body.Close()

	if sid := strings.TrimSpace(resp.Header.Get("Mcp-Session-Id")); sid != "" {
		sessionID = sid
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return nil, sessionID, err
	}
	if resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusAccepted {
		return nil, sessionID, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, sessionID, fmt.Errorf("MCP HTTP %d: %s", resp.StatusCode, truncateStr(strings.TrimSpace(string(raw)), 400))
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "text/event-stream") {
		rpcResp, parseErr := extractRPCFromSSEBytes(raw)
		if parseErr != nil {
			return nil, sessionID, parseErr
		}
		if rpcResp.Error != nil {
			return nil, sessionID, fmt.Errorf("MCP 错误 [%d]: %s", rpcResp.Error.Code, rpcResp.Error.Message)
		}
		return rpcResp.Result, sessionID, nil
	}

	var rpcResp jsonRPCResp
	if err := json.Unmarshal(raw, &rpcResp); err != nil {
		return nil, sessionID, fmt.Errorf("解析 MCP JSON-RPC 响应失败: %w (%s)", err, truncateStr(string(raw), 240))
	}
	if rpcResp.Error != nil {
		return nil, sessionID, fmt.Errorf("MCP 错误 [%d]: %s", rpcResp.Error.Code, rpcResp.Error.Message)
	}
	return rpcResp.Result, sessionID, nil
}

func (c *Client) syncStreamableHTTP(ctx context.Context, srv domain.MCPServer) (ServerInfo, []DiscoveredTool, error) {
	endpoint := strings.TrimSpace(srv.URL)
	if endpoint == "" {
		return ServerInfo{}, nil, errors.New("HTTP MCP 服务缺少 URL")
	}
	initRes, sid, err := c.postJSONRPC(ctx, endpoint, srv.HeadersJSON, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": "2024-11-05",
			"capabilities":    map[string]any{},
			"clientInfo":      map[string]string{"name": "flowdeck", "version": "0.4.0"},
		},
	})
	if err != nil {
		return ServerInfo{}, nil, err
	}
	info := parseServerInfo(initRes)

	_, sid, _ = c.postJSONRPC(ctx, endpoint, srv.HeadersJSON, sid, map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})

	listRes, _, err := c.postJSONRPC(ctx, endpoint, srv.HeadersJSON, sid, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
		"params":  map[string]any{},
	})
	if err != nil {
		return info, nil, err
	}
	tools, err := parseDiscoveredTools(listRes)
	return info, tools, err
}

func (c *Client) callStreamableHTTP(ctx context.Context, srv domain.MCPServer, toolName string, args map[string]any) (json.RawMessage, error) {
	endpoint := strings.TrimSpace(srv.URL)
	if endpoint == "" {
		return nil, errors.New("HTTP MCP 服务缺少 URL")
	}
	_, sid, err := c.postJSONRPC(ctx, endpoint, srv.HeadersJSON, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": "2024-11-05",
			"capabilities":    map[string]any{},
			"clientInfo":      map[string]string{"name": "flowdeck", "version": "0.4.0"},
		},
	})
	if err != nil {
		return nil, err
	}
	_, sid, _ = c.postJSONRPC(ctx, endpoint, srv.HeadersJSON, sid, map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	res, _, err := c.postJSONRPC(ctx, endpoint, srv.HeadersJSON, sid, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": args,
		},
	})
	return res, err
}

// ==================== Legacy SSE MCP Transport ====================

type sseEvent struct {
	event string
	data  string
}

func (c *Client) openSSE(ctx context.Context, sseURL, headersJSON string) (string, <-chan sseEvent, func(), error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sseURL, nil)
	if err != nil {
		return "", nil, nil, err
	}
	req.Header.Set("Accept", "text/event-stream")
	applyHeaders(req, headersJSON)

	sseClient := &http.Client{Timeout: 0}
	resp, err := sseClient.Do(req)
	if err != nil {
		return "", nil, nil, fmt.Errorf("连接 SSE MCP 失败: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		resp.Body.Close()
		return "", nil, nil, fmt.Errorf("SSE MCP HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	evCh := make(chan sseEvent, 32)
	go func() {
		defer close(evCh)
		defer resp.Body.Close()
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		var curEvent string
		var dataLines []string
		flush := func() {
			if len(dataLines) > 0 {
				evCh <- sseEvent{event: curEvent, data: strings.Join(dataLines, "\n")}
			}
			curEvent = ""
			dataLines = nil
		}
		for sc.Scan() {
			line := sc.Text()
			if line == "" {
				flush()
				continue
			}
			if strings.HasPrefix(line, "event:") {
				curEvent = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
		}
		flush()
	}()

	waitCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for {
		select {
		case <-waitCtx.Done():
			resp.Body.Close()
			return "", nil, nil, errors.New("等待 SSE MCP 返回 endpoint 事件超时")
		case ev, ok := <-evCh:
			if !ok {
				return "", nil, nil, errors.New("SSE 连接在返回 endpoint 前已关闭")
			}
			if ev.event == "endpoint" || strings.HasPrefix(ev.data, "/") || strings.HasPrefix(ev.data, "http") {
				postURL := resolveRelativeURL(sseURL, strings.TrimSpace(ev.data))
				return postURL, evCh, func() { _ = resp.Body.Close() }, nil
			}
		}
	}
}

func (c *Client) sseRPC(ctx context.Context, postURL, headersJSON string, evCh <-chan sseEvent, id int, method string, params any) (json.RawMessage, error) {
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
	}
	if params != nil {
		payload["params"] = params
	}
	direct, _, err := c.postJSONRPC(ctx, postURL, headersJSON, "", payload)
	if err != nil {
		return nil, err
	}
	if len(direct) > 0 {
		return direct, nil
	}
	wantID := fmt.Sprintf("%d", id)
	for {
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("等待 SSE 响应超时 (%s)", method)
		case ev, ok := <-evCh:
			if !ok {
				return nil, fmt.Errorf("SSE 流提前断开 (%s)", method)
			}
			var rpcResp jsonRPCResp
			if err := json.Unmarshal([]byte(ev.data), &rpcResp); err != nil {
				continue
			}
			if !matchesID(rpcResp.ID, wantID) {
				continue
			}
			if rpcResp.Error != nil {
				return nil, fmt.Errorf("MCP 错误 [%d]: %s", rpcResp.Error.Code, rpcResp.Error.Message)
			}
			return rpcResp.Result, nil
		}
	}
}

func (c *Client) syncSSE(ctx context.Context, srv domain.MCPServer) (ServerInfo, []DiscoveredTool, error) {
	runCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	postURL, evCh, closeSSE, err := c.openSSE(runCtx, strings.TrimSpace(srv.URL), srv.HeadersJSON)
	if err != nil {
		return ServerInfo{}, nil, err
	}
	defer closeSSE()

	initRes, err := c.sseRPC(runCtx, postURL, srv.HeadersJSON, evCh, 1, "initialize", map[string]any{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]string{"name": "flowdeck", "version": "0.4.0"},
	})
	if err != nil {
		return ServerInfo{}, nil, err
	}
	info := parseServerInfo(initRes)
	_, _, _ = c.postJSONRPC(runCtx, postURL, srv.HeadersJSON, "", map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	listRes, err := c.sseRPC(runCtx, postURL, srv.HeadersJSON, evCh, 2, "tools/list", map[string]any{})
	if err != nil {
		return info, nil, err
	}
	tools, err := parseDiscoveredTools(listRes)
	return info, tools, err
}

func (c *Client) callSSE(ctx context.Context, srv domain.MCPServer, toolName string, args map[string]any) (json.RawMessage, error) {
	runCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	postURL, evCh, closeSSE, err := c.openSSE(runCtx, strings.TrimSpace(srv.URL), srv.HeadersJSON)
	if err != nil {
		return nil, err
	}
	defer closeSSE()

	if _, err := c.sseRPC(runCtx, postURL, srv.HeadersJSON, evCh, 1, "initialize", map[string]any{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]string{"name": "flowdeck", "version": "0.4.0"},
	}); err != nil {
		return nil, err
	}
	_, _, _ = c.postJSONRPC(runCtx, postURL, srv.HeadersJSON, "", map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	return c.sseRPC(runCtx, postURL, srv.HeadersJSON, evCh, 2, "tools/call", map[string]any{
		"name":      toolName,
		"arguments": args,
	})
}

// ==================== Helpers & Standard mcpServers Config Export ====================

// SanitizeMCPServerKey converts an arbitrary display name into a CLI-safe ASCII key
// compatible with Claude Code (--mcp-config / --allowedTools mcp__<key>__*), Codex TOML
// (-c mcp_servers.<key>...), and ACP clients.
func SanitizeMCPServerKey(name, fallbackUID string) string {
	raw := strings.TrimSpace(name)
	var b strings.Builder
	for _, r := range raw {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-':
			b.WriteRune(r)
		case r == ' ' || r == '.' || r == '/' || r == ':':
			b.WriteRune('_')
		}
	}
	key := strings.Trim(b.String(), "_-")
	if key == "" {
		uid := strings.TrimSpace(fallbackUID)
		if uid != "" {
			key = "mcp_" + uid
		} else {
			key = "mcp_server"
		}
	}
	return key
}

// BuildMCPConfigMap converts FlowDeck MCPServer entries into the standard {"mcpServers": {...}} structure
// accepted by Claude Code (--mcp-config), Codex CLI (-c mcp_servers.*), Cursor, and Windsurf.
func BuildMCPConfigMap(servers []domain.MCPServer) map[string]any {
	return buildMCPConfigMap(servers, true)
}

// BuildMCPConfigMapRedacted exports standard {"mcpServers": {...}} JSON without expanding ${ENV}
// references and with sensitive header/env values masked so secrets are never leaked by export endpoints.
func BuildMCPConfigMapRedacted(servers []domain.MCPServer) map[string]any {
	return buildMCPConfigMap(servers, false)
}

func maskSecretMapValue(k, v string) string {
	low := strings.ToLower(strings.TrimSpace(k))
	if strings.Contains(low, "auth") || strings.Contains(low, "token") || strings.Contains(low, "secret") || strings.Contains(low, "key") || strings.Contains(low, "pass") {
		if strings.Contains(v, "${") {
			return v
		}
		return "***REDACTED***"
	}
	return v
}

func buildMCPConfigMap(servers []domain.MCPServer, expandSecrets bool) map[string]any {
	mcpServers := make(map[string]any, len(servers))
	for _, s := range servers {
		if !s.Enabled {
			continue
		}
		entry := map[string]any{}
		switch strings.ToLower(strings.TrimSpace(s.Transport)) {
		case "http", "streamable-http", "streamable_http":
			entry["type"] = "http"
			entry["url"] = s.URL
			if hdrs := parseStringMap(s.HeadersJSON); len(hdrs) > 0 {
				out := make(map[string]string, len(hdrs))
				for k, v := range hdrs {
					if expandSecrets {
						out[k] = expandEnv(v)
					} else {
						out[k] = maskSecretMapValue(k, v)
					}
				}
				entry["headers"] = out
			}
		case "sse":
			entry["type"] = "sse"
			entry["url"] = s.URL
			if hdrs := parseStringMap(s.HeadersJSON); len(hdrs) > 0 {
				out := make(map[string]string, len(hdrs))
				for k, v := range hdrs {
					if expandSecrets {
						out[k] = expandEnv(v)
					} else {
						out[k] = maskSecretMapValue(k, v)
					}
				}
				entry["headers"] = out
			}
		default: // stdio
			entry["command"] = s.Command
			args := []string{}
			if strings.TrimSpace(s.ArgsJSON) != "" {
				_ = json.Unmarshal([]byte(s.ArgsJSON), &args)
			}
			if args == nil {
				args = []string{}
			}
			entry["args"] = args
			if envMap := parseStringMap(s.EnvJSON); len(envMap) > 0 {
				out := make(map[string]string, len(envMap))
				for k, v := range envMap {
					if expandSecrets {
						out[k] = expandEnv(v)
					} else {
						out[k] = maskSecretMapValue(k, v)
					}
				}
				entry["env"] = out
			}
		}
		key := SanitizeMCPServerKey(s.Name, s.UID)
		if _, exists := mcpServers[key]; exists && s.UID != "" {
			key = key + "_" + s.UID
		}
		mcpServers[key] = entry
	}
	return map[string]any{"mcpServers": mcpServers}
}

// WriteTempMCPConfig writes a temporary standard mcp-config JSON file for local CLI execution.
// Caller should defer os.Remove(path).
func WriteTempMCPConfig(servers []domain.MCPServer) (string, error) {
	return WriteTempBotMCPConfig(servers, "", nil)
}

// BuildBotMCPConfigMap merges standard MCPServer configs with grouped FlowDeck HTTP-to-MCP tools
// exposed through FlowDeck's built-in Streamable HTTP MCP gateway (/api/v1/mcp/rpc?tools=...).
func BuildBotMCPConfigMap(servers []domain.MCPServer, httpGatewayRPCURL string, httpTools []domain.MCPTool) map[string]any {
	cfg := BuildMCPConfigMap(servers)
	mcpServers, _ := cfg["mcpServers"].(map[string]any)
	if mcpServers == nil {
		mcpServers = map[string]any{}
		cfg["mcpServers"] = mcpServers
	}
	rpcBase := strings.TrimSpace(httpGatewayRPCURL)
	if rpcBase != "" && len(httpTools) > 0 {
		grouped := map[string][]string{}
		groupOrder := []string{}
		for _, tl := range httpTools {
			if !tl.Enabled || strings.TrimSpace(tl.UID) == "" {
				continue
			}
			slug := EffectiveToolGroup(tl)
			if _, exists := grouped[slug]; !exists {
				groupOrder = append(groupOrder, slug)
			}
			grouped[slug] = append(grouped[slug], tl.UID)
		}
		for _, slug := range groupOrder {
			uids := grouped[slug]
			serverKey := "flowdeck-" + slug
			if _, collision := mcpServers[serverKey]; collision {
				serverKey = "flowdeck-http-" + slug
			}
			sep := "?"
			if strings.Contains(rpcBase, "?") {
				sep = "&"
			}
			mcpServers[serverKey] = map[string]any{
				"type": "http",
				"url":  rpcBase + sep + "tools=" + strings.Join(uids, ","),
			}
		}
	}
	return cfg
}

// ResolveLocalGatewayRPCURL turns a flowdeck-core listen address (e.g. "127.0.0.1:18420" or "0.0.0.0:18420")
// into a loopback Streamable HTTP MCP gateway URL usable by local CLI agents.
func ResolveLocalGatewayRPCURL(listenAddr string) string {
	addr := strings.TrimSpace(listenAddr)
	if addr == "" {
		addr = "127.0.0.1:18420"
	}
	if strings.HasPrefix(addr, "http://") || strings.HasPrefix(addr, "https://") {
		return strings.TrimRight(addr, "/") + "/api/v1/mcp/rpc"
	}
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	} else if strings.HasPrefix(addr, "0.0.0.0:") {
		addr = "127.0.0.1:" + strings.TrimPrefix(addr, "0.0.0.0:")
	}
	return "http://" + addr + "/api/v1/mcp/rpc"
}

// WriteTempBotMCPConfig writes a temporary mcp-config JSON file containing both standard MCP servers
// and aggregated HTTP-to-MCP tool groups mounted on a Bot. Caller should defer os.Remove(path).
func WriteTempBotMCPConfig(servers []domain.MCPServer, httpGatewayRPCURL string, httpTools []domain.MCPTool) (string, error) {
	if len(servers) == 0 && len(httpTools) == 0 {
		return "", nil
	}
	cfg := BuildBotMCPConfigMap(servers, httpGatewayRPCURL, httpTools)
	if m, ok := cfg["mcpServers"].(map[string]any); !ok || len(m) == 0 {
		return "", nil
	}
	f, err := os.CreateTemp("", "flowdeck-mcp-*.json")
	if err != nil {
		return "", err
	}
	defer f.Close()
	enc := json.NewEncoder(f)
	enc.SetIndent("", "  ")
	if err := enc.Encode(cfg); err != nil {
		_ = os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}

func parseStringMap(raw string) map[string]string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var m map[string]string
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		return nil
	}
	return m
}

func applyHeaders(req *http.Request, headersJSON string) {
	for k, v := range parseStringMap(headersJSON) {
		if strings.TrimSpace(k) != "" {
			req.Header.Set(k, expandEnv(v))
		}
	}
}

func parseServerInfo(raw json.RawMessage) ServerInfo {
	var env struct {
		ProtocolVersion string `json:"protocolVersion"`
		ServerInfo      struct {
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"serverInfo"`
	}
	_ = json.Unmarshal(raw, &env)
	return ServerInfo{
		Name:            env.ServerInfo.Name,
		Version:         env.ServerInfo.Version,
		ProtocolVersion: env.ProtocolVersion,
	}
}

func parseDiscoveredTools(raw json.RawMessage) ([]DiscoveredTool, error) {
	var env struct {
		Tools []DiscoveredTool `json:"tools"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("解析 tools/list 响应失败: %w", err)
	}
	if env.Tools == nil {
		env.Tools = []DiscoveredTool{}
	}
	return env.Tools, nil
}

func decodeToolCallResult(raw json.RawMessage, elapsedMs int64) *ToolCallResult {
	var env struct {
		IsError bool          `json:"isError"`
		Content []ToolContent `json:"content"`
	}
	_ = json.Unmarshal(raw, &env)
	var parts []string
	for _, c := range env.Content {
		if c.Text != "" {
			parts = append(parts, c.Text)
		} else if c.Data != "" {
			parts = append(parts, fmt.Sprintf("[%s %s (%d bytes)]", c.Type, c.MimeType, len(c.Data)))
		}
	}
	rawText := strings.Join(parts, "\n")
	if rawText == "" && len(raw) > 0 {
		rawText = string(raw)
	}
	return &ToolCallResult{
		IsError:   env.IsError,
		Content:   env.Content,
		RawText:   rawText,
		ElapsedMs: elapsedMs,
	}
}

func extractRPCFromSSEBytes(raw []byte) (*jsonRPCResp, error) {
	sc := bufio.NewScanner(bytes.NewReader(raw))
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	var last *jsonRPCResp
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var resp jsonRPCResp
		if json.Unmarshal([]byte(data), &resp) == nil && (len(resp.Result) > 0 || resp.Error != nil) {
			cp := resp
			last = &cp
		}
	}
	if last == nil {
		return nil, errors.New("SSE 响应中未包含有效的 JSON-RPC 结果")
	}
	return last, nil
}

func matchesID(raw json.RawMessage, want string) bool {
	s := strings.TrimSpace(string(raw))
	s = strings.Trim(s, `"`)
	return s == want
}

func resolveRelativeURL(baseStr, rel string) string {
	if strings.HasPrefix(rel, "http://") || strings.HasPrefix(rel, "https://") {
		return rel
	}
	base, err := url.Parse(baseStr)
	if err != nil {
		return rel
	}
	r, err := url.Parse(rel)
	if err != nil {
		return rel
	}
	return base.ResolveReference(r).String()
}

func truncateStr(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "..."
}
