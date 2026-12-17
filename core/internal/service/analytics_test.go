package service

import (
	"testing"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func TestComputeAnalyticsWithWindow_AllSourcesAndBreakdown(t *testing.T) {
	db, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}

	now := time.Now()
	oldTs := now.AddDate(0, 0, -20)

	proj := domain.Project{
		UID:      "prj_mon_1",
		Code:     "ORDER-SVC",
		SpaceUID: "spc_personal_default",
		Scope:    domain.ScopePersonal,
		Name:     "订单核心服务",
	}
	botClaude := domain.BotAgent{
		UID:          "bot_c1",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "coder",
		Name:         "Claude 代码官",
		ExecutorKind: domain.ExecutorLocalCLI,
		Provider:     "claude",
		Model:        "claude-sonnet-4-5",
		Enabled:      true,
	}
	botOllama := domain.BotAgent{
		UID:          "bot_o1",
		SpaceUID:     "spc_personal_default",
		Scope:        domain.ScopePersonal,
		RoleKey:      "helper",
		Name:         "本地 Ollama",
		ExecutorKind: domain.ExecutorLocalOllama,
		Provider:     "ollama",
		Model:        "qwen2.5-coder",
		Enabled:      true,
	}
	req := domain.Requirement{
		UID:        "req_m1",
		Code:       "FD-201",
		SpaceUID:   "spc_personal_default",
		ProjectUID: proj.UID,
		Scope:      domain.ScopePersonal,
		Title:      "重构支付回调",
		Status:     "RUNNING",
	}
	run := domain.WorkflowRun{
		UID:            "run_m1",
		RequirementUID: req.UID,
		TemplateUID:    "wft_1",
		SpaceUID:       "spc_personal_default",
		Scope:          domain.ScopePersonal,
		Status:         "RUNNING",
	}
	sess := domain.ChatSession{
		UID:        "cht_m1",
		SpaceUID:   "spc_personal_default",
		Scope:      domain.ScopePersonal,
		BotUID:     botClaude.UID,
		BotName:    botClaude.Name,
		ProjectUID: proj.UID,
		Title:      "排查 Redis 超时",
	}
	job := domain.AutopilotJob{
		UID:        "job_m1",
		Code:       "daily-audit",
		SpaceUID:   "spc_personal_default",
		Scope:      domain.ScopePersonal,
		Name:       "每日代码巡检",
		Runbook:    "check",
		BotUID:     botOllama.UID,
		BotName:    botOllama.Name,
		ProjectUID: proj.UID,
	}
	_ = db.Create(&proj).Error
	_ = db.Create(&botClaude).Error
	_ = db.Create(&botOllama).Error
	_ = db.Create(&req).Error
	_ = db.Create(&run).Error
	_ = db.Create(&sess).Error
	_ = db.Create(&job).Error

	// 1. Pipeline stage (today)
	_ = db.Create(&domain.StageExecution{
		UID:              "stg_1",
		RunUID:           run.UID,
		NodeKey:          "implement",
		NodeName:         "代码实现",
		NodeType:         "ai",
		BotUID:           botClaude.UID,
		BotName:          botClaude.Name,
		ExecutorKind:     domain.ExecutorLocalCLI,
		Provider:         "claude",
		Model:            "claude-sonnet-4-5",
		Status:           "DONE",
		PromptTokens:     2000,
		CompletionTokens: 800,
		DurationMs:       4500,
		StartedAt:        &now,
		CreatedAt:        now,
	}).Error

	// 2. Chat assistant turn (today)
	_ = db.Create(&domain.ChatMessage{
		UID:              "msg_c1",
		SessionUID:       sess.UID,
		Role:             "assistant",
		BotUID:           botClaude.UID,
		BotName:          botClaude.Name,
		Content:          "已排查完毕",
		PromptTokens:     1000,
		CompletionTokens: 500,
		ElapsedMs:        2100,
		ModelName:        "claude-sonnet-4-5",
		Status:           "DONE",
		CreatedAt:        now,
	}).Error

	// 3. Group @mention reply (today)
	_ = db.Create(&domain.RequirementMessage{
		UID:            "rm_1",
		RequirementUID: req.UID,
		RunUID:         run.UID,
		MsgKind:        "text",
		SenderType:     "agent",
		SenderName:     botClaude.Name,
		BotUID:         botClaude.UID,
		ExecutorKind:   string(domain.ExecutorLocalCLI),
		Content:        "收到，马上处理",
		MetaJSON:       `{"status":"DONE","durationMs":1500,"promptTokens":600,"completionTokens":200,"model":"claude-sonnet-4-5","provider":"claude"}`,
		CreatedAt:      now,
	}).Error

	// 4. Autopilot run (20 days ago, Ollama local -> $0 cost)
	_ = db.Create(&domain.AutopilotRun{
		UID:              "apr_1",
		JobUID:           job.UID,
		TriggerSource:    "CRON",
		Status:           "COMPLETED",
		PromptTokens:     5000,
		CompletionTokens: 1000,
		DurationMs:       3200,
		StartedAt:        oldTs,
	}).Error

	// 5. MCP tool log (today)
	_ = db.Create(&domain.MCPToolCallLog{
		UID:       "mlog_1",
		ToolName:  "jenkins_build",
		Success:   true,
		ElapsedMs: 320,
		CreatedAt: now,
	}).Error

	// 7-day window should exclude the 20-day-old autopilot run
	ov7, err := ComputeAnalyticsWithWindow(db, 7)
	if err != nil {
		t.Fatalf("ComputeAnalyticsWithWindow(7) failed: %v", err)
	}
	if ov7.TotalCalls != 3 {
		t.Fatalf("expected 3 calls in 7d window, got %d", ov7.TotalCalls)
	}
	if ov7.TotalPromptTokens != 3600 || ov7.TotalCompTokens != 1500 || ov7.TotalTokens != 5100 {
		t.Fatalf("unexpected 7d token totals: in=%d out=%d total=%d", ov7.TotalPromptTokens, ov7.TotalCompTokens, ov7.TotalTokens)
	}
	if ov7.TodayTokens != 5100 || ov7.TodayCalls != 3 {
		t.Fatalf("unexpected today totals: tokens=%d calls=%d", ov7.TodayTokens, ov7.TodayCalls)
	}
	if ov7.MCPTotalCalls != 1 || ov7.MCPAvgLatencyMs != 320 {
		t.Fatalf("unexpected mcp stats: calls=%d lat=%d", ov7.MCPTotalCalls, ov7.MCPAvgLatencyMs)
	}
	if len(ov7.ProjectStats) != 1 || ov7.ProjectStats[0].ProjectName != "订单核心服务" {
		t.Fatalf("expected project stats attributed to 订单核心服务, got %+v", ov7.ProjectStats)
	}
	if len(ov7.DailyUsage) != 7 {
		t.Fatalf("expected 7 daily chart points, got %d", len(ov7.DailyUsage))
	}

	// All-time window includes the 20-day-old Ollama run with $0 cost
	ovAll, err := ComputeAnalyticsWithWindow(db, 0)
	if err != nil {
		t.Fatalf("ComputeAnalyticsWithWindow(0) failed: %v", err)
	}
	if ovAll.TotalCalls != 4 || ovAll.TotalTokens != 11100 {
		t.Fatalf("expected 4 calls and 11100 total tokens all-time, got calls=%d tokens=%d", ovAll.TotalCalls, ovAll.TotalTokens)
	}
	if ovAll.EstimatedCostUSD != ov7.EstimatedCostUSD {
		t.Fatalf("expected Ollama local model to add $0 cost: all=%f 7d=%f", ovAll.EstimatedCostUSD, ov7.EstimatedCostUSD)
	}

	// Verify bare provider "codex" is NEVER misreported as a model name
	prov, mod, resolved := normalizeProviderAndModel("codex", "codex", "local_cli")
	if prov != "codex" || resolved || mod == "codex" {
		t.Fatalf("expected codex to be separated as provider with unresolved default model, got prov=%q mod=%q resolved=%v", prov, mod, resolved)
	}
	prov2, mod2, resolved2 := normalizeProviderAndModel("codex", "gpt-5.3-codex", "local_cli")
	if prov2 != "codex" || !resolved2 || mod2 != "gpt-5.3-codex" {
		t.Fatalf("expected real model preserved, got prov=%q mod=%q resolved=%v", prov2, mod2, resolved2)
	}

	// Verify server-side paginated usage calls API
	pg1, err := QueryUsageCalls(db, UsageCallsQuery{WindowDays: 0, Source: "all", Page: 1, PageSize: 2})
	if err != nil {
		t.Fatalf("QueryUsageCalls page 1 failed: %v", err)
	}
	if pg1.Total != 4 || pg1.TotalPages != 2 || len(pg1.Items) != 2 {
		t.Fatalf("unexpected page 1 result: total=%d pages=%d len=%d", pg1.Total, pg1.TotalPages, len(pg1.Items))
	}
	pgChat, err := QueryUsageCalls(db, UsageCallsQuery{WindowDays: 0, Source: "chat", Page: 1, PageSize: 10})
	if err != nil || pgChat.Total != 1 || len(pgChat.Items) != 1 {
		t.Fatalf("expected 1 chat trace, got total=%d len=%d err=%v", pgChat.Total, len(pgChat.Items), err)
	}
}
