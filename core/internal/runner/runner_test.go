package runner

import (
	"context"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/store"
	"github.com/gorilla/websocket"
)

// pipeListener lets us run a real http.Server + gorilla/websocket completely in memory (zero TCP sockets).
type pipeListener struct {
	ch     chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func newPipeListener() *pipeListener {
	return &pipeListener{
		ch:     make(chan net.Conn, 8),
		closed: make(chan struct{}),
	}
}

func (p *pipeListener) Accept() (net.Conn, error) {
	select {
	case c := <-p.ch:
		return c, nil
	case <-p.closed:
		return nil, net.ErrClosed
	}
}

func (p *pipeListener) Close() error {
	p.once.Do(func() { close(p.closed) })
	return nil
}

func (p *pipeListener) Addr() net.Addr { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0} }

func (p *pipeListener) DialContext(ctx context.Context, _, _ string) (net.Conn, error) {
	client, server := net.Pipe()
	select {
	case p.ch <- server:
		return client, nil
	case <-p.closed:
		_ = client.Close()
		_ = server.Close()
		return nil, net.ErrClosed
	case <-ctx.Done():
		_ = client.Close()
		_ = server.Close()
		return nil, ctx.Err()
	}
}

func TestRunnerReverseWebSocketDispatchAndStream(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	hub := NewHub(db)

	pl := newPipeListener()
	defer pl.Close()

	user := &domain.User{
		UID:      "usr_dev_test",
		Username: "developer",
		Role:     domain.RoleMember,
	}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hub.HandleWebSocket(w, r, user)
		}),
	}
	go srv.Serve(pl)
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	agent := NewAgent(AgentConfig{
		ServerURL: "http://pipe.local",
		RunnerUID: "rnr_laptop_01",
		Name:      "Dev MacBook Pro",
		Scope:     domain.ScopePersonal,
		Tags:      []string{"local", "mac"},
		DataDir:   t.TempDir(),
		Dialer: &websocket.Dialer{
			NetDialContext: pl.DialContext,
		},
	}, executor.NewRegistry())

	agentDone := make(chan error, 1)
	go func() {
		agentDone <- agent.RunOnce(ctx)
	}()

	// Wait for runner to register
	deadline := time.Now().Add(3 * time.Second)
	for hub.OnlineCount() == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if hub.OnlineCount() != 1 {
		t.Fatalf("expected 1 online runner, got %d", hub.OnlineCount())
	}

	// Verify DB row marked ONLINE
	var node domain.RunnerNode
	if err := db.Where("uid = ?", "rnr_laptop_01").First(&node).Error; err != nil {
		t.Fatalf("runner node not persisted: %v", err)
	}
	if node.Status != "ONLINE" || node.OwnerUsername != "developer" {
		t.Fatalf("unexpected runner node: %+v", node)
	}

	// Dispatch dryRun execution via RemoteExecutor adapter
	remoteExec := &RemoteExecutor{Hub: hub}
	var streamed strings.Builder
	err = remoteExec.Execute(context.Background(), executor.ExecutionRequest{
		RunUID:   "run_ws_test",
		NodeKey:  "analyze",
		NodeName: "远程派发分析",
		Prompt:   "analyze feature",
		DryRun:   true,
		Env: map[string]string{
			"FLOWDECK_OWNER_USER":        "developer",
			"FLOWDECK_TARGET_RUNNER_TAG": "local",
		},
	}, func(ev executor.StreamEvent) {
		if ev.Type == "text" {
			streamed.WriteString(ev.Content)
		}
	})
	if err != nil {
		t.Fatalf("remote dispatch failed: %v", err)
	}
	if !strings.Contains(streamed.String(), "技术分析与实施方案") {
		t.Fatalf("expected streamed output from runner, got: %q", streamed.String())
	}

	// Cancel runner and verify OFFLINE status update
	cancel()
	<-agentDone
	time.Sleep(50 * time.Millisecond)
	_ = db.Where("uid = ?", "rnr_laptop_01").First(&node).Error
	if node.Status != "OFFLINE" {
		t.Fatalf("expected runner OFFLINE after disconnect, got %s", node.Status)
	}
}
