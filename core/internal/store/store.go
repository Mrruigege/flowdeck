package store

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Open initializes the local SQLite database.
func Open(dsn string) (*gorm.DB, error) {
	return OpenSQLite(dsn)
}

func OpenSQLite(dsn string) (*gorm.DB, error) {
	if dsn != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(dsn), 0o755); err != nil {
			return nil, fmt.Errorf("mkdir db dir: %w", err)
		}
	}
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		return nil, err
	}
	if sqlDB, err := db.DB(); err == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if dsn != ":memory:" {
		db.Exec("PRAGMA journal_mode=WAL;")
		db.Exec("PRAGMA synchronous=NORMAL;")
		db.Exec("PRAGMA busy_timeout=5000;")
		db.Exec("PRAGMA foreign_keys=ON;")
	}
	if err := migrateAndSeed(db); err != nil {
		return nil, err
	}
	return db, nil
}

func migrateAndSeed(db *gorm.DB) error {
	if err := db.AutoMigrate(
		&domain.WorkspaceSession{},
		&domain.LocalRepo{},
		&domain.Space{},
		&domain.Requirement{},
		&domain.BotAgent{},
		&domain.WorkflowTemplate{},
		&domain.WorkflowRun{},
		&domain.StageExecution{},
		&domain.Artifact{},
		&domain.RequirementMessage{},
		&domain.DiffComment{},
		&domain.MemoryItem{},
		&domain.MCPServer{},
		&domain.MCPHttpGroup{},
		&domain.MCPTool{},
		&domain.MCPToolCallLog{},
		&domain.NotificationChannel{},
		&domain.Project{},
		&domain.ProjectRepository{},
		&domain.SkillDefinition{},
		&domain.ChatSession{},
		&domain.ChatMessage{},
		&domain.AutopilotJob{},
		&domain.AutopilotRun{},
		&domain.InboxItem{},
	); err != nil {
		return err
	}
	return seedDefaults(db)
}

func seedDefaults(db *gorm.DB) error {
	var count int64
	db.Model(&domain.Space{}).Count(&count)
	if count > 0 {
		return ensureMVPDefaults(db)
	}

	personalSpace := domain.Space{
		UID:         "spc_personal_default",
		Scope:       domain.ScopePersonal,
		Name:        "本地工作台",
		Slug:        "personal",
		Description: "本机私有研发工作台：在隔离 Git Worktree 中编排多 Agent 协同开发、自主裁判群聊、代码审查与自动化任务。",
	}
	if err := db.Create(&personalSpace).Error; err != nil {
		return err
	}

	bots := []domain.BotAgent{
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     personalSpace.UID,
			Scope:        domain.ScopePersonal,
			RoleKey:      "architect",
			Name:         "架构设计助手",
			Description:  "负责需求拆解、技术方案设计与边界评估。",
			ExecutorKind: domain.ExecutorBuiltinAPI,
			Provider:     "anthropic",
			Model:        "claude-sonnet-4-6",
			APIKeyEnv:    "ANTHROPIC_API_KEY",
			SystemPrompt: "你是资深研发架构师。请针对输入需求输出简洁、可执行的技术分析与实施方案（包含核心改动点、边界条件和验证步骤）。",
			Enabled:      true,
		},
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     personalSpace.UID,
			Scope:        domain.ScopePersonal,
			RoleKey:      "local-coder",
			Name:         "Claude Code 工程师",
			Description:  "运行在本机 Worktree，复用个人订阅与本地依赖，支持实时流式工具调用与 Diff 审阅。",
			ExecutorKind: domain.ExecutorLocalCLI,
			Provider:     "claude",
			Model:        "",
			SystemPrompt: "你是本地编码工程师。请在隔离的 Git Worktree 中按技术方案完成最小可行改动并补充必要测试。",
			Enabled:      true,
		},
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     personalSpace.UID,
			Scope:        domain.ScopePersonal,
			RoleKey:      "local-codex",
			Name:         "Codex 独立审查员",
			Description:  "使用本机 Codex CLI 做跨模型独立 Code Review 与单测补齐。",
			ExecutorKind: domain.ExecutorLocalCLI,
			Provider:     "codex",
			Model:        "",
			Enabled:      true,
		},
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     personalSpace.UID,
			Scope:        domain.ScopePersonal,
			RoleKey:      "local-ollama",
			Name:         "Ollama 本地总结助手",
			Description:  "连接本机 Ollama 服务执行隐私敏感的日志脱敏与快速摘要，零云端数据外传。",
			ExecutorKind: domain.ExecutorLocalOllama,
			Provider:     "ollama",
			Model:        "qwen2.5-coder:7b",
			BaseURL:      "http://127.0.0.1:11434",
			Enabled:      true,
		},
	}
	for i := range bots {
		if err := db.Create(&bots[i]).Error; err != nil {
			return err
		}
	}

	templates := []domain.WorkflowTemplate{
		{
			UID:         "wft_mvp_3stage",
			SpaceUID:    personalSpace.UID,
			Scope:       domain.ScopePersonal,
			Name:        "标准三阶段交付流（需求分析 → 编码实现 → Diff 审阅审批）",
			Description: "默认状态机：方案拆解 → 独立 Worktree 编码并采集 Diff → 人工行内批注与审批门禁（打回自动重做）。",
			GraphJSON:   `{"nodes":[{"key":"analyze","name":"需求分析与方案拆解","type":"ai","role":"architect","artifactKind":"TECH_PLAN"},{"key":"implement","name":"Worktree 编码实现","type":"ai","role":"local-coder","artifactKind":"SUMMARY","captureDiff":true},{"key":"approve","name":"Git Diff 审阅与人工审批","type":"human_gate","diffReview":true,"rejectTarget":"implement"}]}`,
		},
		{
			UID:         "wft_hybrid_delivery",
			SpaceUID:    personalSpace.UID,
			Scope:       domain.ScopePersonal,
			Name:        "多 Agent 并行校验交付流（方案 → 编码 → 并行门禁+审查 → 人工审批）",
			Description: "示范并行 Fan-out/Fan-in 与自动门禁失败自动打回 AI 修复的完整多 Agent 编排能力。",
			GraphJSON:   `{"nodes":[{"key":"analyze","name":"架构方案设计","type":"ai","role":"architect","artifactKind":"TECH_PLAN"},{"key":"implement","name":"Worktree 编码实现","type":"ai","role":"local-coder","artifactKind":"SUMMARY","captureDiff":true},{"key":"verify","name":"并行验证（自动门禁 + 跨模型审查）","type":"parallel","branches":[{"key":"auto_check","name":"本地自动化门禁","type":"auto_gate","cmd":"git status --short","maxRetries":1,"retryTarget":"implement"},{"key":"peer_review","name":"跨模型独立审查","type":"ai","role":"local-codex","artifactKind":"SUMMARY"}]},{"key":"approve","name":"人工 Diff 审批门禁","type":"human_gate","diffReview":true,"rejectTarget":"implement"}]}`,
		},
	}
	for i := range templates {
		if err := db.Create(&templates[i]).Error; err != nil {
			return err
		}
	}

	memories := []domain.MemoryItem{
		{
			UID:      "mem_" + uuid.NewString()[:8],
			SpaceUID: personalSpace.UID,
			Scope:    domain.ScopePersonal,
			Layer:    "PERSONAL",
			Category: "GUIDELINE",
			Title:    "全局工程规范",
			Content:  "所有代码改动需在独立 Git Worktree 分支完成，保留清晰 Diff，优先补充单元测试并确保无敏感密钥写入仓库。",
			Pinned:   true,
		},
		{
			UID:      "mem_" + uuid.NewString()[:8],
			SpaceUID: personalSpace.UID,
			Scope:    domain.ScopePersonal,
			Layer:    "PERSONAL",
			Category: "PREFERENCE",
			Title:    "输出偏好",
			Content:  "技术方案和代码审查摘要优先使用中文要点列表，明确列出涉及的文件路径与验证结果。",
			Pinned:   true,
		},
	}
	for i := range memories {
		if err := db.Create(&memories[i]).Error; err != nil {
			return err
		}
	}

	reqs := []domain.Requirement{
		{
			UID:           "req_" + uuid.NewString()[:8],
			Code:          "FD-101",
			SpaceUID:      personalSpace.UID,
			ProjectUID:    "prj_personal_lab",
			Scope:         domain.ScopePersonal,
			Title:         "示例需求：体验 Worktree 多 Agent 协同与 Diff 审阅",
			Description:   "在本地隔离分支中由多个 AI Bot 协同完成分析、编码与代码审查，并生成可视化 Diff。",
			Status:        "BACKLOG",
			Priority:      "MEDIUM",
			SourceType:    "MANUAL",
			ExecutionMode: "LOCAL",
		},
	}
	for i := range reqs {
		if err := db.Create(&reqs[i]).Error; err != nil {
			return err
		}
	}
	return ensureMVPDefaults(db)
}

func ensureMVPDefaults(db *gorm.DB) error {
	var cnt int64
	db.Model(&domain.WorkflowTemplate{}).Where("uid = ?", "wft_mvp_3stage").Count(&cnt)
	if cnt == 0 {
		tpl := domain.WorkflowTemplate{
			UID:         "wft_mvp_3stage",
			SpaceUID:    "spc_personal_default",
			Scope:       domain.ScopePersonal,
			Name:        "标准三阶段交付流（需求分析 → 编码实现 → Diff 审阅审批）",
			Description: "默认状态机：方案拆解 → 独立 Worktree 编码并采集 Diff → 人工行内批注与审批门禁。",
			GraphJSON:   `{"nodes":[{"key":"analyze","name":"需求分析与方案拆解","type":"ai","role":"architect","artifactKind":"TECH_PLAN"},{"key":"implement","name":"Worktree 编码实现","type":"ai","role":"local-coder","artifactKind":"SUMMARY","captureDiff":true},{"key":"approve","name":"Git Diff 审阅与人工审批","type":"human_gate","diffReview":true,"rejectTarget":"implement"}]}`,
		}
		if err := db.Create(&tpl).Error; err != nil {
			return err
		}
	}

	var mcpCnt int64
	db.Model(&domain.MCPTool{}).Count(&mcpCnt)
	if mcpCnt == 0 {
		seedTool := domain.MCPTool{
			UID:             "mcp_github_repo_info",
			SpaceUID:        "spc_personal_default",
			Scope:           domain.ScopePersonal,
			GroupName:       "github",
			Name:            "github_repo_info",
			Description:     "通过 GitHub REST API 查询指定仓库的元信息（示范零代码 HTTP→MCP 映射）",
			Method:          "GET",
			URLTemplate:     "https://api.github.com/repos/{{owner}}/{{repo}}",
			HeadersJSON:     `{"Accept":"application/vnd.github+json","User-Agent":"FlowDeck-MCP"}`,
			InputSchemaJSON: `{"type":"object","properties":{"owner":{"type":"string","description":"Repository owner"},"repo":{"type":"string","description":"Repository name"}},"required":["owner","repo"]}`,
			Enabled:         true,
		}
		if err := db.Create(&seedTool).Error; err != nil {
			return err
		}
	}

	var projCnt int64
	db.Model(&domain.Project{}).Count(&projCnt)
	if projCnt == 0 {
		projects := []domain.Project{
			{
				UID:           "prj_personal_lab",
				Code:          "local-lab",
				SpaceUID:      "spc_personal_default",
				Scope:         domain.ScopePersonal,
				Name:          "本地实验沙箱",
				Description:   "本机私有实验项目：快速验证新模型、Prompt 与本地工具链。",
				BaseBranch:    "main",
				BranchPrefix:  "lab/",
				MergeStrategy: "PATCH_ONLY",
				ProjectRules:  "优先最小化改动并输出中文总结。",
			},
		}
		for i := range projects {
			if err := db.Create(&projects[i]).Error; err != nil {
				return err
			}
		}
		db.Model(&domain.Requirement{}).Where("project_uid = ''").Update("project_uid", "prj_personal_lab")
	}

	var skillCnt int64
	db.Model(&domain.SkillDefinition{}).Count(&skillCnt)
	if skillCnt == 0 {
		skills := []domain.SkillDefinition{
			{
				UID:         "skl_go_tdd",
				Code:        "go-race-tdd",
				SpaceUID:    "spc_personal_default",
				Scope:       domain.ScopePersonal,
				Name:        "Go 并发安全与表驱动单测规范",
				Description: "指导编码 Agent 在改动 Go 服务时优先补齐 `-race` 竞态安全测试与边界错误校验。",
				ContentMd:   "# Go 并发与测试 Skill\n- 所有共享状态读写必须加锁或使用原子操作。\n- 新增 API 必须编写 `httptest` 端到端用例并运行 `go test -race ./...`。\n- 禁止忽略 `error` 返回值。",
				SourceType:  "INLINE",
				Builtin:     true,
				Enabled:     true,
			},
			{
				UID:         "skl_diff_review",
				Code:        "cross-model-review",
				SpaceUID:    "spc_personal_default",
				Scope:       domain.ScopePersonal,
				Name:        "跨模型独立代码审查清单",
				Description: "从安全性、并发竞态、错误处理、性能退化四个维度逐行审查 Git Diff。",
				ContentMd:   "# Code Review Checklist\n1. **安全**：是否存在注入、越权、明文密钥泄露？\n2. **并发**：是否存在数据竞争、Goroutine 泄漏？\n3. **边界**：空值、超时、大输入是否优雅降级？\n4. **可维护性**：是否保持最小变更范围？",
				SourceType:  "INLINE",
				Builtin:     true,
				Enabled:     true,
			},
			{
				UID:         "skl_prd_struct",
				Code:        "prd-tech-design",
				SpaceUID:    "spc_personal_default",
				Scope:       domain.ScopePersonal,
				Name:        "结构化需求拆解与技术方案模板",
				Description: "统一输出背景目标、核心数据模型变更、API 契约、风险与回滚方案。",
				ContentMd:   "# 技术方案结构\n- 背景与验收标准\n- 涉及模块与文件路径\n- 核心状态机与接口契约\n- 测试与灰度回滚策略",
				SourceType:  "INLINE",
				Builtin:     true,
				Enabled:     true,
			},
		}
		for i := range skills {
			if err := db.Create(&skills[i]).Error; err != nil {
				return err
			}
		}
	}

	var apCnt int64
	db.Model(&domain.AutopilotJob{}).Count(&apCnt)
	if apCnt == 0 {
		var firstBot domain.BotAgent
		_ = db.Order("id ASC").First(&firstBot).Error
		jobs := []domain.AutopilotJob{
			{
				UID:          "apj_daily_review",
				Code:         "daily-code-audit",
				SpaceUID:     "spc_personal_default",
				Scope:        domain.ScopePersonal,
				Name:         "每日主干代码健康与安全巡检",
				Description:  "每天上午 9:30 自动检查近 24h 变更、潜在并发风险与测试覆盖率，并沉淀摘要至收件箱。",
				Runbook:      "检查目标项目近期代码变更，梳理潜在风险点、未处理 TODO 与建议补充的单测清单，输出结构化巡检报告。",
				BotUID:       firstBot.UID,
				BotName:      firstBot.Name,
				ProjectUID:   "prj_personal_lab",
				TriggerType:  "CRON",
				CronExpr:     "30 9 * * 1-5",
				WebhookToken: "whk_" + uuid.NewString()[:12],
				DryRun:       true,
				Enabled:      true,
			},
		}
		for i := range jobs {
			if err := db.Create(&jobs[i]).Error; err != nil {
				return err
			}
		}
	}
	return backfillMCPHttpGroups(db)
}

func inferToolGroupSlug(name string) string {
	n := strings.ToLower(strings.TrimSpace(name))
	if n == "" {
		return "default"
	}
	for _, sep := range []string{"_", "-", ".", "/"} {
		if idx := strings.Index(n, sep); idx > 0 {
			cand := n[:idx]
			if len(cand) >= 2 && len(cand) <= 32 {
				return cand
			}
		}
	}
	return "default"
}

func defaultGroupDisplayName(slug string) string {
	switch strings.ToLower(strings.TrimSpace(slug)) {
	case "jenkins":
		return "Jenkins CI/CD"
	case "github":
		return "GitHub REST API"
	case "gitlab":
		return "GitLab API"
	case "jira":
		return "Jira"
	case "feishu", "lark":
		return "飞书开放平台"
	case "default":
		return "默认接口分组"
	default:
		if len(slug) == 0 {
			return "默认接口分组"
		}
		return strings.ToUpper(slug[:1]) + slug[1:]
	}
}

func backfillMCPHttpGroups(db *gorm.DB) error {
	var tools []domain.MCPTool
	if err := db.Order("id ASC").Find(&tools).Error; err != nil {
		return err
	}
	seenSlugs := map[string]string{}
	for _, tl := range tools {
		slug := strings.ToLower(strings.TrimSpace(tl.GroupName))
		if slug == "" {
			slug = inferToolGroupSlug(tl.Name)
			_ = db.Model(&domain.MCPTool{}).Where("id = ?", tl.ID).Update("group_name", slug).Error
		}
		if _, exists := seenSlugs[slug]; !exists {
			seenSlugs[slug] = tl.URLTemplate
		}
	}
	for slug, sampleURL := range seenSlugs {
		var cnt int64
		db.Model(&domain.MCPHttpGroup{}).Where("slug = ?", slug).Count(&cnt)
		if cnt > 0 {
			continue
		}
		baseURL := ""
		if strings.HasPrefix(sampleURL, "http://") || strings.HasPrefix(sampleURL, "https://") {
			if idx := strings.Index(sampleURL, "://"); idx > 0 {
				rest := sampleURL[idx+3:]
				if slash := strings.Index(rest, "/"); slash > 0 {
					baseURL = sampleURL[:idx+3+slash]
				}
			}
		}
		grp := domain.MCPHttpGroup{
			UID:         "mhg_" + uuid.NewString()[:8],
			Slug:        slug,
			DisplayName: defaultGroupDisplayName(slug),
			BaseURL:     baseURL,
			AuthType:    "none",
			Enabled:     true,
		}
		_ = db.Create(&grp).Error
	}
	return nil
}
