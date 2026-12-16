import React, { useMemo, useState } from 'react';
import { Check, FileCode2, MessageSquare, MessageSquarePlus, RefreshCw, RotateCcw, Send, Trash2 } from 'lucide-react';
import type { Artifact, DiffComment } from '../types';

interface DiffLine {
  kind: 'hunk' | 'add' | 'del' | 'ctx';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

interface ParsedFile {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

function parseUnifiedDiff(raw: string): ParsedFile[] {
  if (!raw.trim()) return [];
  const files: ParsedFile[] = [];
  let current: ParsedFile | null = null;
  let oldNum = 0;
  let newNum = 0;

  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/diff --git a\/(.+?) b\/(.+)$/);
      current = {
        path: m ? m[2] : line.replace('diff --git ', ''),
        additions: 0,
        deletions: 0,
        lines: [],
      };
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode')
    ) {
      continue;
    }
    if (line.startsWith('@@')) {
      const hm = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hm) {
        oldNum = parseInt(hm[1], 10);
        newNum = parseInt(hm[2], 10);
      }
      current.lines.push({ kind: 'hunk', oldLine: null, newLine: null, text: line });
      continue;
    }
    if (line.startsWith('+')) {
      current.additions++;
      current.lines.push({ kind: 'add', oldLine: null, newLine: newNum++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      current.deletions++;
      current.lines.push({ kind: 'del', oldLine: oldNum++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      current.lines.push({ kind: 'ctx', oldLine: oldNum++, newLine: newNum++, text: line.slice(1) });
    }
  }
  return files;
}

interface DiffViewerProps {
  diffArtifact: Artifact | null;
  comments: DiffComment[];
  branchName?: string;
  canRefresh?: boolean;
  canRejectGate?: boolean;
  rejecting?: boolean;
  onRefreshDiff?: () => Promise<void>;
  onAddComment: (payload: {
    artifactUid: string;
    filePath: string;
    lineNumber: number;
    side: 'NEW' | 'OLD';
    body: string;
  }) => Promise<void>;
  onToggleResolve: (commentUid: string) => Promise<void>;
  onDeleteComment?: (commentUid: string) => Promise<void>;
  onRejectWithComments?: (summary: string) => Promise<void>;
  onSendCommentsToChat?: (formattedFeedback: string) => void;
}

export function DiffViewer({
  diffArtifact,
  comments,
  branchName,
  canRefresh,
  canRejectGate,
  rejecting,
  onRefreshDiff,
  onAddComment,
  onToggleResolve,
  onDeleteComment,
  onRejectWithComments,
  onSendCommentsToChat,
}: DiffViewerProps) {
  const [draftTarget, setDraftTarget] = useState<{
    filePath: string;
    lineNumber: number;
    side: 'NEW' | 'OLD';
  } | null>(null);
  const [draftBody, setDraftBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const files = useMemo(() => parseUnifiedDiff(diffArtifact?.content || ''), [diffArtifact?.content]);
  const openComments = useMemo(() => comments.filter((c) => !c.resolved), [comments]);

  const formatOpenComments = () =>
    openComments
      .map((c, i) => `${i + 1}. \`${c.filePath}:${c.lineNumber}\` (${c.side}): ${c.body}`)
      .join('\n');

  const commentsByKey = useMemo(() => {
    const map = new Map<string, DiffComment[]>();
    for (const c of comments) {
      const key = `${c.filePath}:${c.side}:${c.lineNumber}`;
      const list = map.get(key) || [];
      list.push(c);
      map.set(key, list);
    }
    return map;
  }, [comments]);

  const submitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTarget || !draftBody.trim() || saving) return;
    setSaving(true);
    try {
      await onAddComment({
        artifactUid: diffArtifact?.uid || '',
        filePath: draftTarget.filePath,
        lineNumber: draftTarget.lineNumber,
        side: draftTarget.side,
        body: draftBody.trim(),
      });
      setDraftBody('');
      setDraftTarget(null);
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = async () => {
    if (!onRefreshDiff || refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshDiff();
    } finally {
      setRefreshing(false);
    }
  };

  if (!diffArtifact || files.length === 0) {
    return (
      <div className="empty-state">
        <FileCode2 size={22} />
        <span>尚未捕获到 Worktree Git Diff 变更</span>
        {canRefresh && onRefreshDiff && (
          <button type="button" className="btn btn-xs" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw size={12} /> {refreshing ? '刷新中...' : '重新捕获 Diff'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', padding: '10px 12px 0' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 12.5 }}>{diffArtifact.title}</strong>
          {branchName && <span className="pill is-cyan mono">{branchName}</span>}
          <span className="muted" style={{ fontSize: 11.5 }}>点击行号添加行内批注</span>
        </div>
        {canRefresh && onRefreshDiff && (
          <button type="button" className="btn btn-xs" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw size={11} /> {refreshing ? '刷新中...' : '刷新 Diff'}
          </button>
        )}
      </div>

      {openComments.length > 0 && (
        <div className="diff-review-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <MessageSquare size={13} color="var(--amber)" style={{ flexShrink: 0 }} />
            <strong style={{ fontSize: 12 }}>待处理行级批注（{openComments.length} 条）</strong>
            <span className="muted" style={{ fontSize: 11 }}>打回或发送群聊时将自动附带精确文件路径与行号</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
            {canRejectGate && onRejectWithComments && (
              <button
                type="button"
                className="btn btn-ink btn-xs"
                disabled={rejecting}
                onClick={() => onRejectWithComments(`请按以下 ${openComments.length} 条 Diff 行级批注逐项修复：\n${formatOpenComments()}`)}
              >
                <RotateCcw size={11} /> {rejecting ? '打回中...' : `带 ${openComments.length} 条批注打回修复`}
              </button>
            )}
            {onSendCommentsToChat && (
              <button
                type="button"
                className="btn btn-xs"
                onClick={() =>
                  onSendCommentsToChat(
                    `请针对以下 ${openComments.length} 条 Diff 行级批注精准修改代码：\n${formatOpenComments()}`,
                  )
                }
              >
                <Send size={11} /> 发给群聊 Agent 修复
              </button>
            )}
          </div>
        </div>
      )}

      {files.map((file) => (
        <div key={file.path} className="diff-file-card">
          <div className="diff-file-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <FileCode2 size={13} /> {file.path}
            </span>
            <span style={{ display: 'inline-flex', gap: 6 }}>
              <span style={{ color: 'var(--green)' }}>+{file.additions}</span>
              <span style={{ color: 'var(--red)' }}>-{file.deletions}</span>
            </span>
          </div>

          <div style={{ overflowX: 'auto' }}>
            {file.lines.map((line, idx) => {
              if (line.kind === 'hunk') {
                return (
                  <div key={idx} className="diff-row is-hunk">
                    <span className="diff-ln" />
                    <span className="diff-ln" />
                    <code className="diff-code">{line.text}</code>
                  </div>
                );
              }
              const side: 'NEW' | 'OLD' = line.kind === 'del' ? 'OLD' : 'NEW';
              const targetNum = side === 'OLD' ? line.oldLine || 0 : line.newLine || 0;
              const lineComments = commentsByKey.get(`${file.path}:${side}:${targetNum}`) || [];
              const isDraftOpen =
                draftTarget?.filePath === file.path &&
                draftTarget?.lineNumber === targetNum &&
                draftTarget?.side === side;

              return (
                <React.Fragment key={idx}>
                  <div className={`diff-row is-${line.kind}`}>
                    <span className="diff-ln">{line.oldLine ?? ''}</span>
                    <button
                      type="button"
                      className="diff-ln diff-ln-btn"
                      title={`在第 ${targetNum} 行添加批注`}
                      onClick={() => {
                        setDraftTarget({ filePath: file.path, lineNumber: targetNum, side });
                        setDraftBody('');
                      }}
                    >
                      {line.newLine ?? ''}
                      <MessageSquarePlus size={10} className="ln-plus" />
                    </button>
                    <code className="diff-code">
                      <span style={{ opacity: 0.65, display: 'inline-block', width: 12 }}>
                        {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                      </span>
                      {line.text}
                    </code>
                  </div>

                  {lineComments.map((c) => (
                    <div key={c.uid} className={`diff-inline-cmt ${c.resolved ? 'is-resolved' : ''}`}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <strong>{c.author}</strong>
                          <span className="mono muted">
                            {c.filePath}:{c.lineNumber}
                          </span>
                        </span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <button type="button" className="btn btn-xs" onClick={() => onToggleResolve(c.uid)}>
                            <Check size={11} /> {c.resolved ? '已解决' : '标记解决'}
                          </button>
                          {onDeleteComment && (
                            <button
                              type="button"
                              className="icon-btn"
                              title="删除批注"
                              onClick={() => onDeleteComment(c.uid)}
                            >
                              <Trash2 size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                      <div>{c.body}</div>
                    </div>
                  ))}

                  {isDraftOpen && (
                    <form className="diff-inline-form" onSubmit={submitComment}>
                      <span className="mono muted">{file.path}:{targetNum}</span>
                      <input
                        autoFocus
                        className="input"
                        style={{ flex: 1 }}
                        value={draftBody}
                        onChange={(e) => setDraftBody(e.target.value)}
                        placeholder="输入行内审阅意见（打回时自动注入 AI 修复上下文）..."
                      />
                      <button type="submit" className="btn btn-ink btn-xs" disabled={saving || !draftBody.trim()}>
                        <Send size={11} /> 添加批注
                      </button>
                      <button type="button" className="btn btn-xs" onClick={() => setDraftTarget(null)}>
                        取消
                      </button>
                    </form>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
