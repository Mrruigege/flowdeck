package executor

import (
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
	if !strings.Contains(strings.Join(claudeRW, " "), "--permission-mode acceptEdits") {
		t.Fatalf("expected claude writable to use --permission-mode acceptEdits, got %v", claudeRW)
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
