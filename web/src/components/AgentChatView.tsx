import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  FolderGit2,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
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
import { BotAvatar } from './BotAvatar';
import { XTermPane } from './XTermPane';
import {
  AgentStreamCard,
  applyToolResult,
  upsertToolStep,
  type AgentCardStatus,
} from './AgentStreamCard';

interface AgentChatViewProps {
  theme: 'dark' | 'light';
  bots: BotAgent[];
  projects: Project[];
  focusSessionUid?: string | null;
  focusSignal?: number;
  onSessionsCountChange?: (count: number) => void;
}

interface LiveChatCard {
  key: string;
  botName: string;
  roleKey?: string;
  status: AgentCardStatus;
  content: string;
  thinking: string;
  toolSteps: ToolStep[];
  promptTokens?: number;
  completionTokens?: number;
}

function parseSavedTrace(raw?: string): { toolSteps: ToolStep[]; thinking: string; attachments: AttachmentRef[] } {
  if (!raw || !raw.trim()) return { toolSteps: [], thinking: '', attachments: [] };
  try {
    const parsed = JSON.parse(raw) as any;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        toolSteps: Array.isArray(parsed.toolSteps) ? (parsed.toolSteps as ToolStep[]) : [],
        thinking: typeof parsed.thinking === 'string' ? parsed.thinking : '',
        attachments: Array.isArray(parsed.attachments) ? (parsed.attachments as AttachmentRef[]) : [],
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
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  } catch {
    return '';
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

export function AgentChatView({
  theme,
  bots,
  projects,
  focusSessionUid,
  focusSignal,
  onSessionsCountChange,
}: AgentChatViewProps) {
  const availableBots = useMemo(
    () => bots.filter((b) => b.enabled && b.executorKind !== 'remote_runner'),
    [bots],
  );
  const botByUid = useMemo(() => {
    const map = new Map<string, BotAgent>();
    for (const b of bots) map.set(b.uid, b);
    return map;
  }, [bots]);

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [search, setSearch] = useState('');

  // New conversation defaults & scalable searchable Bot picker popover
  const [pickBotUid, setPickBotUid] = useState<string>('');
  const [pickProjectUid, setPickProjectUid] = useState<string>('');
  const [botPickerOpen, setBotPickerOpen] = useState(false);
  // Attachments (drag & drop / Cmd+V screenshot / file picker)
  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const [uploadingAtt, setUploadingAtt] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Terminal Takeover dock
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalMode, setTerminalMode] = useState<'takeover' | 'shell'>('takeover');
  const [terminalNonce, setTerminalNonce] = useState(0);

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
  const [botSearch, setBotSearch] = useState('');
  const botPickerRef = useRef<HTMLDivElement | null>(null);

  // Active conversation state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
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
    if (!pickBotUid && availableBots.length > 0) {
      setPickBotUid(availableBots[0].uid);
    }
  }, [availableBots, pickBotUid]);

  // Close searchable Bot picker on outside click or Escape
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

  const loadSessions = useCallback(async (selectFirstIfEmpty = false) => {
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
  }, [onSessionsCountChange]);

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

  // Attach native EventSource to an in-flight chat stream (works on send AND tab-switch recovery!)
  const attachChatStream = useCallback(
    (streamId: string, sessUid: string, botName: string, roleKey?: string): Promise<void> => {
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
          if (refresh) {
            void loadMessagesRef.current(sessUid);
            void loadSessionsRef.current(false);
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
    setLiveCard(null);
    setEditingTitle(false);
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
      active: { streamId: string; botName: string; roleKey?: string } | null;
    }>(`/api/v1/chat/sessions/${uid}/active-stream`)
      .then((res) => {
        if (cancelled) return;
        if (res?.active?.streamId) {
          void attachChatStream(res.active.streamId, uid, res.active.botName, res.active.roleKey);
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

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if ((!text && attachments.length === 0) || sendingRef.current) return;

    const targetBot = activeBot;
    if (!targetBot) {
      setErr('请先在「我的 BOTS」中配置至少一个可用的机器人');
      return;
    }

    const outgoingAttachments = [...attachments];
    sendingRef.current = true;
    setSending(true);
    setErr(null);
    setDraft('');
    setAttachments([]);
    isNearBottomRef.current = true;
    shouldForceScrollRef.current = true;

    try {
      let targetSession = activeSession;
      if (!targetSession) {
        // Auto-create a persistent ChatSession on the very first message!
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
        botName: targetBot.name,
        roleKey: targetBot.roleKey,
        status: 'thinking',
        content: '',
        thinking: '',
        toolSteps: [],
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
      );
    } catch (e2) {
      setLiveCard(null);
      setErr(e2 instanceof Error ? e2.message : '发送消息失败');
      sendingRef.current = false;
      setSending(false);
    }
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
    if (!window.confirm(`确定删除对话「${sess.title}」及其全部聊天记录？`)) return;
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

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.botName || '').toLowerCase().includes(q),
    );
  }, [sessions, search]);

  return (
    <div className="agent-chat-shell">
      {/* Left: Saved Persistent Conversations Sidebar */}
      {!sidebarCollapsed && (
        <aside className="chat-history-pane">
          <div className="chat-history-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <MessageSquare size={14} />
              <strong style={{ fontSize: 13 }}>历史对话 ({sessions.length})</strong>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className="btn btn-ink btn-xs"
                onClick={() => {
                  setCreatingNew(true);
                  setSelectedUid(null);
                  setMessages([]);
                  setErr(null);
                }}
              >
                <Plus size={12} /> 新建
              </button>
              <button
                type="button"
                className="icon-btn"
                title="收起对话列表"
                onClick={() => setSidebarCollapsed(true)}
              >
                <PanelLeftClose size={14} />
              </button>
            </div>
          </div>

          <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
            <div className="sidebar-search">
              <Search size={12} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索对话或机器人..."
              />
            </div>
          </div>

          <div className="chat-history-list">
            {loadingSessions ? (
              <div className="muted" style={{ padding: 16, fontSize: 12, textAlign: 'center' }}>
                加载中...
              </div>
            ) : filteredSessions.length === 0 ? (
              <div className="muted" style={{ padding: 20, fontSize: 12, textAlign: 'center', lineHeight: 1.55 }}>
                {sessions.length === 0
                  ? '暂无保存的对话\n在右侧选一个 Bot 即可开始持久化对话'
                  : '没有匹配的对话记录'}
              </div>
            ) : (
              filteredSessions.map((sess) => {
                const isSel = !creatingNew && selectedUid === sess.uid;
                const bot = botByUid.get(sess.botUid);
                return (
                  <div
                    key={sess.uid}
                    className={`chat-session-item ${isSel ? 'active' : ''}`}
                    onClick={() => {
                      setCreatingNew(false);
                      setSelectedUid(sess.uid);
                    }}
                  >
                    <BotAvatar
                      name={sess.botName || 'A'}
                      roleKey={bot?.roleKey}
                      avatar={bot?.avatar}
                      size={28}
                      radius={7}
                    />
                    <div className="chat-session-meta">
                      <div className="chat-session-title" title={sess.title}>
                        {sess.title}
                      </div>
                      <div className="chat-session-sub">
                        <span className="chat-session-bot">{sess.botName}</span>
                        <span>·</span>
                        <span>{formatSessionTime(sess.lastMessageAt || sess.createdAt)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="chat-session-del"
                      title="删除对话"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteSession(sess);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Right: Main Persistent Conversation Stage */}
      <div className="chat-stage-pane">
        <header className="group-room-head chat-room-head">
          <div className="group-room-head-left chat-room-head-left">
            {sidebarCollapsed && (
              <button
                type="button"
                className="icon-btn"
                title="展开历史对话列表"
                onClick={() => setSidebarCollapsed(false)}
              >
                <PanelLeftOpen size={15} />
              </button>
            )}
            {activeSession ? (
              <>
                <BotAvatar
                  name={activeSession.botName || 'A'}
                  roleKey={activeBot?.roleKey}
                  avatar={activeBot?.avatar}
                  size={24}
                  radius={7}
                />
                {editingTitle ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input
                      className="input"
                      style={{ height: 26, width: 220, fontSize: 12.5 }}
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
                )}
              </>
            ) : (
              <>
                <MessageSquare size={15} className="muted" style={{ flexShrink: 0 }} />
                <h2 className="ws-title">新建对话</h2>
              </>
            )}
          </div>

          <div className="group-room-actions chat-room-actions">
            <label
              className="chat-proj-bind"
              title={(() => {
                const pUid = activeSession ? activeSession.projectUid || '' : pickProjectUid;
                const p = projects.find((x) => x.uid === pUid);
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
                <button
                  type="button"
                  className="btn btn-xs"
                  style={{ flexShrink: 0 }}
                  onClick={() => {
                    setCreatingNew(true);
                    setSelectedUid(null);
                    setMessages([]);
                    setTerminalOpen(false);
                    setErr(null);
                  }}
                >
                  <Plus size={12} /> 新建对话
                </button>
              </>
            )}
          </div>
        </header>

        {err && <div className="alert-strip">{err}</div>}

        {/* Chat Stream OR New Session Welcome */}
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
                  <BotAvatar
                    name={activeBot.name}
                    roleKey={activeBot.roleKey}
                    avatar={activeBot.avatar}
                    size={52}
                    radius={14}
                  />
                  <div style={{ textAlign: 'center', width: '100%' }}>
                    <strong style={{ fontSize: 16 }}>{activeBot.name}</strong>
                    <div className="muted" style={{ fontSize: 12.5, marginTop: 4, maxWidth: 460, marginInline: 'auto' }}>
                      {activeBot.description || '已自动装载该 Agent 绑定的 MCP 服务、Skills 与规范记忆。'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <span className="pill mono" title={activeBot.model || activeBot.provider}>
                      {activeBot.provider}
                      {activeBot.model ? ` · ${activeBot.model}` : ''}
                    </span>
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
                    在下方输入框左下角可随时切换 Agent · 首轮回复后自动提炼对话主题并保存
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
                在下方直接输入问题或指令，所有对话轮次都会自动保存。
              </p>
            </div>
          ) : (
            messages.map((m) => {
              const trace = parseSavedTrace(m.toolEventsJson);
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
              return (
                <div key={m.uid} className="gmsg-row is-agent">
                  <AgentStreamCard
                    botName={activeSession.botName}
                    botAvatar={activeBot?.avatar}
                    roleKey={activeBot?.roleKey}
                    status={m.status === 'FAILED' ? 'error' : 'done'}
                    content={m.content}
                    thinking={trace.thinking}
                    toolSteps={trace.toolSteps}
                    durationMs={m.elapsedMs > 0 ? m.elapsedMs : undefined}
                    promptTokens={m.promptTokens > 0 ? m.promptTokens : undefined}
                    completionTokens={m.completionTokens > 0 ? m.completionTokens : undefined}
                    timeLabel={formatMsgTime(m.createdAt)}
                  />
                </div>
              );
            })
          )}

          {liveCard && (
            <div className="gmsg-row is-agent">
              <AgentStreamCard
                botName={liveCard.botName}
                botAvatar={activeBot?.avatar}
                roleKey={liveCard.roleKey}
                status={liveCard.status}
                content={liveCard.content}
                thinking={liveCard.thinking}
                toolSteps={liveCard.toolSteps}
                promptTokens={liveCard.promptTokens}
                completionTokens={liveCard.completionTokens}
              />
            </div>
          )}
        </div>

        {/* Optional Interactive Terminal Takeover Dock (Chat UI <-> Terminal) */}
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

        {/* Clean Composer with Drag/Paste Attachments + Bottom-Left Agent Picker */}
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
                  ? `向「${activeBot.name}」发送消息，支持拖拽文件或 Cmd+V 粘贴截图（Enter 发送，Shift+Enter 换行）`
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
                {!activeSession ? (
                  <div ref={botPickerRef} className="chat-bot-picker-wrap">
                    <button
                      type="button"
                      className={`chat-bot-picker-trigger ${botPickerOpen ? 'open' : ''}`}
                      onClick={() => {
                        setBotPickerOpen((v) => !v);
                        setBotSearch('');
                      }}
                      title={activeBot ? `${activeBot.name} (${activeBot.provider}${activeBot.model ? ` / ${activeBot.model}` : ''})` : '选择 Agent'}
                    >
                      {activeBot ? (
                        <>
                          <BotAvatar
                            name={activeBot.name}
                            roleKey={activeBot.roleKey}
                            avatar={activeBot.avatar}
                            size={20}
                            radius={6}
                          />
                          <span className="chat-bot-trigger-name">{activeBot.name}</span>
                          <span className="chat-bot-trigger-engine mono">{activeBot.provider}</span>
                        </>
                      ) : (
                        <>
                          <Bot size={13} />
                          <span>选择 Agent</span>
                        </>
                      )}
                      <ChevronDown size={12} className="muted" style={{ flexShrink: 0 }} />
                    </button>

                    {botPickerOpen && (
                      <div className="chat-bot-popover is-upward" role="listbox">
                        <div className="chat-bot-popover-search">
                          <Search size={12} className="muted" />
                          <input
                            value={botSearch}
                            autoFocus
                            onChange={(e) => setBotSearch(e.target.value)}
                            placeholder={`搜索 ${availableBots.length} 个 Agent（名称 / 角色 / 模型）...`}
                          />
                          {botSearch && (
                            <button type="button" className="icon-btn" onClick={() => setBotSearch('')}>
                              <X size={11} />
                            </button>
                          )}
                        </div>
                        <div className="chat-bot-popover-list">
                          {filteredPickerBots.length === 0 ? (
                            <div className="muted" style={{ padding: '14px 10px', fontSize: 12, textAlign: 'center' }}>
                              没有匹配的 Agent
                            </div>
                          ) : (
                            filteredPickerBots.map((b) => {
                              const isPicked = (activeBot?.uid || '') === b.uid;
                              const mcpCnt = countCSV(b.mcpServerUidsCsv) + countCSV(b.mcpToolUidsCsv);
                              const skillCnt = countCSV(b.skillUidsCsv);
                              return (
                                <button
                                  key={b.uid}
                                  type="button"
                                  className={`chat-bot-popover-item ${isPicked ? 'active' : ''}`}
                                  onClick={() => {
                                    setPickBotUid(b.uid);
                                    setBotPickerOpen(false);
                                  }}
                                >
                                  <BotAvatar name={b.name} roleKey={b.roleKey} avatar={b.avatar} size={28} radius={7} />
                                  <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                      <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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
                                    <div className="muted mono" style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
                                      {b.provider}{b.model ? ` · ${b.model}` : ''}{b.description ? ` — ${b.description}` : ''}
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
                ) : (
                  <div className="chat-locked-agent-pill" title={activeBot?.model || activeSession.botName}>
                    <BotAvatar
                      name={activeSession.botName}
                      roleKey={activeBot?.roleKey}
                      avatar={activeBot?.avatar}
                      size={18}
                      radius={5}
                    />
                    <span className="chat-bot-trigger-name">{activeSession.botName}</span>
                    {activeBot && (
                      <span className="chat-bot-trigger-engine mono">
                        {activeBot.provider}{activeBot.model ? ` · ${activeBot.model}` : ''}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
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
    </div>
  );
}
