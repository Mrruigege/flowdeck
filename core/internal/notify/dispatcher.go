package notify

import (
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
	"gorm.io/gorm"
)

type EventPayload struct {
	EventType       string `json:"eventType"` // gate_waiting | done | error | test
	RequirementCode string `json:"requirementCode"`
	RequirementTitle string `json:"requirementTitle"`
	RunUID          string `json:"runUid"`
	BranchName      string `json:"branchName,omitempty"`
	Status          string `json:"status"`
	Summary         string `json:"summary"`
	Timestamp       string `json:"timestamp"`
}

// Dispatcher sends workflow lifecycle notifications to configured pluggable channels
// (Feishu / WeCom / DingTalk / Slack / Generic Webhook) without blocking the core state machine.
type Dispatcher struct {
	db     *gorm.DB
	client *http.Client
}

func NewDispatcher(db *gorm.DB, client *http.Client) *Dispatcher {
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	return &Dispatcher{db: db, client: client}
}

func (d *Dispatcher) Dispatch(ctx context.Context, ev EventPayload) []error {
	if d == nil || d.db == nil {
		return nil
	}
	if ev.Timestamp == "" {
		ev.Timestamp = time.Now().UTC().Format(time.RFC3339)
	}
	var channels []domain.NotificationChannel
	if err := d.db.Where("enabled = ?", true).Find(&channels).Error; err != nil {
		return []error{err}
	}
	var errs []error
	for _, ch := range channels {
		if !subscribesEvent(ch.EventsCSV, ev.EventType) {
			continue
		}
		if err := d.SendOne(ctx, ch, ev); err != nil {
			errs = append(errs, fmt.Errorf("channel %s (%s): %w", ch.Name, ch.Provider, err))
		}
	}
	return errs
}

func (d *Dispatcher) DispatchAsync(ev EventPayload) {
	if d == nil || d.db == nil {
		return
	}
	go func(payload EventPayload) {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		_ = d.Dispatch(ctx, payload)
	}(ev)
}

func (d *Dispatcher) SendOne(ctx context.Context, ch domain.NotificationChannel, ev EventPayload) error {
	if strings.TrimSpace(ch.WebhookURL) == "" {
		return fmt.Errorf("webhookUrl is empty")
	}
	if ev.Timestamp == "" {
		ev.Timestamp = time.Now().UTC().Format(time.RFC3339)
	}
	bodyBytes, err := FormatPayload(ch.Provider, ev)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, ch.WebhookURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	if envName := strings.TrimSpace(ch.SecretEnv); envName != "" {
		if secret := strings.TrimSpace(os.Getenv(envName)); secret != "" {
			req.Header.Set("X-FlowDeck-Secret", secret)
		}
	}
	resp, err := d.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

// FormatPayload renders provider-native webhook payloads for Feishu, WeCom, DingTalk, Slack, or Generic Webhook.
func FormatPayload(provider string, ev EventPayload) ([]byte, error) {
	p := strings.ToLower(strings.TrimSpace(provider))
	title := fmt.Sprintf("[FlowDeck] %s %s (%s)", ev.RequirementCode, ev.RequirementTitle, ev.Status)
	markdown := fmt.Sprintf("**%s**\n- 事件: `%s`\n- 流水线: `%s`\n- 分支: `%s`\n- 摘要: %s",
		title, ev.EventType, ev.RunUID, fallback(ev.BranchName, "-"), ev.Summary)

	switch p {
	case "feishu":
		return json.Marshal(map[string]any{
			"msg_type": "interactive",
			"card": map[string]any{
				"header": map[string]any{
					"title": map[string]string{
						"tag":     "plain_text",
						"content": title,
					},
					"template": feishuColor(ev.EventType),
				},
				"elements": []map[string]any{
					{
						"tag":     "markdown",
						"content": markdown,
					},
				},
			},
		})
	case "wecom":
		return json.Marshal(map[string]any{
			"msgtype": "markdown",
			"markdown": map[string]string{
				"content": markdown,
			},
		})
	case "dingtalk":
		return json.Marshal(map[string]any{
			"msgtype": "markdown",
			"markdown": map[string]string{
				"title": title,
				"text":  markdown,
			},
		})
	case "slack":
		return json.Marshal(map[string]any{
			"text": title,
			"blocks": []map[string]any{
				{
					"type": "section",
					"text": map[string]string{
						"type": "mrkdwn",
						"text": markdown,
					},
				},
			},
		})
	default:
		return json.Marshal(map[string]any{
			"source":  "flowdeck",
			"title":   title,
			"event":   ev,
			"message": markdown,
		})
	}
}

func subscribesEvent(csv, eventType string) bool {
	if eventType == "test" {
		return true
	}
	csv = strings.TrimSpace(csv)
	if csv == "" || csv == "*" {
		return true
	}
	for _, part := range strings.Split(csv, ",") {
		if strings.EqualFold(strings.TrimSpace(part), eventType) {
			return true
		}
	}
	return false
}

func feishuColor(eventType string) string {
	switch eventType {
	case "done":
		return "green"
	case "error":
		return "red"
	case "gate_waiting":
		return "orange"
	default:
		return "blue"
	}
}

func fallback(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}
