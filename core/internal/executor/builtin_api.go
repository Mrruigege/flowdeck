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

// BuiltinAPIExecutor calls Anthropic or OpenAI-compatible HTTP APIs directly with SSE streaming.
type BuiltinAPIExecutor struct {
	Client *http.Client
}

func NewBuiltinAPIExecutor(client *http.Client) *BuiltinAPIExecutor {
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Minute}
	}
	return &BuiltinAPIExecutor{Client: client}
}

func (e *BuiltinAPIExecutor) Kind() domain.ExecutorKind {
	return domain.ExecutorBuiltinAPI
}

func (e *BuiltinAPIExecutor) Execute(ctx context.Context, req ExecutionRequest, emit func(StreamEvent)) error {
	provider := strings.ToLower(strings.TrimSpace(req.Provider))
	if provider == "" {
		provider = "openai"
	}

	apiKey := resolveAPIKey(req, provider)
	if apiKey == "" {
		return fmt.Errorf("missing API key for builtin_api provider %q (set %s or enable dry-run mode)", provider, defaultKeyEnv(req.APIKeyEnv, provider))
	}

	emit(StreamEvent{
		Type:    "thinking",
		Content: fmt.Sprintf("连接 %s 内置 API（模型: %s）...", provider, req.Model),
		Meta:    map[string]any{"provider": provider, "model": req.Model},
	})

	switch provider {
	case "anthropic", "claude":
		return e.executeAnthropic(ctx, req, apiKey, emit)
	default:
		return e.executeOpenAICompat(ctx, req, provider, apiKey, emit)
	}
}

func (e *BuiltinAPIExecutor) executeAnthropic(ctx context.Context, req ExecutionRequest, apiKey string, emit func(StreamEvent)) error {
	baseURL := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if baseURL == "" {
		baseURL = strings.TrimRight(strings.TrimSpace(os.Getenv("ANTHROPIC_BASE_URL")), "/")
	}
	if baseURL == "" {
		baseURL = "https://api.anthropic.com"
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = "claude-sonnet-4-6"
	}

	payload := map[string]any{
		"model":      model,
		"max_tokens": 4096,
		"stream":     true,
		"messages": []map[string]string{
			{"role": "user", "content": req.Prompt},
		},
	}
	if strings.TrimSpace(req.SystemPrompt) != "" {
		payload["system"] = req.SystemPrompt
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/v1/messages", bytes.NewReader(body))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("x-api-key", apiKey)
	httpReq.Header.Set("anthropic-version", "2023-06-01")

	resp, err := e.Client.Do(httpReq)
	if err != nil {
		return fmt.Errorf("anthropic request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("anthropic API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	var promptTokens, completionTokens int
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var ev struct {
			Type    string `json:"type"`
			Message struct {
				Usage struct {
					InputTokens int `json:"input_tokens"`
				} `json:"usage"`
			} `json:"message"`
			Delta struct {
				Type     string `json:"type"`
				Text     string `json:"text"`
				Thinking string `json:"thinking"`
			} `json:"delta"`
			Usage struct {
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(data), &ev); err != nil {
			continue
		}
		switch ev.Type {
		case "message_start":
			if ev.Message.Usage.InputTokens > 0 {
				promptTokens = ev.Message.Usage.InputTokens
			}
		case "content_block_delta":
			if ev.Delta.Type == "thinking_delta" && ev.Delta.Thinking != "" {
				emit(StreamEvent{Type: "thinking", Content: ev.Delta.Thinking})
			} else if ev.Delta.Text != "" {
				emit(StreamEvent{Type: "text", Content: ev.Delta.Text})
			}
		case "message_delta":
			if ev.Usage.OutputTokens > 0 {
				completionTokens = ev.Usage.OutputTokens
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("anthropic stream read: %w", err)
	}
	if promptTokens > 0 || completionTokens > 0 {
		emit(StreamEvent{
			Type: "usage",
			Meta: map[string]any{
				"promptTokens":     promptTokens,
				"completionTokens": completionTokens,
			},
		})
	}
	return nil
}

func (e *BuiltinAPIExecutor) executeOpenAICompat(ctx context.Context, req ExecutionRequest, provider, apiKey string, emit func(StreamEvent)) error {
	baseURL := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if baseURL == "" {
		switch provider {
		case "deepseek":
			baseURL = "https://api.deepseek.com"
		default:
			if envURL := strings.TrimRight(strings.TrimSpace(os.Getenv("OPENAI_BASE_URL")), "/"); envURL != "" {
				baseURL = envURL
			} else {
				baseURL = "https://api.openai.com"
			}
		}
	}
	endpoint := baseURL + "/v1/chat/completions"
	if strings.HasSuffix(baseURL, "/v1") {
		endpoint = baseURL + "/chat/completions"
	}

	model := strings.TrimSpace(req.Model)
	if model == "" {
		if provider == "deepseek" {
			model = "deepseek-chat"
		} else {
			model = "gpt-4o-mini"
		}
	}

	messages := make([]map[string]string, 0, 2)
	if strings.TrimSpace(req.SystemPrompt) != "" {
		messages = append(messages, map[string]string{"role": "system", "content": req.SystemPrompt})
	}
	messages = append(messages, map[string]string{"role": "user", "content": req.Prompt})

	payload := map[string]any{
		"model":          model,
		"stream":         true,
		"stream_options": map[string]any{"include_usage": true},
		"messages":       messages,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+apiKey)

	resp, err := e.Client.Do(httpReq)
	if err != nil {
		return fmt.Errorf("openai-compatible request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("openai-compatible API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	var promptTokens, completionTokens int
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 2*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int `json:"prompt_tokens"`
				CompletionTokens int `json:"completion_tokens"`
			} `json:"usage"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		for _, c := range chunk.Choices {
			if c.Delta.ReasoningContent != "" {
				emit(StreamEvent{Type: "thinking", Content: c.Delta.ReasoningContent})
			}
			if c.Delta.Content != "" {
				emit(StreamEvent{Type: "text", Content: c.Delta.Content})
			}
		}
		if chunk.Usage != nil {
			promptTokens = chunk.Usage.PromptTokens
			completionTokens = chunk.Usage.CompletionTokens
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("openai stream read: %w", err)
	}
	if promptTokens > 0 || completionTokens > 0 {
		emit(StreamEvent{
			Type: "usage",
			Meta: map[string]any{
				"promptTokens":     promptTokens,
				"completionTokens": completionTokens,
			},
		})
	}
	return nil
}

func defaultKeyEnv(custom, provider string) string {
	if strings.TrimSpace(custom) != "" {
		return strings.TrimSpace(custom)
	}
	switch provider {
	case "anthropic", "claude":
		return "ANTHROPIC_API_KEY"
	case "deepseek":
		return "DEEPSEEK_API_KEY"
	default:
		return "OPENAI_API_KEY"
	}
}

func resolveAPIKey(req ExecutionRequest, provider string) string {
	envName := defaultKeyEnv(req.APIKeyEnv, provider)
	if req.Env != nil {
		if v := strings.TrimSpace(req.Env[envName]); v != "" {
			return v
		}
		if v := strings.TrimSpace(req.Env["API_KEY"]); v != "" {
			return v
		}
	}
	return strings.TrimSpace(os.Getenv(envName))
}
