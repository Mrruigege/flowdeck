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
  X,
} from 'lucide-react';
import { fetchAPI, fetchLocalAPI } from '../api';
import type {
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
  projects: Project[];
  requirements: Requirement[];
  runs: WorkflowRun[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  initialProjectUid?: string | null;
  initialReqUid?: string | null;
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
  projects,
  requirements,
  runs,
  templates,
  bots,
  initialProjectUid,
  initialReqUid,
  openCreateModalSignal,
  onLaunchGroup,
  onRefreshGlobal,
}: ProjectsWorkspaceViewProps) {
  const [selectedProjUid, setSelectedProjUid] = useState<string | null>(initialProjectUid || null);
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
    }
  }, [initialProjectUid]);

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

  const activeProject = useMemo(
    () => projects.find((p) => p.uid === selectedProjUid) || null,
    [projects, selectedProjUid],
  );

  const projectReqs = useMemo(() => {
    if (!activeProject) return [];
    return requirements.filter((r) => r.projectUid === activeProject.uid);
  }, [requirements, activeProject]);

  const activeReq = useMemo(
    () => projectReqs.find((r) => r.uid === selectedReqUid) || projectReqs[0] || null,
    [projectReqs, selectedReqUid],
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
            projectRules: pRules.trim(),
          }),
        });
        flash('项目配置已更新');
      } else {
        const created = await fetchAPI<Project>('/api/v1/projects', {
          method: 'POST',
          body: JSON.stringify({
            scope: 'PERSONAL',
            name: pName.trim(),
            code: pCode.trim(),
            description: pDesc.trim(),
            repoPath: pRepoPath.trim(),
            baseBranch: pBaseBranch.trim() || 'main',
            projectRules: pRules.trim(),
          }),
        });
        setSelectedProjUid(created.uid);
        flash(`已添加本地项目「${created.name}」`);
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

  // ==================== Level 1: Project Cards Grid ====================
  if (!activeProject) {
    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <FolderGit2 size={15} />
            <h2 className="ws-title">我的项目（{projects.length}）</h2>
            <span className="muted" style={{ fontSize: 12 }}>以本地 Git 项目为容器，管理需求群聊、Worktree 与项目规范</span>
          </div>
          <button type="button" className="btn btn-ink btn-xs" onClick={openCreateProject}>
            <Plus size={12} /> 添加本地项目
          </button>
        </div>

        {toast && <div className="toast-strip">{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}

        <div className="page-scroll">
          {projects.length === 0 ? (
            <div className="group-empty-state">
              <div className="empty-state-icon"><FolderGit2 size={22} /></div>
              <strong>还没有本地项目</strong>
              <p className="muted" style={{ maxWidth: 420, textAlign: 'center', margin: 0 }}>
                绑定一个本机 Git 仓库目录后，就可以在项目里按流程模版拉起多个 Bot 协同开发，并自动隔离 Git Worktree 审阅 Diff。
              </p>
              <button type="button" className="btn btn-ink" onClick={openCreateProject}>
                <Plus size={13} /> 添加第一个本地项目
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
                        <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>{p.code}</div>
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
            <strong>{editingProj ? `编辑项目：${editingProj.name}` : '添加本地项目'}</strong>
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
                <span>本机 Git 仓库路径</span>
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
            onClick={() => onLaunchGroup(activeProject.uid)}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="返回全部项目"
            onClick={() => {
              setSelectedProjUid(null);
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
                setSelectedSessionUid(null);
              }}
            >
              <ArrowLeft size={12} /> 全部项目
            </button>
            <div style={{ display: 'flex', gap: 2 }}>
              <button type="button" className="icon-btn" title="编辑项目配置" onClick={() => openEditProject(activeProject)}>
                <Settings2 size={14} />
              </button>
              <button type="button" className="icon-btn" title="收起需求列表" onClick={() => setListCollapsed(true)}>
                <PanelLeftClose size={14} />
              </button>
            </div>
          </div>

        <div className="project-pane-summary">
          <strong style={{ fontSize: 13.5 }}>{activeProject.name}</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <span className="pill mono"><GitBranch size={10} /> {activeProject.baseBranch}</span>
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
            <button
              type="button"
              className="btn btn-xs"
              title="开一个隔离 Git Worktree 自由终端"
              disabled={creatingSess}
              onClick={handleCreateFreeWorktree}
            >
              <Terminal size={12} /> 终端
            </button>
          </div>
        </div>

        <div className="project-pane-list">
          <div className="nav-section-head">
            <span>需求群聊 ({projectReqs.length})</span>
          </div>
          {projectReqs.length === 0 ? (
            <button type="button" className="proj-req-empty" onClick={() => onLaunchGroup(activeProject.uid)}>
              + 发起首个需求群聊
            </button>
          ) : (
            projectReqs.map((r) => {
              const active = !activeSession && activeReq?.uid === r.uid;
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
                  <span className="proj-req-title">{r.title}</span>
                  <span className="muted mono" style={{ fontSize: 10 }}>{r.code}</span>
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
            requirement={activeReq}
            project={activeProject}
            runs={runs}
            templates={templates}
            bots={bots}
            onRefreshGlobal={onRefreshGlobal}
          />
        ) : (
          <div className="group-empty-state" style={{ flex: 1 }}>
            <div className="empty-state-icon"><MessageSquare size={22} /></div>
            <strong>项目「{activeProject.name}」还没有需求群聊</strong>
            <p className="muted" style={{ maxWidth: 420, textAlign: 'center', margin: 0 }}>
              点击下方按钮发起一个需求群，选一条流程模版并挂上你的本地 BOTS，自动在隔离 Worktree 里接力编码与审阅。
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-ink" onClick={() => onLaunchGroup(activeProject.uid)}>
                <Plus size={13} /> 发起首个需求群
              </button>
              <button type="button" className="btn" onClick={handleCreateFreeWorktree}>
                <Terminal size={13} /> 先开自由 Worktree 终端
              </button>
            </div>
          </div>
        )}
      </div>

      {projModalOpen && renderProjectModal()}
    </div>
  );
}
