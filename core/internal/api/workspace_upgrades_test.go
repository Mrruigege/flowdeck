package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestWorkspaceUpgrades_Attachments_ResetNative_GitCommit(t *testing.T) {
	tmp := t.TempDir()
	db, err := store.OpenSQLite(filepath.Join(tmp, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{Mode: config.ModeLocal, Addr: "127.0.0.1:0", DataDir: tmp}
	srv := NewServer(cfg, db)
	h := srv.Handler()

	// 1. Attachment upload + download + traversal guard
	rawPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x01}
	upBody, _ := json.Marshal(map[string]any{
		"name":       "error shot.png",
		"mime":       "image/png",
		"dataBase64": "data:image/png;base64," + base64.StdEncoding.EncodeToString(rawPNG),
	})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/attachments", bytes.NewReader(upBody)))
	if w.Code != http.StatusOK {
		t.Fatalf("upload attachment failed: %d %s", w.Code, w.Body.String())
	}
	var attResp struct {
		Data struct {
			UID     string `json:"uid"`
			Path    string `json:"path"`
			IsImage bool   `json:"isImage"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &attResp); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(attResp.Data.UID, "att_") || !attResp.Data.IsImage || attResp.Data.Path == "" {
		t.Fatalf("unexpected attachment response: %+v", attResp.Data)
	}

	w2 := httptest.NewRecorder()
	h.ServeHTTP(w2, httptest.NewRequest(http.MethodGet, "/api/v1/attachments/"+attResp.Data.UID, nil))
	if w2.Code != http.StatusOK || !bytes.Equal(w2.Body.Bytes(), rawPNG) {
		t.Fatalf("get attachment mismatch: code=%d len=%d", w2.Code, w2.Body.Len())
	}

	wBad := httptest.NewRecorder()
	h.ServeHTTP(wBad, httptest.NewRequest(http.MethodGet, "/api/v1/attachments/bad_uid", nil))
	if wBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid attachment uid, got %d", wBad.Code)
	}

	// 2. Chat native session reset + terminal takeover command builder
	sess := domain.ChatSession{
		UID:                   "cht_test01",
		SpaceUID:              "spc_personal_default",
		Scope:                 domain.ScopePersonal,
		BotUID:                "bot_local_coder",
		BotName:               "Coder",
		Title:                 "Test",
		NativeSessionID:       "sess-abc-123",
		NativeSessionProvider: "claude",
	}
	if err := db.Create(&sess).Error; err != nil {
		t.Fatal(err)
	}
	if cmd := buildTerminalTakeoverCmd("claude", "sess-abc-123"); cmd != "claude --resume sess-abc-123" {
		t.Fatalf("unexpected claude takeover cmd: %q", cmd)
	}
	if cmd := buildTerminalTakeoverCmd("codex", "thr-456"); cmd != "codex resume thr-456" {
		t.Fatalf("unexpected codex takeover cmd: %q", cmd)
	}
	wReset := httptest.NewRecorder()
	h.ServeHTTP(wReset, httptest.NewRequest(http.MethodPost, "/api/v1/chat/sessions/cht_test01/reset-native", strings.NewReader("{}")))
	if wReset.Code != http.StatusOK {
		t.Fatalf("reset native failed: %d %s", wReset.Code, wReset.Body.String())
	}
	var refreshed domain.ChatSession
	_ = db.Where("uid = ?", "cht_test01").First(&refreshed).Error
	if refreshed.NativeSessionID != "" {
		t.Fatalf("expected cleared nativeSessionId, got %q", refreshed.NativeSessionID)
	}

	// 3. Git Commit Draft + Local Commit on a real temporary Git repository
	repoDir := filepath.Join(tmp, "repo")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		t.Fatal(err)
	}
	runGit := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repoDir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	runGit("init", "-b", "main")
	runGit("config", "user.email", "test@flowdeck.local")
	runGit("config", "user.name", "FlowDeck Test")
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("# Demo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "README.md")
	runGit("commit", "-m", "chore: init")
	if err := os.WriteFile(filepath.Join(repoDir, "hello.txt"), []byte("hello flowdeck\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	req := domain.Requirement{
		UID:      "req_git01",
		Code:     "FD-999",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Title:    "修复登录接口超时",
		RepoPath: repoDir,
	}
	_ = db.Create(&req).Error
	run := domain.WorkflowRun{
		UID:            "run_git01",
		RequirementUID: req.UID,
		SpaceUID:       "spc_personal_default",
		Scope:          domain.ScopePersonal,
		RepoPath:       repoDir,
		WorktreePath:   repoDir,
		BranchName:     "main",
		Status:         "COMPLETED",
	}
	_ = db.Create(&run).Error

	wDraft := httptest.NewRecorder()
	h.ServeHTTP(wDraft, httptest.NewRequest(http.MethodPost, "/api/v1/runs/run_git01/git/commit-draft", strings.NewReader("{}")))
	if wDraft.Code != http.StatusOK {
		t.Fatalf("commit-draft failed: %d %s", wDraft.Code, wDraft.Body.String())
	}
	if !strings.Contains(wDraft.Body.String(), "fix: 修复登录接口超时") || !strings.Contains(wDraft.Body.String(), "hello.txt") {
		t.Fatalf("unexpected commit-draft body: %s", wDraft.Body.String())
	}

	wCommit := httptest.NewRecorder()
	h.ServeHTTP(wCommit, httptest.NewRequest(http.MethodPost, "/api/v1/runs/run_git01/git/commit-push", strings.NewReader(`{"message":"fix: 修复登录接口超时","push":false}`)))
	if wCommit.Code != http.StatusOK {
		t.Fatalf("commit-push (local) failed: %d %s", wCommit.Code, wCommit.Body.String())
	}
	if !strings.Contains(wCommit.Body.String(), `"committed":true`) {
		t.Fatalf("expected committed=true, got %s", wCommit.Body.String())
	}
}
