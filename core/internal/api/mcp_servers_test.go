package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/api"
	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestMCPServersImportSyncCallAndBotMount(t *testing.T) {
	// Spin up a mock standard Streamable HTTP MCP server
	mockMCP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     any             `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		switch req.Method {
		case "initialize":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"protocolVersion": "2024-11-05",
					"serverInfo":      map[string]string{"name": "demo-mcp", "version": "1.0.0"},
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
							"name":        "ping_host",
							"description": "Ping target",
							"inputSchema": map[string]any{
								"type":       "object",
								"properties": map[string]any{"host": map[string]any{"type": "string"}},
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
					"content": []map[string]string{{"type": "text", "text": "pong:" + p.Arguments["host"].(string)}},
				},
			})
		}
	}))
	defer mockMCP.Close()

	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.Mode = config.ModeLocal
	cfg.DataDir = t.TempDir()
	srv := api.NewServer(cfg, db)
	defer srv.Close()
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Import via standard {"mcpServers": {...}} JSON
	cfgJSON, _ := json.Marshal(map[string]any{
		"mcpServers": map[string]any{
			"demo-remote": map[string]any{
				"type": "http",
				"url":  mockMCP.URL,
			},
		},
	})
	body, _ := json.Marshal(map[string]any{
		"configJson": string(cfgJSON),
		"scope":      "PERSONAL",
		"overwrite":  true,
	})
	resp, err := http.Post(ts.URL+"/api/v1/mcp/servers/import-json", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("import-json request: %v", err)
	}
	var importEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			ImportedCount int                `json:"importedCount"`
			Servers       []domain.MCPServer `json:"servers"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&importEnv)
	resp.Body.Close()
	if !importEnv.OK || importEnv.Data.ImportedCount != 1 || len(importEnv.Data.Servers) != 1 {
		t.Fatalf("unexpected import response: %+v", importEnv)
	}
	srvUID := importEnv.Data.Servers[0].UID

	// 2. Sync tools from the real MCP server
	syncResp, err := http.Post(ts.URL+"/api/v1/mcp/servers/"+srvUID+"/sync", "application/json", nil)
	if err != nil {
		t.Fatalf("sync request: %v", err)
	}
	var syncEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			OK     bool             `json:"ok"`
			Server domain.MCPServer `json:"server"`
		} `json:"data"`
	}
	_ = json.NewDecoder(syncResp.Body).Decode(&syncEnv)
	syncResp.Body.Close()
	if !syncEnv.OK || !syncEnv.Data.OK || syncEnv.Data.Server.ToolCount != 1 || syncEnv.Data.Server.Status != "connected" {
		t.Fatalf("unexpected sync response: %+v", syncEnv)
	}

	// 3. Call the discovered MCP tool
	callBody, _ := json.Marshal(map[string]any{
		"toolName":  "ping_host",
		"arguments": map[string]any{"host": "flowdeck.local"},
	})
	callResp, err := http.Post(ts.URL+"/api/v1/mcp/servers/"+srvUID+"/call", "application/json", bytes.NewReader(callBody))
	if err != nil {
		t.Fatalf("call request: %v", err)
	}
	var callEnv struct {
		OK   bool `json:"ok"`
		Data struct {
			IsError bool   `json:"isError"`
			RawText string `json:"rawText"`
		} `json:"data"`
	}
	_ = json.NewDecoder(callResp.Body).Decode(&callEnv)
	callResp.Body.Close()
	if !callEnv.OK || callEnv.Data.IsError || callEnv.Data.RawText != "pong:flowdeck.local" {
		t.Fatalf("unexpected call response: %+v", callEnv)
	}

	// 4. Mount MCP server onto a new Bot and verify persistence
	botBody, _ := json.Marshal(map[string]any{
		"scope":            "PERSONAL",
		"name":             "MCP 测试机器人",
		"roleKey":          "mcp-tester",
		"executorKind":     "local_cli",
		"provider":         "claude",
		"mcpServerUidsCsv": srvUID,
	})
	botResp, err := http.Post(ts.URL+"/api/v1/bots", "application/json", bytes.NewReader(botBody))
	if err != nil {
		t.Fatalf("create bot: %v", err)
	}
	var botEnv struct {
		OK   bool            `json:"ok"`
		Data domain.BotAgent `json:"data"`
	}
	_ = json.NewDecoder(botResp.Body).Decode(&botEnv)
	botResp.Body.Close()
	if !botEnv.OK || botEnv.Data.MCPServerUIDsCSV != srvUID {
		t.Fatalf("expected bot mcpServerUidsCsv=%s, got %+v", srvUID, botEnv)
	}
}
