import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AtSign,
  Bot,
  CheckCircle2,
  Clock,
  FolderGit2,
  GitBranch,
  GitCompare,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Workflow,
  X,
} from 'lucide-react';
import { fetchAPI, fetchLocalAPI, runStreamURL } from '../api';
import type {
  BotAgent,
  GraphNode,
  Project,
  Requirement,
  RequirementMessage,
  RunDetail,
  StageExecution,
  WorkflowRun,
  WorkflowTemplate,
  WorkspaceSession,
} from '../types';
import {
  botAvatarColor,
  executorMeta,
  flattenAINodes,
  parseTemplateGraph,
  resolveBotForNode,
} from '../utils/workflow';
import { DiffViewer } from './DiffViewer';
import { XTermPane } from './XTermPane';

interface RequirementGroupRoomProps {
  theme: 'dark' | 'light';
  coreMode: string;
  requirement: Requirement;
  project: Project | null;
  runs: WorkflowRun[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  onRefreshGlobal: () => void;
}

type DrawerTab = 'flow' | 'diff' | 'terminal';

function parseMeta(raw?: string): Record<string, any> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, any>;
  } catch {
    return {};
  }
}

function formatTime(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function statusPillClass(status?: string): string {
  switch (status) {
    case 'COMPLETED':
    case 'APPROVED':
    case 'DONE':
      return 'is-green';
    case 'RUNNING':
      return 'is-cyan';
    case 'WAITING_APPROVAL':
    case 'WAITING_REVIEW':
      return 'is-amber';
    case 'FAILED':
    case 'REJECTED':
      return 'is-red';
    default:
      return '';
  }
}

export function RequirementGroupRoom({
  theme,
  coreMode,
  requirement,
  project,
  runs,
  templates,
  bots,
  onRefreshGlobal,
}: RequirementGroupRoomProps) {
  const [messages, setMessages] = useState<RequirementMessage[]>([]);
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab | null>('flow');
  const [expandedStageUid, setExpandedStageUid] = useState<string | null>(null);

  // Composer state
  const [draft, setDraft] = useState('');
  const [mentionBotUid, setMentionBotUid] = useState<string>('');
  const [chatDryRun, setChatDryRun] = useState(true);
  const [sending, setSending] = useState(false);

  // Gate actions
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectComment, setRejectComment] = useState('');
  const [actingGate, setActingGate] = useState(false);

  // Quick start / re-run panel
  const [showRunBar, setShowRunBar] = useState(false);
  const [startTemplateUid, setStartTemplateUid] = useState(templates[0]?.uid || '');
  const [startDryRun, setStartDryRun] = useState(true);
  const [startOverrides, setStartOverrides] = useState<Record<string, string>>({});
  const [startingRun, setStartingRun] = useState(false);

  // Local worktree terminal session for this requirement
  const [localSession, setLocalSession] = useState<WorkspaceSession | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [commitDraft, setCommitDraft] = useState('');
  const [committing, setCommitting] = useState(false);

  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const msgEndRef = useRef<HTMLDivElement | null>(null);

  const reqRuns = useMemo(
    () => runs.filter((r) => r.requirementUid === requirement.uid),
    [runs, requirement.uid],
  );
  const activeRun = reqRuns[0] || null;

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3600);
  };

  const loadRoomData = useCallback(async () => {
    try {
      const [msgs, detail] = await Promise.all([
        fetchAPI<RequirementMessage[]>(`/api/v1/requirements/${requirement.uid}/messages`),
        activeRun ? fetchAPI<RunDetail>(`/api/v1/runs/${activeRun.uid}`).catch(() => null) : Promise.resolve(null),
      ]);
      setMessages(msgs);
      setRunDetail(detail);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载群聊消息失败');
    }
  }, [requirement.uid, activeRun?.uid]);

  const loadLocalSession = useCallback(async () => {
    if (coreMode === 'server') {
      setLocalSession(null);
      return;
    }
    try {
      const sessions = await fetchLocalAPI<WorkspaceSession[]>('/api/v1/sessions');
      const matched =
        sessions.find(
          (s) =>
            s.requirementUid === requirement.uid ||
            s.teamRequirementUid === requirement.uid ||
            (activeRun && s.workflowRunUid === activeRun.uid),
        ) || null;
      setLocalSession(matched);
    } catch {
      setLocalSession(null);
    }
  }, [coreMode, requirement.uid, activeRun?.uid]);

  useEffect(() => {
    setErr(null);
    setRejectOpen(false);
    setShowRunBar(false);
    loadRoomData();
    loadLocalSession();
  }, [loadRoomData, loadLocalSession]);

  // Live SSE subscription while a run is active
  useEffect(() => {
    if (!activeRun?.uid) return;
    if (activeRun.status !== 'RUNNING' && activeRun.status !== 'WAITING_APPROVAL') return;

    const es = new EventSource(runStreamURL(activeRun.uid));
    const onEvent = () => {
      loadRoomData();
    };
    es.addEventListener('stage_status', onEvent);
    es.addEventListener('gate_waiting', onEvent);
    es.addEventListener('group_message', onEvent);
    es.addEventListener('diff', onEvent);
    es.addEventListener('done', () => {
      loadRoomData();
      onRefreshGlobal();
    });
    es.addEventListener('error', () => {
      // keep fallback polling below
    });

    const poll = window.setInterval(() => {
      loadRoomData();
    }, 3000);

    return () => {
      es.close();
      window.clearInterval(poll);
    };
  }, [activeRun?.uid, activeRun?.status, loadRoomData, onRefreshGlobal]);

  useEffect(() => {
    msgEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const activeTemplate = useMemo(() => {
    if (runDetail?.template) return runDetail.template;
    if (activeRun) return templates.find((t) => t.uid === activeRun.templateUid) || null;
    return templates.find((t) => t.uid === startTemplateUid) || templates[0] || null;
  }, [runDetail, activeRun, templates, startTemplateUid]);

  const activeOverrides = useMemo<Record<string, string>>(() => {
    const raw = runDetail?.run?.nodeBotOverridesJson || activeRun?.nodeBotOverridesJson;
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, string>;
    } catch {
      return {};
    }
  }, [runDetail?.run?.nodeBotOverridesJson, activeRun?.nodeBotOverridesJson]);

  const graphNodes = useMemo(
    () => parseTemplateGraph(activeTemplate?.graphJson),
    [activeTemplate?.graphJson],
  );

  // Build group roster bots from active template + bots that have posted messages
  const groupBots = useMemo(() => {
    const map = new Map<string, BotAgent>();
    for (const node of flattenAINodes(graphNodes)) {
      const b = resolveBotForNode(node, bots, activeOverrides);
      if (b) map.set(b.uid, b);
    }
    for (const m of messages) {
      if (m.botUid) {
        const b = bots.find((x) => x.uid === m.botUid);
        if (b) map.set(b.uid, b);
      }
    }
    if (map.size === 0) {
      for (const b of bots.slice(0, 4)) map.set(b.uid, b);
    }
    return Array.from(map.values());
  }, [graphNodes, bots, activeOverrides, messages]);

  const stageByNodeKey = useMemo(() => {
    const map = new Map<string, StageExecution>();
    for (const st of runDetail?.stages || []) {
      map.set(st.nodeKey, st);
    }
    return map;
  }, [runDetail?.stages]);

  const latestDiffArtifact = useMemo(() => {
    return (runDetail?.artifacts || []).find((a) => a.kind === 'GIT_DIFF') || null;
  }, [runDetail?.artifacts]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/requirements/${requirement.uid}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content: text,
          mentionBotUid,
          dryRun: chatDryRun,
        }),
      });
      setDraft('');
      await loadRoomData();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '发送群消息失败');
    } finally {
      setSending(false);
    }
  };

  const handleGateDecision = async (decision: 'APPROVE' | 'REJECT') => {
    if (!activeRun || actingGate) return;
    setActingGate(true);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/runs/${activeRun.uid}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          comment: decision === 'REJECT' ? rejectComment.trim() : '群聊审批通过',
        }),
      });
      setRejectOpen(false);
      setRejectComment('');
      flash(decision === 'APPROVE' ? '已通过卡点，流程继续流转' : '已打回上游机器人修复');
      await loadRoomData();
      onRefreshGlobal();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '卡点操作失败');
    } finally {
      setActingGate(false);
    }
  };

  const handleStartRun = async () => {
    if (startingRun) return;
    setStartingRun(true);
    setErr(null);
    try {
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(startOverrides)) {
        if (v.trim()) cleaned[k] = v.trim();
      }
      await fetchAPI(`/api/v1/requirements/${requirement.uid}/runs`, {
        method: 'POST',
        body: JSON.stringify({
          templateUid: startTemplateUid || templates[0]?.uid || '',
          repoPath: requirement.repoPath || project?.repoPath || '',
          dryRun: startDryRun,
          nodeBotOverrides: cleaned,
        }),
      });
      setShowRunBar(false);
      flash('已启动流程编排，群内多 Agent 开始接力');
      onRefreshGlobal();
      window.setTimeout(() => loadRoomData(), 400);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '启动流程失败');
    } finally {
      setStartingRun(false);
    }
  };

  const handleCheckoutLocal = async () => {
    if (checkingOut || coreMode === 'server') return;
    setCheckingOut(true);
    setErr(null);
    try {
      const sess = await fetchLocalAPI<WorkspaceSession>('/api/v1/team/checkout', {
        method: 'POST',
        body: JSON.stringify({
          requirementUid: requirement.uid,
          repoPath: requirement.repoPath || project?.repoPath || '',
          agentCommand: 'shell',
        }),
      });
      setLocalSession(sess);
      setDrawerTab('terminal');
      flash(`已在本机创建隔离 Worktree 分支 ${sess.branchName}`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '检出本地 Worktree 失败（请确认项目已绑定有效的本机 Git 仓库路径）');
    } finally {
      setCheckingOut(false);
    }
  };

  const handleLocalCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localSession || !commitDraft.trim() || committing) return;
    setCommitting(true);
    try {
      const res = await fetchLocalAPI<{ commitSha: string }>(`/api/v1/sessions/${localSession.uid}/commit`, {
        method: 'POST',
        body: JSON.stringify({ message: commitDraft.trim() }),
      });
      setCommitDraft('');
      flash(`已提交至 ${localSession.branchName} (${res.commitSha})`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '本地 Commit 失败');
    } finally {
      setCommitting(false);
    }
  };

  const startTemplateObj = templates.find((t) => t.uid === startTemplateUid) || templates[0] || null;
  const startAINodes = useMemo(
    () => flattenAINodes(parseTemplateGraph(startTemplateObj?.graphJson)),
    [startTemplateObj],
  );

  const renderNodeStatus = (node: GraphNode) => {
    const st = stageByNodeKey.get(node.key);
    if (st) return st.status;
    if (node.type === 'parallel' && node.branches?.length) {
      const sts = node.branches.map((b) => stageByNodeKey.get(b.key)?.status || 'PENDING');
      if (sts.every((x) => x === 'COMPLETED')) return 'COMPLETED';
      if (sts.some((x) => x === 'FAILED')) return 'FAILED';
      if (sts.some((x) => x === 'RUNNING')) return 'RUNNING';
    }
    if (activeRun?.currentNodeKey === node.key) return activeRun.status;
    return 'PENDING';
  };

  return (
    <div className="group-room-shell">
      {/* Main Center Column: Group Header + Flow Stepper + Chat Stream + Composer */}
      <div className="group-room-main">
        {/* Top Header */}
        <header className="group-room-head">
          <div className="group-room-title-area">
            <div className="group-room-breadcrumb">
              <span className="pill mono">
                <FolderGit2 size={10} /> {project?.name || '未分组项目'}
              </span>
              <span className="pill mono">{requirement.code}</span>
              <span className={`pill ${statusPillClass(activeRun?.status || requirement.status)}`}>
                {activeRun?.status || requirement.status}
              </span>
              {activeRun?.branchName && (
                <span className="pill mono">
                  <GitBranch size={10} /> {activeRun.branchName}
                </span>
              )}
            </div>
            <h2 className="group-room-title">{requirement.title}</h2>
          </div>

          <div className="group-room-actions">
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setStartTemplateUid(activeRun?.templateUid || templates[0]?.uid || '');
                setShowRunBar((v) => !v);
              }}
            >
              <Play size={12} /> {activeRun ? '重跑 / 换流程' : '启动流程'}
            </button>
            <div className="drawer-toggle-group">
              <button
                type="button"
                className={`btn btn-xs ${drawerTab === 'flow' ? 'btn-ink' : ''}`}
                onClick={() => setDrawerTab((cur) => (cur === 'flow' ? null : 'flow'))}
              >
                <Workflow size={12} /> 链路图
              </button>
              <button
                type="button"
                className={`btn btn-xs ${drawerTab === 'diff' ? 'btn-ink' : ''}`}
                onClick={() => setDrawerTab((cur) => (cur === 'diff' ? null : 'diff'))}
              >
                <GitCompare size={12} /> Diff{latestDiffArtifact ? ' ●' : ''}
              </button>
              <button
                type="button"
                className={`btn btn-xs ${drawerTab === 'terminal' ? 'btn-ink' : ''}`}
                onClick={() => setDrawerTab((cur) => (cur === 'terminal' ? null : 'terminal'))}
              >
                <Terminal size={12} /> 终端
              </button>
            </div>
          </div>
        </header>

        {/* Group Roster + Compact Flow Progress Stepper */}
        <div className="group-roster-strip">
          <div className="group-roster-members">
            <span className="muted" style={{ fontSize: 11.5, marginRight: 2 }}>群成员</span>
            {groupBots.map((b) => {
              const meta = executorMeta(b.executorKind);
              const selected = mentionBotUid === b.uid;
              return (
                <button
                  key={b.uid}
                  type="button"
                  className={`roster-chip ${selected ? 'active' : ''}`}
                  title={`点击 @${b.name}（${meta.label} · ${b.provider || b.roleKey}）`}
                  onClick={() => setMentionBotUid((cur) => (cur === b.uid ? '' : b.uid))}
                >
                  <span className="roster-avatar" style={{ background: botAvatarColor(b.roleKey || b.name) }}>
                    {b.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span>{b.name}</span>
                  <span className="roster-kind">{meta.short}</span>
                </button>
              );
            })}
          </div>

          {graphNodes.length > 0 && (
            <div className="group-stepper" title="点击节点查看右侧链路详情">
              {graphNodes.map((node, idx) => {
                const st = renderNodeStatus(node);
                const isWait = st === 'WAITING_APPROVAL';
                const isDone = st === 'COMPLETED' || st === 'APPROVED';
                const isRun = st === 'RUNNING';
                const isFail = st === 'FAILED' || st === 'REJECTED';
                return (
                  <React.Fragment key={node.key}>
                    <button
                      type="button"
                      className={`stepper-node ${isDone ? 'is-done' : isWait ? 'is-wait' : isRun ? 'is-run' : isFail ? 'is-fail' : ''}`}
                      onClick={() => setDrawerTab('flow')}
                    >
                      <span className="stepper-dot">
                        {isDone ? '✓' : isWait ? '⏸' : isFail ? '!' : idx + 1}
                      </span>
                      <span>{node.name}</span>
                    </button>
                    {idx < graphNodes.length - 1 && <span className="stepper-arrow">→</span>}
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>

        {/* Inline Start / Re-run with per-node Bot Override */}
        {showRunBar && (
          <div className="group-rerun-panel">
            <div className="field-row" style={{ alignItems: 'flex-end' }}>
              <label className="field">
                <span>选择流程编排模板</span>
                <select
                  className="select"
                  value={startTemplateUid}
                  onChange={(e) => {
                    setStartTemplateUid(e.target.value);
                    setStartOverrides({});
                  }}
                >
                  {templates.map((t) => (
                    <option key={t.uid} value={t.uid}>{t.name}</option>
                  ))}
                </select>
              </label>
              <label className="checkbox-inline" style={{ paddingBottom: 8 }}>
                <input type="checkbox" checked={startDryRun} onChange={(e) => setStartDryRun(e.target.checked)} />
                <span>模拟运行 (DryRun)</span>
              </label>
              <div style={{ display: 'flex', gap: 6, paddingBottom: 2 }}>
                <button type="button" className="btn btn-xs" onClick={() => setShowRunBar(false)}>取消</button>
                <button type="button" className="btn btn-ink btn-xs" disabled={startingRun} onClick={handleStartRun}>
                  <Play size={12} /> {startingRun ? '启动中...' : '立即运行'}
                </button>
              </div>
            </div>
            {startAINodes.length > 0 && (
              <div className="rerun-node-grid">
                {startAINodes.map((n) => {
                  const eff = resolveBotForNode(n, bots, startOverrides);
                  return (
                    <label key={n.key} className="rerun-node-item">
                      <span>{n.name}</span>
                      <select
                        className="select"
                        value={startOverrides[n.key] ?? ''}
                        onChange={(e) => setStartOverrides((prev) => ({ ...prev, [n.key]: e.target.value }))}
                      >
                        <option value="">默认：{eff?.name || n.role || '自动'}</option>
                        {bots.map((b) => (
                          <option key={b.uid} value={b.uid}>
                            {b.name} [{executorMeta(b.executorKind).short}]
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {toast && <div className="toast-strip">{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}

        {/* Group Chat Message Stream */}
        <div className="group-chat-stream">
          {messages.length === 0 ? (
            <div className="group-empty-state">
              <div className="empty-state-icon">
                <Bot size={22} />
              </div>
              <strong>{requirement.title}</strong>
              <p className="muted" style={{ maxWidth: 460, margin: 0, textAlign: 'center' }}>
                {requirement.description || '还没有群聊记录。点击上方「启动流程」让多 Agent 按编排自动接力，或直接在下方 @某个机器人 开始协作。'}
              </p>
              <button
                type="button"
                className="btn btn-ink"
                onClick={() => setShowRunBar(true)}
              >
                <Play size={13} /> 选择流程模板并启动群内协作
              </button>
            </div>
          ) : (
            messages.map((m) => {
              const meta = parseMeta(m.metaJson);

              // 1. System / Stage Handoff divider
              if (m.msgKind === 'stage_event') {
                return (
                  <div key={m.uid} className="gmsg-divider">
                    <span className="gmsg-divider-pill">
                      <strong>{m.senderName}</strong> · {m.content}
                      <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                    </span>
                  </div>
                );
              }

              // 2. Human-Gate Interactive Approval Card
              if (m.msgKind === 'gate_card') {
                const isWaiting =
                  activeRun?.status === 'WAITING_APPROVAL' &&
                  (!m.runUid || m.runUid === activeRun.uid) &&
                  (!m.nodeKey || m.nodeKey === activeRun.currentNodeKey);

                return (
                  <div key={m.uid} className={`gmsg-gate-card ${isWaiting ? 'is-active' : 'is-resolved'}`}>
                    <div className="gmsg-gate-head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {isWaiting ? <ShieldAlert size={16} color="var(--amber)" /> : <ShieldCheck size={16} color="var(--green)" />}
                        <strong>人工审批卡点：{meta.stageName || m.senderName}</strong>
                        <span className={`pill ${isWaiting ? 'is-amber' : 'is-green'}`}>
                          {isWaiting ? '等待群内确认' : '已处理'}
                        </span>
                      </div>
                      <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                    </div>

                    <div className="gmsg-gate-body">
                      <div>{m.content}</div>
                      <div className="gmsg-gate-meta">
                        {meta.branchName && (
                          <span className="pill mono"><GitBranch size={10} /> {meta.branchName}</span>
                        )}
                        {meta.diffTitle && (
                          <span className="pill is-cyan mono">{meta.diffTitle}</span>
                        )}
                        {meta.rejectTarget && (
                          <span className="pill">打回目标：{meta.rejectTarget}</span>
                        )}
                      </div>
                    </div>

                    <div className="gmsg-gate-actions">
                      {isWaiting && (
                        <button
                          type="button"
                          className="btn btn-ink btn-xs"
                          disabled={actingGate}
                          onClick={() => handleGateDecision('APPROVE')}
                        >
                          <CheckCircle2 size={12} /> {actingGate ? '处理中...' : '通过并流转下一阶段'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => setDrawerTab('diff')}
                      >
                        <GitCompare size={12} /> 审阅 Diff & 行内批注
                      </button>
                      {isWaiting && (
                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          disabled={actingGate}
                          onClick={() => setRejectOpen((v) => !v)}
                        >
                          <RotateCcw size={12} /> 打回修复
                        </button>
                      )}
                      {coreMode !== 'server' && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => (localSession ? setDrawerTab('terminal') : handleCheckoutLocal())}
                        >
                          <Terminal size={12} /> 本地终端接管
                        </button>
                      )}
                    </div>

                    {isWaiting && rejectOpen && (
                      <div className="gmsg-reject-box">
                        <textarea
                          className="textarea"
                          rows={2}
                          placeholder="输入打回意见（会自动合并你在右侧 Diff 里添加的行内批注一起发给上游机器人修复）"
                          value={rejectComment}
                          onChange={(e) => setRejectComment(e.target.value)}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                          <button type="button" className="btn btn-xs" onClick={() => setRejectOpen(false)}>取消</button>
                          <button
                            type="button"
                            className="btn btn-danger btn-xs"
                            disabled={actingGate}
                            onClick={() => handleGateDecision('REJECT')}
                          >
                            确认打回修复
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              }

              // 3. User Message Bubble
              if (m.senderType === 'user') {
                return (
                  <div key={m.uid} className="gmsg-row is-user">
                    <div className="gmsg-bubble is-user">
                      <div className="gmsg-bubble-meta">
                        <strong>{m.senderName}</strong>
                        {meta.mentionBotName && <span className="pill is-violet">@{meta.mentionBotName}</span>}
                        <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                      </div>
                      <div className="gmsg-text">{m.content}</div>
                    </div>
                  </div>
                );
              }

              // 4. Agent Message Bubble
              const execInfo = executorMeta(m.executorKind);
              return (
                <div key={m.uid} className="gmsg-row is-agent">
                  <div
                    className="gmsg-avatar"
                    style={{ background: botAvatarColor(m.roleKey || m.senderName) }}
                    title={m.senderName}
                  >
                    {m.senderName.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="gmsg-bubble is-agent">
                    <div className="gmsg-bubble-meta">
                      <strong>{m.senderName}</strong>
                      {m.roleKey && <span className="pill mono">{m.roleKey}</span>}
                      <span className={`pill ${execInfo.cls}`}>{execInfo.label}</span>
                      {meta.stageName && <span className="pill">{meta.stageName}</span>}
                      {meta.durationMs > 0 && (
                        <span className="gmsg-time">
                          <Clock size={10} style={{ verticalAlign: '-1px' }} /> {meta.durationMs}ms
                        </span>
                      )}
                      <span className="gmsg-time" style={{ marginLeft: 'auto' }}>{formatTime(m.createdAt)}</span>
                    </div>
                    <div className="gmsg-text">{m.content}</div>
                    {meta.diffTitle && (
                      <div style={{ marginTop: 8 }}>
                        <button type="button" className="btn btn-xs" onClick={() => setDrawerTab('diff')}>
                          <GitCompare size={11} /> 查看已捕获代码变更：{meta.diffTitle}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <div ref={msgEndRef} />
        </div>

        {/* Bottom Group Chat Composer */}
        <form className="group-composer" onSubmit={handleSend}>
          <div className="group-composer-mentions">
            <AtSign size={12} className="muted" />
            <button
              type="button"
              className={`mention-pill ${mentionBotUid === '' ? 'active' : ''}`}
              onClick={() => setMentionBotUid('')}
            >
              仅群内留言
            </button>
            {groupBots.map((b) => (
              <button
                key={b.uid}
                type="button"
                className={`mention-pill ${mentionBotUid === b.uid ? 'active' : ''}`}
                onClick={() => setMentionBotUid(b.uid)}
              >
                @{b.name}
                <span className="muted" style={{ fontSize: 10 }}>({executorMeta(b.executorKind).short})</span>
              </button>
            ))}
            <label className="checkbox-inline" style={{ marginLeft: 'auto', fontSize: 11 }}>
              <input type="checkbox" checked={chatDryRun} onChange={(e) => setChatDryRun(e.target.checked)} />
              <span>DryRun</span>
            </label>
          </div>
          <div className="group-composer-input-row">
            <textarea
              className="textarea group-composer-textarea"
              rows={2}
              placeholder={
                mentionBotUid
                  ? `向 @${bots.find((b) => b.uid === mentionBotUid)?.name || '机器人'} 发送指令（Enter 发送，Shift+Enter 换行）`
                  : '在需求群里补充说明，或输入 @角色名 / 点击上方机器人标签唤起对应 Agent...'
              }
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
            />
            <button type="submit" className="btn btn-ink group-send-btn" disabled={sending || !draft.trim()}>
              {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
              <span>{sending ? '执行中' : '发送'}</span>
            </button>
          </div>
        </form>
      </div>

      {/* Right Context Inspector Drawer: Flow Graph / Git Diff / Local Terminal */}
      {drawerTab && (
        <aside className="group-drawer">
          <div className="group-drawer-head">
            <div className="drawer-tabs">
              <button
                type="button"
                className={`drawer-tab ${drawerTab === 'flow' ? 'active' : ''}`}
                onClick={() => setDrawerTab('flow')}
              >
                <Workflow size={13} /> 链路进度
              </button>
              <button
                type="button"
                className={`drawer-tab ${drawerTab === 'diff' ? 'active' : ''}`}
                onClick={() => setDrawerTab('diff')}
              >
                <GitCompare size={13} /> Diff 审阅
              </button>
              <button
                type="button"
                className={`drawer-tab ${drawerTab === 'terminal' ? 'active' : ''}`}
                onClick={() => setDrawerTab('terminal')}
              >
                <Terminal size={13} /> 本地终端
              </button>
            </div>
            <button type="button" className="icon-btn" onClick={() => setDrawerTab(null)} title="收起右侧抽屉">
              <X size={14} />
            </button>
          </div>

          {drawerTab === 'flow' && (
            <div className="group-drawer-body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <div>
                  <strong style={{ fontSize: 12.5 }}>{activeTemplate?.name || '尚未绑定流程'}</strong>
                  <div className="muted" style={{ fontSize: 11 }}>
                    {activeRun ? `Run ${activeRun.uid} · ${activeRun.dryRun ? 'DryRun 模拟' : '真实执行'}` : '点击左上角「启动流程」即可开始'}
                  </div>
                </div>
                <button type="button" className="icon-btn" onClick={loadRoomData} title="刷新链路状态">
                  <RefreshCw size={13} />
                </button>
              </div>

              <div className="drawer-flow-list">
                {graphNodes.map((node, idx) => {
                  const st = stageByNodeKey.get(node.key);
                  const status = renderNodeStatus(node);
                  const boundBot = node.type === 'ai' ? resolveBotForNode(node, bots, activeOverrides) : null;
                  const execInfo = boundBot ? executorMeta(boundBot.executorKind) : null;
                  const isOpen = expandedStageUid === (st?.uid || node.key);

                  return (
                    <div key={node.key} className="drawer-flow-item-wrap">
                      {idx > 0 && <div className="drawer-flow-connector" />}
                      <div
                        className={`drawer-flow-card ${status === 'WAITING_APPROVAL' ? 'is-wait' : status === 'RUNNING' ? 'is-run' : status === 'COMPLETED' ? 'is-done' : status === 'FAILED' ? 'is-fail' : ''}`}
                        onClick={() => setExpandedStageUid(isOpen ? null : st?.uid || node.key)}
                      >
                        <div className="drawer-flow-card-head">
                          <span className="pill mono">{idx + 1}</span>
                          <strong style={{ fontSize: 12.5, flex: 1 }}>{node.name}</strong>
                          <span className={`pill ${statusPillClass(status)}`}>{status}</span>
                        </div>

                        <div className="drawer-flow-card-meta">
                          {node.type === 'ai' && (
                            <>
                              <span className="pill">
                                <Bot size={10} /> {st?.botName || boundBot?.name || node.role || 'AI'}
                              </span>
                              {execInfo && <span className={`pill ${execInfo.cls}`}>{execInfo.label}</span>}
                            </>
                          )}
                          {node.type === 'auto_gate' && (
                            <span className="pill is-cyan mono">auto_gate · {node.cmd || 'test'}</span>
                          )}
                          {node.type === 'human_gate' && (
                            <span className="pill is-amber">人工审批卡点</span>
                          )}
                          {node.type === 'parallel' && (
                            <span className="pill is-green">并行 {node.branches?.length || 0} 分支</span>
                          )}
                          {st && st.durationMs > 0 && (
                            <span className="muted mono" style={{ fontSize: 11, marginLeft: 'auto' }}>{st.durationMs}ms</span>
                          )}
                        </div>

                        {node.type === 'parallel' && node.branches && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                            {node.branches.map((b) => {
                              const bst = stageByNodeKey.get(b.key);
                              const bBot = b.type === 'ai' ? resolveBotForNode(b, bots, activeOverrides) : null;
                              return (
                                <div key={b.key} className="drawer-branch-row">
                                  <span>{b.name}</span>
                                  <span className="muted">{bBot ? bBot.name : b.cmd || b.type}</span>
                                  <span className={`pill ${statusPillClass(bst?.status)}`}>{bst?.status || 'PENDING'}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {isOpen && st?.outputSummary && (
                          <pre className="drawer-stage-output">{st.outputSummary}</pre>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {drawerTab === 'diff' && (
            <div className="group-drawer-body" style={{ padding: 0 }}>
              {activeRun ? (
                <DiffViewer
                  diffArtifact={latestDiffArtifact}
                  comments={runDetail?.comments || []}
                  branchName={activeRun.branchName}
                  canRefresh={Boolean(activeRun.worktreePath)}
                  onRefreshDiff={async () => {
                    await fetchAPI(`/api/v1/runs/${activeRun.uid}/diff/refresh`, { method: 'POST', body: '{}' });
                    await loadRoomData();
                  }}
                  onAddComment={async (payload) => {
                    await fetchAPI(`/api/v1/runs/${activeRun.uid}/comments`, {
                      method: 'POST',
                      body: JSON.stringify(payload),
                    });
                    await loadRoomData();
                  }}
                  onToggleResolve={async (commentUid) => {
                    await fetchAPI(`/api/v1/runs/${activeRun.uid}/comments/${commentUid}/resolve`, {
                      method: 'POST',
                      body: '{}',
                    });
                    await loadRoomData();
                  }}
                />
              ) : (
                <div className="group-empty-state">
                  <GitCompare size={22} className="muted" />
                  <div className="muted">启动流程并产生代码变更后，这里会展示完整 Git Diff 与行内审阅批注。</div>
                </div>
              )}
            </div>
          )}

          {drawerTab === 'terminal' && (
            <div className="group-drawer-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {coreMode === 'server' ? (
                <div className="group-empty-state">
                  <AlertTriangle size={22} className="muted" />
                  <strong>浏览器直连云端模式</strong>
                  <p className="muted" style={{ textAlign: 'center', margin: 0 }}>
                    本地 PTY 终端与隔离 Worktree 需要通过 FlowDeck 桌面端使用。打开桌面端并连接当前团队服务器即可一键检出本需求分支。
                  </p>
                </div>
              ) : !localSession ? (
                <div className="group-empty-state">
                  <Terminal size={22} className="muted" />
                  <strong>本地 Worktree 终端接管</strong>
                  <p className="muted" style={{ textAlign: 'center', margin: 0 }}>
                    一键为需求 [{requirement.code}] 创建隔离 Git Worktree，在本机终端直接运行 claude / codex / git 或手动修改代码。
                  </p>
                  <button
                    type="button"
                    className="btn btn-ink"
                    disabled={checkingOut}
                    onClick={handleCheckoutLocal}
                  >
                    <Terminal size={13} /> {checkingOut ? '正在检出 Worktree...' : '检出到本地 Worktree 并打开终端'}
                  </button>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="pill is-green mono"><GitBranch size={10} /> {localSession.branchName}</span>
                    <span className="muted mono" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {localSession.worktreePath}
                    </span>
                  </div>
                  <div style={{ flex: 1, minHeight: 320, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
                    <XTermPane sessionUid={localSession.uid} initialCmd={localSession.agentCommand || 'shell'} theme={theme} />
                  </div>
                  <form onSubmit={handleLocalCommit} style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="input"
                      placeholder="输入 commit message 提交本地改动..."
                      value={commitDraft}
                      onChange={(e) => setCommitDraft(e.target.value)}
                    />
                    <button type="submit" className="btn btn-ink btn-xs" disabled={committing || !commitDraft.trim()}>
                      {committing ? '提交中' : 'Commit'}
                    </button>
                  </form>
                </>
              )}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
