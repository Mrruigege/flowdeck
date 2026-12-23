package service

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// AutopilotService manages Cron/Webhook/Manual AI Runbooks and writes execution receipts into the Inbox.
type AutopilotService struct {
	db                 *gorm.DB
	registry           *executor.Registry
	localGatewayRPCURL string
	bgWG               sync.WaitGroup
}

func NewAutopilotService(db *gorm.DB, reg *executor.Registry) *AutopilotService {
	if reg == nil {
		reg = executor.NewRegistry()
	}
	return &AutopilotService{
		db:                 db,
		registry:           reg,
		localGatewayRPCURL: mcp.ResolveLocalGatewayRPCURL(os.Getenv("FLOWDECK_ADDR")),
	}
}

func (a *AutopilotService) SetLocalGatewayRPCURL(rpcURL string) {
	if strings.TrimSpace(rpcURL) != "" {
		a.localGatewayRPCURL = strings.TrimSpace(rpcURL)
	}
}

func (a *AutopilotService) WaitIdle() {
	a.bgWG.Wait()
}

// StartScheduler evaluates enabled CRON AutopilotJobs once per minute until ctx is cancelled.
func (a *AutopilotService) StartScheduler(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(1 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				var jobs []domain.AutopilotJob
				_ = a.db.Where("enabled = ? AND trigger_type = ?", true, "CRON").Find(&jobs).Error
				for _, job := range jobs {
					if matchCron(job.CronExpr, now) {
						_, _ = a.TriggerJob(job.UID, "CRON", fmt.Sprintf("scheduled at %s", now.Format(time.RFC3339)))
					}
				}
			}
		}
	}()
}

func (a *AutopilotService) TriggerJob(jobUID, triggerSource, payload string) (*domain.AutopilotRun, error) {
	var job domain.AutopilotJob
	if err := a.db.Where("uid = ?", jobUID).First(&job).Error; err != nil {
		return nil, fmt.Errorf("autopilot job not found")
	}

	now := time.Now().UTC()
	run := domain.AutopilotRun{
		UID:            "apr_" + uuid.NewString()[:8],
		JobUID:         job.UID,
		TriggerSource:  fallback(strings.ToUpper(triggerSource), "MANUAL"),
		Status:         "RUNNING",
		TriggerPayload: payload,
		StartedAt:      now,
	}
	if err := a.db.Create(&run).Error; err != nil {
		return nil, err
	}
	_ = a.db.Model(&job).Updates(map[string]any{
		"last_run_at": &now,
		"last_status": "RUNNING",
	}).Error

	a.bgWG.Add(1)
	go func(j domain.AutopilotJob, rUID string, trigPayload string) {
		defer a.bgWG.Done()
		a.executeJob(context.Background(), j, rUID, trigPayload)
	}(job, run.UID, payload)

	return &run, nil
}

func (a *AutopilotService) TriggerByWebhookToken(token, payload string) (*domain.AutopilotRun, error) {
	var job domain.AutopilotJob
	if err := a.db.Where("webhook_token = ? AND enabled = ?", strings.TrimSpace(token), true).First(&job).Error; err != nil {
		return nil, fmt.Errorf("active autopilot job for webhook token not found")
	}
	return a.TriggerJob(job.UID, "WEBHOOK", payload)
}

func (a *AutopilotService) executeJob(ctx context.Context, job domain.AutopilotJob, runUID, payload string) {
	var bot domain.BotAgent
	if job.BotUID != "" {
		_ = a.db.Where("uid = ?", job.BotUID).First(&bot).Error
	}
	if bot.ID == 0 {
		_ = a.db.Where("enabled = ?", true).Order("id ASC").First(&bot).Error
	}

	var workDir string
	if job.ProjectUID != "" {
		var proj domain.Project
		if a.db.Where("uid = ?", job.ProjectUID).First(&proj).Error == nil {
			workDir = proj.RepoPath
		}
	}

	prompt := fmt.Sprintf("# 自动化任务 [%s] %s\n\n## Runbook\n%s", job.Code, job.Name, job.Runbook)
	if strings.TrimSpace(payload) != "" {
		prompt += "\n\n## 触发载荷\n" + payload
	}

	execKind := bot.ExecutorKind
	if execKind == "" {
		execKind = domain.ExecutorBuiltinAPI
	}
	execImpl, err := a.registry.Resolve(execKind, job.DryRun)
	start := time.Now()
	var textBuf, logBuf strings.Builder
	var promptTokens, completionTokens int

	mcpConfigPath := a.writeBotMCPConfig(&bot)
	if mcpConfigPath != "" {
		defer os.Remove(mcpConfigPath)
	}

	if err == nil {
		err = execImpl.Execute(ctx, executor.ExecutionRequest{
			RunUID:        runUID,
			NodeKey:       "autopilot",
			NodeName:      job.Name,
			Prompt:        PrependMemoryRulesToPrompt(a.db, job.ProjectUID, prompt),
			WorkDir:       workDir,
			SystemPrompt:  composeBotSystemPromptForProject(a.db, &bot, job.ProjectUID),
			Provider:      bot.Provider,
			Model:         bot.Model,
			BaseURL:       bot.BaseURL,
			APIKeyEnv:     bot.APIKeyEnv,
			MCPConfigPath: mcpConfigPath,
			DryRun:        job.DryRun,
		}, func(ev executor.StreamEvent) {
			switch ev.Type {
			case "text":
				textBuf.WriteString(ev.Content)
				logBuf.WriteString(ev.Content)
			case "thinking", "tool_call":
				logBuf.WriteString("[" + ev.Type + "] " + ev.Content + "\n")
			case "usage":
				if pt, ok := ev.Meta["promptTokens"].(int); ok {
					promptTokens = pt
				}
				if ct, ok := ev.Meta["completionTokens"].(int); ok {
					completionTokens = ct
				}
			}
		})
	}

	finished := time.Now().UTC()
	durMs := time.Since(start).Milliseconds()
	status := "COMPLETED"
	errMsg := ""
	severity := "INFO"
	if err != nil {
		status = "FAILED"
		errMsg = err.Error()
		severity = "ERROR"
	}

	summary := strings.TrimSpace(textBuf.String())
	if summary == "" && errMsg != "" {
		summary = "执行失败: " + errMsg
	}

	_ = a.db.Model(&domain.AutopilotRun{}).Where("uid = ?", runUID).Updates(map[string]any{
		"status":            status,
		"output_summary":    summary,
		"logs_text":         logBuf.String(),
		"error_message":     errMsg,
		"prompt_tokens":     promptTokens,
		"completion_tokens": completionTokens,
		"duration_ms":       durMs,
		"finished_at":       &finished,
	}).Error
	_ = a.db.Model(&domain.AutopilotJob{}).Where("uid = ?", job.UID).Update("last_status", status).Error

	// Deliver receipt into unified Inbox
	_ = a.db.Create(&domain.InboxItem{
		UID:      "ibx_" + uuid.NewString()[:8],
		SpaceUID: job.SpaceUID,
		Scope:    job.Scope,
		Category: "AUTOPILOT",
		Severity: severity,
		Title:    fmt.Sprintf("自动化任务「%s」%s", job.Name, map[string]string{"COMPLETED": "已完成", "FAILED": "执行失败"}[status]),
		Body:     truncateStr(summary, 360),
		RefType:  "AUTOPILOT",
		RefUID:   job.UID,
		Status:   "UNREAD",
	}).Error
}

// matchCron checks standard 5-field cron (min hour dom month dow) cleanly with stdlib.
func matchCron(expr string, t time.Time) bool {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return false
	}
	return matchField(fields[0], t.Minute()) &&
		matchField(fields[1], t.Hour()) &&
		matchField(fields[2], t.Day()) &&
		matchField(fields[3], int(t.Month())) &&
		matchField(fields[4], int(t.Weekday()))
}

func matchField(spec string, val int) bool {
	if spec == "*" {
		return true
	}
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(part)
		if strings.HasPrefix(part, "*/") {
			step, err := strconv.Atoi(strings.TrimPrefix(part, "*/"))
			if err == nil && step > 0 && val%step == 0 {
				return true
			}
		} else if strings.Contains(part, "-") {
			bounds := strings.SplitN(part, "-", 2)
			lo, err1 := strconv.Atoi(bounds[0])
			hi, err2 := strconv.Atoi(bounds[1])
			if err1 == nil && err2 == nil && val >= lo && val <= hi {
				return true
			}
		} else if n, err := strconv.Atoi(part); err == nil && n == val {
			return true
		}
	}
	return false
}

func (a *AutopilotService) writeBotMCPConfig(bot *domain.BotAgent) string {
	if bot == nil {
		return ""
	}
	var servers []domain.MCPServer
	if strings.TrimSpace(bot.MCPServerUIDsCSV) != "" {
		var uids []string
		for _, part := range strings.Split(bot.MCPServerUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uids = append(uids, u)
			}
		}
		if len(uids) > 0 {
			_ = a.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&servers).Error
		}
	}
	var httpTools []domain.MCPTool
	if strings.TrimSpace(bot.MCPToolUIDsCSV) != "" {
		var uids []string
		for _, part := range strings.Split(bot.MCPToolUIDsCSV, ",") {
			if u := strings.TrimSpace(part); u != "" {
				uids = append(uids, u)
			}
		}
		if len(uids) > 0 {
			_ = a.db.Where("uid IN ? AND enabled = ?", uids, true).Find(&httpTools).Error
		}
	}
	if len(servers) == 0 && len(httpTools) == 0 {
		return ""
	}
	cfgPath, err := mcp.WriteTempBotMCPConfig(servers, a.localGatewayRPCURL, httpTools)
	if err != nil {
		return ""
	}
	return cfgPath
}

func truncateStr(s string, maxLen int) string {
	r := []rune(s)
	if len(r) <= maxLen {
		return s
	}
	return string(r[:maxLen]) + "…"
}
