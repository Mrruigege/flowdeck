import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FileText,
  FolderOpen,
  GitBranch,
  GitCompare,
  GitMerge,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Workflow,
  X,
} from 'lucide-react';
import { fetchAPI, mentionStreamURL, runStreamURL } from '../api';
import type {
  Artifact,
  AttachmentRef,
  BotAgent,
  GitCommitDraft,
  GitCommitPushResult,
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
  flattenAINodes,
  parseTemplateGraph,
  resolveBotForNode,
} from '../utils/workflow';
import {
  AgentStreamCard,
  MarkdownBody,
  applyToolResult,
  artifactKindMeta,
  shortenHomePath,
  upsertToolStep,
  type AgentArtifactAttachment,
  type AgentCardStatus,
  type LivePermissionPrompt,
} from './AgentStreamCard';
import { AttachmentStrip } from './AttachmentStrip';
import { DiffViewer } from './DiffViewer';
import { MentionComposer } from './MentionComposer';
import {
  loadSavedPermissionMode,
  savePermissionMode,
  type PermissionMode,
} from './PermissionModePicker';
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
  pendingPermission?: LivePermissionPrompt | null;
}

interface RequirementGroupRoomProps {
  theme: 'dark' | 'light';
  requirement: Requirement;
  project: Project | null;
  runs: WorkflowRun[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  onRefreshGlobal: () => void;
}

type DrawerTab = 'flow' | 'artifacts' | 'diff' | 'terminal';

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
    case 'PAUSED':
      return { label: '已暂停', cls: 'is-amber' };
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
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() => loadSavedPermissionMode());

  // Sending state
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const sendingRef = useRef(false);

  // Gate actions & Apply-to-Repo
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectComment, setRejectComment] = useState('');
  const [actingGate, setActingGate] = useState(false);
  const [applyingRepo, setApplyingRepo] = useState(false);

  // Quick start / switch template bar (no bot overrides, no DryRun)
  const [showRunBar, setShowRunBar] = useState(false);
  const [startTemplateUid, setStartTemplateUid] = useState(templates[0]?.uid || '');
  const [startingRun, setStartingRun] = useState(false);

  // Autonomous Referee Swarm panel (supports mid-chat upgrade + pause/resume)
  const [showAutoPanel, setShowAutoPanel] = useState(false);
  const [autoRefereeUid, setAutoRefereeUid] = useState('');
  const [autoMemberUids, setAutoMemberUids] = useState<string[]>([]);
  const [autoMaxTurns, setAutoMaxTurns] = useState<number>(8);
  const [autoGoal, setAutoGoal] = useState('');
  const [autoBusy, setAutoBusy] = useState(false);
  const [resumeNote, setResumeNote] = useState('');

  const enabledBots = useMemo(() => bots.filter((b) => b.enabled !== false), [bots]);

  // Local worktree terminal session & Git Commit/PR Draft
  const [localSession, setLocalSession] = useState<WorkspaceSession | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [terminalCmd, setTerminalCmd] = useState<string>('shell');
  const [commitDraft, setCommitDraft] = useState('');
  const [committing, setCommitting] = useState(false);
  const [composerPrefill, setComposerPrefill] = useState<{ bot?: BotAgent | null; text: string; seq: number } | null>(null);
  const [gitPanelOpen, setGitPanelOpen] = useState(false);
  const [gitDraftLoading, setGitDraftLoading] = useState(false);
  const [gitDraft, setGitDraft] = useState<GitCommitDraft | null>(null);
  const [gitCommitMsg, setGitCommitMsg] = useState('');
  const [gitPushing, setGitPushing] = useState(false);
  const [copiedPrBody, setCopiedPrBody] = useState(false);

  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [liveMentionCard, setLiveMentionCard] = useState<LiveCardState | null>(null);
  const [liveStageCards, setLiveStageCards] = useState<Record<string, LiveCardState>>({});

  // Stage Artifact reader drawer state
  const [selectedArtifactUid, setSelectedArtifactUid] = useState<string | null>(null);
  const [artifactViewMode, setArtifactViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [copiedArtKey, setCopiedArtKey] = useState<string | null>(null);

  // Scroll & SSE stability refs (prevents flicker and scroll-yanking at Human Gates!)
  const chatStreamRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const shouldForceScrollRef = useRef<boolean>(true);
  const onRefreshGlobalRef = useRef(onRefreshGlobal);
  onRefreshGlobalRef.current = onRefreshGlobal;
  const lastEventSeqRef = useRef<number>(0);
  const lastTrackedRunUidRef = useRef<string>('');
  const completedStageUidsRef = useRef<Set<string>>(new Set());
  const mentionESRef = useRef<EventSource | null>(null);
  const attachedStreamIdRef = useRef<string>('');

  const reqRuns = useMemo(
    () => runs.filter((r) => r.requirementUid === requirement.uid),
    [runs, requirement.uid],
  );
  const activeRun = reqRuns[0] || null;
  const activeRunStatusRef = useRef<string | undefined>(activeRun?.status);
  activeRunStatusRef.current = activeRun?.status;
  // Always prefer fresh runDetail.run over potentially stale runs[] prop!
  const liveRun = runDetail?.run && activeRun && runDetail.run.uid === activeRun.uid ? runDetail.run : activeRun;

  const scrollToBottom = useCallback((instant = true) => {
    const el = chatStreamRef.current;
    if (!el) return;
    if (instant) {
      el.scrollTop = el.scrollHeight;
    } else {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, []);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3400);
  };

  const loadRoomData = useCallback(async () => {
    try {
      const [msgs, detail] = await Promise.all([
        fetchAPI<RequirementMessage[]>(`/api/v1/requirements/${requirement.uid}/messages`),
        activeRun?.uid ? fetchAPI<RunDetail>(`/api/v1/runs/${activeRun.uid}`).catch(() => null) : Promise.resolve(null),
      ]);
      // Track completed stage UIDs so SSE replays never flash finished stages as live streaming cards
      const doneSet = new Set<string>();
      for (const m of msgs) {
        if (m.stageUid && m.senderType === 'agent') doneSet.add(m.stageUid);
      }
      for (const st of detail?.stages || []) {
        if (st.status === 'COMPLETED' || st.status === 'FAILED' || st.status === 'REJECTED') {
          doneSet.add(st.uid);
        }
      }
      completedStageUidsRef.current = doneSet;

      setMessages(msgs);
      setRunDetail(detail);
      if (detail?.run && activeRunStatusRef.current && detail.run.status !== activeRunStatusRef.current) {
        onRefreshGlobalRef.current();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载消息失败');
    }
  }, [requirement.uid, activeRun?.uid]);
  const loadRoomDataRef = useRef(loadRoomData);
  loadRoomDataRef.current = loadRoomData;

  const loadLocalSession = useCallback(async () => {
    try {
      const sessions = await fetchAPI<WorkspaceSession[]>('/api/v1/sessions');
      const matched =
        sessions.find(
          (s) =>
            s.requirementUid === requirement.uid ||
            (activeRun?.uid && s.workflowRunUid === activeRun.uid),
        ) || null;
      setLocalSession(matched);
    } catch {
      setLocalSession(null);
    }
  }, [requirement.uid, activeRun?.uid]);

  // Attach to a background @Bot EventSource stream (used both immediately on send AND when returning from another tab!)
  const attachMentionStream = useCallback(
    (streamId: string, targetBot?: { name?: string; roleKey?: string } | null): Promise<void> => {
      if (!streamId) return Promise.resolve();
      if (attachedStreamIdRef.current === streamId && mentionESRef.current) {
        return Promise.resolve();
      }
      if (mentionESRef.current) {
        mentionESRef.current.close();
        mentionESRef.current = null;
      }
      attachedStreamIdRef.current = streamId;
      sendingRef.current = true;
      setSending(true);

      const targetName = targetBot?.name || 'AI 机器人';
      const targetRole = targetBot?.roleKey;
      setLiveMentionCard({
        key: streamId,
        botName: targetName,
        roleKey: targetRole,
        status: 'thinking',
        content: '',
        thinking: '',
        toolSteps: [],
      });

      return new Promise<void>((resolve) => {
        const es = new EventSource(mentionStreamURL(streamId));
        mentionESRef.current = es;
        let finished = false;
        let lastSeq = 0;

        const finish = (refresh = false) => {
          if (finished) return;
          finished = true;
          es.close();
          if (mentionESRef.current === es) {
            mentionESRef.current = null;
          }
          if (attachedStreamIdRef.current === streamId) {
            attachedStreamIdRef.current = '';
          }
          sendingRef.current = false;
          setSending(false);
          setStopping(false);
          if (refresh) {
            void loadRoomDataRef.current();
            onRefreshGlobalRef.current();
          }
          resolve();
        };

        const parsePayload = (raw: MessageEvent): Record<string, any> | null => {
          const seqNum = raw.lastEventId ? Number(raw.lastEventId) : 0;
          if (seqNum > 0) {
            if (seqNum <= lastSeq) return null;
            lastSeq = seqNum;
          }
          try {
            return JSON.parse(raw.data) as Record<string, any>;
          } catch {
            return null;
          }
        };

        es.addEventListener('agent_start', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data) return;
          setLiveMentionCard((prev) => ({
            key: streamId,
            botName: data.botName || targetName,
            roleKey: data.roleKey || targetRole,
            status: prev?.content ? 'streaming' : prev?.toolSteps?.length ? 'tool' : 'thinking',
            content: prev?.content || '',
            thinking: prev?.thinking || '',
            toolSteps: prev?.toolSteps || [],
            promptTokens: prev?.promptTokens,
            completionTokens: prev?.completionTokens,
          }));
        });

        es.addEventListener('thinking', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data?.delta) return;
          setLiveMentionCard((prev) =>
            prev
              ? { ...prev, status: prev.content ? 'streaming' : 'thinking', thinking: prev.thinking + data.delta }
              : prev,
          );
        });

        es.addEventListener('tool_call', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data) return;
          setLiveMentionCard((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'tool',
                  toolSteps: upsertToolStep(prev.toolSteps, {
                    id: data.id,
                    kind: data.kind || 'tool',
                    server: data.server,
                    name: data.name || data.content || 'tool',
                    summary: data.summary,
                    status: data.status || 'running',
                  }),
                }
              : prev,
          );
        });

        es.addEventListener('tool_result', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data) return;
          setLiveMentionCard((prev) =>
            prev ? { ...prev, toolSteps: applyToolResult(prev.toolSteps, data) } : prev,
          );
        });

        es.addEventListener('text', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data?.delta) return;
          setLiveMentionCard((prev) =>
            prev ? { ...prev, status: 'streaming', content: prev.content + data.delta } : prev,
          );
        });

        es.addEventListener('usage', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data) return;
          setLiveMentionCard((prev) =>
            prev
              ? {
                  ...prev,
                  promptTokens: data.promptTokens ?? prev.promptTokens,
                  completionTokens: data.completionTokens ?? prev.completionTokens,
                }
              : prev,
          );
        });

        es.addEventListener('permission_request', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data?.id) return;
          setLiveMentionCard((prev) =>
            prev
              ? {
                  ...prev,
                  pendingPermission: {
                    id: String(data.id),
                    toolName: String(data.toolName || 'tool'),
                    toolKind: typeof data.toolKind === 'string' ? data.toolKind : undefined,
                    title: String(data.title || data.toolName || '写操作授权'),
                    summary: typeof data.summary === 'string' ? data.summary : undefined,
                  },
                }
              : prev,
          );
        });

        es.addEventListener('permission_resolved', () => {
          setLiveMentionCard((prev) => (prev ? { ...prev, pendingPermission: null } : prev));
        });

        es.addEventListener('done', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          setLiveMentionCard(null);
          if (data?.agentMessage?.uid) {
            setMessages((prev) =>
              prev.some((x) => x.uid === data.agentMessage.uid)
                ? prev
                : [...prev, data.agentMessage as RequirementMessage],
            );
          }
          finish(true);
        });

        es.addEventListener('error', (raw) => {
          const msgEv = raw as MessageEvent;
          if (msgEv?.data) {
            const data = parsePayload(msgEv);
            setLiveMentionCard(null);
            setErr(data?.error || '消息执行出错');
            finish(true);
            return;
          }
          if (es.readyState === EventSource.CLOSED) {
            setLiveMentionCard(null);
            finish(true);
          }
        });
      });
    },
    [],
  );

  // Reset UI-local state ONLY when switching to a different requirement room,
  // and automatically re-attach to any in-flight @Bot stream if returning from another tab!
  useEffect(() => {
    let cancelled = false;
    if (mentionESRef.current) {
      mentionESRef.current.close();
      mentionESRef.current = null;
    }
    attachedStreamIdRef.current = '';
    sendingRef.current = false;
    setSending(false);
    setErr(null);
    setRejectOpen(false);
    setShowRunBar(false);
    setLiveMentionCard(null);
    setLiveStageCards({});
    setSelectedArtifactUid(null);
    isNearBottomRef.current = true;
    shouldForceScrollRef.current = true;
    lastEventSeqRef.current = 0;
    lastTrackedRunUidRef.current = '';

    // Check if this room currently has an in-flight @Bot background execution and re-attach seamlessly!
    fetchAPI<{
      active: { streamId: string; targetBot?: { name?: string; roleKey?: string } } | null;
    }>(`/api/v1/requirements/${requirement.uid}/active-mention`)
      .then((res) => {
        if (cancelled) return;
        if (res?.active?.streamId) {
          void attachMentionStream(res.active.streamId, res.active.targetBot);
        }
      })
      .catch(() => {
        // ignore if unsupported or offline
      });

    return () => {
      cancelled = true;
      if (mentionESRef.current) {
        mentionESRef.current.close();
        mentionESRef.current = null;
      }
      attachedStreamIdRef.current = '';
    };
  }, [requirement.uid, attachMentionStream]);

  useEffect(() => {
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

  // Live SSE subscription ONLY while a run is actively RUNNING.
  // When paused at WAITING_APPROVAL (Human Gate), nothing is executing — keeping SSE closed eliminates reconnect replay flicker!
  useEffect(() => {
    if (!liveRun?.uid || liveRun.status !== 'RUNNING') {
      setLiveStageCards({});
      return;
    }

    if (lastTrackedRunUidRef.current !== liveRun.uid) {
      lastTrackedRunUidRef.current = liveRun.uid;
      lastEventSeqRef.current = 0;
    }

    const es = new EventSource(runStreamURL(liveRun.uid, lastEventSeqRef.current));
    let reloadTimer: number | null = null;
    const scheduleRoomReload = () => {
      if (reloadTimer !== null) return;
      reloadTimer = window.setTimeout(() => {
        reloadTimer = null;
        loadRoomData();
      }, 320);
    };

    const parseEv = (raw: MessageEvent): { seq?: number; stageUid?: string; nodeKey?: string; content?: string; meta?: Record<string, any> } | null => {
      try {
        const parsed = JSON.parse(raw.data) as { seq?: number; stageUid?: string; nodeKey?: string; content?: string; meta?: Record<string, any> };
        if (typeof parsed.seq === 'number' && parsed.seq > 0) {
          if (parsed.seq <= lastEventSeqRef.current) return null;
          lastEventSeqRef.current = parsed.seq;
        }
        return parsed;
      } catch {
        return null;
      }
    };

    const ensureCardKey = (ev: { stageUid?: string; nodeKey?: string }) => ev.stageUid || ev.nodeKey || 'stage';

    es.addEventListener('stage_status', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev) return;
      const st = ev.meta?.stageStatus;
      if (st === 'RUNNING' && ev.meta?.botName) {
        if (ev.stageUid && completedStageUidsRef.current.has(ev.stageUid)) {
          return;
        }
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
      } else if (st === 'COMPLETED' || st === 'FAILED') {
        if (ev.stageUid) completedStageUidsRef.current.add(ev.stageUid);
        const key = ensureCardKey(ev);
        setLiveStageCards((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
      scheduleRoomReload();
    });

    es.addEventListener('thinking', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev?.content || ev.content.startsWith('[stderr]')) return;
      if (ev.stageUid && completedStageUidsRef.current.has(ev.stageUid)) return;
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
      if (ev.stageUid && completedStageUidsRef.current.has(ev.stageUid)) return;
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
      if (ev.stageUid && completedStageUidsRef.current.has(ev.stageUid)) return;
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
      if (ev.stageUid && completedStageUidsRef.current.has(ev.stageUid)) return;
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

    es.addEventListener('gate_waiting', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev) return;
      setLiveStageCards({});
      loadRoomData();
      onRefreshGlobalRef.current();
    });
    es.addEventListener('diff', (raw) => {
      if (!parseEv(raw as MessageEvent)) return;
      scheduleRoomReload();
    });
    es.addEventListener('group_message', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev) return;
      if (ev.stageUid) {
        completedStageUidsRef.current.add(ev.stageUid);
        setLiveStageCards((prev) => {
          if (!prev[ev.stageUid!]) return prev;
          const next = { ...prev };
          delete next[ev.stageUid!];
          return next;
        });
      }
      scheduleRoomReload();
    });
    es.addEventListener('done', (raw) => {
      const ev = parseEv(raw as MessageEvent);
      if (!ev) return;
      setLiveStageCards({});
      loadRoomData();
      onRefreshGlobalRef.current();
    });

    const poll = window.setInterval(() => {
      loadRoomData();
    }, 5000);

    return () => {
      es.close();
      window.clearInterval(poll);
      if (reloadTimer !== null) window.clearTimeout(reloadTimer);
    };
  }, [liveRun?.uid, liveRun?.status, loadRoomData]);

  const liveStageList = useMemo(() => Object.values(liveStageCards), [liveStageCards]);
  const liveStageContentLen = useMemo(
    () => liveStageList.reduce((acc, c) => acc + c.content.length + c.toolSteps.length * 10, 0),
    [liveStageList],
  );

  // Stick-to-bottom scroll: only auto-scroll when user is already near bottom or just entered the room!
  useEffect(() => {
    if (shouldForceScrollRef.current && messages.length > 0) {
      shouldForceScrollRef.current = false;
      requestAnimationFrame(() => scrollToBottom(true));
      return;
    }
    if (isNearBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom(true));
    }
  }, [
    messages.length,
    liveMentionCard?.content,
    liveMentionCard?.thinking,
    liveMentionCard?.toolSteps.length,
    liveStageList.length,
    liveStageContentLen,
    scrollToBottom,
  ]);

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
      if (!seen.has(b.uid)) {
        seen.add(b.uid);
        ordered.push(b);
      }
    }
    return ordered;
  }, [graphNodes, bots]);

  const botAvatarByIdentity = useMemo(() => {
    const byUid = new Map<string, string>();
    const byName = new Map<string, string>();
    for (const b of bots) {
      if (b.avatar) {
        byUid.set(b.uid, b.avatar);
        byName.set(b.name, b.avatar);
      }
    }
    return { byUid, byName };
  }, [bots]);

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

  // All non-diff stage Markdown documents sorted chronologically (Stage 1 -> 2 -> ...)
  const docArtifacts = useMemo(() => {
    return (runDetail?.artifacts || [])
      .filter((a) => a.kind !== 'GIT_DIFF')
      .slice()
      .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  }, [runDetail?.artifacts]);

  const artifactByUid = useMemo(() => {
    const map = new Map<string, Artifact>();
    for (const a of docArtifacts) map.set(a.uid, a);
    return map;
  }, [docArtifacts]);

  const artifactByStageUid = useMemo(() => {
    const map = new Map<string, Artifact>();
    for (const a of docArtifacts) {
      if (a.stageUid) map.set(a.stageUid, a);
    }
    return map;
  }, [docArtifacts]);

  const latestDocArtifact = docArtifacts.length > 0 ? docArtifacts[docArtifacts.length - 1] : null;

  const activeDocArtifact = useMemo(() => {
    if (selectedArtifactUid) {
      const found = artifactByUid.get(selectedArtifactUid);
      if (found) return found;
    }
    return latestDocArtifact;
  }, [selectedArtifactUid, artifactByUid, latestDocArtifact]);

  const openArtifactInDrawer = (uid?: string) => {
    if (uid) setSelectedArtifactUid(uid);
    else if (latestDocArtifact) setSelectedArtifactUid(latestDocArtifact.uid);
    setDrawerTab('artifacts');
  };

  const handleRevealArtifact = async (uid: string) => {
    try {
      const res = await fetchAPI<{ uid: string; filePath: string; revealed: boolean }>(
        `/api/v1/artifacts/${uid}/reveal`,
        { method: 'POST', body: '{}' },
      );
      flash(
        res.revealed
          ? `已在访达中定位：${shortenHomePath(res.filePath)}`
          : `已落盘至：${shortenHomePath(res.filePath)}`,
      );
      loadRoomData();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '打开产物文件失败');
    }
  };

  const handleCopyArtText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedArtKey(key);
    window.setTimeout(() => setCopiedArtKey((cur) => (cur === key ? null : cur)), 1800);
  };

  const handleDownloadArtifact = (art: Artifact) => {
    const fname =
      art.filePath?.split('/').pop() ||
      `${(art.title || art.kind || 'artifact').replace(/[^\w\u4e00-\u9fa5.-]+/g, '_')}.md`;
    const blob = new Blob([art.content || ''], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fname.endsWith('.md') ? fname : `${fname}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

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

  const handleStopMention = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await fetchAPI(`/api/v1/requirements/${requirement.uid}/mentions/stop`, {
        method: 'POST',
        body: '{}',
      });
    } catch {
      setStopping(false);
    }
  };

  const handleDecidePermission = async (id: string, decision: 'allow_once' | 'allow_always' | 'deny') => {
    try {
      await fetchAPI(`/api/v1/permissions/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setLiveMentionCard((prev) => (prev ? { ...prev, pendingPermission: null } : prev));
      if (decision === 'allow_always') {
        savePermissionMode('turbo');
        setPermissionMode('turbo');
      }
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '提交权限授权失败');
    }
  };

  const handleSend = async (
    payload: { text: string; mentionBotUid: string; attachments?: AttachmentRef[] },
    overrideMode?: PermissionMode,
  ) => {
    const text = payload.text.trim();
    const atts = payload.attachments || [];
    if ((!text && atts.length === 0) || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setErr(null);

    const effectiveMode = overrideMode || permissionMode;
    const effectiveMentionBotUid = payload.mentionBotUid || '';
    const optimisticBot =
      (effectiveMentionBotUid
        ? mentionableBots.find((b) => b.uid === effectiveMentionBotUid) ||
          bots.find((b) => b.uid === effectiveMentionBotUid) ||
          null
        : null) || null;

    isNearBottomRef.current = true;
    shouldForceScrollRef.current = true;

    if (optimisticBot) {
      setLiveMentionCard({
        key: 'mention_live',
        botName: optimisticBot.name,
        roleKey: optimisticBot.roleKey,
        status: 'thinking',
        content: '',
        thinking: '',
        toolSteps: [],
      });
    }

    try {
      const started = await fetchAPI<{
        userMessage: RequirementMessage;
        streamId?: string;
        targetBot?: { uid: string; name: string; roleKey?: string };
      }>(`/api/v1/requirements/${requirement.uid}/messages/async`, {
        method: 'POST',
        body: JSON.stringify({
          content: text || '请查看并分析附加的文件/图片。',
          mentionBotUid: effectiveMentionBotUid,
          attachments: atts,
          permissionMode: effectiveMode,
          dryRun: false,
        }),
      });

      if (started.userMessage?.uid) {
        setMessages((prev) =>
          prev.some((x) => x.uid === started.userMessage.uid) ? prev : [...prev, started.userMessage],
        );
      }

      if (!started.streamId) {
        setLiveMentionCard(null);
        sendingRef.current = false;
        setSending(false);
        await loadRoomData();
        return;
      }

      await attachMentionStream(started.streamId, {
        name: started.targetBot?.name || optimisticBot?.name || 'AI 机器人',
        roleKey: started.targetBot?.roleKey || optimisticBot?.roleKey,
      });
    } catch (e2) {
      setLiveMentionCard(null);
      setErr(e2 instanceof Error ? e2.message : '发送消息失败');
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleAuthorizeGroupContinue = async (
    botUid: string,
    botName: string,
    targetMode: PermissionMode,
    persistMode: boolean,
  ) => {
    if (sendingRef.current) return;
    if (persistMode) {
      savePermissionMode(targetMode);
      setPermissionMode(targetMode);
    }
    const body =
      targetMode === 'turbo'
        ? persistMode
          ? `@${botName} 已切换为全权 (Turbo) 模式，请立即继续完成刚才受限的写入或命令操作。`
          : `@${botName} 已仅允许本次操作临时放行，请立即继续完成刚才受限的写入或命令操作。`
        : `@${botName} 已允许本次写入，请立即按上述方案执行修改并落盘。`;
    await handleSend({ text: body, mentionBotUid: botUid }, targetMode);
  };

  const handleGateDecision = async (decision: 'APPROVE' | 'REJECT', overrideComment?: string) => {
    if (!liveRun || actingGate) return;
    setActingGate(true);
    setErr(null);
    try {
      const effectiveComment =
        decision === 'REJECT'
          ? (overrideComment ?? rejectComment).trim()
          : '人工确认通过';
      await fetchAPI(`/api/v1/runs/${liveRun.uid}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          comment: effectiveComment,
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

  const openAutoPanel = () => {
    setShowRunBar(false);
    if (enabledBots.length > 0) {
      setAutoRefereeUid((prev) =>
        prev && enabledBots.some((b) => b.uid === prev)
          ? prev
          : liveRun?.refereeBotUid && enabledBots.some((b) => b.uid === liveRun.refereeBotUid)
            ? liveRun.refereeBotUid
            : enabledBots[0].uid,
      );
      setAutoMemberUids((prev) => {
        const valid = prev.filter((id) => enabledBots.some((b) => b.uid === id));
        if (valid.length > 0) return valid;
        if (liveRun?.memberBotUidsJson) {
          try {
            const parsed = JSON.parse(liveRun.memberBotUidsJson) as string[];
            const saved = parsed.filter((id) => enabledBots.some((b) => b.uid === id));
            if (saved.length > 0) return saved;
          } catch {
            // ignore
          }
        }
        const localCli = enabledBots.filter((b) => b.executorKind === 'local_cli');
        if (localCli.length >= 2) return localCli.slice(0, 3).map((b) => b.uid);
        return enabledBots.slice(0, Math.min(3, enabledBots.length)).map((b) => b.uid);
      });
    }
    setShowAutoPanel((v) => !v);
  };

  const handleStartAutonomous = async () => {
    if (autoBusy) return;
    if (!autoRefereeUid) {
      setErr('请选择 1 位裁判 Bot');
      return;
    }
    if (autoMemberUids.length === 0) {
      setErr('请至少选择 1 位群成员 Bot');
      return;
    }
    setAutoBusy(true);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/requirements/${requirement.uid}/autonomous/start`, {
        method: 'POST',
        body: JSON.stringify({
          refereeBotUid: autoRefereeUid,
          memberBotUids: autoMemberUids,
          maxTurns: autoMaxTurns,
          goal: autoGoal.trim(),
          repoPath: requirement.repoPath || project?.repoPath || '',
          dryRun: false,
        }),
      });
      setShowAutoPanel(false);
      setAutoGoal('');
      flash('已开启裁判自治模式，裁判正在评估并分派首轮任务');
      onRefreshGlobal();
      window.setTimeout(() => loadRoomData(), 400);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '开启裁判自治失败');
    } finally {
      setAutoBusy(false);
    }
  };

  const handlePauseAutonomous = async () => {
    if (!liveRun || autoBusy) return;
    setAutoBusy(true);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/runs/${liveRun.uid}/autonomous/pause`, {
        method: 'POST',
        body: JSON.stringify({ reason: '⏸ 你已手动暂停裁判自治，可在群里补充指示后随时继续。' }),
      });
      setLiveStageCards({});
      flash('已暂停裁判自治');
      await loadRoomData();
      onRefreshGlobal();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '暂停自治失败');
    } finally {
      setAutoBusy(false);
    }
  };

  const handleResumeAutonomous = async (extraTurns = 5, note?: string) => {
    if (!liveRun || autoBusy) return;
    setAutoBusy(true);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/runs/${liveRun.uid}/autonomous/resume`, {
        method: 'POST',
        body: JSON.stringify({
          extraTurns,
          humanNote: (note ?? resumeNote).trim(),
        }),
      });
      setResumeNote('');
      flash('已恢复裁判自治');
      onRefreshGlobal();
      window.setTimeout(() => loadRoomData(), 400);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '继续自治失败');
    } finally {
      setAutoBusy(false);
    }
  };

  const handleCheckoutLocal = async () => {
    if (checkingOut) return;
    setCheckingOut(true);
    setErr(null);
    try {
      const sess = await fetchAPI<WorkspaceSession>('/api/v1/sessions', {
        method: 'POST',
        body: JSON.stringify({
          title: `[${requirement.code}] ${requirement.title}`,
          repoPath: requirement.repoPath || project?.repoPath || '',
          projectUid: requirement.projectUid || project?.uid || '',
          requirementUid: requirement.uid,
          requirementCode: requirement.code,
          agentCommand: 'shell',
          mode: 'FREE',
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
      const res = await fetchAPI<{ commitSha: string }>(`/api/v1/sessions/${localSession.uid}/commit`, {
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
            {liveRun?.runMode === 'AUTONOMOUS' && (
              <span className="pill is-violet mono" title="裁判驱动自治群">
                <Scale size={11} /> 自治 {liveRun.currentTurn || 0}/{liveRun.maxTurns || 8} 轮
              </span>
            )}
            {progressBadge && liveRun?.runMode !== 'AUTONOMOUS' && (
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
            {liveRun?.runMode === 'AUTONOMOUS' && liveRun.status === 'RUNNING' ? (
              <button
                type="button"
                className="btn btn-danger btn-xs"
                disabled={autoBusy}
                onClick={handlePauseAutonomous}
                title="立即暂停当前裁判自治循环"
              >
                {autoBusy ? <Loader2 size={11} className="spin" /> : <Pause size={11} />}
                暂停自治
              </button>
            ) : liveRun?.runMode === 'AUTONOMOUS' && liveRun.status === 'PAUSED' ? (
              <button
                type="button"
                className="btn btn-ink btn-xs"
                disabled={autoBusy}
                onClick={() => handleResumeAutonomous(5)}
              >
                {autoBusy ? <Loader2 size={11} className="spin" /> : <Play size={11} />}
                继续自治
              </button>
            ) : null}
            <button
              type="button"
              className={`btn btn-xs ${showAutoPanel ? 'btn-ink' : ''}`}
              onClick={openAutoPanel}
              title="选择裁判 Bot 与群成员，让机器人在群内自主完成需求并接受人工确认"
            >
              <Scale size={11} /> {liveRun?.runMode === 'AUTONOMOUS' ? '自治配置' : '裁判自治'}
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setShowAutoPanel(false);
                setStartTemplateUid(activeRun?.templateUid || templates[0]?.uid || '');
                setShowRunBar((v) => !v);
              }}
            >
              <Play size={11} /> {activeRun && activeRun.runMode !== 'AUTONOMOUS' ? '重跑' : '启动流程'}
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
                className={`btn btn-xs ${drawerTab === 'artifacts' ? 'btn-ink' : ''}`}
                onClick={() => setDrawerTab((cur) => (cur === 'artifacts' ? null : 'artifacts'))}
                title="查看本需求各阶段生成的 Markdown 产物文档"
              >
                <FileText size={12} /> 产物{docArtifacts.length > 0 ? ` (${docArtifacts.length})` : ''}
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

        {/* Mid-Chat Upgrade / Configure Autonomous Referee Swarm Panel */}
        {showAutoPanel && (
          <div className="group-rerun-panel auto-config-panel">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Scale size={13} color="var(--violet)" />
                开启 / 升级为裁判自治群
              </strong>
              <button type="button" className="icon-btn" onClick={() => setShowAutoPanel(false)}>
                <X size={13} />
              </button>
            </div>
            <div className="field-row">
              <label className="field" style={{ flex: 1.3 }}>
                <span>裁判 Bot（负责派单、审查把关与裁决）</span>
                <select
                  className="select"
                  style={{ height: 30 }}
                  value={autoRefereeUid}
                  onChange={(e) => setAutoRefereeUid(e.target.value)}
                >
                  {enabledBots.map((b) => (
                    <option key={b.uid} value={b.uid}>
                      {b.name} ({b.provider || b.executorKind})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" style={{ flex: 0.6 }}>
                <span>最大自治轮次</span>
                <select
                  className="select mono"
                  style={{ height: 30 }}
                  value={autoMaxTurns}
                  onChange={(e) => setAutoMaxTurns(Number(e.target.value))}
                >
                  {[4, 6, 8, 12, 16, 20].map((n) => (
                    <option key={n} value={n}>{n} 轮</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="field">
              <span>参与干活的群成员 Bot（已选 {autoMemberUids.length} 位）</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {enabledBots.map((b) => {
                  const on = autoMemberUids.includes(b.uid);
                  return (
                    <button
                      key={b.uid}
                      type="button"
                      className={`equip-chip ${on ? 'active' : ''}`}
                      onClick={() =>
                        setAutoMemberUids((prev) =>
                          prev.includes(b.uid) ? prev.filter((x) => x !== b.uid) : [...prev, b.uid],
                        )
                      }
                    >
                      {on ? <Check size={11} /> : <Bot size={11} />}
                      <span>{b.name}</span>
                      <span className="muted mono" style={{ fontSize: 10 }}>{b.provider}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="input"
                style={{ flex: 1, height: 30 }}
                placeholder="可选：补充自治目标或验收标准（例如：实现接口后必须让 Codex 审查并跑通单测）"
                value={autoGoal}
                onChange={(e) => setAutoGoal(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-ink btn-xs"
                disabled={autoBusy || !autoRefereeUid || autoMemberUids.length === 0}
                onClick={handleStartAutonomous}
              >
                {autoBusy ? <Loader2 size={12} className="spin" /> : <Scale size={12} />}
                {autoBusy ? '启动中...' : '启动裁判自治'}
              </button>
            </div>
          </div>
        )}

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
              {latestDocArtifact && (
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => openArtifactInDrawer(latestDocArtifact.uid)}
                >
                  <FileText size={12} /> 查看阶段产物
                </button>
              )}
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
                  requestAnimationFrame(() => scrollToBottom(false));
                }}
              >
                <RotateCcw size={12} /> 驳回重做
              </button>
            </div>
          </div>
        )}

        {/* Clean, Calm Chat Stream */}
        <div
          ref={chatStreamRef}
          className="group-chat-stream"
          onScroll={(e) => {
            const el = e.currentTarget;
            isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
          }}
        >
          {messages.length === 0 ? (
            <div className="group-empty-state">
              <div className="empty-state-icon">
                <Bot size={22} />
              </div>
              <strong>{requirement.title}</strong>
              <p className="muted" style={{ maxWidth: 440, margin: 0, textAlign: 'center' }}>
                {requirement.description || '点击「启动流程」按模版自动执行，或在下方 @ 指定 Bot 直接开始对话。'}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button type="button" className="btn btn-ink" onClick={openAutoPanel}>
                  <Scale size={13} /> 开启裁判自治
                </button>
                <button type="button" className="btn" onClick={() => setShowRunBar(true)}>
                  <Play size={13} /> 按流程模版启动
                </button>
              </div>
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

              // 1.5. Referee Autonomous Dispatch Card
              if (m.msgKind === 'referee_decision') {
                const allowWrite = meta.allowWrite !== false;
                return (
                  <div key={m.uid} className="gmsg-referee-card">
                    <div className="gmsg-referee-head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <Scale size={13} color="var(--violet)" />
                        <strong style={{ fontSize: 12.5 }}>裁判调度 · {m.senderName}</strong>
                        {meta.turn && (
                          <span className="pill is-violet mono" style={{ fontSize: 10 }}>
                            第 {meta.turn}/{meta.maxTurns || '?'} 轮
                          </span>
                        )}
                        {meta.targetBotName && (
                          <span className="pill is-cyan" style={{ fontSize: 10.5 }}>
                            指派 @{meta.targetBotName}
                          </span>
                        )}
                        <span className={`pill ${allowWrite ? 'is-green' : ''}`} style={{ fontSize: 10 }}>
                          {allowWrite ? '可写开发' : '只读审查'}
                        </span>
                      </div>
                      <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                    </div>
                    <div className="gmsg-referee-reason">{meta.reason || m.content}</div>
                    {meta.instruction && (
                      <div className="gmsg-referee-instr">
                        <span className="muted" style={{ fontWeight: 600 }}>派单指令：</span>
                        {meta.instruction}
                      </div>
                    )}
                  </div>
                );
              }

              // 2. Human-Gate Approval Card & Autonomous Pause/Question Card
              if (m.msgKind === 'gate_card') {
                const gateType = typeof meta.gateType === 'string' ? meta.gateType : '';
                if (gateType === 'autonomous_pause' || gateType === 'autonomous_question') {
                  const isPausedNow = liveRun?.runMode === 'AUTONOMOUS' && liveRun.status === 'PAUSED';
                  return (
                    <div key={m.uid} className={`gmsg-gate-card ${isPausedNow ? 'is-active' : 'is-resolved'}`}>
                      <div className="gmsg-gate-head">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Scale size={14} color={isPausedNow ? 'var(--amber)' : 'var(--green)'} />
                          <strong>{gateType === 'autonomous_question' ? '裁判请求人工决策' : '自治轮次上限暂停'}</strong>
                          <span className={`pill ${isPausedNow ? 'is-amber' : 'is-green'}`}>
                            {isPausedNow ? '等待你指示' : '已继续'}
                          </span>
                        </div>
                        <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                      </div>
                      <div className="gmsg-gate-body">
                        <div style={{ fontWeight: 500 }}>{meta.headline || m.content}</div>
                        {meta.detail && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{meta.detail}</div>}
                      </div>
                      {isPausedNow && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
                          <input
                            className="input"
                            placeholder="可选：输入你的指导意见或决策，裁判下一轮会最高优先级执行..."
                            value={resumeNote}
                            onChange={(e) => setResumeNote(e.target.value)}
                          />
                          <div className="gmsg-gate-actions">
                            <button
                              type="button"
                              className="btn btn-ink btn-xs"
                              disabled={autoBusy}
                              onClick={() => handleResumeAutonomous(5)}
                            >
                              {autoBusy ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
                              {resumeNote.trim() ? '发送指导并继续自治 (+5 轮)' : '继续自治 (+5 轮)'}
                            </button>
                            <button type="button" className="btn btn-xs" onClick={() => setDrawerTab('diff')}>
                              <GitCompare size={12} /> 查看 Diff
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                }

                const isWaiting = liveRun?.status === 'WAITING_APPROVAL' && m.uid === latestWaitingGateMsgUid;
                const isAutoFinish = gateType === 'autonomous_finish';
                const isFinal =
                  isAutoFinish ||
                  (typeof meta.isFinalGate === 'boolean'
                    ? meta.isFinalGate
                    : Boolean(currentWaitingGateNode?.isFinal));
                const nextStageName =
                  typeof meta.nextStageName === 'string' && meta.nextStageName
                    ? meta.nextStageName
                    : currentWaitingGateNode?.nextStageName || '';
                const rejectTargetName = isAutoFinish
                  ? '裁判自治群'
                  : typeof meta.rejectTargetName === 'string' && meta.rejectTargetName
                    ? meta.rejectTargetName
                    : currentWaitingGateNode?.rejectTargetName || meta.rejectTarget || '上一阶段';
                const showDiffBtn = meta.diffReview !== false || Boolean(meta.diffTitle) || Boolean(latestDiffArtifact);
                const gateDocArt =
                  (meta.stageArtifactUid ? artifactByUid.get(meta.stageArtifactUid) : null) ||
                  (isWaiting ? latestDocArtifact : null);
                const gateDocTitle = gateDocArt?.title || meta.stageArtifactTitle || '';
                const gateDocKind = gateDocArt?.kind || meta.stageArtifactKind || '';
                const gateDocPath = gateDocArt?.filePath || meta.stageArtifactFilePath || '';

                return (
                  <div key={m.uid} className={`gmsg-gate-card ${isWaiting ? 'is-active' : 'is-resolved'}`}>
                    <div className="gmsg-gate-head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {isWaiting ? <ShieldAlert size={15} color="var(--amber)" /> : <ShieldCheck size={15} color="var(--green)" />}
                        <strong>{meta.stageName || meta.nodeName || '人工确认卡点'}</strong>
                        <span className={`pill ${isWaiting ? 'is-amber' : 'is-green'}`}>
                          {isWaiting ? '等待你确认' : '已处理'}
                        </span>
                      </div>
                      <span className="gmsg-time">{formatTime(m.createdAt)}</span>
                    </div>

                    <div className="gmsg-gate-body">
                      <div>{m.content}</div>
                      {(meta.branchName || meta.diffTitle || gateDocTitle) && (
                        <div className="gmsg-gate-meta">
                          {gateDocTitle && (
                            <span
                              className={`pill ${artifactKindMeta(gateDocKind).cls}`}
                              style={{ cursor: 'pointer' }}
                              title={gateDocPath || gateDocTitle}
                              onClick={() => openArtifactInDrawer(gateDocArt?.uid || meta.stageArtifactUid)}
                            >
                              <FileText size={10} /> {gateDocPath ? gateDocPath.split('/').pop() : gateDocTitle}
                            </span>
                          )}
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
                      {(gateDocArt || meta.stageArtifactUid) && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => openArtifactInDrawer(gateDocArt?.uid || meta.stageArtifactUid)}
                        >
                          <FileText size={12} /> 查看本阶段产物
                        </button>
                      )}
                      {showDiffBtn && (
                        <button type="button" className="btn btn-xs" onClick={() => setDrawerTab('diff')}>
                          <GitCompare size={12} /> 查看 Diff
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => (localSession ? setDrawerTab('terminal') : handleCheckoutLocal())}
                      >
                        <Terminal size={12} /> 终端
                      </button>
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

              // 3. Clean User Bubble with WeChat/Feishu-style inline @Bot highlighting
              if (m.senderType === 'user') {
                const mentionName = typeof meta.mentionBotName === 'string' ? meta.mentionBotName : '';
                const mentionToken = mentionName ? `@${mentionName}` : '';
                const hasInlineMention = Boolean(mentionToken && m.content.includes(mentionToken));

                const renderUserText = () => {
                  if (!hasInlineMention) return m.content;
                  const parts = m.content.split(mentionToken);
                  return parts.map((part, idx) => (
                    <React.Fragment key={idx}>
                      {idx > 0 && <span className="gmsg-inline-mention">{mentionToken}</span>}
                      {part}
                    </React.Fragment>
                  ));
                };

                return (
                  <div key={m.uid} className="gmsg-row is-user">
                    <div className="gmsg-bubble is-user">
                      {mentionName && !hasInlineMention && (
                        <div className="gmsg-user-mention-tag">
                          @{mentionName}
                        </div>
                      )}
                      {Array.isArray(meta.attachments) && meta.attachments.length > 0 && (
                        <AttachmentStrip attachments={meta.attachments as AttachmentRef[]} compact />
                      )}
                      <div className="gmsg-text">{renderUserText()}</div>
                    </div>
                  </div>
                );
              }

              // 4. Structured cc-connect / Feishu-style Agent Card (separating MCP, Tools, Thinking, and AI Reply)
              const toolSteps = Array.isArray(meta.toolSteps) ? (meta.toolSteps as ToolStep[]) : [];
              const thinkingText = typeof meta.thinking === 'string' ? meta.thinking : '';
              const linkedArt =
                (meta.artifactUid ? artifactByUid.get(meta.artifactUid) : undefined) ||
                (m.stageUid ? artifactByStageUid.get(m.stageUid) : undefined);
              const artifactAttachment: AgentArtifactAttachment | undefined = linkedArt
                ? {
                    uid: linkedArt.uid,
                    title: linkedArt.title,
                    kind: linkedArt.kind,
                    filePath: linkedArt.filePath || meta.artifactFilePath,
                  }
                : meta.artifactUid || meta.artifactFilePath
                  ? {
                      uid: meta.artifactUid,
                      title: meta.artifactTitle || `${meta.stageName || '阶段'}产物`,
                      kind: meta.artifactKind || 'SUMMARY',
                      filePath: meta.artifactFilePath,
                    }
                  : undefined;

              const isLatestMsg = m.uid === messages[messages.length - 1]?.uid && !sending && !liveMentionCard && Boolean(m.botUid);
              const escalationHint = isLatestMsg
                ? meta.permissionMode === 'review'
                  ? 'review_plan'
                  : meta.permissionBlocked
                    ? 'blocked_need_turbo'
                    : null
                : null;

              return (
                <div key={m.uid} className="gmsg-row is-agent">
                  <AgentStreamCard
                    botName={m.senderName}
                    botAvatar={(m.botUid ? botAvatarByIdentity.byUid.get(m.botUid) : undefined) || botAvatarByIdentity.byName.get(m.senderName)}
                    roleKey={m.roleKey}
                    stageName={meta.stageName}
                    status={meta.status === 'FAILED' ? 'error' : meta.status === 'CANCELLED' ? 'cancelled' : 'done'}
                    content={m.content}
                    thinking={thinkingText}
                    toolSteps={toolSteps}
                    durationMs={typeof meta.durationMs === 'number' ? meta.durationMs : undefined}
                    promptTokens={typeof meta.promptTokens === 'number' ? meta.promptTokens : undefined}
                    completionTokens={typeof meta.completionTokens === 'number' ? meta.completionTokens : undefined}
                    timeLabel={formatTime(m.createdAt)}
                    diffTitle={meta.diffTitle}
                    onOpenDiff={meta.diffTitle ? () => setDrawerTab('diff') : undefined}
                    artifact={artifactAttachment}
                    onOpenArtifact={
                      artifactAttachment?.uid
                        ? () => openArtifactInDrawer(artifactAttachment.uid)
                        : undefined
                    }
                    onRevealArtifact={
                      artifactAttachment?.uid
                        ? () => handleRevealArtifact(artifactAttachment.uid!)
                        : undefined
                    }
                    escalationHint={escalationHint}
                    onAuthorizeContinue={
                      escalationHint && m.botUid
                        ? (mode, persist) => void handleAuthorizeGroupContinue(m.botUid!, m.senderName, mode, persist)
                        : undefined
                    }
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
                botAvatar={botAvatarByIdentity.byName.get(card.botName)}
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
                botAvatar={botAvatarByIdentity.byName.get(liveMentionCard.botName)}
                roleKey={liveMentionCard.roleKey}
                status={liveMentionCard.status}
                content={liveMentionCard.content}
                thinking={liveMentionCard.thinking}
                toolSteps={liveMentionCard.toolSteps}
                promptTokens={liveMentionCard.promptTokens}
                completionTokens={liveMentionCard.completionTokens}
                pendingPermission={liveMentionCard.pendingPermission}
                onDecidePermission={(id, dec) => void handleDecidePermission(id, dec)}
                onStop={() => void handleStopMention()}
                stopping={stopping}
              />
            </div>
          )}
        </div>

        {/* Atomic Highlighted @Mention Group Chat Composer (Feishu / WeChat / Cursor style) */}
        <MentionComposer
          bots={mentionableBots}
          sending={sending}
          resetKey={requirement.uid}
          prefill={composerPrefill}
          permissionMode={permissionMode}
          onPermissionModeChange={setPermissionMode}
          onSend={handleSend}
        />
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
                className={`drawer-tab ${drawerTab === 'artifacts' ? 'active' : ''}`}
                onClick={() => setDrawerTab('artifacts')}
              >
                <FileText size={13} /> 产物{docArtifacts.length > 0 ? ` (${docArtifacts.length})` : ''}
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
                        {st && artifactByStageUid.get(st.uid) && (
                          <div
                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 6, paddingTop: 6, borderTop: '1px dashed var(--border)' }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="muted mono" style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              <FileText size={10} style={{ verticalAlign: '-1px', marginRight: 4 }} />
                              {artifactByStageUid.get(st.uid)!.filePath?.split('/').pop() || artifactByStageUid.get(st.uid)!.title}
                            </span>
                            <button
                              type="button"
                              className="btn btn-xs"
                              onClick={() => openArtifactInDrawer(artifactByStageUid.get(st.uid)!.uid)}
                            >
                              阅读产物
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {drawerTab === 'artifacts' && (
            <div className="group-drawer-body artifact-drawer-body">
              {docArtifacts.length === 0 ? (
                <div className="group-empty-state">
                  <FileText size={22} className="muted" />
                  <strong>暂无阶段产物文档</strong>
                  <p className="muted" style={{ textAlign: 'center', margin: 0, maxWidth: 320 }}>
                    每个阶段完成后，AI 生成的方案设计、实现说明、审查报告和测试结果都会自动落盘为 Markdown 文档（归档于 <code>~/.flowdeck/artifacts/</code>）并展示在这里。
                  </p>
                </div>
              ) : (
                <>
                  {/* Stage Artifact Selector Pills */}
                  <div className="artifact-pill-strip">
                    {docArtifacts.map((art, idx) => {
                      const km = artifactKindMeta(art.kind);
                      const isSel = activeDocArtifact?.uid === art.uid;
                      return (
                        <button
                          key={art.uid}
                          type="button"
                          className={`artifact-tab-pill ${isSel ? 'active' : ''}`}
                          onClick={() => setSelectedArtifactUid(art.uid)}
                        >
                          <span className="mono muted" style={{ fontSize: 10.5 }}>#{idx + 1}</span>
                          <span>{art.title}</span>
                          <span className={`pill ${km.cls}`} style={{ fontSize: 10, padding: '0 5px' }}>{km.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {activeDocArtifact && (
                    <div className="artifact-reader-card">
                      <div className="artifact-reader-head">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span className={`pill ${artifactKindMeta(activeDocArtifact.kind).cls}`}>
                              {artifactKindMeta(activeDocArtifact.kind).label}
                            </span>
                            <strong style={{ fontSize: 13.5 }}>{activeDocArtifact.title}</strong>
                          </div>
                          <div className="artifact-path-row">
                            <code className="mono" title={activeDocArtifact.filePath || ''}>
                              {activeDocArtifact.filePath
                                ? shortenHomePath(activeDocArtifact.filePath)
                                : '~/.flowdeck/artifacts/（点击右侧「访达」可立即生成并定位 .md 文件）'}
                            </code>
                          </div>
                        </div>
                        <div className="artifact-reader-actions">
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => setArtifactViewMode((m) => (m === 'rendered' ? 'raw' : 'rendered'))}
                            title="切换 Markdown 渲染 / 源码视图"
                          >
                            <Code2 size={11} /> {artifactViewMode === 'rendered' ? '源码' : '渲染'}
                          </button>
                          {activeDocArtifact.filePath && (
                            <button
                              type="button"
                              className="btn btn-xs"
                              onClick={() => handleCopyArtText('path', activeDocArtifact.filePath!)}
                            >
                              {copiedArtKey === 'path' ? <Check size={11} /> : <Copy size={11} />}
                              {copiedArtKey === 'path' ? '已复制路径' : '复制路径'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => handleRevealArtifact(activeDocArtifact.uid)}
                            title="在访达中定位该 Markdown 产物文件"
                          >
                            <FolderOpen size={11} /> 访达打开
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => handleCopyArtText('body', activeDocArtifact.content)}
                          >
                            {copiedArtKey === 'body' ? <Check size={11} /> : <Copy size={11} />}
                            {copiedArtKey === 'body' ? '已复制' : '复制全文'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => handleDownloadArtifact(activeDocArtifact)}
                          >
                            <Download size={11} /> 下载 .md
                          </button>
                        </div>
                      </div>

                      <div className="artifact-reader-content">
                        {artifactViewMode === 'rendered' ? (
                          <MarkdownBody content={activeDocArtifact.content || '（空产物）'} />
                        ) : (
                          <pre className="artifact-pre" style={{ margin: 0, maxHeight: 'none' }}>
                            {activeDocArtifact.content || '（空产物）'}
                          </pre>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {drawerTab === 'diff' && (
            <div className="group-drawer-body" style={{ padding: 0 }}>
              {activeRun ? (
                <>
                  {/* P2: One-click Git Commit / Push / PR Draft Bar */}
                  <div className="git-pr-bar">
                    <button
                      type="button"
                      className={`btn btn-xs ${gitPanelOpen ? 'btn-ink' : ''}`}
                      disabled={gitDraftLoading}
                      onClick={async () => {
                        if (gitPanelOpen) {
                          setGitPanelOpen(false);
                          return;
                        }
                        setGitPanelOpen(true);
                        setGitDraftLoading(true);
                        setErr(null);
                        try {
                          const d = await fetchAPI<GitCommitDraft>(`/api/v1/runs/${activeRun.uid}/git/commit-draft`, {
                            method: 'POST',
                            body: '{}',
                          });
                          setGitDraft(d);
                          setGitCommitMsg(d.commitMessage || '');
                        } catch (e2) {
                          setErr(e2 instanceof Error ? e2.message : '生成 Git 提交草案失败');
                        } finally {
                          setGitDraftLoading(false);
                        }
                      }}
                    >
                      <GitMerge size={12} /> {gitDraftLoading ? '分析变更中...' : 'Git 提交 / PR 草案'}
                    </button>
                    {runDetail && runDetail.comments.filter((c) => !c.resolved).length > 0 && (
                      <span className="pill is-amber" style={{ fontSize: 10.5 }}>
                        待处理批注 {runDetail.comments.filter((c) => !c.resolved).length} 条
                      </span>
                    )}
                  </div>

                  {gitPanelOpen && gitDraft && (
                    <div className="git-pr-panel">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <span className="mono" style={{ fontSize: 11.5 }}>
                          分支 <strong>{gitDraft.branch}</strong> · {gitDraft.changedCount} 个待提交变更
                        </span>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => {
                            navigator.clipboard?.writeText(`# ${gitDraft.prTitle}\n\n${gitDraft.prBody}`).catch(() => {});
                            setCopiedPrBody(true);
                            window.setTimeout(() => setCopiedPrBody(false), 1800);
                            flash('已复制 PR 标题与 Markdown 说明');
                          }}
                        >
                          {copiedPrBody ? <Check size={11} /> : <Copy size={11} />}
                          {copiedPrBody ? '已复制 PR 草案' : '复制 PR Markdown'}
                        </button>
                      </div>
                      <input
                        className="input mono"
                        style={{ fontSize: 12 }}
                        value={gitCommitMsg}
                        onChange={(e) => setGitCommitMsg(e.target.value)}
                        placeholder="输入 Commit Message..."
                      />
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={gitPushing || !gitCommitMsg.trim()}
                          onClick={async () => {
                            setGitPushing(true);
                            setErr(null);
                            try {
                              const res = await fetchAPI<GitCommitPushResult>(`/api/v1/runs/${activeRun.uid}/git/commit-push`, {
                                method: 'POST',
                                body: JSON.stringify({ message: gitCommitMsg.trim(), push: false }),
                              });
                              flash(res.committed ? `已提交到本地分支 ${res.branch} (${res.commitSha})` : `工作区干净，当前 HEAD ${res.commitSha}`);
                              setGitPanelOpen(false);
                              await loadRoomData();
                            } catch (e2) {
                              setErr(e2 instanceof Error ? e2.message : 'Git 提交失败');
                            } finally {
                              setGitPushing(false);
                            }
                          }}
                        >
                          {gitPushing ? '提交中...' : '仅本地 Commit'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ink btn-xs"
                          disabled={gitPushing || !gitCommitMsg.trim()}
                          onClick={async () => {
                            setGitPushing(true);
                            setErr(null);
                            try {
                              const res = await fetchAPI<GitCommitPushResult>(`/api/v1/runs/${activeRun.uid}/git/commit-push`, {
                                method: 'POST',
                                body: JSON.stringify({ message: gitCommitMsg.trim(), push: true }),
                              });
                              flash(`已提交并推送分支 ${res.branch} (${res.commitSha})`);
                              setGitPanelOpen(false);
                              await loadRoomData();
                            } catch (e2) {
                              setErr(e2 instanceof Error ? e2.message : 'Commit & Push 失败');
                            } finally {
                              setGitPushing(false);
                            }
                          }}
                        >
                          <GitMerge size={11} /> {gitPushing ? '推送中...' : 'Commit & Push'}
                        </button>
                      </div>
                    </div>
                  )}

                  <DiffViewer
                    diffArtifact={latestDiffArtifact}
                    comments={runDetail?.comments || []}
                    branchName={activeRun.branchName}
                    canRefresh={Boolean(activeRun.worktreePath)}
                    canRejectGate={liveRun?.status === 'WAITING_APPROVAL'}
                    rejecting={actingGate}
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
                    onDeleteComment={async (commentUid) => {
                      await fetchAPI(`/api/v1/runs/${activeRun.uid}/comments/${commentUid}`, {
                        method: 'DELETE',
                      });
                      await loadRoomData();
                    }}
                    onRejectWithComments={async (summary) => {
                      await handleGateDecision('REJECT', summary);
                      setDrawerTab(null);
                    }}
                    onSendCommentsToChat={(formattedFeedback) => {
                      const coderBot =
                        mentionableBots.find((b) => /coder|dev|implement|claude|codex/i.test(`${b.roleKey} ${b.name}`)) ||
                        mentionableBots[0] ||
                        null;
                      setComposerPrefill({ bot: coderBot, text: formattedFeedback, seq: Date.now() });
                      setDrawerTab(null);
                      flash('已将行级批注填入群聊输入框，确认后按 Enter 发送');
                    }}
                  />
                </>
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
              {!localSession ? (
                <div className="group-empty-state">
                  <Terminal size={22} className="muted" />
                  <strong>本地 Worktree 终端</strong>
                  <p className="muted" style={{ textAlign: 'center', margin: 0 }}>
                    为当前需求创建隔离 Git Worktree，直接在终端运行命令或一键接管 Claude / Codex 交互会话。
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
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span className="pill is-green mono"><GitBranch size={10} /> {localSession.branchName}</span>
                      <span className="muted mono" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {localSession.worktreePath}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      {(['shell', 'claude', 'codex'] as const).map((cmd) => (
                        <button
                          key={cmd}
                          type="button"
                          className={`btn btn-xs ${terminalCmd === cmd ? 'btn-ink' : ''}`}
                          onClick={() => setTerminalCmd(cmd)}
                        >
                          {cmd === 'shell' ? 'Shell' : `接管 ${cmd}`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ flex: 1, minHeight: 320, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
                    <XTermPane key={`${localSession.uid}-${terminalCmd}`} sessionUid={localSession.uid} initialCmd={terminalCmd} theme={theme} />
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
