import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  FolderGit2,
  GitBranch,
  Inbox,
  Lock,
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
import { PipelinesView } from './PipelinesView';
import { WorktreeWorkbench } from './WorktreeWorkbench';

interface TeamConsoleProps {
  currentUser: UserProfile | null;
  coreMode: string;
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
  | 'catalog'
  | 'pipelines'
  | 'autopilots'
  | 'governance'
  | 'members_analytics';

export function TeamConsole({
  currentUser,
  coreMode,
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

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      {/* Team Console Enterprise Navigation Sidebar */}
      <aside className="ide-sidebar" style={{ width: 240 }}>
        <div className="sidebar-top">
          <div className="sidebar-title-row">
            <span className="pill is-blue" style={{ fontWeight: 600 }}>
              <ShieldCheck size={12} /> TEAM CONSOLE
            </span>
            <span className="mono muted" style={{ fontSize: 10.5 }}>{coreMode}</span>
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

        <div className="sidebar-tree" style={{ padding: '10px 8px', gap: 10 }}>
          {/* Section 1: Collaboration (Visible to ALL team members) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div className="sidebar-title" style={{ padding: '2px 6px 4px' }}>
              团队协同（全员可见）
            </div>
            {([
              ['tasks', `团队任务与审阅 (${teamReqs.length})`, FolderGit2],
              ['inbox', `统一收件箱${unreadInbox > 0 ? ` (${unreadInbox})` : ''}`, Inbox],
              ['catalog', '共享能力目录', Sparkles],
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

          {/* Section 2: Governance (ADMIN / MAINTAINER) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div className="sidebar-title" style={{ padding: '6px 6px 4px', display: 'flex', alignItems: 'center', gap: 5 }}>
              团队治理（管理员 / 维护者）
              {!isMaintainer && <Lock size={11} />}
            </div>
            {([
              ['governance', 'MCP 网关 · Skills · Pack · 渠道', Sparkles],
              ['pipelines', `流程模板编排 (${templates.length})`, Workflow],
              ['autopilots', '自动化巡检 (Autopilot)', Zap],
              ['members_analytics', '成员 RBAC · 效能 · Runner', Activity],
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

      {/* Team Console Main Content */}
      <div className="ide-main">
        {tab === 'tasks' && (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
            {/* Team Task Queue List */}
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

        {tab === 'catalog' && (
          <MarketplaceView bots={bots} memories={memories} canWrite={false} onDataChanged={onRefresh} />
        )}

        {!isMaintainer && (tab === 'governance' || tab === 'pipelines' || tab === 'autopilots' || tab === 'members_analytics') ? (
          <div className="empty-state" style={{ flex: 1 }}>
            <Lock size={28} />
            <strong style={{ color: 'var(--text)' }}>团队治理区仅对 ADMIN / MAINTAINER 开放</strong>
            <span className="muted">
              当前登录角色为 <code className="mono">{role}</code>。你可以在左侧「团队协同」区认领任务、审阅 Diff 或查看共享能力目录，也可以返回本地 Worktree 工作台自由使用团队已下发的 MCP / Skills / 记忆。
            </span>
          </div>
        ) : (
          <>
            {tab === 'governance' && (
              <MarketplaceView bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={onRefresh} />
            )}
            {tab === 'pipelines' && (
              <PipelinesView templates={templates} canWrite={isMaintainer} onChanged={onRefresh} />
            )}
            {tab === 'autopilots' && (
              <AutopilotsView bots={bots} projects={projects} canWrite={isMaintainer} onInboxChanged={onRefreshInbox} />
            )}
            {tab === 'members_analytics' && (
              <div className="page-shell">
                <div className="page-scroll">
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
