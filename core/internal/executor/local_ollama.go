package executor

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

// LocalOllamaExecutor streams chat completions from a local Ollama server (/api/chat).
type LocalOllamaExecutor struct {
	Client *http.Client
}

func NewLocalOllamaExecutor(client *http.Client) *LocalOllamaExecutor {
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Minute}
	}
	return &LocalOllamaExecutor{Client: client}
}

func (e *LocalOllamaExecutor) Kind() domain.ExecutorKind {
	return domain.ExecutorLocalOllama
}

func (e *LocalOllamaExecutor) Execute(ctx context.Context, req ExecutionRequest, emit func(StreamEvent)) error {
	baseURL := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if baseURL == "" {
		baseURL = strings.TrimRight(strings.TrimSpace(os.Getenv("OLLAMA_HOST")), "/")
	}
	if baseURL == "" {
		baseURL = "http://127.0.0.1:11434"
	}
	if !strings.HasPrefix(baseURL, "http://") && !strings.HasPrefix(baseURL, "https://") {
		baseURL = "http://" + baseURL
	}

	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = "qwen2.5-coder:7b"
	}

	emit(StreamEvent{
		Type:    "thinking",
		Content: fmt.Sprintf("连接本机 Ollama (%s, model=%s)...", baseURL, model),
		Meta:    map[string]any{"provider": "ollama", "model": model, "baseUrl": baseURL},
	})

	messages := make([]map[string]string, 0, 2)
	if strings.TrimSpace(req.SystemPrompt) != "" {
		messages = append(messages, map[string]string{"role": "system", "content": req.SystemPrompt})
	}
	messages = append(messages, map[string]string{"role": "user", "content": req.Prompt})

	payload := map[string]any{
		"model":    model,
		"stream":   true,
		"messages": messages,
	}
	rawBody, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/api/chat", bytes.NewReader(rawBody))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := e.Client.Do(httpReq)
	if err != nil {
		return fmt.Errorf("ollama request failed (%s): %w", baseURL, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("ollama API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var chunk struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
			Done            bool `json:"done"`
			PromptEvalCount int  `json:"prompt_eval_count"`
			EvalCount       int  `json:"eval_count"`
		}
		if err := json.Unmarshal([]byte(line), &chunk); err != nil {
			continue
		}
		if chunk.Message.Content != "" {
			emit(StreamEvent{Type: "text", Content: chunk.Message.Content})
		}
		if chunk.Done && (chunk.PromptEvalCount > 0 || chunk.EvalCount > 0) {
			emit(StreamEvent{
				Type: "usage",
				Meta: map[string]any{
					"promptTokens":     chunk.PromptEvalCount,
					"completionTokens": chunk.EvalCount,
				},
			})
		}
	}
	return scanner.Err()
}
