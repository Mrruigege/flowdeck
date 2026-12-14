package executor

import (
	"context"
	"fmt"
	"os/exec"
	"runtime"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

type ExecutionRequest struct {
	RunUID       string
	StageUID     string
	NodeKey      string
	NodeName     string
	Prompt       string
	WorkDir      string
	SystemPrompt string
	Provider     string
	Model        string
	BaseURL      string
	APIKeyEnv    string
	DryRun       bool
	Attempt      int
	Env          map[string]string
}

type StreamEvent struct {
	Type    string         `json:"type"` // thinking | tool_call | text | diff | usage | stage_status | gate_waiting | done | error
	Content string         `json:"content"`
	Meta    map[string]any `json:"meta,omitempty"`
}

// AgentExecutor is the unified execution abstraction across Built-in API, Local CLI, Local Ollama, and Remote Runner.
type AgentExecutor interface {
	Kind() domain.ExecutorKind
	Execute(ctx context.Context, req ExecutionRequest, emit func(StreamEvent)) error
}

// Registry maps each domain.ExecutorKind to its concrete AgentExecutor implementation.
type Registry struct {
	executors map[domain.ExecutorKind]AgentExecutor
	demo      *DemoExecutor
}

func NewRegistry() *Registry {
	r := &Registry{
		executors: make(map[domain.ExecutorKind]AgentExecutor),
		demo:      &DemoExecutor{},
	}
	r.Register(NewBuiltinAPIExecutor(nil))
	r.Register(NewLocalCLIExecutor())
	r.Register(NewLocalOllamaExecutor(nil))
	return r
}

func (r *Registry) Register(exec AgentExecutor) {
	r.executors[exec.Kind()] = exec
}

func (r *Registry) Resolve(kind domain.ExecutorKind, dryRun bool) (AgentExecutor, error) {
	if dryRun {
		return r.demo, nil
	}
	exec, ok := r.executors[kind]
	if !ok {
		return nil, fmt.Errorf("unsupported executor kind %q (remote_runner requires M2 WebSocket Hub; enable dry-run to preview locally)", kind)
	}
	return exec, nil
}

type LocalToolStatus struct {
	Name      string `json:"name"`
	Command   string `json:"command"`
	Available bool   `json:"available"`
	Path      string `json:"path,omitempty"`
}

type LocalCapabilities struct {
	OS    string            `json:"os"`
	Arch  string            `json:"arch"`
	Tools []LocalToolStatus `json:"tools"`
}

// ProbeLocalCapabilities checks which local AI CLIs and dev tools are installed on the current host.
func ProbeLocalCapabilities() LocalCapabilities {
	candidates := []struct {
		name string
		cmd  string
	}{
		{name: "Claude Code CLI", cmd: "claude"},
		{name: "Codex CLI", cmd: "codex"},
		{name: "Gemini CLI", cmd: "gemini"},
		{name: "Ollama (Local LLM)", cmd: "ollama"},
		{name: "Git", cmd: "git"},
	}
	tools := make([]LocalToolStatus, 0, len(candidates))
	for _, c := range candidates {
		path, err := exec.LookPath(c.cmd)
		tools = append(tools, LocalToolStatus{
			Name:      c.name,
			Command:   c.cmd,
			Available: err == nil && path != "",
			Path:      path,
		})
	}
	return LocalCapabilities{
		OS:    runtime.GOOS,
		Arch:  runtime.GOARCH,
		Tools: tools,
	}
}
