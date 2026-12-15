import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Cloud,
  Database,
  FolderGit2,
  Home,
  Inbox,
  Laptop,
  Layers,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  Settings2,
  Sparkles,
  Sun,
  Workflow,
} from 'lucide-react';
import {
  fetchAPI,
  fetchAt,
  fetchLocalAPI,
  LOCAL_API_BASE,
  loadRemoteProfile,
  type RemoteProfile,
  saveRemoteProfile,
  setActiveConnection,
} from './api';
import { AiCapabilitiesHub, type CapabilitySubTab } from './components/AiCapabilitiesHub';
import { HomeOverview, type WorkspaceMode } from './components/HomeOverview';
import { InboxView } from './components/InboxView';
import { LaunchGroupModal } from './components/LaunchGroupModal';
import { LocalWorkbench } from './components/LocalWorkbench';
import { PipelinesView } from './components/PipelinesView';
import { ProjectsManageModal } from './components/ProjectsManageModal';
import { PullFromTeamModal, type PullTab } from './components/PullFromTeamModal';
import { RequirementGroupRoom } from './components/RequirementGroupRoom';
import { WorkspaceSettingsView } from './components/WorkspaceSettingsView';
import type {
  BotAgent,
  LocalTool,
  MemoryItem,
  Project,
  RemoteBridgeStatus,
  Requirement,
  RunnerNode,
  UserProfile,
  WorkflowRun,
  WorkflowTemplate,
} from './types';

type ActiveView =
  | 'home'
  | 'group_room'
  | 'local_worktree'
  | 'inbox'
  | 'pipelines'
  | 'capabilities'
  | 'settings';

function resolveInitialTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem('flowdeck.theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return 'dark';
}

function resolveInitialSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem('flowdeck.sidebarCollapsed') === '1';
  } catch {
    return false;
  }
}

function resolveInitialWorkspace(hasRemote: boolean): WorkspaceMode {
  try {
    const saved = localStorage.getItem('flowdeck.workspaceMode');
    if (saved === 'team' && hasRemote) return 'team';
    if (saved === 'personal') return 'personal';
  } catch {
    // ignore
  }
  return hasRemote ? 'team' : 'personal';
}

function reqStatusDot(status?: string): string {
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

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => resolveInitialTheme());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => resolveInitialSidebarCollapsed());
  const [remoteProfile, setRemoteProfile] = useState<RemoteProfile | null>(() => loadRemoteProfile());
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(() =>
    resolveInitialWorkspace(Boolean(loadRemoteProfile())),
  );
  const [spaceMenuOpen, setSpaceMenuOpen] = useState(false);

  const [activeView, setActiveView] = useState<ActiveView>('home');
  const [capSubTab, setCapSubTab] = useState<CapabilitySubTab>('bots');
  const [selectedReqUid, setSelectedReqUid] = useState<string | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [localSubTab, setLocalSubTab] = useState<'workspaces' | 'capabilities' | 'team_hub'>('workspaces');

  const [bridgeStatus, setBridgeStatus] = useState<RemoteBridgeStatus>({ connected: false });
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [coreMode, setCoreMode] = useState<string>('local');
  const [dbDriver, setDbDriver] = useState<string>('sqlite');
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [bots, setBots] = useState<BotAgent[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [runners, setRunners] = useState<RunnerNode[]>([]);
  const [tools, setTools] = useState<LocalTool[]>([]);
  const [unreadInbox, setUnreadInbox] = useState<number>(0);

  // Modals
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [launchDefaultProjUid, setLaunchDefaultProjUid] = useState<string | undefined>(undefined);
  const [projectsModalOpen, setProjectsModalOpen] = useState(false);
  const [pullModalOpen, setPullModalOpen] = useState(false);
  const [pullInitialTab, setPullInitialTab] = useState<PullTab>('templates');

  // Team Connect / Login Dialog
  const teamDialogRef = useRef<HTMLDialogElement | null>(null);
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const [teamUrl, setTeamUrl] = useState(() => remoteProfile?.serverUrl || 'http://127.0.0.1:18421');
  const [teamUsername, setTeamUsername] = useState(() => remoteProfile?.username || 'admin');
  const [teamPassword, setTeamPassword] = useState('flowdeck-admin');
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('flowdeck.theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem('flowdeck.sidebarCollapsed', sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem('flowdeck.workspaceMode', workspaceMode);
    } catch {
      // ignore
    }
  }, [workspaceMode]);

  useEffect(() => {
    if (!spaceMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSpaceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [spaceMenuOpen]);

  const loadInboxCount = async () => {
    try {
      const res = await fetchAPI<{ unreadCount: number }>('/api/v1/inbox/unread-count');
      setUnreadInbox(res.unreadCount || 0);
    } catch {
      // ignore
    }
  };

  const loadAll = async (
    targetMode: WorkspaceMode = workspaceMode,
    prof: RemoteProfile | null = remoteProfile,
  ) => {
    setError(null);
    setAuthRequired(false);

    // Strict space isolation:
    // - Team Space with remote profile -> talks directly to remote Team Server (MySQL)
    // - Personal Space -> always talks to local sidecar/origin (SQLite)
    if (targetMode === 'team' && prof) {
      setActiveConnection(prof.serverUrl, prof.token);
    } else if (prof && coreMode === 'server') {
      setActiveConnection(LOCAL_API_BASE, prof.token);
    } else {
      setActiveConnection(LOCAL_API_BASE, '');
    }

    try {
      const health = await fetchAPI<{ mode: string; dbDriver?: string }>('/api/v1/health');
      setCoreMode(health.mode);
      setDbDriver(health.dbDriver || 'sqlite');

      if (health.mode === 'server' && targetMode !== 'team') {
        setWorkspaceMode('team');
      }

      const [me, prjs, reqs, bt, tpls, rns, mems, rnrList, caps, ibx] = await Promise.all([
        fetchAPI<UserProfile>('/api/v1/auth/me'),
        fetchAPI<Project[]>('/api/v1/projects'),
        fetchAPI<Requirement[]>('/api/v1/requirements'),
        fetchAPI<BotAgent[]>('/api/v1/bots'),
        fetchAPI<WorkflowTemplate[]>('/api/v1/templates'),
        fetchAPI<WorkflowRun[]>('/api/v1/runs'),
        fetchAPI<MemoryItem[]>('/api/v1/memories'),
        fetchAPI<RunnerNode[]>('/api/v1/runners'),
        fetchAPI<{ tools: LocalTool[] }>('/api/v1/capabilities/local'),
        fetchAPI<{ unreadCount: number }>('/api/v1/inbox/unread-count'),
      ]);
      setCurrentUser(me);
      setProjects(prjs);
      setRequirements(reqs);
      setBots(bt);
      setTemplates(tpls);
      setRuns(rns);
      setMemories(mems);
      setRunners(rnrList);
      setTools(caps.tools || []);
      setUnreadInbox(ibx.unreadCount || 0);
      setSelectedReqUid((prev) => {
        if (prev && reqs.some((r) => r.uid === prev)) return prev;
        return reqs[0]?.uid || null;
      });

      fetchLocalAPI<RemoteBridgeStatus>('/api/v1/remote/status')
        .then((st) => setBridgeStatus(st))
        .catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : '无法连接 flowdeck-core';
      if (msg.toLowerCase().includes('authentication')) {
        setAuthRequired(true);
      } else {
        setError(msg);
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      for (let attempt = 0; attempt < 8; attempt++) {
        if (cancelled) return;
        try {
          const target = workspaceMode === 'team' && remoteProfile ? remoteProfile.serverUrl : LOCAL_API_BASE;
          const token = workspaceMode === 'team' && remoteProfile ? remoteProfile.token : '';
          await fetchAt<{ mode: string }>(target, token, '/api/v1/health');
          break;
        } catch {
          if (attempt < 7) await new Promise((r) => setTimeout(r, 350));
        }
      }
      if (!cancelled) await loadAll();
    };
    boot();
    return () => {
      cancelled = true;
    };
  }, []);

  const switchWorkspace = async (next: WorkspaceMode) => {
    setSpaceMenuOpen(false);
    if (next === 'team' && !remoteProfile && coreMode !== 'server') {
      // Prompt user to connect to Team MySQL server first
      teamDialogRef.current?.showModal();
      return;
    }
    setWorkspaceMode(next);
    if (next === 'team' && activeView === 'local_worktree') {
      setActiveView('home');
    }
    if (next === 'personal' && activeView === 'inbox') {
      setActiveView('home');
    }
    await loadAll(next, remoteProfile);
  };

  const handleConnectTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teamUsername.trim() || !teamPassword.trim() || connecting) return;
    setConnecting(true);
    setError(null);
    try {
      const cleanUrl = coreMode === 'server' ? LOCAL_API_BASE : teamUrl.trim().replace(/\/+$/, '');
      const authRes = await fetchAt<{ token: string; user: UserProfile }>(cleanUrl, '', '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: teamUsername.trim(), password: teamPassword }),
      });
      const prof: RemoteProfile = {
        serverUrl: cleanUrl || window.location.origin,
        token: authRes.token,
        username: authRes.user.username,
        role: authRes.user.role,
      };
      saveRemoteProfile(prof);
      setRemoteProfile(prof);

      // Personal Local Space and Team Cloud Space stay strictly decoupled:
      // we do NOT auto-merge team data into local SQLite. Users explicitly download
      // desired templates, bots, skills, or MCP tools via PullFromTeamModal.
      teamDialogRef.current?.close();
      setWorkspaceMode('team');
      setActiveView('home');
      await loadAll('team', prof);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录团队服务器失败');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnectTeam = async () => {
    saveRemoteProfile(null);
    setRemoteProfile(null);
    try {
      const st = await fetchLocalAPI<RemoteBridgeStatus>('/api/v1/remote/disconnect', { method: 'POST', body: '{}' });
      setBridgeStatus(st);
    } catch {
      setBridgeStatus({ connected: false });
    }
    setWorkspaceMode('personal');
    setActiveView('home');
    await loadAll('personal', null);
  };

  const isTeam = workspaceMode === 'team';
  const role = currentUser?.role || 'ADMIN';
  const isMaintainer = !isTeam || role === 'ADMIN' || role === 'MAINTAINER';

  // Filter projects & requirements cleanly by active space so Personal and Team NEVER mix
  const scopedProjects = useMemo(() => {
    if (isTeam) {
      const teamOnly = projects.filter((p) => p.scope === 'TEAM');
      return teamOnly.length > 0 ? teamOnly : projects;
    }
    const personalOnly = projects.filter((p) => p.scope === 'PERSONAL');
    return personalOnly.length > 0 ? personalOnly : projects;
  }, [projects, isTeam]);

  const scopedRequirements = useMemo(() => {
    if (isTeam) return requirements.filter((r) => r.scope === 'TEAM');
    const personalOnly = requirements.filter((r) => r.scope === 'PERSONAL');
    return personalOnly;
  }, [requirements, isTeam]);

  const projectGroups = useMemo(() => {
    const byProj = new Map<string, Requirement[]>();
    const orphans: Requirement[] = [];
    const projIds = new Set(scopedProjects.map((p) => p.uid));
    for (const r of scopedRequirements) {
      if (r.projectUid && projIds.has(r.projectUid)) {
        const list = byProj.get(r.projectUid) || [];
        list.push(r);
        byProj.set(r.projectUid, list);
      } else {
        orphans.push(r);
      }
    }
    return { byProj, orphans };
  }, [scopedProjects, scopedRequirements]);

  const selectedRequirement = useMemo(
    () =>
      scopedRequirements.find((r) => r.uid === selectedReqUid) ||
      requirements.find((r) => r.uid === selectedReqUid) ||
      scopedRequirements[0] ||
      null,
    [scopedRequirements, requirements, selectedReqUid],
  );

  const selectedProject = useMemo(
    () => projects.find((p) => p.uid === selectedRequirement?.projectUid) || null,
    [projects, selectedRequirement?.projectUid],
  );

  const openLaunchForProject = (projUid?: string) => {
    setLaunchDefaultProjUid(projUid || scopedProjects[0]?.uid);
    setLaunchModalOpen(true);
  };

  const openPullFromTeam = (initial: PullTab = 'templates') => {
    setPullInitialTab(initial);
    setPullModalOpen(true);
  };

  const activeScope: 'PERSONAL' | 'TEAM' = isTeam ? 'TEAM' : 'PERSONAL';
  const canPullToLocal = coreMode !== 'server';

  // Dedicated Login Gate when browsing a remote --mode=server directly without token
  if (authRequired) {
    return (
      <div className="ide-root" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <form className="panel-box" style={{ width: 'min(420px, calc(100vw - 24px))', padding: 22 }} onSubmit={handleConnectTeam}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="rail-brand" style={{ marginBottom: 0 }}>
              <Layers size={16} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>登录 FlowDeck 团队空间</h2>
              <div className="muted">登录后进入团队协作空间（MySQL）</div>
            </div>
          </div>
          {error && <div className="alert-strip">{error}</div>}
          <label className="field">
            <span>用户名（测试：admin / developer / viewer）</span>
            <input className="input" value={teamUsername} onChange={(e) => setTeamUsername(e.target.value)} required />
          </label>
          <label className="field">
            <span>密码（flowdeck-admin / flowdeck-dev / flowdeck-viewer）</span>
            <input className="input" type="password" value={teamPassword} onChange={(e) => setTeamPassword(e.target.value)} required />
          </label>
          <button type="submit" className="btn btn-ink" disabled={connecting}>
            {connecting ? '登录中...' : '登录团队空间'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="ide-root">
      {error && (
        <div className="alert-strip" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-xs" onClick={() => loadAll()}>重试</button>
        </div>
      )}

      <div className="ide-body">
        {/* Clean, Collapsible, Space-Isolated Sidebar (5 core items, zero admin clutter) */}
        <aside className={`app-sidebar ${sidebarCollapsed ? 'is-collapsed' : ''}`} aria-label="主导航栏">
          {/* Top First-Class Workspace Switcher (Personal Local vs Team MySQL) */}
          <div className="app-sidebar-head" ref={switcherRef}>
            {!sidebarCollapsed ? (
              <div className="ws-switcher-wrap">
                <button
                  type="button"
                  className={`ws-switcher-btn ${isTeam ? 'is-team' : 'is-personal'}`}
                  onClick={() => setSpaceMenuOpen((v) => !v)}
                  title="切换个人本地空间 / 团队协作空间"
                >
                  <span className={`ws-switcher-badge ${isTeam ? 'is-team' : 'is-personal'}`}>
                    {isTeam ? <Building2 size={14} /> : <Laptop size={14} />}
                  </span>
                  <span className="ws-switcher-label">
                    <strong>{isTeam ? '团队空间' : '个人空间'}</strong>
                    <span>
                      {isTeam
                        ? `${dbDriver.toUpperCase()} · ${remoteProfile?.username || currentUser?.username || 'team'}`
                        : `本机 ${dbDriver.toUpperCase()} · 私有离线`}
                    </span>
                  </span>
                  <ChevronsUpDown size={13} className="muted" />
                </button>

                {spaceMenuOpen && (
                  <div className="ws-switcher-popover">
                    <div className="ws-switcher-pop-title">切换工作空间（数据严格隔离）</div>

                    {coreMode !== 'server' && (
                      <button
                        type="button"
                        className={`ws-switcher-option ${!isTeam ? 'active' : ''}`}
                        onClick={() => switchWorkspace('personal')}
                      >
                        <span className="ws-switcher-badge is-personal"><Laptop size={14} /></span>
                        <span className="ws-switcher-opt-text">
                          <strong>个人本地空间</strong>
                          <span>本机 SQLite · 隔离 Worktree 与个人实验，离线可用</span>
                        </span>
                        {!isTeam && <Check size={14} color="var(--accent)" />}
                      </button>
                    )}

                    <button
                      type="button"
                      className={`ws-switcher-option ${isTeam ? 'active' : ''}`}
                      onClick={() => switchWorkspace('team')}
                    >
                      <span className="ws-switcher-badge is-team"><Building2 size={14} /></span>
                      <span className="ws-switcher-opt-text">
                        <strong>团队协作空间</strong>
                        <span>
                          {remoteProfile
                            ? `已连 ${remoteProfile.serverUrl} (${remoteProfile.username})`
                            : coreMode === 'server'
                              ? `团队服务端 (${dbDriver.toUpperCase()})`
                              : '点击连接团队 MySQL 服务端，共享项目与 AI 资产'}
                        </span>
                      </span>
                      {isTeam && <Check size={14} color="var(--green)" />}
                    </button>

                    {coreMode !== 'server' && (
                      <div className="ws-switcher-pop-foot">
                        <button
                          type="button"
                          className="btn btn-xs"
                          style={{ width: '100%' }}
                          onClick={() => {
                            setSpaceMenuOpen(false);
                            teamDialogRef.current?.showModal();
                          }}
                        >
                          <Cloud size={11} /> {remoteProfile ? '切换团队服务器地址 / 账号' : '配置团队 MySQL 服务端'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                className={`ws-switcher-badge ${isTeam ? 'is-team' : 'is-personal'}`}
                style={{ border: 0, cursor: 'pointer' }}
                title={isTeam ? '当前：团队空间（点击切回个人空间）' : '当前：个人空间（点击进入团队空间）'}
                onClick={() => switchWorkspace(isTeam ? 'personal' : 'team')}
              >
                {isTeam ? <Building2 size={15} /> : <Laptop size={15} />}
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              title={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
              onClick={() => setSidebarCollapsed((c) => !c)}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
          </div>

          {/* Primary Single Action CTA */}
          <div className="app-sidebar-cta">
            <button
              type="button"
              className="btn btn-ink app-launch-btn"
              title="拉群发起新需求（多 Agent 协同）"
              onClick={() => openLaunchForProject(selectedProject?.uid || scopedProjects[0]?.uid)}
            >
              <Plus size={14} />
              {!sidebarCollapsed && <span>拉群发起需求</span>}
            </button>
          </div>

          {/* Scrollable 3-Tier Navigation Body */}
          <div className="app-sidebar-scroll">
            {/* Tier 1: Core Daily Work (Home + Worktree/Inbox) */}
            <div className={`nav-section ${sidebarCollapsed ? 'is-collapsed' : ''}`}>
              <button
                type="button"
                className={`nav-item ${activeView === 'home' ? 'active' : ''}`}
                title="工作台概览"
                onClick={() => setActiveView('home')}
              >
                <Home size={15} />
                {!sidebarCollapsed && <span>{isTeam ? '团队概览' : '个人概览'}</span>}
              </button>

              {!isTeam && coreMode !== 'server' && (
                <button
                  type="button"
                  className={`nav-item ${activeView === 'local_worktree' ? 'active' : ''}`}
                  title="本地自由 Worktree & PTY 终端"
                  onClick={() => setActiveView('local_worktree')}
                >
                  <Laptop size={15} />
                  {!sidebarCollapsed && <span>本地 Worktree</span>}
                </button>
              )}

              {isTeam && (
                <button
                  type="button"
                  className={`nav-item ${activeView === 'inbox' ? 'active' : ''}`}
                  title="待审批与收件箱"
                  onClick={() => setActiveView('inbox')}
                >
                  <Inbox size={15} />
                  {!sidebarCollapsed && <span>待办收件箱</span>}
                  {unreadInbox > 0 && (
                    <span className="nav-badge">{unreadInbox > 99 ? '99+' : unreadInbox}</span>
                  )}
                </button>
              )}
            </div>

            {/* Tier 2: Projects -> Requirement Group Chats (strictly filtered by active space) */}
            {!sidebarCollapsed ? (
              <div className="nav-section">
                <div className="nav-section-head">
                  <span>{isTeam ? '团队项目' : '我的项目'} ({scopedProjects.length})</span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 22, height: 22 }}
                    title="管理项目与代码仓库"
                    onClick={() => setProjectsModalOpen(true)}
                  >
                    <Settings2 size={12} />
                  </button>
                </div>

                {scopedProjects.map((proj) => {
                  const list = projectGroups.byProj.get(proj.uid) || [];
                  const isClosed = Boolean(collapsedProjects[proj.uid]);
                  return (
                    <div key={proj.uid} className="proj-tree-group">
                      <div className="proj-tree-row">
                        <button
                          type="button"
                          className="proj-tree-toggle"
                          onClick={() =>
                            setCollapsedProjects((prev) => ({ ...prev, [proj.uid]: !prev[proj.uid] }))
                          }
                        >
                          {isClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          <FolderGit2 size={13} />
                          <span className="proj-tree-name">{proj.name}</span>
                          <span className="muted mono" style={{ fontSize: 10.5 }}>{list.length}</span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn proj-tree-add"
                          title={`在「${proj.name}」下拉群发起新需求`}
                          onClick={() => openLaunchForProject(proj.uid)}
                        >
                          <Plus size={12} />
                        </button>
                      </div>

                      {!isClosed && (
                        <div className="proj-req-list">
                          {list.length === 0 ? (
                            <button
                              type="button"
                              className="proj-req-empty"
                              onClick={() => openLaunchForProject(proj.uid)}
                            >
                              + 发起需求群聊
                            </button>
                          ) : (
                            list.map((r) => {
                              const active = activeView === 'group_room' && selectedRequirement?.uid === r.uid;
                              return (
                                <button
                                  key={r.uid}
                                  type="button"
                                  className={`proj-req-item ${active ? 'active' : ''}`}
                                  onClick={() => {
                                    setSelectedReqUid(r.uid);
                                    setActiveView('group_room');
                                  }}
                                >
                                  <span className={`req-dot ${reqStatusDot(r.status)}`} />
                                  <span className="proj-req-title">{r.title}</span>
                                  <span className="muted mono" style={{ fontSize: 10 }}>{r.code}</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {projectGroups.orphans.length > 0 && (
                  <div className="proj-tree-group">
                    <div className="nav-section-head" style={{ marginTop: 4 }}>
                      <span>未归类需求 ({projectGroups.orphans.length})</span>
                    </div>
                    <div className="proj-req-list">
                      {projectGroups.orphans.map((r) => {
                        const active = activeView === 'group_room' && selectedRequirement?.uid === r.uid;
                        return (
                          <button
                            key={r.uid}
                            type="button"
                            className={`proj-req-item ${active ? 'active' : ''}`}
                            onClick={() => {
                              setSelectedReqUid(r.uid);
                              setActiveView('group_room');
                            }}
                          >
                            <span className={`req-dot ${reqStatusDot(r.status)}`} />
                            <span className="proj-req-title">{r.title}</span>
                            <span className="muted mono" style={{ fontSize: 10 }}>{r.code}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="nav-section is-collapsed">
                <button
                  type="button"
                  className={`nav-item ${activeView === 'group_room' ? 'active' : ''}`}
                  title="项目与需求群聊"
                  onClick={() => setActiveView(selectedRequirement ? 'group_room' : 'home')}
                >
                  <FolderGit2 size={15} />
                </button>
              </div>
            )}

            {/* Tier 3: AI Orchestration & Capabilities (Collapsed from 5 menus into 2 clean items!) */}
            <div className={`nav-section ${sidebarCollapsed ? 'is-collapsed' : ''}`}>
              {!sidebarCollapsed && (
                <div className="nav-section-head">
                  <span>{isTeam ? '团队 AI 资产' : '我的 AI 装备'}</span>
                </div>
              )}
              <button
                type="button"
                className={`nav-item ${activeView === 'pipelines' ? 'active' : ''}`}
                title="流程模板编排（串联机器人与卡点）"
                onClick={() => setActiveView('pipelines')}
              >
                <Workflow size={15} />
                {!sidebarCollapsed && <span>流程模板</span>}
                {!sidebarCollapsed && <span className="nav-count">{templates.length}</span>}
              </button>
              <button
                type="button"
                className={`nav-item ${activeView === 'capabilities' ? 'active' : ''}`}
                title="AI 能力装配（机器人 · Skills · MCP · 记忆）"
                onClick={() => setActiveView('capabilities')}
              >
                <Sparkles size={15} />
                {!sidebarCollapsed && <span>AI 能力装配</span>}
                {!sidebarCollapsed && <span className="nav-count">{bots.length}</span>}
              </button>
            </div>
          </div>

          {/* Bottom Low-Frequency Settings & Theme */}
          <div className="app-sidebar-foot">
            <button
              type="button"
              className={`nav-item ${activeView === 'settings' ? 'active' : ''}`}
              title={isTeam ? '团队设置与运维治理' : '个人设置与团队连接'}
              onClick={() => setActiveView('settings')}
            >
              <Settings size={15} />
              {!sidebarCollapsed && <span>{isTeam ? '团队设置与治理' : '空间设置'}</span>}
            </button>

            <div className="sidebar-util-row">
              <button
                type="button"
                className="icon-btn"
                title={theme === 'dark' ? '切换浅色主题' : '切换暗黑主题'}
                onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              >
                {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              </button>
              <button type="button" className="icon-btn" title="刷新当前空间数据" onClick={() => loadAll()}>
                <RefreshCw size={14} />
              </button>
            </div>
          </div>
        </aside>

        {/* Main Workspace Surface */}
        <main className="app-main-surface">
          {activeView === 'home' && (
            <HomeOverview
              workspaceMode={workspaceMode}
              dbDriver={dbDriver}
              coreMode={coreMode}
              remoteConnected={Boolean(remoteProfile)}
              remoteServerUrl={remoteProfile?.serverUrl}
              projects={scopedProjects}
              requirements={scopedRequirements}
              runs={runs}
              templates={templates}
              bots={bots}
              onOpenRequirement={(reqUid) => {
                setSelectedReqUid(reqUid);
                setActiveView('group_room');
              }}
              onLaunchGroup={(projUid) => openLaunchForProject(projUid)}
              onOpenLocalWorktree={() => setActiveView('local_worktree')}
              onOpenPipelines={() => setActiveView('pipelines')}
              onOpenCapabilities={(sub) => {
                if (sub) setCapSubTab(sub);
                setActiveView('capabilities');
              }}
              onManageProjects={() => setProjectsModalOpen(true)}
              onConnectTeam={() => teamDialogRef.current?.showModal()}
              onPullFromTeam={canPullToLocal ? () => openPullFromTeam('templates') : undefined}
            />
          )}

          {activeView === 'group_room' && (
            selectedRequirement ? (
              <RequirementGroupRoom
                theme={theme}
                coreMode={coreMode}
                requirement={selectedRequirement}
                project={selectedProject}
                runs={runs}
                templates={templates}
                bots={bots}
                onRefreshGlobal={() => loadAll()}
              />
            ) : (
              <div className="group-empty-state" style={{ flex: 1 }}>
                <strong>当前空间还没有需求群聊</strong>
                <button
                  type="button"
                  className="btn btn-ink"
                  onClick={() => openLaunchForProject(scopedProjects[0]?.uid)}
                >
                  <Plus size={14} /> 拉群发起第一个需求
                </button>
              </div>
            )
          )}

          {activeView === 'local_worktree' && (
            <LocalWorkbench
              theme={theme}
              activeSubTab={localSubTab}
              remoteProfile={remoteProfile}
              bots={bots}
              teamTasks={requirements.filter((r) => r.scope === 'TEAM')}
              onSwitchToConsole={() => switchWorkspace('team')}
              onOpenTeamConnect={() => teamDialogRef.current?.showModal()}
              onGlobalRefresh={() => loadAll()}
              onChangeSubTab={setLocalSubTab}
            />
          )}

          {activeView === 'inbox' && (
            <InboxView
              canWrite={role !== 'VIEWER'}
              onOpenRun={(runUid) => {
                const foundRun = runs.find((r) => r.uid === runUid);
                if (foundRun) {
                  setSelectedReqUid(foundRun.requirementUid);
                  setActiveView('group_room');
                }
              }}
              onCountChanged={loadInboxCount}
            />
          )}

          {activeView === 'pipelines' && (
            <PipelinesView
              activeScope={activeScope}
              templates={templates}
              bots={bots}
              canWrite={isMaintainer}
              onChanged={() => loadAll()}
              onPullFromTeam={!isTeam && canPullToLocal ? () => openPullFromTeam('templates') : undefined}
              onDownloadToLocal={
                isTeam && canPullToLocal
                  ? async (tpl) => {
                      await fetchLocalAPI('/api/v1/local/import-from-team/template', {
                        method: 'POST',
                        body: JSON.stringify({
                          originUid: tpl.uid,
                          name: tpl.name,
                          description: tpl.description,
                          graphJson: tpl.graphJson,
                        }),
                      });
                    }
                  : undefined
              }
            />
          )}

          {activeView === 'capabilities' && (
            <AiCapabilitiesHub
              activeScope={activeScope}
              activeTab={capSubTab}
              onChangeTab={setCapSubTab}
              bots={bots}
              memories={memories}
              canWrite={isMaintainer}
              onDataChanged={() => loadAll()}
              onGoPipelines={() => setActiveView('pipelines')}
              onPullFromTeam={canPullToLocal ? (t) => openPullFromTeam(t) : undefined}
            />
          )}

          {activeView === 'settings' && (
            <WorkspaceSettingsView
              workspaceMode={workspaceMode}
              coreMode={coreMode}
              dbDriver={dbDriver}
              currentUser={currentUser}
              remoteProfile={remoteProfile}
              bridgeStatus={bridgeStatus}
              projects={scopedProjects}
              bots={bots}
              memories={memories}
              runners={runners}
              tools={tools}
              onOpenTeamConnect={() => teamDialogRef.current?.showModal()}
              onDisconnectTeam={handleDisconnectTeam}
              onRefreshGlobal={() => loadAll()}
              onRefreshInbox={loadInboxCount}
            />
          )}
        </main>
      </div>

      {/* Bottom 26px Clean Status Bar */}
      <footer className="ide-statusbar">
        <div className="status-group">
          <span
            className="status-chip clickable"
            onClick={() => switchWorkspace(isTeam ? 'personal' : 'team')}
            title="点击切换 个人本地空间 / 团队协作空间"
          >
            {isTeam ? <Building2 size={11} /> : <Laptop size={11} />}
            <span>{isTeam ? '团队空间' : '个人空间'}</span>
          </span>
          <span className="status-chip mono">
            <Database size={11} /> {dbDriver.toUpperCase()}
          </span>
          {bridgeStatus.connected && (
            <span className="status-chip" style={{ color: 'var(--green)' }}>
              <Radio size={11} /> Local Runner 在线
            </span>
          )}
        </div>

        <div className="status-group mono">
          {tools.map((t) => (
            <span key={t.command} className="status-chip" title={t.path || `${t.name} 未安装`}>
              <span className={`dot ${t.available ? 'is-done' : ''}`} style={{ width: 6, height: 6 }} />
              {t.command}
            </span>
          ))}
          <span className="status-chip clickable" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? 'Dark' : 'Light'}
          </span>
        </div>
      </footer>

      {/* Launch Requirement Group Modal */}
      <LaunchGroupModal
        open={launchModalOpen}
        activeScope={activeScope}
        defaultProjectUid={launchDefaultProjUid}
        projects={scopedProjects}
        templates={templates}
        bots={bots}
        onClose={() => setLaunchModalOpen(false)}
        onLaunched={(req) => {
          setSelectedReqUid(req.uid);
          setActiveView('group_room');
          loadAll();
        }}
      />

      {/* Download Team Templates / Bots (bind to Claude or Codex) / Skills / MCP into Local Space */}
      <PullFromTeamModal
        open={pullModalOpen}
        initialTab={pullInitialTab}
        remoteProfile={remoteProfile}
        onClose={() => setPullModalOpen(false)}
        onConnectTeam={() => teamDialogRef.current?.showModal()}
        onImported={() => {
          if (!isTeam) loadAll('personal', remoteProfile);
        }}
        onOpenLocalPipelines={() => {
          setWorkspaceMode('personal');
          setActiveView('pipelines');
          loadAll('personal', remoteProfile);
        }}
      />

      {/* Manage Projects Modal */}
      <ProjectsManageModal
        open={projectsModalOpen}
        defaultScope={isTeam ? 'TEAM' : 'PERSONAL'}
        projects={scopedProjects}
        canWrite={isMaintainer}
        onClose={() => setProjectsModalOpen(false)}
        onChanged={() => loadAll()}
      />

      {/* Connect Team MySQL Server Dialog */}
      <dialog
        ref={teamDialogRef}
        className="ide-dialog"
        onClick={(e) => e.target === teamDialogRef.current && teamDialogRef.current?.close()}
      >
        <form className="dialog-body" onSubmit={handleConnectTeam}>
          <h3>连接团队空间（MySQL 团队服务端）</h3>
          <p className="muted" style={{ margin: 0 }}>
            团队空间与个人本地空间完全独立：你可以在团队空间直接用云端资源创建并运行团队需求，也可以随时把团队的流程模板、Bot 配置（可绑定到本机 Claude / Codex）、Skills 和 MCP 下载到本地独立开发。
          </p>
          <p className="muted mono" style={{ margin: 0, fontSize: 11 }}>
            测试账号：admin / flowdeck-admin · developer / flowdeck-dev · viewer / flowdeck-viewer
          </p>
          {coreMode !== 'server' && (
            <label className="field">
              <span>团队 Server 地址</span>
              <input className="input mono" value={teamUrl} onChange={(e) => setTeamUrl(e.target.value)} required />
            </label>
          )}
          <div className="field-row">
            <label className="field">
              <span>用户名</span>
              <input className="input" value={teamUsername} onChange={(e) => setTeamUsername(e.target.value)} required />
            </label>
            <label className="field">
              <span>密码</span>
              <input className="input" type="password" value={teamPassword} onChange={(e) => setTeamPassword(e.target.value)} required />
            </label>
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => teamDialogRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink" disabled={connecting}>
              {connecting ? '连接中...' : '登录并进入团队空间'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
