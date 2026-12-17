package executor

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const acpProtocolVersion = 1

type acpKV struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type acpMCPCapabilities struct {
	HTTP bool `json:"http"`
	SSE  bool `json:"sse"`
}

type acpInitializeResult struct {
	ProtocolVersion   int `json:"protocolVersion"`
	AgentCapabilities struct {
		LoadSession        bool `json:"loadSession"`
		PromptCapabilities *struct {
			Image bool `json:"image"`
		} `json:"promptCapabilities"`
		MCPCapabilities *acpMCPCapabilities `json:"mcpCapabilities"`
	} `json:"agentCapabilities"`
}

type acpSessionConfigOption struct {
	ID           string `json:"id"`
	Category     string `json:"category"`
	Type         string `json:"type"`
	CurrentValue string `json:"currentValue"`
}

type acpNewSessionResult struct {
	SessionID     string                   `json:"sessionId"`
	ConfigOptions []acpSessionConfigOption `json:"configOptions"`
	Models        *struct {
		CurrentModelID string `json:"currentModelId"`
	} `json:"models"`
}

type acpPromptResult struct {
	StopReason string `json:"stopReason"`
	Usage      *struct {
		InputTokens  int `json:"inputTokens"`
		OutputTokens int `json:"outputTokens"`
		TotalTokens  int `json:"totalTokens"`
	} `json:"usage"`
}

type acpRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func (e *acpRPCError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return fmt.Sprintf("ACP RPC error %d: %s", e.Code, e.Message)
	}
	return fmt.Sprintf("ACP RPC error %d", e.Code)
}

type acpRPCResponse struct {
	Result json.RawMessage
	Err    *acpRPCError
}

type acpPeer struct {
	stdin   io.WriteCloser
	writeMu sync.Mutex

	nextID atomic.Int64

	pendingMu sync.Mutex
	pending   map[string]chan acpRPCResponse
	closed    bool
	closeErr  error
}

func newACPPeer(stdin io.WriteCloser) *acpPeer {
	return &acpPeer{
		stdin:   stdin,
		pending: make(map[string]chan acpRPCResponse),
	}
}

func (p *acpPeer) writeJSON(payload any) error {
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	_, err = p.stdin.Write(b)
	return err
}

func (p *acpPeer) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	id := p.nextID.Add(1)
	key := fmt.Sprintf("%d", id)
	ch := make(chan acpRPCResponse, 1)

	p.pendingMu.Lock()
	if p.closed {
		err := p.closeErr
		p.pendingMu.Unlock()
		if err != nil {
			return nil, err
		}
		return nil, errors.New("ACP connection closed")
	}
	p.pending[key] = ch
	p.pendingMu.Unlock()

	req := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
		"params":  params,
	}
	if err := p.writeJSON(req); err != nil {
		p.pendingMu.Lock()
		delete(p.pending, key)
		p.pendingMu.Unlock()
		return nil, fmt.Errorf("write ACP %s: %w", method, err)
	}

	select {
	case resp := <-ch:
		if resp.Err != nil {
			return nil, resp.Err
		}
		return resp.Result, nil
	case <-ctx.Done():
		p.pendingMu.Lock()
		delete(p.pending, key)
		p.pendingMu.Unlock()
		return nil, ctx.Err()
	}
}

func (p *acpPeer) notify(method string, params any) error {
	msg := map[string]any{
		"jsonrpc": "2.0",
		"method":  method,
		"params":  params,
	}
	return p.writeJSON(msg)
}

func (p *acpPeer) replyResult(rawID json.RawMessage, result any) error {
	msg := map[string]any{
		"jsonrpc": "2.0",
		"id":      rawID,
		"result":  result,
	}
	return p.writeJSON(msg)
}

func (p *acpPeer) replyError(rawID json.RawMessage, code int, message string) error {
	msg := map[string]any{
		"jsonrpc": "2.0",
		"id":      rawID,
		"error": map[string]any{
			"code":    code,
			"message": message,
		},
	}
	return p.writeJSON(msg)
}

func (p *acpPeer) resolveResponse(rawID json.RawMessage, result json.RawMessage, rpcErr *acpRPCError) {
	key := normalizeJSONRPCID(rawID)
	p.pendingMu.Lock()
	ch, ok := p.pending[key]
	if ok {
		delete(p.pending, key)
	}
	p.pendingMu.Unlock()
	if ok {
		ch <- acpRPCResponse{Result: result, Err: rpcErr}
	}
}

func (p *acpPeer) failAll(err error) {
	p.pendingMu.Lock()
	if p.closed {
		p.pendingMu.Unlock()
		return
	}
	p.closed = true
	p.closeErr = err
	pending := p.pending
	p.pending = make(map[string]chan acpRPCResponse)
	p.pendingMu.Unlock()

	rpcErr := &acpRPCError{Code: -32000, Message: err.Error()}
	for _, ch := range pending {
		ch <- acpRPCResponse{Err: rpcErr}
	}
}

func normalizeJSONRPCID(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if strings.HasPrefix(s, "\"") && strings.HasSuffix(s, "\"") {
		var unquoted string
		if json.Unmarshal(raw, &unquoted) == nil {
			return unquoted
		}
	}
	return s
}

// executeACP runs any ACP-compatible local Coding Agent over JSON-RPC 2.0 stdio,
// mapping session/update notifications directly to FlowDeck StreamEvents and
// forwarding FlowDeck's MCP servers + ReadOnly permission policy.
func (e *LocalCLIExecutor) executeACP(ctx context.Context, spec AgentSpec, req ExecutionRequest, emit func(StreamEvent)) error {
	EnsureShellPATH()

	binName, resolvedBin, err := e.resolveBinaryForSpec(spec)
	if err != nil {
		return err
	}

	args := buildACPArgs(spec, req)
	workDir := resolveACPWorkDir(req.WorkDir)

	emit(StreamEvent{
		Type:    "tool_call",
		Content: fmt.Sprintf("启动 ACP 引擎: %s %s (WorkDir=%s)", binName, strings.Join(args, " "), workDir),
		Meta: map[string]any{
			"internal": true,
			"provider": spec.ID,
			"protocol": string(ProtocolACP),
			"binary":   resolvedBin,
			"workDir":  workDir,
		},
	})

	cmd := exec.CommandContext(ctx, resolvedBin, args...)
	configureCancelableProcess(cmd)
	cmd.Dir = workDir
	cmd.Env = cleanChildEnv(os.Environ())
	for k, v := range spec.Env {
		cmd.Env = append(cmd.Env, fmt.Sprintf("%s=%s", k, v))
	}
	for k, v := range req.Env {
		cmd.Env = append(cmd.Env, fmt.Sprintf("%s=%s", k, v))
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start ACP CLI %s: %w", binName, err)
	}

	peer := newACPPeer(stdin)
	var emitMu sync.Mutex
	safeEmit := func(ev StreamEvent) {
		emitMu.Lock()
		defer emitMu.Unlock()
		emit(ev)
	}

	var stderrMu sync.Mutex
	var stderrBuf strings.Builder
	stderrDone := make(chan struct{})
	go func() {
		defer close(stderrDone)
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 0, 32*1024), 1024*1024)
		for sc.Scan() {
			line := sc.Text()
			if line == "" {
				continue
			}
			stderrMu.Lock()
			if stderrBuf.Len() < 8192 {
				stderrBuf.WriteString(line)
				stderrBuf.WriteByte('\n')
			}
			stderrMu.Unlock()
		}
	}()

	getStderrTail := func() string {
		stderrMu.Lock()
		defer stderrMu.Unlock()
		return strings.TrimSpace(stderrBuf.String())
	}

	toolCache := newACPToolTracker()
	permMode := NormalizePermissionMode(string(req.PermissionMode), req.ReadOnly)
	var sessionAllowAlways atomic.Bool

	stdoutDone := make(chan struct{})
	go func() {
		defer close(stdoutDone)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" || !strings.HasPrefix(line, "{") {
				continue
			}
			var env struct {
				JSONRPC string          `json:"jsonrpc"`
				ID      json.RawMessage `json:"id"`
				Method  string          `json:"method"`
				Params  json.RawMessage `json:"params"`
				Result  json.RawMessage `json:"result"`
				Error   *acpRPCError    `json:"error"`
			}
			if err := json.Unmarshal([]byte(line), &env); err != nil {
				continue
			}
			hasID := len(env.ID) > 0 && string(env.ID) != "null"

			switch {
			case env.Method != "" && hasID:
				// Agent -> Client request (e.g. session/request_permission)
				go handleACPAgentRequest(ctx, peer, env.ID, env.Method, env.Params, req, permMode, &sessionAllowAlways, safeEmit)
			case env.Method != "" && !hasID:
				// Agent -> Client notification (e.g. session/update)
				if env.Method == "session/update" {
					handleACPSessionUpdate(env.Params, toolCache, safeEmit)
				}
			case hasID:
				// Response to our outgoing JSON-RPC call
				peer.resolveResponse(env.ID, env.Result, env.Error)
			}
		}
		tail := getStderrTail()
		if tail != "" {
			peer.failAll(fmt.Errorf("ACP 进程 %s 已退出: %s", binName, tail))
		} else {
			peer.failAll(fmt.Errorf("ACP 进程 %s 已关闭连接", binName))
		}
	}()

	defer func() {
		_ = stdin.Close()
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case <-done:
		case <-time.After(1500 * time.Millisecond):
			if cmd.Process != nil {
				_ = cmd.Process.Kill()
			}
			<-done
		}
		<-stdoutDone
		<-stderrDone
	}()

	// 1. initialize
	initCtx, initCancel := context.WithTimeout(ctx, 25*time.Second)
	initRaw, err := peer.call(initCtx, "initialize", map[string]any{
		"protocolVersion":    acpProtocolVersion,
		"clientCapabilities": map[string]any{},
		"clientInfo": map[string]any{
			"name":    "flowdeck",
			"title":   "FlowDeck",
			"version": "0.1.0",
		},
	})
	initCancel()
	if err != nil {
		return wrapACPError(binName, "initialize", err, getStderrTail())
	}
	var initRes acpInitializeResult
	_ = json.Unmarshal(initRaw, &initRes)

	// 2. session/load (when resuming) or session/new (with FlowDeck MCP servers translated to ACP format)
	mcpAll := buildACPMCPServers(req.MCPConfigPath, initRes.AgentCapabilities.MCPCapabilities, true)
	var sessRes acpNewSessionResult
	loadedExisting := false

	if resumeID := strings.TrimSpace(req.ResumeSessionID); resumeID != "" && initRes.AgentCapabilities.LoadSession {
		loadCtx, loadCancel := context.WithTimeout(ctx, 25*time.Second)
		_, loadErr := peer.call(loadCtx, "session/load", map[string]any{
			"sessionId":  resumeID,
			"cwd":        workDir,
			"mcpServers": mcpAll,
		})
		loadCancel()
		if loadErr == nil {
			sessRes.SessionID = resumeID
			loadedExisting = true
		}
	}

	if !loadedExisting {
		sessCtx, sessCancel := context.WithTimeout(ctx, 30*time.Second)
		sessRaw, err := peer.call(sessCtx, "session/new", map[string]any{
			"cwd":        workDir,
			"mcpServers": mcpAll,
		})
		sessCancel()
		if err != nil && hasHTTPorSSEMCP(mcpAll) {
			// Graceful retry with stdio-only MCP servers if this ACP agent rejected http/sse entries.
			mcpStdio := buildACPMCPServers(req.MCPConfigPath, initRes.AgentCapabilities.MCPCapabilities, false)
			sessCtx2, sessCancel2 := context.WithTimeout(ctx, 30*time.Second)
			sessRaw, err = peer.call(sessCtx2, "session/new", map[string]any{
				"cwd":        workDir,
				"mcpServers": mcpStdio,
			})
			sessCancel2()
		}
		if err != nil {
			return wrapACPError(binName, "session/new", err, getStderrTail())
		}
		if err := json.Unmarshal(sessRaw, &sessRes); err != nil || strings.TrimSpace(sessRes.SessionID) == "" {
			return fmt.Errorf("ACP %s session/new 未返回有效的 sessionId", binName)
		}
	}

	safeEmit(StreamEvent{
		Type:    "session_id",
		Content: strings.TrimSpace(sessRes.SessionID),
		Meta:    map[string]any{"provider": spec.ID, "resumed": loadedExisting},
	})

	// 3. Optional model selection if requested (best-effort) + report effective model
	if model := strings.TrimSpace(req.Model); model != "" {
		applyACPModelPreference(ctx, peer, sessRes, model)
		safeEmit(StreamEvent{Type: "model", Content: model, Meta: map[string]any{"provider": spec.ID}})
	} else {
		var observedModel string
		if sessRes.Models != nil && strings.TrimSpace(sessRes.Models.CurrentModelID) != "" {
			observedModel = strings.TrimSpace(sessRes.Models.CurrentModelID)
		} else {
			for _, opt := range sessRes.ConfigOptions {
				if opt.Category == "model" && strings.TrimSpace(opt.CurrentValue) != "" {
					observedModel = strings.TrimSpace(opt.CurrentValue)
					break
				}
			}
		}
		if observedModel != "" {
			safeEmit(StreamEvent{Type: "model", Content: observedModel, Meta: map[string]any{"provider": spec.ID}})
		}
	}

	// 4. session/prompt (with native ACP image blocks when supported + path fallback)
	promptBlocks := buildACPPromptBlocks(req, initRes.AgentCapabilities.PromptCapabilities != nil && initRes.AgentCapabilities.PromptCapabilities.Image)

	// Watch context cancellation to send polite session/cancel before killing.
	cancelDone := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = peer.notify("session/cancel", map[string]any{"sessionId": sessRes.SessionID})
		case <-cancelDone:
		}
	}()

	promptRaw, err := peer.call(ctx, "session/prompt", map[string]any{
		"sessionId": sessRes.SessionID,
		"prompt":    promptBlocks,
	})
	close(cancelDone)
	if err != nil {
		return wrapACPError(binName, "session/prompt", err, getStderrTail())
	}

	var promptRes acpPromptResult
	if json.Unmarshal(promptRaw, &promptRes) == nil && promptRes.Usage != nil {
		if promptRes.Usage.InputTokens > 0 || promptRes.Usage.OutputTokens > 0 {
			safeEmit(StreamEvent{
				Type: "usage",
				Meta: map[string]any{
					"promptTokens":     promptRes.Usage.InputTokens,
					"completionTokens": promptRes.Usage.OutputTokens,
				},
			})
		}
	}
	return nil
}

func (e *LocalCLIExecutor) resolveBinaryForSpec(spec AgentSpec) (binName string, resolvedPath string, err error) {
	if override, ok := e.BinaryOverrides[spec.ID]; ok && strings.TrimSpace(override) != "" {
		p, lookErr := exec.LookPath(override)
		if lookErr != nil {
			return override, "", fmt.Errorf("未找到自定义命令 %q: %w", override, lookErr)
		}
		return override, p, nil
	}
	if override, ok := e.BinaryOverrides[spec.Command]; ok && strings.TrimSpace(override) != "" {
		p, lookErr := exec.LookPath(override)
		if lookErr != nil {
			return override, "", fmt.Errorf("未找到自定义命令 %q: %w", override, lookErr)
		}
		return override, p, nil
	}
	matched, p, ok := ResolveSpecBinary(spec)
	if !ok {
		hint := ""
		if spec.InstallHint != "" {
			hint = fmt.Sprintf("（安装命令：%s）", spec.InstallHint)
		}
		return spec.Command, "", fmt.Errorf("未在本机 PATH 中找到 %s 命令 %q%s", spec.Name, spec.Command, hint)
	}
	return matched, p, nil
}

func buildACPArgs(spec AgentSpec, req ExecutionRequest) []string {
	args := make([]string, 0, len(spec.ACPArgs)+4)
	args = append(args, spec.ACPArgs...)
	switch spec.ID {
	case "gemini":
		if req.ReadOnly {
			args = append(args, "--approval-mode", "plan")
		} else {
			args = append(args, "--approval-mode", "default")
		}
		if m := strings.TrimSpace(req.Model); m != "" {
			args = append(args, "-m", m)
		}
	case "grok":
		if !req.ReadOnly {
			args = append(args, "--always-approve")
		}
	}
	return args
}

func resolveACPWorkDir(dir string) string {
	dir = strings.TrimSpace(dir)
	if dir != "" {
		if abs, err := filepath.Abs(dir); err == nil {
			if st, statErr := os.Stat(abs); statErr == nil && st.IsDir() {
				return abs
			}
		}
	}
	if wd, err := os.Getwd(); err == nil && wd != "" {
		return wd
	}
	return os.TempDir()
}

func applyACPModelPreference(ctx context.Context, peer *acpPeer, sessRes acpNewSessionResult, model string) {
	mCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for _, opt := range sessRes.ConfigOptions {
		if opt.Category == "model" && opt.ID != "" {
			_, _ = peer.call(mCtx, "session/set_config_option", map[string]any{
				"sessionId": sessRes.SessionID,
				"configId":  opt.ID,
				"value":     model,
			})
			return
		}
	}
	_, _ = peer.call(mCtx, "session/set_model", map[string]any{
		"sessionId": sessRes.SessionID,
		"modelId":   model,
	})
}

func wrapACPError(bin, stage string, err error, stderrTail string) error {
	if stderrTail != "" && !strings.Contains(err.Error(), stderrTail) {
		return fmt.Errorf("ACP %s (%s) 失败: %w (%s)", bin, stage, err, truncateText(stderrTail, 400))
	}
	return fmt.Errorf("ACP %s (%s) 失败: %w", bin, stage, err)
}

func buildACPPromptBlocks(req ExecutionRequest, supportsImage bool) []map[string]any {
	promptText := appendAttachmentsToPrompt(req.Prompt, req.Attachments)
	if strings.TrimSpace(req.SystemPrompt) != "" {
		promptText = req.SystemPrompt + "\n\n" + promptText
	}
	blocks := []map[string]any{
		{"type": "text", "text": promptText},
	}
	if !supportsImage || len(req.Attachments) == 0 {
		return blocks
	}
	for _, att := range req.Attachments {
		if !att.IsImage || strings.TrimSpace(att.Path) == "" {
			continue
		}
		data, err := os.ReadFile(att.Path)
		if err != nil || len(data) == 0 || len(data) > 6*1024*1024 {
			continue
		}
		blocks = append(blocks, map[string]any{
			"type":     "image",
			"mimeType": fallbackStr(att.Mime, "image/png"),
			"data":     base64.StdEncoding.EncodeToString(data),
		})
	}
	return blocks
}

// buildACPMCPServers converts FlowDeck's mcpServers JSON config file into ACP's McpServer[] format.
func buildACPMCPServers(mcpConfigPath string, caps *acpMCPCapabilities, allowRemote bool) []map[string]any {
	out := make([]map[string]any, 0)
	if strings.TrimSpace(mcpConfigPath) == "" {
		return out
	}
	raw, err := os.ReadFile(strings.TrimSpace(mcpConfigPath))
	if err != nil || len(raw) == 0 {
		return out
	}
	var cfg struct {
		MCPServers map[string]struct {
			Type    string            `json:"type"`
			Command string            `json:"command"`
			Args    []string          `json:"args"`
			Env     map[string]string `json:"env"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil || len(cfg.MCPServers) == 0 {
		return out
	}

	names := make([]string, 0, len(cfg.MCPServers))
	for name := range cfg.MCPServers {
		names = append(names, name)
	}
	sort.Strings(names)

	allowHTTP := allowRemote && (caps == nil || caps.HTTP)
	allowSSE := allowRemote && (caps == nil || caps.SSE)

	for _, name := range names {
		srv := cfg.MCPServers[name]
		if strings.TrimSpace(srv.URL) != "" {
			transport := strings.ToLower(strings.TrimSpace(srv.Type))
			if transport == "sse" {
				if !allowSSE {
					continue
				}
			} else {
				transport = "http"
				if !allowHTTP {
					continue
				}
			}
			out = append(out, map[string]any{
				"type":    transport,
				"name":    name,
				"url":     strings.TrimSpace(srv.URL),
				"headers": mapToACPKV(srv.Headers),
			})
			continue
		}
		if cmdStr := strings.TrimSpace(srv.Command); cmdStr != "" {
			// Resolve stdio MCP binary to absolute path as required by strict ACP agents.
			if !filepath.IsAbs(cmdStr) {
				if resolved, lookErr := exec.LookPath(cmdStr); lookErr == nil && resolved != "" {
					cmdStr = resolved
				}
			}
			args := srv.Args
			if args == nil {
				args = []string{}
			}
			out = append(out, map[string]any{
				"name":    name,
				"command": cmdStr,
				"args":    args,
				"env":     mapToACPKV(srv.Env),
			})
		}
	}
	return out
}

func hasHTTPorSSEMCP(servers []map[string]any) bool {
	for _, s := range servers {
		if t, ok := s["type"].(string); ok && (t == "http" || t == "sse") {
			return true
		}
	}
	return false
}

func mapToACPKV(m map[string]string) []acpKV {
	if len(m) == 0 {
		return []acpKV{}
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]acpKV, 0, len(keys))
	for _, k := range keys {
		out = append(out, acpKV{Name: k, Value: m[k]})
	}
	return out
}

// ==================== ACP Agent Request & Notification Handlers ====================

func handleACPAgentRequest(
	ctx context.Context,
	peer *acpPeer,
	rawID json.RawMessage,
	method string,
	params json.RawMessage,
	execReq ExecutionRequest,
	permMode PermissionMode,
	sessionAllowAlways *atomic.Bool,
	emit func(StreamEvent),
) {
	if method != "session/request_permission" {
		_ = peer.replyError(rawID, -32601, "Method not supported by FlowDeck ACP client: "+method)
		return
	}

	var req struct {
		ToolCall struct {
			ToolCallID string `json:"toolCallId"`
			Title      string `json:"title"`
			Name       string `json:"name"`
			Kind       string `json:"kind"`
		} `json:"toolCall"`
		Options []struct {
			OptionID string `json:"optionId"`
			Name     string `json:"name"`
			Kind     string `json:"kind"`
		} `json:"options"`
	}
	if err := json.Unmarshal(params, &req); err != nil {
		_ = peer.replyResult(rawID, map[string]any{
			"outcome": map[string]any{"outcome": "cancelled"},
		})
		return
	}

	label := fallbackStr(req.ToolCall.Title, fallbackStr(req.ToolCall.Name, req.ToolCall.Kind))
	isSafeRead := isReadOnlySafeACPTool(req.ToolCall.Kind, req.ToolCall.Name)

	var chosenID string
	switch {
	case permMode == PermissionTurbo || sessionAllowAlways.Load():
		chosenID = pickPermissionOption(req.Options, []string{"allow_always", "allow_once"})
		if chosenID == "" && len(req.Options) > 0 {
			chosenID = req.Options[0].OptionID
		}
	case permMode == PermissionAuto || isSafeRead:
		chosenID = pickPermissionOption(req.Options, []string{"allow_once", "allow_always"})
		if chosenID == "" && len(req.Options) > 0 {
			chosenID = req.Options[0].OptionID
		}
	case permMode == PermissionReview && execReq.InteractiveApproval:
		// Pause and prompt the user in the live chat UI to click Approve / Turbo / Deny!
		dec := GlobalPermissionBroker().Request(ctx, PendingPermission{
			RunUID:   execReq.RunUID,
			ToolName: fallbackStr(req.ToolCall.Name, req.ToolCall.Kind),
			ToolKind: req.ToolCall.Kind,
			Title:    label,
			Summary:  fmt.Sprintf("Agent 请求执行「%s」，请确认是否放行", label),
		}, func(p PendingPermission) {
			emit(StreamEvent{
				Type:    "permission_request",
				Content: p.Title,
				Meta: map[string]any{
					"id":       p.ID,
					"toolName": p.ToolName,
					"toolKind": p.ToolKind,
					"title":    p.Title,
					"summary":  p.Summary,
				},
			})
		})
		emit(StreamEvent{
			Type:    "permission_resolved",
			Content: string(dec),
			Meta:    map[string]any{"decision": string(dec), "title": label},
		})
		switch dec {
		case DecisionAllowAlways:
			sessionAllowAlways.Store(true)
			chosenID = pickPermissionOption(req.Options, []string{"allow_always", "allow_once"})
			if chosenID == "" && len(req.Options) > 0 {
				chosenID = req.Options[0].OptionID
			}
		case DecisionAllowOnce:
			chosenID = pickPermissionOption(req.Options, []string{"allow_once", "allow_always"})
			if chosenID == "" && len(req.Options) > 0 {
				chosenID = req.Options[0].OptionID
			}
		default:
			chosenID = pickPermissionOption(req.Options, []string{"reject_once", "reject_always"})
		}
	default:
		// Non-interactive read-only guard (e.g. read-only pipeline stage)
		chosenID = pickPermissionOption(req.Options, []string{"reject_once", "reject_always"})
		emit(StreamEvent{
			Type:    "permission_denied",
			Content: fmt.Sprintf("只读保护已拦截写操作请求: %s", label),
			Meta:    map[string]any{"toolName": req.ToolCall.Name, "title": label},
		})
		emit(StreamEvent{
			Type:    "thinking",
			Content: fmt.Sprintf("[只读保护] 已拦截写操作请求: %s", label),
		})
	}

	if chosenID != "" {
		_ = peer.replyResult(rawID, map[string]any{
			"outcome": map[string]any{
				"outcome":  "selected",
				"optionId": chosenID,
			},
		})
		return
	}
	_ = peer.replyResult(rawID, map[string]any{
		"outcome": map[string]any{"outcome": "cancelled"},
	})
}

func isReadOnlySafeACPTool(kind, name string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "read", "search", "think", "fetch":
		return true
	case "edit", "delete", "move", "execute":
		return false
	}
	low := strings.ToLower(strings.TrimSpace(name))
	for _, safe := range []string{"read", "list", "glob", "grep", "search", "find", "view", "fetch"} {
		if strings.Contains(low, safe) {
			return true
		}
	}
	return false
}

func pickPermissionOption(options []struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}, preferredKinds []string) string {
	for _, want := range preferredKinds {
		for _, opt := range options {
			if strings.EqualFold(opt.Kind, want) && opt.OptionID != "" {
				return opt.OptionID
			}
		}
	}
	return ""
}

type acpToolMeta struct {
	Kind      string
	Server    string
	Tool      string
	RawName   string
	Summary   string
}

type acpToolTracker struct {
	mu    sync.Mutex
	tools map[string]acpToolMeta
}

func newACPToolTracker() *acpToolTracker {
	return &acpToolTracker{tools: make(map[string]acpToolMeta)}
}

func (t *acpToolTracker) remember(id string, meta acpToolMeta) acpToolMeta {
	t.mu.Lock()
	defer t.mu.Unlock()
	prev := t.tools[id]
	if meta.Kind == "" {
		meta.Kind = prev.Kind
	}
	if meta.Server == "" {
		meta.Server = prev.Server
	}
	if meta.Tool == "" {
		meta.Tool = prev.Tool
	}
	if meta.RawName == "" {
		meta.RawName = prev.RawName
	}
	if meta.Summary == "" {
		meta.Summary = prev.Summary
	}
	if meta.Kind == "" {
		meta.Kind = "tool"
	}
	if meta.Tool == "" {
		meta.Tool = "tool"
	}
	t.tools[id] = meta
	return meta
}

func handleACPSessionUpdate(params json.RawMessage, tracker *acpToolTracker, emit func(StreamEvent)) {
	var envelope struct {
		SessionID string `json:"sessionId"`
		Update    struct {
			SessionUpdate string `json:"sessionUpdate"`
			Content       json.RawMessage `json:"content"`
			ToolCallID    string `json:"toolCallId"`
			Title         string `json:"title"`
			Name          string `json:"name"`
			Kind          string `json:"kind"`
			Status        string `json:"status"`
			RawInput      any    `json:"rawInput"`
			RawOutput     any    `json:"rawOutput"`
			Used          int    `json:"used"`
		} `json:"update"`
	}
	if err := json.Unmarshal(params, &envelope); err != nil {
		return
	}
	u := envelope.Update
	switch u.SessionUpdate {
	case "agent_thought_chunk":
		if text := extractACPContentBlockText(u.Content); text != "" {
			emit(StreamEvent{Type: "thinking", Content: text})
		}
	case "agent_message_chunk":
		if text := extractACPContentBlockText(u.Content); text != "" {
			emit(StreamEvent{Type: "text", Content: text})
		}
	case "tool_call", "tool_call_update":
		id := strings.TrimSpace(u.ToolCallID)
		if id == "" {
			id = fallbackStr(u.Name, u.Title)
		}
		rawName := fallbackStr(strings.TrimSpace(u.Name), strings.TrimSpace(u.Title))
		kind, server, shortName := classifyACPTool(rawName, u.Kind)
		summary := summarizeACPToolInput(u.RawInput, u.Title)
		meta := tracker.remember(id, acpToolMeta{
			Kind:    kind,
			Server:  server,
			Tool:    shortName,
			RawName: rawName,
			Summary: summary,
		})
		status := normalizeACPStatus(u.Status)
		emit(StreamEvent{
			Type:    "tool_call",
			Content: formatToolStartLabel(meta.Kind, meta.Server, meta.Tool),
			Meta: map[string]any{
				"id":      id,
				"kind":    meta.Kind,
				"server":  meta.Server,
				"tool":    meta.Tool,
				"raw":     meta.RawName,
				"summary": meta.Summary,
				"status":  status,
			},
		})
		if status == "done" || status == "error" {
			preview := extractACPToolOutputPreview(u.Content, u.RawOutput)
			if preview != "" || status == "error" {
				emit(StreamEvent{
					Type:    "tool_result",
					Content: preview,
					Meta: map[string]any{
						"id":      id,
						"status":  status,
						"isError": status == "error",
					},
				})
			}
		}
	}
}

func extractACPContentBlockText(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var block struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &block) == nil && block.Text != "" {
		return block.Text
	}
	return ""
}

func extractACPToolOutputPreview(contentRaw json.RawMessage, rawOutput any) string {
	if len(contentRaw) > 0 {
		var items []struct {
			Type    string `json:"type"`
			Path    string `json:"path"`
			Content *struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		}
		if json.Unmarshal(contentRaw, &items) == nil && len(items) > 0 {
			var parts []string
			for _, it := range items {
				if it.Content != nil && strings.TrimSpace(it.Content.Text) != "" {
					parts = append(parts, strings.TrimSpace(it.Content.Text))
				} else if it.Type == "diff" && it.Path != "" {
					parts = append(parts, "Updated "+it.Path)
				}
			}
			if len(parts) > 0 {
				return truncateText(strings.Join(parts, "\n"), 360)
			}
		}
	}
	if rawOutput != nil {
		if s, ok := rawOutput.(string); ok {
			return truncateText(strings.TrimSpace(s), 360)
		}
		return truncateText(summarizeAny(rawOutput), 360)
	}
	return ""
}

func classifyACPTool(rawName, acpKind string) (kind, server, shortName string) {
	if strings.HasPrefix(rawName, "mcp__") {
		return classifyToolName(rawName)
	}
	// Some ACP agents format MCP tool names as "<server>/<tool>" or "<server>:<tool>"
	if strings.Contains(rawName, "/") && !strings.HasPrefix(rawName, "/") && !strings.Contains(rawName, " ") {
		parts := strings.SplitN(rawName, "/", 2)
		if parts[0] != "" && parts[1] != "" {
			return "mcp", parts[0], parts[1]
		}
	}
	label := rawName
	if label == "" {
		label = fallbackStr(acpKind, "tool")
	}
	return "tool", "", label
}

func summarizeACPToolInput(rawInput any, title string) string {
	if m, ok := rawInput.(map[string]any); ok {
		if s := summarizeToolInput(m); s != "" {
			return s
		}
	} else if rawInput != nil {
		if s := summarizeAny(rawInput); s != "" {
			return s
		}
	}
	if t := strings.TrimSpace(title); t != "" {
		return truncateText(t, 140)
	}
	return ""
}

func normalizeACPStatus(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "completed", "done", "succeeded":
		return "done"
	case "failed", "error", "cancelled", "rejected":
		return "error"
	default:
		return "running"
	}
}
