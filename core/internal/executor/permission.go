package executor

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// PermissionMode controls how AI coding agents execute edits, shell commands, and MCP tools.
//   - "review": Request Review — read-only planning; write/exec tools require explicit user click approval.
//   - "auto":   Auto (default) — smoothly edits & runs inside workspace; escalatable to turbo on block.
//   - "turbo":  Turbo — full unrestricted local execution (--dangerously-skip-permissions / bypass sandbox).
type PermissionMode string

const (
	PermissionReview PermissionMode = "review"
	PermissionAuto   PermissionMode = "auto"
	PermissionTurbo  PermissionMode = "turbo"
)

func NormalizePermissionMode(raw string, readOnly bool) PermissionMode {
	if readOnly {
		return PermissionReview
	}
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "review", "request_review", "plan", "readonly", "read_only":
		return PermissionReview
	case "turbo", "full", "bypass", "danger":
		return PermissionTurbo
	default:
		return PermissionAuto
	}
}

type PermissionDecision string

const (
	DecisionAllowOnce   PermissionDecision = "allow_once"
	DecisionAllowAlways PermissionDecision = "allow_always"
	DecisionDeny        PermissionDecision = "deny"
)

type PendingPermission struct {
	ID         string    `json:"id"`
	StreamID   string    `json:"streamId,omitempty"`
	RunUID     string    `json:"runUid,omitempty"`
	ToolName   string    `json:"toolName"`
	ToolKind   string    `json:"toolKind,omitempty"`
	Title      string    `json:"title,omitempty"`
	Summary    string    `json:"summary,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
	decisionCh chan PermissionDecision
}

// PermissionBroker coordinates live interactive mid-stream tool approval requests
// (used by ACP agents in Request Review mode) between backend executors and UI buttons.
type PermissionBroker struct {
	mu      sync.Mutex
	pending map[string]*PendingPermission
}

var defaultPermissionBroker = &PermissionBroker{
	pending: make(map[string]*PendingPermission),
}

// GlobalPermissionBroker returns the singleton interactive approval broker shared across executors and API handlers.
func GlobalPermissionBroker() *PermissionBroker {
	return defaultPermissionBroker
}

// Request registers a live approval prompt and blocks until the user decides, ctx cancels, or timeout elapses.
func (b *PermissionBroker) Request(
	ctx context.Context,
	req PendingPermission,
	onCreated func(PendingPermission),
) PermissionDecision {
	if req.ID == "" {
		req.ID = "perm_" + uuid.NewString()[:10]
	}
	if req.CreatedAt.IsZero() {
		req.CreatedAt = time.Now().UTC()
	}
	req.decisionCh = make(chan PermissionDecision, 1)

	b.mu.Lock()
	if b.pending == nil {
		b.pending = make(map[string]*PendingPermission)
	}
	b.pending[req.ID] = &req
	b.mu.Unlock()

	defer func() {
		b.mu.Lock()
		delete(b.pending, req.ID)
		b.mu.Unlock()
	}()

	if onCreated != nil {
		onCreated(req)
	}

	timer := time.NewTimer(5 * time.Minute)
	defer timer.Stop()

	select {
	case dec := <-req.decisionCh:
		return dec
	case <-ctx.Done():
		return DecisionDeny
	case <-timer.C:
		return DecisionDeny
	}
}

// Decide resolves a pending interactive approval request by ID. Returns false if not found or already resolved.
func (b *PermissionBroker) Decide(id string, decision PermissionDecision) bool {
	b.mu.Lock()
	p, ok := b.pending[strings.TrimSpace(id)]
	if ok {
		delete(b.pending, strings.TrimSpace(id))
	}
	b.mu.Unlock()
	if !ok || p == nil {
		return false
	}
	select {
	case p.decisionCh <- decision:
	default:
	}
	return true
}

// ListPending returns currently awaiting interactive approval requests (optionally filtered by runUID).
func (b *PermissionBroker) ListPending(runUID string) []PendingPermission {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]PendingPermission, 0, len(b.pending))
	for _, p := range b.pending {
		if runUID != "" && p.RunUID != runUID {
			continue
		}
		cp := *p
		cp.decisionCh = nil
		out = append(out, cp)
	}
	return out
}
