import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FolderOpen,
  GitCompare,
  Loader2,
  Plug,
  ShieldAlert,
  Sparkles,
  Square,
  Wrench,
  Zap,
} from 'lucide-react';
import type { ToolStep } from '../types';
import { BotAvatar } from './BotAvatar';
import type { PermissionMode } from './PermissionModePicker';

export type AgentCardStatus = 'thinking' | 'tool' | 'streaming' | 'done' | 'cancelled' | 'error';

export interface LivePermissionPrompt {
  id: string;
  toolName: string;
  toolKind?: string;
  title: string;
  summary?: string;
}

export interface AgentArtifactAttachment {
  uid?: string;
  title: string;
  kind: string;
  filePath?: string;
}

export interface AgentStreamCardProps {
  botName: string;
  botAvatar?: string;
  roleKey?: string;
  stageName?: string;
  status: AgentCardStatus;
  content: string;
  thinking?: string;
  toolSteps?: ToolStep[];
  durationMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  binary?: string;
  timeLabel?: string;
  diffTitle?: string;
  onOpenDiff?: () => void;
  artifact?: AgentArtifactAttachment;
  onOpenArtifact?: () => void;
  onRevealArtifact?: () => void;
  pendingPermission?: LivePermissionPrompt | null;
  onDecidePermission?: (id: string, decision: 'allow_once' | 'allow_always' | 'deny') => void;
  escalationHint?: 'review_plan' | 'blocked_need_turbo' | null;
  onAuthorizeContinue?: (targetMode: PermissionMode, persistMode: boolean) => void;
  onStop?: () => void;
  stopping?: boolean;
  compact?: boolean;
}

export function artifactKindMeta(kind?: string): { label: string; cls: string } {
  switch ((kind || '').toUpperCase()) {
    case 'TECH_PLAN':
      return { label: '技术方案', cls: 'is-blue' };
    case 'PRD':
      return { label: 'PRD 文档', cls: 'is-violet' };
    case 'TEST_REPORT':
      return { label: '测试报告', cls: 'is-green' };
    case 'REVIEW_REPORT':
      return { label: '审查报告', cls: 'is-amber' };
    case 'SUMMARY':
      return { label: '阶段产物', cls: 'is-cyan' };
    default:
      return { label: kind || 'Markdown 产物', cls: '' };
  }
}

export function shortenHomePath(p?: string): string {
  if (!p) return '';
  return p.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
}

/**
 * Helper to merge incoming streaming tool_call / tool_result events into an immutable ToolStep[] list.
 */
export function upsertToolStep(list: ToolStep[], incoming: Partial<ToolStep>): ToolStep[] {
  const id = incoming.id || '';
  if (id) {
    const idx = list.findIndex((s) => s.id === id);
    if (idx !== -1) {
      const next = [...list];
      next[idx] = {
        ...next[idx],
        ...incoming,
        summary: incoming.summary || next[idx].summary,
        output: incoming.output || next[idx].output,
        status: incoming.status || next[idx].status,
      };
      return next;
    }
  }
  return [
    ...list,
    {
      id: id || `step_${list.length + 1}`,
      kind: incoming.kind || 'tool',
      server: incoming.server,
      name: incoming.name || 'tool',
      summary: incoming.summary,
      status: incoming.status || 'running',
      output: incoming.output,
    },
  ];
}

export function applyToolResult(
  list: ToolStep[],
  res: { id?: string; status?: string; isError?: boolean; output?: string },
): ToolStep[] {
  const nextStatus = res.status || (res.isError ? 'error' : 'done');
  if (res.id) {
    const idx = list.findIndex((s) => s.id === res.id);
    if (idx !== -1) {
      const next = [...list];
      next[idx] = {
        ...next[idx],
        status: nextStatus,
        output: res.output || next[idx].output,
      };
      return next;
    }
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].status === 'running') {
      const next = [...list];
      next[i] = { ...next[i], status: nextStatus, output: res.output || next[i].output };
      return next;
    }
  }
  return list;
}

// ==================== Lightweight Markdown Renderer (Headings, Lists, Code Blocks, Inline) ====================

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push(text.slice(last, m.index));
    }
    const token = m[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key++} className="md-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    }
    last = m.index + token.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="md-codeblock">
      <div className="md-codeblock-head">
        <span className="mono">{lang || 'code'}</span>
        <button
          type="button"
          className="md-copy-btn"
          onClick={() => {
            navigator.clipboard?.writeText(code).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="md-codeblock-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownBody({ content, streaming = false }: { content: string; streaming?: boolean }) {
  const cleanContent = useMemo(
    () => content.replace(/\s*<!--\s*TITLE\s*:[\s\S]*?(?:-->|$)/gi, '').trimEnd(),
    [content],
  );
  const blocks = useMemo(() => {
    const out: Array<
      | { type: 'code'; lang: string; code: string }
      | { type: 'heading'; level: number; text: string }
      | { type: 'list'; items: string[] }
      | { type: 'para'; lines: string[] }
    > = [];

    const lines = cleanContent.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^```(\S*)/);
      if (fence) {
        const lang = fence[1] || '';
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length && lines[i].startsWith('```')) i++;
        out.push({ type: 'code', lang, code: codeLines.join('\n') });
        continue;
      }

      const h = line.match(/^(#{1,4})\s+(.+)$/);
      if (h) {
        out.push({ type: 'heading', level: h[1].length, text: h[2] });
        i++;
        continue;
      }

      if (/^\s*[-*•]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && (/^\s*[-*•]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
          items.push(lines[i].replace(/^\s*(?:[-*•]|\d+\.)\s+/, ''));
          i++;
        }
        out.push({ type: 'list', items });
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      const para: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !lines[i].startsWith('```') &&
        !/^#{1,4}\s+/.test(lines[i]) &&
        !/^\s*[-*•]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i])
      ) {
        para.push(lines[i]);
        i++;
      }
      if (para.length > 0) {
        out.push({ type: 'para', lines: para });
      }
    }
    return out;
  }, [cleanContent]);

  return (
    <div className="md-body">
      {blocks.map((b, idx) => {
        if (b.type === 'code') {
          return <CodeBlock key={idx} lang={b.lang} code={b.code} />;
        }
        if (b.type === 'heading') {
          return (
            <div key={idx} className={`md-heading is-h${b.level}`}>
              {renderInline(b.text)}
            </div>
          );
        }
        if (b.type === 'list') {
          return (
            <ul key={idx} className="md-list">
              {b.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={idx} className="md-para">
            {b.lines.map((l, j) => (
              <React.Fragment key={j}>
                {j > 0 && <br />}
                {renderInline(l)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
      {streaming && <span className="stream-cursor" aria-hidden="true" />}
    </div>
  );
}

// ==================== Main cc-connect / Feishu-style Card ====================

export function AgentStreamCard({
  botName,
  botAvatar,
  roleKey,
  stageName,
  status,
  content,
  thinking = '',
  toolSteps = [],
  durationMs,
  promptTokens,
  completionTokens,
  binary,
  timeLabel,
  diffTitle,
  onOpenDiff,
  artifact,
  onOpenArtifact,
  onRevealArtifact,
  pendingPermission,
  onDecidePermission,
  escalationHint,
  onAuthorizeContinue,
  onStop,
  stopping = false,
  compact = false,
}: AgentStreamCardProps) {
  const isLive = status === 'thinking' || status === 'tool' || status === 'streaming';
  const hasTrace = toolSteps.length > 0 || thinking.trim().length > 0;

  // Auto-expand execution trace while running; auto-collapse cleanly once completed!
  const [traceOpen, setTraceOpen] = useState<boolean>(isLive);
  const [showAllSteps, setShowAllSteps] = useState<boolean>(false);
  const [expandedStepKey, setExpandedStepKey] = useState<string | null>(null);
  const [thinkingOpen, setThinkingOpen] = useState<boolean>(false);
  const [copiedReply, setCopiedReply] = useState(false);

  // Auto-collapse very long completed replies so one card never hijacks the chat viewport
  const isLongReply = !isLive && (content.length > 900 || content.split('\n').length > 18);
  const [bodyExpanded, setBodyExpanded] = useState(false);

  useEffect(() => {
    if (isLive) {
      setTraceOpen(true);
    } else if (hasTrace) {
      setTraceOpen(false);
      setShowAllSteps(false);
    }
  }, [isLive]);

  const mcpSteps = useMemo(() => toolSteps.filter((s) => s.kind === 'mcp'), [toolSteps]);
  const localToolSteps = useMemo(() => toolSteps.filter((s) => s.kind !== 'mcp'), [toolSteps]);
  const runningStep = useMemo(() => [...toolSteps].reverse().find((s) => s.status === 'running'), [toolSteps]);

  // Group repeated tool/MCP calls into compact chips (e.g. "Read ×8", "MCP dbx ×3")
  const groupedCounts = useMemo(() => {
    const map = new Map<string, { label: string; kind: 'mcp' | 'tool'; count: number }>();
    for (const s of toolSteps) {
      const isMcp = s.kind === 'mcp';
      const label = isMcp ? (s.server ? `MCP:${s.server}` : `MCP:${s.name}`) : s.name;
      const key = `${isMcp ? 'mcp' : 'tool'}:${label}`;
      const existing = map.get(key);
      if (existing) existing.count += 1;
      else map.set(key, { label, kind: isMcp ? 'mcp' : 'tool', count: 1 });
    }
    return Array.from(map.values());
  }, [toolSteps]);

  const VISIBLE_RECENT = 3;
  const hiddenCount = !showAllSteps && toolSteps.length > VISIBLE_RECENT ? toolSteps.length - VISIBLE_RECENT : 0;
  const visibleSteps = hiddenCount > 0 ? toolSteps.slice(-VISIBLE_RECENT) : toolSteps;

  const statusBadge = useMemo(() => {
    if (status === 'error') {
      return { label: '执行失败', cls: 'is-red', spin: false };
    }
    if (status === 'cancelled') {
      return { label: '已中断', cls: 'is-amber', spin: false };
    }
    if (runningStep) {
      const target = runningStep.kind === 'mcp'
        ? `调用 MCP · ${runningStep.server ? `${runningStep.server}/` : ''}${runningStep.name}`
        : `调用工具 · ${runningStep.name}`;
      return { label: target, cls: runningStep.kind === 'mcp' ? 'is-violet' : 'is-cyan', spin: true };
    }
    if (status === 'thinking') {
      return { label: '思考中...', cls: 'is-amber', spin: true };
    }
    if (status === 'tool') {
      return { label: '调用工具中...', cls: 'is-cyan', spin: true };
    }
    if (status === 'streaming') {
      return { label: '正在输出...', cls: 'is-green', spin: true };
    }
    return { label: '已完成', cls: 'is-green', spin: false };
  }, [status, runningStep]);

  const traceSummaryParts: string[] = [];
  if (mcpSteps.length > 0) traceSummaryParts.push(`${mcpSteps.length} 次 MCP 调用`);
  if (localToolSteps.length > 0) traceSummaryParts.push(`${localToolSteps.length} 次本地工具`);
  if (thinking.trim()) traceSummaryParts.push('思考过程');

  return (
    <div className={`cc-card ${isLive ? 'is-live' : ''} ${status === 'error' ? 'is-error' : ''} ${compact ? 'is-compact' : ''}`}>
      {/* Card Header: Identity + Live Status Pill */}
      <div className="cc-card-head">
        <div className="cc-card-head-left">
          {!compact && (
            <BotAvatar name={botName} roleKey={roleKey} avatar={botAvatar} size={26} radius={7} />
          )}
          <strong className="cc-card-name">{botName}</strong>
          {stageName && <span className="pill">{stageName}</span>}
          <span className={`cc-status-pill ${statusBadge.cls}`}>
            {statusBadge.spin ? (
              <Loader2 size={11} className="spin" />
            ) : status === 'error' ? (
              <AlertCircle size={11} />
            ) : (
              <CheckCircle2 size={11} />
            )}
            <span>{statusBadge.label}</span>
          </span>
        </div>
        <div className="cc-card-head-right">
          {isLive && onStop && (
            <button
              type="button"
              className="btn btn-xs btn-stop"
              disabled={stopping}
              onClick={onStop}
              title="立即中断本次 AI 生成"
            >
              <Square size={10} fill="currentColor" />
              <span>{stopping ? '中断中' : '停止'}</span>
            </button>
          )}
          {binary && <span className="pill mono" style={{ fontSize: 10.5 }}>{binary.split('/').pop()}</span>}
          {timeLabel && <span className="gmsg-time">{timeLabel}</span>}
        </div>
      </div>

      {/* Collapsible Execution Trace Panel (MCP + Local Tools + Thinking — strictly separated from AI reply!) */}
      {hasTrace && (
        <div className="cc-trace-box">
          <button
            type="button"
            className="cc-trace-toggle"
            onClick={() => setTraceOpen((v) => !v)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              {traceOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span className="cc-trace-label">
                {isLive ? '实时执行进度' : '执行过程'}
              </span>
              <span className="muted" style={{ fontSize: 11.5 }}>
                {traceSummaryParts.join(' · ')}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
              {mcpSteps.length > 0 && (
                <span className="cc-mini-tag is-mcp">
                  <Plug size={10} /> MCP {mcpSteps.length}
                </span>
              )}
              {localToolSteps.length > 0 && (
                <span className="cc-mini-tag is-tool">
                  <Wrench size={10} /> 工具 {localToolSteps.length}
                </span>
              )}
            </div>
          </button>

          {traceOpen && (
            <div className="cc-trace-body">
              {/* Thinking block */}
              {thinking.trim() && (
                <div className="cc-trace-thinking">
                  <button
                    type="button"
                    className="cc-trace-thinking-head"
                    onClick={() => setThinkingOpen((v) => !v)}
                  >
                    <Brain size={11} color="var(--violet)" />
                    <span>思考过程（{thinking.trim().length} 字）</span>
                    {thinkingOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </button>
                  {(thinkingOpen || (isLive && !content)) && (
                    <div className="cc-trace-thinking-text">{thinking.trim()}</div>
                  )}
                </div>
              )}

              {/* Grouped Tool & MCP Summary Chips (compact bird's-eye overview when many tools fire) */}
              {groupedCounts.length > 0 && toolSteps.length > VISIBLE_RECENT && (
                <div className="cc-group-chips">
                  {groupedCounts.map((g) => (
                    <span key={g.label} className={`cc-group-chip ${g.kind === 'mcp' ? 'is-mcp' : 'is-tool'}`}>
                      {g.kind === 'mcp' ? <Plug size={9} /> : <Wrench size={9} />}
                      <span className="mono">{g.label}</span>
                      {g.count > 1 && <span className="cc-group-cnt">×{g.count}</span>}
                    </span>
                  ))}
                </div>
              )}

              {/* Tool & MCP step timeline — bounded height so 20+ calls never blow up the card */}
              {toolSteps.length > 0 && (
                <>
                  {hiddenCount > 0 && (
                    <button
                      type="button"
                      className="cc-more-steps-btn"
                      onClick={() => setShowAllSteps(true)}
                    >
                      已折叠前 {hiddenCount} 步（仅展示最近 {VISIBLE_RECENT} 步）· 查看全部 {toolSteps.length} 步 ▾
                    </button>
                  )}
                  {showAllSteps && toolSteps.length > VISIBLE_RECENT && (
                    <button
                      type="button"
                      className="cc-more-steps-btn"
                      onClick={() => setShowAllSteps(false)}
                    >
                      收起至最近 {VISIBLE_RECENT} 步 ▴
                    </button>
                  )}
                  <div className={`cc-step-list ${showAllSteps ? 'is-scrollable' : ''}`}>
                    {visibleSteps.map((step, idx) => {
                      const isMcp = step.kind === 'mcp';
                      const stepKey = step.id || `${hiddenCount + idx}_${step.name}`;
                      const isExpanded = expandedStepKey === stepKey;
                      return (
                        <div key={stepKey} className={`cc-step-item ${isMcp ? 'is-mcp' : 'is-tool'}`}>
                          <div
                            className="cc-step-row"
                            onClick={() => step.output && setExpandedStepKey(isExpanded ? null : stepKey)}
                            style={{ cursor: step.output ? 'pointer' : 'default' }}
                          >
                            <span className={`cc-step-badge ${isMcp ? 'is-mcp' : 'is-tool'}`}>
                              {isMcp ? <Plug size={10} /> : <Wrench size={10} />}
                              {isMcp ? 'MCP' : '工具'}
                            </span>
                            <span className="cc-step-name mono">
                              {isMcp && step.server ? `${step.server} / ${step.name}` : step.name}
                            </span>
                            {step.summary && (
                              <span className="cc-step-summary mono" title={step.summary}>
                                {step.summary}
                              </span>
                            )}
                            <span className="cc-step-state">
                              {step.status === 'running' ? (
                                <Loader2 size={11} className="spin" color="var(--cyan)" />
                              ) : step.status === 'error' ? (
                                <AlertCircle size={11} color="var(--red)" />
                              ) : (
                                <CheckCircle2 size={11} color="var(--green)" />
                              )}
                            </span>
                          </div>
                          {isExpanded && step.output && (
                            <pre className="cc-step-output">{step.output}</pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* AI Actual Spoken Reply Body */}
      <div className={`cc-card-body ${isLongReply && !bodyExpanded ? 'is-clamped' : ''}`}>
        {content.trim() ? (
          <MarkdownBody content={content} streaming={isLive} />
        ) : isLive ? (
          <div className="cc-card-placeholder">
            <Loader2 size={13} className="spin" />
            <span>{statusBadge.label}</span>
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 12 }}>（无文本输出）</div>
        )}
        {isLongReply && !bodyExpanded && <div className="cc-body-fade" />}
      </div>

      {isLongReply && (
        <button
          type="button"
          className="cc-expand-btn"
          onClick={() => setBodyExpanded((v) => !v)}
        >
          {bodyExpanded ? '收起内容 ▴' : '展开完整回复 ▾'}
        </button>
      )}

      {/* Live Mid-Stream Interactive Tool Permission Request (ACP Request Review Mode) */}
      {isLive && pendingPermission && onDecidePermission && (
        <div className="cc-perm-box is-live">
          <div className="cc-perm-head">
            <ShieldAlert size={14} color="var(--amber)" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <strong style={{ fontSize: 12.5 }}>等待你点击授权后继续执行</strong>
              <div className="muted mono" style={{ fontSize: 11.5, marginTop: 2, wordBreak: 'break-all' }}>
                {pendingPermission.summary || `${pendingPermission.toolName}: ${pendingPermission.title}`}
              </div>
            </div>
          </div>
          <div className="cc-perm-actions">
            <button
              type="button"
              className="btn btn-ink btn-xs"
              onClick={() => onDecidePermission(pendingPermission.id, 'allow_once')}
            >
              <Check size={12} /> 允许本次
            </button>
            <button
              type="button"
              className="btn btn-xs cc-perm-turbo-btn"
              onClick={() => onDecidePermission(pendingPermission.id, 'allow_always')}
            >
              <Zap size={12} /> 全权放行 (Turbo)
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => onDecidePermission(pendingPermission.id, 'deny')}
            >
              拒绝
            </button>
          </div>
        </div>
      )}

      {/* One-Click Authorization / Escalation Action Bar when Review mode or Sandbox blocked write */}
      {!isLive && escalationHint && onAuthorizeContinue && (
        <div className="cc-perm-box">
          <div className="cc-perm-head">
            <ShieldAlert size={14} color="var(--amber)" style={{ flexShrink: 0 }} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <strong style={{ fontSize: 12.5 }}>
                {escalationHint === 'review_plan'
                  ? '当前为「审阅模式」，Agent 尚未写入文件'
                  : '检测到权限或沙箱拦截，Agent 未能直接执行该操作'}
              </strong>
              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                {escalationHint === 'review_plan'
                  ? '点击「仅允许本次写入」只放行这一次修改，完成后仍保持审阅模式。'
                  : '点击「仅允许本次执行」仅对这一次操作临时放行，不会改变你当前的权限模式。'}
              </div>
            </div>
          </div>
          <div className="cc-perm-actions">
            {escalationHint === 'review_plan' ? (
              <>
                <button
                  type="button"
                  className="btn btn-ink btn-xs"
                  onClick={() => onAuthorizeContinue('auto', false)}
                >
                  <Check size={12} /> 仅允许本次写入
                </button>
                <button
                  type="button"
                  className="btn btn-xs cc-perm-turbo-btn"
                  onClick={() => onAuthorizeContinue('turbo', false)}
                >
                  <Zap size={12} /> 本次全权执行
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => onAuthorizeContinue('auto', true)}
                >
                  <Sparkles size={12} /> 切至自动模式
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-ink btn-xs"
                  onClick={() => onAuthorizeContinue('turbo', false)}
                >
                  <Check size={12} /> 仅允许本次执行
                </button>
                <button
                  type="button"
                  className="btn btn-xs cc-perm-turbo-btn"
                  onClick={() => onAuthorizeContinue('turbo', true)}
                >
                  <Zap size={12} /> 切至全权模式 (Turbo)
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Stage Artifact Markdown Attachment Strip */}
      {!isLive && artifact && (
        <div className="cc-artifact-bar">
          <div className="cc-artifact-info" onClick={onOpenArtifact} role="button" tabIndex={0}>
            <div className="cc-artifact-icon">
              <FileText size={14} />
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span className={`pill ${artifactKindMeta(artifact.kind).cls}`} style={{ fontSize: 10.5 }}>
                  {artifactKindMeta(artifact.kind).label}
                </span>
                <strong className="cc-artifact-title" title={artifact.title}>
                  {artifact.filePath ? artifact.filePath.split('/').pop() : artifact.title}
                </strong>
              </div>
              <div className="muted mono cc-artifact-path" title={artifact.filePath || artifact.title}>
                {artifact.filePath ? shortenHomePath(artifact.filePath) : '已归档至阶段产物库（点击查看 Markdown 文档）'}
              </div>
            </div>
          </div>
          <div className="cc-artifact-actions">
            {onOpenArtifact && (
              <button type="button" className="btn btn-xs" onClick={onOpenArtifact}>
                <FileText size={11} /> 查看产物
              </button>
            )}
            {onRevealArtifact && (
              <button type="button" className="btn btn-xs" title="在访达中定位 Markdown 文件" onClick={onRevealArtifact}>
                <FolderOpen size={11} /> 访达
              </button>
            )}
          </div>
        </div>
      )}

      {/* Card Footer: Metrics & Quick Actions */}
      {(!isLive || diffTitle) && (
        <div className="cc-card-foot">
          <div className="cc-card-metrics mono">
            {durationMs !== undefined && durationMs > 0 && (
              <span>{(durationMs / 1000).toFixed(1)}s</span>
            )}
            {(promptTokens || 0) + (completionTokens || 0) > 0 && (
              <span>{promptTokens}→{completionTokens} tok</span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {diffTitle && onOpenDiff && (
              <button type="button" className="btn btn-xs" onClick={onOpenDiff}>
                <GitCompare size={11} /> 查看 Diff
              </button>
            )}
            {content.trim() && !isLive && (
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  navigator.clipboard?.writeText(content).catch(() => {});
                  setCopiedReply(true);
                  setTimeout(() => setCopiedReply(false), 1800);
                }}
              >
                {copiedReply ? <Check size={11} /> : <Copy size={11} />}
                {copiedReply ? '已复制' : '复制'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
