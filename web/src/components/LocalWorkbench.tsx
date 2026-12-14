import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Cloud,
  Columns2,
  FolderGit2,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  Users,
} from 'lucide-react';
import { fetchAPI, fetchLocalAPI, type RemoteProfile } from '../api';
import type {
  BotAgent,
  LocalRepo,
  Requirement,
  ResolvedCapabilities,
  SessionSnapshot,
  WorkspaceSession,
} from '../types';
import { DiffViewer } from './DiffViewer';
import { XTermPane } from './XTermPane';

interface LocalWorkbenchProps {
  theme: 'dark' | 'light';
  activeSubTab: 'workspaces' | 'capabilities' | 'team_hub';
  remoteProfile: RemoteProfile | null;
  bots: BotAgent[];
  teamTasks: Requirement[];
  onSwitchToConsole: () => void;
  onOpenTeamConnect: () => void;
  onGlobalRefresh: () => void;
  onChangeSubTab: (t: 'workspaces' | 'capabilities' | 'team_hub') => void;
}

export function LocalWorkbench({
  theme,
  activeSubTab,
  remoteProfile,
  bots,
  teamTasks,
  onSwitchToConsole,
  onOpenTeamConnect,
  onGlobalRefresh,
  onChangeSubTab,
}: LocalWorkbenchProps) {
  const [repos, setRepos] = useState<LocalRepo[]>([]);
  const [sessions, setSessions] = useState<WorkspaceSession[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);

  const [paneMode, setPaneMode] = useState<'split' | 'terminal' | 'diff'>('split');
  const [leftTool, setLeftTool] = useState<'pty' | 'agent'>('pty');
  const [agentPrompt, setAgentPrompt] = useState('');
  const [agentBotUid, setAgentBotUid] = useState('');
  const [agentDryRun, setAgentDryRun] = useState(true);
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentOutput, setAgentOutput] = useState<string>('');

  const [resolved, setResolved] = useState<ResolvedCapabilities | null>(null);
  const [capTab, setCapTab] = useState<'skills' | 'mcp' | 'memories' | 'preview'>('skills');
  const [syncingTeam, setSyncingTeam] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Quick modals
  const addRepoRef = useRef<HTMLDialogElement | null>(null);
  const [newRepoPath, setNewRepoPath] = useState('');

  const newSessRef = useRef<HTMLDialogElement | null>(null);
  const [sessTitle, setSessTitle] = useState('');
  const [sessRepoPath, setSessRepoPath] = useState('');
  const [sessCmd, setSessCmd] = useState('shell');

  const commitRef = useRef<HTMLDialogElement | null>(null);
  const [commitMsg, setCommitMsg] = useState('');

  // Personal capability quick-add
  const [newMemTitle, setNewMemTitle] = useState('');
  const [newMemContent, setNewMemContent] = useState('');

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 4000);
  };

  const loadLocalState = async () => {
    try {
      const [rp, ss, res] = await Promise.all([
        fetchLocalAPI<LocalRepo[]>('/api/v1/local-repos'),
        fetchLocalAPI<WorkspaceSession[]>('/api/v1/sessions'),
        fetchLocalAPI<ResolvedCapabilities>(
          `/api/v1/capabilities/resolved${remoteProfile?.serverUrl ? `?teamUrl=${encodeURIComponent(remoteProfile.serverUrl)}` : ''}`
        ),
      ]);
      setRepos(rp);
      setSessions(ss);
      setResolved(res);
      setSelectedUid((prev) => {
        if (prev && ss.some((x) => x.uid === prev)) return prev;
        return ss[0]?.uid || null;
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载本地工作台状态失败');
    }
  };

  const loadSnapshot = async (uid: string) => {
    try {
      const snap = await fetchLocalAPI<SessionSnapshot>(`/api/v1/sessions/${uid}`);
      setSnapshot(snap);
    } catch {
      setSnapshot(null);
    }
  };

  useEffect(() => {
    loadLocalState();
  }, [remoteProfile?.serverUrl]);

  useEffect(() => {
    if (bots.length > 0 && !agentBotUid) setAgentBotUid(bots[0].uid);
  }, [bots, agentBotUid]);

  useEffect(() => {
    if (selectedUid) {
      setAgentOutput('');
      loadSnapshot(selectedUid);
    } else {
      setSnapshot(null);
    }
  }, [selectedUid]);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.uid === selectedUid) || null,
    [sessions, selectedUid]
  );

  const handleAddRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRepoPath.trim()) return;
    setErr(null);
    try {
      await fetchLocalAPI('/api/v1/local-repos', {
        method: 'POST',
        body: JSON.stringify({ repoPath: newRepoPath.trim() }),
      });
      setNewRepoPath('');
      addRepoRef.current?.close();
      flash('已添加本地 Git 仓库');
      await loadLocalState();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '添加仓库失败（请确认路径为有效 Git 仓库）');
    }
  };

  const openNewSessionModal = (repoPath = '') => {
    setSessRepoPath(repoPath);
    setSessTitle('');
    setSessCmd('shell');
    newSessRef.current?.showModal();
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const created = await fetchLocalAPI<WorkspaceSession>('/api/v1/sessions', {
        method: 'POST',
        body: JSON.stringify({
          title: sessTitle.trim() || '本地探索 Worktree',
          repoPath: sessRepoPath.trim(),
          agentCommand: sessCmd,
          mode: 'FREE',
        }),
      });
      newSessRef.current?.close();
      await loadLocalState();
      setSelectedUid(created.uid);
      onChangeSubTab('workspaces');
      flash(`已创建隔离 Worktree 分支 ${created.branchName}（已自动注入团队+个人能力上下文）`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建 Worktree 会话失败');
    }
  };

  const handleDeleteSession = async (uid: string) => {
    await fetchLocalAPI(`/api/v1/sessions/${uid}?removeWorktree=1`, { method: 'DELETE' });
    if (selectedUid === uid) setSelectedUid(null);
    await loadLocalState();
  };

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSession || !commitMsg.trim()) return;
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ commitSha: string }>(`/api/v1/sessions/${selectedSession.uid}/commit`, {
        method: 'POST',
        body: JSON.stringify({ message: commitMsg.trim() }),
      });
      setCommitMsg('');
      commitRef.current?.close();
      await loadSnapshot(selectedSession.uid);
      flash(`已在分支 ${selectedSession.branchName} 提交 (${res.commitSha})`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Commit 失败（可能暂无变更）');
    }
  };

  const handlePublishToTeam = async () => {
    if (!selectedSession) return;
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ requirement: Requirement }>(`/api/v1/sessions/${selectedSession.uid}/publish`, {
        method: 'POST',
        body: JSON.stringify({ summary: `由本地 Worktree (${selectedSession.branchName}) 发布至团队审阅` }),
      });
      await loadLocalState();
      onGlobalRefresh();
      flash(`已发布至团队审阅队列 [${res.requirement.code}]，可在 Team Console 查看与审批`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发布到团队失败');
    }
  };

  const handleRunAgent = async (e?: React.FormEvent, overridePrompt?: string) => {
    e?.preventDefault();
    const prompt = (overridePrompt ?? agentPrompt).trim();
    if (!selectedSession || !prompt || agentRunning) return;
    setAgentRunning(true);
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ output: string }>(`/api/v1/sessions/${selectedSession.uid}/agent`, {
        method: 'POST',
        body: JSON.stringify({
          botUid: agentBotUid,
          prompt,
          dryRun: agentDryRun,
        }),
      });
      setAgentOutput(res.output || '执行完成');
      setAgentPrompt('');
      await loadSnapshot(selectedSession.uid);
      flash('AI 已在当前 Worktree 执行完成并刷新右侧 Diff');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'AI 执行失败');
    } finally {
      setAgentRunning(false);
    }
  };

  const handleSyncFromTeam = async () => {
    if (!remoteProfile) {
      onOpenTeamConnect();
      return;
    }
    setSyncingTeam(true);
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ syncedSkills: number; syncedMcpTools: number; syncedMemories: number }>('/api/v1/team/sync', {
        method: 'POST',
        body: JSON.stringify({ serverUrl: remoteProfile.serverUrl, token: remoteProfile.token }),
      });
      await loadLocalState();
      flash(`已从团队同步：Skills ${res.syncedSkills} · MCP ${res.syncedMcpTools} · 记忆 ${res.syncedMemories}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '同步团队能力失败');
    } finally {
      setSyncingTeam(false);
    }
  };

  const handleCheckoutTeamTask = async (req: Requirement) => {
    setErr(null);
    try {
      const sess = await fetchLocalAPI<WorkspaceSession>('/api/v1/team/checkout', {
        method: 'POST',
        body: JSON.stringify({
          requirementUid: req.uid,
          repoPath: req.repoPath || repos[0]?.repoPath || '',
          agentCommand: 'shell',
        }),
      });
      await loadLocalState();
      setSelectedUid(sess.uid);
      onChangeSubTab('workspaces');
      flash(`已将团队任务 [${req.code}] 检出到本地 Worktree (${sess.branchName})`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Checkout 到本地 Worktree 失败');
    }
  };

  const handleAddPersonalMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemTitle.trim() || !newMemContent.trim()) return;
    await fetchLocalAPI('/api/v1/memories', {
      method: 'POST',
      body: JSON.stringify({ scope: 'PERSONAL', layer: 'PERSONAL', title: newMemTitle.trim(), content: newMemContent.trim(), pinned: true }),
    });
    setNewMemTitle('');
    setNewMemContent('');
    await loadLocalState();
    flash('已添加个人私有记忆（自动叠加在团队记忆之后注入 Worktree）');
  };

  const handleContributeMemory = async (uid: string) => {
    await fetchAPI(`/api/v1/memories/${uid}/promote`, { method: 'POST', body: '{}' });
    await loadLocalState();
    flash('已投稿沉淀到团队记忆库');
  };

  const diffArtifact = useMemo(() => {
    if (!snapshot?.diff) return null;
    return {
      uid: 'live_diff',
      requirementUid: snapshot.session.uid,
      spaceUid: 'local',
      scope: 'PERSONAL' as const,
      kind: 'GIT_DIFF',
      title: `Worktree Diff (${snapshot.diff.filesChanged} files, +${snapshot.diff.additions}/-${snapshot.diff.deletions})`,
      content: snapshot.diff.unifiedDiff || '',
      createdAt: snapshot.session.createdAt,
    };
  }, [snapshot]);

  const unresolvedCount = (snapshot?.comments || []).filter((c) => !c.resolved).length;

  // ==================== View 2: Capabilities Overlay ====================
  if (activeSubTab === 'capabilities') {
    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <Sparkles size={15} />
            <h2 className="ws-title">能力叠加层（Team 下发基线 + Local 个人覆盖）</h2>
            {remoteProfile ? (
              <span className="pill is-green">已连接团队：{remoteProfile.serverUrl}</span>
            ) : (
              <span className="pill">纯本地模式（可随时连接团队拉取共享能力）</span>
            )}
          </div>
          <div className="ws-topbar-right">
            <button type="button" className="btn btn-ink" onClick={handleSyncFromTeam} disabled={syncingTeam}>
              <Cloud size={12} /> {syncingTeam ? '同步中...' : remoteProfile ? '立即同步团队能力' : '连接团队服务器'}
            </button>
            <button type="button" className="btn" onClick={onSwitchToConsole}>
              打开 Team Console 治理 →
            </button>
          </div>
        </div>

        <div className="ws-subbar">
          <div className="ws-pane-tabs">
            {([
              ['skills', `Skills (${resolved?.skills.length || 0})`],
              ['mcp', `MCP 工具 (${resolved?.mcpTools.length || 0})`],
              ['memories', `三层记忆 (${resolved?.memories.length || 0})`],
              ['preview', 'Worktree 自动注入预览 (.flowdeck/)'],
            ] as const).map(([k, lbl]) => (
              <button key={k} type="button" className={`ws-tab ${capTab === k ? 'active' : ''}`} onClick={() => setCapTab(k)}>
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {toast && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}

        <div className="page-scroll">
          {capTab === 'skills' && (
            <div className="panel-box">
              <strong>生效中的 Skills（启动本机 Claude / Codex / Agent 时自动挂载）</strong>
              {(resolved?.skills || []).map((sk) => (
                <div key={sk.uid} style={{ padding: '10px 0', borderTop: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span className={`pill ${sk.scope === 'TEAM' || sk.teamSynced ? 'is-blue' : 'is-violet'}`}>
                      {sk.scope === 'TEAM' || sk.teamSynced ? 'Team 统管' : 'Local 个人'}
                    </span>
                    <strong>{sk.name}</strong>
                    <span className="mono muted">{sk.code}</span>
                  </div>
                  <div className="muted">{sk.description}</div>
                </div>
              ))}
            </div>
          )}

          {capTab === 'mcp' && (
            <div className="panel-box">
              <strong>生效中的 HTTP→MCP 工具（团队统一维护接口与鉴权，本地零配置直连）</strong>
              {(resolved?.mcpTools || []).map((tl) => (
                <div key={tl.uid} style={{ padding: '10px 0', borderTop: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className={`pill ${tl.scope === 'TEAM' || tl.teamSynced ? 'is-blue' : 'is-violet'}`}>
                      {tl.scope === 'TEAM' || tl.teamSynced ? 'Team 网关' : 'Local 私有'}
                    </span>
                    <span className="pill mono">{tl.method}</span>
                    <strong className="mono">{tl.name}</strong>
                    <span className="mono muted">{tl.urlTemplate}</span>
                  </div>
                  <div className="muted" style={{ marginTop: 4 }}>{tl.description}</div>
                </div>
              ))}
            </div>
          )}

          {capTab === 'memories' && (
            <>
              <form className="panel-box" onSubmit={handleAddPersonalMemory}>
                <strong>添加个人私有记忆（叠加在团队基线之后，支持随时投稿沉淀给团队）</strong>
                <div className="field-row">
                  <input className="input" value={newMemTitle} onChange={(e) => setNewMemTitle(e.target.value)} placeholder="个人偏好或避坑标题" required />
                  <input className="input" style={{ flex: 2 }} value={newMemContent} onChange={(e) => setNewMemContent(e.target.value)} placeholder="内容..." required />
                  <button type="submit" className="btn btn-ink">
                    <Plus size={12} /> 添加个人记忆
                  </button>
                </div>
              </form>
              <div className="panel-box">
                {(resolved?.memories || []).map((m) => (
                  <div key={m.uid} style={{ padding: '10px 0', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                        <span className={`pill ${m.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>{m.layer || m.scope}</span>
                        <strong>{m.title}</strong>
                      </div>
                      <div className="muted">{m.content}</div>
                    </div>
                    {m.scope === 'PERSONAL' && !m.promotedToUid && (
                      <button type="button" className="btn btn-xs" onClick={() => handleContributeMemory(m.uid)}>
                        <ArrowUpRight size={11} /> 投稿到团队
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {capTab === 'preview' && (
            <>
              <div className="panel-box">
                <strong>自动注入到每个本地 Worktree 的 MCP 配置（`.flowdeck/mcp-gateway.json`，已自动排除出 Git Diff）</strong>
                <pre className="artifact-pre">{resolved?.generatedMcpJson || '{}'}</pre>
              </div>
              <div className="panel-box">
                <strong>自动合成的团队+个人上下文（`.flowdeck/context.md`）</strong>
                <pre className="artifact-pre">{resolved?.generatedContextMd || ''}</pre>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  // ==================== View 3: Lightweight Team Hub ====================
  if (activeSubTab === 'team_hub') {
    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <Users size={15} />
            <h2 className="ws-title">团队协同任务池（一键 Checkout 到本地 Worktree 开发）</h2>
          </div>
          <div className="ws-topbar-right">
            <button type="button" className="btn btn-ink" onClick={onSwitchToConsole}>
              进入完整 Team Console →
            </button>
          </div>
        </div>
        {toast && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}

        <div className="page-scroll">
          {teamTasks.length === 0 ? (
            <div className="empty-state">
              <Users size={24} />
              <span>当前暂无团队任务。可在 Team Console 创建或通过 GitHub/Gitee Webhook 自动收口。</span>
            </div>
          ) : (
            teamTasks.map((req) => (
              <div key={req.uid} className="panel-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="pill mono">{req.code}</span>
                    <strong>{req.title}</strong>
                    <span className={`pill ${req.status === 'WAITING_REVIEW' ? 'is-amber' : req.status === 'DONE' ? 'is-green' : 'is-blue'}`}>
                      {req.status}
                    </span>
                  </div>
                  <button type="button" className="btn btn-ink btn-xs" onClick={() => handleCheckoutTeamTask(req)}>
                    <GitBranch size={11} /> 在本地开 Worktree 开发
                  </button>
                </div>
                {req.description && <div className="muted">{req.description}</div>}
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  // ==================== View 1 (Default): Orca-Style Worktree Workbench ====================
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      {/* Clean Orca Left Sidebar: Local Repos -> Parallel Worktree Sessions */}
      <aside className="ide-sidebar" aria-label="本地仓库与并行 Worktree">
        <div className="sidebar-top">
          <div className="sidebar-title-row">
            <span className="sidebar-title">Worktrees ({sessions.length})</span>
            <div style={{ display: 'inline-flex', gap: 2 }}>
              <button type="button" className="icon-btn" title="添加本地 Git 仓库" onClick={() => addRepoRef.current?.showModal()}>
                <FolderPlus size={14} />
              </button>
              <button type="button" className="icon-btn" title="新建 Worktree 会话" onClick={() => openNewSessionModal(repos[0]?.repoPath || '')}>
                <Plus size={15} />
              </button>
            </div>
          </div>

          <button type="button" className="btn btn-ink" style={{ width: '100%' }} onClick={() => openNewSessionModal(repos[0]?.repoPath || '')}>
            <Plus size={13} /> 新建并行 Worktree
          </button>
        </div>

        <div className="sidebar-tree">
          {/* Registered Local Repos */}
          {repos.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <div className="sidebar-title" style={{ padding: '4px 6px' }}>已挂载仓库</div>
              {repos.map((rp) => (
                <div key={rp.uid} className="tree-project-head" onClick={() => openNewSessionModal(rp.repoPath)}>
                  <FolderGit2 size={13} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rp.name}</span>
                  <span className="muted mono" style={{ fontSize: 10 }}>{rp.baseBranch}</span>
                  <span className="tree-project-actions">
                    <Plus size={12} />
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Active Parallel Worktree Sessions */}
          <div className="sidebar-title" style={{ padding: '4px 6px' }}>活跃会话</div>
          {sessions.length === 0 ? (
            <div className="empty-state" style={{ padding: '20px 10px' }}>
              <Terminal size={20} />
              <span className="muted" style={{ fontSize: 11.5 }}>
                点击上方「新建并行 Worktree」秒开独立分支与交互式终端，无需先建需求单。
              </span>
            </div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.uid}
                className={`tree-item ${selectedUid === s.uid ? 'active' : ''}`}
                onClick={() => setSelectedUid(s.uid)}
                role="button"
                tabIndex={0}
              >
                <div className="tree-item-top">
                  <span className={`dot ${s.status === 'WAITING_REVIEW' ? 'is-waiting' : 'is-done'}`} />
                  <span className="mono muted">{s.repoName}</span>
                  <span className={`pill ${s.mode === 'TEAM_TASK' ? 'is-blue' : ''}`} style={{ marginLeft: 'auto', fontSize: 9.5, padding: '0 5px' }}>
                    {s.mode === 'TEAM_TASK' ? s.requirementCode || 'Team' : 'Local'}
                  </span>
                </div>
                <div className="tree-item-title">{s.title}</div>
                <div className="tree-item-meta mono" style={{ justifyContent: 'space-between' }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.branchName}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 18, height: 18 }}
                    title="关闭并清理 Worktree"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteSession(s.uid);
                    }}
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Main Split-Pane Orca Workspace */}
      <div className="page-shell">
        {!selectedSession ? (
          <div className="empty-state" style={{ flex: 1 }}>
            <Layers size={30} />
            <strong style={{ color: 'var(--text)', fontSize: 15 }}>FlowDeck 本地多 Agent Worktree 工作台</strong>
            <span className="muted" style={{ maxWidth: 460 }}>
              零阻力开启多个隔离 Git Worktree，内置真实交互式终端（直接运行 claude / codex / zsh）与实时行内 Diff 批注；连上团队后自动叠加公司 MCP、Skills 与规范记忆。
            </span>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button type="button" className="btn btn-ink" onClick={() => openNewSessionModal(repos[0]?.repoPath || '')}>
                <Plus size={13} /> 新建 Worktree 会话
              </button>
              <button type="button" className="btn" onClick={() => addRepoRef.current?.showModal()}>
                <FolderPlus size={13} /> 添加本地 Git 仓库
              </button>
              <button type="button" className="btn" onClick={() => onChangeSubTab('team_hub')}>
                <Users size={13} /> 从团队任务认领
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ws-topbar">
              <div className="ws-topbar-left">
                <h2 className="ws-title">{selectedSession.title}</h2>
                <span className="pill is-cyan mono">
                  <GitBranch size={11} /> {selectedSession.branchName}
                </span>
                <span className={`pill ${selectedSession.mode === 'TEAM_TASK' ? 'is-blue' : 'is-violet'}`}>
                  {selectedSession.mode === 'TEAM_TASK' ? `团队任务 ${selectedSession.requirementCode}` : '本地自由模式'}
                </span>
              </div>
              <div className="ws-topbar-right">
                <button type="button" className="btn btn-xs" onClick={() => loadSnapshot(selectedSession.uid)}>
                  <RefreshCw size={11} /> 刷新 Diff
                </button>
                <button type="button" className="btn btn-xs" onClick={() => commitRef.current?.showModal()}>
                  <GitCommitHorizontal size={12} /> Commit
                </button>
                <button type="button" className="btn btn-ink btn-xs" onClick={handlePublishToTeam}>
                  <ArrowUpRight size={12} /> 发布到团队审阅
                </button>
              </div>
            </div>

            <div className="ws-subbar">
              <div className="ws-pane-tabs">
                <button type="button" className={`ws-tab ${paneMode === 'split' ? 'active' : ''}`} onClick={() => setPaneMode('split')}>
                  <Columns2 size={13} /> 分屏（终端 + Diff）
                </button>
                <button type="button" className={`ws-tab ${paneMode === 'terminal' ? 'active' : ''}`} onClick={() => setPaneMode('terminal')}>
                  <Terminal size={13} /> 仅交互终端
                </button>
                <button type="button" className={`ws-tab ${paneMode === 'diff' ? 'active' : ''}`} onClick={() => setPaneMode('diff')}>
                  <GitCompare size={13} /> 仅 Diff ({snapshot?.diff?.filesChanged || 0})
                </button>
              </div>
              <span className="muted mono" style={{ fontSize: 11 }}>{selectedSession.worktreePath}</span>
            </div>

            {toast && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{toast}</div>}
            {err && <div className="alert-strip">{err}</div>}

            <div className={`ws-split ${paneMode === 'split' ? '' : 'is-single'}`}>
              {(paneMode === 'split' || paneMode === 'terminal') && (
                <div className="ws-pane">
                  <div className="ws-pane-head">
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <button
                        type="button"
                        className={`ws-tab ${leftTool === 'pty' ? 'active' : ''}`}
                        style={{ padding: '2px 8px', fontSize: 11.5 }}
                        onClick={() => setLeftTool('pty')}
                      >
                        <Terminal size={12} /> 真实 PTY 终端
                      </button>
                      <button
                        type="button"
                        className={`ws-tab ${leftTool === 'agent' ? 'active' : ''}`}
                        style={{ padding: '2px 8px', fontSize: 11.5 }}
                        onClick={() => setLeftTool('agent')}
                      >
                        <Bot size={12} /> AI 助手指令
                      </button>
                    </div>
                    <span className="mono muted" style={{ fontSize: 10.5 }}>.flowdeck/ 能力已注入</span>
                  </div>

                  {leftTool === 'pty' ? (
                    <XTermPane
                      key={selectedSession.uid}
                      sessionUid={selectedSession.uid}
                      initialCmd={selectedSession.agentCommand}
                      theme={theme}
                    />
                  ) : (
                    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                      <div className="ws-pane-scroll">
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                          <select className="select" value={agentBotUid} onChange={(e) => setAgentBotUid(e.target.value)}>
                            {bots.map((b) => (
                              <option key={b.uid} value={b.uid}>
                                {b.name} ({b.executorKind})
                              </option>
                            ))}
                          </select>
                          <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
                            <input type="checkbox" checked={agentDryRun} onChange={(e) => setAgentDryRun(e.target.checked)} />
                            演练沙箱
                          </label>
                          {unresolvedCount > 0 && (
                            <button
                              type="button"
                              className="btn btn-ink btn-xs"
                              disabled={agentRunning}
                              onClick={() => handleRunAgent(undefined, '请逐条处理右侧所有未解决的行内 Diff 批注并更新代码')}
                            >
                              <Play size={11} /> 按 {unresolvedCount} 条批注自动修复
                            </button>
                          )}
                        </div>
                        {agentOutput ? (
                          <pre className="artifact-pre">{agentOutput}</pre>
                        ) : (
                          <div className="muted">
                            在此输入编码/审查指令，系统会自动携带「团队+个人能力叠加层」与右侧所有未解决的行内 Diff 批注，直接在当前 Worktree 中执行。
                          </div>
                        )}
                      </div>
                      <form className="chat-composer" onSubmit={handleRunAgent}>
                        <input
                          className="input"
                          style={{ flex: 1 }}
                          value={agentPrompt}
                          onChange={(e) => setAgentPrompt(e.target.value)}
                          placeholder="给当前 Worktree 的 AI 下达指令..."
                        />
                        <button type="submit" className="btn btn-ink" disabled={agentRunning || !agentPrompt.trim()}>
                          {agentRunning ? <Loader2 size={13} className="spin" /> : <Send size={13} />} 执行
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              )}

              {(paneMode === 'split' || paneMode === 'diff') && (
                <div className="ws-pane">
                  <div className="ws-pane-head">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <GitCompare size={13} /> 实时 Worktree Diff & 行内批注
                    </span>
                    <span className="mono muted">
                      {snapshot?.diff?.filesChanged || 0} files · +{snapshot?.diff?.additions || 0}/-{snapshot?.diff?.deletions || 0}
                    </span>
                  </div>
                  <div className="ws-pane-scroll">
                    <DiffViewer
                      diffArtifact={diffArtifact}
                      comments={snapshot?.comments || []}
                      branchName={selectedSession.branchName}
                      canRefresh
                      onRefreshDiff={() => loadSnapshot(selectedSession.uid)}
                      onAddComment={async (p) => {
                        await fetchLocalAPI(`/api/v1/sessions/${selectedSession.uid}/comments`, {
                          method: 'POST',
                          body: JSON.stringify(p),
                        });
                        await loadSnapshot(selectedSession.uid);
                      }}
                      onToggleResolve={async (cmtUid) => {
                        await fetchLocalAPI(`/api/v1/runs/${selectedSession.uid}/comments/${cmtUid}/resolve`, {
                          method: 'POST',
                          body: '{}',
                        });
                        await loadSnapshot(selectedSession.uid);
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Add Local Git Repo Dialog */}
      <dialog ref={addRepoRef} className="ide-dialog" onClick={(e) => e.target === addRepoRef.current && addRepoRef.current?.close()}>
        <form className="dialog-body" onSubmit={handleAddRepo}>
          <h3>添加本地 Git 仓库</h3>
          <label className="field">
            <span>本地 Git 仓库绝对路径</span>
            <input className="input mono" value={newRepoPath} onChange={(e) => setNewRepoPath(e.target.value)} placeholder="/Users/you/project/your-repo" required />
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => addRepoRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">添加仓库</button>
          </div>
        </form>
      </dialog>

      {/* New Worktree Session Dialog */}
      <dialog ref={newSessRef} className="ide-dialog" onClick={(e) => e.target === newSessRef.current && newSessRef.current?.close()}>
        <form className="dialog-body" onSubmit={handleCreateSession}>
          <h3>新建本地并行 Worktree 会话</h3>
          <label className="field">
            <span>会话名称（不需要建需求单，随时开干）</span>
            <input className="input" value={sessTitle} onChange={(e) => setSessTitle(e.target.value)} placeholder="如：优化 Diff 渲染 / 排查内存泄漏" />
          </label>
          <label className="field">
            <span>目标本地 Git 仓库（留空则自动创建本地临时 Git 沙箱）</span>
            <input className="input mono" value={sessRepoPath} onChange={(e) => setSessRepoPath(e.target.value)} placeholder="/Users/you/project/repo 或留空使用沙箱" />
          </label>
          <label className="field">
            <span>终端默认启动命令</span>
            <select className="select" value={sessCmd} onChange={(e) => setSessCmd(e.target.value)}>
              <option value="shell">默认交互 Shell (zsh / bash)</option>
              <option value="claude">直接启动 Claude Code CLI</option>
              <option value="codex">直接启动 Codex CLI</option>
              <option value="gemini">直接启动 Gemini CLI</option>
            </select>
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => newSessRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">创建 Worktree</button>
          </div>
        </form>
      </dialog>

      {/* Commit Worktree Dialog */}
      <dialog ref={commitRef} className="ide-dialog" onClick={(e) => e.target === commitRef.current && commitRef.current?.close()}>
        <form className="dialog-body" onSubmit={handleCommit}>
          <h3>提交当前 Worktree 变更</h3>
          <p className="muted" style={{ margin: 0 }}>分支：<code className="mono">{selectedSession?.branchName}</code></p>
          <label className="field">
            <span>Commit Message</span>
            <input className="input" value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} placeholder="feat: implement feature" required />
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => commitRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">提交 Commit</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
