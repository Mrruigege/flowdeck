package executor

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

// LocalCLIExecutor invokes locally installed AI CLIs (claude, codex, gemini, or custom binaries)
// inside the isolated Git Worktree and streams their stdout/stderr into StreamEvents.
type LocalCLIExecutor struct {
	// BinaryOverrides allows tests or users to remap a provider binary name (e.g. "claude" -> stub script).
	BinaryOverrides map[string]string
}

func NewLocalCLIExecutor() *LocalCLIExecutor {
	return &LocalCLIExecutor{
		BinaryOverrides: make(map[string]string),
	}
}

func (e *LocalCLIExecutor) Kind() domain.ExecutorKind {
	return domain.ExecutorLocalCLI
}

func (e *LocalCLIExecutor) Execute(ctx context.Context, req ExecutionRequest, emit func(StreamEvent)) error {
	provider := strings.ToLower(strings.TrimSpace(req.Provider))
	if provider == "" {
		provider = "claude"
	}

	binName, args := e.buildCommand(provider, req)
	resolvedBin, err := exec.LookPath(binName)
	if err != nil {
		return fmt.Errorf("local CLI %q not found in PATH (install %s or enable dry-run mode): %w", binName, provider, err)
	}

	emit(StreamEvent{
		Type:    "tool_call",
		Content: fmt.Sprintf("启动本机 CLI: %s (WorkDir=%s)", binName, fallbackStr(req.WorkDir, ".")),
		Meta:    map[string]any{"provider": provider, "binary": resolvedBin, "workDir": req.WorkDir},
	})

	cmd := exec.CommandContext(ctx, resolvedBin, args...)
	if strings.TrimSpace(req.WorkDir) != "" {
		cmd.Dir = req.WorkDir
	}
	cmd.Env = os.Environ()
	for k, v := range req.Env {
		cmd.Env = append(cmd.Env, fmt.Sprintf("%s=%s", k, v))
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start local CLI %s: %w", binName, err)
	}

	var wg sync.WaitGroup
	var mu sync.Mutex
	safeEmit := func(ev StreamEvent) {
		mu.Lock()
		defer mu.Unlock()
		emit(ev)
	}

	wg.Add(2)
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			line := sc.Text()
			if provider == "claude" {
				if parsed := parseClaudeStreamLine(line, safeEmit); parsed {
					continue
				}
			}
			if line != "" {
				safeEmit(StreamEvent{Type: "text", Content: line + "\n"})
			}
		}
	}()

	var stderrBuf strings.Builder
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 0, 32*1024), 1024*1024)
		for sc.Scan() {
			line := sc.Text()
			if line != "" {
				stderrBuf.WriteString(line)
				stderrBuf.WriteByte('\n')
				safeEmit(StreamEvent{Type: "thinking", Content: "[stderr] " + line})
			}
		}
	}()

	wg.Wait()
	if err := cmd.Wait(); err != nil {
		detail := strings.TrimSpace(stderrBuf.String())
		if detail != "" {
			return fmt.Errorf("local CLI %s exited with error: %w (%s)", binName, err, detail)
		}
		return fmt.Errorf("local CLI %s exited with error: %w", binName, err)
	}
	return nil
}

func (e *LocalCLIExecutor) buildCommand(provider string, req ExecutionRequest) (string, []string) {
	bin := provider
	if override, ok := e.BinaryOverrides[provider]; ok && override != "" {
		bin = override
	}

	fullPrompt := req.Prompt
	if strings.TrimSpace(req.SystemPrompt) != "" {
		fullPrompt = req.SystemPrompt + "\n\n" + req.Prompt
	}

	switch provider {
	case "claude":
		args := []string{"-p", fullPrompt, "--output-format", "stream-json", "--verbose"}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "--model", req.Model)
		}
		return bin, args
	case "codex":
		args := []string{"exec", fullPrompt}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "-m", req.Model)
		}
		return bin, args
	case "gemini":
		args := []string{"-p", fullPrompt}
		if strings.TrimSpace(req.Model) != "" {
			args = append(args, "-m", req.Model)
		}
		return bin, args
	default:
		return bin, []string{fullPrompt}
	}
}

// parseClaudeStreamLine decodes `claude --output-format stream-json` events into FlowDeck StreamEvents.
func parseClaudeStreamLine(line string, emit func(StreamEvent)) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "{") {
		return false
	}
	var envelope struct {
		Type    string `json:"type"`
		Subtype string `json:"subtype"`
		Result  string `json:"result"`
		Message *struct {
			Content []struct {
				Type     string         `json:"type"`
				Text     string         `json:"text"`
				Thinking string         `json:"thinking"`
				Name     string         `json:"name"`
				Input    map[string]any `json:"input"`
			} `json:"content"`
			Usage *struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		} `json:"message"`
		Usage *struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal([]byte(trimmed), &envelope); err != nil || envelope.Type == "" {
		return false
	}

	switch envelope.Type {
	case "assistant":
		if envelope.Message != nil {
			for _, block := range envelope.Message.Content {
				switch block.Type {
				case "thinking":
					if block.Thinking != "" {
						emit(StreamEvent{Type: "thinking", Content: block.Thinking})
					}
				case "tool_use":
					emit(StreamEvent{
						Type:    "tool_call",
						Content: fmt.Sprintf("调用工具 %s", block.Name),
						Meta:    map[string]any{"tool": block.Name, "input": block.Input},
					})
				case "text":
					if block.Text != "" {
						emit(StreamEvent{Type: "text", Content: block.Text})
					}
				}
			}
			if envelope.Message.Usage != nil {
				emit(StreamEvent{
					Type: "usage",
					Meta: map[string]any{
						"promptTokens":     envelope.Message.Usage.InputTokens,
						"completionTokens": envelope.Message.Usage.OutputTokens,
					},
				})
			}
		}
		return true
	case "result":
		if envelope.Usage != nil {
			emit(StreamEvent{
				Type: "usage",
				Meta: map[string]any{
					"promptTokens":     envelope.Usage.InputTokens,
					"completionTokens": envelope.Usage.OutputTokens,
				},
			})
		}
		return true
	case "system":
		emit(StreamEvent{Type: "thinking", Content: fmt.Sprintf("Claude CLI session ready (%s)", envelope.Subtype)})
		return true
	default:
		return true
	}
}

func fallbackStr(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}
