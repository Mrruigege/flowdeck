package service

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"gorm.io/gorm"
)

type BotUsageStat struct {
	BotUID           string  `json:"botUid,omitempty"`
	BotName          string  `json:"botName"`
	ExecutorKind     string  `json:"executorKind"`
	Provider         string  `json:"provider,omitempty"`
	Model            string  `json:"model,omitempty"`
	Calls            int     `json:"calls"`
	Failures         int     `json:"failures"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	AvgDurationMs    int64   `json:"avgDurationMs"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type ModelUsageStat struct {
	Model            string  `json:"model"`
	Provider         string  `json:"provider,omitempty"`
	ModelResolved    bool    `json:"modelResolved"`
	Calls            int     `json:"calls"`
	Failures         int     `json:"failures"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	AvgDurationMs    int64   `json:"avgDurationMs"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type UsageCallsQuery struct {
	WindowDays int
	Source     string
	Query      string
	Page       int
	PageSize   int
}

type PaginatedUsageCalls struct {
	Items      []RecentUsageRecord `json:"items"`
	Total      int                 `json:"total"`
	Page       int                 `json:"page"`
	PageSize   int                 `json:"pageSize"`
	TotalPages int                 `json:"totalPages"`
}

type SourceUsageStat struct {
	Source           string  `json:"source"` // chat | group_mention | pipeline | autopilot
	Label            string  `json:"label"`
	Calls            int     `json:"calls"`
	Failures         int     `json:"failures"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type ProjectUsageStat struct {
	ProjectUID       string  `json:"projectUid"`
	ProjectName      string  `json:"projectName"`
	Calls            int     `json:"calls"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type DailyUsagePoint struct {
	Date             string  `json:"date"` // YYYY-MM-DD
	Label            string  `json:"label"`
	Calls            int     `json:"calls"`
	Failures         int     `json:"failures"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type MCPToolUsageStat struct {
	ToolName      string `json:"toolName"`
	Calls         int    `json:"calls"`
	SuccessCalls  int    `json:"successCalls"`
	AvgLatencyMs  int64  `json:"avgLatencyMs"`
}

type RecentUsageRecord struct {
	ID               string    `json:"id"`
	Source           string    `json:"source"`
	SourceLabel      string    `json:"sourceLabel"`
	BotName          string    `json:"botName"`
	Provider         string    `json:"provider,omitempty"`
	Model            string    `json:"model,omitempty"`
	ProjectName      string    `json:"projectName,omitempty"`
	ContextTitle     string    `json:"contextTitle,omitempty"`
	PromptTokens     int       `json:"promptTokens"`
	CompletionTokens int       `json:"completionTokens"`
	TotalTokens      int       `json:"totalTokens"`
	DurationMs       int64     `json:"durationMs"`
	Status           string    `json:"status"`
	EstimatedCostUSD float64   `json:"estimatedCostUsd"`
	CreatedAt        time.Time `json:"createdAt"`
}

type StageBottleneckStat struct {
	NodeKey       string `json:"nodeKey"`
	NodeName      string `json:"nodeName"`
	Executions    int    `json:"executions"`
	Retries       int    `json:"retries"`
	Failures      int    `json:"failures"`
	AvgDurationMs int64  `json:"avgDurationMs"`
}

type MemberUsageStat struct {
	UserUID          string  `json:"userUid"`
	Username         string  `json:"username"`
	DisplayName      string  `json:"displayName"`
	Role             string  `json:"role"`
	AssignedReqs     int     `json:"assignedReqs"`
	DoneReqs         int     `json:"doneReqs"`
	WaitingReqs      int     `json:"waitingReqs"`
	RunningReqs      int     `json:"runningReqs"`
	Calls            int     `json:"calls"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

type AnalyticsOverview struct {
	WindowDays        int                   `json:"windowDays"`
	TotalRequirements int                   `json:"totalRequirements"`
	DoneRequirements  int                   `json:"doneRequirements"`
	WaitingReview     int                   `json:"waitingReview"`
	RunningCount      int                   `json:"runningCount"`
	CompletionRate    float64               `json:"completionRate"`
	TotalRuns         int                   `json:"totalRuns"`
	ApprovedRuns      int                   `json:"approvedRuns"`
	FailedRuns        int                   `json:"failedRuns"`
	TotalCalls        int                   `json:"totalCalls"`
	FailedCalls       int                   `json:"failedCalls"`
	SuccessRate       float64               `json:"successRate"`
	AvgDurationMs     int64                 `json:"avgDurationMs"`
	TotalPromptTokens int                   `json:"totalPromptTokens"`
	TotalCompTokens   int                   `json:"totalCompletionTokens"`
	TotalTokens       int                   `json:"totalTokens"`
	TodayTokens       int                   `json:"todayTokens"`
	TodayCalls        int                   `json:"todayCalls"`
	EstimatedCostUSD  float64               `json:"estimatedCostUsd"`
	TodayCostUSD      float64               `json:"todayCostUsd"`
	UnreadInbox       int64                 `json:"unreadInbox"`
	OnlineRunners     int64                 `json:"onlineRunners"`
	MCPTotalCalls     int64                 `json:"mcpTotalCalls"`
	MCPSuccessCalls   int64                 `json:"mcpSuccessCalls"`
	MCPAvgLatencyMs   int64                 `json:"mcpAvgLatencyMs"`
	BotStats          []BotUsageStat        `json:"botStats"`
	ModelStats        []ModelUsageStat      `json:"modelStats"`
	SourceBreakdown   []SourceUsageStat     `json:"sourceBreakdown"`
	ProjectStats      []ProjectUsageStat    `json:"projectStats"`
	MemberStats       []MemberUsageStat     `json:"memberStats"`
	DailyUsage        []DailyUsagePoint     `json:"dailyUsage"`
	MCPTopTools       []MCPToolUsageStat    `json:"mcpTopTools"`
	RecentCalls       []RecentUsageRecord   `json:"recentCalls"`
	StageBottlenecks  []StageBottleneckStat `json:"stageBottlenecks"`
}

var bareProviderNames = map[string]bool{
	"codex": true, "claude": true, "gemini": true, "opencode": true, "opencode2": true,
	"cursor": true, "cursor-agent": true, "copilot": true, "kimi": true, "kimi-code": true,
	"qwen": true, "qwen-code": true, "codebuddy": true, "qoder": true, "qoder-cn": true,
	"kiro": true, "goose": true, "cline": true, "droid": true, "grok": true, "auggie": true,
	"kilo": true, "hermes": true, "devin": true, "dsh": true, "aider": true, "amp": true,
	"trae": true, "pi": true, "anthropic": true, "openai": true, "deepseek": true,
	"ollama": true, "openrouter": true, "zhipu": true, "default": true,
	"local_cli": true, "builtin_api": true, "local_ollama": true,
}

// normalizeProviderAndModel strictly separates the CLI/API provider (e.g. "codex", "claude")
// from the actual underlying LLM model ID (e.g. "gpt-5.3-codex", "claude-sonnet-4-5")
// so bare CLI engine names are never misreported as model names.
func normalizeProviderAndModel(provider, rawModel, execKind string) (string, string, bool) {
	p := strings.TrimSpace(provider)
	m := strings.TrimSpace(rawModel)
	lowP := strings.ToLower(p)
	lowM := strings.ToLower(m)

	if p == "" && bareProviderNames[lowM] {
		p = m
		lowP = lowM
	}
	if p == "" {
		p = fallback(strings.TrimSpace(execKind), "local")
		lowP = strings.ToLower(p)
	}

	if m == "" || lowM == lowP || bareProviderNames[lowM] {
		return p, "CLI 默认模型（未上报）", false
	}
	return p, m, true
}

// estimateTokenCostUSD computes a conservative reference API cost estimate in USD.
// Local Ollama models are priced at $0.
func estimateTokenCostUSD(provider, model string, promptTokens, compTokens int) float64 {
	if promptTokens <= 0 && compTokens <= 0 {
		return 0
	}
	p := strings.ToLower(strings.TrimSpace(provider))
	m := strings.ToLower(strings.TrimSpace(model))
	if p == "ollama" || strings.HasPrefix(m, "ollama") {
		return 0
	}
	// Default conservative blended pricing ($3/1M input, $15/1M output)
	inRate := 3.0
	outRate := 15.0
	switch {
	case strings.Contains(m, "opus"):
		inRate, outRate = 15.0, 75.0
	case strings.Contains(m, "haiku"):
		inRate, outRate = 0.8, 4.0
	case strings.Contains(m, "flash") || strings.Contains(m, "mini"):
		inRate, outRate = 0.15, 0.6
	case strings.Contains(m, "gemini") || strings.Contains(p, "gemini"):
		inRate, outRate = 1.25, 10.0
	case strings.Contains(m, "deepseek") || strings.Contains(p, "deepseek"):
		inRate, outRate = 0.27, 1.1
	case strings.Contains(m, "qwen") || strings.Contains(m, "glm") || strings.Contains(m, "kimi"):
		inRate, outRate = 0.5, 2.0
	case strings.Contains(m, "codex") || strings.Contains(p, "codex") || strings.Contains(m, "gpt-5") || strings.Contains(m, "gpt-4o"):
		inRate, outRate = 2.5, 10.0
	}
	return float64(promptTokens)*inRate/1_000_000.0 + float64(compTokens)*outRate/1_000_000.0
}

// ComputeAnalytics aggregates all-time delivery efficiency and AI token/cost telemetry.
func ComputeAnalytics(db *gorm.DB) (*AnalyticsOverview, error) {
	return ComputeAnalyticsWithWindow(db, 0)
}

// ComputeAnalyticsWithWindow aggregates AI token consumption, latency, reliability,
// MCP tool health, and project/bot/model distributions over the last windowDays (0 = all time).
func ComputeAnalyticsWithWindow(db *gorm.DB, windowDays int) (*AnalyticsOverview, error) {
	if windowDays < 0 {
		windowDays = 0
	}
	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	var cutoff time.Time
	if windowDays > 0 {
		cutoff = todayStart.AddDate(0, 0, -(windowDays - 1))
	}

	out := &AnalyticsOverview{
		WindowDays:       windowDays,
		BotStats:         []BotUsageStat{},
		ModelStats:       []ModelUsageStat{},
		SourceBreakdown:  []SourceUsageStat{},
		ProjectStats:     []ProjectUsageStat{},
		MemberStats:      []MemberUsageStat{},
		DailyUsage:       []DailyUsagePoint{},
		MCPTopTools:      []MCPToolUsageStat{},
		RecentCalls:      []RecentUsageRecord{},
		StageBottlenecks: []StageBottleneckStat{},
	}

	// Lookup tables for clean labels
	var users []domain.User
	_ = db.Order("id ASC").Find(&users).Error
	userByUID := map[string]domain.User{}
	userByLowerName := map[string]domain.User{}
	memberMap := map[string]*MemberUsageStat{}
	for _, u := range users {
		userByUID[u.UID] = u
		if u.Username != "" {
			userByLowerName[strings.ToLower(strings.TrimSpace(u.Username))] = u
		}
		if u.DisplayName != "" {
			userByLowerName[strings.ToLower(strings.TrimSpace(u.DisplayName))] = u
		}
		memberMap[u.UID] = &MemberUsageStat{
			UserUID:     u.UID,
			Username:    u.Username,
			DisplayName: fallback(strings.TrimSpace(u.DisplayName), u.Username),
			Role:        string(u.Role),
		}
	}
	resolveMember := func(userUID, fallbackName string) *MemberUsageStat {
		uid := strings.TrimSpace(userUID)
		if uid != "" {
			if m, ok := memberMap[uid]; ok {
				return m
			}
			m := &MemberUsageStat{
				UserUID:     uid,
				Username:    fallback(strings.TrimSpace(fallbackName), uid),
				DisplayName: fallback(strings.TrimSpace(fallbackName), uid),
			}
			memberMap[uid] = m
			return m
		}
		name := strings.TrimSpace(fallbackName)
		if name != "" {
			if u, ok := userByLowerName[strings.ToLower(name)]; ok {
				return memberMap[u.UID]
			}
		}
		return nil
	}

	var projects []domain.Project
	_ = db.Find(&projects).Error
	projNameByUID := map[string]string{}
	for _, p := range projects {
		projNameByUID[p.UID] = p.Name
	}

	var bots []domain.BotAgent
	_ = db.Find(&bots).Error
	botByUID := map[string]domain.BotAgent{}
	botByName := map[string]domain.BotAgent{}
	for _, b := range bots {
		botByUID[b.UID] = b
		if b.Name != "" {
			botByName[b.Name] = b
		}
	}

	var reqs []domain.Requirement
	_ = db.Find(&reqs).Error
	reqByUID := map[string]domain.Requirement{}
	out.TotalRequirements = len(reqs)
	for _, r := range reqs {
		reqByUID[r.UID] = r
		switch r.Status {
		case "DONE":
			out.DoneRequirements++
		case "WAITING_REVIEW":
			out.WaitingReview++
		case "RUNNING":
			out.RunningCount++
		}
		mStat := resolveMember(r.AssigneeUID, r.Assignee)
		if mStat == nil && len(users) > 0 {
			mStat = memberMap["_unassigned"]
			if mStat == nil {
				mStat = &MemberUsageStat{
					UserUID:     "_unassigned",
					Username:    "unassigned",
					DisplayName: "未分配 / 历史需求",
				}
				memberMap["_unassigned"] = mStat
			}
		}
		if mStat != nil {
			mStat.AssignedReqs++
			switch r.Status {
			case "DONE":
				mStat.DoneReqs++
			case "WAITING_REVIEW":
				mStat.WaitingReqs++
			case "RUNNING":
				mStat.RunningReqs++
			}
		}
	}
	if out.TotalRequirements > 0 {
		out.CompletionRate = float64(out.DoneRequirements) / float64(out.TotalRequirements) * 100
	}

	var runs []domain.WorkflowRun
	_ = db.Find(&runs).Error
	runByUID := map[string]domain.WorkflowRun{}
	out.TotalRuns = len(runs)
	for _, rn := range runs {
		runByUID[rn.UID] = rn
		switch rn.Status {
		case "APPROVED":
			out.ApprovedRuns++
		case "FAILED":
			out.FailedRuns++
		}
	}

	var chatSessions []domain.ChatSession
	_ = db.Find(&chatSessions).Error
	chatSessByUID := map[string]domain.ChatSession{}
	for _, cs := range chatSessions {
		chatSessByUID[cs.UID] = cs
	}

	var apJobs []domain.AutopilotJob
	_ = db.Find(&apJobs).Error
	apJobByUID := map[string]domain.AutopilotJob{}
	for _, j := range apJobs {
		apJobByUID[j.UID] = j
	}

	// Daily buckets (14 days default for all-time, or windowDays clamped to [1, 30])
	chartDays := 14
	if windowDays == 1 {
		chartDays = 7
	} else if windowDays > 0 && windowDays <= 30 {
		chartDays = windowDays
	} else if windowDays > 30 {
		chartDays = 30
	}
	dailyMap := map[string]*DailyUsagePoint{}
	dailyOrder := make([]string, 0, chartDays)
	for i := chartDays - 1; i >= 0; i-- {
		d := todayStart.AddDate(0, 0, -i)
		key := d.Format("2006-01-02")
		dailyOrder = append(dailyOrder, key)
		dailyMap[key] = &DailyUsagePoint{
			Date:  key,
			Label: d.Format("01/02"),
		}
	}

	type botAcc struct {
		stat     BotUsageStat
		totalDur int64
	}
	type modelAcc struct {
		stat     ModelUsageStat
		totalDur int64
	}
	type stageAcc struct {
		stat     StageBottleneckStat
		totalDur int64
	}

	botMap := map[string]*botAcc{}
	modelMap := map[string]*modelAcc{}
	projMap := map[string]*ProjectUsageStat{}
	stageMap := map[string]*stageAcc{}
	sourceMap := map[string]*SourceUsageStat{
		"chat":          {Source: "chat", Label: "Agent 对话"},
		"group_mention": {Source: "group_mention", Label: "需求群 @调用"},
		"pipeline":      {Source: "pipeline", Label: "流水线节点"},
		"autopilot":     {Source: "autopilot", Label: "定时任务"},
	}

	var totalDurMs int64
	var durSamples int64
	allRecords := make([]RecentUsageRecord, 0, 64)

	inWindow := func(ts time.Time) bool {
		if cutoff.IsZero() {
			return true
		}
		return !ts.In(now.Location()).Before(cutoff)
	}

	recordCall := func(
		recID, source, botUID, botName, execKind, provider, model, projUID, contextTitle, status string,
		memberUID, memberFallback string,
		promptTokens, compTokens int,
		durMs int64,
		ts time.Time,
	) {
		if ts.IsZero() {
			ts = now
		}
		tot := promptTokens + compTokens
		cost := estimateTokenCostUSD(provider, model, promptTokens, compTokens)
		isFail := strings.EqualFold(status, "FAILED") || strings.EqualFold(status, "REJECTED") || strings.EqualFold(status, "ERROR")

		// Always compute today's live metrics regardless of selected window
		if !ts.In(now.Location()).Before(todayStart) {
			out.TodayCalls++
			out.TodayTokens += tot
			out.TodayCostUSD += cost
		}

		if !inWindow(ts) {
			return
		}

		out.TotalCalls++
		if isFail {
			out.FailedCalls++
		}
		out.TotalPromptTokens += promptTokens
		out.TotalCompTokens += compTokens
		out.TotalTokens += tot
		out.EstimatedCostUSD += cost
		if durMs > 0 {
			totalDurMs += durMs
			durSamples++
		}

		// Source bucket
		if src, ok := sourceMap[source]; ok {
			src.Calls++
			if isFail {
				src.Failures++
			}
			src.PromptTokens += promptTokens
			src.CompletionTokens += compTokens
			src.TotalTokens += tot
			src.EstimatedCostUSD += cost
		}

		// Daily chart bucket
		dayKey := ts.In(now.Location()).Format("2006-01-02")
		if dp, ok := dailyMap[dayKey]; ok {
			dp.Calls++
			if isFail {
				dp.Failures++
			}
			dp.PromptTokens += promptTokens
			dp.CompletionTokens += compTokens
			dp.TotalTokens += tot
			dp.EstimatedCostUSD += cost
		}

		// Bot bucket
		resolvedBotName := strings.TrimSpace(botName)
		if resolvedBotName == "" {
			if b, ok := botByUID[botUID]; ok {
				resolvedBotName = b.Name
			} else {
				resolvedBotName = "未命名 Bot"
			}
		}
		if b, ok := botByUID[botUID]; ok {
			if execKind == "" {
				execKind = string(b.ExecutorKind)
			}
			if provider == "" {
				provider = b.Provider
			}
			if model == "" {
				model = b.Model
			}
		} else if b, ok := botByName[resolvedBotName]; ok {
			if botUID == "" {
				botUID = b.UID
			}
			if execKind == "" {
				execKind = string(b.ExecutorKind)
			}
			if provider == "" {
				provider = b.Provider
			}
			if model == "" {
				model = b.Model
			}
		}

		bKey := botUID
		if bKey == "" {
			bKey = resolvedBotName + "|" + execKind
		}
		bAcc, ok := botMap[bKey]
		if !ok {
			bAcc = &botAcc{stat: BotUsageStat{
				BotUID:       botUID,
				BotName:      resolvedBotName,
				ExecutorKind: execKind,
				Provider:     provider,
				Model:        model,
			}}
			botMap[bKey] = bAcc
		}
		bAcc.stat.Calls++
		if isFail {
			bAcc.stat.Failures++
		}
		bAcc.stat.PromptTokens += promptTokens
		bAcc.stat.CompletionTokens += compTokens
		bAcc.stat.TotalTokens += tot
		bAcc.stat.EstimatedCostUSD += cost
		if durMs > 0 {
			bAcc.totalDur += durMs
		}

		// Model bucket (strictly separating CLI/Provider from actual LLM model ID)
		normProvider, normModel, modelResolved := normalizeProviderAndModel(provider, model, execKind)
		mKey := strings.ToLower(normProvider) + "|" + strings.ToLower(normModel)
		mAcc, ok := modelMap[mKey]
		if !ok {
			mAcc = &modelAcc{stat: ModelUsageStat{
				Model:         normModel,
				Provider:      normProvider,
				ModelResolved: modelResolved,
			}}
			modelMap[mKey] = mAcc
		}
		mAcc.stat.Calls++
		if isFail {
			mAcc.stat.Failures++
		}
		mAcc.stat.PromptTokens += promptTokens
		mAcc.stat.CompletionTokens += compTokens
		mAcc.stat.TotalTokens += tot
		mAcc.stat.EstimatedCostUSD += cost
		if durMs > 0 {
			mAcc.totalDur += durMs
		}

		// Project bucket
		pKey := strings.TrimSpace(projUID)
		pName := "独立对话 / 未关联项目"
		if pKey != "" {
			if name, exists := projNameByUID[pKey]; exists && name != "" {
				pName = name
			} else {
				pName = pKey
			}
		} else {
			pKey = "_unassigned"
		}
		pAcc, ok := projMap[pKey]
		if !ok {
			pAcc = &ProjectUsageStat{
				ProjectUID:  pKey,
				ProjectName: pName,
			}
			projMap[pKey] = pAcc
		}
		pAcc.Calls++
		pAcc.PromptTokens += promptTokens
		pAcc.CompletionTokens += compTokens
		pAcc.TotalTokens += tot
		pAcc.EstimatedCostUSD += cost

		// Member bucket
		if mAcc := resolveMember(memberUID, memberFallback); mAcc != nil {
			mAcc.Calls++
			mAcc.PromptTokens += promptTokens
			mAcc.CompletionTokens += compTokens
			mAcc.TotalTokens += tot
			mAcc.EstimatedCostUSD += cost
		}

		srcLabel := source
		if src, ok := sourceMap[source]; ok {
			srcLabel = src.Label
		}
		allRecords = append(allRecords, RecentUsageRecord{
			ID:               recID,
			Source:           source,
			SourceLabel:      srcLabel,
			BotName:          resolvedBotName,
			Provider:         normProvider,
			Model:            normModel,
			ProjectName:      pName,
			ContextTitle:     contextTitle,
			PromptTokens:     promptTokens,
			CompletionTokens: compTokens,
			TotalTokens:      tot,
			DurationMs:       durMs,
			Status:           fallback(status, "DONE"),
			EstimatedCostUSD: cost,
			CreatedAt:        ts,
		})
	}

	// 1. Pipeline Stage Executions
	var stages []domain.StageExecution
	_ = db.Find(&stages).Error
	for _, st := range stages {
		ts := st.CreatedAt
		if st.StartedAt != nil && !st.StartedAt.IsZero() {
			ts = *st.StartedAt
		}
		var projUID, ctxTitle, memberUID, memberFallback string
		if rn, ok := runByUID[st.RunUID]; ok {
			if rq, ok := reqByUID[rn.RequirementUID]; ok {
				projUID = rq.ProjectUID
				ctxTitle = rq.Title + " · " + st.NodeName
				memberUID = fallback(rq.AssigneeUID, rq.CreatorUID)
				memberFallback = fallback(rq.Assignee, rq.CreatorName)
			}
		}
		if ctxTitle == "" {
			ctxTitle = st.NodeName
		}
		recordCall(
			st.UID, "pipeline", st.BotUID, st.BotName, string(st.ExecutorKind), st.Provider, st.Model,
			projUID, ctxTitle, st.Status, memberUID, memberFallback, st.PromptTokens, st.CompletionTokens, st.DurationMs, ts,
		)

		if inWindow(ts) {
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
	}

	// 2. Persistent Agent Chat Messages
	var chatMsgs []domain.ChatMessage
	_ = db.Where("role = ?", "assistant").Find(&chatMsgs).Error
	for _, m := range chatMsgs {
		sess := chatSessByUID[m.SessionUID]
		botUID := fallback(m.BotUID, sess.BotUID)
		botName := fallback(m.BotName, sess.BotName)
		b := botByUID[botUID]
		recordCall(
			m.UID, "chat", botUID, botName, string(b.ExecutorKind), b.Provider, fallback(m.ModelName, b.Model),
			sess.ProjectUID, sess.Title, m.Status, sess.UserUID, "", m.PromptTokens, m.CompletionTokens, m.ElapsedMs, m.CreatedAt,
		)
	}

	// 3. Requirement Group @Mention Agent Replies
	var grpMsgs []domain.RequirementMessage
	_ = db.Where("sender_type = ? AND msg_kind = ?", "agent", "text").Find(&grpMsgs).Error
	for _, gm := range grpMsgs {
		var meta struct {
			Status           string `json:"status"`
			DurationMs       int64  `json:"durationMs"`
			PromptTokens     int    `json:"promptTokens"`
			CompletionTokens int    `json:"completionTokens"`
			Model            string `json:"model"`
			Provider         string `json:"provider"`
		}
		if strings.TrimSpace(gm.MetaJSON) != "" {
			_ = json.Unmarshal([]byte(gm.MetaJSON), &meta)
		}
		// Skip stage-summary mirror messages that do not carry direct @mention execution telemetry
		if gm.StageUID != "" && meta.PromptTokens == 0 && meta.CompletionTokens == 0 && meta.DurationMs == 0 {
			continue
		}
		rq := reqByUID[gm.RequirementUID]
		recordCall(
			gm.UID, "group_mention", gm.BotUID, gm.SenderName, gm.ExecutorKind, meta.Provider, meta.Model,
			rq.ProjectUID, rq.Title, fallback(meta.Status, "DONE"),
			fallback(rq.AssigneeUID, rq.CreatorUID), fallback(rq.Assignee, rq.CreatorName),
			meta.PromptTokens, meta.CompletionTokens, meta.DurationMs, gm.CreatedAt,
		)
	}

	// 4. Autopilot Scheduled/Webhook Runs
	var apRuns []domain.AutopilotRun
	_ = db.Find(&apRuns).Error
	for _, r := range apRuns {
		job := apJobByUID[r.JobUID]
		b := botByUID[job.BotUID]
		ts := r.StartedAt
		if ts.IsZero() {
			ts = now
		}
		recordCall(
			r.UID, "autopilot", job.BotUID, fallback(job.BotName, b.Name), string(b.ExecutorKind), b.Provider, b.Model,
			job.ProjectUID, fallback(job.Name, r.JobUID), r.Status, "", "", r.PromptTokens, r.CompletionTokens, r.DurationMs, ts,
		)
	}

	// Finalize averages and sorted arrays
	if out.TotalCalls > 0 {
		out.SuccessRate = float64(out.TotalCalls-out.FailedCalls) / float64(out.TotalCalls) * 100
	}
	if durSamples > 0 {
		out.AvgDurationMs = totalDurMs / durSamples
	}

	for _, key := range dailyOrder {
		out.DailyUsage = append(out.DailyUsage, *dailyMap[key])
	}

	for _, key := range []string{"chat", "group_mention", "pipeline", "autopilot"} {
		out.SourceBreakdown = append(out.SourceBreakdown, *sourceMap[key])
	}

	for _, acc := range botMap {
		if acc.stat.Calls > 0 {
			acc.stat.AvgDurationMs = acc.totalDur / int64(acc.stat.Calls)
		}
		out.BotStats = append(out.BotStats, acc.stat)
	}
	sort.Slice(out.BotStats, func(i, j int) bool {
		if out.BotStats[i].TotalTokens != out.BotStats[j].TotalTokens {
			return out.BotStats[i].TotalTokens > out.BotStats[j].TotalTokens
		}
		return out.BotStats[i].Calls > out.BotStats[j].Calls
	})

	for _, acc := range modelMap {
		if acc.stat.Calls > 0 {
			acc.stat.AvgDurationMs = acc.totalDur / int64(acc.stat.Calls)
		}
		out.ModelStats = append(out.ModelStats, acc.stat)
	}
	sort.Slice(out.ModelStats, func(i, j int) bool {
		if out.ModelStats[i].TotalTokens != out.ModelStats[j].TotalTokens {
			return out.ModelStats[i].TotalTokens > out.ModelStats[j].TotalTokens
		}
		return out.ModelStats[i].Calls > out.ModelStats[j].Calls
	})

	for _, p := range projMap {
		out.ProjectStats = append(out.ProjectStats, *p)
	}
	sort.Slice(out.ProjectStats, func(i, j int) bool {
		if out.ProjectStats[i].TotalTokens != out.ProjectStats[j].TotalTokens {
			return out.ProjectStats[i].TotalTokens > out.ProjectStats[j].TotalTokens
		}
		return out.ProjectStats[i].Calls > out.ProjectStats[j].Calls
	})

	for _, m := range memberMap {
		out.MemberStats = append(out.MemberStats, *m)
	}
	sort.Slice(out.MemberStats, func(i, j int) bool {
		if (out.MemberStats[i].UserUID == "_unassigned") != (out.MemberStats[j].UserUID == "_unassigned") {
			return out.MemberStats[i].UserUID != "_unassigned"
		}
		if out.MemberStats[i].TotalTokens != out.MemberStats[j].TotalTokens {
			return out.MemberStats[i].TotalTokens > out.MemberStats[j].TotalTokens
		}
		if out.MemberStats[i].AssignedReqs != out.MemberStats[j].AssignedReqs {
			return out.MemberStats[i].AssignedReqs > out.MemberStats[j].AssignedReqs
		}
		if out.MemberStats[i].Calls != out.MemberStats[j].Calls {
			return out.MemberStats[i].Calls > out.MemberStats[j].Calls
		}
		return out.MemberStats[i].DisplayName < out.MemberStats[j].DisplayName
	})

	for _, acc := range stageMap {
		if acc.stat.Executions > 0 {
			acc.stat.AvgDurationMs = acc.totalDur / int64(acc.stat.Executions)
		}
		out.StageBottlenecks = append(out.StageBottlenecks, acc.stat)
	}
	sort.Slice(out.StageBottlenecks, func(i, j int) bool {
		return out.StageBottlenecks[i].AvgDurationMs > out.StageBottlenecks[j].AvgDurationMs
	})

	sort.Slice(allRecords, func(i, j int) bool {
		return allRecords[i].CreatedAt.After(allRecords[j].CreatedAt)
	})
	if len(allRecords) > 10 {
		out.RecentCalls = allRecords[:10]
	} else {
		out.RecentCalls = allRecords
	}

	// 5. MCP Tool Call Logs & Latency
	var mcpLogs []domain.MCPToolCallLog
	qMCP := db.Model(&domain.MCPToolCallLog{})
	if !cutoff.IsZero() {
		qMCP = qMCP.Where("created_at >= ?", cutoff)
	}
	_ = qMCP.Find(&mcpLogs).Error
	type mcpAcc struct {
		stat     MCPToolUsageStat
		totalLat int64
	}
	mcpToolMap := map[string]*mcpAcc{}
	var mcpTotalLat int64
	for _, lg := range mcpLogs {
		out.MCPTotalCalls++
		if lg.Success {
			out.MCPSuccessCalls++
		}
		mcpTotalLat += lg.ElapsedMs
		acc, ok := mcpToolMap[lg.ToolName]
		if !ok {
			acc = &mcpAcc{stat: MCPToolUsageStat{ToolName: lg.ToolName}}
			mcpToolMap[lg.ToolName] = acc
		}
		acc.stat.Calls++
		if lg.Success {
			acc.stat.SuccessCalls++
		}
		acc.totalLat += lg.ElapsedMs
	}
	if out.MCPTotalCalls > 0 {
		out.MCPAvgLatencyMs = mcpTotalLat / out.MCPTotalCalls
	}
	for _, acc := range mcpToolMap {
		if acc.stat.Calls > 0 {
			acc.stat.AvgLatencyMs = acc.totalLat / int64(acc.stat.Calls)
		}
		out.MCPTopTools = append(out.MCPTopTools, acc.stat)
	}
	sort.Slice(out.MCPTopTools, func(i, j int) bool {
		return out.MCPTopTools[i].Calls > out.MCPTopTools[j].Calls
	})
	if len(out.MCPTopTools) > 10 {
		out.MCPTopTools = out.MCPTopTools[:10]
	}

	db.Model(&domain.InboxItem{}).Where("status = ?", "UNREAD").Count(&out.UnreadInbox)
	db.Model(&domain.RunnerNode{}).Where("status IN ?", []string{"ONLINE", "BUSY"}).Count(&out.OnlineRunners)

	return out, nil
}

// QueryUsageCalls returns a server-side filtered & paginated list of AI execution calls
// so the UsageMonitor trace table stays compact and fast even with tens of thousands of historical calls.
func QueryUsageCalls(db *gorm.DB, in UsageCallsQuery) (*PaginatedUsageCalls, error) {
	page := in.Page
	if page < 1 {
		page = 1
	}
	pageSize := in.PageSize
	if pageSize <= 0 {
		pageSize = 10
	}
	if pageSize > 50 {
		pageSize = 50
	}

	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	var cutoff time.Time
	if in.WindowDays > 0 {
		cutoff = todayStart.AddDate(0, 0, -(in.WindowDays - 1))
	}

	srcFilter := strings.ToLower(strings.TrimSpace(in.Source))
	if srcFilter == "" || srcFilter == "all" {
		srcFilter = "all"
	}
	qLower := strings.ToLower(strings.TrimSpace(in.Query))

	var projects []domain.Project
	_ = db.Find(&projects).Error
	projNameByUID := map[string]string{}
	for _, p := range projects {
		projNameByUID[p.UID] = p.Name
	}

	var bots []domain.BotAgent
	_ = db.Find(&bots).Error
	botByUID := map[string]domain.BotAgent{}
	botByName := map[string]domain.BotAgent{}
	for _, b := range bots {
		botByUID[b.UID] = b
		if b.Name != "" {
			botByName[b.Name] = b
		}
	}

	var reqs []domain.Requirement
	_ = db.Find(&reqs).Error
	reqByUID := map[string]domain.Requirement{}
	for _, r := range reqs {
		reqByUID[r.UID] = r
	}

	var runs []domain.WorkflowRun
	_ = db.Find(&runs).Error
	runByUID := map[string]domain.WorkflowRun{}
	for _, rn := range runs {
		runByUID[rn.UID] = rn
	}

	var chatSessions []domain.ChatSession
	_ = db.Find(&chatSessions).Error
	chatSessByUID := map[string]domain.ChatSession{}
	for _, cs := range chatSessions {
		chatSessByUID[cs.UID] = cs
	}

	var apJobs []domain.AutopilotJob
	_ = db.Find(&apJobs).Error
	apJobByUID := map[string]domain.AutopilotJob{}
	for _, j := range apJobs {
		apJobByUID[j.UID] = j
	}

	sourceLabels := map[string]string{
		"chat":          "Agent 对话",
		"group_mention": "需求群 @调用",
		"pipeline":      "流水线节点",
		"autopilot":     "定时任务",
	}

	records := make([]RecentUsageRecord, 0, 64)
	addRec := func(
		recID, source, botUID, botName, execKind, provider, model, projUID, contextTitle, status string,
		promptTokens, compTokens int,
		durMs int64,
		ts time.Time,
	) {
		if ts.IsZero() {
			ts = now
		}
		if !cutoff.IsZero() && ts.In(now.Location()).Before(cutoff) {
			return
		}
		resolvedBotName := strings.TrimSpace(botName)
		if resolvedBotName == "" {
			if b, ok := botByUID[botUID]; ok {
				resolvedBotName = b.Name
			} else {
				resolvedBotName = "未命名 Bot"
			}
		}
		if b, ok := botByUID[botUID]; ok {
			if execKind == "" {
				execKind = string(b.ExecutorKind)
			}
			if provider == "" {
				provider = b.Provider
			}
			if model == "" {
				model = b.Model
			}
		} else if b, ok := botByName[resolvedBotName]; ok {
			if execKind == "" {
				execKind = string(b.ExecutorKind)
			}
			if provider == "" {
				provider = b.Provider
			}
			if model == "" {
				model = b.Model
			}
		}

		normProvider, normModel, _ := normalizeProviderAndModel(provider, model, execKind)
		pName := "独立对话 / 未关联项目"
		if pk := strings.TrimSpace(projUID); pk != "" {
			if name, ok := projNameByUID[pk]; ok && name != "" {
				pName = name
			} else {
				pName = pk
			}
		}
		if qLower != "" {
			hay := strings.ToLower(resolvedBotName + " " + normProvider + " " + normModel + " " + pName + " " + contextTitle)
			if !strings.Contains(hay, qLower) {
				return
			}
		}
		tot := promptTokens + compTokens
		records = append(records, RecentUsageRecord{
			ID:               recID,
			Source:           source,
			SourceLabel:      fallback(sourceLabels[source], source),
			BotName:          resolvedBotName,
			Provider:         normProvider,
			Model:            normModel,
			ProjectName:      pName,
			ContextTitle:     contextTitle,
			PromptTokens:     promptTokens,
			CompletionTokens: compTokens,
			TotalTokens:      tot,
			DurationMs:       durMs,
			Status:           fallback(status, "DONE"),
			EstimatedCostUSD: estimateTokenCostUSD(normProvider, normModel, promptTokens, compTokens),
			CreatedAt:        ts,
		})
	}

	// Only scan the sources needed for this filter (with SQL cutoff pushdown)
	if srcFilter == "all" || srcFilter == "pipeline" {
		var stages []domain.StageExecution
		q := db.Model(&domain.StageExecution{}).Order("id DESC")
		if !cutoff.IsZero() {
			q = q.Where("created_at >= ? OR started_at >= ?", cutoff, cutoff)
		}
		_ = q.Limit(500).Find(&stages).Error
		for _, st := range stages {
			ts := st.CreatedAt
			if st.StartedAt != nil && !st.StartedAt.IsZero() {
				ts = *st.StartedAt
			}
			var projUID, ctxTitle string
			if rn, ok := runByUID[st.RunUID]; ok {
				if rq, ok := reqByUID[rn.RequirementUID]; ok {
					projUID = rq.ProjectUID
					ctxTitle = rq.Title + " · " + st.NodeName
				}
			}
			if ctxTitle == "" {
				ctxTitle = st.NodeName
			}
			addRec(st.UID, "pipeline", st.BotUID, st.BotName, string(st.ExecutorKind), st.Provider, st.Model,
				projUID, ctxTitle, st.Status, st.PromptTokens, st.CompletionTokens, st.DurationMs, ts)
		}
	}

	if srcFilter == "all" || srcFilter == "chat" {
		var chatMsgs []domain.ChatMessage
		q := db.Model(&domain.ChatMessage{}).Where("role = ?", "assistant").Order("id DESC")
		if !cutoff.IsZero() {
			q = q.Where("created_at >= ?", cutoff)
		}
		_ = q.Limit(500).Find(&chatMsgs).Error
		for _, m := range chatMsgs {
			sess := chatSessByUID[m.SessionUID]
			botUID := fallback(m.BotUID, sess.BotUID)
			botName := fallback(m.BotName, sess.BotName)
			b := botByUID[botUID]
			addRec(m.UID, "chat", botUID, botName, string(b.ExecutorKind), b.Provider, fallback(m.ModelName, b.Model),
				sess.ProjectUID, sess.Title, m.Status, m.PromptTokens, m.CompletionTokens, m.ElapsedMs, m.CreatedAt)
		}
	}

	if srcFilter == "all" || srcFilter == "group_mention" {
		var grpMsgs []domain.RequirementMessage
		q := db.Model(&domain.RequirementMessage{}).Where("sender_type = ? AND msg_kind = ?", "agent", "text").Order("id DESC")
		if !cutoff.IsZero() {
			q = q.Where("created_at >= ?", cutoff)
		}
		_ = q.Limit(500).Find(&grpMsgs).Error
		for _, gm := range grpMsgs {
			var meta struct {
				Status           string `json:"status"`
				DurationMs       int64  `json:"durationMs"`
				PromptTokens     int    `json:"promptTokens"`
				CompletionTokens int    `json:"completionTokens"`
				Model            string `json:"model"`
				Provider         string `json:"provider"`
			}
			if strings.TrimSpace(gm.MetaJSON) != "" {
				_ = json.Unmarshal([]byte(gm.MetaJSON), &meta)
			}
			if gm.StageUID != "" && meta.PromptTokens == 0 && meta.CompletionTokens == 0 && meta.DurationMs == 0 {
				continue
			}
			rq := reqByUID[gm.RequirementUID]
			addRec(gm.UID, "group_mention", gm.BotUID, gm.SenderName, gm.ExecutorKind, meta.Provider, meta.Model,
				rq.ProjectUID, rq.Title, fallback(meta.Status, "DONE"), meta.PromptTokens, meta.CompletionTokens, meta.DurationMs, gm.CreatedAt)
		}
	}

	if srcFilter == "all" || srcFilter == "autopilot" {
		var apRuns []domain.AutopilotRun
		q := db.Model(&domain.AutopilotRun{}).Order("id DESC")
		if !cutoff.IsZero() {
			q = q.Where("started_at >= ?", cutoff)
		}
		_ = q.Limit(500).Find(&apRuns).Error
		for _, r := range apRuns {
			job := apJobByUID[r.JobUID]
			b := botByUID[job.BotUID]
			addRec(r.UID, "autopilot", job.BotUID, fallback(job.BotName, b.Name), string(b.ExecutorKind), b.Provider, b.Model,
				job.ProjectUID, fallback(job.Name, r.JobUID), r.Status, r.PromptTokens, r.CompletionTokens, r.DurationMs, r.StartedAt)
		}
	}

	sort.Slice(records, func(i, j int) bool {
		return records[i].CreatedAt.After(records[j].CreatedAt)
	})

	total := len(records)
	totalPages := (total + pageSize - 1) / pageSize
	if totalPages == 0 {
		totalPages = 1
	}
	if page > totalPages {
		page = totalPages
	}
	start := (page - 1) * pageSize
	end := start + pageSize
	if start > total {
		start = total
	}
	if end > total {
		end = total
	}
	items := records[start:end]
	if items == nil {
		items = []RecentUsageRecord{}
	}

	return &PaginatedUsageCalls{
		Items:      items,
		Total:      total,
		Page:       page,
		PageSize:   pageSize,
		TotalPages: totalPages,
	}, nil
}
