package service

import (
	"sync"
	"time"
)

const (
	maxHistoryPerRun      = 4000
	maxIdleBrokerChannels = 256
	idleChannelTTL        = 15 * time.Minute
)

// RunEvent is streamed over SSE to connected clients watching a WorkflowRun.
type RunEvent struct {
	Seq       int64          `json:"seq"`
	RunUID    string         `json:"runUid"`
	StageUID  string         `json:"stageUid,omitempty"`
	NodeKey   string         `json:"nodeKey,omitempty"`
	Type      string         `json:"type"` // thinking | tool_call | text | diff | usage | stage_status | gate_waiting | comment | done | error
	Content   string         `json:"content,omitempty"`
	Meta      map[string]any `json:"meta,omitempty"`
	Timestamp string         `json:"timestamp"`
}

type runChannel struct {
	seq          int64
	history      []RunEvent
	subs         map[chan RunEvent]struct{}
	terminal     bool
	lastActivity time.Time
}

// EventBroker manages per-run SSE fan-out with bounded history replay for late subscribers.
type EventBroker struct {
	mu       sync.RWMutex
	channels map[string]*runChannel
}

func NewEventBroker() *EventBroker {
	return &EventBroker{
		channels: make(map[string]*runChannel),
	}
}

func (b *EventBroker) Publish(runUID string, ev RunEvent) {
	now := time.Now().UTC()
	b.mu.Lock()
	rc, ok := b.channels[runUID]
	if !ok {
		rc = &runChannel{
			subs: make(map[chan RunEvent]struct{}),
		}
		b.channels[runUID] = rc
	}
	rc.seq++
	rc.lastActivity = now
	ev.Seq = rc.seq
	ev.RunUID = runUID
	if ev.Timestamp == "" {
		ev.Timestamp = now.Format(time.RFC3339Nano)
	}
	if ev.Type == "done" || ev.Type == "error" {
		rc.terminal = true
	}
	rc.history = append(rc.history, ev)
	if len(rc.history) > maxHistoryPerRun {
		rc.history = rc.history[len(rc.history)-maxHistoryPerRun:]
	}
	subs := make([]chan RunEvent, 0, len(rc.subs))
	for ch := range rc.subs {
		subs = append(subs, ch)
	}
	if len(b.channels) > maxIdleBrokerChannels {
		b.pruneIdleLocked(now)
	}
	b.mu.Unlock()

	for _, ch := range subs {
		select {
		case ch <- ev:
		default:
			// Drop if slow consumer buffer is full; client can re-sync via GET /runs/{uid}.
		}
	}
}

func (b *EventBroker) Subscribe(runUID string) ([]RunEvent, <-chan RunEvent, func()) {
	now := time.Now().UTC()
	b.mu.Lock()
	rc, ok := b.channels[runUID]
	if !ok {
		rc = &runChannel{
			subs:         make(map[chan RunEvent]struct{}),
			lastActivity: now,
		}
		b.channels[runUID] = rc
	}
	rc.lastActivity = now
	history := make([]RunEvent, len(rc.history))
	copy(history, rc.history)

	ch := make(chan RunEvent, 128)
	rc.subs[ch] = struct{}{}
	b.mu.Unlock()

	unsub := func() {
		b.mu.Lock()
		if cur, exists := b.channels[runUID]; exists {
			delete(cur.subs, ch)
			if len(cur.subs) == 0 && (cur.terminal || len(cur.history) == 0) {
				delete(b.channels, runUID)
			}
		}
		b.mu.Unlock()
	}
	return history, ch, unsub
}

func (b *EventBroker) pruneIdleLocked(now time.Time) {
	for id, rc := range b.channels {
		if len(rc.subs) == 0 && now.Sub(rc.lastActivity) > idleChannelTTL {
			delete(b.channels, id)
		}
	}
}
