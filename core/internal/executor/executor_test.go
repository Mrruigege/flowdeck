package executor

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type handlerTransport struct {
	h http.Handler
}

func (t handlerTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	t.h.ServeHTTP(rec, req)
	return rec.Result(), nil
}

func newHandlerClient(h http.HandlerFunc) *http.Client {
	return &http.Client{Transport: handlerTransport{h: h}}
}

func TestBuiltinAPIExecutor_AnthropicSSE(t *testing.T) {
	client := newHandlerClient(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/messages" {
			http.Error(w, "bad path", http.StatusNotFound)
			return
		}
		if r.Header.Get("x-api-key") != "test-anth-key" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintln(w, `data: {"type":"message_start","message":{"usage":{"input_tokens":120}}}`)
		fmt.Fprintln(w, `data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"plan..."}}`)
		fmt.Fprintln(w, `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello "}}`)
		fmt.Fprintln(w, `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"FlowDeck"}}`)
		fmt.Fprintln(w, `data: {"type":"message_delta","usage":{"output_tokens":45}}`)
	})

	exec := NewBuiltinAPIExecutor(client)
	var text strings.Builder
	var gotUsage bool
	err := exec.Execute(context.Background(), ExecutionRequest{
		Provider: "anthropic",
		Model:    "claude-sonnet-4-6",
		BaseURL:  "http://mock.local",
		Prompt:   "hi",
		Env:      map[string]string{"ANTHROPIC_API_KEY": "test-anth-key"},
	}, func(ev StreamEvent) {
		if ev.Type == "text" {
			text.WriteString(ev.Content)
		}
		if ev.Type == "usage" && ev.Meta["promptTokens"] == 120 && ev.Meta["completionTokens"] == 45 {
			gotUsage = true
		}
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if text.String() != "Hello FlowDeck" {
		t.Fatalf("expected 'Hello FlowDeck', got %q", text.String())
	}
	if !gotUsage {
		t.Fatalf("expected usage event with 120/45 tokens")
	}
}

func TestBuiltinAPIExecutor_OpenAISSE(t *testing.T) {
	client := newHandlerClient(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.Error(w, "bad path", http.StatusNotFound)
			return
		}
		if r.Header.Get("Authorization") != "Bearer test-oai-key" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintln(w, `data: {"choices":[{"delta":{"reasoning_content":"analyzing"}}]}`)
		fmt.Fprintln(w, `data: {"choices":[{"delta":{"content":"Done!"}}]}`)
		fmt.Fprintln(w, `data: {"choices":[],"usage":{"prompt_tokens":88,"completion_tokens":22}}`)
		fmt.Fprintln(w, `data: [DONE]`)
	})

	exec := NewBuiltinAPIExecutor(client)
	var text strings.Builder
	var gotUsage bool
	err := exec.Execute(context.Background(), ExecutionRequest{
		Provider: "openai",
		Model:    "gpt-4o-mini",
		BaseURL:  "http://mock.local",
		Prompt:   "summarize",
		Env:      map[string]string{"OPENAI_API_KEY": "test-oai-key"},
	}, func(ev StreamEvent) {
		if ev.Type == "text" {
			text.WriteString(ev.Content)
		}
		if ev.Type == "usage" && ev.Meta["promptTokens"] == 88 && ev.Meta["completionTokens"] == 22 {
			gotUsage = true
		}
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if text.String() != "Done!" {
		t.Fatalf("expected 'Done!', got %q", text.String())
	}
	if !gotUsage {
		t.Fatalf("expected usage event")
	}
}

func TestLocalOllamaExecutor_NDJSON(t *testing.T) {
	client := newHandlerClient(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/chat" {
			http.Error(w, "bad path", http.StatusNotFound)
			return
		}
		fmt.Fprintln(w, `{"message":{"content":"Local "},"done":false}`)
		fmt.Fprintln(w, `{"message":{"content":"Ollama"},"done":true,"prompt_eval_count":30,"eval_count":10}`)
	})

	exec := NewLocalOllamaExecutor(client)
	var text strings.Builder
	var gotUsage bool
	err := exec.Execute(context.Background(), ExecutionRequest{
		Provider: "ollama",
		Model:    "qwen2.5-coder:7b",
		BaseURL:  "http://mock.local",
		Prompt:   "hello",
	}, func(ev StreamEvent) {
		if ev.Type == "text" {
			text.WriteString(ev.Content)
		}
		if ev.Type == "usage" && ev.Meta["promptTokens"] == 30 && ev.Meta["completionTokens"] == 10 {
			gotUsage = true
		}
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if text.String() != "Local Ollama" {
		t.Fatalf("expected 'Local Ollama', got %q", text.String())
	}
	if !gotUsage {
		t.Fatalf("expected usage event")
	}
}

func TestLocalCLIExecutor_ClaudeStreamJSON(t *testing.T) {
	tmp := t.TempDir()
	stubPath := filepath.Join(tmp, "fake-claude.sh")
	script := `#!/bin/sh
echo '{"type":"system","subtype":"init"}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file":"main.go"}},{"type":"text","text":"Patched main.go"}],"usage":{"input_tokens":50,"output_tokens":20}}}'
`
	if err := os.WriteFile(stubPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	exec := NewLocalCLIExecutor()
	exec.BinaryOverrides["claude"] = stubPath

	var gotTool, gotText, gotUsage bool
	err := exec.Execute(context.Background(), ExecutionRequest{
		Provider: "claude",
		Prompt:   "fix bug",
		WorkDir:  tmp,
	}, func(ev StreamEvent) {
		switch ev.Type {
		case "tool_call":
			if ev.Meta["tool"] == "Edit" {
				gotTool = true
			}
		case "text":
			if strings.Contains(ev.Content, "Patched main.go") {
				gotText = true
			}
		case "usage":
			if ev.Meta["promptTokens"] == 50 && ev.Meta["completionTokens"] == 20 {
				gotUsage = true
			}
		}
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !gotTool || !gotText || !gotUsage {
		t.Fatalf("missing events: tool=%v text=%v usage=%v", gotTool, gotText, gotUsage)
	}
}
