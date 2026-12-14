package runner

import (
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/worktree"
)

const (
	FrameRegister     = "register"
	FrameRegistered   = "registered"
	FrameHeartbeat    = "heartbeat"
	FrameHeartbeatAck = "heartbeat_ack"
	FrameDispatch     = "dispatch"
	FrameEvent        = "event"
	FrameTaskResult   = "task_result"
)

// Frame is the JSON message envelope exchanged over the Runner reverse WebSocket channel.
type Frame struct {
	Type         string                     `json:"type"`
	DispatchID   string                     `json:"dispatchId,omitempty"`
	RunnerUID    string                     `json:"runnerUid,omitempty"`
	Name         string                     `json:"name,omitempty"`
	Scope        domain.Scope               `json:"scope,omitempty"`
	Tags         []string                   `json:"tags,omitempty"`
	Capabilities *executor.LocalCapabilities `json:"capabilities,omitempty"`
	Status       string                     `json:"status,omitempty"`
	ExecutorKind domain.ExecutorKind        `json:"executorKind,omitempty"`
	Request      *executor.ExecutionRequest `json:"request,omitempty"`
	CaptureDiff  bool                       `json:"captureDiff,omitempty"`
	RepoPath     string                     `json:"repoPath,omitempty"`
	Event        *executor.StreamEvent      `json:"event,omitempty"`
	OK           bool                       `json:"ok,omitempty"`
	Error        string                     `json:"error,omitempty"`
	Diff         *worktree.DiffSnapshot     `json:"diff,omitempty"`
	HeartbeatSec int                        `json:"heartbeatSec,omitempty"`
}
