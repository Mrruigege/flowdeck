import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BookOpen,
  Bot,
  Database,
  FolderGit2,
  GitBranch,
  Inbox,
  Lock,
  Package,
  Plug,
  Plus,
  ShieldCheck,
  Sparkles,
  Users,
  Workflow,
  Zap,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type {
  BotAgent,
  LocalTool,
  MemoryItem,
  Project,
  Requirement,
  RunnerNode,
  UserProfile,
  WorkflowRun,
  WorkflowTemplate,
} from '../types';
import { AnalyticsView } from './AnalyticsView';
import { AutopilotsView } from './AutopilotsView';
import { InboxView } from './InboxView';
import { MarketplaceView } from './MarketplaceView';
import { McpCenterView } from './McpCenterView';
import { PipelinesView } from './PipelinesView';
import { SkillsCenterView } from './SkillsCenterView';
import { WorktreeWorkbench } from './WorktreeWorkbench';

interface TeamConsoleProps {
  currentUser: UserProfile | null;
  coreMode: string;
  dbDriver: string;
  projects: Project[];
  requirements: Requirement[];
  runs: WorkflowRun[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  memories: MemoryItem[];
  runners: RunnerNode[];
  tools: LocalTool[];
  unreadInbox: number;
  canReturnLocal: boolean;
  onReturnLocal: () => void;
  onCheckoutToLocal: (req: Requirement) => Promise<void>;
  onStartRun: (reqUid: string, opts: { templateUid: string; repoPath: string; dryRun: boolean }) => Promise<string | null>;
  onPromote: (reqUid: string) => Promise<void>;
  onRefresh: () => void;
  onRefreshInbox: () => void;
}

type ConsoleTab =
  | 'tasks'
  | 'inbox'
  | 'skills'
  | 'mcp'
  | 'memories'
  | 'bots'
  | 'pipelines'
  | 'autopilots'
  | 'packs_channels'
  | 'members_analytics';

const ADMIN_ONLY_TABS: ReadonlySet<ConsoleTab> = new Set([
  'autopilots',
  'packs_channels',
  'members_analytics',
]);

export function TeamConsole({
  currentUser,
  coreMode,
  dbDriver,
  projects,
  requirements,
  runs,
  templates,
  bots,
  memories,
  runners,
  tools,
  unreadInbox,
  canReturnLocal,
  onReturnLocal,
  onCheckoutToLocal,
  onStartRun,
  onPromote,
  onRefresh,
  onRefreshInbox,
}: TeamConsoleProps) {
  const [tab, setTab] = useState<ConsoleTab>('tasks');
  const [selectedReqUid, setSelectedReqUid] = useState<string | null>(null);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [roleMsg, setRoleMsg] = useState<string | null>(null);
  const [roleErr, setRoleErr] = useState<string | null>(null);

  const role = currentUser?.role || 'ADMIN';
  const isAdmin = role === 'ADMIN';
  const isMaintainer = role === 'ADMIN' || role === 'MAINTAINER';
  const canWrite = role !== 'VIEWER';

  const teamReqs = requirements.filter((r) => r.scope === 'TEAM');
  const selectedReq = teamReqs.find((r) => r.uid === selectedReqUid) || teamReqs[0] || null;
  const selectedProj = projects.find((p) => p.uid === selectedReq?.projectUid) || null;
  const selectedRun = runs.find((r) => r.requirementUid === selectedReq?.uid) || null;

  const loadUsers = async () => {
    try {
      const list = await fetchAPI<UserProfile[]>('/api/v1/users');
      setUsers(list);
    } catch {
      // VIEWER cannot list users
    }
  };

  useEffect(() => {
    if (tab === 'members_analytics') {
      loadUsers();
    }
  }, [tab]);

  const handleCreateTeamTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const teamProj = projects.find((p) => p.scope === 'TEAM');
    const created = await fetchAPI<Requirement>('/api/v1/requirements', {
      method: 'POST',
      body: JSON.stringify({
        spaceUid: 'spc_team_default',
        projectUid: teamProj?.uid || '',
        title: newTaskTitle.trim(),
        executionMode: 'HYBRID',
      }),
    });
    setNewTaskTitle('');
    onRefresh();
    setSelectedReqUid(created.uid);
  };

  const handleChangeRole = async (uid: string, nextRole: string) => {
    setRoleErr(null);
    setRoleMsg(null);
    try {
      await fetchAPI(`/api/v1/users/${uid}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setRoleMsg('成员 RBAC 角色已更新');
      await loadUsers();
    } catch (e) {
      setRoleErr(e instanceof Error ? e.message : '修改角色失败（仅 ADMIN 可操作）');
    }
  };

  const isLockedTab = !isMaintainer && ADMIN_ONLY_TABS.has(tab);

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      {/* Flattened Enterprise Team Console Navigation Sidebar */}
      <aside className="ide-sidebar" style={{ width: 232 }}>
        <div className="sidebar-top">
          <div className="sidebar-title-row">
            <span className="pill is-blue" style={{ fontWeight: 600 }}>
              <ShieldCheck size={12} /> TEAM CONSOLE
            </span>
            <span
              className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : ''}`}
              title={`运行模式: ${coreMode} · 数据库驱动: ${dbDriver}`}
            >
              <Database size={10} /> {dbDriver}
            </span>
          </div>
          {currentUser && (
            <div className="muted" style={{ fontSize: 11.5 }}>
              当前登录：<strong>{currentUser.username}</strong> ({role})
            </div>
          )}
          {canReturnLocal && (
            <button type="button" className="btn btn-xs" style={{ width: '100%' }} onClick={onReturnLocal}>
              <ArrowLeft size={12} /> 返回本地 Worktree 工作台
            </button>
          )}
        </div>

        <div className="sidebar-tree" style={{ padding: '10px 8px', gap: 12 }}>
          {/* Section 1: Collaboration */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div className="sidebar-title" style={{ padding: '2px 6px 4px' }}>
              团队协同
            </div>
            {([
              ['tasks', `团队任务与审阅 (${teamReqs.length})`, FolderGit2],
              ['inbox', `统一收件箱${unreadInbox > 0 ? ` (${unreadInbox})` : ''}`, Inbox],
            ] as const).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                className={`tree-item ${tab === key ? 'active' : ''}`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: '7px 8px' }}
                onClick={() => setTab(key)}
              >
                <Icon size={14} />
                <span style={{ fontSize: 12.5 }}>{label}</span>
              </button>
            ))}
          </div>

          {/* Section 2: Capability Centers (Flat 1-click access, edit unlocked for ADMIN/MAINTAINER) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div className="sidebar-title" style={{ padding: '4px 6px' }}>
              能力中心{isMaintainer ? '（可管理）' : '（只读浏览）'}
            </div>
            {([
              ['skills', 'Skills 技能集市', Sparkles],
              ['mcp', 'MCP 能力中心', Plug],
              ['memories', `三层记忆库 (${memories.length})`, BookOpen],
              ['bots', `混合机器人池 (${bots.length})`, Bot],
              ['pipelines', `流程模板编排 (${templates.length})`, Workflow],
            ] as const).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                className={`tree-item ${tab === key ? 'active' : ''}`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: '7px 8px' }}
                onClick={() => setTab(key)}
              >
                <Icon size={14} />
                <span style={{ fontSize: 12.5 }}>{label}</span>
              </button>
            ))}
          </div>

          {/* Section 3: Operations & Governance */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div className="sidebar-title" style={{ padding: '4px 6px', display: 'flex', alignItems: 'center', gap: 5 }}>
              运维与权限
              {!isMaintainer && <Lock size={11} />}
            </div>
            {([
              ['autopilots', '自动化巡检 (Autopilot)', Zap],
              ['packs_channels', 'Pack 分发与通知渠道', Package],
              ['members_analytics', '成员 RBAC 与效能监控', Activity],
            ] as const).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                className={`tree-item ${tab === key ? 'active' : ''}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 8px',
                  opacity: isMaintainer ? 1 : 0.45,
                }}
                onClick={() => setTab(key)}
              >
                <Icon size={14} />
                <span style={{ fontSize: 12.5 }}>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="ide-main">
        {tab === 'tasks' && (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
            <aside className="ide-sidebar" style={{ width: 280 }}>
              <div className="sidebar-top">
                <div className="sidebar-title-row">
                  <span className="sidebar-title">团队任务队列 ({teamReqs.length})</span>
                </div>
                {canWrite && (
                  <form style={{ display: 'flex', gap: 5 }} onSubmit={handleCreateTeamTask}>
                    <input
                      className="input"
                      style={{ flex: 1, padding: '5px 8px', fontSize: 12 }}
                      value={newTaskTitle}
                      onChange={(e) => setNewTaskTitle(e.target.value)}
                      placeholder="快速录入团队任务..."
                    />
                    <button type="submit" className="btn btn-ink btn-xs" disabled={!newTaskTitle.trim()}>
                      <Plus size={12} />
                    </button>
                  </form>
                )}
              </div>
              <div className="sidebar-tree">
                {teamReqs.map((r) => (
                  <div
                    key={r.uid}
                    className={`tree-item ${selectedReq?.uid === r.uid ? 'active' : ''}`}
                    onClick={() => setSelectedReqUid(r.uid)}
                    role="button"
                    tabIndex={0}
                  >
                    <div className="tree-item-top">
                      <span
                        className={`dot ${
                          r.status === 'RUNNING'
                            ? 'is-running'
                            : r.status === 'WAITING_REVIEW'
                            ? 'is-waiting'
                            : r.status === 'DONE'
                            ? 'is-done'
                            : r.status === 'FAILED'
                            ? 'is-failed'
                            : ''
                        }`}
                      />
                      <span className="mono muted">{r.code}</span>
                      <span className="muted" style={{ marginLeft: 'auto', fontSize: 10 }}>{r.status}</span>
                    </div>
                    <div className="tree-item-title">{r.title}</div>
                    {canReturnLocal && (
                      <div style={{ marginTop: 4 }}>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCheckoutToLocal(r);
                          }}
                        >
                          <GitBranch size={10} /> 本地开 Worktree
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </aside>

            <div className="ide-main">
              <WorktreeWorkbench
                requirement={selectedReq}
                project={selectedProj}
                latestRun={selectedRun}
                templates={templates}
                canWrite={canWrite}
                onStartRun={onStartRun}
                onPromote={onPromote}
                onDataChanged={onRefresh}
              />
            </div>
          </div>
        )}

        {tab === 'inbox' && (
          <InboxView
            canWrite={canWrite}
            onOpenRun={(runUid) => {
              const rn = runs.find((r) => r.uid === runUid);
              if (rn) setSelectedReqUid(rn.requirementUid);
              setTab('tasks');
            }}
            onCountChanged={onRefreshInbox}
          />
        )}

        {tab === 'skills' && (
          <SkillsCenterView bots={bots} canWrite={isMaintainer} onDataChanged={onRefresh} />
        )}

        {tab === 'mcp' && (
          <McpCenterView canWrite={isMaintainer} onDataChanged={onRefresh} />
        )}

        {tab === 'memories' && (
          <MarketplaceView section="memories" bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={onRefresh} />
        )}

        {tab === 'bots' && (
          <MarketplaceView section="bots" bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={onRefresh} />
        )}

        {tab === 'pipelines' && (
          <PipelinesView templates={templates} bots={bots} canWrite={isMaintainer} onChanged={onRefresh} />
        )}

        {isLockedTab ? (
          <div className="empty-state" style={{ flex: 1 }}>
            <Lock size={28} />
            <strong style={{ color: 'var(--text)' }}>运维与权限区仅对 ADMIN / MAINTAINER 开放</strong>
            <span className="muted">
              当前登录角色为 <code className="mono">{role}</code>。你可以在左侧浏览团队 Skills、MCP、记忆与流程模板，或返回本地 Worktree 工作台开发。
            </span>
          </div>
        ) : (
          <>
            {tab === 'autopilots' && (
              <AutopilotsView bots={bots} projects={projects} canWrite={isMaintainer} onInboxChanged={onRefreshInbox} />
            )}
            {tab === 'packs_channels' && (
              <MarketplaceView section="packs_channels" bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={onRefresh} />
            )}
            {tab === 'members_analytics' && (
              <div className="page-shell">
                <div className="page-scroll">
                  <div className="panel-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Database size={14} /> 团队服务端存储引擎
                      </strong>
                      <span className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : 'is-cyan'}`}>
                        driver: {dbDriver} · mode: {coreMode}
                      </span>
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {dbDriver === 'mysql'
                        ? '当前已接入 MySQL 8 团队存储后端，支持多人并发读写、高可用部署与团队数据持久沉淀。'
                        : '当前运行于零依赖 SQLite 模式。部署团队服务端时可通过 FLOWDECK_DB_DRIVER=mysql 与 FLOWDECK_DB_DSN 一键切换至 MySQL 8（参考 make dev-server-mysql）。'}
                    </div>
                  </div>

                  <div className="panel-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Users size={14} /> 团队成员与 RBAC 权限管理（{users.length}）
                      </strong>
                      <span className="muted">ADMIN 可调整成员角色（ADMIN / MAINTAINER / MEMBER / VIEWER）</span>
                    </div>
                    {roleErr && <div className="alert-strip">{roleErr}</div>}
                    {roleMsg && <div style={{ color: 'var(--green)', fontSize: 12 }}>{roleMsg}</div>}
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>用户名</th>
                          <th>显示名</th>
                          <th>邮箱</th>
                          <th>当前角色</th>
                        </tr>
                      </thead>
                      <tbody>
                        {users.map((u) => (
                          <tr key={u.uid}>
                            <td className="mono" style={{ fontWeight: 600 }}>{u.username}</td>
                            <td>{u.displayName}</td>
                            <td className="muted">{u.email || '-'}</td>
                            <td>
                              {isAdmin ? (
                                <select
                                  className="select"
                                  style={{ padding: '3px 7px', fontSize: 11.5 }}
                                  value={u.role}
                                  onChange={(e) => handleChangeRole(u.uid, e.target.value)}
                                >
                                  <option value="ADMIN">ADMIN</option>
                                  <option value="MAINTAINER">MAINTAINER</option>
                                  <option value="MEMBER">MEMBER</option>
                                  <option value="VIEWER">VIEWER</option>
                                </select>
                              ) : (
                                <span className="pill">{u.role}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <AnalyticsView runners={runners} tools={tools} />
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
