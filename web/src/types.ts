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
  ownerUid?: string;
  ownerName?: string;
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
  assigneeUid?: string;
  assignee?: string;
  creatorUid?: string;
  creatorName?: string;
  reviewerUid?: string;
  reviewerName?: string;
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
  avatar?: string;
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
  filePath?: string;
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
  id?: string;
  name: string;
  vendor?: string;
  description?: string;
  command: string;
  category?: 'cli_agent' | 'local_llm' | 'runtime' | string;
  protocol?: 'claude_stream' | 'codex_json' | 'acp' | 'cli_stdio' | string;
  supportsMcp?: boolean;
  supportsStreaming?: boolean;
  installHint?: string;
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

export interface AttachmentRef {
  uid: string;
  name: string;
  path: string;
  mime: string;
  size: number;
  isImage: boolean;
}

export interface ChatSession {
  uid: string;
  spaceUid: string;
  scope: Scope;
  botUid: string;
  botName: string;
  projectUid?: string;
  title: string;
  summary?: string;
  contextStartMsgId?: number;
  nativeSessionId?: string;
  nativeSessionProvider?: string;
  nativeSessionWorkDir?: string;
  messageCount: number;
  lastMessageAt?: string;
  createdAt: string;
}

export interface ChatMessage {
  uid: string;
  sessionUid: string;
  role: 'user' | 'assistant' | 'system' | string;
  botUid?: string;
  botName?: string;
  roleKey?: string;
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
  description?: string;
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
  createdAt: string;
  updatedAt: string;
}

export interface AutopilotRun {
  uid: string;
  jobUid: string;
  triggerSource: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | string;
  triggerPayload?: string;
  outputSummary?: string;
  logsText?: string;
  errorMessage?: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  startedAt: string;
  finishedAt?: string;
}

export interface GitCommitDraft {
  dir: string;
  branch: string;
  remoteUrl?: string;
  hasChanges: boolean;
  changedCount: number;
  changedFiles: string[];
  diffStat: string;
  commitMessage: string;
  prTitle: string;
  prBody: string;
}

export interface GitCommitPushResult {
  dir: string;
  branch: string;
  commitSha: string;
  committed: boolean;
  pushed: boolean;
  pushOutput?: string;
}

export interface BotUsageStat {
  botUid?: string;
  botName: string;
  executorKind: string;
  provider?: string;
  model?: string;
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgDurationMs: number;
  estimatedCostUsd: number;
}

export interface ModelUsageStat {
  model: string;
  provider?: string;
  modelResolved?: boolean;
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgDurationMs: number;
  estimatedCostUsd: number;
}

export interface PaginatedUsageCalls {
  items: RecentUsageRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AuthUser {
  uid: string;
  username: string;
  displayName: string;
  email?: string;
  role: 'ADMIN' | 'MAINTAINER' | 'MEMBER' | 'VIEWER' | string;
  active: boolean;
  createdAt?: string;
}

export interface RunnerNode {
  uid: string;
  name: string;
  ownerUid?: string;
  tagsCsv?: string;
  osArch?: string;
  status: 'ONLINE' | 'BUSY' | 'OFFLINE' | string;
  lastHeartbeatAt?: string;
  createdAt?: string;
}

export interface TeamConnectionState {
  serverUrl: string;
  token: string;
  user: AuthUser;
}

export interface SourceUsageStat {
  source: 'chat' | 'group_mention' | 'pipeline' | 'autopilot' | string;
  label: string;
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface ProjectUsageStat {
  projectUid: string;
  projectName: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface DailyUsagePoint {
  date: string;
  label: string;
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface MCPToolUsageStat {
  toolName: string;
  calls: number;
  successCalls: number;
  avgLatencyMs: number;
}

export interface RecentUsageRecord {
  id: string;
  source: string;
  sourceLabel: string;
  botName: string;
  provider?: string;
  model?: string;
  projectName?: string;
  contextTitle?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  status: string;
  estimatedCostUsd: number;
  createdAt: string;
}

export interface StageBottleneckStat {
  nodeKey: string;
  nodeName: string;
  executions: number;
  retries: number;
  failures: number;
  avgDurationMs: number;
}

export interface MemberUsageStat {
  userUid: string;
  username: string;
  displayName: string;
  role: string;
  assignedReqs: number;
  doneReqs: number;
  waitingReqs: number;
  runningReqs: number;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface AnalyticsOverview {
  windowDays: number;
  totalRequirements: number;
  doneRequirements: number;
  waitingReview: number;
  runningCount: number;
  completionRate: number;
  totalRuns: number;
  approvedRuns: number;
  failedRuns: number;
  totalCalls: number;
  failedCalls: number;
  successRate: number;
  avgDurationMs: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  todayTokens: number;
  todayCalls: number;
  estimatedCostUsd: number;
  todayCostUsd: number;
  unreadInbox: number;
  onlineRunners: number;
  mcpTotalCalls: number;
  mcpSuccessCalls: number;
  mcpAvgLatencyMs: number;
  botStats: BotUsageStat[];
  modelStats: ModelUsageStat[];
  sourceBreakdown: SourceUsageStat[];
  projectStats: ProjectUsageStat[];
  memberStats?: MemberUsageStat[];
  dailyUsage: DailyUsagePoint[];
  mcpTopTools: MCPToolUsageStat[];
  recentCalls: RecentUsageRecord[];
  stageBottlenecks: StageBottleneckStat[];
}
