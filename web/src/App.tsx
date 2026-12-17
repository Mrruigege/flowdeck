import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Bot,
  Clock,
  Cloud,
  CloudDownload,
  FolderGit2,
  Home,
  Laptop,
  Layers,
  LogOut,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Sun,
  Workflow,
} from 'lucide-react';
import { fetchAPI, fetchAt, LOCAL_API_BASE, setActiveConnection } from './api';
import { AgentChatView } from './components/AgentChatView';
import { AutomationsView } from './components/AutomationsView';
import { BotsCenterView } from './components/BotsCenterView';
import { CommandPalette } from './components/CommandPalette';
import { HomeOverview, type PersonalNavTab } from './components/HomeOverview';
import { LaunchGroupModal } from './components/LaunchGroupModal';
import { McpCenterView } from './components/McpCenterView';
import { MemoriesCenterView } from './components/MemoriesCenterView';
import { PipelinesView } from './components/PipelinesView';
import { ProjectsWorkspaceView } from './components/ProjectsWorkspaceView';
import { SkillsCenterView } from './components/SkillsCenterView';
import { TeamAdminView } from './components/TeamAdminView';
import { TeamAssetPullView } from './components/TeamAssetPullView';
import { TeamLoginView } from './components/TeamLoginView';
import { UsageMonitorView } from './components/UsageMonitorView';
import type {
  AnalyticsOverview,
  AuthUser,
  BotAgent,
  ChatSession,
  LocalTool,
  MemoryItem,
  Project,
  Requirement,
  TeamConnectionState,
  WorkflowRun,
  WorkflowTemplate,
} from './types';

type SpaceMode = 'personal' | 'team';

const TEAM_SESSION_KEY = 'flowdeck.teamSession';
const TEAM_URL_KEY = 'flowdeck.teamServerUrl';

function resolveInitialTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem('flowdeck.theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return 'dark';
}

function resolveInitialCollapsed(): boolean {
  try {
    return localStorage.getItem('flowdeck.sidebarCollapsed') === '1';
  } catch {
    return false;
  }
}

function loadSavedTeamSession(): TeamConnectionState | null {
  try {
    const raw = localStorage.getItem(TEAM_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TeamConnectionState;
    if (parsed?.serverUrl && parsed?.token && parsed?.user?.uid) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function loadLastTeamUrl(): string {
  try {
    return localStorage.getItem(TEAM_URL_KEY) || 'http://127.0.0.1:18421';
  } catch {
    return 'http://127.0.0.1:18421';
  }
}

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => resolveInitialTheme());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => resolveInitialCollapsed());
  const [spaceMode, setSpaceMode] = useState<SpaceMode>('personal');
  const [teamConn, setTeamConn] = useState<TeamConnectionState | null>(() => loadSavedTeamSession());
  const [lastTeamUrl, setLastTeamUrl] = useState<string>(() => loadLastTeamUrl());
  const [activeTab, setActiveTab] = useState<PersonalNavTab>('overview');

  // Deep-link states
  const [focusProjectUid, setFocusProjectUid] = useState<string | null>(null);
  const [focusReqUid, setFocusReqUid] = useState<string | null>(null);
  const [focusAssigneeUid, setFocusAssigneeUid] = useState<string | null>(null);
  const [focusAssigneeSignal, setFocusAssigneeSignal] = useState<number>(0);
  const [focusChatUid, setFocusChatUid] = useState<string | null>(null);
  const [focusChatSignal, setFocusChatSignal] = useState<number>(0);
  const [createProjectSignal, setCreateProjectSignal] = useState<number>(0);
  const [cmdkOpen, setCmdkOpen] = useState<boolean>(false);

  // Active space backend metadata
  const [coreMode, setCoreMode] = useState<string>('local');
  const [dbDriver, setDbDriver] = useState<string>('sqlite');
  const [onlineRunners, setOnlineRunners] = useState<number>(0);

  // Core workspace data (strictly isolated to the currently active space!)
  const [projects, setProjects] = useState<Project[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [bots, setBots] = useState<BotAgent[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [tools, setTools] = useState<LocalTool[]>([]);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [chatSessions, setChatSessions] = useState<ChatSession[]>([]);
  const [chatSessionCount, setChatSessionCount] = useState<number>(0);
  const [automationCount, setAutomationCount] = useState<number>(0);
  const [analytics, setAnalytics] = useState<AnalyticsOverview | null>(null);
  const [teamUsers, setTeamUsers] = useState<AuthUser[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Launch Requirement Group Modal
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [launchDefaultProjUid, setLaunchDefaultProjUid] = useState<string | undefined>(undefined);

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
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const clearWorkspaceState = useCallback(() => {
    setProjects([]);
    setRequirements([]);
    setBots([]);
    setTemplates([]);
    setRuns([]);
    setMemories([]);
    setChatSessions([]);
    setChatSessionCount(0);
    setAutomationCount(0);
    setAnalytics(null);
    setTeamUsers([]);
    setFocusProjectUid(null);
    setFocusReqUid(null);
    setFocusAssigneeUid(null);
    setFocusChatUid(null);
    setError(null);
  }, []);

  const bootedRef = useRef(false);
  const lastRefreshRef = useRef(0);

  const isTeamAuthed = spaceMode === 'team' && Boolean(teamConn?.token && teamConn?.serverUrl);
  const canWriteTeamAssets =
    spaceMode === 'personal' ||
    teamConn?.user?.role === 'ADMIN' ||
    teamConn?.user?.role === 'MAINTAINER';
  const activeScope = spaceMode === 'team' ? 'TEAM' : 'PERSONAL';
  const spaceKey = spaceMode === 'team' ? `team:${teamConn?.serverUrl || 'unauth'}` : 'personal:local';

  // Fast silent refresh of active space tables (<10ms locally; skips slow CLI PATH probe)
  const refreshWorkspaceData = useCallback(async () => {
    if (spaceMode === 'team' && !teamConn) return;
    lastRefreshRef.current = Date.now();
    try {
      const [prjs, reqs, bt, tpls, rns, mems, chats, autos, usageData, users] = await Promise.all([
        fetchAPI<Project[]>('/api/v1/projects'),
        fetchAPI<Requirement[]>('/api/v1/requirements'),
        fetchAPI<BotAgent[]>('/api/v1/bots'),
        fetchAPI<WorkflowTemplate[]>('/api/v1/templates'),
        fetchAPI<WorkflowRun[]>('/api/v1/runs'),
        fetchAPI<MemoryItem[]>('/api/v1/memories'),
        fetchAPI<ChatSession[]>('/api/v1/chat/sessions').catch(() => []),
        fetchAPI<unknown[]>('/api/v1/autopilots').catch(() => []),
        fetchAPI<AnalyticsOverview>('/api/v1/analytics/overview?days=7').catch(() => null),
        spaceMode === 'team' ? fetchAPI<AuthUser[]>('/api/v1/users').catch(() => []) : Promise.resolve([]),
      ]);
      setProjects(prjs);
      setRequirements(reqs);
      setBots(bt);
      setTemplates(tpls);
      setRuns(rns);
      setMemories(mems);
      setChatSessions(chats);
      setChatSessionCount(chats.length);
      setAutomationCount(autos.length);
      setAnalytics(usageData);
      setTeamUsers(users);
    } catch {
      // keep existing UI state on transient background refresh error
    }
  }, [spaceMode, teamConn]);

  const handleTeamLogout = useCallback(() => {
    try {
      localStorage.removeItem(TEAM_SESSION_KEY);
    } catch {
      // ignore
    }
    setTeamConn(null);
    clearWorkspaceState();
    setActiveTab('overview');
  }, [clearWorkspaceState]);

  const loadAll = useCallback(async () => {
    setError(null);
    if (spaceMode === 'team') {
      if (!teamConn) {
        setCoreMode('server');
        setDbDriver('mysql');
        return;
      }
      setActiveConnection(teamConn.serverUrl, teamConn.token);
      try {
        const health = await fetchAPI<{ mode: string; dbDriver?: string; onlineRunners?: number }>('/api/v1/health');
        setCoreMode(health.mode || 'server');
        setDbDriver(health.dbDriver || 'mysql');
        setOnlineRunners(health.onlineRunners || 0);

        // Verify token validity and keep role up-to-date
        const me = await fetchAPI<AuthUser>('/api/v1/auth/me');
        if (me?.uid && (me.role !== teamConn.user.role || me.displayName !== teamConn.user.displayName)) {
          const updatedConn: TeamConnectionState = { ...teamConn, user: me };
          setTeamConn(updatedConn);
          try {
            localStorage.setItem(TEAM_SESSION_KEY, JSON.stringify(updatedConn));
          } catch {
            // ignore
          }
        }
        await refreshWorkspaceData();
        bootedRef.current = true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : '无法连接团队服务端';
        if (msg.toLowerCase().includes('authentication') || msg.includes('401')) {
          handleTeamLogout();
          return;
        }
        setError(`团队服务端连接失败 (${teamConn.serverUrl})：${msg}`);
      }
      return;
    }

    // Personal Local Space (127.0.0.1:18420 + SQLite)
    setActiveConnection(LOCAL_API_BASE, '');
    try {
      const health = await fetchAPI<{ mode: string; dbDriver?: string; onlineRunners?: number }>('/api/v1/health');
      setCoreMode(health.mode || 'local');
      setDbDriver(health.dbDriver || 'sqlite');
      setOnlineRunners(health.onlineRunners || 0);

      const [caps] = await Promise.all([
        fetchAPI<{ tools: LocalTool[]; ollamaModels?: string[] }>('/api/v1/capabilities/local'),
        refreshWorkspaceData(),
      ]);
      setTools(caps.tools || []);
      setOllamaModels(caps.ollamaModels || []);
      bootedRef.current = true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法连接本地 flowdeck-core');
    }
  }, [spaceMode, teamConn, refreshWorkspaceData, handleTeamLogout]);

  // Boot & re-load cleanly whenever switching spaces or logging into Team Space
  useEffect(() => {
    let cancelled = false;
    clearWorkspaceState();
    bootedRef.current = false;

    if (spaceMode === 'team' && !teamConn) {
      setCoreMode('server');
      setDbDriver('mysql');
      return;
    }

    const boot = async () => {
      if (spaceMode === 'personal') {
        for (let attempt = 0; attempt < 8; attempt++) {
          if (cancelled) return;
          try {
            await fetchAt<{ mode: string }>(LOCAL_API_BASE, '', '/api/v1/health');
            break;
          } catch {
            if (attempt < 7) await new Promise((r) => setTimeout(r, 350));
          }
        }
      }
      if (!cancelled) await loadAll();
    };
    void boot();
    return () => {
      cancelled = true;
    };
  }, [spaceMode, teamConn?.serverUrl, teamConn?.token]);

  // Auto-refresh active space data on tab switch so writes by AI Agents appear immediately
  useEffect(() => {
    if (!bootedRef.current) return;
    void refreshWorkspaceData();
  }, [activeTab, refreshWorkspaceData]);

  // Silently refresh when the desktop window regains focus (debounced to 1.5s)
  useEffect(() => {
    const onFocus = () => {
      if (!bootedRef.current) return;
      if (Date.now() - lastRefreshRef.current < 1500) return;
      void refreshWorkspaceData();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshWorkspaceData]);

  const handleSwitchSpace = (next: SpaceMode) => {
    if (next === spaceMode) return;
    setSpaceMode(next);
    if (next === 'personal' && (activeTab === 'team_pull' || activeTab === 'team_admin')) {
      setActiveTab('overview');
    }
  };

  const handleTeamLoggedIn = (conn: TeamConnectionState) => {
    try {
      localStorage.setItem(TEAM_SESSION_KEY, JSON.stringify(conn));
      localStorage.setItem(TEAM_URL_KEY, conn.serverUrl);
    } catch {
      // ignore
    }
    setLastTeamUrl(conn.serverUrl);
    setTeamConn(conn);
    setSpaceMode('team');
    setActiveTab('overview');
  };

  const openLaunchModal = (projectUid?: string) => {
    setLaunchDefaultProjUid(projectUid || projects[0]?.uid);
    setLaunchModalOpen(true);
  };

  const openProjectDetail = (projectUid: string, reqUid?: string) => {
    setFocusProjectUid(projectUid || projects[0]?.uid || null);
    setFocusReqUid(reqUid || null);
    setFocusAssigneeUid(null);
    setActiveTab('projects');
  };

  const openMemberFilter = (assigneeUid: string) => {
    setFocusAssigneeUid(assigneeUid);
    setFocusAssigneeSignal((n) => n + 1);
    setActiveTab('projects');
  };

  const openAddProject = () => {
    setFocusProjectUid(null);
    setActiveTab('projects');
    setCreateProjectSignal((n) => n + 1);
  };

  const openChatSession = (sessionUid: string) => {
    setFocusChatUid(sessionUid);
    setFocusChatSignal((n) => n + 1);
    setActiveTab('chat');
  };

  const isTeam = spaceMode === 'team';

  const navGroups: Array<{
    title: string;
    items: Array<{
      key: PersonalNavTab;
      label: string;
      icon: React.ComponentType<{ size?: number | string }>;
      count?: number;
    }>;
  }> = [
    {
      title: isTeam ? '团队工作台' : '工作台',
      items: [
        { key: 'overview', label: isTeam ? '团队概览' : '个人概览', icon: Home },
        { key: 'projects', label: isTeam ? '团队项目' : '我的项目', icon: FolderGit2, count: projects.length },
        { key: 'chat', label: 'Agent 对话', icon: MessageSquare, count: chatSessionCount },
        { key: 'automations', label: '定时任务', icon: Clock, count: automationCount },
        { key: 'usage', label: '用量监控', icon: BarChart3 },
      ],
    },
    {
      title: '编排与员工',
      items: [
        { key: 'bots', label: isTeam ? '团队 BOTS' : '我的 BOTS', icon: Bot, count: bots.length },
        { key: 'pipelines', label: '流程模版', icon: Workflow, count: templates.length },
      ],
    },
    {
      title: '能力装备',
      items: [
        { key: 'mcp', label: 'MCP 中心', icon: Plug },
        { key: 'skills', label: 'SKILLS', icon: Sparkles },
        { key: 'memories', label: '规范记忆', icon: BookOpen, count: memories.length },
      ],
    },
    ...(isTeam
      ? [
          {
            title: '联动与管理',
            items: [
              { key: 'team_pull' as PersonalNavTab, label: '下载到本地', icon: CloudDownload },
              { key: 'team_admin' as PersonalNavTab, label: '团队管理', icon: Shield },
            ],
          },
        ]
      : []),
  ];

  const showTeamLogin = isTeam && !isTeamAuthed;

  return (
    <div className="ide-root">
      {error && (
        <div className="alert-strip" role="alert">
          <span>{error}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-xs" onClick={loadAll}>
              重试
            </button>
            {isTeam && (
              <button type="button" className="btn btn-xs" onClick={handleTeamLogout}>
                重新登录
              </button>
            )}
          </div>
        </div>
      )}

      <div className="ide-body">
        {/* Clean Sidebar with Top Personal / Team Space Switcher */}
        <aside
          className={`app-sidebar personal-sidebar ${isTeam ? 'is-team' : ''} ${sidebarCollapsed ? 'is-collapsed' : ''}`}
          aria-label="空间导航"
        >
          <div className="app-sidebar-head">
            <div className="app-brand-group" onClick={() => setActiveTab('overview')} title="FlowDeck">
              <div className="rail-brand" style={{ marginBottom: 0 }}>
                <Layers size={15} />
              </div>
              {!sidebarCollapsed && (
                <div className="app-brand-text">
                  <strong>FlowDeck</strong>
                  <span className={`pill ${isTeam ? 'is-violet' : ''}`} style={{ fontSize: 10, padding: '0 6px' }}>
                    {isTeam ? '团队空间' : '个人空间'}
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

          {/* Space Switcher: Strictly Isolates Personal (SQLite) vs Team (MySQL) */}
          {!sidebarCollapsed ? (
            <div className="space-switcher" role="tablist" aria-label="切换个人空间与团队空间">
              <button
                type="button"
                className={`space-switch-btn ${!isTeam ? 'active' : ''}`}
                onClick={() => handleSwitchSpace('personal')}
                title="切换到个人本地空间（SQLite + 本机引擎）"
              >
                <Laptop size={12} /> 个人空间
              </button>
              <button
                type="button"
                className={`space-switch-btn is-team ${isTeam ? 'active' : ''}`}
                onClick={() => handleSwitchSpace('team')}
                title="切换到团队协作空间（MySQL + 云端资源）"
              >
                <Cloud size={12} /> 团队空间
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={`space-switch-mini ${isTeam ? 'is-team' : ''}`}
              title={isTeam ? '当前：团队空间（点击切回个人空间）' : '当前：个人空间（点击进入团队空间）'}
              onClick={() => handleSwitchSpace(isTeam ? 'personal' : 'team')}
            >
              {isTeam ? <Cloud size={14} /> : <Laptop size={14} />}
            </button>
          )}

          {/* Logged-in Team Identity Pill */}
          {!sidebarCollapsed && isTeamAuthed && teamConn && (
            <div className="team-user-pill">
              <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <strong>{teamConn.user.displayName || teamConn.user.username}</strong>
                <span className="muted mono" style={{ marginLeft: 5, fontSize: 10 }}>
                  {teamConn.user.role}
                </span>
              </div>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 20, height: 20 }}
                title="退出团队登录"
                onClick={handleTeamLogout}
              >
                <LogOut size={11} />
              </button>
            </div>
          )}

          <nav className="app-sidebar-scroll" style={{ paddingTop: 8 }}>
            {!sidebarCollapsed && !showTeamLogin && (
              <button
                type="button"
                className="sidebar-cmdk-btn"
                onClick={() => setCmdkOpen(true)}
                title="快速跳转与搜索 (⌘K)"
              >
                <Search size={12} />
                <span>快速跳转...</span>
                <kbd className="cmdk-kbd">⌘K</kbd>
              </button>
            )}
            {!showTeamLogin &&
              navGroups.map((group, gIdx) => (
                <div key={group.title} className={`nav-section ${sidebarCollapsed ? 'is-collapsed' : ''}`}>
                  {!sidebarCollapsed ? (
                    <div className="nav-section-head">
                      <span>{group.title}</span>
                    </div>
                  ) : (
                    gIdx > 0 && <div className="sidebar-mini-sep" />
                  )}
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        className={`nav-item ${active ? 'active' : ''}`}
                        title={item.label}
                        onClick={() => {
                          if (item.key === 'projects' && activeTab === 'projects') {
                            setFocusProjectUid(null);
                          }
                          setActiveTab(item.key);
                        }}
                      >
                        <Icon size={15} />
                        {!sidebarCollapsed && <span>{item.label}</span>}
                        {!sidebarCollapsed && item.count !== undefined && (
                          <span className="nav-count">{item.count}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
          </nav>

          {/* Footer: Accurate DB Driver (SQLite vs MySQL) + Theme + Refresh */}
          <div className="app-sidebar-foot">
            <div className="sidebar-util-row" style={{ justifyContent: sidebarCollapsed ? 'center' : 'space-between' }}>
              {!sidebarCollapsed && (
                <span className="muted mono" style={{ fontSize: 11, paddingLeft: 4 }}>
                  {isTeam ? `Team · ${dbDriver.toUpperCase()}` : `Local · ${dbDriver.toUpperCase()}`}
                </span>
              )}
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  className="icon-btn"
                  title={theme === 'dark' ? '切换浅色外观' : '切换暗黑外观'}
                  onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                >
                  {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
                </button>
                <button type="button" className="icon-btn" title="刷新" onClick={loadAll}>
                  <RefreshCw size={14} />
                </button>
              </div>
            </div>
          </div>
        </aside>

        {/* Main Content Surface */}
        <main className="app-main-surface">
          {showTeamLogin ? (
            <TeamLoginView
              initialServerUrl={lastTeamUrl}
              onLoggedIn={handleTeamLoggedIn}
              onBackPersonal={() => handleSwitchSpace('personal')}
            />
          ) : (
            <>
              {activeTab === 'overview' && (
                <HomeOverview
                  key={spaceKey}
                  spaceMode={spaceMode}
                  onlineRunners={onlineRunners}
                  dbDriver={dbDriver}
                  teamUsers={teamUsers}
                  currentUser={teamConn?.user || null}
                  projects={projects}
                  requirements={requirements}
                  runs={runs}
                  chatSessions={chatSessions}
                  automationCount={automationCount}
                  analytics={analytics}
                  bots={bots}
                  templates={templates}
                  memories={memories}
                  tools={tools}
                  onNavigate={setActiveTab}
                  onOpenProject={openProjectDetail}
                  onFilterByMember={openMemberFilter}
                  onOpenChatSession={openChatSession}
                  onLaunchGroup={openLaunchModal}
                  onAddProject={openAddProject}
                  onOpenCmdK={() => setCmdkOpen(true)}
                />
              )}

              {activeTab === 'chat' && (
                <AgentChatView
                  key={spaceKey}
                  theme={theme}
                  coreMode={coreMode}
                  bots={bots}
                  projects={projects}
                  focusSessionUid={focusChatUid}
                  focusSignal={focusChatSignal}
                  onSessionsCountChange={setChatSessionCount}
                  onWorkspaceDataChanged={refreshWorkspaceData}
                />
              )}

              {activeTab === 'automations' && (
                <AutomationsView
                  key={spaceKey}
                  bots={bots}
                  projects={projects}
                  onDataChanged={loadAll}
                />
              )}

              {activeTab === 'usage' && <UsageMonitorView key={spaceKey} spaceMode={spaceMode} />}

              {activeTab === 'projects' && (
                <ProjectsWorkspaceView
                  key={spaceKey}
                  theme={theme}
                  coreMode={coreMode}
                  teamUsers={teamUsers}
                  currentUser={teamConn?.user || null}
                  projects={projects}
                  requirements={requirements}
                  runs={runs}
                  templates={templates}
                  bots={bots}
                  initialProjectUid={focusProjectUid}
                  initialReqUid={focusReqUid}
                  initialAssigneeUid={focusAssigneeUid}
                  assigneeSignal={focusAssigneeSignal}
                  openCreateModalSignal={createProjectSignal}
                  onLaunchGroup={openLaunchModal}
                  onRefreshGlobal={loadAll}
                />
              )}

              {activeTab === 'bots' && (
                <BotsCenterView
                  key={spaceKey}
                  bots={bots}
                  tools={tools}
                  ollamaModels={ollamaModels}
                  onDataChanged={loadAll}
                />
              )}

              {activeTab === 'pipelines' && (
                <PipelinesView
                  key={spaceKey}
                  activeScope={activeScope}
                  templates={templates}
                  bots={bots}
                  canWrite={canWriteTeamAssets}
                  onChanged={loadAll}
                />
              )}

              {activeTab === 'mcp' && (
                <McpCenterView key={spaceKey} canWrite={canWriteTeamAssets} onDataChanged={loadAll} />
              )}

              {activeTab === 'skills' && (
                <SkillsCenterView
                  key={spaceKey}
                  bots={bots}
                  canWrite={canWriteTeamAssets}
                  onDataChanged={loadAll}
                />
              )}

              {activeTab === 'memories' && (
                <MemoriesCenterView
                  key={spaceKey}
                  memories={memories}
                  projects={projects}
                  onDataChanged={loadAll}
                />
              )}

              {activeTab === 'team_pull' && isTeamAuthed && teamConn && (
                <TeamAssetPullView
                  key={spaceKey}
                  teamServerUrl={teamConn.serverUrl}
                  teamToken={teamConn.token}
                  bots={bots}
                  templates={templates}
                  memories={memories}
                />
              )}

              {activeTab === 'team_admin' && isTeamAuthed && teamConn && (
                <TeamAdminView
                  key={spaceKey}
                  serverUrl={teamConn.serverUrl}
                  dbDriver={dbDriver}
                  currentUser={teamConn.user}
                  onLogout={handleTeamLogout}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Bottom 26px Clean Space-Aware Status Bar */}
      <footer className="ide-statusbar">
        <div className="status-group">
          <span className="status-chip">
            {isTeam
              ? `FlowDeck · 团队空间 (${dbDriver.toUpperCase()})`
              : `FlowDeck · 个人本地空间 (${dbDriver.toUpperCase()})`}
          </span>
          {isTeam && teamConn && (
            <span className="status-chip mono" title={teamConn.serverUrl}>
              {teamConn.serverUrl}
            </span>
          )}
          {!showTeamLogin && (
            <span className="status-chip clickable mono" onClick={() => setCmdkOpen(true)} title="打开全局快速跳转面板">
              ⌘K 快速跳转
            </span>
          )}
        </div>
        <div className="status-group mono">
          {isTeam ? (
            <span className="status-chip clickable" onClick={() => setActiveTab('team_admin')}>
              <span className={`dot ${onlineRunners > 0 ? 'is-done' : ''}`} style={{ width: 6, height: 6 }} />
              Runners: {onlineRunners}
            </span>
          ) : (
            <>
              {tools
                .filter((t) => t.available && (t.category === 'cli_agent' || t.category === 'local_llm' || t.command === 'git'))
                .map((t) => (
                  <span key={t.id || t.command} className="status-chip" title={t.path || t.name}>
                    <span className="dot is-done" style={{ width: 6, height: 6 }} />
                    {t.command}
                  </span>
                ))}
              <span
                className="status-chip clickable"
                onClick={() => setActiveTab('bots')}
                title="查看全部已支持的本机 Coding Agent 引擎"
              >
                {tools.filter((t) => t.category === 'cli_agent').length || 25} Engines
              </span>
            </>
          )}
          <span className="status-chip clickable" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? 'Dark' : 'Light'}
          </span>
        </div>
      </footer>

      {/* Global Cmd+K Quick Jump Command Palette */}
      {!showTeamLogin && (
        <CommandPalette
          open={cmdkOpen}
          onClose={() => setCmdkOpen(false)}
          theme={theme}
          projects={projects}
          requirements={requirements}
          chatSessions={chatSessions}
          bots={bots}
          templates={templates}
          onNavigate={setActiveTab}
          onOpenProject={openProjectDetail}
          onOpenChatSession={openChatSession}
          onLaunchGroup={openLaunchModal}
          onAddProject={openAddProject}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        />
      )}

      {/* Launch Requirement Group Modal */}
      <LaunchGroupModal
        open={launchModalOpen}
        activeScope={activeScope}
        defaultProjectUid={launchDefaultProjUid}
        teamUsers={teamUsers}
        currentUser={teamConn?.user || null}
        projects={projects}
        templates={templates}
        bots={bots}
        onClose={() => setLaunchModalOpen(false)}
        onLaunched={(req) => {
          setFocusProjectUid(req.projectUid || projects[0]?.uid || null);
          setFocusReqUid(req.uid);
          setActiveTab('projects');
          loadAll();
        }}
      />
    </div>
  );
}
