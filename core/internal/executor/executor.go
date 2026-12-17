package executor

import (
	"context"
	"fmt"
	"os/exec"
	"runtime"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

type AttachmentRef struct {
	UID     string `json:"uid"`
	Name    string `json:"name"`
	Path    string `json:"path"`
	Mime    string `json:"mime"`
	Size    int64  `json:"size"`
	IsImage bool   `json:"isImage"`
}

type ExecutionRequest struct {
	RunUID          string
	StageUID        string
	NodeKey         string
	NodeName        string
	Prompt          string
	WorkDir         string
	SystemPrompt    string
	Provider        string
	Model           string
	BaseURL         string
	APIKeyEnv       string
	MCPConfigPath   string
	ResumeSessionID     string
	Attachments         []AttachmentRef
	ReadOnly            bool
	PermissionMode      PermissionMode
	InteractiveApproval bool
	DryRun              bool
	Attempt             int
	Env                 map[string]string
}

type StreamEvent struct {
	Type    string         `json:"type"` // thinking | tool_call | tool_result | text | diff | usage | session_id | stage_status | gate_waiting | done | error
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
	ID                string        `json:"id,omitempty"`
	Name              string        `json:"name"`
	Vendor            string        `json:"vendor,omitempty"`
	Description       string        `json:"description,omitempty"`
	Command           string        `json:"command"`
	Category          string        `json:"category,omitempty"` // cli_agent | local_llm | runtime
	Protocol          AgentProtocol `json:"protocol,omitempty"` // claude_stream | codex_json | acp | cli_stdio
	SupportsMCP       bool          `json:"supportsMcp,omitempty"`
	SupportsStreaming bool          `json:"supportsStreaming,omitempty"`
	InstallHint       string        `json:"installHint,omitempty"`
	Available         bool          `json:"available"`
	Path              string        `json:"path,omitempty"`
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
	tools := make([]LocalToolStatus, 0, len(BuiltinAgentCatalog)+4)

	for _, spec := range BuiltinAgentCatalog {
		matchedCmd, path, avail := ResolveSpecBinary(spec)
		tools = append(tools, LocalToolStatus{
			ID:                spec.ID,
			Name:              spec.Name,
			Vendor:            spec.Vendor,
			Description:       spec.Description,
			Command:           matchedCmd,
			Category:          "cli_agent",
			Protocol:          spec.Protocol,
			SupportsMCP:       spec.SupportsMCP,
			SupportsStreaming: spec.SupportsStreaming,
			InstallHint:       spec.InstallHint,
			Available:         avail,
			Path:              path,
		})
	}

	runtimes := []struct {
		id       string
		name     string
		cmd      string
		category string
	}{
		{id: "ollama", name: "Ollama (Local LLM)", cmd: "ollama", category: "local_llm"},
		{id: "npx", name: "Node npx (MCP)", cmd: "npx", category: "runtime"},
		{id: "uvx", name: "Python uvx (MCP)", cmd: "uvx", category: "runtime"},
		{id: "git", name: "Git", cmd: "git", category: "runtime"},
	}
	ollamaAvail := false
	for _, r := range runtimes {
		path, err := exec.LookPath(r.cmd)
		avail := err == nil && path != ""
		if r.cmd == "ollama" && avail {
			ollamaAvail = true
		}
		tools = append(tools, LocalToolStatus{
			ID:        r.id,
			Name:      r.name,
			Command:   r.cmd,
			Category:  r.category,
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
