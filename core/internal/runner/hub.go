package runner

import (
	"context"
	"encoding/json"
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
	"gorm.io/gorm"
)

type pendingTask struct {
	emit func(executor.StreamEvent)
	done chan TaskOutcome
}

type TaskOutcome struct {
	OK    bool
	Error string
	Diff  *worktree.DiffSnapshot
}

type connectedRunner struct {
	uid           string
	name          string
	ownerUserUID  string
	ownerUsername string
	scope         domain.Scope
	tags          []string
	conn          *websocket.Conn
	writeMu       sync.Mutex
	busy          bool
}

func (c *connectedRunner) send(f Frame) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return c.conn.WriteJSON(f)
}

func (c *connectedRunner) hasTag(tag string) bool {
	tag = strings.ToLower(strings.TrimSpace(tag))
	if tag == "" {
		return true
	}
	for _, t := range c.tags {
		if strings.ToLower(strings.TrimSpace(t)) == tag {
			return true
		}
	}
	return false
}

// Hub manages all reverse-WebSocket-connected Runners (both Personal Local Runners and Shared Team Runners).
type Hub struct {
	db       *gorm.DB
	upgrader websocket.Upgrader

	mu      sync.RWMutex
	runners map[string]*connectedRunner
	pending map[string]*pendingTask
}

func NewHub(db *gorm.DB) *Hub {
	return &Hub{
		db: db,
		upgrader: websocket.Upgrader{
			ReadBufferSize:  8192,
			WriteBufferSize: 8192,
			CheckOrigin:     func(r *http.Request) bool { return true },
		},
		runners: make(map[string]*connectedRunner),
		pending: make(map[string]*pendingTask),
	}
}

func (h *Hub) HandleWebSocket(w http.ResponseWriter, r *http.Request, user *domain.User) {
	conn, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	// First frame must be "register"
	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	var reg Frame
	if err := conn.ReadJSON(&reg); err != nil || reg.Type != FrameRegister {
		_ = conn.WriteJSON(Frame{Type: FrameTaskResult, OK: false, Error: "first frame must be register"})
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	runnerUID := strings.TrimSpace(reg.RunnerUID)
	if runnerUID == "" {
		runnerUID = "rnr_" + uuid.NewString()[:8]
	}
	name := strings.TrimSpace(reg.Name)
	if name == "" {
		name = runnerUID
	}
	scope := reg.Scope
	if scope != domain.ScopeTeam {
		scope = domain.ScopePersonal
	}
	ownerUID := ""
	ownerUsername := ""
	if user != nil {
		ownerUID = user.UID
		ownerUsername = user.Username
		// Only ADMIN or MAINTAINER can register a shared TEAM runner.
		if scope == domain.ScopeTeam && user.Role != domain.RoleAdmin && user.Role != domain.RoleMaintainer {
			scope = domain.ScopePersonal
		}
	}

	capsJSON := ""
	if reg.Capabilities != nil {
		if b, err := json.Marshal(reg.Capabilities); err == nil {
			capsJSON = string(b)
		}
	}
	now := time.Now().UTC()
	h.upsertRunnerDB(domain.RunnerNode{
		UID:              runnerUID,
		Name:             name,
		OwnerUserUID:     ownerUID,
		OwnerUsername:    ownerUsername,
		Scope:            scope,
		TagsCSV:          strings.Join(reg.Tags, ","),
		CapabilitiesJSON: capsJSON,
		Status:           "ONLINE",
		LastHeartbeatAt:  now,
	})

	cr := &connectedRunner{
		uid:           runnerUID,
		name:          name,
		ownerUserUID:  ownerUID,
		ownerUsername: ownerUsername,
		scope:         scope,
		tags:          reg.Tags,
		conn:          conn,
	}

	h.mu.Lock()
	h.runners[runnerUID] = cr
	h.mu.Unlock()

	defer func() {
		h.mu.Lock()
		if cur, ok := h.runners[runnerUID]; ok && cur == cr {
			delete(h.runners, runnerUID)
		}
		h.mu.Unlock()
		_ = h.db.Model(&domain.RunnerNode{}).Where("uid = ?", runnerUID).Update("status", "OFFLINE").Error
	}()

	if err := cr.send(Frame{
		Type:         FrameRegistered,
		RunnerUID:    runnerUID,
		HeartbeatSec: 15,
		OK:           true,
	}); err != nil {
		return
	}

	for {
		var frame Frame
		if err := conn.ReadJSON(&frame); err != nil {
			return
		}
		switch frame.Type {
		case FrameHeartbeat:
			st := "ONLINE"
			if cr.busy {
				st = "BUSY"
			}
			_ = h.db.Model(&domain.RunnerNode{}).Where("uid = ?", runnerUID).Updates(map[string]any{
				"status":            st,
				"last_heartbeat_at": time.Now().UTC(),
			}).Error
			_ = cr.send(Frame{Type: FrameHeartbeatAck, RunnerUID: runnerUID, OK: true})

		case FrameEvent:
			if frame.Event != nil && frame.DispatchID != "" {
				h.mu.RLock()
				pt := h.pending[frame.DispatchID]
				h.mu.RUnlock()
				if pt != nil && pt.emit != nil {
					pt.emit(*frame.Event)
				}
			}

		case FrameTaskResult:
			if frame.DispatchID != "" {
				h.mu.Lock()
				pt := h.pending[frame.DispatchID]
				delete(h.pending, frame.DispatchID)
				h.mu.Unlock()
				if pt != nil {
					select {
					case pt.done <- TaskOutcome{OK: frame.OK, Error: frame.Error, Diff: frame.Diff}:
					default:
					}
				}
			}
		}
	}
}

func (h *Hub) upsertRunnerDB(node domain.RunnerNode) {
	var existing domain.RunnerNode
	if err := h.db.Where("uid = ?", node.UID).First(&existing).Error; err == nil {
		_ = h.db.Model(&existing).Updates(map[string]any{
			"name":              node.Name,
			"owner_user_uid":    node.OwnerUserUID,
			"owner_username":    node.OwnerUsername,
			"scope":             node.Scope,
			"tags_csv":          node.TagsCSV,
			"capabilities_json": node.CapabilitiesJSON,
			"status":            node.Status,
			"last_heartbeat_at": node.LastHeartbeatAt,
		}).Error
		return
	}
	_ = h.db.Create(&node).Error
}

// SelectRunner picks the best online runner: personal runner for ownerUsername matching tag first, then shared TEAM runner.
func (h *Hub) SelectRunner(ownerUsername, requiredTag string) *connectedRunner {
	h.mu.RLock()
	defer h.mu.RUnlock()

	ownerUsername = strings.ToLower(strings.TrimSpace(ownerUsername))
	var teamMatch, anyMatch *connectedRunner

	for _, r := range h.runners {
		if !r.hasTag(requiredTag) {
			continue
		}
		if ownerUsername != "" && r.scope == domain.ScopePersonal && strings.ToLower(r.ownerUsername) == ownerUsername {
			return r
		}
		if r.scope == domain.ScopeTeam && teamMatch == nil {
			teamMatch = r
		}
		if anyMatch == nil {
			anyMatch = r
		}
	}
	if teamMatch != nil {
		return teamMatch
	}
	return anyMatch
}

func (h *Hub) OnlineCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.runners)
}

// Dispatch sends an execution request to an online runner and streams events back until completion.
func (h *Hub) Dispatch(
	ctx context.Context,
	ownerUsername, requiredTag string,
	localKind domain.ExecutorKind,
	req executor.ExecutionRequest,
	captureDiff bool,
	emit func(executor.StreamEvent),
) (*TaskOutcome, error) {
	target := h.SelectRunner(ownerUsername, requiredTag)
	if target == nil {
		return nil, fmt.Errorf("no online runner matching tag %q (start `flowdeck-core --mode=runner` or connect desktop Local Runner)", requiredTag)
	}

	dispatchID := "dsp_" + uuid.NewString()[:8]
	pt := &pendingTask{
		emit: emit,
		done: make(chan TaskOutcome, 1),
	}

	h.mu.Lock()
	h.pending[dispatchID] = pt
	target.busy = true
	h.mu.Unlock()

	_ = h.db.Model(&domain.RunnerNode{}).Where("uid = ?", target.uid).Update("status", "BUSY").Error

	defer func() {
		h.mu.Lock()
		delete(h.pending, dispatchID)
		target.busy = false
		h.mu.Unlock()
		_ = h.db.Model(&domain.RunnerNode{}).Where("uid = ?", target.uid).Update("status", "ONLINE").Error
	}()

	if emit != nil {
		emit(executor.StreamEvent{
			Type:    "tool_call",
			Content: fmt.Sprintf("已派发任务至在线 Runner「%s」(%s, tags=%s)", target.name, target.scope, strings.Join(target.tags, ",")),
			Meta:    map[string]any{"runnerUid": target.uid, "runnerName": target.name, "dispatchId": dispatchID},
		})
	}

	if err := target.send(Frame{
		Type:         FrameDispatch,
		DispatchID:   dispatchID,
		ExecutorKind: localKind,
		Request:      &req,
		CaptureDiff:  captureDiff,
		RepoPath:     req.WorkDir,
	}); err != nil {
		return nil, fmt.Errorf("send dispatch to runner %s: %w", target.name, err)
	}

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case outcome := <-pt.done:
		if !outcome.OK {
			return &outcome, fmt.Errorf("runner %s failed: %s", target.name, outcome.Error)
		}
		return &outcome, nil
	}
}

// RemoteExecutor adapts Hub to the standard executor.AgentExecutor interface for domain.ExecutorRemoteRunner.
type RemoteExecutor struct {
	Hub *Hub
}

func (e *RemoteExecutor) Kind() domain.ExecutorKind {
	return domain.ExecutorRemoteRunner
}

func (e *RemoteExecutor) Execute(ctx context.Context, req executor.ExecutionRequest, emit func(executor.StreamEvent)) error {
	if e.Hub == nil {
		return fmt.Errorf("runner hub is not configured")
	}
	tag := ""
	owner := ""
	if req.Env != nil {
		tag = req.Env["FLOWDECK_TARGET_RUNNER_TAG"]
		owner = req.Env["FLOWDECK_OWNER_USER"]
	}
	localKind := domain.ExecutorLocalCLI
	if req.Provider == "ollama" {
		localKind = domain.ExecutorLocalOllama
	} else if req.Provider == "openai" || req.Provider == "anthropic" {
		localKind = domain.ExecutorBuiltinAPI
	}
	_, err := e.Hub.Dispatch(ctx, owner, tag, localKind, req, false, emit)
	return err
}
