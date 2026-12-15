import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Bot,
  FolderGit2,
  Home,
  Layers,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  RefreshCw,
  Sparkles,
  Sun,
  Workflow,
} from 'lucide-react';
import { fetchAPI, fetchAt, LOCAL_API_BASE, setActiveConnection } from './api';
import { BotsCenterView } from './components/BotsCenterView';
import { HomeOverview, type PersonalNavTab } from './components/HomeOverview';
import { LaunchGroupModal } from './components/LaunchGroupModal';
import { McpCenterView } from './components/McpCenterView';
import { MemoriesCenterView } from './components/MemoriesCenterView';
import { PipelinesView } from './components/PipelinesView';
import { ProjectsWorkspaceView } from './components/ProjectsWorkspaceView';
import { SkillsCenterView } from './components/SkillsCenterView';
import type {
  BotAgent,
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

  // Deep-link into a specific project / requirement inside "我的项目"
  const [focusProjectUid, setFocusProjectUid] = useState<string | null>(null);
  const [focusReqUid, setFocusReqUid] = useState<string | null>(null);
  const [createProjectSignal, setCreateProjectSignal] = useState<number>(0);

  // Core local data
  const [coreMode, setCoreMode] = useState<string>('local');
  const [projects, setProjects] = useState<Project[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [bots, setBots] = useState<BotAgent[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [tools, setTools] = useState<LocalTool[]>([]);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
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

  const loadAll = async () => {
    setError(null);
    setActiveConnection(LOCAL_API_BASE, '');
    try {
      const health = await fetchAPI<{ mode: string }>('/api/v1/health');
      setCoreMode(health.mode);

      const [prjs, reqs, bt, tpls, rns, mems, caps] = await Promise.all([
        fetchAPI<Project[]>('/api/v1/projects'),
        fetchAPI<Requirement[]>('/api/v1/requirements'),
        fetchAPI<BotAgent[]>('/api/v1/bots'),
        fetchAPI<WorkflowTemplate[]>('/api/v1/templates'),
        fetchAPI<WorkflowRun[]>('/api/v1/runs'),
        fetchAPI<MemoryItem[]>('/api/v1/memories'),
        fetchAPI<{ tools: LocalTool[]; ollamaModels?: string[] }>('/api/v1/capabilities/local'),
      ]);
      setProjects(prjs);
      setRequirements(reqs);
      setBots(bt);
      setTemplates(tpls);
      setRuns(rns);
      setMemories(mems);
      setTools(caps.tools || []);
      setOllamaModels(caps.ollamaModels || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法连接本地 flowdeck-core');
    }
  };

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      for (let attempt = 0; attempt < 8; attempt++) {
        if (cancelled) return;
        try {
          await fetchAt<{ mode: string }>(LOCAL_API_BASE, '', '/api/v1/health');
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

  const openLaunchModal = (projectUid?: string) => {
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
        { key: 'overview', label: '个人概览', icon: Home },
        { key: 'projects', label: '我的项目', icon: FolderGit2, count: projects.length },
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
          <button type="button" className="btn btn-xs" onClick={loadAll}>重试</button>
        </div>
      )}

      <div className="ide-body">
        {/* Clean, Focused 7-Item Personal Workspace Sidebar */}
        <aside className={`app-sidebar personal-sidebar ${sidebarCollapsed ? 'is-collapsed' : ''}`} aria-label="个人空间导航">
          <div className="app-sidebar-head">
            <div className="app-brand-group" onClick={() => setActiveTab('overview')} title="FlowDeck 个人空间">
              <div className="rail-brand" style={{ marginBottom: 0 }}>
                <Layers size={15} />
              </div>
              {!sidebarCollapsed && (
                <div className="app-brand-text">
                  <strong>FlowDeck</strong>
                  <span className="pill" style={{ fontSize: 10, padding: '0 6px' }}>个人空间</span>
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

          <nav className="app-sidebar-scroll" style={{ paddingTop: 10 }}>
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

          {/* Minimal Footer: Theme + Refresh */}
          <div className="app-sidebar-foot">
            <div className="sidebar-util-row" style={{ justifyContent: sidebarCollapsed ? 'center' : 'space-between' }}>
              {!sidebarCollapsed && (
                <span className="muted mono" style={{ fontSize: 11, paddingLeft: 4 }}>
                  Local · SQLite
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
          {activeTab === 'overview' && (
            <HomeOverview
              projects={projects}
              requirements={requirements}
              runs={runs}
              bots={bots}
              templates={templates}
              memories={memories}
              tools={tools}
              onNavigate={setActiveTab}
              onOpenProject={openProjectDetail}
              onLaunchGroup={openLaunchModal}
              onAddProject={openAddProject}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectsWorkspaceView
              theme={theme}
              coreMode={coreMode}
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
            <BotsCenterView bots={bots} tools={tools} ollamaModels={ollamaModels} onDataChanged={loadAll} />
          )}

          {activeTab === 'pipelines' && (
            <PipelinesView
              activeScope="PERSONAL"
              templates={templates}
              bots={bots}
              canWrite
              onChanged={loadAll}
            />
          )}

          {activeTab === 'mcp' && (
            <McpCenterView canWrite onDataChanged={loadAll} />
          )}

          {activeTab === 'skills' && (
            <SkillsCenterView bots={bots} canWrite onDataChanged={loadAll} />
          )}

          {activeTab === 'memories' && (
            <MemoriesCenterView memories={memories} projects={projects} onDataChanged={loadAll} />
          )}
        </main>
      </div>

      {/* Bottom 26px Clean Local Engine Status Bar */}
      <footer className="ide-statusbar">
        <div className="status-group">
          <span className="status-chip">FlowDeck · 个人本地空间</span>
        </div>
        <div className="status-group mono">
          {tools.filter((t) => t.category !== 'runtime' || t.command === 'git').map((t) => (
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
        activeScope="PERSONAL"
        defaultProjectUid={launchDefaultProjUid}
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
