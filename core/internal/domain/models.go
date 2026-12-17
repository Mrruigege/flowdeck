package domain

import "time"

type Scope string

const (
	ScopePersonal Scope = "PERSONAL"
	ScopeTeam     Scope = "TEAM"
)

type ExecutorKind string

const (
	ExecutorBuiltinAPI   ExecutorKind = "builtin_api"
	ExecutorLocalCLI     ExecutorKind = "local_cli"
	ExecutorLocalOllama  ExecutorKind = "local_ollama"
	ExecutorRemoteRunner ExecutorKind = "remote_runner"
)

// WorkspaceSession is the first-class local Orca-style Worktree coding session.
// Developers can open any local Git repo and spin up parallel Worktrees without creating a Requirement first,
// or optionally bind a session to a Team Requirement / WorkflowRun.
type WorkspaceSession struct {
	ID                 uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	UID                string     `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Title              string     `gorm:"size:200;not null" json:"title"`
	RepoName           string     `gorm:"size:128;not null" json:"repoName"`
	RepoPath           string     `gorm:"size:512;not null" json:"repoPath"`
	WorktreePath       string     `gorm:"size:512;not null" json:"worktreePath"`
	BranchName         string     `gorm:"size:128;not null" json:"branchName"`
	BaseCommit         string     `gorm:"size:64" json:"baseCommit,omitempty"`
	Mode               string     `gorm:"size:24;default:FREE;not null" json:"mode"` // FREE | TEAM_TASK | PIPELINE
	Status             string     `gorm:"size:24;default:ACTIVE;not null" json:"status"` // ACTIVE | RUNNING | WAITING_REVIEW | PUBLISHED | ARCHIVED
	AgentCommand       string     `gorm:"size:64;default:shell;not null" json:"agentCommand"` // shell | claude | codex | gemini
	ProjectUID         string     `gorm:"size:64;index" json:"projectUid,omitempty"`
	RequirementUID     string     `gorm:"size:64;index" json:"requirementUid,omitempty"`
	RequirementCode    string     `gorm:"size:32" json:"requirementCode,omitempty"`
	TeamRequirementUID string     `gorm:"size:64;index" json:"teamRequirementUid,omitempty"`
	WorkflowRunUID     string     `gorm:"size:64;index" json:"workflowRunUid,omitempty"`
	LastActiveAt       *time.Time `json:"lastActiveAt,omitempty"`
	CreatedAt          time.Time  `json:"createdAt"`
	UpdatedAt          time.Time  `json:"updatedAt"`
}

// LocalRepo tracks developer-registered local Git repositories in the Orca sidebar tree.
type LocalRepo struct {
	ID         uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID        string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Name       string    `gorm:"size:128;not null" json:"name"`
	RepoPath   string    `gorm:"size:512;uniqueIndex;not null" json:"repoPath"`
	BaseBranch string    `gorm:"size:64;default:main;not null" json:"baseBranch"`
	ProjectUID string    `gorm:"size:64;index" json:"projectUid,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// Space represents either a developer's private Personal Space or a shared Team Workspace.
type Space struct {
	ID          uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID         string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Scope       Scope     `gorm:"size:16;not null;index" json:"scope"`
	Name        string    `gorm:"size:128;not null" json:"name"`
	Slug        string    `gorm:"size:64;uniqueIndex;not null" json:"slug"`
	Description string    `gorm:"size:512" json:"description"`
	RemoteURL   string    `gorm:"size:255" json:"remoteUrl,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// Requirement is the unified work unit across Personal & Team spaces and external intake sources.
type Requirement struct {
	ID            uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID           string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Code          string    `gorm:"size:32;uniqueIndex;not null" json:"code"`
	SpaceUID      string    `gorm:"size:64;not null;index" json:"spaceUid"`
	ProjectUID    string    `gorm:"size:64;index" json:"projectUid,omitempty"`
	Scope         Scope     `gorm:"size:16;not null;index" json:"scope"`
	Title         string    `gorm:"size:255;not null" json:"title"`
	Description   string    `gorm:"type:text" json:"description"`
	Status        string    `gorm:"size:32;default:BACKLOG;not null" json:"status"` // BACKLOG | RUNNING | WAITING_REVIEW | DONE | FAILED
	Priority      string    `gorm:"size:16;default:MEDIUM;not null" json:"priority"`
	SourceType    string    `gorm:"size:32;default:MANUAL;not null" json:"sourceType"` // MANUAL | CLI | GITHUB_ISSUE | JIRA | WEBHOOK | PROMOTED
	SourceRef     string    `gorm:"size:255" json:"sourceRef,omitempty"`
	AssigneeUID   string    `gorm:"size:64;index" json:"assigneeUid,omitempty"`
	Assignee      string    `gorm:"size:128" json:"assignee,omitempty"`
	CreatorUID    string    `gorm:"size:64;index" json:"creatorUid,omitempty"`
	CreatorName   string    `gorm:"size:128" json:"creatorName,omitempty"`
	ReviewerUID   string    `gorm:"size:64;index" json:"reviewerUid,omitempty"`
	ReviewerName  string    `gorm:"size:128" json:"reviewerName,omitempty"`
	RepoPath      string    `gorm:"size:512" json:"repoPath,omitempty"`
	ExecutionMode string    `gorm:"size:32;default:HYBRID;not null" json:"executionMode"` // LOCAL | REMOTE | HYBRID
	OriginUID     string    `gorm:"size:64;index" json:"originUid,omitempty"`            // Set when promoted from Personal -> Team
	PromotedToUID string    `gorm:"size:64" json:"promotedToUid,omitempty"`              // Set on Personal item after promotion
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// BotAgent defines an AI role bound to either built-in API, local CLI, local Ollama, or remote runner.
type BotAgent struct {
	ID           uint64       `gorm:"primaryKey;autoIncrement" json:"id"`
	UID          string       `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID     string       `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope        Scope        `gorm:"size:16;not null;index" json:"scope"`
	RoleKey      string       `gorm:"size:64;not null;index" json:"roleKey"`
	Name         string       `gorm:"size:128;not null" json:"name"`
	Avatar       string       `gorm:"type:longtext" json:"avatar,omitempty"`
	Description  string       `gorm:"size:512" json:"description"`
	ExecutorKind ExecutorKind `gorm:"size:32;not null" json:"executorKind"`
	Provider     string       `gorm:"size:64" json:"provider"` // claude | codex | gemini | ollama | openai | anthropic
	Model        string       `gorm:"size:128" json:"model"`
	BaseURL      string       `gorm:"size:255" json:"baseUrl,omitempty"`
	APIKeyEnv    string       `gorm:"size:64" json:"apiKeyEnv,omitempty"`
	SystemPrompt     string       `gorm:"type:text" json:"systemPrompt"`
	RunnerTag        string       `gorm:"size:64" json:"runnerTag,omitempty"`
	SkillUIDsCSV     string       `gorm:"size:512" json:"skillUidsCsv,omitempty"`
	MCPServerUIDsCSV string       `gorm:"size:512" json:"mcpServerUidsCsv,omitempty"`
	MCPToolUIDsCSV   string       `gorm:"size:512" json:"mcpToolUidsCsv,omitempty"`
	Enabled          bool         `gorm:"default:true;not null" json:"enabled"`
	CreatedAt    time.Time    `json:"createdAt"`
	UpdatedAt    time.Time    `json:"updatedAt"`
}

// WorkflowTemplate stores a reusable state-machine template (serialized nodes/edges JSON for DAG & gates).
type WorkflowTemplate struct {
	ID          uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID         string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID    string    `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope       Scope     `gorm:"size:16;not null;index" json:"scope"`
	Name        string    `gorm:"size:128;not null" json:"name"`
	Description string    `gorm:"size:512" json:"description"`
	GraphJSON   string    `gorm:"type:text;not null" json:"graphJson"`
	OriginUID   string    `gorm:"size:64" json:"originUid,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// WorkflowRun represents one execution instance of a WorkflowTemplate against a Requirement.
type WorkflowRun struct {
	ID             uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	UID            string     `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	RequirementUID string     `gorm:"size:64;not null;index" json:"requirementUid"`
	TemplateUID    string     `gorm:"size:64;not null;index" json:"templateUid"`
	SpaceUID       string     `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope          Scope      `gorm:"size:16;not null;index" json:"scope"`
	Status         string     `gorm:"size:32;default:RUNNING;not null" json:"status"` // RUNNING | WAITING_APPROVAL | APPROVED | REJECTED | FAILED | CANCELLED
	CurrentNodeKey string     `gorm:"size:64" json:"currentNodeKey"`
	RepoPath       string     `gorm:"size:512" json:"repoPath,omitempty"`
	WorktreePath         string     `gorm:"size:512" json:"worktreePath,omitempty"`
	BranchName           string     `gorm:"size:128" json:"branchName,omitempty"`
	BaseCommit           string     `gorm:"size:64" json:"baseCommit,omitempty"`
	MergedCommit         string     `gorm:"size:64" json:"mergedCommit,omitempty"`
	NodeBotOverridesJSON string     `gorm:"type:text" json:"nodeBotOverridesJson,omitempty"`
	DryRun               bool       `gorm:"default:false;not null" json:"dryRun"`
	ErrorMsg       string     `gorm:"type:text" json:"errorMsg,omitempty"`
	StartedAt      time.Time  `json:"startedAt"`
	FinishedAt     *time.Time `json:"finishedAt,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
	UpdatedAt      time.Time  `json:"updatedAt"`
}

// StageExecution records a single execution attempt of one node inside a WorkflowRun.
type StageExecution struct {
	ID               uint64       `gorm:"primaryKey;autoIncrement" json:"id"`
	UID              string       `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	RunUID           string       `gorm:"size:64;not null;index" json:"runUid"`
	NodeKey          string       `gorm:"size:64;not null;index" json:"nodeKey"`
	NodeName         string       `gorm:"size:128;not null" json:"nodeName"`
	NodeType         string       `gorm:"size:32;not null" json:"nodeType"` // ai | auto_gate | human_gate
	RoleKey          string       `gorm:"size:64" json:"roleKey,omitempty"`
	BotUID           string       `gorm:"size:64" json:"botUid,omitempty"`
	BotName          string       `gorm:"size:128" json:"botName,omitempty"`
	ExecutorKind     ExecutorKind `gorm:"size:32" json:"executorKind,omitempty"`
	Provider         string       `gorm:"size:64" json:"provider,omitempty"`
	Model            string       `gorm:"size:128" json:"model,omitempty"`
	Status           string       `gorm:"size:32;default:PENDING;not null" json:"status"` // PENDING | RUNNING | WAITING_APPROVAL | COMPLETED | FAILED | REJECTED
	Attempt          int          `gorm:"default:1;not null" json:"attempt"`
	InputPrompt      string       `gorm:"type:longtext" json:"inputPrompt,omitempty"`
	OutputSummary    string       `gorm:"type:longtext" json:"outputSummary,omitempty"`
	LogsText         string       `gorm:"type:longtext" json:"logsText,omitempty"`
	PromptTokens     int          `gorm:"default:0;not null" json:"promptTokens"`
	CompletionTokens int          `gorm:"default:0;not null" json:"completionTokens"`
	DurationMs       int64        `gorm:"default:0;not null" json:"durationMs"`
	ErrorMsg         string       `gorm:"type:text" json:"errorMsg,omitempty"`
	StartedAt        *time.Time   `json:"startedAt,omitempty"`
	FinishedAt       *time.Time   `json:"finishedAt,omitempty"`
	CreatedAt        time.Time    `json:"createdAt"`
	UpdatedAt        time.Time    `json:"updatedAt"`
}

// Artifact stores structured outputs produced during a WorkflowRun (PRD, Tech Plan, Git Diff, Reports).
type Artifact struct {
	ID             uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID            string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	RunUID         string    `gorm:"size:64;index" json:"runUid,omitempty"`
	StageUID       string    `gorm:"size:64;index" json:"stageUid,omitempty"`
	RequirementUID string    `gorm:"size:64;not null;index" json:"requirementUid"`
	SpaceUID       string    `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope          Scope     `gorm:"size:16;not null;index" json:"scope"`
	Kind           string    `gorm:"size:32;not null;index" json:"kind"` // PRD | TECH_PLAN | GIT_DIFF | TEST_REPORT | SUMMARY
	Title          string    `gorm:"size:255;not null" json:"title"`
	Content        string    `gorm:"type:longtext;not null" json:"content"`
	FilePath       string    `gorm:"size:512" json:"filePath,omitempty"`
	MetadataJSON   string    `gorm:"type:text" json:"metadataJson,omitempty"`
	OriginUID      string    `gorm:"size:64;index" json:"originUid,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

// RequirementMessage stores the persistent multi-agent group chat stream for a Requirement.
// Covers user messages, @Bot replies, pipeline stage handoffs, auto-gate retries, and human-gate approval cards.
type RequirementMessage struct {
	ID             uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID            string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	RequirementUID string    `gorm:"size:64;not null;index" json:"requirementUid"`
	RunUID         string    `gorm:"size:64;index" json:"runUid,omitempty"`
	StageUID       string    `gorm:"size:64;index" json:"stageUid,omitempty"`
	NodeKey        string    `gorm:"size:64" json:"nodeKey,omitempty"`
	MsgKind        string    `gorm:"size:24;default:text;not null" json:"msgKind"` // text | stage_event | gate_card | system
	SenderType     string    `gorm:"size:16;not null" json:"senderType"`           // user | agent | system
	SenderName     string    `gorm:"size:128;not null" json:"senderName"`
	RoleKey        string    `gorm:"size:64" json:"roleKey,omitempty"`
	BotUID         string    `gorm:"size:64" json:"botUid,omitempty"`
	ExecutorKind   string    `gorm:"size:32" json:"executorKind,omitempty"`
	Content        string    `gorm:"type:longtext;not null" json:"content"`
	MetaJSON       string    `gorm:"type:text" json:"metaJson,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
}

// DiffComment stores an inline code review annotation on a GIT_DIFF artifact.
type DiffComment struct {
	ID          uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID         string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	RunUID      string    `gorm:"size:64;not null;index" json:"runUid"`
	ArtifactUID string    `gorm:"size:64;not null;index" json:"artifactUid"`
	FilePath    string    `gorm:"size:512;not null" json:"filePath"`
	LineNumber  int       `gorm:"not null" json:"lineNumber"`
	Side        string    `gorm:"size:8;default:NEW;not null" json:"side"` // NEW | OLD
	Author      string    `gorm:"size:128;default:reviewer;not null" json:"author"`
	Body        string    `gorm:"type:text;not null" json:"body"`
	Resolved    bool      `gorm:"default:false;not null" json:"resolved"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// MemoryItem stores layered memory (TEAM_GLOBAL -> TEAM_PROJECT -> PERSONAL).
type MemoryItem struct {
	ID            uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID           string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID      string    `gorm:"size:64;not null;index" json:"spaceUid"`
	ProjectUID    string    `gorm:"size:64;index" json:"projectUid,omitempty"`
	Scope         Scope     `gorm:"size:16;not null;index" json:"scope"`
	Layer         string    `gorm:"size:24;default:PERSONAL;not null;index" json:"layer"` // TEAM_GLOBAL | TEAM_PROJECT | PERSONAL
	Category      string    `gorm:"size:32;default:GUIDELINE;not null" json:"category"`
	Title         string    `gorm:"size:160;not null" json:"title"`
	Content       string    `gorm:"type:text;not null" json:"content"`
	Pinned        bool      `gorm:"default:true;not null" json:"pinned"`
	OriginUID     string    `gorm:"size:64;index" json:"originUid,omitempty"`
	PromotedToUID string    `gorm:"size:64" json:"promotedToUid,omitempty"`
	TeamSynced    bool      `gorm:"default:false;not null" json:"teamSynced"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// MCPServer stores a real standard Model Context Protocol server (stdio / streamable-http / sse)
// whose native tools are discovered via MCP JSON-RPC `initialize` + `tools/list` and invoked via `tools/call`.
type MCPServer struct {
	ID                  uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	UID                 string     `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID            string     `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope               Scope      `gorm:"size:16;default:PERSONAL;not null;index" json:"scope"`
	Name                string     `gorm:"size:96;uniqueIndex;not null" json:"name"`
	Description         string     `gorm:"size:512" json:"description"`
	Transport           string     `gorm:"size:24;default:stdio;not null" json:"transport"` // stdio | http | sse
	Command             string     `gorm:"size:255" json:"command,omitempty"`
	ArgsJSON            string     `gorm:"type:text" json:"argsJson,omitempty"`
	EnvJSON             string     `gorm:"type:text" json:"envJson,omitempty"`
	URL                 string     `gorm:"size:512" json:"url,omitempty"`
	HeadersJSON         string     `gorm:"type:text" json:"headersJson,omitempty"`
	Enabled             bool       `gorm:"default:true;not null" json:"enabled"`
	Status              string     `gorm:"size:24;default:idle;not null" json:"status"` // idle | connected | error
	LastError           string     `gorm:"type:text" json:"lastError,omitempty"`
	ServerInfoJSON      string     `gorm:"type:text" json:"serverInfoJson,omitempty"`
	DiscoveredToolsJSON string     `gorm:"type:longtext" json:"discoveredToolsJson,omitempty"`
	ToolCount           int        `gorm:"default:0;not null" json:"toolCount"`
	LastSyncedAt        *time.Time `json:"lastSyncedAt,omitempty"`
	CreatedAt           time.Time  `json:"createdAt"`
	UpdatedAt           time.Time  `json:"updatedAt"`
}

// MCPHttpGroup aggregates HTTP-to-MCP tools belonging to the same service (e.g. jenkins, github, jira)
// and provides shared auth credentials, custom headers, and ${VAR} variable injection.
type MCPHttpGroup struct {
	ID             uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID            string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Slug           string    `gorm:"size:64;uniqueIndex;not null" json:"slug"`
	DisplayName    string    `gorm:"size:128;not null" json:"displayName"`
	Description    string    `gorm:"size:512" json:"description,omitempty"`
	BaseURL        string    `gorm:"size:512" json:"baseUrl,omitempty"`
	AuthType       string    `gorm:"size:24;default:none;not null" json:"authType"` // none | bearer | basic | api_key
	AuthHeaderName string    `gorm:"size:64" json:"authHeaderName,omitempty"`
	AuthUsername   string    `gorm:"size:128" json:"authUsername,omitempty"`
	AuthSecret     string    `gorm:"type:text" json:"-"`
	HeadersJSON    string    `gorm:"type:text" json:"headersJson,omitempty"`
	VariablesJSON  string    `gorm:"type:text" json:"-"`
	Enabled        bool      `gorm:"default:true;not null" json:"enabled"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

// MCPTool defines a zero-code HTTP-to-MCP tool exposed through /api/v1/mcp/rpc.
type MCPTool struct {
	ID              uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID             string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID        string    `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope           Scope     `gorm:"size:16;default:TEAM;not null;index" json:"scope"`
	GroupName       string    `gorm:"size:64;index" json:"groupName,omitempty"`
	Name            string    `gorm:"size:96;uniqueIndex;not null" json:"name"`
	Description     string    `gorm:"size:512;not null" json:"description"`
	Method          string    `gorm:"size:16;default:GET;not null" json:"method"`
	URLTemplate     string    `gorm:"size:512;not null" json:"urlTemplate"`
	HeadersJSON     string    `gorm:"type:text" json:"headersJson,omitempty"`
	InputSchemaJSON string    `gorm:"type:text;not null" json:"inputSchemaJson"`
	BodyTemplate    string    `gorm:"type:text" json:"bodyTemplate,omitempty"`
	TeamSynced      bool      `gorm:"default:false;not null" json:"teamSynced"`
	Enabled         bool      `gorm:"default:true;not null" json:"enabled"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// NotificationChannel stores a pluggable outbound notification channel (Feishu/WeCom/DingTalk/Slack/Webhook).
type NotificationChannel struct {
	ID         uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID        string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID   string    `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope      Scope     `gorm:"size:16;default:TEAM;not null;index" json:"scope"`
	Name       string    `gorm:"size:128;not null" json:"name"`
	Provider   string    `gorm:"size:32;not null" json:"provider"` // feishu | wecom | dingtalk | slack | webhook
	WebhookURL string    `gorm:"size:512;not null" json:"webhookUrl"`
	SecretEnv  string    `gorm:"size:64" json:"secretEnv,omitempty"`
	EventsCSV  string    `gorm:"size:128;default:gate_waiting,done,error;not null" json:"eventsCsv"`
	Enabled    bool      `gorm:"default:true;not null" json:"enabled"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// Project groups repositories, git conventions, and worktrees/requirements (from devflow DevProject).
type Project struct {
	ID            uint64              `gorm:"primaryKey;autoIncrement" json:"id"`
	UID           string              `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Code          string              `gorm:"size:64;uniqueIndex;not null" json:"code"`
	SpaceUID      string              `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope         Scope               `gorm:"size:16;default:TEAM;not null;index" json:"scope"`
	Name          string              `gorm:"size:128;not null" json:"name"`
	Description   string              `gorm:"size:512" json:"description"`
	RepoPath      string              `gorm:"size:512" json:"repoPath"`
	GitRemoteURL  string              `gorm:"size:512" json:"gitRemoteUrl,omitempty"`
	BaseBranch    string              `gorm:"size:128;default:main;not null" json:"baseBranch"`
	BranchPrefix  string              `gorm:"size:64;default:flowdeck/;not null" json:"branchPrefix"`
	MergeStrategy string              `gorm:"size:32;default:CREATE_MR;not null" json:"mergeStrategy"`
	OwnerUID      string              `gorm:"size:64;index" json:"ownerUid,omitempty"`
	OwnerName     string              `gorm:"size:128" json:"ownerName,omitempty"`
	ProjectRules  string              `gorm:"type:text" json:"projectRules,omitempty"`
	Repositories  []ProjectRepository `gorm:"-" json:"repositories,omitempty"`
	CreatedAt     time.Time           `json:"createdAt"`
	UpdatedAt     time.Time           `json:"updatedAt"`
}

// ProjectRepository binds one or more Git repos to a Project (e.g. backend + frontend).
type ProjectRepository struct {
	ID           uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID          string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	ProjectUID   string    `gorm:"size:64;not null;index" json:"projectUid"`
	Name         string    `gorm:"size:128;not null" json:"name"`
	RepoRole     string    `gorm:"size:32;default:GENERAL;not null" json:"repoRole"` // BACKEND | FRONTEND | FULLSTACK | GENERAL
	RepoPath     string    `gorm:"size:512;not null" json:"repoPath"`
	GitRemoteURL string    `gorm:"size:512" json:"gitRemoteUrl,omitempty"`
	BaseBranch   string    `gorm:"size:128;default:main;not null" json:"baseBranch"`
	PrimaryRepo  bool      `gorm:"default:false;not null" json:"primaryRepo"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// SkillDefinition stores reusable Markdown Skills mountable onto BotAgents (from devflow Skills Center).
type SkillDefinition struct {
	ID          uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID         string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Code        string    `gorm:"size:64;uniqueIndex;not null" json:"code"`
	SpaceUID    string    `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope       Scope     `gorm:"size:16;default:TEAM;not null;index" json:"scope"`
	Name        string    `gorm:"size:128;not null" json:"name"`
	Description string    `gorm:"size:512" json:"description"`
	ContentMd   string    `gorm:"type:longtext;not null" json:"contentMd"`
	SourceType  string    `gorm:"size:32;default:INLINE;not null" json:"sourceType"`
	SourcePath  string    `gorm:"size:512" json:"sourcePath,omitempty"`
	Builtin     bool      `gorm:"default:false;not null" json:"builtin"`
	TeamSynced  bool      `gorm:"default:false;not null" json:"teamSynced"`
	Enabled     bool      `gorm:"default:true;not null" json:"enabled"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// MCPToolCallLog audits every invocation through the HTTP->MCP gateway (from devflow McpToolCallLog).
type MCPToolCallLog struct {
	ID              uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID             string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	ToolUID         string    `gorm:"size:64;index" json:"toolUid"`
	ToolName        string    `gorm:"size:128;not null;index" json:"toolName"`
	CallerSource    string    `gorm:"size:32;default:MCP_RPC;not null" json:"callerSource"` // MCP_RPC | UI_TEST | AGENT
	HTTPMethod      string    `gorm:"size:16" json:"httpMethod"`
	ResolvedURL     string    `gorm:"size:1024" json:"resolvedUrl"`
	RequestArgsJSON string    `gorm:"type:text" json:"requestArgsJson,omitempty"`
	StatusCode      int       `gorm:"default:0;not null" json:"statusCode"`
	Success         bool      `gorm:"default:false;not null" json:"success"`
	ElapsedMs       int64     `gorm:"default:0;not null" json:"elapsedMs"`
	ErrorMessage    string    `gorm:"size:1024" json:"errorMessage,omitempty"`
	ResponsePreview string    `gorm:"type:text" json:"responsePreview,omitempty"`
	CreatedAt       time.Time `json:"createdAt"`
}

// ChatSession represents an interactive AI Chat session bound to a BotAgent (from devflow BotChatSession).
type ChatSession struct {
	ID            uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	UID           string     `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID      string     `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope         Scope      `gorm:"size:16;default:PERSONAL;not null;index" json:"scope"`
	UserUID       string     `gorm:"size:64;index" json:"userUid,omitempty"`
	BotUID        string     `gorm:"size:64;not null;index" json:"botUid"`
	BotName       string     `gorm:"size:128" json:"botName"`
	ProjectUID            string     `gorm:"size:64;index" json:"projectUid,omitempty"`
	Title                 string     `gorm:"size:200;default:新对话;not null" json:"title"`
	Summary               string     `gorm:"size:320" json:"summary,omitempty"`
	ContextStartMsgID     uint64     `gorm:"default:0;not null" json:"contextStartMsgId,omitempty"`
	NativeSessionID       string     `gorm:"size:128" json:"nativeSessionId,omitempty"`
	NativeSessionProvider string     `gorm:"size:64" json:"nativeSessionProvider,omitempty"`
	NativeSessionWorkDir  string     `gorm:"size:512" json:"nativeSessionWorkDir,omitempty"`
	MessageCount          int        `gorm:"default:0;not null" json:"messageCount"`
	LastMessageAt *time.Time `json:"lastMessageAt,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
}

// ChatMessage stores one turn inside a ChatSession with token & tool event metadata.
type ChatMessage struct {
	ID               uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID              string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SessionUID       string    `gorm:"size:64;not null;index" json:"sessionUid"`
	Role             string    `gorm:"size:16;not null" json:"role"` // user | assistant | system
	BotUID           string    `gorm:"size:64;index" json:"botUid,omitempty"`
	BotName          string    `gorm:"size:128" json:"botName,omitempty"`
	RoleKey          string    `gorm:"size:64" json:"roleKey,omitempty"`
	Content          string    `gorm:"type:text;not null" json:"content"`
	ToolEventsJSON   string    `gorm:"type:text" json:"toolEventsJson,omitempty"`
	ElapsedMs        int64     `gorm:"default:0;not null" json:"elapsedMs"`
	PromptTokens     int       `gorm:"default:0;not null" json:"promptTokens"`
	CompletionTokens int       `gorm:"default:0;not null" json:"completionTokens"`
	ModelName        string    `gorm:"size:128" json:"modelName,omitempty"`
	Status           string    `gorm:"size:16;default:DONE;not null" json:"status"` // DONE | FAILED
	ErrorMessage     string    `gorm:"size:1024" json:"errorMessage,omitempty"`
	CreatedAt        time.Time `json:"createdAt"`
}

// AutopilotJob defines a Cron/Webhook/Manual automated AI Runbook (from devflow AutopilotJob).
type AutopilotJob struct {
	ID           uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	UID          string     `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Code         string     `gorm:"size:64;uniqueIndex;not null" json:"code"`
	SpaceUID     string     `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope        Scope      `gorm:"size:16;default:TEAM;not null;index" json:"scope"`
	Name         string     `gorm:"size:160;not null" json:"name"`
	Description  string     `gorm:"size:512" json:"description"`
	Runbook      string     `gorm:"type:text;not null" json:"runbook"`
	BotUID       string     `gorm:"size:64;not null" json:"botUid"`
	BotName      string     `gorm:"size:128" json:"botName,omitempty"`
	ProjectUID   string     `gorm:"size:64;index" json:"projectUid,omitempty"`
	TriggerType  string     `gorm:"size:24;default:CRON;not null" json:"triggerType"` // CRON | WEBHOOK | MANUAL
	CronExpr     string     `gorm:"size:64" json:"cronExpr,omitempty"`
	WebhookToken string     `gorm:"size:128;index" json:"webhookToken,omitempty"`
	DryRun       bool       `gorm:"default:true;not null" json:"dryRun"`
	Enabled      bool       `gorm:"default:true;not null" json:"enabled"`
	LastRunAt    *time.Time `json:"lastRunAt,omitempty"`
	LastStatus   string     `gorm:"size:32" json:"lastStatus,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
}

// AutopilotRun records a single execution of an AutopilotJob.
type AutopilotRun struct {
	ID               uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	UID              string     `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	JobUID           string     `gorm:"size:64;not null;index" json:"jobUid"`
	TriggerSource    string     `gorm:"size:24;default:MANUAL;not null" json:"triggerSource"` // MANUAL | CRON | WEBHOOK
	Status           string     `gorm:"size:24;default:RUNNING;not null" json:"status"`      // RUNNING | COMPLETED | FAILED
	TriggerPayload   string     `gorm:"type:text" json:"triggerPayload,omitempty"`
	OutputSummary    string     `gorm:"type:text" json:"outputSummary,omitempty"`
	LogsText         string     `gorm:"type:text" json:"logsText,omitempty"`
	ErrorMessage     string     `gorm:"type:text" json:"errorMessage,omitempty"`
	PromptTokens     int        `gorm:"default:0;not null" json:"promptTokens"`
	CompletionTokens int        `gorm:"default:0;not null" json:"completionTokens"`
	DurationMs       int64      `gorm:"default:0;not null" json:"durationMs"`
	StartedAt        time.Time  `json:"startedAt"`
	FinishedAt       *time.Time `json:"finishedAt,omitempty"`
	CreatedAt        time.Time  `json:"createdAt"`
}

// InboxItem aggregates approval requests, execution errors, and autopilot results (from devflow InboxNotification).
type InboxItem struct {
	ID        uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID       string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID  string    `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope     Scope     `gorm:"size:16;default:TEAM;not null;index" json:"scope"`
	Category  string    `gorm:"size:32;default:APPROVAL;not null;index" json:"category"` // APPROVAL | ERROR | DONE | AUTOPILOT | SYSTEM
	Severity  string    `gorm:"size:16;default:INFO;not null" json:"severity"`           // INFO | WARNING | ERROR
	Title     string    `gorm:"size:200;not null" json:"title"`
	Body      string    `gorm:"type:text" json:"body"`
	RefType   string    `gorm:"size:32" json:"refType,omitempty"` // RUN | REQUIREMENT | AUTOPILOT
	RefUID    string    `gorm:"size:64" json:"refUid,omitempty"`
	Status    string    `gorm:"size:16;default:UNREAD;not null;index" json:"status"` // UNREAD | READ | ARCHIVED
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type Role string

const (
	RoleAdmin      Role = "ADMIN"
	RoleMaintainer Role = "MAINTAINER"
	RoleMember     Role = "MEMBER"
	RoleViewer     Role = "VIEWER"
)

// User represents a team member or local owner for RBAC in --mode=server.
type User struct {
	ID           uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID          string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Username     string    `gorm:"size:64;uniqueIndex;not null" json:"username"`
	DisplayName  string    `gorm:"size:128;not null" json:"displayName"`
	Email        string    `gorm:"size:160" json:"email,omitempty"`
	PasswordHash string    `gorm:"size:256;not null" json:"-"`
	Role         Role      `gorm:"size:24;default:MEMBER;not null" json:"role"`
	Active       bool      `gorm:"default:true;not null" json:"active"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// AuthToken stores hashed bearer tokens for Web login, CLI, and Runner registration.
type AuthToken struct {
	ID        uint64     `gorm:"primaryKey;autoIncrement" json:"id"`
	UID       string     `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	UserUID   string     `gorm:"size:64;not null;index" json:"userUid"`
	TokenHash string     `gorm:"size:128;uniqueIndex;not null" json:"-"`
	Label     string     `gorm:"size:128" json:"label"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	CreatedAt time.Time  `json:"createdAt"`
}

// RunnerNode represents an online/offline execution node (personal Local Runner or shared Linux Runner).
type RunnerNode struct {
	ID               uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID              string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	Name             string    `gorm:"size:128;not null" json:"name"`
	OwnerUserUID     string    `gorm:"size:64;index" json:"ownerUserUid,omitempty"`
	OwnerUsername    string    `gorm:"size:64;index" json:"ownerUsername,omitempty"`
	Scope            Scope     `gorm:"size:16;default:PERSONAL;not null;index" json:"scope"`
	TagsCSV          string    `gorm:"size:256" json:"tagsCsv"`
	CapabilitiesJSON string    `gorm:"type:text" json:"capabilitiesJson,omitempty"`
	Status           string    `gorm:"size:24;default:OFFLINE;not null;index" json:"status"` // ONLINE | BUSY | OFFLINE
	LastHeartbeatAt  time.Time `json:"lastHeartbeatAt"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}
