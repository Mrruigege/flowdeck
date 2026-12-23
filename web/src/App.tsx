import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Bot,
  Clock,
  FolderGit2,
  Home,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  Workflow,
} from 'lucide-react';
import { fetchAPI } from './api';
import { AgentChatView } from './components/AgentChatView';
import { AutomationsView } from './components/AutomationsView';
import { BotsCenterView } from './components/BotsCenterView';
import { CommandPalette } from './components/CommandPalette';
import { ConfirmDialogHost } from './components/ConfirmDialog';
import { HomeOverview, type PersonalNavTab } from './components/HomeOverview';
import { LaunchGroupModal } from './components/LaunchGroupModal';
import { McpCenterView } from './components/McpCenterView';
import { MemoriesCenterView } from './components/MemoriesCenterView';
import { PipelinesView } from './components/PipelinesView';
import { ProjectsWorkspaceView } from './components/ProjectsWorkspaceView';
import { SkillsCenterView } from './components/SkillsCenterView';
import { UsageMonitorView } from './components/UsageMonitorView';
import type {
  AnalyticsOverview,
  BotAgent,
  ChatSession,
  LocalTool,
  MemoryItem,
  Project,
  Requirement,
  WorkflowRun,
  WorkflowTemplate,
} from './types';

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

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => resolveInitialTheme());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => resolveInitialCollapsed());
  const [activeTab, setActiveTab] = useState<PersonalNavTab>('overview');

  // Deep-link states
  const [focusProjectUid, setFocusProjectUid] = useState<string | null>(null);
  const [focusReqUid, setFocusReqUid] = useState<string | null>(null);
  const [focusChatUid, setFocusChatUid] = useState<string | null>(null);
  const [focusChatSignal, setFocusChatSignal] = useState<number>(0);
  const [createProjectSignal, setCreateProjectSignal] = useState<number>(0);
  const [cmdkOpen, setCmdkOpen] = useState<boolean>(false);

  // Core local workspace data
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
  const [error, setError] = useState<string | null>(null);

  // Launch Requirement Modal
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [launchDefaultProjUid, setLaunchDefaultProjUid] = useState<string | undefined>(undefined);
  const [launchProjectLocked, setLaunchProjectLocked] = useState(false);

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

  const bootedRef = useRef(false);
  const lastRefreshRef = useRef(0);

  // Fast silent refresh of local SQLite tables (<10ms; skips slow CLI PATH probe)
  const refreshWorkspaceData = useCallback(async () => {
    lastRefreshRef.current = Date.now();
    try {
      const [prjs, reqs, bt, tpls, rns, mems, chats, autos, usageData] = await Promise.all([
        fetchAPI<Project[]>('/api/v1/projects'),
        fetchAPI<Requirement[]>('/api/v1/requirements'),
        fetchAPI<BotAgent[]>('/api/v1/bots'),
        fetchAPI<WorkflowTemplate[]>('/api/v1/templates'),
        fetchAPI<WorkflowRun[]>('/api/v1/runs'),
        fetchAPI<MemoryItem[]>('/api/v1/memories'),
        fetchAPI<ChatSession[]>('/api/v1/chat/sessions').catch(() => []),
        fetchAPI<unknown[]>('/api/v1/autopilots').catch(() => []),
        fetchAPI<AnalyticsOverview>('/api/v1/analytics/overview?days=7').catch(() => null),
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
    } catch {
      // keep existing UI state on transient background refresh error
    }
  }, []);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      await fetchAPI<{ status: string }>('/api/v1/health');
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
  }, [refreshWorkspaceData]);

  // Boot cleanly on startup (waiting briefly for desktop sidecar readiness)
  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      for (let attempt = 0; attempt < 8; attempt++) {
        if (cancelled) return;
        try {
          await fetchAPI<{ status: string }>('/api/v1/health');
          break;
        } catch {
          if (attempt < 7) await new Promise((r) => setTimeout(r, 350));
        }
      }
      if (!cancelled) await loadAll();
    };
    void boot();
    return () => {
      cancelled = true;
    };
  }, [loadAll]);

  // Auto-refresh local data on tab switch so writes by AI Agents appear immediately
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

  const openLaunchModal = (projectUid?: string) => {
    setLaunchProjectLocked(Boolean(projectUid));
    setLaunchDefaultProjUid(projectUid || projects[0]?.uid);
    setLaunchModalOpen(true);
  };

  const openProjectDetail = (projectUid: string, reqUid?: string) => {
    setFocusProjectUid(projectUid || projects[0]?.uid || null);
    setFocusReqUid(reqUid || null);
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
      title: '工作台',
      items: [
        { key: 'overview', label: '工作台概览', icon: Home },
        { key: 'projects', label: '我的项目', icon: FolderGit2, count: projects.length },
        { key: 'chat', label: 'Agent 对话', icon: MessageSquare, count: chatSessionCount },
        { key: 'automations', label: '定时任务', icon: Clock, count: automationCount },
        { key: 'usage', label: '用量监控', icon: BarChart3 },
      ],
    },
    {
      title: '编排与员工',
      items: [
        { key: 'bots', label: '我的 BOTS', icon: Bot, count: bots.length },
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
  ];

  return (
    <div className="ide-root">
      {error && (
        <div className="alert-strip" role="alert">
          <span>{error}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-xs" onClick={loadAll}>
              重试
            </button>
          </div>
        </div>
      )}

      <div className="ide-body">
        <aside
          className={`app-sidebar personal-sidebar ${sidebarCollapsed ? 'is-collapsed' : ''}`}
          aria-label="主导航"
        >
          <div className="app-sidebar-head">
            <div className="app-brand-group" onClick={() => setActiveTab('overview')} title="FlowDeck">
              <img src="/icon.png" alt="FlowDeck" className="rail-brand-img" />
              {!sidebarCollapsed && (
                <div className="app-brand-text">
                  <strong>FlowDeck</strong>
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

          <nav className="app-sidebar-scroll" style={{ paddingTop: 8 }}>
            {!sidebarCollapsed && (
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
            {navGroups.map((group, gIdx) => (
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

          <div className="app-sidebar-foot">
            <div className="sidebar-util-row" style={{ justifyContent: sidebarCollapsed ? 'center' : 'space-between' }}>
              {!sidebarCollapsed ? (
                <>
                  <button
                    type="button"
                    className="sidebar-theme-btn"
                    title={theme === 'dark' ? '切换浅色外观' : '切换暗黑外观'}
                    onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                  >
                    {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
                    <span>{theme === 'dark' ? '浅色外观' : '暗黑外观'}</span>
                  </button>
                  <button type="button" className="icon-btn" title="刷新数据" onClick={loadAll}>
                    <RefreshCw size={14} />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title={theme === 'dark' ? '切换浅色外观' : '切换暗黑外观'}
                    onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                  >
                    {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
                  </button>
                  <button type="button" className="icon-btn" title="刷新数据" onClick={loadAll}>
                    <RefreshCw size={14} />
                  </button>
                </>
              )}
            </div>
          </div>
        </aside>

        {/* Main Content Surface */}
        <main className="app-main-surface">
          {activeTab === 'overview' && (
            <HomeOverview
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
              onOpenChatSession={openChatSession}
              onLaunchGroup={openLaunchModal}
              onAddProject={openAddProject}
              onOpenCmdK={() => setCmdkOpen(true)}
            />
          )}

          {activeTab === 'chat' && (
            <AgentChatView
              theme={theme}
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
              bots={bots}
              projects={projects}
              onDataChanged={loadAll}
            />
          )}

          {activeTab === 'usage' && <UsageMonitorView />}

          {activeTab === 'projects' && (
            <ProjectsWorkspaceView
              theme={theme}
              projects={projects}
              requirements={requirements}
              runs={runs}
              templates={templates}
              bots={bots}
              initialProjectUid={focusProjectUid}
              initialReqUid={focusReqUid}
              openCreateModalSignal={createProjectSignal}
              onLaunchGroup={openLaunchModal}
              onRefreshGlobal={loadAll}
            />
          )}

          {activeTab === 'bots' && (
            <BotsCenterView
              bots={bots}
              tools={tools}
              ollamaModels={ollamaModels}
              onDataChanged={loadAll}
            />
          )}

          {activeTab === 'pipelines' && (
            <PipelinesView
              templates={templates}
              bots={bots}
              onChanged={loadAll}
            />
          )}

          {activeTab === 'mcp' && (
            <McpCenterView onDataChanged={loadAll} />
          )}

          {activeTab === 'skills' && (
            <SkillsCenterView
              bots={bots}
              onDataChanged={loadAll}
            />
          )}

          {activeTab === 'memories' && (
            <MemoriesCenterView
              memories={memories}
              projects={projects}
              onDataChanged={loadAll}
            />
          )}
        </main>
      </div>

      {/* Bottom 26px Status Bar */}
      <footer className="ide-statusbar">
        <div className="status-group">
          <span className="status-chip">FlowDeck · 本地研发工作台 (SQLite)</span>
          <span className="status-chip clickable mono" onClick={() => setCmdkOpen(true)} title="打开全局快速跳转面板">
            ⌘K 快速跳转
          </span>
        </div>
        <div className="status-group mono">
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
          <span className="status-chip clickable" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? 'Dark' : 'Light'}
          </span>
        </div>
      </footer>

      {/* Global Cmd+K Quick Jump Command Palette */}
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

      {/* Create Requirement Modal */}
      <LaunchGroupModal
        open={launchModalOpen}
        defaultProjectUid={launchDefaultProjUid}
        projectLocked={launchProjectLocked}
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

      {/* Global In-App Confirmation Dialog */}
      <ConfirmDialogHost />
    </div>
  );
}
