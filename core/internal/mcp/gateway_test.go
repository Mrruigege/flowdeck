package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

type rtFunc func(*http.Request) (*http.Response, error)

func (f rtFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestHTTPToMCPGatewayJSONRPC(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Setenv("TEST_MCP_TOKEN", "secret-999")

	if err := db.Create(&domain.MCPTool{
		UID:             "mcp_order_lookup",
		SpaceUID:        "spc_team_default",
		Scope:           domain.ScopeTeam,
		Name:            "lookup_order",
		Description:     "Fetch order details from internal HTTP API",
		Method:          "GET",
		URLTemplate:     "http://internal.api/orders/{{orderId}}",
		HeadersJSON:     `{"Authorization":"Bearer ${TEST_MCP_TOKEN}"}`,
		InputSchemaJSON: `{"type":"object","properties":{"orderId":{"type":"string"}},"required":["orderId"]}`,
		Enabled:         true,
	}).Error; err != nil {
		t.Fatal(err)
	}

	client := &http.Client{
		Transport: rtFunc(func(r *http.Request) (*http.Response, error) {
			if r.URL.Path != "/orders/ORD-42" {
				t.Fatalf("unexpected upstream path: %s", r.URL.Path)
			}
			if r.Header.Get("Authorization") != "Bearer secret-999" {
				t.Fatalf("missing expanded env header: %s", r.Header.Get("Authorization"))
			}
			rec := httptest.NewRecorder()
			rec.WriteHeader(http.StatusOK)
			_, _ = rec.WriteString(`{"orderId":"ORD-42","status":"SHIPPED"}`)
			return rec.Result(), nil
		}),
	}
	gw := NewGateway(db, client)

	// 1. initialize
	rec := httptest.NewRecorder()
	gw.HandleRPC(rec, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/rpc", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`)))
	if !strings.Contains(rec.Body.String(), "flowdeck-mcp-gateway") {
		t.Fatalf("unexpected initialize response: %s", rec.Body.String())
	}

	// 2. tools/list
	rec = httptest.NewRecorder()
	gw.HandleRPC(rec, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/rpc", strings.NewReader(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)))
	if !strings.Contains(rec.Body.String(), "lookup_order") {
		t.Fatalf("expected lookup_order in tools/list: %s", rec.Body.String())
	}

	// 3. tools/call
	rec = httptest.NewRecorder()
	gw.HandleRPC(rec, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/rpc", strings.NewReader(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"lookup_order","arguments":{"orderId":"ORD-42"}}}`)))
	var callResp struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &callResp); err != nil {
		t.Fatalf("unmarshal call resp: %v (%s)", err, rec.Body.String())
	}
	if callResp.Result.IsError || len(callResp.Result.Content) == 0 || !strings.Contains(callResp.Result.Content[0].Text, "SHIPPED") {
		t.Fatalf("unexpected tools/call result: %s", rec.Body.String())
	}
}
