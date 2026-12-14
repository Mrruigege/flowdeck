import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  CheckCircle2,
  Cloud,
  Cpu,
  Eye,
  FolderGit2,
  Globe,
  Laptop,
  Layers,
  Link2,
  LogOut,
  Package,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  User,
  Users,
  Wand2,
  Webhook,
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
import { EcosystemPanel } from './components/EcosystemPanel';
import { RunPanel } from './components/RunPanel';
import type {
  BotAgent,
  LocalTool,
  MemoryItem,
  RemoteBridgeStatus,
  Requirement,
  RunnerNode,
  Scope,
  Space,
  UserProfile,
  WorkflowRun,
  WorkflowTemplate,
} from './types';

const EXECUTOR_LABEL: Record<string, string> = {
  builtin_api: '云端内置 API',
  local_cli: '本机 CLI 算力',
  local_ollama: '本机 Ollama 模型',
  remote_runner: '远程共享 Runner',
};

export function App() {
  const [endpointMode, setEndpointMode] = useState<'local' | 'remote'>('local');
  const [remoteProfile, setRemoteProfile] = useState<RemoteProfile | null>(() => loadRemoteProfile());
  const [bridgeStatus, setBridgeStatus] = useState<RemoteBridgeStatus>({ connected: false });
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);

  const [scopeFilter, setScopeFilter] = useState<'ALL' | Scope>('ALL');
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [bots, setBots] = useState<BotAgent[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [runners, setRunners] = useState<RunnerNode[]>([]);
  const [tools, setTools] = useState<LocalTool[]>([]);
  const [coreMode, setCoreMode] = useState<string>('checking');
  const [error, setError] = useState<string | null>(null);

  // Requirement create form
  const [newTitle, setNewTitle] = useState('');
  const [newRepoPath, setNewRepoPath] = useState('');
  const [newScope, setNewScope] = useState<Scope>('PERSONAL');
  const [submitting, setSubmitting] = useState(false);

  // Active workflow run inspector & M3 Ecosystem drawer
  const [activeRunUid, setActiveRunUid] = useState<string | null>(null);
  const [showEcosystem, setShowEcosystem] = useState(false);

  // Launch run native <dialog>
  const launchDialogRef = useRef<HTMLDialogElement | null>(null);
  const [launchReq, setLaunchReq] = useState<Requirement | null>(null);
  const [launchTemplateUid, setLaunchTemplateUid] = useState('wft_mvp_3stage');
  const [launchRepoPath, setLaunchRepoPath] = useState('');
  const [launchDryRun, setLaunchDryRun] = useState(true);
  const [launching, setLaunching] = useState(false);

  // Add memory inline form (3-layer: TEAM_GLOBAL -> TEAM_PROJECT -> PERSONAL)
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');
  const [memLayer, setMemLayer] = useState<'PERSONAL' | 'TEAM_PROJECT' | 'TEAM_GLOBAL'>('PERSONAL');

  // Add bot native <dialog>
  const botDialogRef = useRef<HTMLDialogElement | null>(null);
  const [botName, setBotName] = useState('');
  const [botRoleKey, setBotRoleKey] = useState('local-coder');
  const [botKind, setBotKind] = useState<BotAgent['executorKind']>('builtin_api');
  const [botProvider, setBotProvider] = useState('openai');
  const [botModel, setBotModel] = useState('gpt-4o-mini');
  const [botBaseUrl, setBotBaseUrl] = useState('');
  const [botApiKeyEnv, setBotApiKeyEnv] = useState('OPENAI_API_KEY');
  const [botScope, setBotScope] = useState<Scope>('PERSONAL');

  // Team Server Connect & Local Runner Auto-Register <dialog>
  const remoteDialogRef = useRef<HTMLDialogElement | null>(null);
  const [teamUrl, setTeamUrl] = useState(() => remoteProfile?.serverUrl || 'http://127.0.0.1:18421');
  const [teamUsername, setTeamUsername] = useState(() => remoteProfile?.username || 'developer');
  const [teamPassword, setTeamPassword] = useState('flowdeck-dev');
  const [autoRegisterRunner, setAutoRegisterRunner] = useState(true);
  const [connectingRemote, setConnectingRemote] = useState(false);

  // Webhook Intake <dialog>
  const webhookDialogRef = useRef<HTMLDialogElement | null>(null);
  const [simulatingWebhook, setSimulatingWebhook] = useState(false);

  const loadAll = async (targetMode: 'local' | 'remote' = endpointMode, prof: RemoteProfile | null = remoteProfile) => {
    setError(null);
    if (targetMode === 'remote' && prof) {
      setActiveConnection(prof.serverUrl, prof.token);
    } else {
      setActiveConnection(LOCAL_API_BASE, '');
    }

    try {
      const [health, me, sp, reqs, bt, tpls, rns, mems, rnrList, caps] = await Promise.all([
        fetchAPI<{ mode: string }>('/api/v1/health'),
        fetchAPI<UserProfile>('/api/v1/auth/me'),
        fetchAPI<Space[]>('/api/v1/spaces'),
        fetchAPI<Requirement[]>('/api/v1/requirements'),
        fetchAPI<BotAgent[]>('/api/v1/bots'),
        fetchAPI<WorkflowTemplate[]>('/api/v1/templates'),
        fetchAPI<WorkflowRun[]>('/api/v1/runs'),
        fetchAPI<MemoryItem[]>('/api/v1/memories'),
        fetchAPI<RunnerNode[]>('/api/v1/runners'),
        fetchAPI<{ tools: LocalTool[] }>('/api/v1/capabilities/local'),
      ]);
      setCoreMode(health.mode);
      setCurrentUser(me);
      setSpaces(sp);
      setRequirements(reqs);
      setBots(bt);
      setTemplates(tpls);
      setRuns(rns);
      setMemories(mems);
      setRunners(rnrList);
      setTools(caps.tools || []);

      // Also check local sidecar bridge status quietly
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

  const switchEndpoint = async (next: 'local' | 'remote') => {
    if (next === 'remote' && !remoteProfile) {
      remoteDialogRef.current?.showModal();
      return;
    }
    setActiveRunUid(null);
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
            body: JSON.stringify({
              serverUrl: cleanUrl,
              token: authRes.token,
              tags: ['local', 'desktop'],
            }),
          });
          setBridgeStatus(st);
        } catch {
          // Local sidecar may not be running in pure web mode; remote connection still succeeds.
        }
      }

      remoteDialogRef.current?.close();
      setActiveRunUid(null);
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
      const st = await fetchLocalAPI<RemoteBridgeStatus>('/api/v1/remote/disconnect', {
        method: 'POST',
        body: '{}',
      });
      setBridgeStatus(st);
    } catch {
      setBridgeStatus({ connected: false });
    }
    setActiveRunUid(null);
    setEndpointMode('local');
    await loadAll('local', null);
  };

  const handleSimulateGitHubWebhook = async () => {
    if (simulatingWebhook) return;
    setSimulatingWebhook(true);
    setError(null);
    try {
      const issueNum = Math.floor(100 + Math.random() * 899);
      await fetchAPI('/api/v1/intake/webhooks/github', {
        method: 'POST',
        body: JSON.stringify({
          action: 'opened',
          repository: { full_name: 'flowdeck/demo-app' },
          issue: {
            number: issueNum,
            title: `GitHub Issue #${issueNum}: 优化并行分支门禁失败重试日志聚合`,
            body: '通过 GitHub Webhook 自动收口到团队需求看板，支持幂等去重与一键启动混合流水线。',
            html_url: `https://github.com/flowdeck/demo-app/issues/${issueNum}`,
            user: { login: currentUser?.username || 'octocat' },
            labels: [{ name: 'high' }],
          },
        }),
      });
      webhookDialogRef.current?.close();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '模拟 Webhook 收口失败');
    } finally {
      setSimulatingWebhook(false);
    }
  };

  const visibleRequirements = useMemo(() => {
    if (scopeFilter === 'ALL') return requirements;
    return requirements.filter((r) => r.scope === scopeFilter);
  }, [requirements, scopeFilter]);

  const latestRunByReq = useMemo(() => {
    const map = new Map<string, WorkflowRun>();
    for (const r of runs) {
      if (!map.has(r.requirementUid)) {
        map.set(r.requirementUid, r);
      }
    }
    return map;
  }, [runs]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || submitting) return;
    setSubmitting(true);
    try {
      const targetSpace = spaces.find((s) => s.scope === newScope);
      await fetchAPI('/api/v1/requirements', {
        method: 'POST',
        body: JSON.stringify({
          spaceUid: targetSpace?.uid || '',
          title: newTitle.trim(),
          repoPath: newRepoPath.trim(),
          executionMode: newScope === 'PERSONAL' ? 'LOCAL' : 'HYBRID',
        }),
      });
      setNewTitle('');
      setNewRepoPath('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建需求失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePromote = async (uid: string) => {
    try {
      await fetchAPI(`/api/v1/requirements/${uid}/promote`, { method: 'POST', body: '{}' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布到团队空间失败');
    }
  };

  const openLaunchDialog = (req: Requirement) => {
    setLaunchReq(req);
    setLaunchRepoPath(req.repoPath || '');
    setLaunchTemplateUid(templates[0]?.uid || 'wft_mvp_3stage');
    setLaunchDryRun(true);
    launchDialogRef.current?.showModal();
  };

  const startRun = async (reqUid: string, opts: { templateUid: string; repoPath: string; dryRun: boolean }) => {
    setLaunching(true);
    setError(null);
    try {
      const created = await fetchAPI<WorkflowRun>(`/api/v1/requirements/${reqUid}/runs`, {
        method: 'POST',
        body: JSON.stringify(opts),
      });
      launchDialogRef.current?.close();
      setActiveRunUid(created.uid);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动流水线失败');
    } finally {
      setLaunching(false);
    }
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memTitle.trim() || !memContent.trim()) return;
    try {
      await fetchAPI('/api/v1/memories', {
        method: 'POST',
        body: JSON.stringify({
          scope: memLayer === 'PERSONAL' ? 'PERSONAL' : 'TEAM',
          layer: memLayer,
          title: memTitle.trim(),
          content: memContent.trim(),
          pinned: true,
        }),
      });
      setMemTitle('');
      setMemContent('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存记忆失败');
    }
  };

  const handlePromoteMemory = async (uid: string) => {
    try {
      await fetchAPI(`/api/v1/memories/${uid}/promote`, { method: 'POST', body: '{}' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '沉淀到团队记忆失败');
    }
  };

  const handleCreateBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botName.trim() || !botRoleKey.trim()) return;
    try {
      await fetchAPI('/api/v1/bots', {
        method: 'POST',
        body: JSON.stringify({
          scope: botScope,
          roleKey: botRoleKey.trim(),
          name: botName.trim(),
          executorKind: botKind,
          provider: botProvider.trim(),
          model: botModel.trim(),
          baseUrl: botBaseUrl.trim(),
          apiKeyEnv: botApiKeyEnv.trim(),
        }),
      });
      setBotName('');
      botDialogRef.current?.close();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建机器人失败');
    }
  };

  const canWrite = !currentUser || currentUser.role !== 'VIEWER';

  return (
    <div className="fd-shell">
      <header className="fd-header">
        <div className="fd-brand">
          <div className="fd-logo">
            <Layers size={18} />
          </div>
          <div>
            <h1>FlowDeck</h1>
            <p>本地优先 · 团队可收敛的混合多 AI Agent 研发工作台</p>
          </div>
        </div>
        <div className="fd-header-right">
          {/* Dual-endpoint Workspace Switcher */}
          <div className="fd-endpoint-switch" role="group" aria-label="工作区连接切换">
            <button
              type="button"
              className={`fd-btn fd-btn-xs ${endpointMode === 'local' ? 'fd-btn-primary' : ''}`}
              onClick={() => switchEndpoint('local')}
            >
              <Laptop size={12} /> 本机空间
            </button>
            <button
              type="button"
              className={`fd-btn fd-btn-xs ${endpointMode === 'remote' ? 'fd-btn-primary' : ''}`}
              onClick={() => switchEndpoint('remote')}
            >
              <Cloud size={12} /> {remoteProfile ? `团队 (${remoteProfile.username})` : '挂载团队服务器'}
            </button>
          </div>

          {bridgeStatus.connected && (
            <span className="fd-pill is-live" title={`已作为个人 Local Runner 注册到 ${bridgeStatus.serverUrl}`}>
              <Radio size={12} /> Local Runner 在线
            </span>
          )}

          {currentUser && (
            <span className="fd-pill">
              <ShieldCheck size={13} />
              {currentUser.username} ({currentUser.role})
            </span>
          )}

          <span className="fd-pill">
            <Server size={13} />
            {coreMode}
          </span>

          {remoteProfile ? (
            <button type="button" className="fd-btn fd-btn-sm" onClick={handleDisconnectRemote} title="断开远程团队服务器与本机 Runner">
              <LogOut size={13} /> 断开团队
            </button>
          ) : (
            <button type="button" className="fd-btn fd-btn-sm" onClick={() => remoteDialogRef.current?.showModal()}>
              <Link2 size={13} /> 登录团队
            </button>
          )}

          <button
            type="button"
            className={`fd-btn fd-btn-sm ${showEcosystem ? 'fd-btn-primary' : ''}`}
            onClick={() => setShowEcosystem((v) => !v)}
          >
            <Package size={13} /> 生态资产
          </button>

          <button type="button" className="fd-btn fd-btn-sm" onClick={() => webhookDialogRef.current?.showModal()}>
            <Webhook size={13} /> 多源收口
          </button>

          <button type="button" className="fd-btn fd-btn-sm" onClick={() => loadAll()}>
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
      </header>

      {error && (
        <div className="fd-alert" role="alert">
          {error}
        </div>
      )}

      <div className="fd-tabs">
        {([
          ['ALL', '统一聚合视图', Layers],
          ['TEAM', '团队共享空间', Users],
          ['PERSONAL', '个人实验空间', User],
        ] as const).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            className={`fd-tab ${scopeFilter === key ? 'active' : ''}`}
            onClick={() => setScopeFilter(key)}
          >
            <Icon size={14} />
            {label}
          </button>
        ))}
      </div>

      {showEcosystem && (
        <EcosystemPanel
          canWrite={canWrite}
          onClose={() => setShowEcosystem(false)}
          onDataChanged={() => loadAll()}
        />
      )}

      {activeRunUid && (
        <RunPanel
          runUid={activeRunUid}
          onClose={() => setActiveRunUid(null)}
          onRunUpdated={() => loadAll()}
        />
      )}

      {canWrite && (
        <section className="fd-card">
          <form className="fd-create-bar" onSubmit={handleCreate}>
            <select
              value={newScope}
              onChange={(e) => setNewScope(e.target.value as Scope)}
              aria-label="归属空间"
            >
              <option value="PERSONAL">个人空间（本机实验）</option>
              <option value="TEAM">团队空间（共享协同）</option>
            </select>
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="输入需求标题，回车快速收口到对应空间..."
            />
            <input
              className="fd-repo-input"
              value={newRepoPath}
              onChange={(e) => setNewRepoPath(e.target.value)}
              placeholder="可选：本机 Git 仓库绝对路径（留空可用演练沙箱）"
            />
            <button type="submit" className="fd-btn fd-btn-primary" disabled={submitting || !newTitle.trim()}>
              <Plus size={15} /> 新建需求
            </button>
          </form>
        </section>
      )}

      <div className="fd-grid">
        <div className="fd-main-col">
          <section className="fd-card">
            <div className="fd-section-head">
              <h2>
                <Sparkles size={16} /> 统一需求收口（{visibleRequirements.length}）
              </h2>
              <span className="fd-muted">支持三阶段/并行 Fan-out 状态机、自动门禁重试与个人→团队 Promote</span>
            </div>
            <div className="fd-list">
              {visibleRequirements.map((req) => {
                const latestRun = latestRunByReq.get(req.uid);
                return (
                  <article key={req.uid} className="fd-req-item">
                    <div className="fd-req-top">
                      <span className="fd-code">{req.code}</span>
                      <span className={`fd-badge ${req.scope === 'TEAM' ? 'is-team' : 'is-personal'}`}>
                        {req.scope === 'TEAM' ? '团队空间' : '个人空间'}
                      </span>
                      <span className="fd-badge">{req.executionMode}</span>
                      <span
                        className={`fd-badge ${
                          req.status === 'DONE'
                            ? 'is-ok'
                            : req.status === 'WAITING_REVIEW'
                            ? 'is-warn'
                            : req.status === 'FAILED'
                            ? 'is-err'
                            : ''
                        }`}
                      >
                        {req.status}
                      </span>
                      {req.originUid && <span className="fd-badge is-ok">来源个人收敛</span>}
                    </div>
                    <div className="fd-req-title">{req.title}</div>
                    {req.description && <p className="fd-req-desc">{req.description}</p>}
                    {req.repoPath && (
                      <div className="fd-muted" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <FolderGit2 size={12} /> <code>{req.repoPath}</code>
                      </div>
                    )}
                    <div className="fd-req-foot">
                      <span className="fd-muted">
                        来源: {req.sourceType}
                        {req.assignee ? ` · 负责人: ${req.assignee}` : ''}
                      </span>
                      <div className="fd-actions-row">
                        {latestRun && (
                          <button
                            type="button"
                            className={`fd-btn fd-btn-sm ${activeRunUid === latestRun.uid ? 'fd-btn-primary' : ''}`}
                            onClick={() => setActiveRunUid(latestRun.uid)}
                          >
                            <Eye size={13} /> 查看流水线 ({latestRun.status})
                          </button>
                        )}
                        {canWrite && (
                          <>
                            <button
                              type="button"
                              className="fd-btn fd-btn-sm"
                              disabled={launching}
                              onClick={() =>
                                startRun(req.uid, {
                                  templateUid: 'wft_hybrid_delivery',
                                  repoPath: req.repoPath || '',
                                  dryRun: true,
                                })
                              }
                              title="演练并行分支（自动门禁 + 跨模型审查）与 Worktree Diff 审批"
                            >
                              <Wand2 size={13} /> 并行演练
                            </button>
                            <button
                              type="button"
                              className="fd-btn fd-btn-primary fd-btn-sm"
                              disabled={launching}
                              onClick={() => openLaunchDialog(req)}
                            >
                              <Play size={13} /> 启动流水线
                            </button>
                            {req.scope === 'PERSONAL' && !req.promotedToUid && (
                              <button type="button" className="fd-btn fd-btn-sm" onClick={() => handlePromote(req.uid)}>
                                <ArrowUpRight size={13} /> 发布到团队
                              </button>
                            )}
                          </>
                        )}
                        {req.promotedToUid && (
                          <span className="fd-badge is-ok">
                            <CheckCircle2 size={12} /> 已收敛至团队
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="fd-card">
            <div className="fd-section-head">
              <h2>
                <BookOpen size={16} /> 三层记忆库（TEAM_GLOBAL → TEAM_PROJECT → PERSONAL，{memories.length}）
              </h2>
            </div>
            {canWrite && (
              <form className="fd-mem-form" onSubmit={handleCreateMemory}>
                <select
                  value={memLayer}
                  onChange={(e) => setMemLayer(e.target.value as 'PERSONAL' | 'TEAM_PROJECT' | 'TEAM_GLOBAL')}
                  aria-label="记忆层级"
                >
                  <option value="PERSONAL">个人记忆 (PERSONAL)</option>
                  <option value="TEAM_PROJECT">团队项目 (TEAM_PROJECT)</option>
                  <option value="TEAM_GLOBAL">团队全局 (TEAM_GLOBAL)</option>
                </select>
                <input
                  value={memTitle}
                  onChange={(e) => setMemTitle(e.target.value)}
                  placeholder="记忆标题（如：单测风格约束）"
                />
                <input
                  value={memContent}
                  onChange={(e) => setMemContent(e.target.value)}
                  placeholder="执行 AI 阶段时自动注入的规范或上下文..."
                />
                <button type="submit" className="fd-btn fd-btn-sm" disabled={!memTitle.trim() || !memContent.trim()}>
                  <Plus size={13} /> 添加
                </button>
              </form>
            )}
            <div className="fd-list">
              {memories.map((m) => (
                <div key={m.uid} className="fd-bot-row">
                  <div className="fd-bot-head">
                    <strong>{m.title}</strong>
                    <div className="fd-actions-row">
                      <span className={`fd-badge ${m.scope === 'TEAM' ? 'is-team' : 'is-personal'}`}>
                        {m.layer || (m.scope === 'TEAM' ? 'TEAM_PROJECT' : 'PERSONAL')}
                      </span>
                      {canWrite && m.scope === 'PERSONAL' && !m.promotedToUid && (
                        <button type="button" className="fd-btn fd-btn-xs" onClick={() => handlePromoteMemory(m.uid)}>
                          <ArrowUpRight size={11} /> 沉淀到团队
                        </button>
                      )}
                      {m.promotedToUid && <span className="fd-badge is-ok">已沉淀</span>}
                    </div>
                  </div>
                  <p className="fd-req-desc">{m.content}</p>
                </div>
              ))}
            </div>
          </section>
        </div>

        <div className="fd-side-col">
          {/* Online Runners Hub Registry */}
          <section className="fd-card">
            <div className="fd-section-head">
              <h2>
                <Radio size={16} /> 执行节点注册表（Runners: {runners.length}）
              </h2>
            </div>
            {runners.length === 0 ? (
              <div className="fd-empty-box">
                暂无反向 WebSocket 注册的 Runner。
                <br />
                点击顶部「登录团队」可自动将本机注册为个人 Local Runner，或在远程 Linux 运行{' '}
                <code>flowdeck-core --mode=runner</code>。
              </div>
            ) : (
              <div className="fd-list">
                {runners.map((r) => (
                  <div key={r.uid} className="fd-bot-row">
                    <div className="fd-bot-head">
                      <strong>{r.name}</strong>
                      <span
                        className={`fd-badge ${
                          r.status === 'ONLINE' ? 'is-ok' : r.status === 'BUSY' ? 'is-warn' : ''
                        }`}
                      >
                        {r.status}
                      </span>
                    </div>
                    <div className="fd-req-top">
                      <span className={`fd-badge ${r.scope === 'TEAM' ? 'is-team' : 'is-personal'}`}>
                        {r.scope === 'TEAM' ? '团队共享' : '个人本机'}
                      </span>
                      {r.ownerUsername && <span className="fd-code">owner: {r.ownerUsername}</span>}
                      {r.tagsCsv && <span className="fd-code">tags: {r.tagsCsv}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="fd-card">
            <div className="fd-section-head">
              <h2>
                <Bot size={16} /> 混合机器人池（{bots.length}）
              </h2>
              {canWrite && (
                <button type="button" className="fd-btn fd-btn-xs" onClick={() => botDialogRef.current?.showModal()}>
                  <Plus size={12} /> 新增机器人
                </button>
              )}
            </div>
            <div className="fd-list">
              {bots.map((b) => (
                <div key={b.uid} className="fd-bot-row">
                  <div className="fd-bot-head">
                    <strong>{b.name}</strong>
                    <span
                      className={`fd-badge ${
                        b.executorKind === 'local_cli' || b.executorKind === 'local_ollama' ? 'is-local' : 'is-team'
                      }`}
                    >
                      {b.executorKind === 'local_cli' || b.executorKind === 'local_ollama' ? (
                        <Laptop size={11} />
                      ) : (
                        <Globe size={11} />
                      )}
                      {EXECUTOR_LABEL[b.executorKind] || b.executorKind}
                    </span>
                  </div>
                  <div className="fd-req-top">
                    <span className="fd-code">role: {b.roleKey}</span>
                    {b.provider && <span className="fd-code">{b.provider}</span>}
                    {b.model && <span className="fd-code">{b.model}</span>}
                  </div>
                  {b.description && <p className="fd-req-desc">{b.description}</p>}
                </div>
              ))}
            </div>
          </section>

          <section className="fd-card">
            <div className="fd-section-head">
              <h2>
                <Cpu size={16} /> 本机已探测能力（Local Runner）
              </h2>
            </div>
            <div className="fd-cap-list">
              {tools.map((t) => (
                <div key={t.command} className="fd-cap-row">
                  <span>{t.name}</span>
                  <span className={`fd-badge ${t.available ? 'is-ok' : ''}`}>
                    {t.available ? '已就绪' : '未安装'}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Launch Workflow Run Dialog */}
      <dialog
        ref={launchDialogRef}
        className="fd-dialog"
        onClick={(e) => {
          if (e.target === launchDialogRef.current) launchDialogRef.current?.close();
        }}
      >
        <form
          className="fd-dialog-body"
          onSubmit={(e) => {
            e.preventDefault();
            if (!launchReq) return;
            startRun(launchReq.uid, {
              templateUid: launchTemplateUid,
              repoPath: launchRepoPath.trim(),
              dryRun: launchDryRun,
            });
          }}
        >
          <h3>启动状态机流水线</h3>
          <p className="fd-req-desc">
            需求：{launchReq?.code} — {launchReq?.title}
          </p>

          <label className="fd-field">
            <span>状态机模板（支持三阶段或并行 Fan-out/Fan-in + 自动门禁重试）</span>
            <select value={launchTemplateUid} onChange={(e) => setLaunchTemplateUid(e.target.value)}>
              {templates.map((t) => (
                <option key={t.uid} value={t.uid}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>

          <label className="fd-field">
            <span>本地 Git 仓库路径（将自动创建独立 Worktree 分支隔离变更）</span>
            <input
              value={launchRepoPath}
              onChange={(e) => setLaunchRepoPath(e.target.value)}
              placeholder="/Users/you/project/your-repo（演练模式留空则自动建临时 Git 仓库）"
            />
          </label>

          <label className="fd-checkbox-field">
            <input
              type="checkbox"
              checked={launchDryRun}
              onChange={(e) => setLaunchDryRun(e.target.checked)}
            />
            <span>
              启用本地演练沙箱（Dry-Run）：无需外部 API Key，在真实 Git Worktree 生成补丁并完整体验 SSE 流 + 行内 Diff 审批打回
            </span>
          </label>

          <div className="fd-dialog-foot">
            <button type="button" className="fd-btn" onClick={() => launchDialogRef.current?.close()}>
              取消
            </button>
            <button type="submit" className="fd-btn fd-btn-primary" disabled={launching}>
              <Play size={14} /> {launching ? '启动中...' : '立即执行'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Connect Team Server + Auto Register Local Runner Dialog */}
      <dialog
        ref={remoteDialogRef}
        className="fd-dialog"
        onClick={(e) => {
          if (e.target === remoteDialogRef.current) remoteDialogRef.current?.close();
        }}
      >
        <form className="fd-dialog-body" onSubmit={handleConnectRemote}>
          <h3>登录并挂载团队远程空间</h3>
          <p className="fd-req-desc">
            连接团队 <code>flowdeck-core --mode=server</code> 控制面（默认测试账号：<code>admin / flowdeck-admin</code>、<code>developer / flowdeck-dev</code>、<code>viewer / flowdeck-viewer</code>）。
          </p>

          <label className="fd-field">
            <span>团队服务器地址</span>
            <input value={teamUrl} onChange={(e) => setTeamUrl(e.target.value)} placeholder="http://127.0.0.1:18421" required />
          </label>
          <div className="fd-field-row">
            <label className="fd-field">
              <span>用户名</span>
              <input value={teamUsername} onChange={(e) => setTeamUsername(e.target.value)} required />
            </label>
            <label className="fd-field">
              <span>密码</span>
              <input type="password" value={teamPassword} onChange={(e) => setTeamPassword(e.target.value)} required />
            </label>
          </div>

          <label className="fd-checkbox-field">
            <input
              type="checkbox"
              checked={autoRegisterRunner}
              onChange={(e) => setAutoRegisterRunner(e.target.checked)}
            />
            <span>
              登录后自动通过反向 WebSocket 将本机 Sidecar 注册为个人 Local Runner（本机密钥与仓库绝不上传服务器）
            </span>
          </label>

          <div className="fd-dialog-foot">
            <button type="button" className="fd-btn" onClick={() => remoteDialogRef.current?.close()}>
              取消
            </button>
            <button type="submit" className="fd-btn fd-btn-primary" disabled={connectingRemote}>
              <Cloud size={14} /> {connectingRemote ? '连接中...' : '登录并挂载'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Webhook & CLI Intake Dialog */}
      <dialog
        ref={webhookDialogRef}
        className="fd-dialog"
        onClick={(e) => {
          if (e.target === webhookDialogRef.current) webhookDialogRef.current?.close();
        }}
      >
        <div className="fd-dialog-body">
          <h3>多源需求收口（Webhook & CLI）</h3>
          <p className="fd-req-desc">支持 GitHub / Gitee Issue Webhook 自动建卡（按 SourceRef 幂等去重）与 CLI 快捷发起：</p>
          <pre className="fd-artifact-pre">{`# 1. GitHub / Gitee / Generic Webhook 地址
POST /api/v1/intake/webhooks/github
POST /api/v1/intake/webhooks/gitee
POST /api/v1/intake/webhooks/generic

# 2. 使用 flowdeck CLI 快捷收口并触发流水线
./dist/flowdeck create "实现并发门禁重试" -space team -repo . -run -dry-run
./dist/flowdeck runners`}</pre>
          <div className="fd-dialog-foot">
            <button type="button" className="fd-btn" onClick={() => webhookDialogRef.current?.close()}>
              关闭
            </button>
            <button
              type="button"
              className="fd-btn fd-btn-primary"
              disabled={simulatingWebhook}
              onClick={handleSimulateGitHubWebhook}
            >
              <Webhook size={14} /> {simulatingWebhook ? '收口中...' : '模拟 GitHub Issue Webhook 收口'}
            </button>
          </div>
        </div>
      </dialog>

      {/* Add Bot Dialog */}
      <dialog
        ref={botDialogRef}
        className="fd-dialog"
        onClick={(e) => {
          if (e.target === botDialogRef.current) botDialogRef.current?.close();
        }}
      >
        <form className="fd-dialog-body" onSubmit={handleCreateBot}>
          <h3>新增混合执行机器人</h3>
          <label className="fd-field">
            <span>机器人名称</span>
            <input value={botName} onChange={(e) => setBotName(e.target.value)} placeholder="如：本机 DeepSeek 架构师" required />
          </label>
          <div className="fd-field-row">
            <label className="fd-field">
              <span>归属空间</span>
              <select value={botScope} onChange={(e) => setBotScope(e.target.value as Scope)}>
                <option value="PERSONAL">个人覆盖（优先）</option>
                <option value="TEAM">团队共享</option>
              </select>
            </label>
            <label className="fd-field">
              <span>角色标识 (roleKey)</span>
              <input value={botRoleKey} onChange={(e) => setBotRoleKey(e.target.value)} placeholder="architect / local-coder" required />
            </label>
          </div>
          <div className="fd-field-row">
            <label className="fd-field">
              <span>执行器类型</span>
              <select value={botKind} onChange={(e) => setBotKind(e.target.value as BotAgent['executorKind'])}>
                <option value="builtin_api">云端内置 API (builtin_api)</option>
                <option value="local_cli">本机 CLI (local_cli)</option>
                <option value="local_ollama">本机 Ollama (local_ollama)</option>
                <option value="remote_runner">远程共享 Runner (remote_runner)</option>
              </select>
            </label>
            <label className="fd-field">
              <span>Provider</span>
              <input value={botProvider} onChange={(e) => setBotProvider(e.target.value)} placeholder="anthropic / openai / claude / codex / ollama" />
            </label>
          </div>
          <div className="fd-field-row">
            <label className="fd-field">
              <span>模型名称</span>
              <input value={botModel} onChange={(e) => setBotModel(e.target.value)} placeholder="claude-sonnet-4-6 / gpt-4o-mini" />
            </label>
            <label className="fd-field">
              <span>API Key 环境变量名（绝不入库）</span>
              <input value={botApiKeyEnv} onChange={(e) => setBotApiKeyEnv(e.target.value)} placeholder="OPENAI_API_KEY" />
            </label>
          </div>
          <label className="fd-field">
            <span>自定义 Base URL（可选）</span>
            <input value={botBaseUrl} onChange={(e) => setBotBaseUrl(e.target.value)} placeholder="https://api.openai.com 或 http://127.0.0.1:11434" />
          </label>
          <div className="fd-dialog-foot">
            <button type="button" className="fd-btn" onClick={() => botDialogRef.current?.close()}>
              取消
            </button>
            <button type="submit" className="fd-btn fd-btn-primary">
              保存机器人
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
