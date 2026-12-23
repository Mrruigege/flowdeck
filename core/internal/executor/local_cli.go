package executor

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

// LocalCLIExecutor invokes locally installed AI CLIs (claude, codex, gemini, or custom binaries)
// inside the isolated Git Worktree and streams their stdout/stderr into StreamEvents.
type LocalCLIExecutor struct {
	// BinaryOverrides allows tests or users to remap a provider binary name (e.g. "claude" -> stub script).
	BinaryOverrides map[string]string
}

func NewLocalCLIExecutor() *LocalCLIExecutor {
	return &LocalCLIExecutor{
		BinaryOverrides: make(map[string]string),
	}
}

func (e *LocalCLIExecutor) Kind() domain.ExecutorKind {
	return domain.ExecutorLocalCLI
}

func (e *LocalCLIExecutor) Execute(ctx context.Context, req ExecutionRequest, emit func(StreamEvent)) error {
	EnsureShellPATH()
	provider := strings.ToLower(strings.TrimSpace(req.Provider))
	if provider == "" {
		provider = "claude"
	}

	if spec, ok := LookupAgentSpec(provider); ok {
		if spec.Protocol == ProtocolACP {
			return e.executeACP(ctx, spec, req, emit)
		}
		provider = spec.ID
	}

	binName, args := e.buildCommand(provider, req)
	resolvedBin, err := exec.LookPath(binName)
	if err != nil {
		if spec, ok := LookupAgentSpec(provider); ok && spec.InstallHint != "" {
			return fmt.Errorf("未在本机 PATH 中找到 %s 命令 %q（安装命令：%s）: %w", spec.Name, binName, spec.InstallHint, err)
		}
		return fmt.Errorf("未在本机 PATH 中找到命令 %q（请先安装 %s 或检查环境变量）: %w", binName, provider, err)
	}

	emit(StreamEvent{
		Type:    "tool_call",
		Content: fmt.Sprintf("启动本机 CLI: %s (WorkDir=%s)", binName, fallbackStr(req.WorkDir, ".")),
		Meta:    map[string]any{"internal": true, "provider": provider, "binary": resolvedBin, "workDir": req.WorkDir},
	})

	cmd := exec.CommandContext(ctx, resolvedBin, args...)
	configureCancelableProcess(cmd)
	if strings.TrimSpace(req.WorkDir) != "" {
		cmd.Dir = req.WorkDir
	}
	cmd.Env = cleanChildEnv(os.Environ())
	for k, v := range req.Env {
		cmd.Env = append(cmd.Env, fmt.Sprintf("%s=%s", k, v))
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
		return fmt.Errorf("start local CLI %s: %w", binName, err)
	}

	var wg sync.WaitGroup
	var mu sync.Mutex
	safeEmit := func(ev StreamEvent) {
		mu.Lock()
		defer mu.Unlock()
		emit(ev)
	}

	claudeParser := newClaudeStreamParser()
	if provider == "codex" {
		if cfgModel := strings.TrimSpace(req.Model); cfgModel != "" {
			safeEmit(StreamEvent{Type: "model", Content: cfgModel, Meta: map[string]any{"provider": "codex"}})
		} else if detected := DetectCodexConfigModel(); detected != "" {
			safeEmit(StreamEvent{Type: "model", Content: detected, Meta: map[string]any{"provider": "codex"}})
		}
	}

	wg.Add(2)
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			line := sc.Text()
			if provider == "claude" {
				if claudeParser.parseLine(line, safeEmit) {
					continue
				}
			}
			if provider == "codex" {
				if parseCodexStreamLine(line, safeEmit) {
					continue
				}
			}
			if line != "" {
				safeEmit(StreamEvent{Type: "text", Content: line + "\n"})
			}
		}
	}()

	var stderrBuf strings.Builder
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 0, 32*1024), 1024*1024)
		for sc.Scan() {
			line := sc.Text()
			if line != "" {
				stderrBuf.WriteString(line)
				stderrBuf.WriteByte('\n')
				safeEmit(StreamEvent{Type: "thinking", Content: "[stderr] " + line})
			}
		}
	}()

	wg.Wait()
	if err := cmd.Wait(); err != nil {
		detail := strings.TrimSpace(stderrBuf.String())
		if detail != "" {
			return fmt.Errorf("local CLI %s exited with error: %w (%s)", binName, err, detail)
		}
		return fmt.Errorf("local CLI %s exited with error: %w", binName, err)
	}
	return nil
}

func (e *LocalCLIExecutor) buildCommand(provider string, req ExecutionRequest) (string, []string) {
	bin := provider
	if override, ok := e.BinaryOverrides[provider]; ok && override != "" {
		bin = override
	}

	promptWithAtt := appendAttachmentsToPrompt(req.Prompt, req.Attachments)
	fullPrompt := promptWithAtt
	if strings.TrimSpace(req.SystemPrompt) != "" {
		fullPrompt = req.SystemPrompt + "\n\n" + promptWithAtt
	}

	permMode := NormalizePermissionMode(string(req.PermissionMode), req.ReadOnly)

	switch provider {
	case "claude":
		args := []string{"-p", promptWithAtt, "--output-format", "stream-json", "--verbose", "--include-partial-messages"}
		if resumeID := strings.TrimSpace(req.ResumeSessionID); resumeID != "" {
			args = append(args, "--resume", resumeID)
		}
		if strings.TrimSpace(req.SystemPrompt) != "" {
			args = append(args, "--append-system-prompt", strings.TrimSpace(req.SystemPrompt))
		}
		switch permMode {
		case PermissionReview:
			args = append(args, "--permission-mode", "plan")
		case PermissionTurbo:
			args = append(args, "--dangerously-skip-permissions")
		default:
			// Auto mode: allow workspace edits/bash/MCP cleanly without blocking non-interactive `-p` mode.
			args = append(args, "--permission-mode", "bypassPermissions")
		}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "--model", req.Model)
		}
		if strings.TrimSpace(req.MCPConfigPath) != "" {
			args = append(args, "--mcp-config", req.MCPConfigPath)
			if allowed := extractMCPAllowedTools(req.MCPConfigPath); len(allowed) > 0 {
				args = append(args, "--allowedTools", strings.Join(allowed, ","))
			}
		}
		return bin, args
	case "codex":
		codexMCPArgs := extractCodexMCPConfigArgs(req.MCPConfigPath)
		if resumeID := strings.TrimSpace(req.ResumeSessionID); resumeID != "" && permMode != PermissionReview {
			args := []string{"exec", "resume", "--json"}
			if permMode == PermissionTurbo {
				args = append(args, "--dangerously-bypass-approvals-and-sandbox")
			} else {
				args = append(args, "--trust")
			}
			if !isGitDir(req.WorkDir) {
				args = append(args, "--skip-git-repo-check")
			}
			args = append(args, codexMCPArgs...)
			args = append(args, resumeID, promptWithAtt)
			return bin, args
		}
		args := []string{"exec", "--json"}
		switch permMode {
		case PermissionReview:
			args = append(args, "-s", "read-only")
		case PermissionTurbo:
			args = append(args, "--dangerously-bypass-approvals-and-sandbox")
		default:
			// Auto mode: always grant workspace-write + trust even if no explicit project directory was bound.
			args = append(args, "-s", "workspace-write", "--trust")
		}
		if !isGitDir(req.WorkDir) {
			args = append(args, "--skip-git-repo-check")
		}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "-m", req.Model)
		}
		args = append(args, codexMCPArgs...)
		args = append(args, fullPrompt)
		return bin, args
	case "gemini":
		args := []string{"-p", fullPrompt}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "-m", req.Model)
		}
		return bin, args
	case "aider":
		args := []string{"--message", fullPrompt, "--yes-always", "--no-auto-commits"}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "--model", req.Model)
		}
		return bin, args
	case "amp":
		args := []string{"-x", fullPrompt}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "--model", req.Model)
		}
		return bin, args
	case "trae", "traecli":
		if _, ok := e.BinaryOverrides[provider]; !ok {
			bin = "traecli"
		}
		return bin, []string{"--", fullPrompt}
	case "pi":
		args := []string{"-p", fullPrompt}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "--model", req.Model)
		}
		return bin, args
	default:
		return bin, []string{fullPrompt}
	}
}

func cleanChildEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range env {
		if strings.HasPrefix(kv, "CLAUDECODE=") || strings.HasPrefix(kv, "CLAUDE_CODE_ENTRYPOINT=") {
			continue
		}
		out = append(out, kv)
	}
	return out
}

func isGitDir(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	_, err := os.Stat(dir + "/.git")
	return err == nil
}

// extractMCPAllowedTools reads the Bot's temporary mcpServers JSON file and returns
// Claude CLI `--allowedTools` patterns (e.g. `ToolSearch`, `mcp__flowdeck-jenkins__*`)
// so MCP servers explicitly mounted on the Bot can be invoked in non-interactive `-p` mode
// without being blocked by interactive permission prompts.
func extractMCPAllowedTools(mcpConfigPath string) []string {
	raw, err := os.ReadFile(strings.TrimSpace(mcpConfigPath))
	if err != nil || len(raw) == 0 {
		return nil
	}
	var cfg struct {
		MCPServers map[string]any `json:"mcpServers"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil || len(cfg.MCPServers) == 0 {
		return nil
	}
	names := make([]string, 0, len(cfg.MCPServers))
	for name := range cfg.MCPServers {
		name = strings.TrimSpace(name)
		if name != "" {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return nil
	}
	sort.Strings(names)
	patterns := make([]string, 0, len(names)+1)
	patterns = append(patterns, "ToolSearch")
	for _, name := range names {
		patterns = append(patterns, fmt.Sprintf("mcp__%s__*", name))
	}
	return patterns
}

func formatTOMLString(s string) string {
	b, err := json.Marshal(s)
	if err != nil {
		return `""`
	}
	return string(b)
}

func formatTOMLKey(k string) string {
	k = strings.TrimSpace(k)
	if k == "" {
		return `""`
	}
	bare := true
	for _, r := range k {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-') {
			bare = false
			break
		}
	}
	if bare {
		return k
	}
	return formatTOMLString(k)
}

func formatTOMLInlineTable(m map[string]string) string {
	if len(m) == 0 {
		return "{}"
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		if strings.TrimSpace(k) != "" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%s", formatTOMLKey(k), formatTOMLString(m[k])))
	}
	return "{" + strings.Join(parts, ",") + "}"
}

func sanitizeCodexMCPKey(name string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(name) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-':
			b.WriteRune(r)
		case r == ' ' || r == '.' || r == '/' || r == ':':
			b.WriteRune('_')
		}
	}
	key := strings.Trim(b.String(), "_-")
	if key == "" {
		return "flowdeck_mcp"
	}
	return key
}

// extractCodexMCPConfigArgs converts FlowDeck's temporary mcpServers JSON file into
// Codex CLI `-c mcp_servers.<key>.*=...` TOML config overrides so both stdio and
// Streamable HTTP / SSE MCP servers mounted on a Codex Bot work seamlessly.
func extractCodexMCPConfigArgs(mcpConfigPath string) []string {
	raw, err := os.ReadFile(strings.TrimSpace(mcpConfigPath))
	if err != nil || len(raw) == 0 {
		return nil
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
		return nil
	}
	names := make([]string, 0, len(cfg.MCPServers))
	for name := range cfg.MCPServers {
		names = append(names, name)
	}
	sort.Strings(names)

	out := make([]string, 0, len(names)*4)
	for _, name := range names {
		srv := cfg.MCPServers[name]
		key := sanitizeCodexMCPKey(name)
		prefix := "mcp_servers." + key
		if u := strings.TrimSpace(srv.URL); u != "" {
			out = append(out, "-c", prefix+".url="+formatTOMLString(u))
			if len(srv.Headers) > 0 {
				out = append(out, "-c", prefix+".http_headers="+formatTOMLInlineTable(srv.Headers))
			}
			out = append(out, "-c", prefix+".enabled=true")
			continue
		}
		if cmd := strings.TrimSpace(srv.Command); cmd != "" {
			out = append(out, "-c", prefix+".command="+formatTOMLString(cmd))
			if len(srv.Args) > 0 {
				argParts := make([]string, 0, len(srv.Args))
				for _, a := range srv.Args {
					argParts = append(argParts, formatTOMLString(a))
				}
				out = append(out, "-c", prefix+".args=["+strings.Join(argParts, ",")+"]")
			} else {
				out = append(out, "-c", prefix+".args=[]")
			}
			if len(srv.Env) > 0 {
				out = append(out, "-c", prefix+".env="+formatTOMLInlineTable(srv.Env))
			}
			out = append(out, "-c", prefix+".enabled=true")
		}
	}
	return out
}

// ==================== Claude Code stream-json + partial-messages Parser ====================

type claudeStreamParser struct {
	streamedMsgIDs      map[string]bool
	streamedThinkingIDs map[string]bool
	seenToolIDs         map[string]bool
	emittedSessionID    bool
	emittedModel        string
}

func newClaudeStreamParser() *claudeStreamParser {
	return &claudeStreamParser{
		streamedMsgIDs:      make(map[string]bool),
		streamedThinkingIDs: make(map[string]bool),
		seenToolIDs:         make(map[string]bool),
	}
}

func (p *claudeStreamParser) parseLine(line string, emit func(StreamEvent)) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "{") {
		return false
	}
	var envelope struct {
		Type         string                     `json:"type"`
		Subtype      string                     `json:"subtype"`
		SessionID    string                     `json:"session_id"`
		Model        string                     `json:"model"`
		Result       string                     `json:"result"`
		ToolName     string                     `json:"tool_name"`
		APIMessageID string                     `json:"api_message_id"`
		Message      json.RawMessage            `json:"message"`
		Event        json.RawMessage            `json:"event"`
		ModelUsage   map[string]json.RawMessage `json:"modelUsage"`
		Usage        *struct {
			InputTokens              int `json:"input_tokens"`
			CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
			CacheReadInputTokens     int `json:"cache_read_input_tokens"`
			OutputTokens             int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal([]byte(trimmed), &envelope); err != nil || envelope.Type == "" {
		return false
	}
	emitModel := func(m string) {
		m = strings.TrimSpace(m)
		if m == "" || m == p.emittedModel {
			return
		}
		p.emittedModel = m
		emit(StreamEvent{
			Type:    "model",
			Content: m,
			Meta:    map[string]any{"provider": "claude"},
		})
	}
	if envelope.Model != "" {
		emitModel(envelope.Model)
	}
	if !p.emittedSessionID && strings.TrimSpace(envelope.SessionID) != "" {
		p.emittedSessionID = true
		emit(StreamEvent{
			Type:    "session_id",
			Content: strings.TrimSpace(envelope.SessionID),
			Meta:    map[string]any{"provider": "claude"},
		})
	}

	switch envelope.Type {
	case "stream_event":
		var ev struct {
			Type         string `json:"type"`
			ContentBlock *struct {
				Type string `json:"type"`
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"content_block"`
			Delta *struct {
				Type     string `json:"type"`
				Text     string `json:"text"`
				Thinking string `json:"thinking"`
			} `json:"delta"`
		}
		if len(envelope.Event) == 0 || json.Unmarshal(envelope.Event, &ev) != nil {
			return true
		}
		switch ev.Type {
		case "content_block_start":
			if ev.ContentBlock != nil && ev.ContentBlock.Type == "tool_use" && ev.ContentBlock.Name != "" {
				kind, server, shortName := classifyToolName(ev.ContentBlock.Name)
				if ev.ContentBlock.ID != "" {
					p.seenToolIDs[ev.ContentBlock.ID] = true
				}
				emit(StreamEvent{
					Type:    "tool_call",
					Content: formatToolStartLabel(kind, server, shortName),
					Meta: map[string]any{
						"id":     ev.ContentBlock.ID,
						"kind":   kind,
						"server": server,
						"tool":   shortName,
						"raw":    ev.ContentBlock.Name,
						"status": "running",
					},
				})
			}
		case "content_block_delta":
			if ev.Delta != nil {
				if ev.Delta.Type == "text_delta" && ev.Delta.Text != "" {
					if envelope.APIMessageID != "" {
						p.streamedMsgIDs[envelope.APIMessageID] = true
					}
					emit(StreamEvent{Type: "text", Content: ev.Delta.Text})
				} else if ev.Delta.Type == "thinking_delta" && ev.Delta.Thinking != "" {
					if envelope.APIMessageID != "" {
						p.streamedThinkingIDs[envelope.APIMessageID] = true
					}
					emit(StreamEvent{Type: "thinking", Content: ev.Delta.Thinking})
				}
			}
		}
		return true

	case "assistant":
		var msg struct {
			ID      string `json:"id"`
			Model   string `json:"model"`
			Content []struct {
				Type     string         `json:"type"`
				ID       string         `json:"id"`
				Text     string         `json:"text"`
				Thinking string         `json:"thinking"`
				Name     string         `json:"name"`
				Input    map[string]any `json:"input"`
			} `json:"content"`
			Usage *struct {
				InputTokens              int `json:"input_tokens"`
				CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
				CacheReadInputTokens     int `json:"cache_read_input_tokens"`
				OutputTokens             int `json:"output_tokens"`
			} `json:"usage"`
		}
		if len(envelope.Message) > 0 && json.Unmarshal(envelope.Message, &msg) == nil {
			if msg.Model != "" {
				emitModel(msg.Model)
			}
			alreadyStreamed := msg.ID != "" && p.streamedMsgIDs[msg.ID]
			alreadyStreamedThinking := msg.ID != "" && p.streamedThinkingIDs[msg.ID]
			for _, block := range msg.Content {
				switch block.Type {
				case "thinking":
					if !alreadyStreamedThinking && block.Thinking != "" {
						emit(StreamEvent{Type: "thinking", Content: block.Thinking})
					}
				case "tool_use":
					kind, server, shortName := classifyToolName(block.Name)
					summary := summarizeToolInput(block.Input)
					emit(StreamEvent{
						Type:    "tool_call",
						Content: formatToolStartLabel(kind, server, shortName),
						Meta: map[string]any{
							"id":      block.ID,
							"kind":    kind,
							"server":  server,
							"tool":    shortName,
							"raw":     block.Name,
							"summary": summary,
							"status":  "running",
						},
					})
				case "text":
					if !alreadyStreamed && block.Text != "" {
						emit(StreamEvent{Type: "text", Content: block.Text})
					}
				}
			}
			if msg.Usage != nil {
				totalIn := msg.Usage.InputTokens + msg.Usage.CacheCreationInputTokens + msg.Usage.CacheReadInputTokens
				if totalIn > 0 || msg.Usage.OutputTokens > 0 {
					emit(StreamEvent{
						Type: "usage",
						Meta: map[string]any{
							"promptTokens":     totalIn,
							"completionTokens": msg.Usage.OutputTokens,
						},
					})
				}
			}
		}
		return true

	case "user":
		// Claude Code emits tool_result blocks inside "user" events when a tool finishes.
		var msg struct {
			Content []struct {
				Type      string          `json:"type"`
				ToolUseID string          `json:"tool_use_id"`
				IsError   bool            `json:"is_error"`
				Content   json.RawMessage `json:"content"`
			} `json:"content"`
		}
		if len(envelope.Message) > 0 && json.Unmarshal(envelope.Message, &msg) == nil {
			for _, block := range msg.Content {
				if block.Type == "tool_result" && block.ToolUseID != "" {
					preview := extractToolResultPreview(block.Content)
					status := "done"
					if block.IsError {
						status = "error"
					}
					emit(StreamEvent{
						Type:    "tool_result",
						Content: preview,
						Meta: map[string]any{
							"id":      block.ToolUseID,
							"status":  status,
							"isError": block.IsError,
						},
					})
				}
			}
		}
		return true

	case "result":
		for modelKey := range envelope.ModelUsage {
			emitModel(modelKey)
			break
		}
		if envelope.Usage != nil {
			totalIn := envelope.Usage.InputTokens + envelope.Usage.CacheCreationInputTokens + envelope.Usage.CacheReadInputTokens
			if totalIn > 0 || envelope.Usage.OutputTokens > 0 {
				emit(StreamEvent{
					Type: "usage",
					Meta: map[string]any{
						"promptTokens":     totalIn,
						"completionTokens": envelope.Usage.OutputTokens,
					},
				})
			}
		}
		return true

	case "system":
		if envelope.Subtype == "permission_denied" {
			var reason string
			_ = json.Unmarshal(envelope.Message, &reason)
			emit(StreamEvent{
				Type:    "permission_denied",
				Content: fallbackStr(strings.TrimSpace(reason), "操作被权限策略拦截"),
				Meta: map[string]any{
					"toolName": envelope.ToolName,
					"reason":   reason,
				},
			})
			emit(StreamEvent{
				Type:    "thinking",
				Content: fmt.Sprintf("[权限提示 %s] %s", envelope.ToolName, reason),
			})
			return true
		}
		return true

	default:
		return true
	}
}

// Keep package-level parseClaudeStreamLine for existing unit tests compatibility.
func parseClaudeStreamLine(line string, emit func(StreamEvent)) bool {
	return newClaudeStreamParser().parseLine(line, emit)
}

// ==================== Codex CLI --json JSONL Parser ====================

func parseCodexStreamLine(line string, emit func(StreamEvent)) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "{") {
		return false
	}
	var ev struct {
		Type     string `json:"type"`
		ThreadID string `json:"thread_id"`
		Model    string `json:"model"`
		Item     *struct {
			ID               string `json:"id"`
			Type             string `json:"type"`
			Text             string `json:"text"`
			Command          string `json:"command"`
			AggregatedOutput string `json:"aggregated_output"`
			ExitCode         *int   `json:"exit_code"`
			Server           string `json:"server"`
			Tool             string `json:"tool"`
			Arguments        any    `json:"arguments"`
			Message          string `json:"message"`
			Status           string `json:"status"`
			Changes          []struct {
				Path string `json:"path"`
				Kind string `json:"kind"`
			} `json:"changes"`
		} `json:"item"`
		Usage *struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal([]byte(trimmed), &ev); err != nil || ev.Type == "" {
		return false
	}
	if strings.TrimSpace(ev.Model) != "" {
		emit(StreamEvent{
			Type:    "model",
			Content: strings.TrimSpace(ev.Model),
			Meta:    map[string]any{"provider": "codex"},
		})
	}

	switch ev.Type {
	case "item.started":
		if ev.Item == nil {
			return true
		}
		switch ev.Item.Type {
		case "command_execution":
			emit(StreamEvent{
				Type:    "tool_call",
				Content: "执行命令: " + truncateText(ev.Item.Command, 120),
				Meta: map[string]any{
					"id":      ev.Item.ID,
					"kind":    "tool",
					"tool":    "Bash",
					"summary": truncateText(ev.Item.Command, 140),
					"status":  "running",
				},
			})
		case "mcp_tool_call":
			emit(StreamEvent{
				Type:    "tool_call",
				Content: fmt.Sprintf("MCP %s / %s", ev.Item.Server, ev.Item.Tool),
				Meta: map[string]any{
					"id":      ev.Item.ID,
					"kind":    "mcp",
					"server":  ev.Item.Server,
					"tool":    ev.Item.Tool,
					"summary": summarizeAny(ev.Item.Arguments),
					"status":  "running",
				},
			})
		}
		return true

	case "item.completed":
		if ev.Item == nil {
			return true
		}
		switch ev.Item.Type {
		case "reasoning":
			if strings.TrimSpace(ev.Item.Text) != "" {
				emit(StreamEvent{Type: "thinking", Content: ev.Item.Text})
			}
		case "agent_message":
			if strings.TrimSpace(ev.Item.Text) != "" {
				emit(StreamEvent{Type: "text", Content: ev.Item.Text})
			}
		case "command_execution":
			status := "done"
			if ev.Item.ExitCode != nil && *ev.Item.ExitCode != 0 {
				status = "error"
			}
			emit(StreamEvent{
				Type:    "tool_call",
				Content: "执行命令: " + truncateText(ev.Item.Command, 120),
				Meta: map[string]any{
					"id":      ev.Item.ID,
					"kind":    "tool",
					"tool":    "Bash",
					"summary": truncateText(ev.Item.Command, 140),
					"status":  status,
				},
			})
			if strings.TrimSpace(ev.Item.AggregatedOutput) != "" {
				emit(StreamEvent{
					Type:    "tool_result",
					Content: truncateText(strings.TrimSpace(ev.Item.AggregatedOutput), 360),
					Meta:    map[string]any{"id": ev.Item.ID, "status": status, "isError": status == "error"},
				})
			}
		case "mcp_tool_call":
			status := "done"
			if ev.Item.Status == "failed" || ev.Item.Status == "error" {
				status = "error"
			}
			emit(StreamEvent{
				Type:    "tool_call",
				Content: fmt.Sprintf("MCP %s / %s", ev.Item.Server, ev.Item.Tool),
				Meta: map[string]any{
					"id":      ev.Item.ID,
					"kind":    "mcp",
					"server":  ev.Item.Server,
					"tool":    ev.Item.Tool,
					"summary": summarizeAny(ev.Item.Arguments),
					"status":  status,
				},
			})
		case "file_change":
			var paths []string
			for _, ch := range ev.Item.Changes {
				paths = append(paths, ch.Path)
			}
			emit(StreamEvent{
				Type:    "tool_call",
				Content: "修改文件: " + strings.Join(paths, ", "),
				Meta: map[string]any{
					"id":      ev.Item.ID,
					"kind":    "tool",
					"tool":    "Edit",
					"summary": truncateText(strings.Join(paths, ", "), 140),
					"status":  "done",
				},
			})
		case "error":
			// Ignore benign codex config deprecation warnings instead of leaking into AI text
			if strings.Contains(ev.Item.Message, "ignoring") {
				return true
			}
			if strings.TrimSpace(ev.Item.Message) != "" {
				emit(StreamEvent{Type: "thinking", Content: "[codex] " + ev.Item.Message})
			}
		}
		return true

	case "turn.completed":
		if ev.Usage != nil && (ev.Usage.InputTokens > 0 || ev.Usage.OutputTokens > 0) {
			emit(StreamEvent{
				Type: "usage",
				Meta: map[string]any{
					"promptTokens":     ev.Usage.InputTokens,
					"completionTokens": ev.Usage.OutputTokens,
				},
			})
		}
		return true

	case "thread.started":
		if strings.TrimSpace(ev.ThreadID) != "" {
			emit(StreamEvent{
				Type:    "session_id",
				Content: strings.TrimSpace(ev.ThreadID),
				Meta:    map[string]any{"provider": "codex"},
			})
		}
		return true

	case "turn.started", "item.updated":
		return true

	default:
		return true
	}
}

// ==================== Tool Classification & Summarization Helpers ====================

func classifyToolName(raw string) (kind, server, shortName string) {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(raw, "mcp__") {
		rest := strings.TrimPrefix(raw, "mcp__")
		parts := strings.SplitN(rest, "__", 2)
		if len(parts) == 2 {
			return "mcp", parts[0], parts[1]
		}
		return "mcp", "mcp", rest
	}
	return "tool", "", raw
}

func formatToolStartLabel(kind, server, shortName string) string {
	if kind == "mcp" {
		if server != "" {
			return fmt.Sprintf("MCP · %s / %s", server, shortName)
		}
		return "MCP · " + shortName
	}
	return shortName
}

func summarizeToolInput(in map[string]any) string {
	if len(in) == 0 {
		return ""
	}
	for _, key := range []string{"file_path", "path", "command", "cmd", "pattern", "query", "url", "sql", "topic"} {
		if v, ok := in[key]; ok && v != nil {
			s := strings.TrimSpace(fmt.Sprint(v))
			if s != "" {
				return truncateText(s, 140)
			}
		}
	}
	return summarizeAny(in)
}

func summarizeAny(v any) string {
	if v == nil {
		return ""
	}
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	s := strings.TrimSpace(string(b))
	if s == "{}" || s == "null" {
		return ""
	}
	return truncateText(s, 140)
}

func extractToolResultPreview(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return truncateText(strings.TrimSpace(s), 360)
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &blocks) == nil {
		var parts []string
		for _, b := range blocks {
			if b.Text != "" {
				parts = append(parts, b.Text)
			}
		}
		return truncateText(strings.TrimSpace(strings.Join(parts, "\n")), 360)
	}
	return truncateText(strings.TrimSpace(string(raw)), 360)
}

func truncateText(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

func fallbackStr(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}

func appendAttachmentsToPrompt(prompt string, attachments []AttachmentRef) string {
	if len(attachments) == 0 {
		return prompt
	}
	var b strings.Builder
	b.WriteString(prompt)
	b.WriteString("\n\n## 用户附加文件 / 图片\n请直接读取并参考以下本机附件路径（支持使用 Read / 查看工具读取图片与文件）：\n")
	for _, att := range attachments {
		kind := "文件"
		if att.IsImage {
			kind = "图片"
		}
		b.WriteString(fmt.Sprintf("- [%s] %s (%s): `%s`\n", kind, att.Name, fallbackStr(att.Mime, "application/octet-stream"), att.Path))
	}
	return b.String()
}

// DetectCodexConfigModel reads the top-level `model = "..."` setting from ~/.codex/config.toml
// when the user didn't explicitly override a model on the Bot, so analytics reflect the real model
// (e.g. gpt-5.3-codex / o4-mini) instead of mislabeling "codex" as a model.
func DetectCodexConfigModel() string {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return ""
	}
	raw, err := os.ReadFile(filepath.Join(home, ".codex", "config.toml"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(raw), "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		// Stop at first [section] so we only read top-level default model.
		if strings.HasPrefix(t, "[") {
			break
		}
		if strings.HasPrefix(t, "model") {
			parts := strings.SplitN(t, "=", 2)
			if len(parts) != 2 || strings.TrimSpace(parts[0]) != "model" {
				continue
			}
			val := strings.TrimSpace(parts[1])
			if idx := strings.Index(val, "#"); idx >= 0 {
				val = strings.TrimSpace(val[:idx])
			}
			val = strings.Trim(val, "\"'")
			if val != "" {
				return val
			}
		}
	}
	return ""
}
