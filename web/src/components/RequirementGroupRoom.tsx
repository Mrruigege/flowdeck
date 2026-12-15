import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AtSign,
  Bot,
  CheckCircle2,
  GitBranch,
  GitCompare,
  GitMerge,
  Loader2,
  Maximize2,
  Minimize2,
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
import { fetchAPI, fetchLocalAPI, runStreamURL, streamPostSSE } from '../api';
import type {
  BotAgent,
  GraphNode,
  Project,
  Requirement,
  RequirementMessage,
  RunDetail,
  StageExecution,
  ToolStep,
  WorkflowRun,
  WorkflowTemplate,
  WorkspaceSession,
} from '../types';
import {
  botAvatarColor,
  flattenAINodes,
  parseTemplateGraph,
  resolveBotForNode,
} from '../utils/workflow';
import {
  AgentStreamCard,
  applyToolResult,
  upsertToolStep,
  type AgentCardStatus,
} from './AgentStreamCard';
import { DiffViewer } from './DiffViewer';
import { XTermPane } from './XTermPane';

interface LiveCardState {
  key: string;
  botName: string;
  roleKey?: string;
  stageName?: string;
  status: AgentCardStatus;
  content: string;
  thinking: string;
  toolSteps: ToolStep[];
  promptTokens?: number;
  completionTokens?: number;
}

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
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function statusMeta(status?: string): { label: string; cls: string } {
  switch (status) {
    case 'COMPLETED':
    case 'APPROVED':
    case 'DONE':
      return { label: '已完成', cls: 'is-green' };
    case 'RUNNING':
      return { label: '运行中', cls: 'is-cyan' };
    case 'WAITING_APPROVAL':
    case 'WAITING_REVIEW':
      return { label: '待确认', cls: 'is-amber' };
    case 'FAILED':
      return { label: '执行失败', cls: 'is-red' };
    case 'REJECTED':
      return { label: '已打回', cls: 'is-red' };
    default:
      return { label: '待启动', cls: '' };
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
  // Default CLOSED so the chat room is spacious and clean on open!
  const [drawerTab, setDrawerTab] = useState<DrawerTab | null>(null);
  const [drawerWide, setDrawerWide] = useState(false);
  const [expandedStageUid, setExpandedStageUid] = useState<string | null>(null);

  // Composer & @mention state
  const [draft, setDraft] = useState('');
  const [mentionBotUid, setMentionBotUid] = useState<string>('');
  const [mentionPopupOpen, setMentionPopupOpen] = useState(false);
  const [mentionFilter, setMentionFilter] = useState('');
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Gate actions & Apply-to-Repo
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectComment, setRejectComment] = useState('');
  const [actingGate, setActingGate] = useState(false);
  const [applyingRepo, setApplyingRepo] = useState(false);

  // Quick start / switch template bar (no bot overrides, no DryRun)
  const [showRunBar, setShowRunBar] = useState(false);
  const [startTemplateUid, setStartTemplateUid] = useState(templates[0]?.uid || '');
  const [startingRun, setStartingRun] = useState(false);

  // Local worktree terminal session
  const [localSession, setLocalSession] = useState<WorkspaceSession | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [commitDraft, setCommitDraft] = useState('');
  const [committing, setCommitting] = useState(false);

  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [liveMentionCard, setLiveMentionCard] = useState<LiveCardState | null>(null);
  const [liveStageCards, setLiveStageCards] = useState<Record<string, LiveCardState>>({});
  const msgEndRef = useRef<HTMLDivElement | null>(null);

  const reqRuns = useMemo(
    () => runs.filter((r) => r.requirementUid === requirement.uid),
    [runs, requirement.uid],
  );
  const activeRun = reqRuns[0] || null;
  // Always prefer fresh runDetail.run over potentially stale runs[] prop!
  const liveRun = runDetail?.run && activeRun && runDetail.run.uid === activeRun.uid ? runDetail.run : activeRun;

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3400);
  };

  const loadRoomData = useCallback(async () => {
    try {
      const [msgs, detail] = await Promise.all([
        fetchAPI<RequirementMessage[]>(`/api/v1/requirements/${requirement.uid}/messages`),
        activeRun ? fetchAPI<RunDetail>(`/api/v1/runs/${activeRun.uid}`).catch(() => null) : Promise.resolve(null),
      ]);
      setMessages(msgs);
      setRunDetail(detail);
      if (detail?.run && activeRun && detail.run.status !== activeRun.status) {
        onRefreshGlobal();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载消息失败');
    }
  }, [requirement.uid, activeRun?.uid, activeRun?.status, onRefreshGlobal]);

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
    setMentionPopupOpen(false);
    setLiveMentionCard(null);
    setLiveStageCards({});
    loadRoomData();
    loadLocalSession();
  }, [loadRoomData, loadLocalSession]);

  // Close drawer with Escape
  useEffect(() => {
    if (!drawerTab) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setDrawerTab(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerTab]);

  // Live SSE subscription while a run is active — streams workflow AI stages as cc-connect cards!
  useEffect(() => {
    if (!liveRun?.uid) return;
    if (liveRun.status !== 'RUNNING' && liveRun.status !== 'WAITING_APPROVAL') return;

    const es = new EventSource(runStreamURL(liveRun.uid));

    const parseEv = (raw: MessageEvent): { stageUid?: string; nodeKey?: string; content?: string; meta?: Record<string, any> } | null => {
      try {
        return JSON.parse(raw.data);
      } catch {
        return null;
      }
    };

    const ensureCardKey = (ev: { stageUid?: string; nodeKey?: string }) => ev.stageUid || ev.nodeKey || 'stage';

    es.addEventListener('stage_status', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      const st = ev?.meta?.stageStatus;
      if (ev && st === 'RUNNING' && ev.meta?.botName) {
        const key = ensureCardKey(ev);
        setLiveStageCards((prev) => ({
          ...prev,
          [key]: prev[key] || {
            key,
            botName: String(ev.meta?.botName || 'AI 机器人'),
            roleKey: String(ev.meta?.roleKey || ''),
            stageName: String(ev.meta?.stageName || ev.nodeKey || ''),
            status: 'thinking',
            content: '',
            thinking: '',
            toolSteps: [],
          },
        }));
      } else if (ev && (st === 'COMPLETED' || st === 'FAILED')) {
        const key = ensureCardKey(ev);
        setLiveStageCards((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
      loadRoomData();
    });

    es.addEventListener('thinking', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev?.content || ev.content.startsWith('[stderr]')) return;
      const key = ensureCardKey(ev);
      setLiveStageCards((prev) => {
        const cur = prev[key];
        if (!cur) return prev;
        return {
          ...prev,
          [key]: {
            ...cur,
            status: cur.content ? 'streaming' : 'thinking',
            thinking: cur.thinking + ev.content,
          },
        };
      });
    });

    es.addEventListener('tool_call', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev || ev.meta?.internal) return;
      const key = ensureCardKey(ev);
      setLiveStageCards((prev) => {
        const cur = prev[key];
        if (!cur) return prev;
        return {
          ...prev,
          [key]: {
            ...cur,
            status: 'tool',
            toolSteps: upsertToolStep(cur.toolSteps, {
              id: ev.meta?.id,
              kind: ev.meta?.kind || 'tool',
              server: ev.meta?.server,
              name: ev.meta?.tool || ev.content || 'tool',
              summary: ev.meta?.summary,
              status: ev.meta?.status || 'running',
            }),
          },
        };
      });
    });

    es.addEventListener('tool_result', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev) return;
      const key = ensureCardKey(ev);
      setLiveStageCards((prev) => {
        const cur = prev[key];
        if (!cur) return prev;
        return {
          ...prev,
          [key]: {
            ...cur,
            toolSteps: applyToolResult(cur.toolSteps, {
              id: ev.meta?.id,
              status: ev.meta?.status,
              isError: Boolean(ev.meta?.isError),
              output: ev.content,
            }),
          },
        };
      });
    });

    es.addEventListener('text', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev?.content) return;
      const key = ensureCardKey(ev);
      setLiveStageCards((prev) => {
        const cur = prev[key] || {
          key,
          botName: 'AI 机器人',
          stageName: ev.nodeKey || '',
          status: 'streaming' as AgentCardStatus,
          content: '',
          thinking: '',
          toolSteps: [],
        };
        return {
          ...prev,
          [key]: {
            ...cur,
            status: 'streaming',
            content: cur.content + ev.content,
          },
        };
      });
    });

    es.addEventListener('gate_waiting', () => {
      loadRoomData();
      onRefreshGlobal();
    });
    es.addEventListener('diff', () => loadRoomData());
    es.addEventListener('group_message', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (ev?.stageUid) {
        setLiveStageCards((prev) => {
          if (!prev[ev.stageUid!]) return prev;
          const next = { ...prev };
          delete next[ev.stageUid!];
          return next;
        });
      }
      loadRoomData();
    });
    es.addEventListener('done', () => {
      setLiveStageCards({});
      loadRoomData();
      onRefreshGlobal();
    });

    const poll = window.setInterval(() => {
      loadRoomData();
    }, 4500);

    return () => {
      es.close();
      window.clearInterval(poll);
    };
  }, [liveRun?.uid, liveRun?.status, loadRoomData, onRefreshGlobal]);

  const liveStageList = useMemo(() => Object.values(liveStageCards), [liveStageCards]);

  useEffect(() => {
    msgEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, liveMentionCard?.content, liveMentionCard?.toolSteps.length, liveStageList.length]);

  const activeTemplate = useMemo(() => {
    if (runDetail?.template) return runDetail.template;
    if (activeRun) return templates.find((t) => t.uid === activeRun.templateUid) || null;
    return templates.find((t) => t.uid === startTemplateUid) || templates[0] || null;
  }, [runDetail, activeRun, templates, startTemplateUid]);

  const graphNodes = useMemo(
    () => parseTemplateGraph(activeTemplate?.graphJson),
    [activeTemplate?.graphJson],
  );

  // Bots available to @mention: prioritize bots in this template, then remaining local bots
  const mentionableBots = useMemo(() => {
    const ordered: BotAgent[] = [];
    const seen = new Set<string>();
    for (const node of flattenAINodes(graphNodes)) {
      const b = resolveBotForNode(node, bots);
      if (b && !seen.has(b.uid)) {
        seen.add(b.uid);
        ordered.push(b);
      }
    }
    for (const b of bots) {
      if (b.executorKind !== 'remote_runner' && !seen.has(b.uid)) {
        seen.add(b.uid);
        ordered.push(b);
      }
    }
    return ordered;
  }, [graphNodes, bots]);

  const filteredMentionBots = useMemo(() => {
    const kw = mentionFilter.trim().toLowerCase();
    if (!kw) return mentionableBots;
    return mentionableBots.filter(
      (b) => b.name.toLowerCase().includes(kw) || b.roleKey.toLowerCase().includes(kw),
    );
  }, [mentionableBots, mentionFilter]);

  const selectedMentionBot = useMemo(
    () => mentionableBots.find((b) => b.uid === mentionBotUid) || bots.find((b) => b.uid === mentionBotUid) || null,
    [mentionableBots, bots, mentionBotUid],
  );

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

  const renderNodeStatus = (node: GraphNode) => {
    const st = stageByNodeKey.get(node.key);
    if (st) return st.status;
    if (node.type === 'parallel' && node.branches?.length) {
      const sts = node.branches.map((b) => stageByNodeKey.get(b.key)?.status || 'PENDING');
      if (sts.every((x) => x === 'COMPLETED')) return 'COMPLETED';
      if (sts.some((x) => x === 'FAILED')) return 'FAILED';
      if (sts.some((x) => x === 'RUNNING')) return 'RUNNING';
    }
    if (liveRun?.currentNodeKey === node.key) return liveRun.status;
    return 'PENDING';
  };

  // Concise progress label for the top bar (e.g. "2/4 · 编码实现")
  const progressBadge = useMemo(() => {
    if (graphNodes.length === 0) return null;
    const doneCount = graphNodes.filter((n) => {
      const s = renderNodeStatus(n);
      return s === 'COMPLETED' || s === 'APPROVED';
    }).length;
    const curNode =
      graphNodes.find((n) => n.key === liveRun?.currentNodeKey) ||
      graphNodes.find((n) => renderNodeStatus(n) === 'RUNNING' || renderNodeStatus(n) === 'WAITING_APPROVAL') ||
      graphNodes[Math.min(doneCount, graphNodes.length - 1)];
    return {
      doneCount,
      total: graphNodes.length,
      currentName: curNode?.name || '',
    };
  }, [graphNodes, stageByNodeKey, liveRun]);

  // Identify the exact latest gate_card message waiting for approval on liveRun
  const latestWaitingGateMsgUid = useMemo(() => {
    if (liveRun?.status !== 'WAITING_APPROVAL') return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (
        m.msgKind === 'gate_card' &&
        (!m.runUid || m.runUid === liveRun.uid) &&
        (!m.nodeKey || m.nodeKey === liveRun.currentNodeKey)
      ) {
        return m.uid;
      }
    }
    return null;
  }, [messages, liveRun?.uid, liveRun?.status, liveRun?.currentNodeKey]);

  const currentWaitingGateNode = useMemo(() => {
    if (liveRun?.status !== 'WAITING_APPROVAL') return null;
    const idx = graphNodes.findIndex((n) => n.key === liveRun.currentNodeKey);
    if (idx < 0) return null;
    const node = graphNodes[idx];
    const isFinal = idx >= graphNodes.length - 1;
    const nextNode = !isFinal ? graphNodes[idx + 1] : null;
    const rejectKey = node.rejectTarget || (idx > 0 ? graphNodes[idx - 1].key : '');
    const rejectNode = graphNodes.find((n) => n.key === rejectKey) || (idx > 0 ? graphNodes[idx - 1] : null);
    return {
      node,
      isFinal,
      nextStageName: nextNode?.name || '',
      rejectTargetName: rejectNode?.name || rejectKey || '上一阶段',
    };
  }, [graphNodes, liveRun?.status, liveRun?.currentNodeKey]);

  const selectMentionFromPopup = (bot: BotAgent) => {
    setMentionBotUid(bot.uid);
    // Strip trailing `@keyword` from draft
    setDraft((prev) => prev.replace(/@[^\s@]*$/, '').trimEnd());
    setMentionPopupOpen(false);
    setMentionFilter('');
    textareaRef.current?.focus();
  };

  const handleDraftChange = (val: string) => {
    setDraft(val);
    const match = val.match(/(?:^|\s)@([^\s@]*)$/);
    if (match) {
      setMentionFilter(match[1] || '');
      setMentionActiveIdx(0);
      setMentionPopupOpen(true);
    } else {
      setMentionPopupOpen(false);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setMentionPopupOpen(false);
    setErr(null);
    setDraft('');

    try {
      await streamPostSSE(
        `/api/v1/requirements/${requirement.uid}/messages/stream`,
        {
          content: text,
          mentionBotUid,
          dryRun: false,
        },
        (eventType, data) => {
          switch (eventType) {
            case 'user_message':
              if (data?.uid) {
                setMessages((prev) => (prev.some((x) => x.uid === data.uid) ? prev : [...prev, data as RequirementMessage]));
              }
              break;
            case 'agent_start':
              setLiveMentionCard({
                key: 'mention_live',
                botName: data?.botName || selectedMentionBot?.name || 'AI 机器人',
                roleKey: data?.roleKey || selectedMentionBot?.roleKey,
                status: 'thinking',
                content: '',
                thinking: '',
                toolSteps: [],
              });
              break;
            case 'thinking':
              if (data?.delta) {
                setLiveMentionCard((prev) =>
                  prev
                    ? { ...prev, status: prev.content ? 'streaming' : 'thinking', thinking: prev.thinking + data.delta }
                    : prev,
                );
              }
              break;
            case 'tool_call':
              setLiveMentionCard((prev) =>
                prev
                  ? {
                      ...prev,
                      status: 'tool',
                      toolSteps: upsertToolStep(prev.toolSteps, {
                        id: data?.id,
                        kind: data?.kind || 'tool',
                        server: data?.server,
                        name: data?.name || data?.content || 'tool',
                        summary: data?.summary,
                        status: data?.status || 'running',
                      }),
                    }
                  : prev,
              );
              break;
            case 'tool_result':
              setLiveMentionCard((prev) =>
                prev ? { ...prev, toolSteps: applyToolResult(prev.toolSteps, data || {}) } : prev,
              );
              break;
            case 'text':
              if (data?.delta) {
                setLiveMentionCard((prev) =>
                  prev ? { ...prev, status: 'streaming', content: prev.content + data.delta } : prev,
                );
              }
              break;
            case 'usage':
              setLiveMentionCard((prev) =>
                prev
                  ? {
                      ...prev,
                      promptTokens: data?.promptTokens ?? prev.promptTokens,
                      completionTokens: data?.completionTokens ?? prev.completionTokens,
                    }
                  : prev,
              );
              break;
            case 'done':
              setLiveMentionCard(null);
              if (data?.agentMessage?.uid) {
                setMessages((prev) =>
                  prev.some((x) => x.uid === data.agentMessage.uid) ? prev : [...prev, data.agentMessage as RequirementMessage],
                );
              }
              break;
            case 'error':
              setLiveMentionCard(null);
              setErr(data?.error || '消息执行出错');
              break;
          }
        },
      );
      await loadRoomData();
    } catch (e2) {
      setLiveMentionCard(null);
      setErr(e2 instanceof Error ? e2.message : '发送消息失败');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleGateDecision = async (decision: 'APPROVE' | 'REJECT') => {
    if (!liveRun || actingGate) return;
    setActingGate(true);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/runs/${liveRun.uid}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          comment: decision === 'REJECT' ? rejectComment.trim() : '人工确认通过',
        }),
      });
      setRejectOpen(false);
      setRejectComment('');
      flash(
        decision === 'APPROVE'
          ? currentWaitingGateNode?.isFinal
            ? '已确认通过，本需求已完结'
            : `已确认通过，继续进入「${currentWaitingGateNode?.nextStageName || '下一阶段'}」`
          : `已打回至「${currentWaitingGateNode?.rejectTargetName || '上游阶段'}」重新执行`,
      );
      await loadRoomData();
      onRefreshGlobal();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '卡点操作失败');
    } finally {
      setActingGate(false);
    }
  };

  const handleApplyToRepo = async () => {
    if (!liveRun || applyingRepo) return;
    setApplyingRepo(true);
    setErr(null);
    try {
      const res = await fetchAPI<{
        merged: boolean;
        needsManual?: boolean;
        commitSha?: string;
        targetBranch?: string;
        message: string;
      }>(`/api/v1/runs/${liveRun.uid}/apply`, { method: 'POST', body: '{}' });
      if (res.merged) {
        flash(res.message || '已合并代码到原仓库');
      } else {
        setErr(res.message || '原仓库存在冲突或未提交改动，请处理后重试');
      }
      await loadRoomData();
      onRefreshGlobal();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '合并到原仓库失败');
    } finally {
      setApplyingRepo(false);
    }
  };

  const handleStartRun = async () => {
    if (startingRun) return;
    setStartingRun(true);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/requirements/${requirement.uid}/runs`, {
        method: 'POST',
        body: JSON.stringify({
          templateUid: startTemplateUid || templates[0]?.uid || '',
          repoPath: requirement.repoPath || project?.repoPath || '',
          dryRun: false,
        }),
      });
      setShowRunBar(false);
      flash('已按流程模版启动执行');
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
      flash(`已创建隔离 Worktree 分支 ${sess.branchName}`);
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

  const stMeta = statusMeta(liveRun?.status || requirement.status);

  return (
    <div className="group-room-shell">
      {/* Main Spacious Chat Area */}
      <div className="group-room-main">
        {/* Clean Single-Row Header (No cluttered roster strip or stacked bars!) */}
        <header className="group-room-head">
          <div className="group-room-head-left">
            <h2 className="group-room-title" title={requirement.title}>{requirement.title}</h2>
            <span className={`pill ${stMeta.cls}`}>{stMeta.label}</span>
            {progressBadge && (
              <button
                type="button"
                className="progress-summary-chip"
                title="点击查看流程链路详情"
                onClick={() => setDrawerTab((cur) => (cur === 'flow' ? null : 'flow'))}
              >
                <Workflow size={11} />
                <span>
                  {progressBadge.doneCount}/{progressBadge.total}
                  {progressBadge.currentName ? ` · ${progressBadge.currentName}` : ''}
                </span>
              </button>
            )}
          </div>

          <div className="group-room-actions">
            {liveRun?.branchName && liveRun?.repoPath && liveRun.status === 'APPROVED' && (
              liveRun.mergedCommit ? (
                <span className="pill is-green mono" title={`已合并提交 ${liveRun.mergedCommit}`}>
                  <GitMerge size={11} /> 已合并 ({liveRun.mergedCommit})
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn-ink btn-xs"
                  disabled={applyingRepo}
                  onClick={handleApplyToRepo}
                  title={`将分支 ${liveRun.branchName} 的改动提交并合并回原仓库`}
                >
                  {applyingRepo ? <Loader2 size={11} className="spin" /> : <GitMerge size={11} />}
                  {applyingRepo ? '合并中...' : '合并到原仓库'}
                </button>
              )
            )}
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setStartTemplateUid(activeRun?.templateUid || templates[0]?.uid || '');
                setShowRunBar((v) => !v);
              }}
            >
              <Play size={11} /> {activeRun ? '重跑' : '启动流程'}
            </button>

            <div className="drawer-toggle-group">
              <button
                type="button"
                className={`btn btn-xs ${drawerTab === 'flow' ? 'btn-ink' : ''}`}
                onClick={() => setDrawerTab((cur) => (cur === 'flow' ? null : 'flow'))}
              >
                <Workflow size={12} /> 进度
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

        {/* Compact Re-run Bar (Template picker only, no bot overrides, no DryRun) */}
        {showRunBar && (
          <div className="group-rerun-panel">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 12 }}>流程模版</span>
              <select
                className="select"
                style={{ flex: 1, minWidth: 220, height: 30 }}
                value={startTemplateUid}
                onChange={(e) => setStartTemplateUid(e.target.value)}
              >
                {templates.map((t) => (
                  <option key={t.uid} value={t.uid}>{t.name}</option>
                ))}
              </select>
              <button type="button" className="btn btn-xs" onClick={() => setShowRunBar(false)}>取消</button>
              <button type="button" className="btn btn-ink btn-xs" disabled={startingRun} onClick={handleStartRun}>
                <Play size={11} /> {startingRun ? '启动中...' : '立即运行'}
              </button>
            </div>
          </div>
        )}

        {toast && <div className="toast-strip">{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}

        {/* Sticky Pending Human-Gate Action Bar whenever waiting for confirmation */}
        {liveRun?.status === 'WAITING_APPROVAL' && (
          <div className="gate-sticky-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <ShieldAlert size={15} color="var(--amber)" style={{ flexShrink: 0 }} />
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                等待人工确认：{currentWaitingGateNode?.node.name || liveRun.currentNodeKey}
              </span>
              <span className="muted" style={{ fontSize: 11.5 }}>
                {currentWaitingGateNode?.isFinal
                  ? '确认后将完结本需求'
                  : currentWaitingGateNode?.nextStageName
                    ? `确认后进入「${currentWaitingGateNode.nextStageName}」`
                    : ''}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-ink btn-xs"
                disabled={actingGate}
                onClick={() => handleGateDecision('APPROVE')}
              >
                <CheckCircle2 size={12} />
                {actingGate
                  ? '处理中...'
                  : currentWaitingGateNode?.isFinal
                    ? '确认通过并完结'
                    : '确认通过进入下一步'}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-danger"
                disabled={actingGate}
                onClick={() => {
                  setRejectOpen(true);
                  msgEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
                }}
              >
                <RotateCcw size={12} /> 驳回重做
              </button>
            </div>
          </div>
        )}

        {/* Clean, Calm Chat Stream */}
        <div className="group-chat-stream">
          {messages.length === 0 ? (
            <div className="group-empty-state">
              <div className="empty-state-icon">
                <Bot size={22} />
              </div>
              <strong>{requirement.title}</strong>
              <p className="muted" style={{ maxWidth: 440, margin: 0, textAlign: 'center' }}>
                {requirement.description || '点击「启动流程」按模版自动执行，或在下方 @ 指定 Bot 直接开始对话。'}
              </p>
              <button type="button" className="btn btn-ink" onClick={() => setShowRunBar(true)}>
                <Play size={13} /> 启动流程
              </button>
            </div>
          ) : (
            messages.map((m) => {
              const meta = parseMeta(m.metaJson);

              // 1. Subtle Stage Handoff divider
              if (m.msgKind === 'stage_event') {
                return (
                  <div key={m.uid} className="gmsg-divider">
                    <span className="gmsg-divider-pill">
                      {m.content}
                      <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                    </span>
                  </div>
                );
              }

              // 2. Human-Gate Approval Card (supports both intermediate gates like Design -> Dev and final sign-off!)
              if (m.msgKind === 'gate_card') {
                const isWaiting = liveRun?.status === 'WAITING_APPROVAL' && m.uid === latestWaitingGateMsgUid;
                const isFinal =
                  typeof meta.isFinalGate === 'boolean'
                    ? meta.isFinalGate
                    : Boolean(currentWaitingGateNode?.isFinal);
                const nextStageName =
                  typeof meta.nextStageName === 'string' && meta.nextStageName
                    ? meta.nextStageName
                    : currentWaitingGateNode?.nextStageName || '';
                const rejectTargetName =
                  typeof meta.rejectTargetName === 'string' && meta.rejectTargetName
                    ? meta.rejectTargetName
                    : currentWaitingGateNode?.rejectTargetName || meta.rejectTarget || '上一阶段';
                const showDiffBtn = meta.diffReview !== false || Boolean(meta.diffTitle) || Boolean(latestDiffArtifact);

                return (
                  <div key={m.uid} className={`gmsg-gate-card ${isWaiting ? 'is-active' : 'is-resolved'}`}>
                    <div className="gmsg-gate-head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {isWaiting ? <ShieldAlert size={15} color="var(--amber)" /> : <ShieldCheck size={15} color="var(--green)" />}
                        <strong>{meta.stageName || '人工确认卡点'}</strong>
                        <span className={`pill ${isWaiting ? 'is-amber' : 'is-green'}`}>
                          {isWaiting ? '等待你确认' : '已处理'}
                        </span>
                      </div>
                      <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                    </div>

                    <div className="gmsg-gate-body">
                      <div>{m.content}</div>
                      {(meta.branchName || meta.diffTitle) && (
                        <div className="gmsg-gate-meta">
                          {meta.branchName && (
                            <span className="pill mono"><GitBranch size={10} /> {meta.branchName}</span>
                          )}
                          {meta.diffTitle && (
                            <span className="pill is-cyan mono">{meta.diffTitle}</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="gmsg-gate-actions">
                      {isWaiting && (
                        <button
                          type="button"
                          className="btn btn-ink btn-xs"
                          disabled={actingGate}
                          onClick={() => handleGateDecision('APPROVE')}
                        >
                          <CheckCircle2 size={12} />{' '}
                          {actingGate
                            ? '处理中...'
                            : isFinal
                              ? '确认通过并完结需求'
                              : nextStageName
                                ? `确认通过，进入「${nextStageName}」`
                                : '确认通过并继续'}
                        </button>
                      )}
                      {isWaiting && (
                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          disabled={actingGate}
                          onClick={() => setRejectOpen((v) => !v)}
                        >
                          <RotateCcw size={12} /> 驳回「{rejectTargetName}」重做
                        </button>
                      )}
                      {showDiffBtn && (
                        <button type="button" className="btn btn-xs" onClick={() => setDrawerTab('diff')}>
                          <GitCompare size={12} /> 查看 Diff
                        </button>
                      )}
                      {coreMode !== 'server' && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => (localSession ? setDrawerTab('terminal') : handleCheckoutLocal())}
                        >
                          <Terminal size={12} /> 终端
                        </button>
                      )}
                    </div>

                    {isWaiting && rejectOpen && (
                      <div className="gmsg-reject-box">
                        <textarea
                          className="textarea"
                          rows={2}
                          placeholder={`输入驳回修改意见，提交后将自动打回「${rejectTargetName}」重新执行...`}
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
                            确认打回「{rejectTargetName}」
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              }

              // 3. Clean User Bubble (no redundant "你" / "Team Admin" first line!)
              if (m.senderType === 'user') {
                return (
                  <div key={m.uid} className="gmsg-row is-user">
                    <div className="gmsg-bubble is-user">
                      {meta.mentionBotName && (
                        <div className="gmsg-user-mention-tag">
                          @{meta.mentionBotName}
                        </div>
                      )}
                      <div className="gmsg-text">{m.content}</div>
                    </div>
                  </div>
                );
              }

              // 4. Structured cc-connect / Feishu-style Agent Card (separating MCP, Tools, Thinking, and AI Reply)
              const toolSteps = Array.isArray(meta.toolSteps) ? (meta.toolSteps as ToolStep[]) : [];
              const thinkingText = typeof meta.thinking === 'string' ? meta.thinking : '';
              return (
                <div key={m.uid} className="gmsg-row is-agent">
                  <AgentStreamCard
                    botName={m.senderName}
                    roleKey={m.roleKey}
                    stageName={meta.stageName}
                    status={meta.status === 'FAILED' ? 'error' : 'done'}
                    content={m.content}
                    thinking={thinkingText}
                    toolSteps={toolSteps}
                    durationMs={typeof meta.durationMs === 'number' ? meta.durationMs : undefined}
                    promptTokens={typeof meta.promptTokens === 'number' ? meta.promptTokens : undefined}
                    completionTokens={typeof meta.completionTokens === 'number' ? meta.completionTokens : undefined}
                    timeLabel={formatTime(m.createdAt)}
                    diffTitle={meta.diffTitle}
                    onOpenDiff={meta.diffTitle ? () => setDrawerTab('diff') : undefined}
                  />
                </div>
              );
            })
          )}

          {/* Live Streaming Workflow Stage Cards */}
          {liveStageList.map((card) => (
            <div key={card.key} className="gmsg-row is-agent">
              <AgentStreamCard
                botName={card.botName}
                roleKey={card.roleKey}
                stageName={card.stageName}
                status={card.status}
                content={card.content}
                thinking={card.thinking}
                toolSteps={card.toolSteps}
                promptTokens={card.promptTokens}
                completionTokens={card.completionTokens}
              />
            </div>
          ))}

          {/* Live Streaming @Bot Reply Card */}
          {liveMentionCard && (
            <div className="gmsg-row is-agent">
              <AgentStreamCard
                botName={liveMentionCard.botName}
                roleKey={liveMentionCard.roleKey}
                status={liveMentionCard.status}
                content={liveMentionCard.content}
                thinking={liveMentionCard.thinking}
                toolSteps={liveMentionCard.toolSteps}
                promptTokens={liveMentionCard.promptTokens}
                completionTokens={liveMentionCard.completionTokens}
              />
            </div>
          )}

          <div ref={msgEndRef} />
        </div>

        {/* Polished Bottom Composer with Smooth @ Mention Picker & Popup (No DryRun) */}
        <form className="group-composer" onSubmit={handleSend}>
          {/* Floating @ autocomplete popup when typing '@' */}
          {mentionPopupOpen && filteredMentionBots.length > 0 && (
            <div className="mention-popup" role="listbox">
              <div className="mention-popup-head">选择要 @ 唤起的 Bot</div>
              {filteredMentionBots.map((b, idx) => (
                <button
                  key={b.uid}
                  type="button"
                  className={`mention-popup-item ${idx === mentionActiveIdx ? 'active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectMentionFromPopup(b);
                  }}
                >
                  <span className="roster-avatar" style={{ background: botAvatarColor(b.roleKey || b.name) }}>
                    {b.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span style={{ fontWeight: 500 }}>{b.name}</span>
                  <span className="muted mono" style={{ fontSize: 11, marginLeft: 'auto' }}>@{b.roleKey}</span>
                </button>
              ))}
            </div>
          )}

          <div className="group-composer-mentions">
            <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11.5 }}>
              <AtSign size={12} /> 唤起：
            </span>
            {mentionableBots.map((b) => {
              const active = mentionBotUid === b.uid;
              return (
                <button
                  key={b.uid}
                  type="button"
                  className={`mention-pill ${active ? 'active' : ''}`}
                  onClick={() => setMentionBotUid((cur) => (cur === b.uid ? '' : b.uid))}
                >
                  <span className="mention-dot" style={{ background: botAvatarColor(b.roleKey || b.name) }} />
                  <span>{b.name}</span>
                  {active && <X size={10} />}
                </button>
              );
            })}
            {selectedMentionBot && (
              <span className="muted" style={{ fontSize: 11, marginLeft: 'auto' }}>
                发送后将由「{selectedMentionBot.name}」回复
              </span>
            )}
          </div>

          <div className="group-composer-input-row">
            <textarea
              ref={textareaRef}
              className="textarea group-composer-textarea"
              rows={2}
              placeholder={
                selectedMentionBot
                  ? `向 @${selectedMentionBot.name} 发送消息（Enter 发送，Shift+Enter 换行）`
                  : '输入消息，或键入 @ / 点击上方 Bot 标签指定回复对象...'
              }
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={(e) => {
                // Guard Chinese IME composition Enter!
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (mentionPopupOpen && filteredMentionBots.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionActiveIdx((i) => (i + 1) % filteredMentionBots.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionActiveIdx((i) => (i - 1 + filteredMentionBots.length) % filteredMentionBots.length);
                    return;
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault();
                    selectMentionFromPopup(filteredMentionBots[mentionActiveIdx]);
                    return;
                  }
                  if (e.key === 'Escape') {
                    setMentionPopupOpen(false);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
            />
            <button type="submit" className="btn btn-ink group-send-btn" disabled={sending || !draft.trim()}>
              {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
              <span>{sending ? '回复中' : '发送'}</span>
            </button>
          </div>
        </form>
      </div>

      {/* Overlay Slide-Over Drawer: Never crushes the chat box! */}
      {drawerTab && (
        <aside className={`group-drawer-overlay ${drawerWide ? 'is-wide' : ''}`}>
          <div className="group-drawer-head">
            <div className="drawer-tabs">
              <button
                type="button"
                className={`drawer-tab ${drawerTab === 'flow' ? 'active' : ''}`}
                onClick={() => setDrawerTab('flow')}
              >
                <Workflow size={13} /> 进度
              </button>
              <button
                type="button"
                className={`drawer-tab ${drawerTab === 'diff' ? 'active' : ''}`}
                onClick={() => setDrawerTab('diff')}
              >
                <GitCompare size={13} /> Diff
              </button>
              <button
                type="button"
                className={`drawer-tab ${drawerTab === 'terminal' ? 'active' : ''}`}
                onClick={() => setDrawerTab('terminal')}
              >
                <Terminal size={13} /> 终端
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="icon-btn"
                title={drawerWide ? '还原宽度' : '加宽面板'}
                onClick={() => setDrawerWide((w) => !w)}
              >
                {drawerWide ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
              <button type="button" className="icon-btn" onClick={() => setDrawerTab(null)} title="关闭面板 (Esc)">
                <X size={14} />
              </button>
            </div>
          </div>

          {drawerTab === 'flow' && (
            <div className="group-drawer-body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>{activeTemplate?.name || '尚未绑定流程'}</strong>
                  {activeRun?.branchName && (
                    <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>
                      分支：{activeRun.branchName}
                    </div>
                  )}
                </div>
                <button type="button" className="icon-btn" onClick={loadRoomData} title="刷新进度">
                  <RefreshCw size={13} />
                </button>
              </div>

              <div className="drawer-flow-list">
                {graphNodes.map((node, idx) => {
                  const st = stageByNodeKey.get(node.key);
                  const status = renderNodeStatus(node);
                  const stInfo = statusMeta(status);
                  const boundBot = node.type === 'ai' ? resolveBotForNode(node, bots) : null;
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
                          <span className={`pill ${stInfo.cls}`}>{stInfo.label}</span>
                        </div>

                        <div className="drawer-flow-card-meta">
                          {node.type === 'ai' && (
                            <span className="pill">
                              <Bot size={10} /> {st?.botName || boundBot?.name || node.role || 'AI'}
                            </span>
                          )}
                          {node.type === 'auto_gate' && (
                            <span className="pill is-cyan mono">{node.cmd || '自动门禁'}</span>
                          )}
                          {node.type === 'human_gate' && (
                            <span className="pill is-amber">人工确认卡点</span>
                          )}
                          {node.type === 'parallel' && (
                            <span className="pill is-green">并行 {node.branches?.length || 0} 分支</span>
                          )}
                          {st && st.durationMs > 0 && (
                            <span className="muted mono" style={{ fontSize: 11, marginLeft: 'auto' }}>
                              {(st.durationMs / 1000).toFixed(1)}s
                            </span>
                          )}
                        </div>

                        {node.type === 'parallel' && node.branches && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                            {node.branches.map((b) => {
                              const bst = stageByNodeKey.get(b.key);
                              const bBot = b.type === 'ai' ? resolveBotForNode(b, bots) : null;
                              const bMeta = statusMeta(bst?.status);
                              return (
                                <div key={b.key} className="drawer-branch-row">
                                  <span>{b.name}</span>
                                  <span className="muted">{bBot ? bBot.name : b.cmd || b.type}</span>
                                  <span className={`pill ${bMeta.cls}`}>{bMeta.label}</span>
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
                  <div className="muted">流程产生代码变更后，这里会展示完整 Git Diff 与行内批注。</div>
                </div>
              )}
            </div>
          )}

          {drawerTab === 'terminal' && (
            <div className="group-drawer-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {coreMode === 'server' ? (
                <div className="group-empty-state">
                  <AlertTriangle size={22} className="muted" />
                  <strong>浏览器直连模式</strong>
                  <p className="muted" style={{ textAlign: 'center', margin: 0 }}>
                    本地终端与 Worktree 需在桌面端使用。
                  </p>
                </div>
              ) : !localSession ? (
                <div className="group-empty-state">
                  <Terminal size={22} className="muted" />
                  <strong>本地 Worktree 终端</strong>
                  <p className="muted" style={{ textAlign: 'center', margin: 0 }}>
                    为当前需求创建隔离 Git Worktree，直接在终端运行命令或手动调整代码。
                  </p>
                  <button
                    type="button"
                    className="btn btn-ink"
                    disabled={checkingOut}
                    onClick={handleCheckoutLocal}
                  >
                    <Terminal size={13} /> {checkingOut ? '创建中...' : '打开隔离终端'}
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
