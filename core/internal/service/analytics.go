package service

import (
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"gorm.io/gorm"
)

type BotUsageStat struct {
	BotName          string  `json:"botName"`
	ExecutorKind     string  `json:"executorKind"`
	Calls            int     `json:"calls"`
	Failures         int     `json:"failures"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	AvgDurationMs    int64   `json:"avgDurationMs"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type StageBottleneckStat struct {
	NodeKey       string `json:"nodeKey"`
	NodeName      string `json:"nodeName"`
	Executions    int    `json:"executions"`
	Retries       int    `json:"retries"`
	Failures      int    `json:"failures"`
	AvgDurationMs int64  `json:"avgDurationMs"`
}

type AnalyticsOverview struct {
	TotalRequirements int                   `json:"totalRequirements"`
	DoneRequirements  int                   `json:"doneRequirements"`
	WaitingReview     int                   `json:"waitingReview"`
	RunningCount      int                   `json:"runningCount"`
	CompletionRate    float64               `json:"completionRate"`
	TotalRuns         int                   `json:"totalRuns"`
	ApprovedRuns      int                   `json:"approvedRuns"`
	FailedRuns        int                   `json:"failedRuns"`
	TotalPromptTokens int                   `json:"totalPromptTokens"`
	TotalCompTokens   int                   `json:"totalCompletionTokens"`
	EstimatedCostUSD  float64               `json:"estimatedCostUsd"`
	UnreadInbox       int64                 `json:"unreadInbox"`
	OnlineRunners     int64                 `json:"onlineRunners"`
	MCPTotalCalls     int64                 `json:"mcpTotalCalls"`
	MCPSuccessCalls   int64                 `json:"mcpSuccessCalls"`
	BotStats          []BotUsageStat        `json:"botStats"`
	StageBottlenecks  []StageBottleneckStat `json:"stageBottlenecks"`
}

// ComputeAnalytics aggregates delivery efficiency, stage rework bottlenecks, and AI token/cost stats.
func ComputeAnalytics(db *gorm.DB) (*AnalyticsOverview, error) {
	out := &AnalyticsOverview{
		BotStats:         []BotUsageStat{},
		StageBottlenecks: []StageBottleneckStat{},
	}

	var reqs []domain.Requirement
	_ = db.Find(&reqs).Error
	out.TotalRequirements = len(reqs)
	for _, r := range reqs {
		switch r.Status {
		case "DONE":
			out.DoneRequirements++
		case "WAITING_REVIEW":
			out.WaitingReview++
		case "RUNNING":
			out.RunningCount++
		}
	}
	if out.TotalRequirements > 0 {
		out.CompletionRate = float64(out.DoneRequirements) / float64(out.TotalRequirements) * 100
	}

	var runs []domain.WorkflowRun
	_ = db.Find(&runs).Error
	out.TotalRuns = len(runs)
	for _, rn := range runs {
		switch rn.Status {
		case "APPROVED":
			out.ApprovedRuns++
		case "FAILED":
			out.FailedRuns++
		}
	}

	var stages []domain.StageExecution
	_ = db.Find(&stages).Error

	type botAcc struct {
		stat     BotUsageStat
		totalDur int64
	}
	type stageAcc struct {
		stat     StageBottleneckStat
		totalDur int64
	}
	botMap := map[string]*botAcc{}
	stageMap := map[string]*stageAcc{}

	for _, st := range stages {
		out.TotalPromptTokens += st.PromptTokens
		out.TotalCompTokens += st.CompletionTokens

		if st.BotName != "" {
			key := st.BotName + "|" + string(st.ExecutorKind)
			acc, ok := botMap[key]
			if !ok {
				acc = &botAcc{stat: BotUsageStat{BotName: st.BotName, ExecutorKind: string(st.ExecutorKind)}}
				botMap[key] = acc
			}
			acc.stat.Calls++
			if st.Status == "FAILED" {
				acc.stat.Failures++
			}
			acc.stat.PromptTokens += st.PromptTokens
			acc.stat.CompletionTokens += st.CompletionTokens
			acc.totalDur += st.DurationMs
		}

		sAcc, ok := stageMap[st.NodeKey]
		if !ok {
			sAcc = &stageAcc{stat: StageBottleneckStat{NodeKey: st.NodeKey, NodeName: st.NodeName}}
			stageMap[st.NodeKey] = sAcc
		}
		sAcc.stat.Executions++
		if st.Attempt > 1 {
			sAcc.stat.Retries++
		}
		if st.Status == "FAILED" || st.Status == "REJECTED" {
			sAcc.stat.Failures++
		}
		sAcc.totalDur += st.DurationMs
	}

	// Include AI Chat & Autopilot tokens
	var chatMsgs []domain.ChatMessage
	_ = db.Where("role = ?", "assistant").Find(&chatMsgs).Error
	for _, m := range chatMsgs {
		out.TotalPromptTokens += m.PromptTokens
		out.TotalCompTokens += m.CompletionTokens
	}
	var apRuns []domain.AutopilotRun
	_ = db.Find(&apRuns).Error
	for _, r := range apRuns {
		out.TotalPromptTokens += r.PromptTokens
		out.TotalCompTokens += r.CompletionTokens
	}

	// Blended conservative token estimate ($3/1M input, $15/1M output)
	out.EstimatedCostUSD = float64(out.TotalPromptTokens)*3.0/1_000_000.0 + float64(out.TotalCompTokens)*15.0/1_000_000.0

	for _, acc := range botMap {
		if acc.stat.Calls > 0 {
			acc.stat.AvgDurationMs = acc.totalDur / int64(acc.stat.Calls)
		}
		acc.stat.EstimatedCostUSD = float64(acc.stat.PromptTokens)*3.0/1_000_000.0 + float64(acc.stat.CompletionTokens)*15.0/1_000_000.0
		out.BotStats = append(out.BotStats, acc.stat)
	}
	for _, acc := range stageMap {
		if acc.stat.Executions > 0 {
			acc.stat.AvgDurationMs = acc.totalDur / int64(acc.stat.Executions)
		}
		out.StageBottlenecks = append(out.StageBottlenecks, acc.stat)
	}

	db.Model(&domain.InboxItem{}).Where("status = ?", "UNREAD").Count(&out.UnreadInbox)
	db.Model(&domain.RunnerNode{}).Where("status IN ?", []string{"ONLINE", "BUSY"}).Count(&out.OnlineRunners)
	db.Model(&domain.MCPToolCallLog{}).Count(&out.MCPTotalCalls)
	db.Model(&domain.MCPToolCallLog{}).Where("success = ?", true).Count(&out.MCPSuccessCalls)

	return out, nil
}
