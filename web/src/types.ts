export type Scope = 'PERSONAL' | 'TEAM';

export interface WorkspaceSession {
  uid: string;
  title: string;
  repoName: string;
  repoPath: string;
  worktreePath: string;
  branchName: string;
  baseCommit?: string;
  mode: 'FREE' | 'TEAM_TASK' | 'PIPELINE' | string;
  status: string;
  agentCommand: string;
  projectUid?: string;
  requirementUid?: string;
  requirementCode?: string;
  teamRequirementUid?: string;
  workflowRunUid?: string;
  lastActiveAt?: string;
  createdAt: string;
}

export interface LocalRepo {
  uid: string;
  name: string;
  repoPath: string;
  baseBranch: string;
  projectUid?: string;
}

export interface DiffSnapshot {
  unifiedDiff: string;
  filesChanged: number;
  additions: number;
  deletions: number;
  files: Array<{ path: string; additions: number; deletions: number }>;
}

export interface SessionSnapshot {
  session: WorkspaceSession;
  diff: DiffSnapshot;
  comments: DiffComment[];
}

export interface ResolvedCapabilities {
  teamServerUrl?: string;
  skills: SkillDefinition[];
  mcpTools: MCPTool[];
  memories: MemoryItem[];
  generatedContextMd: string;
  generatedMcpJson: string;
}

export interface TeamSyncResult {
  serverUrl: string;
  syncedSkills: number;
  syncedMcpTools: number;
  syncedMemories: number;
  syncedProjects: number;
  syncedAt: string;
}

export interface Space {
  uid: string;
  scope: Scope;
  name: string;
  slug: string;
  description: string;
}

export interface ProjectRepository {
  uid: string;
  projectUid: string;
  name: string;
  repoRole: string;
  repoPath: string;
  gitRemoteUrl?: string;
  baseBranch: string;
  primaryRepo: boolean;
}

export interface Project {
  uid: string;
  code: string;
  spaceUid: string;
  scope: Scope;
  name: string;
  description: string;
  repoPath?: string;
  gitRemoteUrl?: string;
  baseBranch: string;
  branchPrefix: string;
  mergeStrategy: string;
  projectRules?: string;
  repositories?: ProjectRepository[];
  createdAt: string;
}

export interface Requirement {
  uid: string;
  code: string;
  spaceUid: string;
  projectUid?: string;
  scope: Scope;
  title: string;
  description: string;
  status: string;
  priority: string;
  sourceType: string;
  sourceRef?: string;
  repoPath?: string;
  assignee?: string;
  executionMode: string;
  originUid?: string;
  promotedToUid?: string;
  createdAt: string;
}

export interface BotAgent {
  uid: string;
  spaceUid: string;
  scope: Scope;
  roleKey: string;
  name: string;
  description: string;
  executorKind: 'builtin_api' | 'local_cli' | 'local_ollama' | 'remote_runner';
  provider: string;
  model: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  systemPrompt?: string;
  runnerTag?: string;
  skillUidsCsv?: string;
  mcpServerUidsCsv?: string;
  mcpToolUidsCsv?: string;
  enabled: boolean;
}

export interface GraphNode {
  key: string;
  name: string;
  type: 'ai' | 'auto_gate' | 'human_gate' | 'parallel';
  taskKind?: 'design' | 'implement' | 'review' | 'test' | 'custom' | string;
  stagePrompt?: string;
  allowWrite?: boolean;
  role?: string;
  botUid?: string;
  artifactKind?: string;
  captureDiff?: boolean;
  cmd?: string;
  maxRetries?: number;
  retryTarget?: string;
  diffReview?: boolean;
  rejectTarget?: string;
  branches?: GraphNode[];
}

export interface WorkflowTemplate {
  uid: string;
  spaceUid: string;
  scope: Scope;
  name: string;
  description: string;
  graphJson: string;
}

export interface WorkflowRun {
  uid: string;
  requirementUid: string;
  templateUid: string;
  spaceUid: string;
  scope: Scope;
  status: 'RUNNING' | 'WAITING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'FAILED' | 'CANCELLED' | string;
  currentNodeKey: string;
  repoPath?: string;
  worktreePath?: string;
  branchName?: string;
  baseCommit?: string;
  mergedCommit?: string;
  nodeBotOverridesJson?: string;
  dryRun: boolean;
  errorMsg?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface ToolStep {
  id?: string;
  kind: 'mcp' | 'tool' | string;
  server?: string;
  name: string;
  summary?: string;
  status: 'running' | 'done' | 'error' | string;
  output?: string;
}

export interface RequirementMessage {
  id: number;
  uid: string;
  requirementUid: string;
  runUid?: string;
  stageUid?: string;
  nodeKey?: string;
  msgKind: 'text' | 'stage_event' | 'gate_card' | 'system' | string;
  senderType: 'user' | 'agent' | 'system' | string;
  senderName: string;
  roleKey?: string;
  botUid?: string;
  executorKind?: string;
  content: string;
  metaJson?: string;
  createdAt: string;
}

export interface StageExecution {
  uid: string;
  runUid: string;
  nodeKey: string;
  nodeName: string;
  nodeType: string;
  roleKey?: string;
  botUid?: string;
  botName?: string;
  executorKind?: string;
  provider?: string;
  model?: string;
  status: string;
  attempt: number;
  outputSummary?: string;
  logsText?: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  errorMsg?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface Artifact {
  uid: string;
  runUid?: string;
  stageUid?: string;
  requirementUid: string;
  spaceUid: string;
  scope: Scope;
  kind: 'PRD' | 'TECH_PLAN' | 'GIT_DIFF' | 'TEST_REPORT' | 'SUMMARY' | string;
  title: string;
  content: string;
  metadataJson?: string;
  originUid?: string;
  createdAt: string;
}

export interface DiffComment {
  uid: string;
  runUid: string;
  artifactUid: string;
  filePath: string;
  lineNumber: number;
  side: 'NEW' | 'OLD' | string;
  author: string;
  body: string;
  resolved: boolean;
  createdAt: string;
}

export interface RunDetail {
  run: WorkflowRun;
  requirement: Requirement;
  template: WorkflowTemplate;
  stages: StageExecution[];
  artifacts: Artifact[];
  comments: DiffComment[];
}

export interface RunEvent {
  seq: number;
  runUid: string;
  stageUid?: string;
  nodeKey?: string;
  type: string;
  content?: string;
  meta?: Record<string, unknown>;
  timestamp: string;
}

export interface MemoryItem {
  uid: string;
  spaceUid: string;
  projectUid?: string;
  scope: Scope;
  layer?: 'TEAM_GLOBAL' | 'TEAM_PROJECT' | 'PERSONAL' | string;
  category: string;
  title: string;
  content: string;
  pinned: boolean;
  originUid?: string;
  promotedToUid?: string;
  teamSynced?: boolean;
}

export interface LocalTool {
  name: string;
  command: string;
  category?: 'cli_agent' | 'local_llm' | 'runtime' | string;
  available: boolean;
  path?: string;
}

export interface DiscoveredMCPTool {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, { type?: string; description?: string; enum?: unknown[] }>;
    required?: string[];
  };
}

export interface MCPServer {
  uid: string;
  spaceUid: string;
  scope: Scope;
  name: string;
  description: string;
  transport: 'stdio' | 'http' | 'sse' | string;
  command?: string;
  argsJson?: string;
  envJson?: string;
  url?: string;
  headersJson?: string;
  enabled: boolean;
  status: 'idle' | 'connected' | 'error' | string;
  lastError?: string;
  serverInfoJson?: string;
  discoveredToolsJson?: string;
  toolCount: number;
  lastSyncedAt?: string;
  createdAt?: string;
}

export interface UserProfile {
  uid: string;
  username: string;
  displayName: string;
  email?: string;
  role: 'ADMIN' | 'MAINTAINER' | 'MEMBER' | 'VIEWER' | string;
}

export interface RunnerNode {
  uid: string;
  name: string;
  ownerUserUid?: string;
  ownerUsername?: string;
  scope: Scope;
  tagsCsv: string;
  capabilitiesJson?: string;
  status: 'ONLINE' | 'BUSY' | 'OFFLINE' | string;
  lastHeartbeatAt: string;
}

export interface RemoteBridgeStatus {
  connected: boolean;
  serverUrl?: string;
  runnerUid?: string;
  name?: string;
  tags?: string[];
  lastError?: string;
}

export interface SkillDefinition {
  uid: string;
  code: string;
  spaceUid: string;
  scope: Scope;
  name: string;
  description: string;
  contentMd: string;
  sourceType: string;
  builtin: boolean;
  teamSynced?: boolean;
  enabled: boolean;
}

export interface MCPHttpGroup {
  uid: string;
  slug: string;
  displayName: string;
  description?: string;
  baseUrl?: string;
  authType: 'none' | 'bearer' | 'basic' | 'api_key' | string;
  authHeaderName?: string;
  authUsername?: string;
  hasAuthSecret: boolean;
  authSecretHint?: string;
  headersJson?: string;
  variableKeys: string[];
  variableHints: Record<string, string>;
  requiredVariables: string[];
  missingVariables: string[];
  toolCount: number;
  authReady: boolean;
  mcpRpcUrl: string;
  enabled: boolean;
}

export interface MCPTool {
  uid: string;
  spaceUid: string;
  scope: Scope;
  groupName?: string;
  name: string;
  description: string;
  method: string;
  urlTemplate: string;
  headersJson?: string;
  inputSchemaJson: string;
  bodyTemplate?: string;
  teamSynced?: boolean;
  enabled: boolean;
}

export interface MCPToolCallLog {
  uid: string;
  toolUid: string;
  toolName: string;
  callerSource: string;
  httpMethod: string;
  resolvedUrl: string;
  requestArgsJson?: string;
  statusCode: number;
  success: boolean;
  elapsedMs: number;
  errorMessage?: string;
  responsePreview?: string;
  createdAt: string;
}

export interface NotificationChannel {
  uid: string;
  spaceUid: string;
  scope: Scope;
  name: string;
  provider: 'feishu' | 'wecom' | 'dingtalk' | 'slack' | 'webhook' | string;
  webhookUrl: string;
  secretEnv?: string;
  eventsCsv: string;
  enabled: boolean;
}

export interface ChatSession {
  uid: string;
  spaceUid: string;
  scope: Scope;
  botUid: string;
  botName: string;
  projectUid?: string;
  title: string;
  messageCount: number;
  lastMessageAt?: string;
  createdAt: string;
}

export interface ChatMessage {
  uid: string;
  sessionUid: string;
  role: 'user' | 'assistant' | string;
  content: string;
  toolEventsJson?: string;
  elapsedMs: number;
  promptTokens: number;
  completionTokens: number;
  modelName?: string;
  status: string;
  errorMessage?: string;
  createdAt: string;
}

export interface AutopilotJob {
  uid: string;
  code: string;
  spaceUid: string;
  scope: Scope;
  name: string;
  description: string;
  runbook: string;
  botUid: string;
  botName?: string;
  projectUid?: string;
  triggerType: 'CRON' | 'WEBHOOK' | 'MANUAL' | string;
  cronExpr?: string;
  webhookToken?: string;
  dryRun: boolean;
  enabled: boolean;
  lastRunAt?: string;
  lastStatus?: string;
}

export interface AutopilotRun {
  uid: string;
  jobUid: string;
  triggerSource: string;
  status: string;
  triggerPayload?: string;
  outputSummary?: string;
  errorMessage?: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  startedAt: string;
  finishedAt?: string;
}

export interface InboxItem {
  uid: string;
  spaceUid: string;
  scope: Scope;
  category: 'APPROVAL' | 'ERROR' | 'DONE' | 'AUTOPILOT' | 'SYSTEM' | string;
  severity: 'INFO' | 'WARNING' | 'ERROR' | string;
  title: string;
  body: string;
  refType?: string;
  refUid?: string;
  status: 'UNREAD' | 'READ' | 'ARCHIVED' | string;
  createdAt: string;
}

export interface AnalyticsOverview {
  totalRequirements: number;
  doneRequirements: number;
  waitingReview: number;
  runningCount: number;
  completionRate: number;
  totalRuns: number;
  approvedRuns: number;
  failedRuns: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  estimatedCostUsd: number;
  unreadInbox: number;
  onlineRunners: number;
  mcpTotalCalls: number;
  mcpSuccessCalls: number;
  botStats: Array<{
    botName: string;
    executorKind: string;
    calls: number;
    failures: number;
    promptTokens: number;
    completionTokens: number;
    avgDurationMs: number;
    estimatedCostUsd: number;
  }>;
  stageBottlenecks: Array<{
    nodeKey: string;
    nodeName: string;
    executions: number;
    retries: number;
    failures: number;
    avgDurationMs: number;
  }>;
}

export interface ImportPackSummary {
  packName: string;
  targetScope: string;
  importedTemplates: number;
  importedBots: number;
  importedMemories: number;
  importedMcpTools: number;
}
