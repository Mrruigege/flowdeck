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
	Scope         Scope     `gorm:"size:16;not null;index" json:"scope"`
	Title         string    `gorm:"size:255;not null" json:"title"`
	Description   string    `gorm:"type:text" json:"description"`
	Status        string    `gorm:"size:32;default:BACKLOG;not null" json:"status"` // BACKLOG | RUNNING | WAITING_REVIEW | DONE | FAILED
	Priority      string    `gorm:"size:16;default:MEDIUM;not null" json:"priority"`
	SourceType    string    `gorm:"size:32;default:MANUAL;not null" json:"sourceType"` // MANUAL | CLI | GITHUB_ISSUE | JIRA | WEBHOOK | PROMOTED
	SourceRef     string    `gorm:"size:255" json:"sourceRef,omitempty"`
	Assignee      string    `gorm:"size:128" json:"assignee,omitempty"`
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
	Description  string       `gorm:"size:512" json:"description"`
	ExecutorKind ExecutorKind `gorm:"size:32;not null" json:"executorKind"`
	Provider     string       `gorm:"size:64" json:"provider"` // claude | codex | gemini | ollama | openai | anthropic
	Model        string       `gorm:"size:128" json:"model"`
	BaseURL      string       `gorm:"size:255" json:"baseUrl,omitempty"`
	APIKeyEnv    string       `gorm:"size:64" json:"apiKeyEnv,omitempty"`
	SystemPrompt string       `gorm:"type:text" json:"systemPrompt"`
	RunnerTag    string       `gorm:"size:64" json:"runnerTag,omitempty"`
	Enabled      bool         `gorm:"default:true;not null" json:"enabled"`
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
	WorktreePath   string     `gorm:"size:512" json:"worktreePath,omitempty"`
	BranchName     string     `gorm:"size:128" json:"branchName,omitempty"`
	BaseCommit     string     `gorm:"size:64" json:"baseCommit,omitempty"`
	DryRun         bool       `gorm:"default:false;not null" json:"dryRun"`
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
	InputPrompt      string       `gorm:"type:text" json:"inputPrompt,omitempty"`
	OutputSummary    string       `gorm:"type:text" json:"outputSummary,omitempty"`
	LogsText         string       `gorm:"type:text" json:"logsText,omitempty"`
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
	Content        string    `gorm:"type:text;not null" json:"content"`
	MetadataJSON   string    `gorm:"type:text" json:"metadataJson,omitempty"`
	OriginUID      string    `gorm:"size:64;index" json:"originUid,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
	UpdatedAt      time.Time `json:"updatedAt"`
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
	Scope         Scope     `gorm:"size:16;not null;index" json:"scope"`
	Layer         string    `gorm:"size:24;default:PERSONAL;not null;index" json:"layer"` // TEAM_GLOBAL | TEAM_PROJECT | PERSONAL
	Category      string    `gorm:"size:32;default:GUIDELINE;not null" json:"category"`
	Title         string    `gorm:"size:160;not null" json:"title"`
	Content       string    `gorm:"type:text;not null" json:"content"`
	Pinned        bool      `gorm:"default:true;not null" json:"pinned"`
	OriginUID     string    `gorm:"size:64;index" json:"originUid,omitempty"`
	PromotedToUID string    `gorm:"size:64" json:"promotedToUid,omitempty"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// MCPTool defines a zero-code HTTP-to-MCP tool exposed through /api/v1/mcp/rpc.
type MCPTool struct {
	ID              uint64    `gorm:"primaryKey;autoIncrement" json:"id"`
	UID             string    `gorm:"size:64;uniqueIndex;not null" json:"uid"`
	SpaceUID        string    `gorm:"size:64;not null;index" json:"spaceUid"`
	Scope           Scope     `gorm:"size:16;default:TEAM;not null;index" json:"scope"`
	Name            string    `gorm:"size:96;uniqueIndex;not null" json:"name"`
	Description     string    `gorm:"size:512;not null" json:"description"`
	Method          string    `gorm:"size:16;default:GET;not null" json:"method"`
	URLTemplate     string    `gorm:"size:512;not null" json:"urlTemplate"`
	HeadersJSON     string    `gorm:"type:text" json:"headersJson,omitempty"`
	InputSchemaJSON string    `gorm:"type:text;not null" json:"inputSchemaJson"`
	BodyTemplate    string    `gorm:"type:text" json:"bodyTemplate,omitempty"`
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
