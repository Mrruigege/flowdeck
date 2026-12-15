package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestDualSpaceRequirementConvergence(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	h := srv.Handler()

	// 1. Health endpoint
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/health", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("health status=%d body=%s", w.Code, w.Body.String())
	}

	// 2. Create a Personal requirement
	payload, _ := json.Marshal(map[string]any{
		"spaceUid":      "spc_personal_default",
		"title":         "验证本机 Codex 自动补齐单测",
		"executionMode": "LOCAL",
	})
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/requirements", bytes.NewReader(payload)))
	if w.Code != http.StatusOK {
		t.Fatalf("create req status=%d body=%s", w.Code, w.Body.String())
	}
	var createResp struct {
		OK   bool `json:"ok"`
		Data struct {
			UID   string `json:"uid"`
			Scope string `json:"scope"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &createResp)
	if !createResp.OK || createResp.Data.Scope != "PERSONAL" {
		t.Fatalf("unexpected create response: %+v", createResp)
	}

	// 3. Promote Personal requirement into Team Workspace
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/requirements/"+createResp.Data.UID+"/promote", bytes.NewReader([]byte(`{}`))))
	if w.Code != http.StatusOK {
		t.Fatalf("promote status=%d body=%s", w.Code, w.Body.String())
	}
	var promoteResp struct {
		OK   bool `json:"ok"`
		Data struct {
			UID       string `json:"uid"`
			Scope     string `json:"scope"`
			OriginUID string `json:"originUid"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &promoteResp)
	if !promoteResp.OK || promoteResp.Data.Scope != "TEAM" || promoteResp.Data.OriginUID != createResp.Data.UID {
		t.Fatalf("unexpected promote response: %+v", promoteResp)
	}
}

func TestWorkflowRunSSEAndDiffReviewAPI(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	h := srv.Handler()

	// 1. Fetch seeded requirements
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/requirements", nil))
	var reqList struct {
		OK   bool `json:"ok"`
		Data []struct {
			UID string `json:"uid"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &reqList)
	if !reqList.OK || len(reqList.Data) == 0 {
		t.Fatalf("expected seeded requirements")
	}
	reqUID := reqList.Data[0].UID

	// 2. Start workflow run in dryRun mode
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/requirements/"+reqUID+"/runs", bytes.NewReader([]byte(`{"templateUid":"wft_mvp_3stage","dryRun":true}`))))
	if w.Code != http.StatusOK {
		t.Fatalf("start run failed: status=%d body=%s", w.Code, w.Body.String())
	}
	var runResp struct {
		OK   bool `json:"ok"`
		Data struct {
			UID string `json:"uid"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &runResp)
	runUID := runResp.Data.UID

	srv.WorkflowService().WaitIdle()

	// 3. Verify SSE history replay endpoint works
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/runs/"+runUID+"/stream?once=1", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("SSE stream failed: status=%d ct=%s", w.Code, w.Header().Get("Content-Type"))
	}
	if !strings.Contains(w.Body.String(), "event: gate_waiting") {
		t.Fatalf("expected gate_waiting SSE event in replay:\n%s", w.Body.String())
	}

	// 4. Add inline diff comment via API
	commentBody := `{"filePath":".flowdeck-demo/run.md","lineNumber":5,"side":"NEW","author":"reviewer","body":"请明确异常处理路径"}`
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/runs/"+runUID+"/comments", bytes.NewReader([]byte(commentBody))))
	if w.Code != http.StatusOK {
		t.Fatalf("add comment failed: status=%d body=%s", w.Code, w.Body.String())
	}

	// 5. Approve via API
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/runs/"+runUID+"/decision", bytes.NewReader([]byte(`{"decision":"APPROVE","comment":"通过","author":"lead"}`))))
	if w.Code != http.StatusOK {
		t.Fatalf("approve failed: status=%d body=%s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `"APPROVED"`) {
		t.Fatalf("expected APPROVED status in response: %s", w.Body.String())
	}
}

func TestServerModeRBACEnforcement(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.Mode = config.ModeServer
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	h := srv.Handler()

	// 1. Unauthenticated request in server mode must fail with 401
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/requirements", nil))
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 in server mode without token, got %d", w.Code)
	}

	login := func(username, password string) string {
		t.Helper()
		b, _ := json.Marshal(map[string]string{"username": username, "password": password})
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(b)))
		if rec.Code != http.StatusOK {
			t.Fatalf("login %s failed: %d %s", username, rec.Code, rec.Body.String())
		}
		var out struct {
			Data struct {
				Token string `json:"token"`
			} `json:"data"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Data.Token
	}

	viewerTok := login("viewer", "flowdeck-viewer")
	devTok := login("developer", "flowdeck-dev")
	adminTok := login("admin", "flowdeck-admin")

	// 2. VIEWER can read requirements, but gets 403 on POST
	req := httptest.NewRequest(http.MethodGet, "/api/v1/requirements", nil)
	req.Header.Set("Authorization", "Bearer "+viewerTok)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("viewer GET should succeed, got %d", w.Code)
	}

	req = httptest.NewRequest(http.MethodPost, "/api/v1/requirements", bytes.NewReader([]byte(`{"title":"blocked"}`)))
	req.Header.Set("Authorization", "Bearer "+viewerTok)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("viewer POST should return 403, got %d", w.Code)
	}

	// 3. MEMBER (developer) can create requirement, but gets 403 on ADMIN role change
	req = httptest.NewRequest(http.MethodPost, "/api/v1/requirements", bytes.NewReader([]byte(`{"title":"allowed for member"}`)))
	req.Header.Set("Authorization", "Bearer "+devTok)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("developer POST should succeed, got %d %s", w.Code, w.Body.String())
	}

	req = httptest.NewRequest(http.MethodPatch, "/api/v1/users/usr_viewer_default/role", bytes.NewReader([]byte(`{"role":"MEMBER"}`)))
	req.Header.Set("Authorization", "Bearer "+devTok)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("developer PATCH role should return 403, got %d", w.Code)
	}

	// 4. ADMIN can update role
	req = httptest.NewRequest(http.MethodPatch, "/api/v1/users/usr_viewer_default/role", bytes.NewReader([]byte(`{"role":"MEMBER"}`)))
	req.Header.Set("Authorization", "Bearer "+adminTok)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("admin PATCH role should succeed, got %d %s", w.Code, w.Body.String())
	}
}

func TestWebhookIntakeGitHubGiteeAndDedup(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	h := srv.Handler()

	// 1. GitHub Issue webhook
	ghPayload := `{"action":"opened","repository":{"full_name":"acme/flowdeck"},"issue":{"number":42,"title":"修复并发 SQLite 锁超时","body":"详见日志","html_url":"https://github.com/acme/flowdeck/issues/42","user":{"login":"octocat"},"labels":[{"name":"P0-high"}]}}`
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/intake/webhooks/github", strings.NewReader(ghPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"GITHUB_ISSUE"`) || !strings.Contains(w.Body.String(), `"HIGH"`) {
		t.Fatalf("github webhook failed: %d %s", w.Code, w.Body.String())
	}

	// 2. Re-delivering same GitHub Issue should deduplicate cleanly
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/intake/webhooks/github", strings.NewReader(ghPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"deduplicated":true`) {
		t.Fatalf("expected deduplicated=true, got %d %s", w.Code, w.Body.String())
	}

	// 3. Gitee Issue webhook
	giteePayload := `{"action":"open","project":{"path_with_namespace":"team/core"},"issue":{"number":"I9XYZ","title":"接入 Gitee Webhook 自动收口","body":"同步任务","html_url":"https://gitee.com/team/core/issues/I9XYZ","user":{"login":"dev_cn"}}}`
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/intake/webhooks/gitee", strings.NewReader(giteePayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"GITEE_ISSUE"`) {
		t.Fatalf("gitee webhook failed: %d %s", w.Code, w.Body.String())
	}
}

func TestM3WorkflowPackMCPAndChannelsAPI(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	h := srv.Handler()

	// 1. Create a custom MCP tool and a Feishu channel
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/tools", strings.NewReader(`{
		"name":"jira_get_issue",
		"description":"Read Jira ticket by key",
		"method":"GET",
		"urlTemplate":"https://jira.example.com/rest/api/3/issue/{{key}}",
		"inputSchemaJson":"{\"type\":\"object\",\"properties\":{\"key\":{\"type\":\"string\"}}}"
	}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"jira_get_issue"`) {
		t.Fatalf("create mcp tool failed: %d %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/channels", strings.NewReader(`{
		"name":"研发审批飞书群",
		"provider":"feishu",
		"webhookUrl":"https://open.feishu.cn/open-apis/bot/v2/hook/demo",
		"eventsCsv":"gate_waiting,done"
	}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"feishu"`) {
		t.Fatalf("create channel failed: %d %s", w.Code, w.Body.String())
	}

	// 2. Verify MCP JSON-RPC tools/list exposes both seeded and newly created tools
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/rpc", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "jira_get_issue") || !strings.Contains(w.Body.String(), "github_repo_info") {
		t.Fatalf("mcp tools/list failed: %d %s", w.Code, w.Body.String())
	}

	// 3. Export Workflow Pack
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/packs/export?scope=ALL&name=CoreDeliveryPack", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "flowdeck.pack/v1") {
		t.Fatalf("export pack failed: %d %s", w.Code, w.Body.String())
	}
	var exportResp struct {
		OK   bool            `json:"ok"`
		Data json.RawMessage `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &exportResp)

	// 4. Import Workflow Pack into a brand-new server DB
	db2, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	cfg2 := config.Default()
	cfg2.DataDir = t.TempDir()
	h2 := NewServer(cfg2, db2).Handler()

	importBody := `{"targetScope":"TEAM","pack":` + string(exportResp.Data) + `}`
	w = httptest.NewRecorder()
	h2.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/packs/import", strings.NewReader(importBody)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"importedMcpTools":2`) {
		t.Fatalf("import pack failed: %d %s", w.Code, w.Body.String())
	}
}

func TestDevFlowMigratedModulesAPI(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	h := srv.Handler()

	// 1. Projects & Multi-Repo
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/projects", strings.NewReader(`{"name":"Order Platform","code":"order-plat","scope":"TEAM","baseBranch":"main"}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"order-plat"`) {
		t.Fatalf("create project failed: %d %s", w.Code, w.Body.String())
	}
	var projResp struct {
		Data struct {
			UID string `json:"uid"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &projResp)

	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/projects/"+projResp.Data.UID+"/repos", strings.NewReader(`{"name":"order-api","repoRole":"BACKEND","repoPath":"/tmp/order-api","primaryRepo":true}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"order-api"`) {
		t.Fatalf("add repo failed: %d %s", w.Code, w.Body.String())
	}

	// 2. Skills Center
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/skills", strings.NewReader(`{"name":"SQL Safety Skill","contentMd":"# Always use parameterized queries"}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"SQL Safety Skill"`) {
		t.Fatalf("create skill failed: %d %s", w.Code, w.Body.String())
	}

	// 3. AI Chat Session + SSE streaming turn
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/chat/sessions", strings.NewReader(`{"title":"Architecture Q&A"}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("create chat session failed: %d %s", w.Code, w.Body.String())
	}
	var chatResp struct {
		Data struct {
			UID string `json:"uid"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &chatResp)

	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/chat/sessions/"+chatResp.Data.UID+"/messages", strings.NewReader(`{"content":"设计一下缓存失效方案","dryRun":true,"stream":true}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Type"), "text/event-stream") || !strings.Contains(w.Body.String(), "event: done") {
		t.Fatalf("chat stream failed: %d ct=%s body=%s", w.Code, w.Header().Get("Content-Type"), w.Body.String())
	}

	// 4. Autopilot Trigger -> auto-creates Inbox receipt
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/autopilots/apj_daily_review/trigger", strings.NewReader(`{}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("trigger autopilot failed: %d %s", w.Code, w.Body.String())
	}
	srv.AutopilotService().WaitIdle()

	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/inbox/unread-count", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"unreadCount":1`) {
		t.Fatalf("expected 1 unread inbox item after autopilot, got %d %s", w.Code, w.Body.String())
	}

	// 5. Analytics Overview
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/analytics/overview", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"totalRequirements"`) || !strings.Contains(w.Body.String(), `"estimatedCostUsd"`) {
		t.Fatalf("analytics overview failed: %d %s", w.Code, w.Body.String())
	}
}

func TestWorkspaceSessionLocalFirstAndTeamIntegration(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	defer srv.Close()
	h := srv.Handler()

	// 1. Create a free-form local Worktree Session (NO Requirement ticket needed!)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/sessions", strings.NewReader(`{"title":"实验：重构 Diff 高亮","agentCommand":"shell"}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"FREE"`) {
		t.Fatalf("create session failed: %d %s", w.Code, w.Body.String())
	}
	var sessResp struct {
		Data struct {
			UID          string `json:"uid"`
			WorktreePath string `json:"worktreePath"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &sessResp)

	// 2. Run agent inside Worktree (dryRun creates a real change) & verify live Diff excludes .flowdeck/
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/sessions/"+sessResp.Data.UID+"/agent", strings.NewReader(`{"prompt":"实现优化补丁","dryRun":true}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("run session agent failed: %d %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/sessions/"+sessResp.Data.UID, nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), ".flowdeck-demo") || strings.Contains(w.Body.String(), ".flowdeck/context.md") {
		t.Fatalf("expected clean diff without .flowdeck/ overlay files, got: %s", w.Body.String())
	}

	// 3. Publish local session to Team Space for review
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/sessions/"+sessResp.Data.UID+"/publish", strings.NewReader(`{"summary":"本地验证完成，提交团队审阅"}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"LOCAL_SESSION"`) {
		t.Fatalf("publish session failed: %d %s", w.Code, w.Body.String())
	}

	// 4. Resolved Capabilities Overlay returns merged Team + Local context & MCP JSON
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/capabilities/resolved", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "flowdeck-local") {
		t.Fatalf("resolved capabilities failed: %d %s", w.Code, w.Body.String())
	}
}

func TestOpenAPIImportMCPUpdateAndLocalSkillImport(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	defer srv.Close()
	h := srv.Handler()

	// 1. Health reports dbDriver
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/health", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"dbDriver":"sqlite"`) {
		t.Fatalf("expected dbDriver in health: %s", w.Body.String())
	}

	// 2. OpenAPI JSON preview -> returns candidates without writing to DB
	spec := `{"openapi":"3.0.0","info":{"title":"ERP API","version":"1.0"},"servers":[{"url":"https://api.example.com"}],"paths":{"/orders/{orderId}":{"get":{"operationId":"get_order","summary":"Query order","parameters":[{"name":"orderId","in":"path","required":true,"schema":{"type":"string"}},{"name":"detail","in":"query","required":false,"schema":{"type":"boolean"}}]}}}}`
	impPayload, _ := json.Marshal(map[string]any{
		"prefix":        "erp",
		"specJson":      spec,
		"selectedNames": []string{"erp_get_order"},
	})
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/tools/import-openapi/preview", bytes.NewReader(impPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ERP API"`) || !strings.Contains(w.Body.String(), `"erp_get_order"`) {
		t.Fatalf("openapi preview failed: %d %s", w.Code, w.Body.String())
	}

	// 2b. OpenAPI JSON selective batch import -> converts {id} to {{id}}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/mcp/tools/import-openapi", bytes.NewReader(impPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"erp_get_order"`) || !strings.Contains(w.Body.String(), `{{orderId}}`) {
		t.Fatalf("openapi import failed: %d %s", w.Code, w.Body.String())
	}
	var impResp struct {
		Data struct {
			ImportedCount int `json:"importedCount"`
			Tools         []struct {
				UID string `json:"uid"`
			} `json:"tools"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &impResp)
	if impResp.Data.ImportedCount != 1 || len(impResp.Data.Tools) != 1 {
		t.Fatalf("unexpected imported count: %+v", impResp.Data)
	}

	// 3. PATCH update MCP tool
	toolUID := impResp.Data.Tools[0].UID
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPatch, "/api/v1/mcp/tools/"+toolUID, strings.NewReader(`{"description":"Updated order query"}`)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"Updated order query"`) {
		t.Fatalf("patch mcp tool failed: %d %s", w.Code, w.Body.String())
	}

	// 4. Local SKILL.md import
	skillDir := filepath.Join(t.TempDir(), "go-mysql-spec")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatalf("mkdir skill dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("# Go MySQL Spec\nAlways use parameterized queries."), 0o644); err != nil {
		t.Fatalf("write SKILL.md: %v", err)
	}
	skPayload, _ := json.Marshal(map[string]string{"localPath": skillDir})
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/skills/import-local", bytes.NewReader(skPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"go-mysql-spec"`) || !strings.Contains(w.Body.String(), `"LOCAL_IMPORT"`) {
		t.Fatalf("import local skill failed: %d %s", w.Code, w.Body.String())
	}
}

func TestRequirementGroupChatAndNodeBotOverride(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	defer srv.Close()
	h := srv.Handler()

	// Find an existing bot to override onto the "design" node
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/bots", nil))
	var botsResp struct {
		Data []struct {
			UID  string `json:"uid"`
			Name string `json:"name"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &botsResp)
	if len(botsResp.Data) < 2 {
		t.Fatalf("expected at least 2 seeded bots, got %d", len(botsResp.Data))
	}
	overrideBot := botsResp.Data[len(botsResp.Data)-1]

	// 1. Launch group with per-node bot override (dryRun=true)
	launchBody, _ := json.Marshal(map[string]any{
		"title":       "订单接口增加 Redis 限流",
		"description": "按用户维度 100 QPS 限流并返回标准 429",
		"templateUid": "wft_mvp_3stage",
		"dryRun":      true,
		"nodeBotOverrides": map[string]string{
			"analyze": overrideBot.UID,
		},
	})
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/requirements/launch-group", bytes.NewReader(launchBody)))
	if w.Code != http.StatusOK {
		t.Fatalf("launch-group failed: %d %s", w.Code, w.Body.String())
	}
	var launchResp struct {
		Data struct {
			Requirement struct {
				UID string `json:"uid"`
			} `json:"requirement"`
			Run struct {
				UID string `json:"uid"`
			} `json:"run"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &launchResp)
	reqUID := launchResp.Data.Requirement.UID
	runUID := launchResp.Data.Run.UID
	if reqUID == "" || runUID == "" {
		t.Fatalf("missing reqUID/runUID in launch-group response: %s", w.Body.String())
	}

	// Wait until pipeline pauses at human_gate
	srv.workflow.WaitIdle()

	// 2. Verify group messages contain opening user msg, overridden bot output, and gate_card
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/requirements/"+reqUID+"/messages", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("list group messages failed: %d %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"msgKind":"gate_card"`) {
		t.Fatalf("expected gate_card in group messages, got: %s", body)
	}
	if !strings.Contains(body, overrideBot.UID) {
		t.Fatalf("expected overridden bot %s in group messages, got: %s", overrideBot.UID, body)
	}

	// 3. Post @mention message in the group chat and verify immediate agent reply
	msgBody, _ := json.Marshal(map[string]any{
		"content":       "请补充一下限流触发时的告警指标",
		"mentionBotUid": overrideBot.UID,
		"dryRun":        true,
	})
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/requirements/"+reqUID+"/messages", bytes.NewReader(msgBody)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"agentMessage"`) {
		t.Fatalf("post group @mention failed: %d %s", w.Code, w.Body.String())
	}

	// 4. Approve human gate from the group room -> completes pipeline & posts approval event
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/runs/"+runUID+"/decision", strings.NewReader(`{"decision":"APPROVE","comment":"LGTM"}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("approve gate failed: %d %s", w.Code, w.Body.String())
	}
	srv.workflow.WaitIdle()
}

func TestImportTeamAssetsToLocalSpace(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	defer srv.Close()
	h := srv.Handler()

	// 1. Download Team WorkflowTemplate into local PERSONAL space
	tplPayload := `{"originUid":"wft_team_std","name":"标准全流程研发","description":"PMO→Dev→QA","graphJson":"{\"nodes\":[{\"key\":\"dev\",\"name\":\"编码\",\"type\":\"ai\",\"role\":\"developer\"}]}"}`
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/local/import-from-team/template", strings.NewReader(tplPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"scope":"PERSONAL"`) || !strings.Contains(w.Body.String(), `"originUid":"wft_team_std"`) {
		t.Fatalf("import template failed: %d %s", w.Code, w.Body.String())
	}

	// 2. Download Team Bot config and rebind to local Codex CLI
	botPayload := `{"originUid":"bot_team_dev","name":"后端研发专家","roleKey":"developer","executorKind":"builtin_api","provider":"anthropic","systemPrompt":"You are a Go expert.","bindLocalCli":"codex"}`
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/local/import-from-team/bot", strings.NewReader(botPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"executorKind":"local_cli"`) || !strings.Contains(w.Body.String(), `"provider":"codex"`) || !strings.Contains(w.Body.String(), `"scope":"PERSONAL"`) {
		t.Fatalf("import bot to codex failed: %d %s", w.Code, w.Body.String())
	}

	// 3. Download Team Skill & MCP into local PERSONAL space
	skPayload := `{"code":"jenkins-cicd","name":"Jenkins CI/CD 规范","description":"构建部署标准","contentMd":"# Jenkins Spec"}`
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/local/import-from-team/skill", strings.NewReader(skPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"scope":"PERSONAL"`) {
		t.Fatalf("import skill failed: %d %s", w.Code, w.Body.String())
	}

	mcpPayload := `{"name":"jenkins_trigger_build","description":"触发 Jenkins 构建","method":"POST","urlTemplate":"http://jenkins/job/{{job}}/build"}`
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/local/import-from-team/mcp", strings.NewReader(mcpPayload)))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"scope":"PERSONAL"`) {
		t.Fatalf("import mcp failed: %d %s", w.Code, w.Body.String())
	}
}
