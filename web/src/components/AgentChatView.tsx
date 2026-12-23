import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Bot,
  Check,
  ChevronUp,
  FolderGit2,
  History,
  Loader2,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Pencil,
  Plug,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { chatStreamURL, chatTerminalWSURL, fetchAPI } from '../api';
import type { AttachmentRef, BotAgent, ChatMessage, ChatSession, Project, ToolStep } from '../types';
import { AttachmentStrip, extractClipboardFiles, uploadFilesList } from './AttachmentStrip';
import { confirmAction } from './ConfirmDialog';
import { XTermPane } from './XTermPane';
import {
  AgentStreamCard,
  applyToolResult,
  upsertToolStep,
  type AgentCardStatus,
  type LivePermissionPrompt,
} from './AgentStreamCard';
import {
  PermissionModePicker,
  loadSavedPermissionMode,
  savePermissionMode,
  type PermissionMode,
} from './PermissionModePicker';

interface AgentChatViewProps {
  theme: 'dark' | 'light';
  bots: BotAgent[];
  projects: Project[];
  focusSessionUid?: string | null;
  focusSignal?: number;
  onSessionsCountChange?: (count: number) => void;
  onWorkspaceDataChanged?: () => void;
}

interface LiveChatCard {
  key: string;
  botUid?: string;
  botName: string;
  roleKey?: string;
  status: AgentCardStatus;
  content: string;
  thinking: string;
  toolSteps: ToolStep[];
  promptTokens?: number;
  completionTokens?: number;
  pendingPermission?: LivePermissionPrompt | null;
}

interface ParsedTrace {
  toolSteps: ToolStep[];
  thinking: string;
  attachments: AttachmentRef[];
  event?: string;
  carryContext?: boolean;
  permissionMode?: PermissionMode | string;
  permissionBlocked?: boolean;
}

function parseSavedTrace(raw?: string): ParsedTrace {
  if (!raw || !raw.trim()) return { toolSteps: [], thinking: '', attachments: [] };
  try {
    const parsed = JSON.parse(raw) as any;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        toolSteps: Array.isArray(parsed.toolSteps) ? (parsed.toolSteps as ToolStep[]) : [],
        thinking: typeof parsed.thinking === 'string' ? parsed.thinking : '',
        attachments: Array.isArray(parsed.attachments) ? (parsed.attachments as AttachmentRef[]) : [],
        event: typeof parsed.event === 'string' ? parsed.event : undefined,
        carryContext: typeof parsed.carryContext === 'boolean' ? parsed.carryContext : undefined,
        permissionMode: typeof parsed.permissionMode === 'string' ? parsed.permissionMode : undefined,
        permissionBlocked: typeof parsed.permissionBlocked === 'boolean' ? parsed.permissionBlocked : undefined,
      };
    }
  } catch {
    // ignore malformed trace JSON
  }
  return { toolSteps: [], thinking: '', attachments: [] };
}

function formatSessionTime(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfDay) / 86400000);
    if (diffDays === 0) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    }
    if (diffDays === 1) {
      return '昨天';
    }
    return d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  } catch {
    return '';
  }
}

function getTimeBucketLabel(iso?: string): string {
  if (!iso) return '更早';
  try {
    const d = new Date(iso);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfDay) / 86400000);
    if (diffDays <= 0) return '今天';
    if (diffDays === 1) return '昨天';
    if (diffDays <= 7) return '近 7 天';
    return '更早';
  } catch {
    return '更早';
  }
}

function formatMsgTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function countCSV(csv?: string): number {
  if (!csv || !csv.trim()) return 0;
  return csv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean).length;
}

function providerDotColor(provider?: string): string {
  const p = (provider || '').toLowerCase();
  if (p.includes('claude') || p.includes('anthropic')) return '#e08b4f';
  if (p.includes('codex') || p.includes('openai') || p.includes('gpt')) return '#34d399';
  if (p.includes('gemini') || p.includes('google')) return '#60a5fa';
  if (p.includes('deepseek') || p.includes('qwen') || p.includes('kimi')) return '#a78bfa';
  if (p.includes('ollama')) return '#facc15';
  return 'var(--accent)';
}

export function AgentChatView({
  theme,
  bots,
  projects,
  focusSessionUid,
  focusSignal,
  onSessionsCountChange,
  onWorkspaceDataChanged,
}: AgentChatViewProps) {
  const availableBots = useMemo(
    () => bots.filter((b) => b.enabled),
    [bots],
  );
  const botByUid = useMemo(() => {
    const map = new Map<string, BotAgent>();
    for (const b of bots) map.set(b.uid, b);
    return map;
  }, [bots]);
  const projectByUid = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.uid, p);
    return map;
  }, [projects]);

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [historyCollapsed, setHistoryCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('flowdeck.chatHistoryCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const [search, setSearch] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem('flowdeck.chatHistoryCollapsed', historyCollapsed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [historyCollapsed]);

  // Bottom Antigravity-style Agent Switcher & Permission Mode state
  const [pickBotUid, setPickBotUid] = useState<string>('');
  const [pickProjectUid, setPickProjectUid] = useState<string>('');
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() => loadSavedPermissionMode());
  const [botPickerOpen, setBotPickerOpen] = useState(false);
  const [carryContextOnSwitch, setCarryContextOnSwitch] = useState(true);
  const [switchingBot, setSwitchingBot] = useState(false);
  const [botSearch, setBotSearch] = useState('');
  const botPickerRef = useRef<HTMLDivElement | null>(null);

  // Attachments (drag & drop / Cmd+V screenshot / file picker)
  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const [uploadingAtt, setUploadingAtt] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Terminal Takeover dock
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalMode, setTerminalMode] = useState<'takeover' | 'shell'>('takeover');
  const [terminalNonce, setTerminalNonce] = useState(0);

  // Active conversation state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [liveCard, setLiveCard] = useState<LiveChatCard | null>(null);

  // Inline title rename
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const sendingRef = useRef(false);
  const esRef = useRef<EventSource | null>(null);
  const attachedStreamRef = useRef<string>('');
  const streamBoxRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const shouldForceScrollRef = useRef(true);

  useEffect(() => {
    if (!focusSignal) return;
    if (focusSessionUid === '__new__') {
      setCreatingNew(true);
      setSelectedUid(null);
      setMessages([]);
      setTerminalOpen(false);
      setErr(null);
    } else if (focusSessionUid) {
      setCreatingNew(false);
      setSelectedUid(focusSessionUid);
    }
  }, [focusSessionUid, focusSignal]);

  useEffect(() => {
    if (!pickBotUid && availableBots.length > 0) {
      setPickBotUid(availableBots[0].uid);
    }
  }, [availableBots, pickBotUid]);

  // Close searchable Bot switcher on outside click or Escape
  useEffect(() => {
    if (!botPickerOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (botPickerRef.current && !botPickerRef.current.contains(ev.target as Node)) {
        setBotPickerOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setBotPickerOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [botPickerOpen]);

  const filteredPickerBots = useMemo(() => {
    const q = botSearch.trim().toLowerCase();
    if (!q) return availableBots;
    return availableBots.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        (b.roleKey || '').toLowerCase().includes(q) ||
        (b.provider || '').toLowerCase().includes(q) ||
        (b.model || '').toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q),
    );
  }, [availableBots, botSearch]);

  const scrollToBottom = useCallback(() => {
    const el = streamBoxRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const loadSessions = useCallback(
    async (selectFirstIfEmpty = false) => {
      try {
        const list = await fetchAPI<ChatSession[]>('/api/v1/chat/sessions');
        setSessions(list);
        onSessionsCountChange?.(list.length);
        if (selectFirstIfEmpty && list.length > 0) {
          setSelectedUid((cur) => cur || list[0].uid);
        }
      } catch (e) {
        setErr(e instanceof Error ? e.message : '加载对话列表失败');
      } finally {
        setLoadingSessions(false);
      }
    },
    [onSessionsCountChange],
  );

  const loadSessionsRef = useRef(loadSessions);
  loadSessionsRef.current = loadSessions;

  useEffect(() => {
    void loadSessions(true);
  }, [loadSessions]);

  const activeSession = useMemo(
    () => (!creatingNew && selectedUid ? sessions.find((s) => s.uid === selectedUid) || null : null),
    [sessions, selectedUid, creatingNew],
  );

  const activeBot = useMemo(() => {
    if (activeSession) return botByUid.get(activeSession.botUid) || null;
    return botByUid.get(pickBotUid) || availableBots[0] || null;
  }, [activeSession, botByUid, pickBotUid, availableBots]);

  const loadMessages = useCallback(async (sessUid: string) => {
    setLoadingMsgs(true);
    try {
      const list = await fetchAPI<ChatMessage[]>(`/api/v1/chat/sessions/${sessUid}/messages`);
      setMessages(list);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载对话历史失败');
    } finally {
      setLoadingMsgs(false);
    }
  }, []);

  const loadMessagesRef = useRef(loadMessages);
  loadMessagesRef.current = loadMessages;
  const onWorkspaceDataChangedRef = useRef(onWorkspaceDataChanged);
  onWorkspaceDataChangedRef.current = onWorkspaceDataChanged;

  // Attach native EventSource to an in-flight chat stream (works on send AND tab-switch recovery!)
  const attachChatStream = useCallback(
    (streamId: string, sessUid: string, botName: string, roleKey?: string, botUid?: string): Promise<void> => {
      if (!streamId) return Promise.resolve();
      if (attachedStreamRef.current === streamId && esRef.current) {
        return Promise.resolve();
      }
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      attachedStreamRef.current = streamId;
      sendingRef.current = true;
      setSending(true);
      setLiveCard({
        key: streamId,
        botUid,
        botName,
        roleKey,
        status: 'thinking',
        content: '',
        thinking: '',
        toolSteps: [],
      });

      return new Promise<void>((resolve) => {
        const es = new EventSource(chatStreamURL(streamId));
        esRef.current = es;
        let finished = false;
        let lastSeq = 0;

        const finish = (refresh = false) => {
          if (finished) return;
          finished = true;
          es.close();
          if (esRef.current === es) esRef.current = null;
          if (attachedStreamRef.current === streamId) attachedStreamRef.current = '';
          sendingRef.current = false;
          setSending(false);
          setStopping(false);
          if (refresh) {
            void loadMessagesRef.current(sessUid);
            void loadSessionsRef.current(false);
            onWorkspaceDataChangedRef.current?.();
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
          setLiveCard((prev) => ({
            key: streamId,
            botUid: data.botUid || prev?.botUid || botUid,
            botName: data.botName || botName,
            roleKey: data.roleKey || roleKey,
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
          setLiveCard((prev) =>
            prev
              ? { ...prev, status: prev.content ? 'streaming' : 'thinking', thinking: prev.thinking + data.delta }
              : prev,
          );
        });

        es.addEventListener('tool_call', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data) return;
          setLiveCard((prev) =>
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
          setLiveCard((prev) =>
            prev ? { ...prev, toolSteps: applyToolResult(prev.toolSteps, data) } : prev,
          );
        });

        es.addEventListener('text', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data?.delta) return;
          setLiveCard((prev) =>
            prev ? { ...prev, status: 'streaming', content: prev.content + data.delta } : prev,
          );
        });

        es.addEventListener('usage', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          if (!data) return;
          setLiveCard((prev) =>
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
          setLiveCard((prev) =>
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
          setLiveCard((prev) => (prev ? { ...prev, pendingPermission: null } : prev));
        });

        es.addEventListener('done', (raw) => {
          const data = parsePayload(raw as MessageEvent);
          setLiveCard(null);
          if (data?.assistantMessage?.uid) {
            setMessages((prev) =>
              prev.some((x) => x.uid === data.assistantMessage.uid)
                ? prev
                : [...prev, data.assistantMessage as ChatMessage],
            );
          }
          if (data?.session?.uid) {
            setSessions((prev) =>
              prev.map((s) => (s.uid === data.session.uid ? (data.session as ChatSession) : s)),
            );
          }
          finish(true);
        });

        es.addEventListener('error', (raw) => {
          const msgEv = raw as MessageEvent;
          if (msgEv?.data) {
            const data = parsePayload(msgEv);
            setLiveCard(null);
            setErr(data?.error || '对话执行出错');
            finish(true);
            return;
          }
          if (es.readyState === EventSource.CLOSED) {
            setLiveCard(null);
            finish(true);
          }
        });
      });
    },
    [],
  );

  // Load persisted messages + recover any in-flight stream when switching sessions or returning to this tab
  useEffect(() => {
    let cancelled = false;
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    attachedStreamRef.current = '';
    sendingRef.current = false;
    setSending(false);
    setStopping(false);
    setLiveCard(null);
    setEditingTitle(false);
    setBotPickerOpen(false);
    setErr(null);
    isNearBottomRef.current = true;
    shouldForceScrollRef.current = true;

    if (!activeSession) {
      setMessages([]);
      return;
    }

    const uid = activeSession.uid;
    void loadMessages(uid);

    fetchAPI<{
      active: { streamId: string; botUid?: string; botName: string; roleKey?: string } | null;
    }>(`/api/v1/chat/sessions/${uid}/active-stream`)
      .then((res) => {
        if (cancelled) return;
        if (res?.active?.streamId) {
          void attachChatStream(
            res.active.streamId,
            uid,
            res.active.botName,
            res.active.roleKey,
            res.active.botUid,
          );
        }
      })
      .catch(() => {
        // ignore
      });

    return () => {
      cancelled = true;
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      attachedStreamRef.current = '';
    };
  }, [activeSession?.uid, loadMessages, attachChatStream]);

  // Stick-to-bottom auto-scroll
  useEffect(() => {
    if (shouldForceScrollRef.current && messages.length > 0) {
      shouldForceScrollRef.current = false;
      requestAnimationFrame(scrollToBottom);
      return;
    }
    if (isNearBottomRef.current) {
      requestAnimationFrame(scrollToBottom);
    }
  }, [messages.length, liveCard?.content, liveCard?.thinking, liveCard?.toolSteps.length, scrollToBottom]);

  const handleSwitchBot = async (nextBot: BotAgent, overrideCarry?: boolean) => {
    if (!activeSession) {
      setPickBotUid(nextBot.uid);
      setBotPickerOpen(false);
      return;
    }
    if (sendingRef.current || switchingBot) return;
    const carry = overrideCarry ?? carryContextOnSwitch;
    if (activeSession.botUid === nextBot.uid && carry) {
      setBotPickerOpen(false);
      return;
    }
    setSwitchingBot(true);
    setErr(null);
    try {
      const res = await fetchAPI<{
        session: ChatSession;
        noticeMessage?: ChatMessage | null;
      }>(`/api/v1/chat/sessions/${activeSession.uid}/switch-bot`, {
        method: 'POST',
        body: JSON.stringify({
          botUid: nextBot.uid,
          carryContext: carry,
        }),
      });
      if (res.session?.uid) {
        setSessions((prev) => prev.map((s) => (s.uid === res.session.uid ? res.session : s)));
      }
      if (res.noticeMessage?.uid) {
        isNearBottomRef.current = true;
        setMessages((prev) =>
          prev.some((m) => m.uid === res.noticeMessage!.uid) ? prev : [...prev, res.noticeMessage!],
        );
      }
      setBotPickerOpen(false);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '切换 Agent 失败');
    } finally {
      setSwitchingBot(false);
    }
  };

  const handleStop = async () => {
    const uid = activeSession?.uid || selectedUid;
    if (!uid || stopping) return;
    setStopping(true);
    try {
      await fetchAPI(`/api/v1/chat/sessions/${uid}/stop`, {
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
      setLiveCard((prev) => (prev ? { ...prev, pendingPermission: null } : prev));
      if (decision === 'allow_always') {
        savePermissionMode('turbo');
        setPermissionMode('turbo');
      }
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '提交权限授权失败');
    }
  };

  const sendChatText = async (rawText: string, outgoingAttachments: AttachmentRef[], overrideMode?: PermissionMode) => {
    const text = rawText.trim();
    if ((!text && outgoingAttachments.length === 0) || sendingRef.current) return;

    const targetBot = activeBot;
    if (!targetBot) {
      setErr('请先在「我的 BOTS」中配置至少一个可用的机器人');
      return;
    }

    const effectiveMode = overrideMode || permissionMode;
    sendingRef.current = true;
    setSending(true);
    setErr(null);
    isNearBottomRef.current = true;
    shouldForceScrollRef.current = true;

    try {
      let targetSession = activeSession;
      if (!targetSession) {
        const created = await fetchAPI<ChatSession>('/api/v1/chat/sessions', {
          method: 'POST',
          body: JSON.stringify({
            botUid: targetBot.uid,
            projectUid: pickProjectUid,
            scope: 'PERSONAL',
          }),
        });
        targetSession = created;
        setSessions((prev) => [created, ...prev]);
        onSessionsCountChange?.(sessions.length + 1);
        setCreatingNew(false);
        setSelectedUid(created.uid);
      }

      // Optimistic live card at 0ms
      setLiveCard({
        key: 'chat_live',
        botUid: targetBot.uid,
        botName: targetBot.name,
        roleKey: targetBot.roleKey,
        status: 'thinking',
        content: '',
        thinking: '',
        toolSteps: [],
        pendingPermission: null,
      });

      const started = await fetchAPI<{
        userMessage: ChatMessage;
        session: ChatSession;
        streamId: string;
        botName: string;
        roleKey?: string;
      }>(`/api/v1/chat/sessions/${targetSession.uid}/messages/async`, {
        method: 'POST',
        body: JSON.stringify({
          content: text || '请查看并分析附加的文件/图片。',
          attachments: outgoingAttachments,
          permissionMode: effectiveMode,
          dryRun: false,
        }),
      });

      if (started.userMessage?.uid) {
        setMessages((prev) =>
          prev.some((x) => x.uid === started.userMessage.uid) ? prev : [...prev, started.userMessage],
        );
      }
      if (started.session?.uid) {
        setSessions((prev) => {
          const exists = prev.some((s) => s.uid === started.session.uid);
          if (!exists) return [started.session, ...prev];
          return prev.map((s) => (s.uid === started.session.uid ? started.session : s));
        });
      }

      await attachChatStream(
        started.streamId,
        targetSession.uid,
        started.botName || targetBot.name,
        started.roleKey || targetBot.roleKey,
        targetBot.uid,
      );
    } catch (e2) {
      setLiveCard(null);
      setErr(e2 instanceof Error ? e2.message : '发送消息失败');
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if ((!text && attachments.length === 0) || sendingRef.current) return;
    const outgoingAttachments = [...attachments];
    setDraft('');
    setAttachments([]);
    await sendChatText(text, outgoingAttachments);
  };

  const handleAuthorizeContinue = async (targetMode: PermissionMode, persistMode: boolean) => {
    if (sendingRef.current) return;
    if (persistMode) {
      savePermissionMode(targetMode);
      setPermissionMode(targetMode);
    }
    const prompt =
      targetMode === 'turbo'
        ? persistMode
          ? '已切换为全权 (Turbo) 模式，请立即继续并完成刚才受限的文件修改或命令操作。'
          : '已仅允许本次操作临时放行，请立即继续并完成刚才受限的文件修改或命令操作。'
        : '已允许本次写入，请立即按上述方案执行修改并落盘。';
    await sendChatText(prompt, [], targetMode);
  };

  const handleRenameSession = async () => {
    if (!activeSession) return;
    const nextTitle = titleDraft.trim();
    setEditingTitle(false);
    if (!nextTitle || nextTitle === activeSession.title) return;
    try {
      const updated = await fetchAPI<ChatSession>(`/api/v1/chat/sessions/${activeSession.uid}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: nextTitle }),
      });
      setSessions((prev) => prev.map((s) => (s.uid === updated.uid ? updated : s)));
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '重命名失败');
    }
  };

  const handleAttachFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setUploadingAtt(true);
    setErr(null);
    try {
      const uploaded = await uploadFilesList(files);
      setAttachments((prev) => [...prev, ...uploaded]);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '附件上传失败');
    } finally {
      setUploadingAtt(false);
    }
  };

  const handleResetNativeSession = async () => {
    if (!activeSession) return;
    try {
      const updated = await fetchAPI<ChatSession>(`/api/v1/chat/sessions/${activeSession.uid}/reset-native`, {
        method: 'POST',
        body: '{}',
      });
      setSessions((prev) => prev.map((s) => (s.uid === updated.uid ? updated : s)));
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '重置原生会话失败');
    }
  };

  const handleBindProject = async (nextProjUid: string) => {
    if (!activeSession) {
      setPickProjectUid(nextProjUid);
      return;
    }
    try {
      const updated = await fetchAPI<ChatSession>(`/api/v1/chat/sessions/${activeSession.uid}`, {
        method: 'PATCH',
        body: JSON.stringify({ projectUid: nextProjUid }),
      });
      setSessions((prev) => prev.map((s) => (s.uid === updated.uid ? updated : s)));
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '更新关联项目失败');
    }
  };

  const handleDeleteSession = async (sess: ChatSession) => {
    const ok = await confirmAction({
      title: '删除对话',
      message: `确定删除对话「${sess.title}」及其全部聊天记录？`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await fetchAPI(`/api/v1/chat/sessions/${sess.uid}`, { method: 'DELETE' });
      setSessions((prev) => {
        const next = prev.filter((s) => s.uid !== sess.uid);
        onSessionsCountChange?.(next.length);
        if (selectedUid === sess.uid) {
          setSelectedUid(next[0]?.uid || null);
        }
        return next;
      });
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '删除对话失败');
    }
  };

  const startNewChat = () => {
    setCreatingNew(true);
    setSelectedUid(null);
    setMessages([]);
    setTerminalOpen(false);
    setErr(null);
  };

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.summary || '').toLowerCase().includes(q) ||
        (s.botName || '').toLowerCase().includes(q),
    );
  }, [sessions, search]);

  const groupedSessions = useMemo(() => {
    const order = ['今天', '昨天', '近 7 天', '更早'];
    const map = new Map<string, ChatSession[]>();
    for (const s of filteredSessions) {
      const label = getTimeBucketLabel(s.lastMessageAt || s.createdAt);
      const arr = map.get(label) || [];
      arr.push(s);
      map.set(label, arr);
    }
    return order
      .map((label) => ({ label, items: map.get(label) || [] }))
      .filter((g) => g.items.length > 0);
  }, [filteredSessions]);

  const hasConversationTurns = useMemo(
    () => messages.some((m) => m.role === 'user' || m.role === 'assistant'),
    [messages],
  );

  const liveBot = liveCard?.botUid ? botByUid.get(liveCard.botUid) : activeBot;

  return (
    <div className="agent-chat-shell">
      {/* Main Conversation Stage (Primary Left/Center Pane) */}
      <div className="chat-stage-pane">
        <header className="group-room-head chat-room-head">
          <div className="group-room-head-left chat-room-head-left">
            {activeSession ? (
              editingTitle ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    className="input"
                    style={{ height: 26, width: 240, fontSize: 12.5 }}
                    value={titleDraft}
                    autoFocus
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') void handleRenameSession();
                      if (e.key === 'Escape') setEditingTitle(false);
                    }}
                  />
                  <button type="button" className="icon-btn" onClick={() => void handleRenameSession()} title="保存标题">
                    <Check size={13} />
                  </button>
                  <button type="button" className="icon-btn" onClick={() => setEditingTitle(false)} title="取消">
                    <X size={13} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="pipeline-title-trigger"
                  title="点击重命名对话"
                  onClick={() => {
                    setTitleDraft(activeSession.title);
                    setEditingTitle(true);
                  }}
                >
                  <span className="group-room-title">{activeSession.title}</span>
                  <Pencil size={11} className="muted" style={{ flexShrink: 0 }} />
                </button>
              )
            ) : (
              <>
                <MessageSquare size={15} className="muted" style={{ flexShrink: 0 }} />
                <h2 className="ws-title">新对话</h2>
              </>
            )}
          </div>

          <div className="group-room-actions chat-room-actions">
            <label
              className="chat-proj-bind"
              title={(() => {
                const pUid = activeSession ? activeSession.projectUid || '' : pickProjectUid;
                const p = projectByUid.get(pUid);
                return p
                  ? `已关联项目「${p.name}」${p.repoPath ? ` (${p.repoPath})` : ''}`
                  : '可选：关联本地项目，让 Agent 在该仓库目录中工作并读取项目规范';
              })()}
            >
              <FolderGit2 size={13} className="muted" style={{ flexShrink: 0 }} />
              <select
                className="select chat-proj-select"
                value={activeSession ? activeSession.projectUid || '' : pickProjectUid}
                onChange={(e) => void handleBindProject(e.target.value)}
              >
                <option value="">不关联项目目录</option>
                {projects.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {activeSession && (
              <>
                {activeSession.nativeSessionId && (
                  <span
                    className="pill is-green"
                    style={{ flexShrink: 0, fontSize: 10.5, gap: 4 }}
                    title={`原生会话续接已激活（${activeSession.nativeSessionProvider}: ${activeSession.nativeSessionId}），下轮将直接续接 CLI 会话节省 Token`}
                  >
                    原生续接
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 16, height: 16 }}
                      title="重置原生会话（保留聊天记录，下一轮开启新 CLI 会话）"
                      onClick={() => void handleResetNativeSession()}
                    >
                      <RotateCcw size={10} />
                    </button>
                  </span>
                )}
                <button
                  type="button"
                  className={`btn btn-xs ${terminalOpen ? 'btn-ink' : ''}`}
                  style={{ flexShrink: 0 }}
                  title="在内置终端直接接管当前项目目录或 CLI 会话"
                  onClick={() => setTerminalOpen((v) => !v)}
                >
                  <Terminal size={12} /> 终端接管
                </button>
                <button type="button" className="btn btn-xs" style={{ flexShrink: 0 }} onClick={startNewChat}>
                  <Plus size={12} /> 新建对话
                </button>
              </>
            )}
            {historyCollapsed && (
              <button
                type="button"
                className="icon-btn"
                title="展开右侧对话历史"
                onClick={() => setHistoryCollapsed(false)}
              >
                <PanelRightOpen size={15} />
              </button>
            )}
          </div>
        </header>

        {err && <div className="alert-strip">{err}</div>}

        {/* Chat Stream OR New Session Landing */}
        <div
          ref={streamBoxRef}
          className="group-chat-stream"
          onScroll={(e) => {
            const el = e.currentTarget;
            isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
          }}
        >
          {!activeSession ? (
            <div className="chat-new-landing">
              {activeBot ? (
                <div className="chat-active-agent-hero">
                  <div className="chat-hero-kicker">
                    <span
                      className="chat-engine-dot"
                      style={{ background: providerDotColor(activeBot.provider) }}
                    />
                    <span className="mono">{activeBot.provider}</span>
                    {activeBot.model && <span className="muted mono">· {activeBot.model}</span>}
                  </div>
                  <strong style={{ fontSize: 17, letterSpacing: '-0.01em' }}>{activeBot.name}</strong>
                  <div className="muted" style={{ fontSize: 12.5, maxWidth: 460, textAlign: 'center', lineHeight: 1.6 }}>
                    {activeBot.description || '已自动装载该 Agent 绑定的 MCP 服务、Skills 与规范记忆。'}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                    {countCSV(activeBot.mcpServerUidsCsv) + countCSV(activeBot.mcpToolUidsCsv) > 0 && (
                      <span className="pill is-cyan">
                        <Plug size={10} /> 已挂载 {countCSV(activeBot.mcpServerUidsCsv) + countCSV(activeBot.mcpToolUidsCsv)} 项 MCP
                      </span>
                    )}
                    {countCSV(activeBot.skillUidsCsv) > 0 && (
                      <span className="pill is-violet">
                        <Sparkles size={10} /> 已挂载 {countCSV(activeBot.skillUidsCsv)} 项 Skills
                      </span>
                    )}
                  </div>
                  <p className="muted" style={{ margin: '4px 0 0', fontSize: 11.5, textAlign: 'center' }}>
                    对话过程中可随时在输入框左下角切换 Agent，并自由控制是否携带上下文交接
                  </p>
                </div>
              ) : (
                <div className="group-empty-state">
                  <div className="empty-state-icon">
                    <Bot size={22} />
                  </div>
                  <strong>暂无可用的 Agent</strong>
                  <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                    请先前往「我的 BOTS」启用或创建一个本机/API 机器人。
                  </p>
                </div>
              )}
            </div>
          ) : loadingMsgs && messages.length === 0 ? (
            <div className="empty-state">加载历史消息中...</div>
          ) : messages.length === 0 && !liveCard ? (
            <div className="group-empty-state">
              <div className="empty-state-icon">
                <Bot size={22} />
              </div>
              <strong>{activeSession.botName}</strong>
              <p className="muted" style={{ margin: 0, textAlign: 'center', maxWidth: 420 }}>
                在下方直接输入问题或指令，随时可切换不同 Agent 协同完成任务。
              </p>
            </div>
          ) : (
            messages.map((m, idx) => {
              const trace = parseSavedTrace(m.toolEventsJson);
              if (m.role === 'system') {
                return (
                  <div key={m.uid} className="chat-switch-divider">
                    <span className={`chat-switch-divider-pill ${trace.carryContext === false ? 'is-fresh' : ''}`}>
                      <ArrowLeftRight size={11} />
                      <span>{m.content}</span>
                    </span>
                  </div>
                );
              }
              if (m.role === 'user') {
                return (
                  <div key={m.uid} className="gmsg-row is-user">
                    <div className="gmsg-bubble is-user">
                      {trace.attachments.length > 0 && (
                        <AttachmentStrip attachments={trace.attachments} compact />
                      )}
                      <div className="gmsg-text">{m.content}</div>
                    </div>
                  </div>
                );
              }
              const msgBot = (m.botUid ? botByUid.get(m.botUid) : null) || activeBot;
              const isLatestAssistant = idx === messages.length - 1 && !sending && !liveCard;
              const escalationHint = isLatestAssistant
                ? trace.permissionMode === 'review'
                  ? 'review_plan'
                  : trace.permissionBlocked
                    ? 'blocked_need_turbo'
                    : null
                : null;
              return (
                <div key={m.uid} className="gmsg-row is-agent">
                  <AgentStreamCard
                    botName={m.botName || activeSession.botName}
                    botAvatar={msgBot?.avatar}
                    roleKey={m.roleKey || msgBot?.roleKey}
                    status={m.status === 'FAILED' ? 'error' : m.status === 'CANCELLED' ? 'cancelled' : 'done'}
                    content={m.content}
                    thinking={trace.thinking}
                    toolSteps={trace.toolSteps}
                    durationMs={m.elapsedMs > 0 ? m.elapsedMs : undefined}
                    promptTokens={m.promptTokens > 0 ? m.promptTokens : undefined}
                    completionTokens={m.completionTokens > 0 ? m.completionTokens : undefined}
                    timeLabel={formatMsgTime(m.createdAt)}
                    escalationHint={escalationHint}
                    onAuthorizeContinue={
                      escalationHint ? (mode, persist) => void handleAuthorizeContinue(mode, persist) : undefined
                    }
                  />
                </div>
              );
            })
          )}

          {liveCard && (
            <div className="gmsg-row is-agent">
              <AgentStreamCard
                botName={liveCard.botName}
                botAvatar={liveBot?.avatar}
                roleKey={liveCard.roleKey}
                status={liveCard.status}
                content={liveCard.content}
                thinking={liveCard.thinking}
                toolSteps={liveCard.toolSteps}
                promptTokens={liveCard.promptTokens}
                completionTokens={liveCard.completionTokens}
                pendingPermission={liveCard.pendingPermission}
                onDecidePermission={(id, dec) => void handleDecidePermission(id, dec)}
                onStop={() => void handleStop()}
                stopping={stopping}
              />
            </div>
          )}
        </div>

        {/* Optional Interactive Terminal Takeover Dock */}
        {terminalOpen && activeSession && (
          <div className="chat-term-dock">
            <div className="chat-term-dock-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Terminal size={13} color="var(--accent)" />
                <strong style={{ fontSize: 12 }}>终端接管</strong>
                <span className="muted mono" style={{ fontSize: 11 }}>
                  {terminalMode === 'takeover'
                    ? activeSession.nativeSessionId
                      ? `续接 ${activeBot?.provider || 'CLI'} 会话 (${activeSession.nativeSessionId.slice(0, 8)}…)`
                      : `启动 ${activeBot?.provider || 'CLI'} 交互模式`
                    : '项目目录 Shell'}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className={`btn btn-xs ${terminalMode === 'takeover' ? 'btn-ink' : ''}`}
                  onClick={() => {
                    setTerminalMode('takeover');
                    setTerminalNonce((n) => n + 1);
                  }}
                >
                  接管 Agent
                </button>
                <button
                  type="button"
                  className={`btn btn-xs ${terminalMode === 'shell' ? 'btn-ink' : ''}`}
                  onClick={() => {
                    setTerminalMode('shell');
                    setTerminalNonce((n) => n + 1);
                  }}
                >
                  普通 Shell
                </button>
                <button type="button" className="icon-btn" title="关闭终端面板" onClick={() => setTerminalOpen(false)}>
                  <X size={13} />
                </button>
              </div>
            </div>
            <div className="chat-term-dock-body">
              <XTermPane
                key={`${activeSession.uid}-${terminalMode}-${terminalNonce}`}
                sessionUid={`chat_${activeSession.uid}`}
                wsUrl={chatTerminalWSURL(activeSession.uid, {
                  takeover: terminalMode === 'takeover',
                  cmd: terminalMode === 'shell' ? 'shell' : undefined,
                  fresh: terminalNonce > 0,
                })}
                theme={theme}
              />
            </div>
          </div>
        )}

        {/* Antigravity-Style Composer with Always-Available Bottom Agent Switcher */}
        <form
          className="group-composer"
          onSubmit={handleSend}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer?.files?.length) {
              void handleAttachFiles(e.dataTransfer.files);
            }
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleAttachFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <div className={`chat-composer-shell ${dragOver ? 'drop-active' : ''}`}>
            <AttachmentStrip
              attachments={attachments}
              uploading={uploadingAtt}
              onRemove={(uid) => setAttachments((prev) => prev.filter((a) => a.uid !== uid))}
            />
            <textarea
              className="chat-composer-textarea"
              rows={2}
              placeholder={
                activeBot
                  ? `向「${activeBot.name}」提问或下达指令（支持拖拽文件 / Cmd+V 截图，Enter 发送）`
                  : '请先在下方选择一个 Agent...'
              }
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                const pasted = extractClipboardFiles(e);
                if (pasted.length > 0) {
                  e.preventDefault();
                  void handleAttachFiles(pasted);
                }
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />

            <div className="chat-composer-bar">
              <div className="chat-composer-bar-left">
                {/* Always-available upward Agent / Model Switcher */}
                <div ref={botPickerRef} className="chat-bot-picker-wrap">
                  <button
                    type="button"
                    className={`chat-bot-picker-trigger ${botPickerOpen ? 'open' : ''}`}
                    disabled={sending || switchingBot}
                    onClick={() => {
                      setBotPickerOpen((v) => !v);
                      setBotSearch('');
                    }}
                    title={
                      sending
                        ? '当前正在回复中，等待本轮完成后即可切换 Agent'
                        : activeBot
                          ? `点击切换 Agent（当前：${activeBot.name} · ${activeBot.provider}${activeBot.model ? ` / ${activeBot.model}` : ''}）`
                          : '选择 Agent'
                    }
                  >
                    <span
                      className="chat-engine-dot"
                      style={{ background: providerDotColor(activeBot?.provider) }}
                    />
                    <span className="chat-bot-trigger-name">
                      {activeBot ? activeBot.name : activeSession?.botName || '选择 Agent'}
                    </span>
                    {activeBot && (
                      <span className="chat-bot-trigger-engine mono">
                        {activeBot.provider}
                        {activeBot.model ? ` · ${activeBot.model}` : ''}
                      </span>
                    )}
                    <ChevronUp
                      size={12}
                      className={`muted chat-bot-chevron ${botPickerOpen ? 'open' : ''}`}
                      style={{ flexShrink: 0 }}
                    />
                  </button>

                  {botPickerOpen && (
                    <div className="chat-bot-popover is-upward" role="listbox">
                      <div className="chat-bot-popover-search">
                        <Search size={12} className="muted" />
                        <input
                          value={botSearch}
                          autoFocus
                          onChange={(e) => setBotSearch(e.target.value)}
                          placeholder={`切换 Agent（共 ${availableBots.length} 个，搜名称 / 引擎 / 模型）...`}
                        />
                        {botSearch && (
                          <button type="button" className="icon-btn" onClick={() => setBotSearch('')}>
                            <X size={11} />
                          </button>
                        )}
                      </div>

                      {/* Context Handoff Policy Bar (shown when switching inside an ongoing conversation) */}
                      {activeSession && hasConversationTurns && (
                        <div className="chat-handoff-bar">
                          <div className="chat-handoff-row">
                            <label className="chat-handoff-toggle">
                              <input
                                type="checkbox"
                                checked={carryContextOnSwitch}
                                onChange={(e) => setCarryContextOnSwitch(e.target.checked)}
                              />
                              <span>切换时携带当前上下文</span>
                            </label>
                            {activeBot && (
                              <button
                                type="button"
                                className="chat-handoff-reset-btn"
                                title="不换 Agent，仅清空此前上下文从下一条全新开始"
                                onClick={() => void handleSwitchBot(activeBot, false)}
                              >
                                <RotateCcw size={10} /> 清空上下文
                              </button>
                            )}
                          </div>
                          <div className="chat-handoff-hint">
                            {carryContextOnSwitch
                              ? '开启：自动把历史对话结论与工具操作交接给新 Agent，并启用其自身 MCP/Skills'
                              : '关闭：切换后从下条消息起启用全新上下文，不继承此前对话'}
                          </div>
                        </div>
                      )}

                      <div className="chat-bot-popover-list">
                        {filteredPickerBots.length === 0 ? (
                          <div className="muted" style={{ padding: '14px 10px', fontSize: 12, textAlign: 'center' }}>
                            没有匹配的 Agent
                          </div>
                        ) : (
                          filteredPickerBots.map((b) => {
                            const isPicked = (activeBot?.uid || activeSession?.botUid || '') === b.uid;
                            const mcpCnt = countCSV(b.mcpServerUidsCsv) + countCSV(b.mcpToolUidsCsv);
                            const skillCnt = countCSV(b.skillUidsCsv);
                            return (
                              <button
                                key={b.uid}
                                type="button"
                                className={`chat-bot-popover-item ${isPicked ? 'active' : ''}`}
                                onClick={() => void handleSwitchBot(b)}
                              >
                                <span
                                  className="chat-engine-dot is-list"
                                  style={{ background: providerDotColor(b.provider) }}
                                />
                                <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <strong
                                      style={{
                                        fontSize: 12.5,
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {b.name}
                                    </strong>
                                    {mcpCnt > 0 && (
                                      <span className="pill is-cyan" style={{ fontSize: 10, padding: '0 5px', flexShrink: 0 }}>
                                        MCP {mcpCnt}
                                      </span>
                                    )}
                                    {skillCnt > 0 && (
                                      <span className="pill is-violet" style={{ fontSize: 10, padding: '0 5px', flexShrink: 0 }}>
                                        Skill {skillCnt}
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    className="muted mono"
                                    style={{
                                      fontSize: 10.5,
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                      marginTop: 2,
                                    }}
                                  >
                                    {b.provider}
                                    {b.model ? ` · ${b.model}` : ''}
                                    {b.description ? ` — ${b.description}` : ''}
                                  </div>
                                </div>
                                {isPicked && <Check size={13} color="var(--accent)" style={{ flexShrink: 0 }} />}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <PermissionModePicker
                  value={permissionMode}
                  onChange={setPermissionMode}
                  disabled={sending}
                  align="right"
                />
                <button
                  type="button"
                  className="icon-btn"
                  title="上传文件或图片作为上下文附件（也可直接拖拽或 Cmd+V 粘贴截图）"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAtt}
                >
                  <Paperclip size={14} />
                </button>
                <button
                  type="submit"
                  className="btn btn-ink btn-xs chat-send-pill"
                  disabled={sending || uploadingAtt || (!draft.trim() && attachments.length === 0) || !activeBot}
                >
                  {sending ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
                  <span>{sending ? '回复中' : '发送'}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>

      {/* Right: Compact Text-Only Conversation History Rail (No Avatars, Title + 1-Line Gist) */}
      {!historyCollapsed && (
        <aside className="chat-history-pane is-right">
          <div className="chat-history-head">
            <div className="chat-history-head-title">
              <History size={13} className="muted" />
              <strong>对话历史</strong>
              {sessions.length > 0 && <span className="chat-history-count">{sessions.length}</span>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button type="button" className="icon-btn" title="新建对话" onClick={startNewChat}>
                <Plus size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="收起对话历史"
                onClick={() => setHistoryCollapsed(true)}
              >
                <PanelRightClose size={14} />
              </button>
            </div>
          </div>

          <div className="chat-history-search-wrap">
            <div className="sidebar-search chat-history-search">
              <Search size={12} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索历史对话..."
              />
              {search && (
                <button type="button" className="icon-btn" style={{ width: 16, height: 16 }} onClick={() => setSearch('')}>
                  <X size={11} />
                </button>
              )}
            </div>
          </div>

          <div className="chat-history-list">
            {loadingSessions ? (
              <div className="muted" style={{ padding: 14, fontSize: 11.5, textAlign: 'center' }}>
                加载中...
              </div>
            ) : filteredSessions.length === 0 ? (
              <div className="muted" style={{ padding: '18px 12px', fontSize: 11.5, textAlign: 'center', lineHeight: 1.55 }}>
                {sessions.length === 0
                  ? '暂无对话记录\n发送首条消息后自动保存'
                  : '没有匹配的对话'}
              </div>
            ) : (
              groupedSessions.map((group) => (
                <div key={group.label} className="chat-history-group">
                  <div className="chat-history-group-label">{group.label}</div>
                  {group.items.map((sess) => {
                    const isSel = !creatingNew && selectedUid === sess.uid;
                    const proj = sess.projectUid ? projectByUid.get(sess.projectUid) : null;
                    const sessBot = sess.botUid ? botByUid.get(sess.botUid) : null;
                    const turns = Math.floor((sess.messageCount || 0) / 2);
                    const fallbackMeta = [sess.botName, proj?.name, turns > 0 ? `${turns} 轮` : '']
                      .filter(Boolean)
                      .join(' · ');
                    const previewLine = sess.summary?.trim() || fallbackMeta;
                    const tooltipLines = [
                      sess.title,
                      sess.summary?.trim() || '',
                      [sess.botName, proj ? `项目: ${proj.name}` : '', turns > 0 ? `${turns} 轮` : '']
                        .filter(Boolean)
                        .join(' · '),
                    ]
                      .filter(Boolean)
                      .join('\n');
                    return (
                      <div
                        key={sess.uid}
                        className={`chat-session-item is-clean ${isSel ? 'active' : ''}`}
                        title={tooltipLines}
                        onClick={() => {
                          setCreatingNew(false);
                          setSelectedUid(sess.uid);
                        }}
                      >
                        <div className="chat-session-top">
                          <span
                            className="chat-session-provider-dot"
                            style={{ background: providerDotColor(sessBot?.provider) }}
                          />
                          <div className="chat-session-title">{sess.title}</div>
                          <span className="chat-session-time">
                            {formatSessionTime(sess.lastMessageAt || sess.createdAt)}
                          </span>
                          <button
                            type="button"
                            className="chat-session-del"
                            title="删除对话"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteSession(sess);
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>

                        {previewLine && <div className="chat-session-gist">{previewLine}</div>}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
