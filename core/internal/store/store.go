package store

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/auth"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/glebarez/sqlite"
	gomysql "github.com/go-sql-driver/mysql"
	"github.com/google/uuid"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var safeMySQLIdentRe = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)

func ensureMySQLDatabase(dsn string) error {
	cfg, err := gomysql.ParseDSN(dsn)
	if err != nil {
		return fmt.Errorf("parse mysql dsn: %w", err)
	}
	dbName := strings.TrimSpace(cfg.DBName)
	if dbName == "" {
		return nil
	}
	if !safeMySQLIdentRe.MatchString(dbName) {
		return fmt.Errorf("unsafe mysql database name %q", dbName)
	}
	adminCfg := *cfg
	adminCfg.DBName = ""
	rawDB, err := sql.Open("mysql", adminCfg.FormatDSN())
	if err != nil {
		return err
	}
	defer rawDB.Close()
	_, err = rawDB.Exec(fmt.Sprintf("CREATE DATABASE IF NOT EXISTS `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci", dbName))
	if err != nil {
		return fmt.Errorf("auto-create database %q failed (%w); please run: CREATE DATABASE IF NOT EXISTS `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;", dbName, err, dbName)
	}
	return nil
}

// Open initializes either SQLite (local desktop / quick preview) or MySQL 8 (team production server).
func Open(driver, dsn string) (*gorm.DB, error) {
	drv := strings.ToLower(strings.TrimSpace(driver))
	if drv == "" {
		drv = "sqlite"
	}
	switch drv {
	case "mysql":
		if strings.TrimSpace(dsn) == "" {
			return nil, fmt.Errorf("mysql driver requires FLOWDECK_DB_DSN / --db-dsn")
		}
		db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{
			Logger: logger.Default.LogMode(logger.Silent),
		})
		if err != nil && strings.Contains(err.Error(), "1049") {
			if createErr := ensureMySQLDatabase(dsn); createErr != nil {
				return nil, fmt.Errorf("open mysql: %w", createErr)
			}
			db, err = gorm.Open(mysql.Open(dsn), &gorm.Config{
				Logger: logger.Default.LogMode(logger.Silent),
			})
		}
		if err != nil {
			return nil, fmt.Errorf("open mysql: %w", err)
		}
		if sqlDB, err := db.DB(); err == nil {
			sqlDB.SetMaxOpenConns(25)
			sqlDB.SetMaxIdleConns(10)
			sqlDB.SetConnMaxLifetime(30 * time.Minute)
		}
		if err := migrateAndSeed(db); err != nil {
			return nil, err
		}
		return db, nil
	case "sqlite":
		return OpenSQLite(dsn)
	default:
		return nil, fmt.Errorf("unsupported db driver %q (use sqlite or mysql)", driver)
	}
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
		&domain.User{},
		&domain.AuthToken{},
		&domain.RunnerNode{},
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
	if err := seedDefaults(db); err != nil {
		return err
	}
	return nil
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
		Name:        "个人实验空间",
		Slug:        "personal",
		Description: "本机私有空间：零阻力跑本地机器人、技术原型与私人草稿，成熟后可一键发布到团队空间。",
	}
	teamSpace := domain.Space{
		UID:         "spc_team_default",
		Scope:       domain.ScopeTeam,
		Name:        "核心研发团队",
		Slug:        "team-core",
		Description: "团队共享空间：统一收敛需求看板、状态机流水线、产物 Diff、共享记忆与远程机器人。",
	}
	if err := db.Create(&personalSpace).Error; err != nil {
		return err
	}
	if err := db.Create(&teamSpace).Error; err != nil {
		return err
	}

	bots := []domain.BotAgent{
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     teamSpace.UID,
			Scope:        domain.ScopeTeam,
			RoleKey:      "architect",
			Name:         "云端架构评审助手",
			Description:  "团队内置 API 轻机器人：无需安装本地 CLI，负责需求澄清、方案设计与跨模型代码审查。",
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
			Name:         "本机 Claude Code 工程师",
			Description:  "运行在开发者本机 Worktree，复用个人订阅与本地依赖，支持实时流与 Diff 回传团队。",
			ExecutorKind: domain.ExecutorLocalCLI,
			Provider:     "claude",
			Model:        "",
			SystemPrompt: "你是本地编码工程师。请在隔离的 Git Worktree 中按技术方案完成最小可行改动并补充必要测试。",
			RunnerTag:    "local",
			Enabled:      true,
		},
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     personalSpace.UID,
			Scope:        domain.ScopePersonal,
			RoleKey:      "local-codex",
			Name:         "本机 Codex 独立审查员",
			Description:  "使用本机 Codex CLI 做跨模型独立 Code Review 与单测补齐。",
			ExecutorKind: domain.ExecutorLocalCLI,
			Provider:     "codex",
			Model:        "",
			RunnerTag:    "local",
			Enabled:      true,
		},
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     personalSpace.UID,
			Scope:        domain.ScopePersonal,
			RoleKey:      "local-ollama",
			Name:         "本机 Ollama 轻量总结助手",
			Description:  "连接本机 Ollama 服务执行隐私敏感的日志脱敏与快速摘要，零云端数据外传。",
			ExecutorKind: domain.ExecutorLocalOllama,
			Provider:     "ollama",
			Model:        "qwen2.5-coder:7b",
			BaseURL:      "http://127.0.0.1:11434",
			RunnerTag:    "local",
			Enabled:      true,
		},
		{
			UID:          "bot_" + uuid.NewString()[:8],
			SpaceUID:     teamSpace.UID,
			Scope:        domain.ScopeTeam,
			RoleKey:      "remote-ci",
			Name:         "远程 Linux 构建与巡检节点",
			Description:  "注册在团队控制面的远程 Runner，承接重型构建与 24h 无人值守巡检。",
			ExecutorKind: domain.ExecutorRemoteRunner,
			Provider:     "claude",
			RunnerTag:    "linux-build",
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
			SpaceUID:    teamSpace.UID,
			Scope:       domain.ScopeTeam,
			Name:        "标准三阶段交付流（需求分析 → 编码实现 → Diff 审阅审批）",
			Description: "M1 默认状态机：云端/内置助手做需求分析与方案拆解，本机 Runner 在独立 Worktree 编码并回传 Diff，最后进入行内批注与人工审批门禁（打回自动重做）。",
			GraphJSON:   `{"nodes":[{"key":"analyze","name":"需求分析与方案拆解","type":"ai","role":"architect","artifactKind":"TECH_PLAN"},{"key":"implement","name":"本机 Worktree 编码实现","type":"ai","role":"local-coder","artifactKind":"SUMMARY","captureDiff":true},{"key":"approve","name":"Git Diff 审阅与人工审批","type":"human_gate","diffReview":true,"rejectTarget":"implement"}]}`,
		},
		{
			UID:         "wft_hybrid_delivery",
			SpaceUID:    teamSpace.UID,
			Scope:       domain.ScopeTeam,
			Name:        "混合研发交付流（云端方案 → 本机编码 → 并行校验[自动门禁重试+跨模型审查] → 人工 Diff 审批）",
			Description: "示范并行 Fan-out/Fan-in 与自动门禁失败自动打回 AI 修复的完整混合编排能力。",
			GraphJSON:   `{"nodes":[{"key":"analyze","name":"架构方案设计","type":"ai","role":"architect","artifactKind":"TECH_PLAN"},{"key":"implement","name":"本机 Worktree 编码","type":"ai","role":"local-coder","artifactKind":"SUMMARY","captureDiff":true},{"key":"verify","name":"并行验证（自动门禁 + 跨模型审查）","type":"parallel","branches":[{"key":"auto_check","name":"本地自动化门禁","type":"auto_gate","cmd":"git status --short","maxRetries":1,"retryTarget":"implement"},{"key":"peer_review","name":"跨模型独立审查","type":"ai","role":"local-codex","artifactKind":"SUMMARY"}]},{"key":"approve","name":"人工 Diff 审批门禁","type":"human_gate","diffReview":true,"rejectTarget":"implement"}]}`,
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
			SpaceUID: teamSpace.UID,
			Scope:    domain.ScopeTeam,
			Layer:    "TEAM_GLOBAL",
			Category: "GUIDELINE",
			Title:    "团队全局工程规范（TEAM_GLOBAL）",
			Content:  "所有代码改动需在独立 Git Worktree 分支完成，保留清晰 Diff，优先补充单元测试并确保无敏感密钥写入仓库。",
			Pinned:   true,
		},
		{
			UID:      "mem_" + uuid.NewString()[:8],
			SpaceUID: teamSpace.UID,
			Scope:    domain.ScopeTeam,
			Layer:    "TEAM_PROJECT",
			Category: "ARCHITECTURE",
			Title:    "FlowDeck 项目约束（TEAM_PROJECT）",
			Content:  "Go 后端坚持 stdlib 优先与 race-free 并发安全，React 前端保持亮暗双主题与移动端适配。",
			Pinned:   true,
		},
		{
			UID:      "mem_" + uuid.NewString()[:8],
			SpaceUID: personalSpace.UID,
			Scope:    domain.ScopePersonal,
			Layer:    "PERSONAL",
			Category: "PREFERENCE",
			Title:    "个人输出偏好（PERSONAL）",
			Content:  "技术方案和代码审查摘要优先使用中文要点列表，明确列出涉及的文件路径与回滚方式。",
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
			SpaceUID:      teamSpace.UID,
			ProjectUID:    "prj_flowdeck_core",
			Scope:         domain.ScopeTeam,
			Title:         "实现 Git Worktree 可视化 Diff 审阅与行内批注回流",
			Description:   "团队需求示例：编码阶段由开发者本机 Runner 执行，Diff 与摘要自动收敛回团队工作区；审批不通过时携带行内批注自动打回重做。",
			Status:        "BACKLOG",
			Priority:      "HIGH",
			SourceType:    "MANUAL",
			Assignee:      "developer",
			ExecutionMode: "HYBRID",
		},
		{
			UID:           "req_" + uuid.NewString()[:8],
			Code:          "FD-102",
			SpaceUID:      personalSpace.UID,
			ProjectUID:    "prj_personal_lab",
			Scope:         domain.ScopePersonal,
			Title:         "本地原型：测试 Ollama 本地模型做日志脱敏总结",
			Description:   "个人实验示例：先在本地零审批跑通，验证有效后可一键 Promote 到团队空间共享。",
			Status:        "BACKLOG",
			Priority:      "MEDIUM",
			SourceType:    "CLI",
			Assignee:      "me",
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

// ensureMVPDefaults backfills M1/M2 defaults on existing SQLite databases.
func ensureMVPDefaults(db *gorm.DB) error {
	var cnt int64
	db.Model(&domain.WorkflowTemplate{}).Where("uid = ?", "wft_mvp_3stage").Count(&cnt)
	if cnt == 0 {
		tpl := domain.WorkflowTemplate{
			UID:         "wft_mvp_3stage",
			SpaceUID:    "spc_team_default",
			Scope:       domain.ScopeTeam,
			Name:        "标准三阶段交付流（需求分析 → 编码实现 → Diff 审阅审批）",
			Description: "M1 默认状态机：云端/内置助手做需求分析与方案拆解，本机 Runner 在独立 Worktree 编码并回传 Diff，最后进入行内批注与人工审批门禁。",
			GraphJSON:   `{"nodes":[{"key":"analyze","name":"需求分析与方案拆解","type":"ai","role":"architect","artifactKind":"TECH_PLAN"},{"key":"implement","name":"本机 Worktree 编码实现","type":"ai","role":"local-coder","artifactKind":"SUMMARY","captureDiff":true},{"key":"approve","name":"Git Diff 审阅与人工审批","type":"human_gate","diffReview":true,"rejectTarget":"implement"}]}`,
		}
		if err := db.Create(&tpl).Error; err != nil {
			return err
		}
	}

	var userCnt int64
	db.Model(&domain.User{}).Count(&userCnt)
	if userCnt == 0 {
		adminPwd := os.Getenv("FLOWDECK_ADMIN_PASSWORD")
		if adminPwd == "" {
			adminPwd = "flowdeck-admin"
		}
		users := []domain.User{
			{
				UID:          "usr_admin_default",
				Username:     "admin",
				DisplayName:  "Team Admin",
				Email:        "admin@flowdeck.local",
				PasswordHash: auth.HashPassword(adminPwd),
				Role:         domain.RoleAdmin,
				Active:       true,
			},
			{
				UID:          "usr_dev_default",
				Username:     "developer",
				DisplayName:  "Core Developer",
				Email:        "dev@flowdeck.local",
				PasswordHash: auth.HashPassword("flowdeck-dev"),
				Role:         domain.RoleMember,
				Active:       true,
			},
			{
				UID:          "usr_viewer_default",
				Username:     "viewer",
				DisplayName:  "Stakeholder Viewer",
				Email:        "viewer@flowdeck.local",
				PasswordHash: auth.HashPassword("flowdeck-viewer"),
				Role:         domain.RoleViewer,
				Active:       true,
			},
		}
		for i := range users {
			if err := db.Create(&users[i]).Error; err != nil {
				return err
			}
		}
	}
	var mcpCnt int64
	db.Model(&domain.MCPTool{}).Count(&mcpCnt)
	if mcpCnt == 0 {
		seedTool := domain.MCPTool{
			UID:             "mcp_github_repo_info",
			SpaceUID:        "spc_team_default",
			Scope:           domain.ScopeTeam,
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
				UID:           "prj_flowdeck_core",
				Code:          "flowdeck",
				SpaceUID:      "spc_team_default",
				Scope:         domain.ScopeTeam,
				Name:          "FlowDeck 研发工作台",
				Description:   "核心团队项目：支持多仓库 Worktree 隔离开发、并行门禁校验与 Diff 审批回流。",
				BaseBranch:    "main",
				BranchPrefix:  "flowdeck/",
				MergeStrategy: "CREATE_MR",
				ProjectRules:  "1. 任何核心改动需补充 `-race` 单元测试；2. 不允许将明文 API Key 写入仓库或数据库。",
			},
			{
				UID:           "prj_personal_lab",
				Code:          "local-lab",
				SpaceUID:      "spc_personal_default",
				Scope:         domain.ScopePersonal,
				Name:          "个人实验沙箱",
				Description:   "本机私有实验项目：快速验证新模型、Prompt 与本地工具链，成熟后可一键 Promote 至团队项目。",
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
		// Backfill existing unlinked requirements into default projects
		db.Model(&domain.Requirement{}).Where("project_uid = '' AND scope = ?", domain.ScopeTeam).Update("project_uid", "prj_flowdeck_core")
		db.Model(&domain.Requirement{}).Where("project_uid = '' AND scope = ?", domain.ScopePersonal).Update("project_uid", "prj_personal_lab")
	}

	var skillCnt int64
	db.Model(&domain.SkillDefinition{}).Count(&skillCnt)
	if skillCnt == 0 {
		skills := []domain.SkillDefinition{
			{
				UID:         "skl_go_tdd",
				Code:        "go-race-tdd",
				SpaceUID:    "spc_team_default",
				Scope:       domain.ScopeTeam,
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
				SpaceUID:    "spc_team_default",
				Scope:       domain.ScopeTeam,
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
				SpaceUID:    "spc_team_default",
				Scope:       domain.ScopeTeam,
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
				SpaceUID:     "spc_team_default",
				Scope:        domain.ScopeTeam,
				Name:         "每日主干代码健康与安全巡检",
				Description:  "每天上午 9:30 自动检查近 24h 变更、潜在并发风险与测试覆盖率，并沉淀摘要至收件箱。",
				Runbook:      "检查目标项目近期代码变更，梳理潜在风险点、未处理 TODO 与建议补充的单测清单，输出结构化巡检报告。",
				BotUID:       firstBot.UID,
				BotName:      firstBot.Name,
				ProjectUID:   "prj_flowdeck_core",
				TriggerType:  "CRON",
				CronExpr:     "30 9 * * 1-5",
				WebhookToken: "whk_" + uuid.NewString()[:12],
				DryRun:       true,
				Enabled:      true,
			},
			{
				UID:          "apj_alert_triage",
				Code:         "ci-failure-triage",
				SpaceUID:     "spc_team_default",
				Scope:        domain.ScopeTeam,
				Name:         "CI 构建失败告警自动归因",
				Description:  "通过 Webhook 接收构建失败日志，自动定位根因并给出修复建议。",
				Runbook:      "分析传入的构建/测试报错日志，定位失败根因、相关代码位置与最小修复补丁建议。",
				BotUID:       firstBot.UID,
				BotName:      firstBot.Name,
				ProjectUID:   "prj_flowdeck_core",
				TriggerType:  "WEBHOOK",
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
	if err := backfillMCPHttpGroups(db); err != nil {
		return err
	}
	return nil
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
