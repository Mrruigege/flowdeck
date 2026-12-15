package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

func TestClientStreamableHTTPSyncAndCall(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			JSONRPC string          `json:"jsonrpc"`
			ID      any             `json:"id"`
			Method  string          `json:"method"`
			Params  json.RawMessage `json:"params"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Mcp-Session-Id", "sess-test-1")
		switch req.Method {
		case "initialize":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"protocolVersion": "2024-11-05",
					"serverInfo":      map[string]string{"name": "mock-http-mcp", "version": "1.2.0"},
				},
			})
		case "notifications/initialized":
			w.WriteHeader(http.StatusNoContent)
		case "tools/list":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"tools": []map[string]any{
						{
							"name":        "read_doc",
							"description": "Read a documentation page",
							"inputSchema": map[string]any{
								"type": "object",
								"properties": map[string]any{
									"topic": map[string]any{"type": "string", "description": "Doc topic"},
								},
								"required": []string{"topic"},
							},
						},
					},
				},
			})
		case "tools/call":
			var p struct {
				Name      string         `json:"name"`
				Arguments map[string]any `json:"arguments"`
			}
			_ = json.Unmarshal(req.Params, &p)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"isError": false,
					"content": []map[string]string{
						{"type": "text", "text": "doc:" + p.Name + ":" + p.Arguments["topic"].(string)},
					},
				},
			})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"error":   map[string]any{"code": -32601, "message": "not found"},
			})
		}
	}))
	defer srv.Close()

	client := NewClient(srv.Client())
	target := domain.MCPServer{
		Name:      "mock-docs",
		Transport: "http",
		URL:       srv.URL,
	}

	syncRes, err := client.SyncServer(context.Background(), target)
	if err != nil {
		t.Fatalf("SyncServer failed: %v", err)
	}
	if syncRes.ServerInfo.Name != "mock-http-mcp" || len(syncRes.Tools) != 1 || syncRes.Tools[0].Name != "read_doc" {
		t.Fatalf("unexpected sync result: %+v", syncRes)
	}

	callRes, err := client.CallTool(context.Background(), target, "read_doc", map[string]any{"topic": "mcp"})
	if err != nil {
		t.Fatalf("CallTool failed: %v", err)
	}
	if callRes.IsError || callRes.RawText != "doc:read_doc:mcp" {
		t.Fatalf("unexpected call result: %+v", callRes)
	}
}

func TestClientStdioSyncAndCall(t *testing.T) {
	dir := t.TempDir()
	script := filepath.Join(dir, "mock_mcp.py")
	pyCode := `import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    m = req.get("method")
    rid = req.get("id")
    if m == "initialize":
        resp = {"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": "2024-11-05", "serverInfo": {"name": "mock-stdio-mcp", "version": "0.1"}}}
    elif m == "tools/list":
        resp = {"jsonrpc": "2.0", "id": rid, "result": {"tools": [{"name": "echo_msg", "description": "Echo back", "inputSchema": {"type": "object", "properties": {"msg": {"type": "string"}}}}]}}
    elif m == "tools/call":
        args = req.get("params", {}).get("arguments", {})
        resp = {"jsonrpc": "2.0", "id": rid, "result": {"isError": False, "content": [{"type": "text", "text": "echo:" + str(args.get("msg", ""))}]}}
    else:
        continue
    sys.stdout.write(json.dumps(resp) + "\n")
    sys.stdout.flush()
`
	if err := os.WriteFile(script, []byte(pyCode), 0o755); err != nil {
		t.Fatalf("write mock script: %v", err)
	}

	argsJSON, _ := json.Marshal([]string{script})
	target := domain.MCPServer{
		Name:      "mock-stdio",
		Transport: "stdio",
		Command:   "python3",
		ArgsJSON:  string(argsJSON),
		Enabled:   true,
	}

	client := NewClient(nil)
	syncRes, err := client.SyncServer(context.Background(), target)
	if err != nil {
		t.Fatalf("SyncServer stdio failed: %v", err)
	}
	if syncRes.ServerInfo.Name != "mock-stdio-mcp" || len(syncRes.Tools) != 1 || syncRes.Tools[0].Name != "echo_msg" {
		t.Fatalf("unexpected stdio sync result: %+v", syncRes)
	}

	callRes, err := client.CallTool(context.Background(), target, "echo_msg", map[string]any{"msg": "hello"})
	if err != nil {
		t.Fatalf("CallTool stdio failed: %v", err)
	}
	if callRes.IsError || callRes.RawText != "echo:hello" {
		t.Fatalf("unexpected stdio call result: %+v", callRes)
	}

	cfgPath, err := WriteTempMCPConfig([]domain.MCPServer{target})
	if err != nil || cfgPath == "" {
		t.Fatalf("WriteTempMCPConfig failed: %v", err)
	}
	defer os.Remove(cfgPath)
}
