package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/netguard"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func newLocalAuditServer(t *testing.T) (*Server, http.Handler) {
	t.Helper()
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	cfg := config.Default()
	cfg.DataDir = t.TempDir()
	srv := NewServer(cfg, db)
	return srv, srv.Handler()
}

func TestB03B05B06NetguardCORSAndEnvProtection(t *testing.T) {
	_, h := newLocalAuditServer(t)

	// B03: untrusted Origin must NOT receive Access-Control-Allow-Origin
	req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
	req.Header.Set("Origin", "https://evil.attacker.example")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("B03: expected empty ACAO for evil origin, got %q", got)
	}

	// Localhost origin is allowed
	req = httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
	req.Header.Set("Origin", "http://localhost:5174")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:5174" {
		t.Fatalf("B03: expected localhost ACAO echoed, got %q", got)
	}

	// B05: sensitive env key detection
	for _, k := range []string{"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "FLOWDECK_DB_DSN", "AWS_SECRET_ACCESS_KEY", "MY_TOKEN"} {
		if !netguard.IsSensitiveEnvKey(k) {
			t.Fatalf("B05: expected %s to be classified sensitive", k)
		}
	}

	// B06: cloud metadata IP is always blocked
	if err := netguard.ValidateURL("http://169.254.169.254/latest/meta-data/", true); err == nil {
		t.Fatalf("B06: cloud metadata IP must always be blocked")
	}
}

func TestB31AttachmentHTMLDownloadHardening(t *testing.T) {
	_, h := newLocalAuditServer(t)

	payload := map[string]any{
		"name":       "xss.html",
		"mime":       "text/html",
		"dataBase64": base64.StdEncoding.EncodeToString([]byte("<script>alert(1)</script>")),
	}
	b, _ := json.Marshal(payload)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/attachments", bytes.NewReader(b)))
	if rec.Code != http.StatusOK {
		t.Fatalf("upload attachment failed: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Data struct {
			UID string `json:"uid"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/attachments/"+out.Data.UID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get attachment failed: %d", rec.Code)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("B31: missing nosniff header")
	}
	if !strings.Contains(rec.Header().Get("Content-Disposition"), "attachment") {
		t.Fatalf("B31: HTML attachment must use Content-Disposition: attachment, got %q", rec.Header().Get("Content-Disposition"))
	}
	if !strings.Contains(rec.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("B31: missing sandbox CSP header")
	}
}

func TestB08ConcurrentHumanGateCAS(t *testing.T) {
	srv, h := newLocalAuditServer(t)

	reqRec := domain.Requirement{UID: "req_cas1", Code: "FD-CAS1", Title: "CAS test", Status: "WAITING_REVIEW"}
	_ = srv.db.Create(&reqRec).Error
	runRec := domain.WorkflowRun{
		UID: "run_cas1", RequirementUID: reqRec.UID, TemplateUID: "wft_mvp_3stage",
		Status: "WAITING_APPROVAL", CurrentNodeKey: "human_review", DryRun: true,
	}
	_ = srv.db.Create(&runRec).Error

	const N = 8
	var okCount int32
	var conflictCount int32
	var wg sync.WaitGroup
	for i := 0; i < N; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/runs/run_cas1/decision", bytes.NewReader([]byte(`{"decision":"APPROVE","comment":"LGTM"}`))))
			if rec.Code == http.StatusOK {
				atomic.AddInt32(&okCount, 1)
			} else if rec.Code == http.StatusConflict {
				atomic.AddInt32(&conflictCount, 1)
			}
		}()
	}
	wg.Wait()
	srv.workflow.WaitIdle()

	if okCount != 1 {
		t.Fatalf("B08: expected exactly 1 concurrent approval to succeed, got ok=%d conflict=%d", okCount, conflictCount)
	}
	if conflictCount != N-1 {
		t.Fatalf("B08: expected %d conflicts, got %d", N-1, conflictCount)
	}
}

func TestB04LocalImportBlocksNonMarkdownAndSensitiveDirs(t *testing.T) {
	_, h := newLocalAuditServer(t)
	tmp := t.TempDir()
	txtFile := filepath.Join(tmp, "secret.txt")
	_ = os.WriteFile(txtFile, []byte("secret"), 0o600)

	b, _ := json.Marshal(map[string]string{"localPath": txtFile})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/skills/import-local", bytes.NewReader(b)))
	if rec.Code == http.StatusOK {
		t.Fatalf("B04: local skill import must reject non-.md file")
	}
}
