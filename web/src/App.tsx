import React, { useEffect, useRef, useState } from 'react';
import {
  Cloud,
  FolderGit2,
  Laptop,
  Layers,
  LogOut,
  Moon,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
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
import { LocalWorkbench } from './components/LocalWorkbench';
import { TeamConsole } from './components/TeamConsole';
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
  const [surface, setSurface] = useState<'local_ide' | 'team_console'>(() =>
    typeof window !== 'undefined' && window.location.hash.includes('console') ? 'team_console' : 'local_ide'
  );
  const [localTab, setLocalTab] = useState<'workspaces' | 'capabilities' | 'team_hub'>('workspaces');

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

  const loadInboxCount = async () => {
    try {
      const res = await fetchAPI<{ unreadCount: number }>('/api/v1/inbox/unread-count');
      setUnreadInbox(res.unreadCount || 0);
    } catch {
      // ignore
    }
  };

  const loadAll = async (targetSurface: 'local_ide' | 'team_console' = surface, prof: RemoteProfile | null = remoteProfile) => {
    setError(null);
    setAuthRequired(false);

    // When in Team Console AND connected to a remote Team Server, talk to the Team Server;
    // otherwise talk to the active local/origin core.
    const useRemote = targetSurface === 'team_console' && Boolean(prof);
    if (useRemote && prof) {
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

      // If running directly against a remote --mode=server in browser, default straight to Team Console!
      if (health.mode === 'server' && targetSurface === 'local_ide') {
        setSurface('team_console');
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

  const switchSurface = async (next: 'local_ide' | 'team_console') => {
    setSurface(next);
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

      // When connecting from local desktop, immediately pull Team Capabilities Overlay + register Local Runner!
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
      await loadAll(surface, prof);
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
    setSurface('local_ide');
    await loadAll('local_ide', null);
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
    await fetchAPI(`/api/v1/requirements/${reqUid}/promote`, { method: 'POST', body: '{}' });
    await loadAll();
  };

  const handleCheckoutFromConsole = async (req: Requirement) => {
    await fetchLocalAPI('/api/v1/team/checkout', {
      method: 'POST',
      body: JSON.stringify({ requirementUid: req.uid, repoPath: req.repoPath || '', agentCommand: 'shell' }),
    });
    setLocalTab('workspaces');
    await switchSurface('local_ide');
  };

  // Dedicated Login Gate when browsing a remote --mode=server Team Console without token
  if (authRequired) {
    return (
      <div className="ide-root" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <form className="panel-box" style={{ width: 'min(420px, calc(100vw - 24px))', padding: 22 }} onSubmit={handleConnectTeam}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="rail-brand" style={{ marginBottom: 0 }}>
              <Layers size={16} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 16 }}>登录 FlowDeck Team Console</h2>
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
            {connecting ? '登录中...' : '登录 Team Console'}
          </button>
        </form>
      </div>
    );
  }

  const teamTasks = requirements.filter((r) => r.scope === 'TEAM');

  return (
    <div className="ide-root">
      {error && (
        <div className="alert-strip" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-xs" onClick={() => loadAll()}>重试</button>
        </div>
      )}

      <div className="ide-body">
        {surface === 'local_ide' ? (
          <>
            {/* Minimal 3-Tab Orca Local Desktop Activity Rail */}
            <aside className="ide-rail" aria-label="本地工作台导航">
              <div className="rail-brand" title="FlowDeck Local Workbench" onClick={() => setLocalTab('workspaces')}>
                <Layers size={16} />
              </div>

              <nav className="rail-nav">
                <button
                  type="button"
                  className={`rail-btn ${localTab === 'workspaces' ? 'active' : ''}`}
                  title="本地并行 Worktree 工作台"
                  onClick={() => setLocalTab('workspaces')}
                >
                  <FolderGit2 size={17} />
                </button>
                <button
                  type="button"
                  className={`rail-btn ${localTab === 'capabilities' ? 'active' : ''}`}
                  title="能力叠加层（Team 下发 + Local 个人）"
                  onClick={() => setLocalTab('capabilities')}
                >
                  <Sparkles size={17} />
                </button>
                <button
                  type="button"
                  className={`rail-btn ${localTab === 'team_hub' ? 'active' : ''}`}
                  title="团队任务认领（Checkout 到本地 Worktree）"
                  onClick={() => setLocalTab('team_hub')}
                >
                  <Users size={17} />
                  {unreadInbox > 0 && <span className="rail-badge">{unreadInbox > 99 ? '99+' : unreadInbox}</span>}
                </button>
              </nav>

              <div className="rail-footer">
                <button
                  type="button"
                  className="rail-btn"
                  title="切换到 Team Console（团队 Web 管理与协同页面）"
                  onClick={() => switchSurface('team_console')}
                >
                  <ShieldCheck size={16} />
                </button>
                <button
                  type="button"
                  className={`rail-btn ${remoteProfile ? 'active' : ''}`}
                  title={remoteProfile ? `已连接团队：${remoteProfile.serverUrl}` : '登录并同步团队服务器'}
                  onClick={() => teamDialogRef.current?.showModal()}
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
                <button type="button" className="rail-btn" title="刷新" onClick={() => loadAll()}>
                  <RefreshCw size={15} />
                </button>
              </div>
            </aside>

            <LocalWorkbench
              theme={theme}
              activeSubTab={localTab}
              remoteProfile={remoteProfile}
              bots={bots}
              teamTasks={teamTasks}
              onSwitchToConsole={() => switchSurface('team_console')}
              onOpenTeamConnect={() => teamDialogRef.current?.showModal()}
              onGlobalRefresh={() => loadAll()}
              onChangeSubTab={setLocalTab}
            />
          </>
        ) : (
          <TeamConsole
            currentUser={currentUser}
            coreMode={coreMode}
            dbDriver={dbDriver}
            projects={projects}
            requirements={requirements}
            runs={runs}
            templates={templates}
            bots={bots}
            memories={memories}
            runners={runners}
            tools={tools}
            unreadInbox={unreadInbox}
            canReturnLocal={coreMode !== 'server'}
            onReturnLocal={() => switchSurface('local_ide')}
            onCheckoutToLocal={handleCheckoutFromConsole}
            onStartRun={handleStartRun}
            onPromote={handlePromote}
            onRefresh={() => loadAll()}
            onRefreshInbox={loadInboxCount}
          />
        )}
      </div>

      {/* Bottom 26px Native IDE Status Bar */}
      <footer className="ide-statusbar">
        <div className="status-group">
          <span
            className="status-chip clickable"
            onClick={() => switchSurface(surface === 'local_ide' ? 'team_console' : 'local_ide')}
            title="点击切换 本地 Worktree 工作台 / Team Console 团队页面"
          >
            {surface === 'local_ide' ? <Laptop size={12} /> : <ShieldCheck size={12} />}
            <span>{surface === 'local_ide' ? '本地工作台 (Local IDE)' : 'Team Console (团队协同与治理)'}</span>
          </span>

          {remoteProfile ? (
            <span className="status-chip clickable" onClick={handleDisconnectTeam} title="点击断开远程团队同步">
              <Cloud size={11} /> 团队已连接 ({remoteProfile.username} · {remoteProfile.role}) <LogOut size={10} />
            </span>
          ) : (
            <span className="status-chip clickable" onClick={() => teamDialogRef.current?.showModal()}>
              <Cloud size={11} /> 未连接远程团队（点击登录同步能力）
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

      {/* Connect Team Server + Pull Team Capabilities Overlay Dialog */}
      <dialog
        ref={teamDialogRef}
        className="ide-dialog"
        onClick={(e) => e.target === teamDialogRef.current && teamDialogRef.current?.close()}
      >
        <form className="dialog-body" onSubmit={handleConnectTeam}>
          <h3>登录团队服务器（自动同步团队能力到本地）</h3>
          <p className="muted" style={{ margin: 0 }}>
            登录后自动拉取团队 MCP 网关、Skills 与规范记忆到本地基线层（离线可用），并按 RBAC 角色进入 Team Console。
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
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input type="checkbox" checked={autoRegisterRunner} onChange={(e) => setAutoRegisterRunner(e.target.checked)} />
              <span>同时将本机 Sidecar 注册为个人 Local Runner（本机密钥与仓库绝不上传）</span>
            </label>
          )}
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => teamDialogRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink" disabled={connecting}>
              {connecting ? '连接中...' : '登录并同步能力'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
