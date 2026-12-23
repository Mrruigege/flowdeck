package mcp

import (
	"context"
	"encoding/base64"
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
		SpaceUID:        "spc_personal_default",
		Scope:           domain.ScopePersonal,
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

func TestHTTPGroupAuthAndVariableInjection(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}

	jenkinsTool := domain.MCPTool{
		UID:             "mcp_jenkins_list",
		SpaceUID:        "spc_personal_default",
		Scope:           domain.ScopePersonal,
		GroupName:       "jenkins",
		Name:            "jenkins_list_jobs",
		Description:     "List Jenkins jobs",
		Method:          "GET",
		URLTemplate:     "http://jenkins.local/api/json",
		HeadersJSON:     `{"Authorization":"Basic ${JENKINS_BASIC_AUTH}"}`,
		InputSchemaJSON: `{"type":"object","properties":{}}`,
		Enabled:         true,
	}
	if err := db.Create(&jenkinsTool).Error; err != nil {
		t.Fatal(err)
	}

	var gotAuth string
	client := &http.Client{
		Transport: rtFunc(func(r *http.Request) (*http.Response, error) {
			gotAuth = r.Header.Get("Authorization")
			rec := httptest.NewRecorder()
			rec.WriteHeader(http.StatusOK)
			_, _ = rec.WriteString(`{"jobs":[{"name":"demo"}]}`)
			return rec.Result(), nil
		}),
	}
	gw := NewGateway(db, client)

	// 1. Without group auth or env var, InvokeTool fails fast with actionable message
	if _, err := gw.InvokeTool(context.Background(), jenkinsTool, nil); err == nil || !strings.Contains(err.Error(), "${JENKINS_BASIC_AUTH}") {
		t.Fatalf("expected missing variable error for JENKINS_BASIC_AUTH, got: %v", err)
	}

	// 2. Configure Jenkins group with structured Basic Auth (username + token) -> overrides legacy placeholder seamlessly
	// Even if a stale JENKINS_BASIC_AUTH variable is also present, Group Unified Auth takes precedence.
	grp := domain.MCPHttpGroup{
		UID:           "mhg_jenkins",
		Slug:          "jenkins",
		DisplayName:   "Jenkins CI/CD",
		AuthType:      "basic",
		AuthUsername:  "admin",
		AuthSecret:    "api-token-123",
		VariablesJSON: `{"JENKINS_BASIC_AUTH":"raw-unencoded-token"}`,
		Enabled:       true,
	}
	if err := db.Create(&grp).Error; err != nil {
		t.Fatal(err)
	}

	res, err := gw.InvokeTool(context.Background(), jenkinsTool, nil)
	if err != nil {
		t.Fatalf("expected group Basic Auth to succeed, got err: %v", err)
	}
	expectedBasic := "Basic " + base64.StdEncoding.EncodeToString([]byte("admin:api-token-123"))
	if gotAuth != expectedBasic || res.StatusCode != 200 {
		t.Fatalf("unexpected auth=%q status=%d (want %q)", gotAuth, res.StatusCode, expectedBasic)
	}

	// 3. Group VariablesJSON injection for Bearer ${API_TOKEN}
	crmGrp := domain.MCPHttpGroup{
		UID:           "mhg_crm",
		Slug:          "crm",
		DisplayName:   "CRM API",
		AuthType:      "none",
		VariablesJSON: `{"CRM_TOKEN":"tok-xyz-789"}`,
		Enabled:       true,
	}
	if err := db.Create(&crmGrp).Error; err != nil {
		t.Fatal(err)
	}
	crmTool := domain.MCPTool{
		UID:             "mcp_crm_ping",
		SpaceUID:        "spc_personal_default",
		Scope:           domain.ScopePersonal,
		GroupName:       "crm",
		Name:            "crm_ping",
		Description:     "Ping CRM",
		Method:          "GET",
		URLTemplate:     "http://crm.local/ping",
		HeadersJSON:     `{"Authorization":"Bearer ${CRM_TOKEN}"}`,
		InputSchemaJSON: `{"type":"object","properties":{}}`,
		Enabled:         true,
	}
	if err := db.Create(&crmTool).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := gw.InvokeTool(context.Background(), crmTool, nil); err != nil {
		t.Fatalf("expected group VariablesJSON to resolve CRM_TOKEN, got: %v", err)
	}
	if gotAuth != "Bearer tok-xyz-789" {
		t.Fatalf("expected Bearer tok-xyz-789, got %q", gotAuth)
	}

	// 4. RPC ?group=jenkins scopes tools/list only to Jenkins tools
	rec := httptest.NewRecorder()
	gw.HandleRPC(rec, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/rpc?group=jenkins", strings.NewReader(`{"jsonrpc":"2.0","id":10,"method":"tools/list"}`)))
	if !strings.Contains(rec.Body.String(), "jenkins_list_jobs") || strings.Contains(rec.Body.String(), "crm_ping") {
		t.Fatalf("expected ?group=jenkins to filter tools, got: %s", rec.Body.String())
	}

	// 5. BuildBotMCPConfigMap aggregates HTTP tools by group into flowdeck-<slug>
	cfg := BuildBotMCPConfigMap(nil, "http://127.0.0.1:18420/api/v1/mcp/rpc", []domain.MCPTool{jenkinsTool, crmTool})
	srvs, _ := cfg["mcpServers"].(map[string]any)
	if srvs["flowdeck-jenkins"] == nil || srvs["flowdeck-crm"] == nil {
		t.Fatalf("expected grouped HTTP MCP server entries, got: %#v", srvs)
	}
}
