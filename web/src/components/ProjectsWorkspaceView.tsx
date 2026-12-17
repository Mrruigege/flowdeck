import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings2,
  Terminal,
  Trash2,
  User,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { fetchAPI, fetchLocalAPI } from '../api';
import type {
  AuthUser,
  BotAgent,
  Project,
  Requirement,
  SessionSnapshot,
  WorkflowRun,
  WorkflowTemplate,
  WorkspaceSession,
} from '../types';
import { DiffViewer } from './DiffViewer';
import { RequirementGroupRoom } from './RequirementGroupRoom';
import { XTermPane } from './XTermPane';

interface ProjectsWorkspaceViewProps {
  theme: 'dark' | 'light';
  coreMode: string;
  teamUsers?: AuthUser[];
  currentUser?: AuthUser | null;
  projects: Project[];
  requirements: Requirement[];
  runs: WorkflowRun[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  initialProjectUid?: string | null;
  initialReqUid?: string | null;
  initialAssigneeUid?: string | null;
  assigneeSignal?: number;
  openCreateModalSignal?: number;
  onLaunchGroup: (projectUid: string) => void;
  onRefreshGlobal: () => void;
}

function statusDotCls(status?: string): string {
  switch (status) {
    case 'DONE':
    case 'APPROVED':
      return 'is-done';
    case 'RUNNING':
      return 'is-run';
    case 'WAITING_REVIEW':
    case 'WAITING_APPROVAL':
      return 'is-wait';
    case 'FAILED':
      return 'is-fail';
    default:
      return '';
  }
}

export function ProjectsWorkspaceView({
  theme,
  coreMode,
  teamUsers = [],
  currentUser = null,
  projects,
  requirements,
  runs,
  templates,
  bots,
  initialProjectUid,
  initialReqUid,
  initialAssigneeUid,
  assigneeSignal,
  openCreateModalSignal,
  onLaunchGroup,
  onRefreshGlobal,
}: ProjectsWorkspaceViewProps) {
  const isTeam = coreMode === 'server';
  const [selectedProjUid, setSelectedProjUid] = useState<string | null>(initialProjectUid || null);
  const [selectedMemberUid, setSelectedMemberUid] = useState<string | null>(initialAssigneeUid || null);
  const [projMemberFilter, setProjMemberFilter] = useState<string>('ALL');
  const [level1Mode, setLevel1Mode] = useState<'projects' | 'members'>('projects');
  const [selectedReqUid, setSelectedReqUid] = useState<string | null>(initialReqUid || null);
  const [selectedSessionUid, setSelectedSessionUid] = useState<string | null>(null);
  const [listCollapsed, setListCollapsed] = useState(false);

  // Project create / edit modal
  const [projModalOpen, setProjModalOpen] = useState(false);
  const [editingProj, setEditingProj] = useState<Project | null>(null);
  const [pName, setPName] = useState('');
  const [pCode, setPCode] = useState('');
  const [pRepoPath, setPRepoPath] = useState('');
  const [pBaseBranch, setPBaseBranch] = useState('main');
  const [pOwnerUid, setPOwnerUid] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pRules, setPRules] = useState('');
  const [savingProj, setSavingProj] = useState(false);

  // Local free Worktree sessions belonging to this project
  const [sessions, setSessions] = useState<WorkspaceSession[]>([]);
  const [sessionSnap, setSessionSnap] = useState<SessionSnapshot | null>(null);
  const [creatingSess, setCreatingSess] = useState(false);
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);

  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3200);
  };

  useEffect(() => {
    if (initialProjectUid) {
      setSelectedProjUid(initialProjectUid);
      setSelectedMemberUid(null);
    }
  }, [initialProjectUid]);

  useEffect(() => {
    if (initialAssigneeUid) {
      setSelectedMemberUid(initialAssigneeUid);
      setSelectedProjUid(null);
      setSelectedReqUid(null);
      setSelectedSessionUid(null);
    }
  }, [initialAssigneeUid, assigneeSignal]);

  useEffect(() => {
    if (initialReqUid) {
      setSelectedReqUid(initialReqUid);
      setSelectedSessionUid(null);
    }
  }, [initialReqUid]);

  useEffect(() => {
    if (openCreateModalSignal && openCreateModalSignal > 0) {
      openCreateProject();
    }
  }, [openCreateModalSignal]);

  const activeTeamUsers = useMemo(
    () => teamUsers.filter((u) => u.active !== false),
    [teamUsers],
  );

  const projectByUid = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.uid, p);
    return map;
  }, [projects]);

  const matchesMemberFilter = (r: Requirement, filterKey: string): boolean => {
    if (filterKey === 'ALL') return true;
    if (filterKey === '__unassigned__') {
      return !r.assigneeUid && !r.assignee?.trim();
    }
    if (filterKey === '__review_me__') {
      return Boolean(currentUser && r.reviewerUid === currentUser.uid);
    }
    const targetUser = teamUsers.find((u) => u.uid === filterKey);
    if (r.assigneeUid) return r.assigneeUid === filterKey;
    if (targetUser && r.assignee) {
      const low = r.assignee.trim().toLowerCase();
      return (
        low === targetUser.username.toLowerCase() ||
        (!!targetUser.displayName && low === targetUser.displayName.toLowerCase())
      );
    }
    return false;
  };

  const activeProject = useMemo(
    () => projects.find((p) => p.uid === selectedProjUid) || null,
    [projects, selectedProjUid],
  );

  const activeMember = useMemo(
    () => (selectedMemberUid ? teamUsers.find((u) => u.uid === selectedMemberUid) || null : null),
    [teamUsers, selectedMemberUid],
  );

  const projectReqs = useMemo(() => {
    if (selectedMemberUid) {
      return requirements.filter((r) => matchesMemberFilter(r, selectedMemberUid));
    }
    if (!activeProject) return [];
    return requirements.filter(
      (r) => r.projectUid === activeProject.uid && (!isTeam || matchesMemberFilter(r, projMemberFilter)),
    );
  }, [requirements, activeProject, selectedMemberUid, isTeam, projMemberFilter, teamUsers, currentUser]);

  const activeReq = useMemo(
    () => projectReqs.find((r) => r.uid === selectedReqUid) || projectReqs[0] || null,
    [projectReqs, selectedReqUid],
  );

  const activeReqProject = useMemo(
    () => activeProject || (activeReq?.projectUid ? projectByUid.get(activeReq.projectUid) || null : null),
    [activeProject, activeReq, projectByUid],
  );

  const memberSummaries = useMemo(() => {
    if (!isTeam) return [];
    const list = activeTeamUsers.map((u) => {
      const owned = requirements.filter((r) => matchesMemberFilter(r, u.uid));
      const reviewCount = requirements.filter((r) => r.reviewerUid === u.uid).length;
      const waitingCount = owned.filter(
        (r) =>
          r.status === 'WAITING_REVIEW' ||
          runs.some((run) => run.requirementUid === r.uid && run.status === 'WAITING_APPROVAL'),
      ).length;
      const runningCount = owned.filter(
        (r) =>
          r.status === 'RUNNING' ||
          runs.some((run) => run.requirementUid === r.uid && run.status === 'RUNNING'),
      ).length;
      const doneCount = owned.filter((r) => r.status === 'DONE').length;
      return { user: u, owned, reviewCount, waitingCount, runningCount, doneCount };
    });
    return list.sort((a, b) => b.owned.length - a.owned.length);
  }, [isTeam, activeTeamUsers, requirements, runs, teamUsers, currentUser]);

  const unassignedReqs = useMemo(
    () => (isTeam ? requirements.filter((r) => !r.assigneeUid && !r.assignee?.trim()) : []),
    [isTeam, requirements],
  );

  const loadSessions = async () => {
    try {
      const list = await fetchLocalAPI<WorkspaceSession[]>('/api/v1/sessions');
      setSessions(list);
    } catch {
      setSessions([]);
    }
  };

  useEffect(() => {
    if (selectedProjUid) {
      loadSessions();
    }
  }, [selectedProjUid]);

  const projectSessions = useMemo(() => {
    if (!activeProject) return [];
    return sessions.filter(
      (s) =>
        s.projectUid === activeProject.uid ||
        (activeProject.repoPath && s.repoPath === activeProject.repoPath),
    );
  }, [sessions, activeProject]);

  const activeSession = useMemo(
    () => projectSessions.find((s) => s.uid === selectedSessionUid) || null,
    [projectSessions, selectedSessionUid],
  );

  useEffect(() => {
    if (!activeSession) {
      setSessionSnap(null);
      return;
    }
    fetchLocalAPI<SessionSnapshot>(`/api/v1/sessions/${activeSession.uid}`)
      .then((snap) => setSessionSnap(snap))
      .catch(() => setSessionSnap(null));
  }, [activeSession?.uid]);

  const openCreateProject = () => {
    setEditingProj(null);
    setPName('');
    setPCode('');
    setPRepoPath('');
    setPBaseBranch('main');
    setPOwnerUid(currentUser?.uid || '');
    setPDesc('');
    setPRules('');
    setErr(null);
    setProjModalOpen(true);
  };

  const openEditProject = (p: Project) => {
    setEditingProj(p);
    setPName(p.name);
    setPCode(p.code);
    setPRepoPath(p.repoPath || '');
    setPBaseBranch(p.baseBranch || 'main');
    setPOwnerUid(p.ownerUid || '');
    setPDesc(p.description || '');
    setPRules(p.projectRules || '');
    setErr(null);
    setProjModalOpen(true);
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pName.trim() || savingProj) return;
    setSavingProj(true);
    setErr(null);
    try {
      if (editingProj) {
        await fetchAPI(`/api/v1/projects/${editingProj.uid}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: pName.trim(),
            description: pDesc.trim(),
            repoPath: pRepoPath.trim(),
            baseBranch: pBaseBranch.trim() || 'main',
            ownerUid: isTeam ? pOwnerUid : undefined,
            projectRules: pRules.trim(),
          }),
        });
        flash('项目配置已更新');
      } else {
        const created = await fetchAPI<Project>('/api/v1/projects', {
          method: 'POST',
          body: JSON.stringify({
            scope: isTeam ? 'TEAM' : 'PERSONAL',
            name: pName.trim(),
            code: pCode.trim(),
            description: pDesc.trim(),
            repoPath: pRepoPath.trim(),
            baseBranch: pBaseBranch.trim() || 'main',
            ownerUid: isTeam ? pOwnerUid : undefined,
            projectRules: pRules.trim(),
          }),
        });
        setSelectedProjUid(created.uid);
        setSelectedMemberUid(null);
        flash(`已添加${isTeam ? '团队' : '本地'}项目「${created.name}」`);
      }
      setProjModalOpen(false);
      onRefreshGlobal();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '保存项目失败');
    } finally {
      setSavingProj(false);
    }
  };

  const handleDeleteProject = async (p: Project) => {
    if (!window.confirm(`确定移除项目「${p.name}」？（不会删除磁盘上的源码文件）`)) return;
    try {
      await fetchAPI(`/api/v1/projects/${p.uid}`, { method: 'DELETE' });
      if (selectedProjUid === p.uid) setSelectedProjUid(null);
      onRefreshGlobal();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '移除项目失败');
    }
  };

  const handleCreateFreeWorktree = async () => {
    if (!activeProject || creatingSess) return;
    setCreatingSess(true);
    setErr(null);
    try {
      const created = await fetchLocalAPI<WorkspaceSession>('/api/v1/sessions', {
        method: 'POST',
        body: JSON.stringify({
          title: `${activeProject.name} 终端会话`,
          repoPath: activeProject.repoPath || '',
          projectUid: activeProject.uid,
          agentCommand: 'shell',
          mode: 'FREE',
        }),
      });
      await loadSessions();
      setSelectedSessionUid(created.uid);
      flash(`已创建隔离 Worktree 分支 ${created.branchName}`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '创建 Worktree 终端失败（请先在项目设置中填写本机 Git 仓库路径）');
    } finally {
      setCreatingSess(false);
    }
  };

  const handleCommitSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || !commitMsg.trim() || committing) return;
    setCommitting(true);
    try {
      const res = await fetchLocalAPI<{ commitSha: string }>(`/api/v1/sessions/${activeSession.uid}/commit`, {
        method: 'POST',
        body: JSON.stringify({ message: commitMsg.trim() }),
      });
      setCommitMsg('');
      flash(`已提交至 ${activeSession.branchName} (${res.commitSha})`);
      const snap = await fetchLocalAPI<SessionSnapshot>(`/api/v1/sessions/${activeSession.uid}`);
      setSessionSnap(snap);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Commit 失败（可能工作区暂无变更）');
    } finally {
      setCommitting(false);
    }
  };

  const reqCountByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of requirements) {
      if (r.projectUid) map.set(r.projectUid, (map.get(r.projectUid) || 0) + 1);
    }
    return map;
  }, [requirements]);

  // ==================== Level 1: Project Cards Grid / Team Member Board ====================
  if (!activeProject && !selectedMemberUid) {
    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <FolderGit2 size={15} />
            <h2 className="ws-title">{isTeam ? `团队项目与成员（${projects.length}）` : `我的项目（${projects.length}）`}</h2>
            {isTeam ? (
              <div className="usage-window-tabs">
                <button
                  type="button"
                  className={`usage-window-tab ${level1Mode === 'projects' ? 'active' : ''}`}
                  onClick={() => setLevel1Mode('projects')}
                >
                  <FolderGit2 size={11} /> 按项目 ({projects.length})
                </button>
                <button
                  type="button"
                  className={`usage-window-tab ${level1Mode === 'members' ? 'active' : ''}`}
                  onClick={() => setLevel1Mode('members')}
                >
                  <Users size={11} /> 按成员 ({activeTeamUsers.length})
                </button>
              </div>
            ) : (
              <span className="muted" style={{ fontSize: 12 }}>以本地 Git 项目为容器，管理需求群聊、Worktree 与项目规范</span>
            )}
          </div>
          <div className="ws-topbar-right">
            {isTeam && currentUser && (
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setSelectedMemberUid(currentUser.uid)}
              >
                <UserCheck size={12} /> 只看我负责的
              </button>
            )}
            <button type="button" className="btn btn-ink btn-xs" onClick={openCreateProject}>
              <Plus size={12} /> {isTeam ? '添加团队项目' : '添加本地项目'}
            </button>
          </div>
        </div>

        {toast && <div className="toast-strip">{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}

        <div className="page-scroll">
          {isTeam && level1Mode === 'members' ? (
            <div className="catalog-grid">
              {memberSummaries.map(({ user, owned, reviewCount, waitingCount, runningCount, doneCount }) => {
                const label = user.displayName || user.username;
                const isMe = currentUser?.uid === user.uid;
                return (
                  <article
                    key={user.uid}
                    className="catalog-card"
                    onClick={() => setSelectedMemberUid(user.uid)}
                  >
                    <div className="catalog-card-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                        <span className="team-member-avatar is-lg">{label.slice(0, 1).toUpperCase()}</span>
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ fontSize: 14 }}>
                            {label}
                            {isMe && <span className="pill" style={{ fontSize: 10, marginLeft: 5 }}>我</span>}
                          </strong>
                          <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>
                            @{user.username} · {user.role}
                          </div>
                        </div>
                      </div>
                      <span className="pill mono">{owned.length} 需求</span>
                    </div>

                    <div className="team-member-card-stats" style={{ marginTop: 2 }}>
                      <span className={runningCount > 0 ? 'is-accent' : 'muted'}>进行中 {runningCount}</span>
                      <span className={waitingCount > 0 ? 'is-amber' : 'muted'}>待审批 {waitingCount}</span>
                      <span className={doneCount > 0 ? 'is-green' : 'muted'}>已完成 {doneCount}</span>
                      {reviewCount > 0 && <span className="muted">审阅 {reviewCount}</span>}
                    </div>

                    {owned.length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {owned.slice(0, 3).map((r) => (
                          <div key={r.uid} className="member-board-req-row">
                            <span className={`req-dot ${statusDotCls(r.status)}`} />
                            <span className="mono muted" style={{ fontSize: 10.5 }}>{r.code}</span>
                            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                              {r.title}
                            </span>
                          </div>
                        ))}
                        {owned.length > 3 && (
                          <span className="muted" style={{ fontSize: 11 }}>还有 {owned.length - 3} 个需求...</span>
                        )}
                      </div>
                    ) : (
                      <div className="muted" style={{ fontSize: 12 }}>名下暂无指派的需求</div>
                    )}

                    <div className="catalog-card-foot">
                      <span className="muted" style={{ fontSize: 11.5 }}>点击进入个人需求工作台 →</span>
                    </div>
                  </article>
                );
              })}

              {unassignedReqs.length > 0 && (
                <article
                  className="catalog-card"
                  style={{ borderColor: 'rgba(245, 158, 11, 0.35)' }}
                  onClick={() => setSelectedMemberUid('__unassigned__')}
                >
                  <div className="catalog-card-top">
                    <div>
                      <strong style={{ fontSize: 14, color: 'var(--amber)' }}>未指派负责人的需求</strong>
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>建议尽快认领或分配负责人</div>
                    </div>
                    <span className="pill is-amber mono">{unassignedReqs.length} 个</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {unassignedReqs.slice(0, 3).map((r) => (
                      <div key={r.uid} className="member-board-req-row">
                        <span className={`req-dot ${statusDotCls(r.status)}`} />
                        <span className="mono muted" style={{ fontSize: 10.5 }}>{r.code}</span>
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                          {r.title}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="catalog-card-foot">
                    <span style={{ fontSize: 11.5, color: 'var(--amber)' }}>进入认领与分配 →</span>
                  </div>
                </article>
              )}
            </div>
          ) : projects.length === 0 ? (
            <div className="group-empty-state">
              <div className="empty-state-icon"><FolderGit2 size={22} /></div>
              <strong>{isTeam ? '还没有团队项目' : '还没有本地项目'}</strong>
              <p className="muted" style={{ maxWidth: 420, textAlign: 'center', margin: 0 }}>
                {isTeam
                  ? '创建一个团队项目并指定项目负责人后，团队成员即可在项目下按人指派需求、启动云端流水线与协同审阅。'
                  : '绑定一个本机 Git 仓库目录后，就可以在项目里按流程模版拉起多个 Bot 协同开发，并自动隔离 Git Worktree 审阅 Diff。'}
              </p>
              <button type="button" className="btn btn-ink" onClick={openCreateProject}>
                <Plus size={13} /> {isTeam ? '添加第一个团队项目' : '添加第一个本地项目'}
              </button>
            </div>
          ) : (
            <div className="catalog-grid">
              {projects.map((p) => {
                const count = reqCountByProject.get(p.uid) || 0;
                return (
                  <article key={p.uid} className="catalog-card" onClick={() => setSelectedProjUid(p.uid)}>
                    <div className="catalog-card-top">
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: 14 }}>{p.name}</strong>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                          <span className="muted mono" style={{ fontSize: 11 }}>{p.code}</span>
                          {isTeam && p.ownerName && (
                            <span className="member-pill" title="项目负责人">
                              <User size={9} /> {p.ownerName}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="pill mono"><GitBranch size={10} /> {p.baseBranch}</span>
                    </div>

                    <div className="muted mono" style={{ fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.repoPath || '未绑定磁盘路径（DryRun 可用沙箱）'}
                    </div>
                    {p.description && (
                      <p className="catalog-desc" style={{ margin: 0 }}>{p.description}</p>
                    )}

                    <div className="catalog-card-foot">
                      <span className="muted" style={{ fontSize: 11.5 }}>
                        <MessageSquare size={11} style={{ verticalAlign: '-1px' }} /> {count} 个需求群
                      </span>
                      <div style={{ display: 'flex', gap: 6 }} onClick={(e) => e.stopPropagation()}>
                        <button type="button" className="btn btn-xs" title="项目设置" onClick={() => openEditProject(p)}>
                          <Settings2 size={11} />
                        </button>
                        <button type="button" className="btn btn-xs btn-danger" title="移除项目" onClick={() => handleDeleteProject(p)}>
                          <Trash2 size={11} />
                        </button>
                        <button type="button" className="btn btn-ink btn-xs" onClick={() => onLaunchGroup(p.uid)}>
                          <Plus size={11} /> 发起需求群
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {projModalOpen && renderProjectModal()}
      </div>
    );
  }

  function renderProjectModal() {
    return (
      <div className="modal-backdrop" onClick={() => setProjModalOpen(false)}>
        <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="dialog-head">
            <strong>{editingProj ? `编辑项目：${editingProj.name}` : isTeam ? '添加团队项目' : '添加本地项目'}</strong>
            <button type="button" className="icon-btn" onClick={() => setProjModalOpen(false)}>
              <X size={15} />
            </button>
          </div>
          <form className="dialog-body" onSubmit={handleSaveProject}>
            {err && <div className="alert-strip">{err}</div>}
            <div className="field-row">
              <label className="field">
                <span>项目名称</span>
                <input className="input" placeholder="例如：flowdeck 或 订单服务" value={pName} onChange={(e) => setPName(e.target.value)} required />
              </label>
              {!editingProj && (
                <label className="field" style={{ flex: 0.8 }}>
                  <span>标识 Code（可选）</span>
                  <input className="input mono" placeholder="order-svc" value={pCode} onChange={(e) => setPCode(e.target.value)} />
                </label>
              )}
            </div>
            <div className="field-row">
              <label className="field" style={{ flex: 2 }}>
                <span>{isTeam ? '代码仓库路径 / Runner 路径' : '本机 Git 仓库路径'}</span>
                <input
                  className="input mono"
                  placeholder="/Users/you/project/my-repo"
                  value={pRepoPath}
                  onChange={(e) => setPRepoPath(e.target.value)}
                />
              </label>
              <label className="field" style={{ flex: 0.7 }}>
                <span>基准分支</span>
                <input className="input mono" value={pBaseBranch} onChange={(e) => setPBaseBranch(e.target.value)} />
              </label>
            </div>
            {isTeam && (
              <label className="field">
                <span>项目负责人</span>
                <select className="select" value={pOwnerUid} onChange={(e) => setPOwnerUid(e.target.value)}>
                  <option value="">不指定</option>
                  {activeTeamUsers.map((u) => (
                    <option key={u.uid} value={u.uid}>
                      {u.displayName || u.username} (@{u.username})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>项目简介</span>
              <input className="input" placeholder="一句话描述项目用途与技术栈" value={pDesc} onChange={(e) => setPDesc(e.target.value)} />
            </label>
            <label className="field">
              <span>项目专属规范 Rules（自动注入到该项目下所有 Bot 对话）</span>
              <textarea
                className="textarea"
                rows={3}
                placeholder="例如：Go 1.25 + GORM，所有接口必须写单测，禁止直接拼 SQL..."
                value={pRules}
                onChange={(e) => setPRules(e.target.value)}
              />
            </label>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => setProjModalOpen(false)}>取消</button>
              <button type="submit" className="btn btn-ink" disabled={savingProj}>
                {savingProj ? '保存中...' : '保存项目'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // ==================== Level 2: Inside Project (Requirements + Group Room + Free Worktree) ====================
  return (
    <div className="project-detail-shell">
      {/* Left Project Pane: Collapsible Requirement List + Free Worktree Sessions */}
      {listCollapsed ? (
        <div className="project-left-mini">
          <button
            type="button"
            className="icon-btn"
            title="展开需求列表"
            onClick={() => setListCollapsed(false)}
          >
            <PanelLeftOpen size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="新建需求"
            onClick={() => onLaunchGroup(activeProject?.uid || projects[0]?.uid || '')}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={selectedMemberUid ? '返回成员与项目总览' : '返回全部项目'}
            onClick={() => {
              setSelectedProjUid(null);
              setSelectedMemberUid(null);
              setSelectedSessionUid(null);
            }}
          >
            <ArrowLeft size={14} />
          </button>
        </div>
      ) : (
        <aside className="project-left-pane">
          <div className="project-pane-head">
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setSelectedProjUid(null);
                setSelectedMemberUid(null);
                setSelectedSessionUid(null);
              }}
            >
              <ArrowLeft size={12} /> {selectedMemberUid ? '返回总览' : '全部项目'}
            </button>
            <div style={{ display: 'flex', gap: 2 }}>
              {activeProject && (
                <button type="button" className="icon-btn" title="编辑项目配置" onClick={() => openEditProject(activeProject)}>
                  <Settings2 size={14} />
                </button>
              )}
              <button type="button" className="icon-btn" title="收起需求列表" onClick={() => setListCollapsed(true)}>
                <PanelLeftClose size={14} />
              </button>
            </div>
          </div>

        {selectedMemberUid ? (
          <div className="project-pane-summary">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Users size={13} color="var(--accent)" />
              <strong style={{ fontSize: 13.5 }}>
                {selectedMemberUid === '__unassigned__'
                  ? '未指派的需求'
                  : selectedMemberUid === '__review_me__'
                    ? '待我审批的需求'
                    : activeMember
                      ? `${activeMember.displayName || activeMember.username} 的需求`
                      : '成员需求视图'}
              </strong>
            </div>
            <select
              className="select"
              style={{ fontSize: 12, padding: '4px 8px' }}
              value={selectedMemberUid}
              onChange={(e) => {
                setSelectedMemberUid(e.target.value);
                setSelectedReqUid(null);
              }}
            >
              {currentUser && (
                <option value={currentUser.uid}>我负责的（{currentUser.displayName || currentUser.username}）</option>
              )}
              {currentUser && <option value="__review_me__">待我审批的</option>}
              {activeTeamUsers
                .filter((u) => u.uid !== currentUser?.uid)
                .map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.displayName || u.username} (@{u.username})
                  </option>
                ))}
              <option value="__unassigned__">未指派负责人</option>
            </select>
            <button
              type="button"
              className="btn btn-ink btn-xs"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => onLaunchGroup(projects[0]?.uid || '')}
            >
              <Plus size={12} /> 新建需求群
            </button>
          </div>
        ) : activeProject ? (
          <div className="project-pane-summary">
            <strong style={{ fontSize: 13.5 }}>{activeProject.name}</strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <span className="pill mono"><GitBranch size={10} /> {activeProject.baseBranch}</span>
              {isTeam && activeProject.ownerName && (
                <span className="member-pill" title="项目负责人">
                  <User size={9} /> {activeProject.ownerName}
                </span>
              )}
              <span className="muted mono" style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {activeProject.repoPath || activeProject.code}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-ink btn-xs"
                style={{ flex: 1, justifyContent: 'center' }}
                onClick={() => onLaunchGroup(activeProject.uid)}
              >
                <Plus size={12} /> 新建需求群
              </button>
              {!isTeam && (
                <button
                  type="button"
                  className="btn btn-xs"
                  title="开一个隔离 Git Worktree 自由终端"
                  disabled={creatingSess}
                  onClick={handleCreateFreeWorktree}
                >
                  <Terminal size={12} /> 终端
                </button>
              )}
            </div>
            {isTeam && (
              <select
                className="select"
                style={{ fontSize: 11.5, padding: '4px 8px', marginTop: 2 }}
                value={projMemberFilter}
                onChange={(e) => setProjMemberFilter(e.target.value)}
                title="按负责人筛选本项目需求"
              >
                <option value="ALL">全部成员</option>
                {currentUser && <option value={currentUser.uid}>我负责的</option>}
                {currentUser && <option value="__review_me__">待我审批</option>}
                {activeTeamUsers
                  .filter((u) => u.uid !== currentUser?.uid)
                  .map((u) => (
                    <option key={u.uid} value={u.uid}>
                      负责人：{u.displayName || u.username}
                    </option>
                  ))}
                <option value="__unassigned__">未指派负责人</option>
              </select>
            )}
          </div>
        ) : null}

        <div className="project-pane-list">
          <div className="nav-section-head">
            <span>需求群聊 ({projectReqs.length})</span>
          </div>
          {projectReqs.length === 0 ? (
            <button
              type="button"
              className="proj-req-empty"
              onClick={() => onLaunchGroup(activeProject?.uid || projects[0]?.uid || '')}
            >
              {selectedMemberUid ? '该成员暂无匹配需求 · 点击新建' : '+ 发起首个需求群聊'}
            </button>
          ) : (
            projectReqs.map((r) => {
              const active = !activeSession && activeReq?.uid === r.uid;
              const reqProj = r.projectUid ? projectByUid.get(r.projectUid) : null;
              return (
                <button
                  key={r.uid}
                  type="button"
                  className={`proj-req-item ${active ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedSessionUid(null);
                    setSelectedReqUid(r.uid);
                  }}
                >
                  <span className={`req-dot ${statusDotCls(r.status)}`} />
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span className="proj-req-title">{r.title}</span>
                    {isTeam && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: 'var(--text-3)' }}>
                        <span className="mono">{r.code}</span>
                        {selectedMemberUid && reqProj && (
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            · {reqProj.name}
                          </span>
                        )}
                        {!selectedMemberUid && (
                          <span className={!r.assignee ? 'is-amber-text' : ''}>
                            · {r.assignee || '未指派'}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  {!isTeam && <span className="muted mono" style={{ fontSize: 10 }}>{r.code}</span>}
                </button>
              );
            })
          )}

          {projectSessions.length > 0 && (
            <>
              <div className="nav-section-head" style={{ marginTop: 10 }}>
                <span>自由 Worktree 终端 ({projectSessions.length})</span>
              </div>
              {projectSessions.map((s) => (
                <button
                  key={s.uid}
                  type="button"
                  className={`proj-req-item ${activeSession?.uid === s.uid ? 'active' : ''}`}
                  onClick={() => setSelectedSessionUid(s.uid)}
                >
                  <Terminal size={12} />
                  <span className="proj-req-title">{s.branchName}</span>
                </button>
              ))}
            </>
          )}
        </div>
      </aside>
      )}

      {/* Right Main Area: Requirement Group Room OR Free Worktree Terminal */}
      <div className="project-main-pane">
        {toast && <div className="toast-strip">{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}

        {activeSession ? (
          <div className="page-shell">
            <div className="ws-topbar">
              <div className="ws-topbar-left">
                <Terminal size={14} />
                <strong style={{ fontSize: 13 }}>{activeSession.title}</strong>
                <span className="pill is-green mono"><GitBranch size={10} /> {activeSession.branchName}</span>
                <span className="muted mono" style={{ fontSize: 11 }}>{activeSession.worktreePath}</span>
              </div>
              <div className="ws-topbar-right">
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={async () => {
                    const snap = await fetchLocalAPI<SessionSnapshot>(`/api/v1/sessions/${activeSession.uid}`);
                    setSessionSnap(snap);
                  }}
                >
                  <RefreshCw size={12} /> 刷新 Diff
                </button>
              </div>
            </div>
            <div className="ws-split">
              <div className="ws-pane" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ flex: 1, minHeight: 0, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
                  <XTermPane sessionUid={activeSession.uid} initialCmd={activeSession.agentCommand || 'shell'} theme={theme} />
                </div>
                <form onSubmit={handleCommitSession} style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    placeholder="输入 Commit Message 提交本 Worktree 分支改动..."
                    value={commitMsg}
                    onChange={(e) => setCommitMsg(e.target.value)}
                  />
                  <button type="submit" className="btn btn-ink btn-xs" disabled={committing || !commitMsg.trim()}>
                    <GitCommitHorizontal size={12} /> {committing ? '提交中' : 'Commit'}
                  </button>
                </form>
              </div>
              <div className="ws-pane" style={{ padding: 0 }}>
                <DiffViewer
                  diffArtifact={
                    sessionSnap?.diff?.unifiedDiff
                      ? {
                          uid: 'session_diff',
                          requirementUid: '',
                          spaceUid: '',
                          scope: 'PERSONAL',
                          kind: 'GIT_DIFF',
                          title: `Worktree Diff (${sessionSnap.diff.filesChanged} files)`,
                          content: sessionSnap.diff.unifiedDiff,
                          createdAt: '',
                        }
                      : null
                  }
                  comments={[]}
                  branchName={activeSession.branchName}
                  canRefresh={false}
                  onRefreshDiff={async () => {}}
                  onAddComment={async () => {}}
                  onToggleResolve={async () => {}}
                />
              </div>
            </div>
          </div>
        ) : activeReq ? (
          <RequirementGroupRoom
            theme={theme}
            coreMode={coreMode}
            teamUsers={teamUsers}
            currentUser={currentUser}
            requirement={activeReq}
            project={activeReqProject}
            runs={runs}
            templates={templates}
            bots={bots}
            onRefreshGlobal={onRefreshGlobal}
          />
        ) : (
          <div className="group-empty-state" style={{ flex: 1 }}>
            <div className="empty-state-icon"><MessageSquare size={22} /></div>
            <strong>
              {selectedMemberUid
                ? '当前筛选条件下暂无需求'
                : `项目「${activeProject?.name || ''}」还没有需求群聊`}
            </strong>
            <p className="muted" style={{ maxWidth: 420, textAlign: 'center', margin: 0 }}>
              {selectedMemberUid
                ? '可切换上方成员下拉框查看其他团队成员，或点击下方直接发起新需求并指定负责人。'
                : '点击下方按钮发起一个需求群，选一条流程模版并挂上你的 BOTS，自动在隔离 Worktree 里接力编码与审阅。'}
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-ink"
                onClick={() => onLaunchGroup(activeProject?.uid || projects[0]?.uid || '')}
              >
                <Plus size={13} /> 发起需求群
              </button>
              {!isTeam && activeProject && (
                <button type="button" className="btn" onClick={handleCreateFreeWorktree}>
                  <Terminal size={13} /> 先开自由 Worktree 终端
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {projModalOpen && renderProjectModal()}
    </div>
  );
}
