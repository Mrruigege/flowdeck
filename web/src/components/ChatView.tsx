import React, { useEffect, useRef, useState } from 'react';
import { Bot, Clock, Loader2, MessageSquare, Plus, Send, Trash2 } from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, ChatMessage, ChatSession, Project } from '../types';

interface ChatViewProps {
  bots: BotAgent[];
  projects: Project[];
  canWrite: boolean;
}

export function ChatView({ bots, projects, canWrite }: ChatViewProps) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeUid, setActiveUid] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [selectedBotUid, setSelectedBotUid] = useState<string>('');
  const [selectedProjUid, setSelectedProjUid] = useState<string>('');
  const [dryRun, setDryRun] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadSessions = async () => {
    try {
      const list = await fetchAPI<ChatSession[]>('/api/v1/chat/sessions');
      setSessions(list);
      if (!activeUid && list.length > 0) {
        setActiveUid(list[0].uid);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载对话会话失败');
    }
  };

  const loadMessages = async (uid: string) => {
    try {
      const list = await fetchAPI<ChatMessage[]>(`/api/v1/chat/sessions/${uid}/messages`);
      setMessages(list);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载对话消息失败');
    }
  };

  useEffect(() => {
    loadSessions();
  }, []);

  useEffect(() => {
    if (bots.length > 0 && !selectedBotUid) {
      setSelectedBotUid(bots[0].uid);
    }
  }, [bots, selectedBotUid]);

  useEffect(() => {
    if (activeUid) {
      loadMessages(activeUid);
    } else {
      setMessages([]);
    }
  }, [activeUid]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleNewSession = async () => {
    setErr(null);
    try {
      const created = await fetchAPI<ChatSession>('/api/v1/chat/sessions', {
        method: 'POST',
        body: JSON.stringify({
          botUid: selectedBotUid,
          projectUid: selectedProjUid,
          scope: 'PERSONAL',
        }),
      });
      await loadSessions();
      setActiveUid(created.uid);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建对话失败');
    }
  };

  const handleDeleteSession = async (uid: string) => {
    await fetchAPI(`/api/v1/chat/sessions/${uid}`, { method: 'DELETE' });
    if (activeUid === uid) setActiveUid(null);
    await loadSessions();
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending) return;
    let targetUid = activeUid;
    setSending(true);
    setErr(null);
    try {
      if (!targetUid) {
        const created = await fetchAPI<ChatSession>('/api/v1/chat/sessions', {
          method: 'POST',
          body: JSON.stringify({ botUid: selectedBotUid, projectUid: selectedProjUid, scope: 'PERSONAL' }),
        });
        targetUid = created.uid;
        setActiveUid(targetUid);
      }
      const prompt = input.trim();
      setInput('');
      await fetchAPI<ChatMessage>(`/api/v1/chat/sessions/${targetUid}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: prompt, dryRun }),
      });
      await Promise.all([loadSessions(), loadMessages(targetUid)]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发送消息失败');
    } finally {
      setSending(false);
    }
  };

  const activeSess = sessions.find((s) => s.uid === activeUid) || null;

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
      {/* Left Chat Session Rail */}
      <aside className="ide-sidebar">
        <div className="sidebar-top">
          <div className="sidebar-title-row">
            <span className="sidebar-title">AI 对话会话 ({sessions.length})</span>
            {canWrite && (
              <button type="button" className="btn btn-ink btn-xs" onClick={handleNewSession}>
                <Plus size={11} /> 新对话
              </button>
            )}
          </div>
          <select className="select" value={selectedBotUid} onChange={(e) => setSelectedBotUid(e.target.value)}>
            {bots.map((b) => (
              <option key={b.uid} value={b.uid}>
                {b.name} ({b.executorKind})
              </option>
            ))}
          </select>
          <select className="select" value={selectedProjUid} onChange={(e) => setSelectedProjUid(e.target.value)}>
            <option value="">不限定项目上下文</option>
            {projects.map((p) => (
              <option key={p.uid} value={p.uid}>
                项目：{p.name}
              </option>
            ))}
          </select>
        </div>

        <div className="sidebar-tree">
          {sessions.length === 0 ? (
            <div className="empty-state" style={{ padding: 18 }}>
              <MessageSquare size={18} />
              <span className="muted">暂无会话，输入提问即可开始</span>
            </div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.uid}
                className={`tree-item ${activeUid === s.uid ? 'active' : ''}`}
                onClick={() => setActiveUid(s.uid)}
                role="button"
                tabIndex={0}
              >
                <div className="tree-item-top" style={{ justifyContent: 'space-between' }}>
                  <span className="pill is-violet">{s.botName}</span>
                  {canWrite && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSession(s.uid);
                      }}
                      title="删除会话"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
                <div className="tree-item-title">{s.title}</div>
                <div className="tree-item-meta mono">{s.messageCount} 条消息</div>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Right Chat Stream Pane */}
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <Bot size={15} />
            <h2 className="ws-title">{activeSess ? activeSess.title : 'AI 角色流式对话工作台'}</h2>
            {activeSess && <span className="pill is-violet">{activeSess.botName}</span>}
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
            演练沙箱模式（取消勾选则调用真实 API / 本机 CLI / Ollama）
          </label>
        </div>

        {err && <div className="alert-strip">{err}</div>}

        <div className="chat-messages">
          {messages.length === 0 ? (
            <div className="empty-state" style={{ flex: 1 }}>
              <Bot size={28} />
              <strong style={{ color: 'var(--text)' }}>与任意角色机器人直接对话</strong>
              <span className="muted">自动注入该机器人挂载的 Skills、项目规范与近期上下文，支持本机 CLI / Ollama / 云端 API。</span>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.uid} className={`chat-bubble is-${m.role}`}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    {m.role === 'user' ? '你' : activeSess?.botName || 'AI Assistant'}
                  </strong>
                  {m.role === 'assistant' && (
                    <span className="muted mono" style={{ fontSize: 10.5, display: 'inline-flex', gap: 8 }}>
                      {m.modelName && <span>{m.modelName}</span>}
                      {m.elapsedMs > 0 && (
                        <span>
                          <Clock size={10} /> {m.elapsedMs}ms
                        </span>
                      )}
                      {(m.promptTokens > 0 || m.completionTokens > 0) && (
                        <span>
                          {m.promptTokens}↑/{m.completionTokens}↓
                        </span>
                      )}
                    </span>
                  )}
                </div>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{m.content}</div>
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>

        {canWrite && (
          <form className="chat-composer" onSubmit={handleSend}>
            <textarea
              className="textarea"
              style={{ fontFamily: 'var(--font-sans)', fontSize: 13 }}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  handleSend(e);
                }
              }}
              placeholder="输入技术问题、代码审查指令或架构讨论（⌘/Ctrl + Enter 发送）..."
            />
            <button type="submit" className="btn btn-ink" style={{ height: 42, padding: '0 14px' }} disabled={sending || !input.trim()}>
              {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />} 发送
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
