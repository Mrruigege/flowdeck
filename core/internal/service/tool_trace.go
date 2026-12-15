package service

import (
	"fmt"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/executor"
)

// ToolStep is the persisted structured record of one MCP or local Tool invocation
// rendered inside cc-connect / Feishu-style agent cards.
type ToolStep struct {
	ID      string `json:"id,omitempty"`
	Kind    string `json:"kind"` // "mcp" | "tool"
	Server  string `json:"server,omitempty"`
	Name    string `json:"name"`
	Summary string `json:"summary,omitempty"`
	Status  string `json:"status"` // "running" | "done" | "error"
	Output  string `json:"output,omitempty"`
}

// TraceCollector aggregates streaming thinking, local tool calls, and MCP tool calls
// so both live cards and persisted history messages show a clean structured trace.
type TraceCollector struct {
	thinking strings.Builder
	steps    []ToolStep
	byID     map[string]int
}

func NewTraceCollector() *TraceCollector {
	return &TraceCollector{
		byID: make(map[string]int),
	}
}

func (c *TraceCollector) Observe(ev executor.StreamEvent) {
	switch ev.Type {
	case "thinking":
		t := strings.TrimSpace(ev.Content)
		if t == "" || strings.HasPrefix(t, "[stderr]") {
			return
		}
		if c.thinking.Len() < 4000 {
			c.thinking.WriteString(ev.Content)
		}
	case "tool_call":
		if internal, ok := ev.Meta["internal"].(bool); ok && internal {
			return
		}
		id, _ := ev.Meta["id"].(string)
		kind, _ := ev.Meta["kind"].(string)
		if kind == "" {
			kind = "tool"
		}
		server, _ := ev.Meta["server"].(string)
		name, _ := ev.Meta["tool"].(string)
		if name == "" {
			name = ev.Content
		}
		summary, _ := ev.Meta["summary"].(string)
		status, _ := ev.Meta["status"].(string)
		if status == "" {
			status = "running"
		}
		if id != "" {
			if idx, exists := c.byID[id]; exists {
				if summary != "" {
					c.steps[idx].Summary = summary
				}
				if status != "" {
					c.steps[idx].Status = status
				}
				return
			}
		}
		step := ToolStep{
			ID:      id,
			Kind:    kind,
			Server:  server,
			Name:    name,
			Summary: summary,
			Status:  status,
		}
		c.steps = append(c.steps, step)
		if id != "" {
			c.byID[id] = len(c.steps) - 1
		}
	case "tool_result":
		id, _ := ev.Meta["id"].(string)
		status, _ := ev.Meta["status"].(string)
		if status == "" {
			if isErr, ok := ev.Meta["isError"].(bool); ok && isErr {
				status = "error"
			} else {
				status = "done"
			}
		}
		if id != "" {
			if idx, exists := c.byID[id]; exists {
				c.steps[idx].Status = status
				if strings.TrimSpace(ev.Content) != "" {
					c.steps[idx].Output = strings.TrimSpace(ev.Content)
				}
				return
			}
		}
		// Fallback: update last running step
		for i := len(c.steps) - 1; i >= 0; i-- {
			if c.steps[i].Status == "running" {
				c.steps[i].Status = status
				if strings.TrimSpace(ev.Content) != "" {
					c.steps[i].Output = strings.TrimSpace(ev.Content)
				}
				break
			}
		}
	}
}

// Finalize marks any still-running steps as done (unless failed) and returns copies.
func (c *TraceCollector) Finalize(failed bool) ([]ToolStep, string) {
	out := make([]ToolStep, len(c.steps))
	copy(out, c.steps)
	for i := range out {
		if out[i].Status == "running" {
			if failed {
				out[i].Status = "error"
			} else {
				out[i].Status = "done"
			}
		}
	}
	return out, strings.TrimSpace(c.thinking.String())
}

// FormatSummary returns a compact summary string for logging.
func (c *TraceCollector) FormatSummary() string {
	mcpCnt, toolCnt := 0, 0
	for _, s := range c.steps {
		if s.Kind == "mcp" {
			mcpCnt++
		} else {
			toolCnt++
		}
	}
	return fmt.Sprintf("tools=%d mcp=%d", toolCnt, mcpCnt)
}
