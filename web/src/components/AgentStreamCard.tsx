import React, { useMemo, useState } from 'react';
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

// ==================== Rich GFM Markdown Renderer (Tables, Lists, Quotes, Code, Inline) ====================

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('mailto:');
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*(?!\s)[^*\n]+?(?<!\s)\*)/g;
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
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const label = m[2];
      const href = m[3];
      if (isSafeHref(href)) {
        nodes.push(
          <a key={key++} className="md-link" href={href} target="_blank" rel="noreferrer">
            {label}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(<strong key={key++}>{renderInline(token.slice(2, -2))}</strong>);
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(<del key={key++} className="md-del">{renderInline(token.slice(2, -2))}</del>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key++}>{renderInline(token.slice(1, -1))}</em>);
    } else {
      nodes.push(token);
    }
    last = m.index + token.length;
  }

  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

/**
 * Splits a Markdown table row into trimmed cells, ignoring pipes inside `inline code` or escaped as `\|`.
 */
function splitTableRow(rawLine: string): string[] {
  let line = rawLine.trim();
  if (line.startsWith('|')) line = line.slice(1);
  if (line.endsWith('|') && !line.endsWith('\\|')) line = line.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length && line[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

type TableAlign = 'left' | 'center' | 'right';

function parseTableSeparator(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('-') || !trimmed.includes('|')) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const c of cells) {
    const s = c.trim();
    if (!/^:?-{2,}:?$/.test(s)) return null;
    if (s.startsWith(':') && s.endsWith(':')) aligns.push('center');
    else if (s.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

function isTableStart(lines: string[], idx: number): { headers: string[]; aligns: TableAlign[] } | null {
  if (idx + 1 >= lines.length) return null;
  const headerLine = lines[idx];
  const sepLine = lines[idx + 1];
  if (!headerLine.includes('|')) return null;
  const aligns = parseTableSeparator(sepLine);
  if (!aligns) return null;
  const headers = splitTableRow(headerLine);
  if (headers.length === 0) return null;
  if (headers.length === 1 && !headerLine.trim().startsWith('|')) return null;
  return { headers, aligns };
}

function isHorizontalRule(line: string): boolean {
  const t = line.trim();
  return /^([-*_])(?:\s*\1){2,}$/.test(t);
}

function isFenceOpen(line: string): { marker: string; lang: string } | null {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})\s*(\S*)/);
  if (!m) return null;
  return { marker: m[1][0], lang: m[2] || '' };
}

function isFenceClose(line: string, marker: string): boolean {
  const t = line.trim();
  return t.length >= 3 && t.startsWith(marker.repeat(3)) && new RegExp(`^\\${marker}{3,}$`).test(t);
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

type MdBlock =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'quote'; lines: string[] }
  | { type: 'table'; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | { type: 'list'; ordered: boolean; start: number; items: Array<{ text: string; checked?: boolean }> }
  | { type: 'para'; lines: string[] };

export function MarkdownBody({ content, streaming = false }: { content: string; streaming?: boolean }) {
  const cleanContent = useMemo(
    () => content.replace(/\s*<!--\s*TITLE\s*:[\s\S]*?(?:-->|$)/gi, '').trimEnd(),
    [content],
  );

  const blocks = useMemo(() => {
    const out: MdBlock[] = [];
    const lines = cleanContent.split(/\r?\n/);
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // 1. Fenced code block
      const fence = isFenceOpen(line);
      if (fence) {
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !isFenceClose(lines[i], fence.marker)) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length && isFenceClose(lines[i], fence.marker)) i++;
        out.push({ type: 'code', lang: fence.lang, code: codeLines.join('\n') });
        continue;
      }

      // 2. Empty line
      if (!line.trim()) {
        i++;
        continue;
      }

      // 3. Heading (# .. ######)
      const h = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/);
      if (h) {
        out.push({ type: 'heading', level: h[1].length, text: h[2] });
        i++;
        continue;
      }

      // 4. Horizontal rule (---, ***, ___) — must check before table/list
      if (isHorizontalRule(line)) {
        out.push({ type: 'hr' });
        i++;
        continue;
      }

      // 5. GFM Table
      const tbl = isTableStart(lines, i);
      if (tbl) {
        const colCount = Math.max(tbl.headers.length, tbl.aligns.length);
        const normHeaders = Array.from({ length: colCount }, (_, idx) => tbl.headers[idx] ?? '');
        const normAligns: TableAlign[] = Array.from({ length: colCount }, (_, idx) => tbl.aligns[idx] ?? 'left');
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rLine = lines[i];
          if (!rLine.trim() || !rLine.includes('|') || isFenceOpen(rLine) || /^\s{0,3}#{1,6}\s+/.test(rLine)) {
            break;
          }
          const parsedRow = splitTableRow(rLine);
          rows.push(Array.from({ length: colCount }, (_, idx) => parsedRow[idx] ?? ''));
          i++;
        }
        out.push({ type: 'table', headers: normHeaders, aligns: normAligns, rows });
        continue;
      }

      // 6. Blockquote (> ...)
      if (/^\s{0,3}>\s?/.test(line)) {
        const qLines: string[] = [];
        while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i++;
        }
        out.push({ type: 'quote', lines: qLines });
        continue;
      }

      // 7. Unordered list (- / * / + / •)
      if (/^\s*[-*+•]\s+/.test(line)) {
        const items: Array<{ text: string; checked?: boolean }> = [];
        while (i < lines.length && /^\s*[-*+•]\s+/.test(lines[i])) {
          const raw = lines[i].replace(/^\s*[-*+•]\s+/, '');
          const task = raw.match(/^\[([ xX])\]\s+(.*)$/);
          if (task) {
            items.push({ text: task[2], checked: task[1].toLowerCase() === 'x' });
          } else {
            items.push({ text: raw });
          }
          i++;
        }
        out.push({ type: 'list', ordered: false, start: 1, items });
        continue;
      }

      // 8. Ordered list (1. / 2. / ...)
      const olMatch = line.match(/^\s*(\d+)\.\s+/);
      if (olMatch) {
        const start = parseInt(olMatch[1], 10) || 1;
        const items: Array<{ text: string; checked?: boolean }> = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push({ text: lines[i].replace(/^\s*\d+\.\s+/, '') });
          i++;
        }
        out.push({ type: 'list', ordered: true, start, items });
        continue;
      }

      // 9. Paragraph
      const para: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !isFenceOpen(lines[i]) &&
        !/^\s{0,3}#{1,6}\s+/.test(lines[i]) &&
        !isHorizontalRule(lines[i]) &&
        !isTableStart(lines, i) &&
        !/^\s{0,3}>\s?/.test(lines[i]) &&
        !/^\s*[-*+•]\s+/.test(lines[i]) &&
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
          const level = Math.min(b.level, 4);
          return (
            <div key={idx} className={`md-heading is-h${level}`}>
              {renderInline(b.text)}
            </div>
          );
        }
        if (b.type === 'hr') {
          return <hr key={idx} className="md-hr" />;
        }
        if (b.type === 'quote') {
          return (
            <blockquote key={idx} className="md-quote">
              {b.lines.map((ql, j) => (
                <React.Fragment key={j}>
                  {j > 0 && <br />}
                  {renderInline(ql)}
                </React.Fragment>
              ))}
            </blockquote>
          );
        }
        if (b.type === 'table') {
          return (
            <div key={idx} className="md-table-wrap">
              <table className="md-table">
                <thead>
                  <tr>
                    {b.headers.map((hCell, cIdx) => (
                      <th key={cIdx} style={{ textAlign: b.aligns[cIdx] || 'left' }}>
                        {renderInline(hCell)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} style={{ textAlign: b.aligns[cIdx] || 'left' }}>
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (b.type === 'list') {
          if (b.ordered) {
            return (
              <ol key={idx} start={b.start} className="md-list is-ordered">
                {b.items.map((item, j) => (
                  <li key={j}>{renderInline(item.text)}</li>
                ))}
              </ol>
            );
          }
          return (
            <ul key={idx} className="md-list">
              {b.items.map((item, j) => (
                <li key={j} className={item.checked !== undefined ? 'md-task-item' : undefined}>
                  {item.checked !== undefined && (
                    <span className={`md-task-box ${item.checked ? 'is-checked' : ''}`} aria-hidden="true">
                      {item.checked ? <Check size={10} /> : null}
                    </span>
                  )}
                  <span>{renderInline(item.text)}</span>
                </li>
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

// ==================== Refined Clean Bot Reply Card ====================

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
  const hasThinking = thinking.trim().length > 0;
  const hasTrace = toolSteps.length > 0 || hasThinking;

  // Tool calls & thinking stay strictly hidden unless the user explicitly clicks to inspect them.
  const [traceOpen, setTraceOpen] = useState<boolean>(false);
  const [showAllSteps, setShowAllSteps] = useState<boolean>(false);
  const [expandedStepKey, setExpandedStepKey] = useState<string | null>(null);
  const [thinkingOpen, setThinkingOpen] = useState<boolean>(false);
  const [copiedReply, setCopiedReply] = useState(false);

  // Only fold extraordinarily long outputs so normal technical answers & tables display cleanly in full.
  const isLongReply = !isLive && (content.length > 3500 || content.split('\n').length > 80);
  const [bodyExpanded, setBodyExpanded] = useState(false);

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

  const VISIBLE_RECENT = 6;
  const hiddenCount = !showAllSteps && toolSteps.length > VISIBLE_RECENT ? toolSteps.length - VISIBLE_RECENT : 0;
  const visibleSteps = hiddenCount > 0 ? toolSteps.slice(-VISIBLE_RECENT) : toolSteps;

  const liveStatusMeta = useMemo(() => {
    if (status === 'error') {
      return { label: '执行失败', cls: 'is-red', spin: false };
    }
    if (status === 'cancelled') {
      return { label: '已中断', cls: 'is-amber', spin: false };
    }
    if (status === 'thinking') {
      return { label: '思考中', cls: 'is-amber', spin: true };
    }
    if (status === 'tool') {
      return { label: '处理中', cls: 'is-cyan', spin: true };
    }
    if (status === 'streaming') {
      return { label: '回复中', cls: 'is-green', spin: true };
    }
    return null;
  }, [status]);

  const traceToggleLabel = useMemo(() => {
    if (toolSteps.length > 0 && hasThinking) {
      return `执行过程 · ${toolSteps.length} 步`;
    }
    if (toolSteps.length > 0) {
      return `执行过程 · ${toolSteps.length} 步`;
    }
    return '思考过程';
  }, [toolSteps.length, hasThinking]);

  const hasMetrics =
    (durationMs !== undefined && durationMs > 0) || (promptTokens || 0) + (completionTokens || 0) > 0;
  const showFooter = hasTrace || hasMetrics || Boolean(diffTitle && onOpenDiff) || Boolean(content.trim() && !isLive);

  return (
    <div
      className={`cc-card ${isLive ? 'is-live' : ''} ${status === 'error' ? 'is-error' : ''} ${compact ? 'is-compact' : ''}`}
    >
      {/* Clean Minimal Header: Identity + Live/Error Status + Timestamp */}
      <div className="cc-card-head">
        <div className="cc-card-head-left">
          {!compact && (
            <BotAvatar name={botName} roleKey={roleKey} avatar={botAvatar} size={24} radius={7} />
          )}
          <strong className="cc-card-name">{botName}</strong>
          {stageName && <span className="cc-stage-tag">{stageName}</span>}
          {liveStatusMeta && (
            <span className={`cc-status-pill ${liveStatusMeta.cls}`}>
              {liveStatusMeta.spin ? (
                <Loader2 size={11} className="spin" />
              ) : (
                <AlertCircle size={11} />
              )}
              <span>{liveStatusMeta.label}</span>
            </span>
          )}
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
          {binary && (
            <span className="pill mono" style={{ fontSize: 10.5 }}>
              {binary.split('/').pop()}
            </span>
          )}
          {timeLabel && <span className="gmsg-time">{timeLabel}</span>}
        </div>
      </div>

      {/* Primary AI Reply Body (Markdown with full GFM table & rich formatting support) */}
      <div className={`cc-card-body ${isLongReply && !bodyExpanded ? 'is-clamped' : ''}`}>
        {content.trim() ? (
          <MarkdownBody content={content} streaming={isLive} />
        ) : isLive ? (
          <div className="cc-card-placeholder">
            <Loader2 size={13} className="spin" />
            <span>{status === 'thinking' ? '正在思考中...' : '正在处理并组织回复...'}</span>
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 12.5 }}>（无文本输出）</div>
        )}
        {isLongReply && !bodyExpanded && <div className="cc-body-fade" />}
      </div>

      {isLongReply && (
        <button
          type="button"
          className="cc-expand-btn"
          onClick={() => setBodyExpanded((v) => !v)}
        >
          {bodyExpanded ? '收起长回复 ▴' : '展开完整回复 ▾'}
        </button>
      )}

      {/* Live Mid-Stream Interactive Tool Permission Request */}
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

      {/* One-Click Authorization / Escalation Action Bar */}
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

      {/* On-Demand Execution Trace Drawer (completely unmounted unless user explicitly clicks to view) */}
      {hasTrace && traceOpen && (
        <div className="cc-trace-drawer">
          {hasThinking && (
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
              {thinkingOpen && <div className="cc-trace-thinking-text">{thinking.trim()}</div>}
            </div>
          )}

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

          {toolSteps.length > 0 && (
            <>
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className="cc-more-steps-btn"
                  onClick={() => setShowAllSteps(true)}
                >
                  已折叠前 {hiddenCount} 步 · 查看全部 {toolSteps.length} 步 ▾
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
                      {isExpanded && step.output && <pre className="cc-step-output">{step.output}</pre>}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* Quiet Card Footer: On-Demand Process Toggle, Subtle Metrics & Quick Actions */}
      {showFooter && (
        <div className="cc-card-foot">
          <div className="cc-card-foot-left">
            {hasTrace && (
              <button
                type="button"
                className={`cc-trace-chip ${traceOpen ? 'is-open' : ''}`}
                onClick={() => setTraceOpen((v) => !v)}
                title="点击展开或收起工具调用与思考明细"
              >
                {traceOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>{traceToggleLabel}</span>
              </button>
            )}
            {hasMetrics && (
              <div className="cc-card-metrics mono">
                {durationMs !== undefined && durationMs > 0 && (
                  <span>{(durationMs / 1000).toFixed(1)}s</span>
                )}
                {(promptTokens || 0) + (completionTokens || 0) > 0 && (
                  <span>
                    {promptTokens}→{completionTokens} tok
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="cc-card-foot-right">
            {diffTitle && onOpenDiff && (
              <button type="button" className="cc-foot-btn" onClick={onOpenDiff}>
                <GitCompare size={11} />
                <span>查看 Diff</span>
              </button>
            )}
            {content.trim() && !isLive && (
              <button
                type="button"
                className="cc-foot-btn"
                onClick={() => {
                  navigator.clipboard?.writeText(content).catch(() => {});
                  setCopiedReply(true);
                  setTimeout(() => setCopiedReply(false), 1800);
                }}
              >
                {copiedReply ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedReply ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
