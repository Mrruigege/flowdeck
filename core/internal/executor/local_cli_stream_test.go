package executor

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClaudePartialStreamDeduplicationAndMCPClassification(t *testing.T) {
	p := newClaudeStreamParser()
	var events []StreamEvent
	emit := func(ev StreamEvent) {
		events = append(events, ev)
	}

	lines := []string{
		`{"type":"stream_event","api_message_id":"msg_1","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call_1","name":"mcp__dbx__dbx_query"}}}`,
		`{"type":"assistant","message":{"id":"msg_1","content":[{"type":"tool_use","id":"call_1","name":"mcp__dbx__dbx_query","input":{"sql":"SELECT 1"}}]}}`,
		`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call_1","is_error":false,"content":"ok: 1"}]}}`,
		`{"type":"stream_event","api_message_id":"msg_2","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}}`,
		`{"type":"stream_event","api_message_id":"msg_2","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"世界"}}}`,
		`{"type":"assistant","message":{"id":"msg_2","content":[{"type":"text","text":"你好世界"}]}}`,
	}

	for _, l := range lines {
		if !p.parseLine(l, emit) {
			t.Fatalf("expected parseLine to handle: %s", l)
		}
	}

	var text strings.Builder
	var sawMCP, sawResult bool
	for _, ev := range events {
		switch ev.Type {
		case "text":
			text.WriteString(ev.Content)
		case "tool_call":
			if ev.Meta["kind"] == "mcp" && ev.Meta["server"] == "dbx" && ev.Meta["tool"] == "dbx_query" {
				sawMCP = true
			}
		case "tool_result":
			if ev.Meta["id"] == "call_1" && ev.Meta["status"] == "done" && ev.Content == "ok: 1" {
				sawResult = true
			}
		}
	}

	if text.String() != "你好世界" {
		t.Fatalf("expected deduplicated streamed text '你好世界', got %q", text.String())
	}
	if !sawMCP {
		t.Fatalf("expected MCP tool classification for mcp__dbx__dbx_query")
	}
	if !sawResult {
		t.Fatalf("expected tool_result matching call_1")
	}
}

func TestCodexJSONStreamParser(t *testing.T) {
	var events []StreamEvent
	emit := func(ev StreamEvent) {
		events = append(events, ev)
	}

	lines := []string{
		`{"type":"item.completed","item":{"id":"i0","type":"error","message":"Codex is ignoring 1 unrecognized configuration setting."}}`,
		`{"type":"item.completed","item":{"id":"i1","type":"reasoning","text":"先检查目录结构"}}`,
		`{"type":"item.started","item":{"id":"i2","type":"command_execution","command":"go test ./..."}}`,
		`{"type":"item.completed","item":{"id":"i2","type":"command_execution","command":"go test ./...","aggregated_output":"PASS","exit_code":0}}`,
		`{"type":"item.completed","item":{"id":"i3","type":"mcp_tool_call","server":"context7","tool":"query-docs","arguments":{"topic":"mcp"},"status":"completed"}}`,
		`{"type":"item.completed","item":{"id":"i4","type":"agent_message","text":"全部测试通过"}}`,
	}

	for _, l := range lines {
		if !parseCodexStreamLine(l, emit) {
			t.Fatalf("expected parseCodexStreamLine to handle: %s", l)
		}
	}

	var gotText, gotThinking string
	var gotBashDone, gotMCP bool
	for _, ev := range events {
		switch ev.Type {
		case "text":
			gotText += ev.Content
		case "thinking":
			gotThinking += ev.Content
		case "tool_call":
			if ev.Meta["kind"] == "mcp" && ev.Meta["server"] == "context7" {
				gotMCP = true
			}
			if ev.Meta["tool"] == "Bash" && ev.Meta["status"] == "done" {
				gotBashDone = true
			}
		}
	}
	if gotText != "全部测试通过" {
		t.Fatalf("unexpected codex text: %q", gotText)
	}
	if gotThinking != "先检查目录结构" {
		t.Fatalf("unexpected codex thinking: %q", gotThinking)
	}
	if !gotBashDone || !gotMCP {
		t.Fatalf("expected Bash done (%v) and MCP call (%v)", gotBashDone, gotMCP)
	}
}

func TestLocalCLIReadOnlyVsWritableFlags(t *testing.T) {
	exec := NewLocalCLIExecutor()

	_, claudeRO := exec.buildCommand("claude", ExecutionRequest{Prompt: "design", WorkDir: "/tmp", ReadOnly: true})
	if !strings.Contains(strings.Join(claudeRO, " "), "--permission-mode plan") {
		t.Fatalf("expected claude read-only to use --permission-mode plan, got %v", claudeRO)
	}

	_, claudeRW := exec.buildCommand("claude", ExecutionRequest{Prompt: "code", WorkDir: "/tmp", ReadOnly: false})
	if !strings.Contains(strings.Join(claudeRW, " "), "--permission-mode bypassPermissions") {
		t.Fatalf("expected claude writable to use --permission-mode bypassPermissions, got %v", claudeRW)
	}

	_, codexRO := exec.buildCommand("codex", ExecutionRequest{Prompt: "review", WorkDir: "/tmp", ReadOnly: true})
	if !strings.Contains(strings.Join(codexRO, " "), "-s read-only") {
		t.Fatalf("expected codex read-only to use -s read-only, got %v", codexRO)
	}

	_, codexRW := exec.buildCommand("codex", ExecutionRequest{Prompt: "code", WorkDir: "/tmp", ReadOnly: false})
	if !strings.Contains(strings.Join(codexRW, " "), "-s workspace-write") {
		t.Fatalf("expected codex writable to use -s workspace-write, got %v", codexRW)
	}
}

func TestClaudeMCPConfigAutoAllowedToolsAndThinkingDedup(t *testing.T) {
	tmp := t.TempDir()
	cfgPath := filepath.Join(tmp, "mcp.json")
	cfgContent := `{"mcpServers":{"flowdeck-jenkins":{"type":"http","url":"http://127.0.0.1:18420/api/v1/mcp/rpc?group=jenkins"},"filesystem":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","/tmp"]}}}`
	if err := os.WriteFile(cfgPath, []byte(cfgContent), 0o600); err != nil {
		t.Fatal(err)
	}

	exec := NewLocalCLIExecutor()
	_, args := exec.buildCommand("claude", ExecutionRequest{
		Prompt:        "部署项目",
		MCPConfigPath: cfgPath,
	})
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "--mcp-config "+cfgPath) {
		t.Fatalf("expected --mcp-config flag, got %v", args)
	}
	wantAllowed := "--allowedTools ToolSearch,mcp__filesystem__*,mcp__flowdeck-jenkins__*"
	if !strings.Contains(joined, wantAllowed) {
		t.Fatalf("expected %q in claude args, got %v", wantAllowed, args)
	}

	// Verify thinking_delta + assistant thinking deduplication
	p := newClaudeStreamParser()
	var thinking strings.Builder
	emit := func(ev StreamEvent) {
		if ev.Type == "thinking" {
			thinking.WriteString(ev.Content)
		}
	}
	p.parseLine(`{"type":"stream_event","api_message_id":"msg_t1","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"检查 Jenkins "}}}`, emit)
	p.parseLine(`{"type":"stream_event","api_message_id":"msg_t1","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"任务状态"}}}`, emit)
	p.parseLine(`{"type":"assistant","message":{"id":"msg_t1","content":[{"type":"thinking","thinking":"检查 Jenkins 任务状态"}]}}`, emit)
	if thinking.String() != "检查 Jenkins 任务状态" {
		t.Fatalf("expected deduplicated thinking, got %q", thinking.String())
	}
}

func TestExtractCodexMCPConfigArgs(t *testing.T) {
	dir := t.TempDir()
	cfgPath := dir + "/mcp.json"
	raw := `{
		"mcpServers": {
			"flowdeck-jenkins": {
				"type": "http",
				"url": "http://127.0.0.1:18420/api/v1/mcp/rpc?tools=mcp_1",
				"headers": {"Authorization": "Bearer secret"}
			},
			"fs_local": {
				"command": "npx",
				"args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
				"env": {"NODE_ENV": "production"}
			}
		}
	}`
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	args := extractCodexMCPConfigArgs(cfgPath)
	joined := strings.Join(args, " ")
	for _, want := range []string{
		`mcp_servers.flowdeck-jenkins.url="http://127.0.0.1:18420/api/v1/mcp/rpc?tools=mcp_1"`,
		`mcp_servers.flowdeck-jenkins.http_headers={Authorization="Bearer secret"}`,
		`mcp_servers.flowdeck-jenkins.enabled=true`,
		`mcp_servers.fs_local.command="npx"`,
		`mcp_servers.fs_local.args=["-y","@modelcontextprotocol/server-filesystem","/tmp"]`,
		`mcp_servers.fs_local.env={NODE_ENV="production"}`,
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected codex args to contain %q, got: %s", want, joined)
		}
	}
}
