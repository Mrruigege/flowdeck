import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FileText,
  GitBranch,
  GitCompare,
  Loader2,
  RotateCcw,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import { fetchAPI, runStreamURL } from '../api';
import type { RunDetail, RunEvent } from '../types';
import { DiffViewer } from './DiffViewer';

interface RunPanelProps {
  runUid: string;
  onClose: () => void;
  onRunUpdated: () => void;
}

const STATUS_LABEL: Record<string, string> = {
  RUNNING: '执行中',
  WAITING_APPROVAL: '待人工审批',
  APPROVED: '已审批通过',
  COMPLETED: '已完成',
  REJECTED: '已打回重做',
  FAILED: '执行失败',
};

export function RunPanel({ runUid, onClose, onRunUpdated }: RunPanelProps) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [tab, setTab] = useState<'diff' | 'stream' | 'artifacts'>('stream');
  const [decisionComment, setDecisionComment] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const hasAutoSwitchedDiff = useRef(false);

  const loadDetail = async () => {
    try {
      const d = await fetchAPI<RunDetail>(`/api/v1/runs/${runUid}`);
      setDetail(d);
      if (d.run.status === 'WAITING_APPROVAL' && !hasAutoSwitchedDiff.current) {
        hasAutoSwitchedDiff.current = true;
        setTab('diff');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载流水线详情失败');
    }
  };

  useEffect(() => {
    hasAutoSwitchedDiff.current = false;
    setEvents([]);
    setError(null);
    loadDetail();

    const es = new EventSource(runStreamURL(runUid));
    const eventTypes = [
      'thinking',
      'tool_call',
      'text',
      'diff',
      'usage',
      'stage_status',
      'gate_waiting',
      'comment',
      'done',
      'error',
    ];

    const handleEvent = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(ev.data) as RunEvent;
        setEvents((prev) => {
          if (prev.some((p) => p.seq === parsed.seq)) return prev;
          return [...prev, parsed];
        });
        if (
          parsed.type === 'stage_status' ||
          parsed.type === 'diff' ||
          parsed.type === 'gate_waiting' ||
          parsed.type === 'comment' ||
          parsed.type === 'done' ||
          parsed.type === 'error'
        ) {
          loadDetail();
          onRunUpdated();
        }
      } catch {
        // Ignore malformed SSE chunks
      }
    };

    for (const t of eventTypes) {
      es.addEventListener(t, handleEvent as EventListener);
    }

    return () => {
      for (const t of eventTypes) {
        es.removeEventListener(t, handleEvent as EventListener);
      }
      es.close();
    };
  }, [runUid]);

  useEffect(() => {
    if (tab === 'stream') {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [events.length, tab]);

  const latestDiff = useMemo(() => {
    if (!detail) return null;
    return detail.artifacts.find((a) => a.kind === 'GIT_DIFF') || null;
  }, [detail]);

  const docArtifacts = useMemo(() => {
    if (!detail) return [];
    return detail.artifacts.filter((a) => a.kind !== 'GIT_DIFF');
  }, [detail]);

  const handleDecision = async (decision: 'APPROVE' | 'REJECT') => {
    if (submittingDecision) return;
    setSubmittingDecision(true);
    setError(null);
    try {
      await fetchAPI(`/api/v1/runs/${runUid}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          comment: decisionComment.trim(),
          author: 'reviewer',
        }),
      });
      setDecisionComment('');
      if (decision === 'REJECT') {
        hasAutoSwitchedDiff.current = false;
        setTab('stream');
      }
      await loadDetail();
      onRunUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交审批决定失败');
    } finally {
      setSubmittingDecision(false);
    }
  };

  const handleAddComment = async (payload: {
    artifactUid: string;
    filePath: string;
    lineNumber: number;
    side: 'NEW' | 'OLD';
    body: string;
  }) => {
    await fetchAPI(`/api/v1/runs/${runUid}/comments`, {
      method: 'POST',
      body: JSON.stringify({ ...payload, author: 'reviewer' }),
    });
    await loadDetail();
  };

  const handleToggleResolve = async (commentUid: string) => {
    await fetchAPI(`/api/v1/runs/${runUid}/comments/${commentUid}/resolve`, {
      method: 'POST',
      body: '{}',
    });
    await loadDetail();
  };

  const handleRefreshDiff = async () => {
    await fetchAPI(`/api/v1/runs/${runUid}/diff/refresh`, { method: 'POST', body: '{}' });
    await loadDetail();
  };

  const unresolvedCount = detail?.comments.filter((c) => !c.resolved).length || 0;

  return (
    <section className="fd-card fd-run-panel" aria-label="流水线执行与审阅工作区">
      <div className="fd-run-head">
        <div>
          <div className="fd-req-top">
            <span className="fd-code">{detail?.requirement.code || runUid}</span>
            <span
              className={`fd-badge ${
                detail?.run.status === 'APPROVED'
                  ? 'is-ok'
                  : detail?.run.status === 'WAITING_APPROVAL'
                  ? 'is-warn'
                  : detail?.run.status === 'FAILED'
                  ? 'is-err'
                  : 'is-team'
              }`}
            >
              {detail?.run.status === 'RUNNING' && <Loader2 size={11} className="fd-spin" />}
              {STATUS_LABEL[detail?.run.status || ''] || detail?.run.status || '加载中'}
            </span>
            {detail?.run.dryRun && <span className="fd-badge is-personal">演练沙箱</span>}
            {detail?.run.branchName && (
              <span className="fd-badge">
                <GitBranch size={11} /> {detail.run.branchName}
              </span>
            )}
          </div>
          <h2 className="fd-run-title">{detail?.requirement.title || '正在加载流水线...'}</h2>
          <p className="fd-req-desc">
            模板：{detail?.template.name || '-'}
            {detail?.run.worktreePath ? ` · Worktree: ${detail.run.worktreePath}` : ''}
          </p>
        </div>
        <button type="button" className="fd-btn fd-btn-sm" onClick={onClose} aria-label="关闭执行面板">
          <X size={14} /> 收起
        </button>
      </div>

      {error && (
        <div className="fd-alert" role="alert">
          {error}
        </div>
      )}
      {detail?.run.errorMsg && (
        <div className="fd-alert" role="alert">
          执行错误：{detail.run.errorMsg}
        </div>
      )}

      {/* Stage Stepper */}
      {detail && detail.stages.length > 0 && (
        <div className="fd-stages-grid">
          {detail.stages.map((st) => (
            <div key={st.uid} className={`fd-stage-card is-${st.status.toLowerCase()}`}>
              <div className="fd-stage-top">
                <strong>
                  {st.nodeName} <span className="fd-code">#{st.attempt}</span>
                </strong>
                <span className="fd-badge">{STATUS_LABEL[st.status] || st.status}</span>
              </div>
              <div className="fd-stage-meta">
                <span>{st.botName || st.nodeType}</span>
                {st.executorKind && <span className="fd-code">{st.executorKind}</span>}
                {st.durationMs > 0 && (
                  <span>
                    <Clock size={11} /> {st.durationMs}ms
                  </span>
                )}
                {(st.promptTokens > 0 || st.completionTokens > 0) && (
                  <span className="fd-code">
                    {st.promptTokens}↑/{st.completionTokens}↓ tok
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Human Gate Approval Bar */}
      {detail?.run.status === 'WAITING_APPROVAL' && (
        <div className="fd-gate-bar">
          <div className="fd-gate-title">
            <GitCompare size={16} />
            <strong>人工审批门禁就绪</strong>
            <span className="fd-muted">
              审阅下方 Git Diff 后可直接通过，或点击行号添加批注并打回 AI 自动修复（当前未解决批注：{unresolvedCount} 条）
            </span>
          </div>
          <div className="fd-gate-actions">
            <input
              value={decisionComment}
              onChange={(e) => setDecisionComment(e.target.value)}
              placeholder="可选：填写审批备注或打回修复总体意见..."
            />
            <button
              type="button"
              className="fd-btn fd-btn-danger"
              disabled={submittingDecision}
              onClick={() => handleDecision('REJECT')}
            >
              <RotateCcw size={14} /> 打回 AI 重做{unresolvedCount > 0 ? `（附 ${unresolvedCount} 条批注）` : ''}
            </button>
            <button
              type="button"
              className="fd-btn fd-btn-ok"
              disabled={submittingDecision}
              onClick={() => handleDecision('APPROVE')}
            >
              <CheckCircle2 size={14} /> 审批通过
            </button>
          </div>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="fd-tabs">
        <button
          type="button"
          className={`fd-tab ${tab === 'diff' ? 'active' : ''}`}
          onClick={() => setTab('diff')}
        >
          <GitCompare size={14} /> Git Diff 审阅（{detail?.comments.length || 0} 批注）
        </button>
        <button
          type="button"
          className={`fd-tab ${tab === 'stream' ? 'active' : ''}`}
          onClick={() => setTab('stream')}
        >
          <Terminal size={14} /> 实时 SSE 日志流（{events.length}）
        </button>
        <button
          type="button"
          className={`fd-tab ${tab === 'artifacts' ? 'active' : ''}`}
          onClick={() => setTab('artifacts')}
        >
          <FileText size={14} /> 阶段产物（{docArtifacts.length}）
        </button>
      </div>

      {tab === 'diff' && (
        <DiffViewer
          diffArtifact={latestDiff}
          comments={detail?.comments || []}
          branchName={detail?.run.branchName}
          canRefresh={Boolean(detail?.run.worktreePath)}
          onRefreshDiff={handleRefreshDiff}
          onAddComment={handleAddComment}
          onToggleResolve={handleToggleResolve}
        />
      )}

      {tab === 'stream' && (
        <div className="fd-stream-box">
          {events.length === 0 ? (
            <div className="fd-muted">等待 SSE 实时事件流入...</div>
          ) : (
            events.map((ev) => (
              <div key={ev.seq} className={`fd-stream-line is-${ev.type}`}>
                <span className="fd-stream-tag">{ev.type}</span>
                {ev.nodeKey && <span className="fd-code">[{ev.nodeKey}]</span>}
                <span className="fd-stream-content">
                  {ev.content || (ev.meta ? JSON.stringify(ev.meta) : '')}
                </span>
              </div>
            ))
          )}
          <div ref={logEndRef} />
        </div>
      )}

      {tab === 'artifacts' && (
        <div className="fd-list">
          {docArtifacts.length === 0 ? (
            <div className="fd-empty-box">暂无文档类产物。</div>
          ) : (
            docArtifacts.map((art) => (
              <article key={art.uid} className="fd-artifact-card">
                <div className="fd-req-top">
                  <span className="fd-badge is-team">{art.kind}</span>
                  <strong>{art.title}</strong>
                </div>
                <pre className="fd-artifact-pre">{art.content}</pre>
              </article>
            ))
          )}
        </div>
      )}

      {detail?.run.status === 'FAILED' && (
        <div className="fd-muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <XCircle size={13} /> 提示：如本地尚未配置 API Key 或 Claude/Codex CLI，可尝试使用「演练沙箱」模式体验完整三阶段流水线与 Diff 审批。
        </div>
      )}
    </section>
  );
}
