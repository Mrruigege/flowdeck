package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestTeamServer_PrivateChatIsolationAndAdminToken(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	srv := NewServer(&config.Config{Mode: config.ModeServer, DBDriver: "mysql", DataDir: t.TempDir()}, db)
	h := srv.Handler()

	// Register two team members: alice & bob
	register := func(username string) string {
		body := map[string]string{"username": username, "displayName": username, "password": "secret"}
		raw, _ := json.Marshal(body)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", bytes.NewReader(raw)))
		if w.Code != http.StatusOK {
			t.Fatalf("register %s failed: %d %s", username, w.Code, w.Body.String())
		}
		var env struct {
			Data struct {
				Token string `json:"token"`
			} `json:"data"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &env)
		return env.Data.Token
	}

	aliceTok := register("alice_team")
	bobTok := register("bob_team")

	// Alice creates a private chat session in Team Space
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/v1/chat/sessions", bytes.NewBufferString(`{"title":"Alice 私有对话"}`))
	reqCreate.Header.Set("Authorization", "Bearer "+aliceTok)
	wCreate := httptest.NewRecorder()
	h.ServeHTTP(wCreate, reqCreate)
	if wCreate.Code != http.StatusOK {
		t.Fatalf("alice create chat failed: %d %s", wCreate.Code, wCreate.Body.String())
	}
	var created struct {
		Data domain.ChatSession `json:"data"`
	}
	_ = json.Unmarshal(wCreate.Body.Bytes(), &created)

	// Bob lists chat sessions -> must see 0 (isolated by user_uid!)
	reqListBob := httptest.NewRequest(http.MethodGet, "/api/v1/chat/sessions", nil)
	reqListBob.Header.Set("Authorization", "Bearer "+bobTok)
	wListBob := httptest.NewRecorder()
	h.ServeHTTP(wListBob, reqListBob)
	var bobList struct {
		Data []domain.ChatSession `json:"data"`
	}
	_ = json.Unmarshal(wListBob.Body.Bytes(), &bobList)
	if len(bobList.Data) != 0 {
		t.Fatalf("expected bob to see 0 of alice's private sessions, got %d", len(bobList.Data))
	}

	// Bob tries to read Alice's chat messages -> 403 Forbidden
	reqMsgsBob := httptest.NewRequest(http.MethodGet, "/api/v1/chat/sessions/"+created.Data.UID+"/messages", nil)
	reqMsgsBob.Header.Set("Authorization", "Bearer "+bobTok)
	wMsgsBob := httptest.NewRecorder()
	h.ServeHTTP(wMsgsBob, reqMsgsBob)
	if wMsgsBob.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when bob accesses alice's private session, got %d", wMsgsBob.Code)
	}

	// Alice issues a long-lived runner token
	reqTok := httptest.NewRequest(http.MethodPost, "/api/v1/auth/tokens", bytes.NewBufferString(`{"label":"cloud-runner","ttlDays":60}`))
	reqTok.Header.Set("Authorization", "Bearer "+aliceTok)
	wTok := httptest.NewRecorder()
	h.ServeHTTP(wTok, reqTok)
	if wTok.Code != http.StatusOK {
		t.Fatalf("issue token failed: %d %s", wTok.Code, wTok.Body.String())
	}
}

func TestLocalImportTeamMCPServerProxyAndMemory(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	srv := NewServer(&config.Config{Mode: config.ModeLocal, DBDriver: "sqlite", DataDir: t.TempDir()}, db)
	h := srv.Handler()

	// Option A: Import a Team HTTP->MCP Gateway Group as a local remote HTTP MCP server with user's Bearer token
	payload := `{
		"name": "团队 · Jenkins CI/CD",
		"description": "通过团队 MCP 网关代理调用 Jenkins（密钥留存云端）",
		"transport": "http",
		"url": "http://127.0.0.1:18421/api/v1/mcp/rpc?group=jenkins",
		"bearerToken": "fdt_user_demo_token",
		"autoSync": false
	}`
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/local/import-from-team/mcp-server", bytes.NewBufferString(payload)))
	if w.Code != http.StatusOK {
		t.Fatalf("import mcp-server failed: %d %s", w.Code, w.Body.String())
	}
	var env struct {
		Data struct {
			Server  domain.MCPServer `json:"server"`
			Updated bool             `json:"updated"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &env)
	if env.Data.Server.Transport != "http" || env.Data.Server.URL != "http://127.0.0.1:18421/api/v1/mcp/rpc?group=jenkins" {
		t.Fatalf("unexpected imported mcp server: %+v", env.Data.Server)
	}
	if !bytes.Contains([]byte(env.Data.Server.HeadersJSON), []byte("Bearer fdt_user_demo_token")) {
		t.Fatalf("expected Authorization Bearer header injected, got %q", env.Data.Server.HeadersJSON)
	}

	// Re-importing same name updates cleanly instead of duplicating
	w2 := httptest.NewRecorder()
	h.ServeHTTP(w2, httptest.NewRequest(http.MethodPost, "/api/v1/local/import-from-team/mcp-server", bytes.NewBufferString(payload)))
	var env2 struct {
		Data struct {
			Updated bool `json:"updated"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w2.Body.Bytes(), &env2)
	if !env2.Data.Updated {
		t.Fatalf("expected second import with same name to update cleanly")
	}

	// Import Team Memory into Local Space
	memPayload := `{"originUid":"mem_team_001","category":"GUIDELINE","title":"团队 API 错误码规范","content":"统一返回 ok/data/error 结构"}`
	wm := httptest.NewRecorder()
	h.ServeHTTP(wm, httptest.NewRequest(http.MethodPost, "/api/v1/local/import-from-team/memory", bytes.NewBufferString(memPayload)))
	if wm.Code != http.StatusOK {
		t.Fatalf("import memory failed: %d %s", wm.Code, wm.Body.String())
	}
}

func TestTeamRequirementOwnershipAndMemberAnalytics(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	srv := NewServer(&config.Config{Mode: config.ModeServer, DBDriver: "mysql", DataDir: t.TempDir()}, db)
	h := srv.Handler()

	register := func(username, displayName string) (string, string) {
		body := map[string]string{"username": username, "displayName": displayName, "password": "secret"}
		raw, _ := json.Marshal(body)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", bytes.NewReader(raw)))
		if w.Code != http.StatusOK {
			t.Fatalf("register %s failed: %d %s", username, w.Code, w.Body.String())
		}
		var env struct {
			Data struct {
				Token string      `json:"token"`
				User  domain.User `json:"user"`
			} `json:"data"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &env)
		return env.Data.Token, env.Data.User.UID
	}

	aliceTok, aliceUID := register("alice_owner", "Alice")
	bobTok, bobUID := register("bob_dev", "Bob")

	// 1. Alice creates a project assigned to Bob
	projBody := map[string]string{
		"name":     "Payments API",
		"scope":    "TEAM",
		"ownerUid": bobUID,
	}
	rawProj, _ := json.Marshal(projBody)
	reqProj := httptest.NewRequest(http.MethodPost, "/api/v1/projects", bytes.NewReader(rawProj))
	reqProj.Header.Set("Authorization", "Bearer "+aliceTok)
	wProj := httptest.NewRecorder()
	h.ServeHTTP(wProj, reqProj)
	if wProj.Code != http.StatusOK {
		t.Fatalf("create project failed: %d %s", wProj.Code, wProj.Body.String())
	}
	var projEnv struct {
		Data domain.Project `json:"data"`
	}
	_ = json.Unmarshal(wProj.Body.Bytes(), &projEnv)
	if projEnv.Data.OwnerUID != bobUID || projEnv.Data.OwnerName != "Bob" {
		t.Fatalf("expected project owner Bob (%s), got %s (%s)", bobUID, projEnv.Data.OwnerName, projEnv.Data.OwnerUID)
	}

	// 2. Alice launches a requirement assigned to Bob with Alice as reviewer
	reqBody := map[string]any{
		"projectUid":  projEnv.Data.UID,
		"title":       "接入支付网关",
		"assigneeUid": bobUID,
		"reviewerUid": aliceUID,
	}
	rawReq, _ := json.Marshal(reqBody)
	httpReq := httptest.NewRequest(http.MethodPost, "/api/v1/requirements", bytes.NewReader(rawReq))
	httpReq.Header.Set("Authorization", "Bearer "+aliceTok)
	wReq := httptest.NewRecorder()
	h.ServeHTTP(wReq, httpReq)
	if wReq.Code != http.StatusOK {
		t.Fatalf("create requirement failed: %d %s", wReq.Code, wReq.Body.String())
	}
	var reqEnv struct {
		Data domain.Requirement `json:"data"`
	}
	_ = json.Unmarshal(wReq.Body.Bytes(), &reqEnv)
	if reqEnv.Data.AssigneeUID != bobUID || reqEnv.Data.Assignee != "Bob" {
		t.Fatalf("expected assignee Bob, got %+v", reqEnv.Data)
	}
	if reqEnv.Data.CreatorUID != aliceUID || reqEnv.Data.ReviewerUID != aliceUID {
		t.Fatalf("expected creator/reviewer Alice, got creator=%s reviewer=%s", reqEnv.Data.CreatorUID, reqEnv.Data.ReviewerUID)
	}

	// 3. Bob reassigns the requirement to Alice via PATCH -> verify audit system message
	patchBody := map[string]string{"assigneeUid": aliceUID}
	rawPatch, _ := json.Marshal(patchBody)
	httpPatch := httptest.NewRequest(http.MethodPatch, "/api/v1/requirements/"+reqEnv.Data.UID, bytes.NewReader(rawPatch))
	httpPatch.Header.Set("Authorization", "Bearer "+bobTok)
	wPatch := httptest.NewRecorder()
	h.ServeHTTP(wPatch, httpPatch)
	if wPatch.Code != http.StatusOK {
		t.Fatalf("patch requirement failed: %d %s", wPatch.Code, wPatch.Body.String())
	}
	var updatedEnv struct {
		Data domain.Requirement `json:"data"`
	}
	_ = json.Unmarshal(wPatch.Body.Bytes(), &updatedEnv)
	if updatedEnv.Data.AssigneeUID != aliceUID || updatedEnv.Data.Assignee != "Alice" {
		t.Fatalf("expected reassigned to Alice, got %+v", updatedEnv.Data)
	}
	var sysCount int64
	db.Model(&domain.RequirementMessage{}).Where("requirement_uid = ? AND sender_type = ?", reqEnv.Data.UID, "system").Count(&sysCount)
	if sysCount == 0 {
		t.Fatalf("expected ownership handoff system message in requirement group room")
	}

	// 4. Analytics overview includes MemberStats with Alice owning 1 requirement
	httpAn := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/overview", nil)
	httpAn.Header.Set("Authorization", "Bearer "+aliceTok)
	wAn := httptest.NewRecorder()
	h.ServeHTTP(wAn, httpAn)
	if wAn.Code != http.StatusOK {
		t.Fatalf("analytics overview failed: %d %s", wAn.Code, wAn.Body.String())
	}
	var anEnv struct {
		Data struct {
			MemberStats []struct {
				UserUID      string `json:"userUid"`
				DisplayName  string `json:"displayName"`
				AssignedReqs int    `json:"assignedReqs"`
			} `json:"memberStats"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wAn.Body.Bytes(), &anEnv)
	foundAlice := false
	for _, m := range anEnv.Data.MemberStats {
		if m.UserUID == aliceUID && m.AssignedReqs == 1 {
			foundAlice = true
		}
	}
	if !foundAlice {
		t.Fatalf("expected Alice with 1 assigned requirement in memberStats, got %+v", anEnv.Data.MemberStats)
	}
}
