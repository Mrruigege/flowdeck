export type Scope = 'PERSONAL' | 'TEAM';

export interface Space {
  uid: string;
  scope: Scope;
  name: string;
  slug: string;
  description: string;
}

export interface Requirement {
  uid: string;
  code: string;
  spaceUid: string;
  scope: Scope;
  title: string;
  description: string;
  status: string;
  priority: string;
  sourceType: string;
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
  enabled: boolean;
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
  dryRun: boolean;
  errorMsg?: string;
  startedAt: string;
  finishedAt?: string;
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
  scope: Scope;
  layer?: 'TEAM_GLOBAL' | 'TEAM_PROJECT' | 'PERSONAL' | string;
  category: string;
  title: string;
  content: string;
  pinned: boolean;
  originUid?: string;
  promotedToUid?: string;
}

export interface LocalTool {
  name: string;
  command: string;
  available: boolean;
  path?: string;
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

export interface MCPTool {
  uid: string;
  spaceUid: string;
  scope: Scope;
  name: string;
  description: string;
  method: string;
  urlTemplate: string;
  headersJson?: string;
  inputSchemaJson: string;
  bodyTemplate?: string;
  enabled: boolean;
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

export interface ImportPackSummary {
  packName: string;
  targetScope: string;
  importedTemplates: number;
  importedBots: number;
  importedMemories: number;
  importedMcpTools: number;
}
