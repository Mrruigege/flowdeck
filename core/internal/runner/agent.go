package runner

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/worktree"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

type AgentConfig struct {
	ServerURL string
	Token     string
	RunnerUID string
	Name      string
	Scope     domain.Scope
	Tags      []string
	DataDir   string
	Dialer    *websocket.Dialer // Optional custom dialer (useful for tests & proxies)
}

// Agent connects outbound via reverse WebSocket to a Team Server Hub and executes dispatched tasks locally.
type Agent struct {
	cfg      AgentConfig
	registry *executor.Registry
	wtMgr    *worktree.Manager

	mu        sync.RWMutex
	connected bool
	lastErr   string
	runnerUID string
}

func NewAgent(cfg AgentConfig, reg *executor.Registry) *Agent {
	if reg == nil {
		reg = executor.NewRegistry()
	}
	if strings.TrimSpace(cfg.RunnerUID) == "" {
		cfg.RunnerUID = "rnr_" + uuid.NewString()[:8]
	}
	if cfg.Scope != domain.ScopeTeam {
		cfg.Scope = domain.ScopePersonal
	}
	if len(cfg.Tags) == 0 {
		cfg.Tags = []string{"local"}
	}
	return &Agent{
		cfg:       cfg,
		registry:  reg,
		wtMgr:     worktree.NewManager(cfg.DataDir),
		runnerUID: cfg.RunnerUID,
	}
}

type AgentStatus struct {
	Connected bool     `json:"connected"`
	ServerURL string   `json:"serverUrl"`
	RunnerUID string   `json:"runnerUid"`
	Name      string   `json:"name"`
	Tags      []string `json:"tags"`
	LastError string   `json:"lastError,omitempty"`
}

func (a *Agent) Status() AgentStatus {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return AgentStatus{
		Connected: a.connected,
		ServerURL: a.cfg.ServerURL,
		RunnerUID: a.runnerUID,
		Name:      a.cfg.Name,
		Tags:      a.cfg.Tags,
		LastError: a.lastErr,
	}
}

// RunOnce establishes one reverse WebSocket session and runs until disconnected or ctx is cancelled.
func (a *Agent) RunOnce(ctx context.Context) error {
	wsURL, err := buildWSURL(a.cfg.ServerURL)
	if err != nil {
		a.setErr(err.Error())
		return err
	}

	dialer := a.cfg.Dialer
	if dialer == nil {
		dialer = websocket.DefaultDialer
	}
	headers := http.Header{}
	if strings.TrimSpace(a.cfg.Token) != "" {
		headers.Set("Authorization", "Bearer "+strings.TrimSpace(a.cfg.Token))
	}

	conn, _, err := dialer.DialContext(ctx, wsURL, headers)
	if err != nil {
		a.setErr(err.Error())
		return fmt.Errorf("dial runner ws (%s): %w", wsURL, err)
	}
	defer conn.Close()

	var writeMu sync.Mutex
	sendFrame := func(f Frame) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
		return conn.WriteJSON(f)
	}

	caps := executor.ProbeLocalCapabilities()
	if err := sendFrame(Frame{
		Type:         FrameRegister,
		RunnerUID:    a.cfg.RunnerUID,
		Name:         a.cfg.Name,
		Scope:        a.cfg.Scope,
		Tags:         a.cfg.Tags,
		Capabilities: &caps,
	}); err != nil {
		a.setErr(err.Error())
		return err
	}

	var ack Frame
	if err := conn.ReadJSON(&ack); err != nil || ack.Type != FrameRegistered || !ack.OK {
		msg := "registration rejected"
		if err != nil {
			msg = err.Error()
		} else if ack.Error != "" {
			msg = ack.Error
		}
		a.setErr(msg)
		return fmt.Errorf("runner register failed: %s", msg)
	}

	a.mu.Lock()
	a.connected = true
	a.lastErr = ""
	if ack.RunnerUID != "" {
		a.runnerUID = ack.RunnerUID
	}
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		a.connected = false
		a.mu.Unlock()
	}()

	hbSec := ack.HeartbeatSec
	if hbSec <= 0 {
		hbSec = 15
	}

	hbCtx, cancelHB := context.WithCancel(ctx)
	defer cancelHB()

	// Close conn on ctx cancel to unblock ReadJSON cleanly.
	go func() {
		<-hbCtx.Done()
		_ = conn.Close()
	}()

	go func() {
		ticker := time.NewTicker(time.Duration(hbSec) * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-hbCtx.Done():
				return
			case <-ticker.C:
				if err := sendFrame(Frame{Type: FrameHeartbeat, RunnerUID: a.runnerUID}); err != nil {
					return
				}
			}
		}
	}()

	for {
		var frame Frame
		if err := conn.ReadJSON(&frame); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			a.setErr(err.Error())
			return err
		}
		switch frame.Type {
		case FrameDispatch:
			go a.handleDispatch(hbCtx, frame, sendFrame)
		case FrameHeartbeatAck:
			// Healthy
		}
	}
}

func (a *Agent) handleDispatch(ctx context.Context, frame Frame, sendFrame func(Frame) error) {
	if frame.Request == nil {
		_ = sendFrame(Frame{Type: FrameTaskResult, DispatchID: frame.DispatchID, OK: false, Error: "missing execution request"})
		return
	}
	req := *frame.Request
	kind := frame.ExecutorKind
	if kind == "" {
		kind = domain.ExecutorLocalCLI
	}

	emit := func(ev executor.StreamEvent) {
		_ = sendFrame(Frame{
			Type:       FrameEvent,
			DispatchID: frame.DispatchID,
			Event:      &ev,
		})
	}

	// If local repoPath was specified, isolate work in a local worktree so local repo stays clean.
	var baseCommit string
	if strings.TrimSpace(frame.RepoPath) != "" && a.cfg.DataDir != "" {
		if ws, err := a.wtMgr.Create(ctx, frame.RepoPath, req.RunUID+"_"+frame.DispatchID); err == nil {
			req.WorkDir = ws.WorktreePath
			baseCommit = ws.BaseCommit
		}
	}

	execImpl, err := a.registry.Resolve(kind, req.DryRun)
	if err != nil {
		_ = sendFrame(Frame{Type: FrameTaskResult, DispatchID: frame.DispatchID, OK: false, Error: err.Error()})
		return
	}

	if err := execImpl.Execute(ctx, req, emit); err != nil {
		_ = sendFrame(Frame{Type: FrameTaskResult, DispatchID: frame.DispatchID, OK: false, Error: err.Error()})
		return
	}

	var diffSnap *worktree.DiffSnapshot
	if frame.CaptureDiff && req.WorkDir != "" {
		if snap, err := a.wtMgr.CaptureDiff(ctx, req.WorkDir, baseCommit); err == nil {
			diffSnap = snap
		}
	}

	_ = sendFrame(Frame{
		Type:       FrameTaskResult,
		DispatchID: frame.DispatchID,
		OK:         true,
		Diff:       diffSnap,
	})
}

// RunWithReconnect keeps the runner connected with exponential backoff until ctx is cancelled.
func (a *Agent) RunWithReconnect(ctx context.Context) {
	backoff := 1 * time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		err := a.RunOnce(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < 15*time.Second {
				backoff *= 2
			}
		} else {
			backoff = 1 * time.Second
		}
	}
}

func (a *Agent) setErr(msg string) {
	a.mu.Lock()
	a.lastErr = msg
	a.mu.Unlock()
}

func buildWSURL(serverURL string) (string, error) {
	s := strings.TrimRight(strings.TrimSpace(serverURL), "/")
	if s == "" {
		return "", fmt.Errorf("serverURL is empty")
	}
	switch {
	case strings.HasPrefix(s, "https://"):
		s = "wss://" + strings.TrimPrefix(s, "https://")
	case strings.HasPrefix(s, "http://"):
		s = "ws://" + strings.TrimPrefix(s, "http://")
	case !strings.HasPrefix(s, "ws://") && !strings.HasPrefix(s, "wss://"):
		s = "ws://" + s
	}
	if !strings.HasSuffix(s, "/api/v1/runners/ws") {
		s += "/api/v1/runners/ws"
	}
	return s, nil
}
