import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  ChevronDown,
  ChevronRight,
  Cloud,
  Database,
  FolderGit2,
  Inbox,
  Laptop,
  Layers,
  Lock,
  LogOut,
  MessageSquare,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  Settings2,
  Sparkles,
  Sun,
  Users,
  Workflow,
  Zap,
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
import { AnalyticsView } from './components/AnalyticsView';
import { AutopilotsView } from './components/AutopilotsView';
import { InboxView } from './components/InboxView';
import { LaunchGroupModal } from './components/LaunchGroupModal';
import { LocalWorkbench } from './components/LocalWorkbench';
import { MarketplaceView } from './components/MarketplaceView';
import { McpCenterView } from './components/McpCenterView';
import { PipelinesView } from './components/PipelinesView';
import { ProjectsManageModal } from './components/ProjectsManageModal';
import { RequirementGroupRoom } from './components/RequirementGroupRoom';
import { SkillsCenterView } from './components/SkillsCenterView';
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
  | 'group_room'
  | 'local_worktree'
  | 'inbox'
  | 'skills'
  | 'mcp'
  | 'pipelines'
  | 'bots'
  | 'memories'
  | 'autopilots'
  | 'packs_channels'
  | 'members_analytics';

const ADMIN_ONLY_VIEWS: ReadonlySet<ActiveView> = new Set([
  'autopilots',
  'packs_channels',
  'members_analytics',
]);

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
  const [activeView, setActiveView] = useState<ActiveView>('group_room');
  const [selectedReqUid, setSelectedReqUid] = useState<string | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [localSubTab, setLocalSubTab] = useState<'workspaces' | 'capabilities' | 'team_hub'>('workspaces');

  const [remoteProfile, setRemoteProfile] = useState<RemoteProfile | null>(() => loadRemoteProfile());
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

  // Admin RBAC Users
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [roleMsg, setRoleMsg] = useState<string | null>(null);
  const [roleErr, setRoleErr] = useState<string | null>(null);

  // Modals
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [launchDefaultProjUid, setLaunchDefaultProjUid] = useState<string | undefined>(undefined);
  const [projectsModalOpen, setProjectsModalOpen] = useState(false);

  // Team Connect / Login Dialog
  const teamDialogRef = useRef<HTMLDialogElement | null>(null);
  const [teamUrl, setTeamUrl] = useState(() => remoteProfile?.serverUrl || 'http://127.0.0.1:18421');
  const [teamUsername, setTeamUsername] = useState(() => remoteProfile?.username || 'admin');
  const [teamPassword, setTeamPassword] = useState('flowdeck-admin');
  const [autoRegisterRunner, setAutoRegisterRunner] = useState(true);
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

  const loadInboxCount = async () => {
    try {
      const res = await fetchAPI<{ unreadCount: number }>('/api/v1/inbox/unread-count');
      setUnreadInbox(res.unreadCount || 0);
    } catch {
      // ignore
    }
  };

  const loadUsers = async () => {
    try {
      const list = await fetchAPI<UserProfile[]>('/api/v1/users');
      setUsers(list);
    } catch {
      setUsers([]);
    }
  };

  const loadAll = async (prof: RemoteProfile | null = remoteProfile) => {
    setError(null);
    setAuthRequired(false);

    // Unified rule: if connected to a remote Team Server (e.g. MySQL server), talk to it directly across the workspace.
    if (prof) {
      setActiveConnection(prof.serverUrl, prof.token);
    } else {
      setActiveConnection(LOCAL_API_BASE, '');
    }

    try {
      const health = await fetchAPI<{ mode: string; dbDriver?: string }>('/api/v1/health');
      setCoreMode(health.mode);
      setDbDriver(health.dbDriver || 'sqlite');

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
          const target = remoteProfile?.serverUrl || LOCAL_API_BASE;
          await fetchAt<{ mode: string }>(target, remoteProfile?.token || '', '/api/v1/health');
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

  useEffect(() => {
    if (activeView === 'members_analytics') {
      loadUsers();
    }
  }, [activeView]);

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

      if (coreMode !== 'server') {
        fetchLocalAPI('/api/v1/team/sync', {
          method: 'POST',
          body: JSON.stringify({ serverUrl: prof.serverUrl, token: prof.token }),
        }).catch(() => {});

        if (autoRegisterRunner) {
          fetchLocalAPI<RemoteBridgeStatus>('/api/v1/remote/connect', {
            method: 'POST',
            body: JSON.stringify({ serverUrl: prof.serverUrl, token: prof.token, tags: ['local', 'desktop'] }),
          })
            .then((st) => setBridgeStatus(st))
            .catch(() => {});
        }
      }

      teamDialogRef.current?.close();
      await loadAll(prof);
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
    await loadAll(null);
  };

  const handleChangeRole = async (userUid: string, nextRole: string) => {
    setRoleErr(null);
    setRoleMsg(null);
    try {
      await fetchAPI(`/api/v1/users/${userUid}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setRoleMsg('成员角色已更新');
      await loadUsers();
    } catch (e) {
      setRoleErr(e instanceof Error ? e.message : '更新角色失败');
    }
  };

  const role = currentUser?.role || 'ADMIN';
  const isAdmin = role === 'ADMIN';
  const isMaintainer = role === 'ADMIN' || role === 'MAINTAINER';
  const isLockedView = ADMIN_ONLY_VIEWS.has(activeView) && !isMaintainer;

  const projectGroups = useMemo(() => {
    const byProj = new Map<string, Requirement[]>();
    const orphans: Requirement[] = [];
    const projIds = new Set(projects.map((p) => p.uid));
    for (const r of requirements) {
      if (r.projectUid && projIds.has(r.projectUid)) {
        const list = byProj.get(r.projectUid) || [];
        list.push(r);
        byProj.set(r.projectUid, list);
      } else {
        orphans.push(r);
      }
    }
    return { byProj, orphans };
  }, [projects, requirements]);

  const selectedRequirement = useMemo(
    () => requirements.find((r) => r.uid === selectedReqUid) || requirements[0] || null,
    [requirements, selectedReqUid],
  );

  const selectedProject = useMemo(
    () => projects.find((p) => p.uid === selectedRequirement?.projectUid) || null,
    [projects, selectedRequirement?.projectUid],
  );

  const openLaunchForProject = (projUid?: string) => {
    setLaunchDefaultProjUid(projUid);
    setLaunchModalOpen(true);
  };

  // Dedicated Login Gate when browsing a remote --mode=server without token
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
              <div className="muted">所有团队成员可登录协同；管理员额外解锁治理中心</div>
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
            {connecting ? '登录中...' : '登录 FlowDeck'}
          </button>
        </form>
      </div>
    );
  }

  const navItems: Array<{ key: ActiveView; label: string; icon: React.ComponentType<{ size?: number | string }>; badge?: number; lock?: boolean }> = [
    { key: 'skills', label: 'Skills 技能集市', icon: Sparkles },
    { key: 'mcp', label: 'MCP 能力中心', icon: Plug },
    { key: 'pipelines', label: '流程模板编排', icon: Workflow, badge: templates.length },
    { key: 'bots', label: '混合机器人池', icon: Bot, badge: bots.length },
    { key: 'memories', label: '三层记忆库', icon: BookOpen, badge: memories.length },
    { key: 'autopilots', label: '自动化巡检', icon: Zap, lock: !isMaintainer },
    { key: 'packs_channels', label: 'Pack 与通知渠道', icon: Package, lock: !isMaintainer },
    { key: 'members_analytics', label: '成员 RBAC 与效能', icon: Activity, lock: !isMaintainer },
  ];

  return (
    <div className="ide-root">
      {error && (
        <div className="alert-strip" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-xs" onClick={() => loadAll()}>重试</button>
        </div>
      )}

      <div className="ide-body">
        {/* Collapsible Unified Navigation Sidebar */}
        <aside className={`app-sidebar ${sidebarCollapsed ? 'is-collapsed' : ''}`} aria-label="主导航栏">
          {/* Brand + Collapse Toggle */}
          <div className="app-sidebar-head">
            <div
              className="app-brand-group"
              onClick={() => setActiveView('group_room')}
              title="FlowDeck 多 Agent 研发工作台"
            >
              <div className="rail-brand" style={{ marginBottom: 0 }}>
                <Layers size={15} />
              </div>
              {!sidebarCollapsed && (
                <div className="app-brand-text">
                  <strong>FlowDeck</strong>
                  <span className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : ''}`} style={{ padding: '0 6px', fontSize: 10 }}>
                    <Database size={9} /> {dbDriver}
                  </span>
                </div>
              )}
            </div>
            <button
              type="button"
              className="icon-btn"
              title={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
              onClick={() => setSidebarCollapsed((c) => !c)}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
          </div>

          {/* Primary CTA: Launch Requirement Group Chat */}
          <div className="app-sidebar-cta">
            <button
              type="button"
              className="btn btn-ink app-launch-btn"
              title="拉群发起新需求（多 Agent 协同）"
              onClick={() => openLaunchForProject(selectedProject?.uid || projects[0]?.uid)}
            >
              <Plus size={14} />
              {!sidebarCollapsed && <span>拉群发起需求</span>}
            </button>
          </div>

          {/* Scrollable Nav Body */}
          <div className="app-sidebar-scroll">
            {/* Section 1: Projects -> Requirement Group Rooms */}
            {!sidebarCollapsed ? (
              <div className="nav-section">
                <div className="nav-section-head">
                  <span>项目空间 ({projects.length})</span>
                  <div style={{ display: 'flex', gap: 2 }}>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 22, height: 22 }}
                      title="管理项目与仓库"
                      onClick={() => setProjectsModalOpen(true)}
                    >
                      <Settings2 size={12} />
                    </button>
                  </div>
                </div>

                {projects.map((proj) => {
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
                              + 发起首个需求群聊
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
                      <span>其他需求 ({projectGroups.orphans.length})</span>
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
                  title="需求群聊室"
                  onClick={() => setActiveView('group_room')}
                >
                  <MessageSquare size={16} />
                </button>
                <button
                  type="button"
                  className="nav-item"
                  title="管理项目空间"
                  onClick={() => setProjectsModalOpen(true)}
                >
                  <FolderGit2 size={16} />
                </button>
              </div>
            )}

            {/* Section 2: Quick Collaboration */}
            <div className={`nav-section ${sidebarCollapsed ? 'is-collapsed' : ''}`}>
              {!sidebarCollapsed && <div className="nav-section-head"><span>工作区</span></div>}
              {coreMode !== 'server' && (
                <button
                  type="button"
                  className={`nav-item ${activeView === 'local_worktree' ? 'active' : ''}`}
                  title="本地自由 Worktree & PTY 终端"
                  onClick={() => setActiveView('local_worktree')}
                >
                  <Laptop size={15} />
                  {!sidebarCollapsed && <span>本地自由 Worktree</span>}
                </button>
              )}
              <button
                type="button"
                className={`nav-item ${activeView === 'inbox' ? 'active' : ''}`}
                title="统一收件箱"
                onClick={() => setActiveView('inbox')}
              >
                <Inbox size={15} />
                {!sidebarCollapsed && <span>统一收件箱</span>}
                {unreadInbox > 0 && (
                  <span className="nav-badge">{unreadInbox > 99 ? '99+' : unreadInbox}</span>
                )}
              </button>
            </div>

            {/* Section 3: Capabilities & Governance */}
            <div className={`nav-section ${sidebarCollapsed ? 'is-collapsed' : ''}`}>
              {!sidebarCollapsed && (
                <div className="nav-section-head">
                  <span>能力中心与治理{isMaintainer ? '' : ' (只读)'}</span>
                </div>
              )}
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`nav-item ${activeView === item.key ? 'active' : ''}`}
                    title={item.label}
                    onClick={() => setActiveView(item.key)}
                  >
                    <Icon size={15} />
                    {!sidebarCollapsed && <span>{item.label}</span>}
                    {!sidebarCollapsed && item.lock && <Lock size={11} className="muted" style={{ marginLeft: 'auto' }} />}
                    {!sidebarCollapsed && !item.lock && item.badge !== undefined && (
                      <span className="nav-count">{item.badge}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sidebar Footer: Team MySQL Server Connection + Theme/Refresh */}
          <div className="app-sidebar-foot">
            {!sidebarCollapsed ? (
              <div className={`server-status-card ${dbDriver === 'mysql' ? 'is-mysql' : ''}`}>
                <div className="server-status-row">
                  <Cloud size={13} />
                  <span style={{ fontWeight: 600, fontSize: 12, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {remoteProfile
                      ? `已连团队 · ${remoteProfile.username}`
                      : dbDriver === 'mysql'
                        ? 'MySQL 团队服务端'
                        : '本机内置 SQLite'}
                  </span>
                  <span className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : ''}`} style={{ fontSize: 10 }}>
                    {dbDriver}
                  </span>
                </div>
                <div className="server-status-actions">
                  {remoteProfile ? (
                    <>
                      <button type="button" className="btn btn-xs" style={{ flex: 1 }} onClick={() => teamDialogRef.current?.showModal()}>
                        切换服务器
                      </button>
                      <button type="button" className="btn btn-xs" title="断开团队连接" onClick={handleDisconnectTeam}>
                        <LogOut size={11} />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ink btn-xs"
                      style={{ width: '100%' }}
                      onClick={() => teamDialogRef.current?.showModal()}
                    >
                      <Cloud size={11} /> 连接团队 MySQL 服务端
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={`nav-item ${remoteProfile || dbDriver === 'mysql' ? 'active' : ''}`}
                title={remoteProfile ? `已连团队：${remoteProfile.serverUrl}` : '连接团队 MySQL 服务端'}
                onClick={() => teamDialogRef.current?.showModal()}
              >
                <Cloud size={15} />
              </button>
            )}

            <div className="sidebar-util-row">
              <button
                type="button"
                className="icon-btn"
                title={theme === 'dark' ? '切换浅色主题' : '切换暗黑主题'}
                onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              >
                {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              </button>
              <button type="button" className="icon-btn" title="刷新全部数据" onClick={() => loadAll()}>
                <RefreshCw size={14} />
              </button>
            </div>
          </div>
        </aside>

        {/* Main Workspace Surface */}
        <main className="app-main-surface">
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
                <div className="empty-state-icon">
                  <Users size={24} />
                </div>
                <strong style={{ fontSize: 15 }}>还没有需求群聊室</strong>
                <p className="muted" style={{ maxWidth: 440, textAlign: 'center', margin: 0 }}>
                  按 Project 组织需求，拉入云端与本地机器人共同完成方案设计、编码实现、自动单测与卡点审批。
                </p>
                <button
                  type="button"
                  className="btn btn-ink"
                  onClick={() => openLaunchForProject(projects[0]?.uid)}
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
              onSwitchToConsole={() => setActiveView('group_room')}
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

          {activeView === 'skills' && (
            <SkillsCenterView bots={bots} canWrite={isMaintainer} onDataChanged={() => loadAll()} />
          )}

          {activeView === 'mcp' && (
            <McpCenterView canWrite={isMaintainer} onDataChanged={() => loadAll()} />
          )}

          {activeView === 'pipelines' && (
            <PipelinesView templates={templates} bots={bots} canWrite={isMaintainer} onChanged={() => loadAll()} />
          )}

          {activeView === 'bots' && (
            <MarketplaceView section="bots" bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={() => loadAll()} />
          )}

          {activeView === 'memories' && (
            <MarketplaceView section="memories" bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={() => loadAll()} />
          )}

          {isLockedView ? (
            <div className="group-empty-state" style={{ flex: 1 }}>
              <Lock size={28} className="muted" />
              <strong>运维与权限区仅对 ADMIN / MAINTAINER 开放</strong>
              <span className="muted">当前登录角色为 <code className="mono">{role}</code>。</span>
            </div>
          ) : (
            <>
              {activeView === 'autopilots' && (
                <AutopilotsView bots={bots} projects={projects} canWrite={isMaintainer} onInboxChanged={loadInboxCount} />
              )}
              {activeView === 'packs_channels' && (
                <MarketplaceView section="packs_channels" bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={() => loadAll()} />
              )}
              {activeView === 'members_analytics' && (
                <div className="page-shell">
                  <div className="ws-topbar">
                    <div className="ws-topbar-left">
                      <Activity size={15} />
                      <h2 className="ws-title">成员 RBAC 权限 · 存储引擎 · 交付效能监控</h2>
                    </div>
                    <span className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : 'is-cyan'}`}>
                      <Database size={11} /> {dbDriver} · {coreMode}
                    </span>
                  </div>
                  <div className="page-scroll">
                    <div className="panel-box">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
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
                                    style={{ height: 28, padding: '0 26px 0 8px', fontSize: 11.5 }}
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
                    <AnalyticsView runners={runners} tools={tools} embedded />
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Bottom 26px Native IDE Status Bar */}
      <footer className="ide-statusbar">
        <div className="status-group">
          <span className="status-chip">
            <Database size={11} /> {dbDriver.toUpperCase()} ({coreMode})
          </span>
          {remoteProfile ? (
            <span className="status-chip clickable" onClick={() => teamDialogRef.current?.showModal()} title="点击切换或管理团队服务器">
              <Cloud size={11} /> {remoteProfile.serverUrl} ({remoteProfile.username} · {remoteProfile.role})
            </span>
          ) : (
            <span className="status-chip clickable" onClick={() => teamDialogRef.current?.showModal()}>
              <Cloud size={11} /> 未连接远程 MySQL 团队服务端（点击连接）
            </span>
          )}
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
        defaultProjectUid={launchDefaultProjUid}
        projects={projects}
        templates={templates}
        bots={bots}
        onClose={() => setLaunchModalOpen(false)}
        onLaunched={(req) => {
          setSelectedReqUid(req.uid);
          setActiveView('group_room');
          loadAll();
        }}
      />

      {/* Manage Projects Modal */}
      <ProjectsManageModal
        open={projectsModalOpen}
        projects={projects}
        canWrite={isMaintainer}
        onClose={() => setProjectsModalOpen(false)}
        onChanged={() => loadAll()}
      />

      {/* Connect Team Server Dialog */}
      <dialog
        ref={teamDialogRef}
        className="ide-dialog"
        onClick={(e) => e.target === teamDialogRef.current && teamDialogRef.current?.close()}
      >
        <form className="dialog-body" onSubmit={handleConnectTeam}>
          <h3>连接团队服务器（MySQL 团队空间）</h3>
          <p className="muted" style={{ margin: 0 }}>
            连接后，整个工作台的 Project、需求群聊、Skills、MCP 与流程模板将直连团队 MySQL 服务端，并自动把本机注册为 Local Runner。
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
          {coreMode !== 'server' && (
            <label className="checkbox-inline">
              <input type="checkbox" checked={autoRegisterRunner} onChange={(e) => setAutoRegisterRunner(e.target.checked)} />
              <span>同时将本机 Sidecar 注册为个人 Local Runner（供流程节点挂载本地机器人时执行）</span>
            </label>
          )}
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => teamDialogRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink" disabled={connecting}>
              {connecting ? '连接中...' : '登录并连接'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
