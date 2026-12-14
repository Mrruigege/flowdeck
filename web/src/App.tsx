import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Cloud,
  FolderGit2,
  FolderPlus,
  Inbox,
  Laptop,
  Layers,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Webhook,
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
import { ChatView } from './components/ChatView';
import { InboxView } from './components/InboxView';
import { MarketplaceView } from './components/MarketplaceView';
import { PipelinesView } from './components/PipelinesView';
import { WorktreeWorkbench } from './components/WorktreeWorkbench';
import type {
  BotAgent,
  LocalTool,
  MemoryItem,
  Project,
  RemoteBridgeStatus,
  Requirement,
  RunnerNode,
  Scope,
  Space,
  UserProfile,
  WorkflowRun,
  WorkflowTemplate,
} from './types';

type NavTab = 'workspaces' | 'chat' | 'pipelines' | 'autopilots' | 'inbox' | 'marketplace' | 'analytics';

function resolveInitialTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem('flowdeck.theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return 'dark';
}

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => resolveInitialTheme());
  const [navTab, setNavTab] = useState<NavTab>('workspaces');

  const [endpointMode, setEndpointMode] = useState<'local' | 'remote'>('local');
  const [remoteProfile, setRemoteProfile] = useState<RemoteProfile | null>(() => loadRemoteProfile());
  const [bridgeStatus, setBridgeStatus] = useState<RemoteBridgeStatus>({ connected: false });
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [coreMode, setCoreMode] = useState<string>('checking');
  const [error, setError] = useState<string | null>(null);

  // Core data
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [bots, setBots] = useState<BotAgent[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [runners, setRunners] = useState<RunnerNode[]>([]);
  const [tools, setTools] = useState<LocalTool[]>([]);
  const [unreadInbox, setUnreadInbox] = useState<number>(0);

  // Orca Sidebar Navigator state
  const [scopeFilter, setScopeFilter] = useState<'ALL' | Scope>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [selectedReqUid, setSelectedReqUid] = useState<string | null>(null);

  // Modals
  const newProjRef = useRef<HTMLDialogElement | null>(null);
  const [projName, setProjName] = useState('');
  const [projCode, setProjCode] = useState('');
  const [projScope, setProjScope] = useState<Scope>('TEAM');
  const [projRepoPath, setProjRepoPath] = useState('');
  const [projBaseBranch, setProjBaseBranch] = useState('main');
  const [projRules, setProjRules] = useState('');

  const newReqRef = useRef<HTMLDialogElement | null>(null);
  const [reqProjUid, setReqProjUid] = useState('');
  const [reqTitle, setReqTitle] = useState('');
  const [reqDesc, setReqDesc] = useState('');
  const [reqRepoPath, setReqRepoPath] = useState('');

  const remoteDialogRef = useRef<HTMLDialogElement | null>(null);
  const [teamUrl, setTeamUrl] = useState(() => remoteProfile?.serverUrl || 'http://127.0.0.1:18421');
  const [teamUsername, setTeamUsername] = useState(() => remoteProfile?.username || 'developer');
  const [teamPassword, setTeamPassword] = useState('flowdeck-dev');
  const [autoRegisterRunner, setAutoRegisterRunner] = useState(true);
  const [connectingRemote, setConnectingRemote] = useState(false);

  const webhookDialogRef = useRef<HTMLDialogElement | null>(null);
  const [simulatingWebhook, setSimulatingWebhook] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('flowdeck.theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const loadInboxCount = async () => {
    try {
      const res = await fetchAPI<{ unreadCount: number }>('/api/v1/inbox/unread-count');
      setUnreadInbox(res.unreadCount || 0);
    } catch {
      // ignore
    }
  };

  const loadAll = async (targetMode: 'local' | 'remote' = endpointMode, prof: RemoteProfile | null = remoteProfile) => {
    setError(null);
    if (targetMode === 'remote' && prof) {
      setActiveConnection(prof.serverUrl, prof.token);
    } else {
      setActiveConnection(LOCAL_API_BASE, '');
    }

    try {
      const [health, me, sp, prjs, reqs, bt, tpls, rns, mems, rnrList, caps, ibx] = await Promise.all([
        fetchAPI<{ mode: string }>('/api/v1/health'),
        fetchAPI<UserProfile>('/api/v1/auth/me'),
        fetchAPI<Space[]>('/api/v1/spaces'),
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
      setCoreMode(health.mode);
      setCurrentUser(me);
      setSpaces(sp);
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
      setError(e instanceof Error ? e.message : '无法连接 flowdeck-core，请先运行 make dev-core');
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
          if (attempt < 7) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
      }
      if (!cancelled) {
        await loadAll();
      }
    };
    boot();
    return () => {
      cancelled = true;
    };
  }, []);

  const latestRunByReq = useMemo(() => {
    const map = new Map<string, WorkflowRun>();
    for (const r of runs) {
      if (!map.has(r.requirementUid)) map.set(r.requirementUid, r);
    }
    return map;
  }, [runs]);

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => scopeFilter === 'ALL' || p.scope === scopeFilter);
  }, [projects, scopeFilter]);

  const filteredRequirements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requirements.filter((r) => {
      if (scopeFilter !== 'ALL' && r.scope !== scopeFilter) return false;
      if (!q) return true;
      return r.title.toLowerCase().includes(q) || r.code.toLowerCase().includes(q);
    });
  }, [requirements, scopeFilter, searchQuery]);

  const selectedRequirement = useMemo(
    () => requirements.find((r) => r.uid === selectedReqUid) || null,
    [requirements, selectedReqUid]
  );

  const selectedProject = useMemo(() => {
    if (!selectedRequirement?.projectUid) return null;
    return projects.find((p) => p.uid === selectedRequirement.projectUid) || null;
  }, [selectedRequirement, projects]);

  const selectedLatestRun = useMemo(() => {
    if (!selectedRequirement) return null;
    return latestRunByReq.get(selectedRequirement.uid) || null;
  }, [selectedRequirement, latestRunByReq]);

  const canWrite = !currentUser || currentUser.role !== 'VIEWER';

  const switchEndpoint = async (next: 'local' | 'remote') => {
    if (next === 'remote' && !remoteProfile) {
      remoteDialogRef.current?.showModal();
      return;
    }
    setEndpointMode(next);
    await loadAll(next, remoteProfile);
  };

  const handleConnectRemote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teamUrl.trim() || !teamUsername.trim() || !teamPassword.trim() || connectingRemote) return;
    setConnectingRemote(true);
    setError(null);
    try {
      const cleanUrl = teamUrl.trim().replace(/\/+$/, '');
      const authRes = await fetchAt<{ token: string; user: UserProfile }>(cleanUrl, '', '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: teamUsername.trim(), password: teamPassword }),
      });
      const prof: RemoteProfile = {
        serverUrl: cleanUrl,
        token: authRes.token,
        username: authRes.user.username,
        role: authRes.user.role,
      };
      saveRemoteProfile(prof);
      setRemoteProfile(prof);

      if (autoRegisterRunner) {
        try {
          const st = await fetchLocalAPI<RemoteBridgeStatus>('/api/v1/remote/connect', {
            method: 'POST',
            body: JSON.stringify({ serverUrl: cleanUrl, token: authRes.token, tags: ['local', 'desktop'] }),
          });
          setBridgeStatus(st);
        } catch {
          // ignore if local sidecar not present
        }
      }
      remoteDialogRef.current?.close();
      setEndpointMode('remote');
      await loadAll('remote', prof);
    } catch (err) {
      setError(err instanceof Error ? err.message : '连接团队服务器失败');
    } finally {
      setConnectingRemote(false);
    }
  };

  const handleDisconnectRemote = async () => {
    saveRemoteProfile(null);
    setRemoteProfile(null);
    try {
      const st = await fetchLocalAPI<RemoteBridgeStatus>('/api/v1/remote/disconnect', { method: 'POST', body: '{}' });
      setBridgeStatus(st);
    } catch {
      setBridgeStatus({ connected: false });
    }
    setEndpointMode('local');
    await loadAll('local', null);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projName.trim()) return;
    const sp = spaces.find((s) => s.scope === projScope);
    await fetchAPI('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify({
        spaceUid: sp?.uid || '',
        scope: projScope,
        name: projName.trim(),
        code: projCode.trim(),
        repoPath: projRepoPath.trim(),
        baseBranch: projBaseBranch.trim() || 'main',
        projectRules: projRules.trim(),
      }),
    });
    setProjName('');
    setProjCode('');
    setProjRepoPath('');
    setProjRules('');
    newProjRef.current?.close();
    await loadAll();
  };

  const openNewReqModal = (projectUid = '') => {
    setReqProjUid(projectUid || projects[0]?.uid || '');
    setReqTitle('');
    setReqDesc('');
    setReqRepoPath('');
    newReqRef.current?.showModal();
  };

  const handleCreateReq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqTitle.trim()) return;
    const proj = projects.find((p) => p.uid === reqProjUid);
    const created = await fetchAPI<Requirement>('/api/v1/requirements', {
      method: 'POST',
      body: JSON.stringify({
        projectUid: reqProjUid,
        spaceUid: proj?.spaceUid || '',
        title: reqTitle.trim(),
        description: reqDesc.trim(),
        repoPath: reqRepoPath.trim(),
        executionMode: proj?.scope === 'PERSONAL' ? 'LOCAL' : 'HYBRID',
      }),
    });
    newReqRef.current?.close();
    await loadAll();
    setSelectedReqUid(created.uid);
    setNavTab('workspaces');
  };

  const handleStartRun = async (reqUid: string, opts: { templateUid: string; repoPath: string; dryRun: boolean }) => {
    const created = await fetchAPI<WorkflowRun>(`/api/v1/requirements/${reqUid}/runs`, {
      method: 'POST',
      body: JSON.stringify(opts),
    });
    await loadAll();
    return created.uid;
  };

  const handlePromote = async (reqUid: string) => {
    const promoted = await fetchAPI<Requirement>(`/api/v1/requirements/${reqUid}/promote`, {
      method: 'POST',
      body: '{}',
    });
    await loadAll();
    setSelectedReqUid(promoted.uid);
  };

  const handleOpenRunFromInbox = (runUid: string) => {
    const targetRun = runs.find((r) => r.uid === runUid);
    if (targetRun) {
      setSelectedReqUid(targetRun.requirementUid);
    }
    setNavTab('workspaces');
  };

  const handleSimulateGitHubWebhook = async () => {
    if (simulatingWebhook) return;
    setSimulatingWebhook(true);
    try {
      const issueNum = Math.floor(100 + Math.random() * 899);
      const res = await fetchAPI<{ requirement?: Requirement }>('/api/v1/intake/webhooks/github', {
        method: 'POST',
        body: JSON.stringify({
          action: 'opened',
          repository: { full_name: 'flowdeck/demo-app' },
          issue: {
            number: issueNum,
            title: `GitHub Issue #${issueNum}: 优化并行分支门禁重试日志聚合`,
            body: '通过 GitHub Webhook 自动收口至团队项目，支持幂等去重与 Orca 分屏 Diff 审阅。',
            html_url: `https://github.com/flowdeck/demo-app/issues/${issueNum}`,
            user: { login: currentUser?.username || 'octocat' },
            labels: [{ name: 'high' }],
          },
        }),
      });
      webhookDialogRef.current?.close();
      await loadAll();
      if (res.requirement?.uid) {
        setSelectedReqUid(res.requirement.uid);
        setNavTab('workspaces');
      }
    } finally {
      setSimulatingWebhook(false);
    }
  };

  const statusDotClass = (status: string) => {
    if (status === 'RUNNING') return 'is-running';
    if (status === 'WAITING_REVIEW') return 'is-waiting';
    if (status === 'DONE') return 'is-done';
    if (status === 'FAILED') return 'is-failed';
    return '';
  };

  return (
    <div className="ide-root">
      {error && (
        <div className="alert-strip" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-xs" onClick={() => loadAll()}>
            重试连接
          </button>
        </div>
      )}

      <div className="ide-body">
        {/* Column 1: 50px Native Activity Rail */}
        <aside className="ide-rail" aria-label="主功能导航">
          <div className="rail-brand" title="FlowDeck — AI Workflow IDE" onClick={() => setNavTab('workspaces')}>
            <Layers size={16} />
          </div>

          <nav className="rail-nav">
            {([
              ['workspaces', '项目与 Worktree 工作台', FolderGit2, 0],
              ['chat', 'AI 对话工作台', MessageSquare, 0],
              ['pipelines', '可视化流程模板', Workflow, 0],
              ['autopilots', '自动化巡检 (Autopilot)', Zap, 0],
              ['inbox', '统一收件箱', Inbox, unreadInbox],
              ['marketplace', '能力集市 (Skills·MCP·Pack·渠道)', Sparkles, 0],
              ['analytics', '交付效能与 Runner 监控', Activity, 0],
            ] as const).map(([key, label, Icon, badge]) => (
              <button
                key={key}
                type="button"
                className={`rail-btn ${navTab === key ? 'active' : ''}`}
                title={label}
                aria-label={label}
                onClick={() => setNavTab(key)}
              >
                <Icon size={17} />
                {badge > 0 && <span className="rail-badge">{badge > 99 ? '99+' : badge}</span>}
              </button>
            ))}
          </nav>

          <div className="rail-footer">
            <button
              type="button"
              className="rail-btn"
              title="多源收口（Webhook & CLI）"
              onClick={() => webhookDialogRef.current?.showModal()}
            >
              <Webhook size={16} />
            </button>
            <button
              type="button"
              className={`rail-btn ${endpointMode === 'remote' ? 'active' : ''}`}
              title={remoteProfile ? `已连接团队：${remoteProfile.serverUrl}` : '登录并挂载团队远程服务器'}
              onClick={() => remoteDialogRef.current?.showModal()}
            >
              <Cloud size={16} />
            </button>
            <button
              type="button"
              className="rail-btn"
              title={theme === 'dark' ? '切换浅色外观' : '切换暗黑外观'}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button type="button" className="rail-btn" title="刷新全部数据" onClick={() => loadAll()}>
              <RefreshCw size={15} />
            </button>
          </div>
        </aside>

        {/* Column 2: Orca Project -> Worktree Tree Navigator (visible on Workspaces tab) */}
        {navTab === 'workspaces' && (
          <aside className="ide-sidebar" aria-label="项目与 Worktree 导航">
            <div className="sidebar-top">
              <div className="sidebar-title-row">
                <span className="sidebar-title">Workspaces ({filteredRequirements.length})</span>
                {canWrite && (
                  <div style={{ display: 'inline-flex', gap: 2 }}>
                    <button
                      type="button"
                      className="icon-btn"
                      title="新建研发项目"
                      onClick={() => newProjRef.current?.showModal()}
                    >
                      <FolderPlus size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="新建需求 / Worktree 会话"
                      onClick={() => openNewReqModal(selectedProject?.uid || '')}
                    >
                      <Plus size={15} />
                    </button>
                  </div>
                )}
              </div>

              <div className="sidebar-search">
                <Search size={12} />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索需求 / Worktree..."
                />
              </div>

              <div className="seg-control" role="tablist">
                {([
                  ['ALL', '全部'],
                  ['TEAM', '团队'],
                  ['PERSONAL', '个人'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`seg-btn ${scopeFilter === key ? 'active' : ''}`}
                    onClick={() => setScopeFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="sidebar-tree">
              {filteredProjects.map((proj) => {
                const projReqs = filteredRequirements.filter((r) => r.projectUid === proj.uid);
                const collapsed = Boolean(collapsedProjects[proj.uid]);
                return (
                  <div key={proj.uid}>
                    <div
                      className="tree-project-head"
                      onClick={() => setCollapsedProjects((prev) => ({ ...prev, [proj.uid]: !prev[proj.uid] }))}
                    >
                      {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {proj.name}
                      </span>
                      <span className="muted mono" style={{ fontSize: 10.5 }}>
                        {projReqs.length}
                      </span>
                      {canWrite && (
                        <span className="tree-project-actions">
                          <button
                            type="button"
                            className="icon-btn"
                            title={`在 ${proj.name} 下新建需求`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openNewReqModal(proj.uid);
                            }}
                          >
                            <Plus size={12} />
                          </button>
                        </span>
                      )}
                    </div>

                    {!collapsed && (
                      <div className="tree-items">
                        {projReqs.map((req) => {
                          const rn = latestRunByReq.get(req.uid);
                          return (
                            <button
                              key={req.uid}
                              type="button"
                              className={`tree-item ${selectedReqUid === req.uid ? 'active' : ''}`}
                              onClick={() => setSelectedReqUid(req.uid)}
                            >
                              <div className="tree-item-top">
                                <span className={`dot ${statusDotClass(req.status)}`} />
                                <span className="mono muted">{req.code}</span>
                                <span style={{ marginLeft: 'auto', fontSize: 10 }} className="muted">
                                  {req.status}
                                </span>
                              </div>
                              <div className="tree-item-title">{req.title}</div>
                              <div className="tree-item-meta mono">
                                <span>{rn?.branchName || req.executionMode}</span>
                              </div>
                            </button>
                          );
                        })}
                        {projReqs.length === 0 && (
                          <div className="muted" style={{ padding: '4px 8px', fontSize: 11 }}>
                            暂无需求会话
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Any unlinked requirements (e.g. from external webhooks before project binding) */}
              {(() => {
                const knownProj = new Set(filteredProjects.map((p) => p.uid));
                const unlinked = filteredRequirements.filter((r) => !r.projectUid || !knownProj.has(r.projectUid));
                if (unlinked.length === 0) return null;
                return (
                  <div>
                    <div className="tree-project-head">
                      <ChevronDown size={13} />
                      <span>未分组收口 ({unlinked.length})</span>
                    </div>
                    <div className="tree-items">
                      {unlinked.map((req) => (
                        <button
                          key={req.uid}
                          type="button"
                          className={`tree-item ${selectedReqUid === req.uid ? 'active' : ''}`}
                          onClick={() => setSelectedReqUid(req.uid)}
                        >
                          <div className="tree-item-top">
                            <span className={`dot ${statusDotClass(req.status)}`} />
                            <span className="mono muted">{req.code}</span>
                          </div>
                          <div className="tree-item-title">{req.title}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>
          </aside>
        )}

        {/* Column 3: Main Workbench Area */}
        <main className="ide-main">
          {navTab === 'workspaces' && (
            <WorktreeWorkbench
              requirement={selectedRequirement}
              project={selectedProject}
              latestRun={selectedLatestRun}
              templates={templates}
              canWrite={canWrite}
              onStartRun={handleStartRun}
              onPromote={handlePromote}
              onDataChanged={() => loadAll()}
            />
          )}
          {navTab === 'chat' && <ChatView bots={bots} projects={projects} canWrite={canWrite} />}
          {navTab === 'pipelines' && (
            <PipelinesView templates={templates} canWrite={canWrite} onChanged={() => loadAll()} />
          )}
          {navTab === 'autopilots' && (
            <AutopilotsView bots={bots} projects={projects} canWrite={canWrite} onInboxChanged={loadInboxCount} />
          )}
          {navTab === 'inbox' && (
            <InboxView canWrite={canWrite} onOpenRun={handleOpenRunFromInbox} onCountChanged={loadInboxCount} />
          )}
          {navTab === 'marketplace' && (
            <MarketplaceView bots={bots} memories={memories} canWrite={canWrite} onDataChanged={() => loadAll()} />
          )}
          {navTab === 'analytics' && <AnalyticsView runners={runners} tools={tools} />}
        </main>
      </div>

      {/* Bottom 26px Native IDE Status Bar */}
      <footer className="ide-statusbar">
        <div className="status-group">
          <span
            className="status-chip clickable"
            onClick={() => switchEndpoint(endpointMode === 'local' ? 'remote' : 'local')}
            title="点击切换本机核心 / 远程团队服务器"
          >
            {endpointMode === 'local' ? <Laptop size={12} /> : <Cloud size={12} />}
            <span>{endpointMode === 'local' ? `本机核心 (${coreMode})` : `团队远程 (${remoteProfile?.username})`}</span>
          </span>

          {bridgeStatus.connected && (
            <span className="status-chip" style={{ color: 'var(--green)' }}>
              <Radio size={11} /> Local Runner 在线
            </span>
          )}

          {currentUser && (
            <span className="status-chip">
              <ShieldCheck size={11} /> {currentUser.username} · {currentUser.role}
            </span>
          )}

          {remoteProfile && (
            <span className="status-chip clickable" onClick={handleDisconnectRemote}>
              <LogOut size={11} /> 断开团队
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
          <span>FlowDeck v0.4</span>
        </div>
      </footer>

      {/* New Project Dialog */}
      <dialog
        ref={newProjRef}
        className="ide-dialog"
        onClick={(e) => {
          if (e.target === newProjRef.current) newProjRef.current?.close();
        }}
      >
        <form className="dialog-body" onSubmit={handleCreateProject}>
          <h3>新建研发项目</h3>
          <div className="field-row">
            <label className="field">
              <span>项目名称</span>
              <input className="input" value={projName} onChange={(e) => setProjName(e.target.value)} placeholder="如：支付网关服务" required />
            </label>
            <label className="field">
              <span>项目标识 (code)</span>
              <input className="input mono" value={projCode} onChange={(e) => setProjCode(e.target.value)} placeholder="pay-gateway" />
            </label>
          </div>
          <div className="field-row">
            <label className="field">
              <span>空间归属</span>
              <select className="select" value={projScope} onChange={(e) => setProjScope(e.target.value as Scope)}>
                <option value="TEAM">团队共享空间</option>
                <option value="PERSONAL">个人实验空间</option>
              </select>
            </label>
            <label className="field">
              <span>默认基线分支</span>
              <input className="input mono" value={projBaseBranch} onChange={(e) => setProjBaseBranch(e.target.value)} />
            </label>
          </div>
          <label className="field">
            <span>本地 Git 仓库路径（可选，启动任务时自动切独立 Worktree）</span>
            <input className="input mono" value={projRepoPath} onChange={(e) => setProjRepoPath(e.target.value)} placeholder="/Users/you/project/repo" />
          </label>
          <label className="field">
            <span>项目级研发规范（自动注入 AI 阶段与对话上下文）</span>
            <textarea className="textarea" rows={3} value={projRules} onChange={(e) => setProjRules(e.target.value)} placeholder="编码规范、测试要求、发布约束..." />
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => newProjRef.current?.close()}>
              取消
            </button>
            <button type="submit" className="btn btn-ink">
              创建项目
            </button>
          </div>
        </form>
      </dialog>

      {/* New Requirement / Worktree Dialog */}
      <dialog
        ref={newReqRef}
        className="ide-dialog"
        onClick={(e) => {
          if (e.target === newReqRef.current) newReqRef.current?.close();
        }}
      >
        <form className="dialog-body" onSubmit={handleCreateReq}>
          <h3>新建需求 / Worktree 会话</h3>
          <label className="field">
            <span>所属项目</span>
            <select className="select" value={reqProjUid} onChange={(e) => setReqProjUid(e.target.value)}>
              {projects.map((p) => (
                <option key={p.uid} value={p.uid}>
                  {p.name} ({p.scope})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>需求标题</span>
            <input className="input" value={reqTitle} onChange={(e) => setReqTitle(e.target.value)} placeholder="如：支持多租户 Webhook 签名校验" required />
          </label>
          <label className="field">
            <span>详细描述 / 验收标准</span>
            <textarea className="textarea" rows={3} value={reqDesc} onChange={(e) => setReqDesc(e.target.value)} placeholder="可选：补充接口契约、边界条件..." />
          </label>
          <label className="field">
            <span>覆盖本地 Git 仓库路径（留空继承项目配置）</span>
            <input className="input mono" value={reqRepoPath} onChange={(e) => setReqRepoPath(e.target.value)} placeholder="留空自动继承项目仓库或使用演练沙箱" />
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => newReqRef.current?.close()}>
              取消
            </button>
            <button type="submit" className="btn btn-ink">
              创建并打开工作台
            </button>
          </div>
        </form>
      </dialog>

      {/* Connect Team Server Dialog */}
      <dialog
        ref={remoteDialogRef}
        className="ide-dialog"
        onClick={(e) => {
          if (e.target === remoteDialogRef.current) remoteDialogRef.current?.close();
        }}
      >
        <form className="dialog-body" onSubmit={handleConnectRemote}>
          <h3>登录并挂载团队远程服务器</h3>
          <p className="muted" style={{ margin: 0 }}>
            默认测试账号：<code className="mono">admin / flowdeck-admin</code> · <code className="mono">developer / flowdeck-dev</code> · <code className="mono">viewer / flowdeck-viewer</code>
          </p>
          <label className="field">
            <span>团队 Server 地址</span>
            <input className="input mono" value={teamUrl} onChange={(e) => setTeamUrl(e.target.value)} required />
          </label>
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
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input type="checkbox" checked={autoRegisterRunner} onChange={(e) => setAutoRegisterRunner(e.target.checked)} />
            <span>登录后自动将本机 Sidecar 通过反向 WebSocket 注册为个人 Local Runner（本机密钥与仓库绝不上传）</span>
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => remoteDialogRef.current?.close()}>
              取消
            </button>
            <button type="submit" className="btn btn-ink" disabled={connectingRemote}>
              {connectingRemote ? '连接中...' : '登录并挂载'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Webhook & CLI Intake Dialog */}
      <dialog
        ref={webhookDialogRef}
        className="ide-dialog"
        onClick={(e) => {
          if (e.target === webhookDialogRef.current) webhookDialogRef.current?.close();
        }}
      >
        <div className="dialog-body">
          <h3>多源需求收口（Webhook & CLI）</h3>
          <pre className="artifact-pre">{`# GitHub / Gitee / Generic Webhook（支持签名校验与幂等去重）
POST /api/v1/intake/webhooks/github
POST /api/v1/intake/webhooks/gitee
POST /api/v1/intake/webhooks/generic

# flowdeck CLI 快捷收口
./dist/flowdeck create "实现并发门禁重试" -space team -repo . -run -dry-run`}</pre>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => webhookDialogRef.current?.close()}>
              关闭
            </button>
            <button type="button" className="btn btn-ink" disabled={simulatingWebhook} onClick={handleSimulateGitHubWebhook}>
              <Webhook size={12} /> {simulatingWebhook ? '收口中...' : '模拟 GitHub Issue 收口'}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
