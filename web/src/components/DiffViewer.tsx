import React, { useMemo, useState } from 'react';
import { Check, FileCode2, MessageSquarePlus, RefreshCw, Send } from 'lucide-react';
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
  onRefreshDiff?: () => Promise<void>;
  onAddComment: (payload: {
    artifactUid: string;
    filePath: string;
    lineNumber: number;
    side: 'NEW' | 'OLD';
    body: string;
  }) => Promise<void>;
  onToggleResolve: (commentUid: string) => Promise<void>;
}

export function DiffViewer({
  diffArtifact,
  comments,
  branchName,
  canRefresh,
  onRefreshDiff,
  onAddComment,
  onToggleResolve,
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
      <div className="fd-empty-box">
        <p>当前尚未捕获到 Worktree Git Diff 变更。</p>
        {canRefresh && onRefreshDiff && (
          <button type="button" className="fd-btn fd-btn-sm" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw size={13} /> {refreshing ? '刷新中...' : '重新捕获 Worktree Diff'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="fd-diff-wrap">
      <div className="fd-diff-toolbar">
        <div className="fd-diff-summary">
          <strong>{diffArtifact.title}</strong>
          {branchName && <span className="fd-code">branch: {branchName}</span>}
          <span className="fd-muted">点击任意代码行号即可添加行内审阅批注（打回时自动注入 AI 上下文）</span>
        </div>
        {canRefresh && onRefreshDiff && (
          <button type="button" className="fd-btn fd-btn-sm" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw size={13} /> {refreshing ? '刷新中...' : '刷新 Diff'}
          </button>
        )}
      </div>

      {files.map((file) => (
        <div key={file.path} className="fd-diff-file">
          <div className="fd-diff-file-head">
            <span className="fd-diff-file-path">
              <FileCode2 size={14} /> {file.path}
            </span>
            <span className="fd-diff-file-stat">
              <span className="fd-stat-add">+{file.additions}</span>
              <span className="fd-stat-del">-{file.deletions}</span>
            </span>
          </div>

          <div className="fd-diff-table" role="region" aria-label={`Diff for ${file.path}`}>
            {file.lines.map((line, idx) => {
              if (line.kind === 'hunk') {
                return (
                  <div key={idx} className="fd-diff-row is-hunk">
                    <span className="fd-diff-ln" />
                    <span className="fd-diff-ln" />
                    <code className="fd-diff-code">{line.text}</code>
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
                  <div className={`fd-diff-row is-${line.kind}`}>
                    <span className="fd-diff-ln">{line.oldLine ?? ''}</span>
                    <button
                      type="button"
                      className="fd-diff-ln fd-diff-ln-btn"
                      title={`在第 ${targetNum} 行添加批注`}
                      onClick={() => {
                        setDraftTarget({ filePath: file.path, lineNumber: targetNum, side });
                        setDraftBody('');
                      }}
                    >
                      {line.newLine ?? ''}
                      <MessageSquarePlus size={11} className="fd-ln-icon" />
                    </button>
                    <code className="fd-diff-code">
                      <span className="fd-diff-sign">
                        {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                      </span>
                      {line.text}
                    </code>
                  </div>

                  {lineComments.map((c) => (
                    <div key={c.uid} className={`fd-inline-comment ${c.resolved ? 'is-resolved' : ''}`}>
                      <div className="fd-inline-comment-head">
                        <strong>{c.author}</strong>
                        <span className="fd-code">
                          {c.filePath}:{c.lineNumber} ({c.side})
                        </span>
                        <button
                          type="button"
                          className="fd-btn fd-btn-xs"
                          onClick={() => onToggleResolve(c.uid)}
                        >
                          <Check size={11} /> {c.resolved ? '已解决' : '标记已解决'}
                        </button>
                      </div>
                      <div className="fd-inline-comment-body">{c.body}</div>
                    </div>
                  ))}

                  {isDraftOpen && (
                    <form className="fd-inline-form" onSubmit={submitComment}>
                      <div className="fd-inline-form-meta">
                        在 <code>{file.path}:{targetNum}</code> 添加行内审阅批注
                      </div>
                      <div className="fd-inline-form-row">
                        <input
                          autoFocus
                          value={draftBody}
                          onChange={(e) => setDraftBody(e.target.value)}
                          placeholder="输入需要 AI 修复的具体意见，例如：请补充空值校验与单测..."
                        />
                        <button type="submit" className="fd-btn fd-btn-primary fd-btn-sm" disabled={saving || !draftBody.trim()}>
                          <Send size={12} /> 添加批注
                        </button>
                        <button type="button" className="fd-btn fd-btn-sm" onClick={() => setDraftTarget(null)}>
                          取消
                        </button>
                      </div>
                    </form>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      ))}

      {comments.length > 0 && (
        <div className="fd-comment-summary">
          <strong>当前运行累计批注（{comments.length} 条，未解决 {comments.filter((c) => !c.resolved).length} 条）</strong>
          <div className="fd-list">
            {comments.map((c) => (
              <div key={c.uid} className="fd-comment-chip">
                <span className="fd-code">{c.filePath}:{c.lineNumber}</span>
                <span>{c.body}</span>
                <span className={`fd-badge ${c.resolved ? 'is-ok' : 'is-warn'}`}>
                  {c.resolved ? '已解决' : '待修复'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
