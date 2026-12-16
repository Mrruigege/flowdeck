package executor

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAgentCatalog_LookupAndUniqueness(t *testing.T) {
	if len(BuiltinAgentCatalog) < 20 {
		t.Fatalf("expected at least 20 built-in agents, got %d", len(BuiltinAgentCatalog))
	}
	seenIDs := make(map[string]bool)
	for _, spec := range BuiltinAgentCatalog {
		if spec.ID == "" || spec.Command == "" || spec.Name == "" {
			t.Fatalf("invalid catalog entry: %+v", spec)
		}
		if seenIDs[spec.ID] {
			t.Fatalf("duplicate catalog id %q", spec.ID)
		}
		seenIDs[spec.ID] = true
		if spec.Protocol == ProtocolACP && len(spec.ACPArgs) == 0 {
			t.Fatalf("ACP agent %q missing ACPArgs", spec.ID)
		}
	}

	// Alias lookups
	cases := map[string]string{
		"gemini":       "gemini",
		"cursor-agent": "cursor",
		"cbc":          "codebuddy",
		"kimi-code":    "kimi",
		"opencode2":    "opencode",
		"qwen":         "qwen-code",
		"kiro-cli":     "kiro",
		"qoderclicn":   "qoder-cn",
		"traecli":      "trae",
	}
	for input, wantID := range cases {
		spec, ok := LookupAgentSpec(input)
		if !ok || spec.ID != wantID {
			t.Fatalf("LookupAgentSpec(%q) = (%q, %v), want %q", input, spec.ID, ok, wantID)
		}
	}
}

func TestLocalCLIExecutor_ACP_FullLifecycleAndPermissions(t *testing.T) {
	tmp := t.TempDir()
	// Create a fake MCP config with both stdio and HTTP servers.
	mcpCfgPath := filepath.Join(tmp, "mcp.json")
	mcpPayload := map[string]any{
		"mcpServers": map[string]any{
			"flowdeck-jenkins": map[string]any{
				"type":    "http",
				"url":     "http://127.0.0.1:18420/api/v1/mcp/rpc?tools=t1",
				"headers": map[string]string{"X-Test": "1"},
			},
			"local-fs": map[string]any{
				"command": "/bin/sh",
				"args":    []string{"-c", "true"},
				"env":     map[string]string{"FOO": "bar"},
			},
		},
	}
	b, _ := json.Marshal(mcpPayload)
	if err := os.WriteFile(mcpCfgPath, b, 0o600); err != nil {
		t.Fatal(err)
	}

	// Scripted Python ACP agent speaking JSON-RPC 2.0 over stdio.
	stubPath := filepath.Join(tmp, "fake-acp.py")
	script := `#!/usr/bin/env python3
import sys, json

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

# Emit non-JSON banner noise first to verify client ignores it cleanly.
sys.stdout.write("fake-acp banner v1.0\n")
sys.stdout.flush()

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}

    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentCapabilities": {
                    "mcpCapabilities": {"http": True, "sse": True}
                }
            }
        })
    elif method == "session/new":
        servers = params.get("mcpServers") or []
        names = sorted(s.get("name", "") for s in servers)
        if names != ["flowdeck-jenkins", "local-fs"]:
            send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": f"unexpected mcpServers: {names}"}})
        else:
            send({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": "sess-123"}})
    elif method == "session/set_model":
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
    elif method == "session/prompt":
        sid = params.get("sessionId")
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": sid,
            "update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "分析需求中..."}}
        }})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": sid,
            "update": {"sessionUpdate": "tool_call", "toolCallId": "tc-1", "name": "mcp__flowdeck-jenkins__build", "title": "Trigger build", "kind": "execute", "status": "in_progress", "rawInput": {"job": "api"}}
        }})
        # Ask host for permission
        send({"jsonrpc": "2.0", "id": "perm-1", "method": "session/request_permission", "params": {
            "sessionId": sid,
            "toolCall": {"toolCallId": "tc-1", "name": "edit_file", "title": "Edit main.go", "kind": "edit"},
            "options": [
                {"optionId": "opt-allow", "name": "Allow", "kind": "allow_once"},
                {"optionId": "opt-reject", "name": "Reject", "kind": "reject_once"}
            ]
        }})
        perm_resp = json.loads(sys.stdin.readline())
        chosen = perm_resp.get("result", {}).get("outcome", {}).get("optionId", "none")
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": sid,
            "update": {"sessionUpdate": "tool_call_update", "toolCallId": "tc-1", "status": "completed", "rawOutput": "ok:" + chosen}
        }})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": sid,
            "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "结果=" + chosen}}
        }})
        send({"jsonrpc": "2.0", "id": req_id, "result": {
            "stopReason": "end_turn",
            "usage": {"inputTokens": 42, "outputTokens": 18, "totalTokens": 60}
        }})
        break
`
	if err := os.WriteFile(stubPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	execImpl := NewLocalCLIExecutor()
	execImpl.BinaryOverrides["gemini"] = stubPath

	// Case 1: Writable mode -> auto-approves edit tool
	var gotText, gotThinking, gotToolResult string
	var gotMCPTool, gotUsage bool
	err := execImpl.Execute(context.Background(), ExecutionRequest{
		Provider:      "gemini",
		Model:         "gemini-2.5-pro",
		WorkDir:       tmp,
		Prompt:        "hello",
		MCPConfigPath: mcpCfgPath,
		ReadOnly:      false,
	}, func(ev StreamEvent) {
		switch ev.Type {
		case "text":
			gotText += ev.Content
		case "thinking":
			gotThinking += ev.Content
		case "tool_call":
			if ev.Meta["kind"] == "mcp" && ev.Meta["server"] == "flowdeck-jenkins" {
				gotMCPTool = true
			}
		case "tool_result":
			gotToolResult = ev.Content
		case "usage":
			if ev.Meta["promptTokens"] == 42 && ev.Meta["completionTokens"] == 18 {
				gotUsage = true
			}
		}
	})
	if err != nil {
		t.Fatalf("writable ACP execute failed: %v", err)
	}
	if gotText != "结果=opt-allow" {
		t.Fatalf("expected '结果=opt-allow', got %q", gotText)
	}
	if !strings.Contains(gotThinking, "分析需求中") {
		t.Fatalf("expected thinking chunk, got %q", gotThinking)
	}
	if !gotMCPTool {
		t.Fatalf("expected MCP tool classification for mcp__flowdeck-jenkins__build")
	}
	if gotToolResult != "ok:opt-allow" {
		t.Fatalf("expected tool_result 'ok:opt-allow', got %q", gotToolResult)
	}
	if !gotUsage {
		t.Fatalf("expected usage event 42/18")
	}

	// Case 2: ReadOnly mode -> rejects edit tool
	gotText = ""
	gotThinking = ""
	err = execImpl.Execute(context.Background(), ExecutionRequest{
		Provider:      "gemini",
		WorkDir:       tmp,
		Prompt:        "review",
		MCPConfigPath: mcpCfgPath,
		ReadOnly:      true,
	}, func(ev StreamEvent) {
		switch ev.Type {
		case "text":
			gotText += ev.Content
		case "thinking":
			gotThinking += ev.Content
		}
	})
	if err != nil {
		t.Fatalf("readonly ACP execute failed: %v", err)
	}
	if gotText != "结果=opt-reject" {
		t.Fatalf("expected readonly edit rejection '结果=opt-reject', got %q", gotText)
	}
	if !strings.Contains(gotThinking, "只读保护") {
		t.Fatalf("expected readonly protection notice in thinking, got %q", gotThinking)
	}
}

func TestLiveGeminiACP_Optional(t *testing.T) {
	if os.Getenv("FLOWDECK_LIVE_ACP") != "1" {
		t.Skip("set FLOWDECK_LIVE_ACP=1 to run live gemini --acp smoke test")
	}
	caps := ProbeLocalCapabilities()
	for _, tl := range caps.Tools {
		if tl.Category == "cli_agent" && tl.Available {
			t.Logf("READY_AGENT: id=%s cmd=%s proto=%s mcp=%v path=%s", tl.ID, tl.Command, tl.Protocol, tl.SupportsMCP, tl.Path)
		}
	}
	execImpl := NewLocalCLIExecutor()
	var gotText strings.Builder
	err := execImpl.Execute(context.Background(), ExecutionRequest{
		Provider: "gemini",
		WorkDir:  t.TempDir(),
		Prompt:   "Reply with only: FLOWDECK_ACP_OK",
		ReadOnly: true,
	}, func(ev StreamEvent) {
		t.Logf("EVENT[%s]: %q meta=%v", ev.Type, truncateText(ev.Content, 120), ev.Meta)
		if ev.Type == "text" {
			gotText.WriteString(ev.Content)
		}
	})
	if err != nil {
		t.Logf("live gemini ACP returned error (may need gemini auth): %v", err)
		return
	}
	t.Logf("FINAL_TEXT: %q", gotText.String())
}
