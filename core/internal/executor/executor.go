package executor

import (
	"context"
	"fmt"
	"os/exec"
	"runtime"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

type ExecutionRequest struct {
	RunUID        string
	StageUID      string
	NodeKey       string
	NodeName      string
	Prompt        string
	WorkDir       string
	SystemPrompt  string
	Provider      string
	Model         string
	BaseURL       string
	APIKeyEnv     string
	MCPConfigPath string
	ReadOnly      bool
	DryRun        bool
	Attempt       int
	Env           map[string]string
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
	Category  string `json:"category,omitempty"` // cli_agent | local_llm | runtime
	Available bool   `json:"available"`
	Path      string `json:"path,omitempty"`
}

type LocalCapabilities struct {
	OS           string            `json:"os"`
	Arch         string            `json:"arch"`
	Tools        []LocalToolStatus `json:"tools"`
	OllamaModels []string          `json:"ollamaModels,omitempty"`
}

// ProbeLocalCapabilities checks which local AI CLIs and dev tools are installed on the current host.
func ProbeLocalCapabilities() LocalCapabilities {
	EnsureShellPATH()
	candidates := []struct {
		name     string
		cmd      string
		category string
	}{
		{name: "Claude Code CLI", cmd: "claude", category: "cli_agent"},
		{name: "Codex CLI", cmd: "codex", category: "cli_agent"},
		{name: "Gemini CLI", cmd: "gemini", category: "cli_agent"},
		{name: "Aider CLI", cmd: "aider", category: "cli_agent"},
		{name: "OpenCode CLI", cmd: "opencode", category: "cli_agent"},
		{name: "Ollama (Local LLM)", cmd: "ollama", category: "local_llm"},
		{name: "Node npx (MCP)", cmd: "npx", category: "runtime"},
		{name: "Python uvx (MCP)", cmd: "uvx", category: "runtime"},
		{name: "Git", cmd: "git", category: "runtime"},
	}
	tools := make([]LocalToolStatus, 0, len(candidates))
	ollamaAvail := false
	for _, c := range candidates {
		path, err := exec.LookPath(c.cmd)
		avail := err == nil && path != ""
		if c.cmd == "ollama" && avail {
			ollamaAvail = true
		}
		tools = append(tools, LocalToolStatus{
			Name:      c.name,
			Command:   c.cmd,
			Category:  c.category,
			Available: avail,
			Path:      path,
		})
	}
	var ollamaModels []string
	if ollamaAvail {
		ollamaModels = ProbeOllamaModels()
	}
	return LocalCapabilities{
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
		Tools:        tools,
		OllamaModels: ollamaModels,
	}
}
