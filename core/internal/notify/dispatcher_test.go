package notify

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestPluggableChannelDispatchAllProviders(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}

	providers := []string{"feishu", "wecom", "dingtalk", "slack", "webhook"}
	for _, p := range providers {
		if err := db.Create(&domain.NotificationChannel{
			UID:        "chn_" + p,
			SpaceUID:   "spc_personal_default",
			Scope:      domain.ScopePersonal,
			Name:       "Channel " + p,
			Provider:   p,
			WebhookURL: "http://mock.notify/" + p,
			EventsCSV:  "gate_waiting,done",
			Enabled:    true,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}

	var mu sync.Mutex
	received := map[string]string{}
	client := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			b, _ := io.ReadAll(r.Body)
			mu.Lock()
			received[strings.TrimPrefix(r.URL.Path, "/")] = string(b)
			mu.Unlock()
			rec := httptest.NewRecorder()
			rec.WriteHeader(http.StatusOK)
			_, _ = rec.WriteString(`{"ok":true}`)
			return rec.Result(), nil
		}),
	}

	disp := NewDispatcher(db, client)
	errs := disp.Dispatch(context.Background(), EventPayload{
		EventType:        "gate_waiting",
		RequirementCode:  "FD-101",
		RequirementTitle: "可视化 Diff 审阅",
		RunUID:           "run_abc123",
		BranchName:       "flowdeck/run_abc123",
		Status:           "WAITING_APPROVAL",
		Summary:          "等待审批",
	})
	if len(errs) != 0 {
		t.Fatalf("unexpected dispatch errors: %v", errs)
	}
	if len(received) != 5 {
		t.Fatalf("expected 5 notifications sent, got %d", len(received))
	}
	if !strings.Contains(received["feishu"], `"interactive"`) {
		t.Fatalf("unexpected feishu payload: %s", received["feishu"])
	}
	if !strings.Contains(received["wecom"], `"markdown"`) {
		t.Fatalf("unexpected wecom payload: %s", received["wecom"])
	}
	if !strings.Contains(received["slack"], `"blocks"`) {
		t.Fatalf("unexpected slack payload: %s", received["slack"])
	}
}
