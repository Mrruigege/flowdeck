import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Columns2,
  FileText,
  FolderGit2,
  GitBranch,
  GitCompare,
  Loader2,
  Play,
  RotateCcw,
  Terminal,
  Wand2,
  Workflow,
} from 'lucide-react';
import { fetchAPI, runStreamURL } from '../api';
import type { Project, Requirement, RunDetail, RunEvent, WorkflowRun, WorkflowTemplate } from '../types';
import { DiffViewer } from './DiffViewer';
import { PipelineFlowGraph } from './PipelineFlowGraph';

interface WorktreeWorkbenchProps {
  requirement: Requirement | null;
  project: Project | null;
  latestRun: WorkflowRun | null;
  templates: WorkflowTemplate[];
  canWrite: boolean;
  onStartRun: (reqUid: string, opts: { templateUid: string; repoPath: string; dryRun: boolean }) => Promise<string | null>;
  onPromote: (reqUid: string) => Promise<void>;
  onDataChanged: () => void;
}

type PaneMode = 'split' | 'stream' | 'diff' | 'graph' | 'artifacts';

export function WorktreeWorkbench({
  requirement,
  project,
  latestRun,
  templates,
  canWrite,
  onStartRun,
  onPromote,
  onDataChanged,
}: WorktreeWorkbenchProps) {
  const [paneMode, setPaneMode] = useState<PaneMode>('split');
  const [selectedTpl, setSelectedTpl] = useState<string>('wft_hybrid_delivery');
  const [dryRun, setDryRun] = useState<boolean>(true);
  const [launching, setLaunching] = useState(false);

  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [decisionComment, setDecisionComment] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const termEndRef = useRef<HTMLDivElement | null>(null);

  const activeRunUid = latestRun?.uid || null;

  useEffect(() => {
    if (templates.length > 0 && !templates.some((t) => t.uid === selectedTpl)) {
      setSelectedTpl(templates[0].uid);
    }
  }, [templates, selectedTpl]);

  const loadRunDetail = async (uid: string) => {
    try {
      const d = await fetchAPI<RunDetail>(`/api/v1/runs/${uid}`);
      setDetail(d);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : '加载流水线详情失败');
    }
  };

  useEffect(() => {
    setDetail(null);
    setEvents([]);
    setErrMsg(null);
    if (!activeRunUid) return;

    loadRunDetail(activeRunUid);
    const es = new EventSource(runStreamURL(activeRunUid));
    const types = [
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
    const onEv = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(ev.data) as RunEvent;
        setEvents((prev) => (prev.some((x) => x.seq === parsed.seq) ? prev : [...prev, parsed]));
        if (['stage_status', 'diff', 'gate_waiting', 'comment', 'done', 'error'].includes(parsed.type)) {
          loadRunDetail(activeRunUid);
          onDataChanged();
        }
      } catch {
        // ignore
      }
    };
    types.forEach((t) => es.addEventListener(t, onEv as EventListener));
    return () => {
      types.forEach((t) => es.removeEventListener(t, onEv as EventListener));
      es.close();
    };
  }, [activeRunUid]);

  useEffect(() => {
    termEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [events.length]);

  const latestDiff = useMemo(
    () => detail?.artifacts.find((a) => a.kind === 'GIT_DIFF') || null,
    [detail]
  );
  const docArtifacts = useMemo(
    () => (detail?.artifacts || []).filter((a) => a.kind !== 'GIT_DIFF'),
    [detail]
  );
  const unresolvedComments = (detail?.comments || []).filter((c) => !c.resolved).length;

  const triggerRun = async (tplUid: string, isDryRun: boolean) => {
    if (!requirement || launching) return;
    setLaunching(true);
    setErrMsg(null);
    try {
      await onStartRun(requirement.uid, {
        templateUid: tplUid,
        repoPath: requirement.repoPath || project?.repoPath || '',
        dryRun: isDryRun,
      });
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : '启动流水线失败');
    } finally {
      setLaunching(false);
    }
  };

  const handleDecision = async (decision: 'APPROVE' | 'REJECT') => {
    if (!activeRunUid || deciding) return;
    setDeciding(true);
    setErrMsg(null);
    try {
      await fetchAPI(`/api/v1/runs/${activeRunUid}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, comment: decisionComment.trim(), author: 'reviewer' }),
      });
      setDecisionComment('');
      await loadRunDetail(activeRunUid);
      onDataChanged();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : '审批操作失败');
    } finally {
      setDeciding(false);
    }
  };

  const handleAddComment = async (payload: {
    artifactUid: string;
    filePath: string;
    lineNumber: number;
    side: 'NEW' | 'OLD';
    body: string;
  }) => {
    if (!activeRunUid) return;
    await fetchAPI(`/api/v1/runs/${activeRunUid}/comments`, {
      method: 'POST',
      body: JSON.stringify({ ...payload, author: 'reviewer' }),
    });
    await loadRunDetail(activeRunUid);
  };

  const handleToggleResolve = async (commentUid: string) => {
    if (!activeRunUid) return;
    await fetchAPI(`/api/v1/runs/${activeRunUid}/comments/${commentUid}/resolve`, {
      method: 'POST',
      body: '{}',
    });
    await loadRunDetail(activeRunUid);
  };

  const handleRefreshDiff = async () => {
    if (!activeRunUid) return;
    await fetchAPI(`/api/v1/runs/${activeRunUid}/diff/refresh`, { method: 'POST', body: '{}' });
    await loadRunDetail(activeRunUid);
  };

  if (!requirement) {
    return (
      <div className="empty-state" style={{ flex: 1 }}>
        <FolderGit2 size={28} />
        <strong style={{ color: 'var(--text)' }}>在左侧选择一个项目 Worktree / 需求会话</strong>
        <span className="muted">
          每个需求自动隔离在独立 Git Worktree 分支中执行，左侧实时流式观察 Agent 终端，右侧逐行批注 Diff 审批。
        </span>
      </div>
    );
  }

  const activeTemplateObj = detail?.template || templates.find((t) => t.uid === selectedTpl) || templates[0];

  return (
    <div className="page-shell">
      {/* Top Session Bar */}
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <span className="pill mono">{requirement.code}</span>
          <h2 className="ws-title" title={requirement.title}>
            {requirement.title}
          </h2>
          <span className={`pill ${requirement.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>
            {requirement.scope === 'TEAM' ? '团队' : '个人'}
          </span>
          {detail?.run.branchName && (
            <span className="pill is-cyan mono">
              <GitBranch size={11} /> {detail.run.branchName}
            </span>
          )}
          <span
            className={`pill ${
              requirement.status === 'DONE'
                ? 'is-green'
                : requirement.status === 'WAITING_REVIEW'
                ? 'is-amber'
                : requirement.status === 'RUNNING'
                ? 'is-blue'
                : requirement.status === 'FAILED'
                ? 'is-red'
                : ''
            }`}
          >
            {requirement.status === 'RUNNING' && <Loader2 size={11} className="spin" />}
            {requirement.status}
          </span>
        </div>

        <div className="ws-topbar-right">
          {canWrite && (
            <>
              <select
                className="select"
                style={{ padding: '4px 8px', fontSize: 11.5, maxWidth: 220 }}
                value={selectedTpl}
                onChange={(e) => setSelectedTpl(e.target.value)}
                aria-label="选择状态机模板"
              >
                {templates.map((t) => (
                  <option key={t.uid} value={t.uid}>
                    {t.name}
                  </option>
                ))}
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
                沙箱演练
              </label>
              <button
                type="button"
                className="btn btn-ink"
                disabled={launching}
                onClick={() => triggerRun(selectedTpl, dryRun)}
              >
                {dryRun ? <Wand2 size={12} /> : <Play size={12} />}
                {launching ? '启动中...' : activeRunUid ? '重新运行' : '启动流水线'}
              </button>
              {requirement.scope === 'PERSONAL' && !requirement.promotedToUid && (
                <button type="button" className="btn" onClick={() => onPromote(requirement.uid)}>
                  <ArrowUpRight size={12} /> Promote 到团队
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Sub-bar: Layout Mode Switcher */}
      <div className="ws-subbar">
        <div className="ws-pane-tabs">
          {([
            ['split', '左右分屏（流 + Diff）', Columns2],
            ['stream', `执行终端 (${events.length})`, Terminal],
            ['diff', `Diff 审阅 (${detail?.comments.length || 0})`, GitCompare],
            ['graph', '流程图', Workflow],
            ['artifacts', `产物 (${docArtifacts.length})`, FileText],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              className={`ws-tab ${paneMode === key ? 'active' : ''}`}
              onClick={() => setPaneMode(key)}
            >
              <Icon size={13} /> {label}
            </button>
          ))}
        </div>
        <div className="muted mono" style={{ fontSize: 11 }}>
          {project ? `${project.name} (${project.baseBranch})` : '未绑定项目'}
          {detail?.run.worktreePath ? ` · ${detail.run.worktreePath}` : ''}
        </div>
      </div>

      {errMsg && (
        <div className="alert-strip" role="alert">
          <span>{errMsg}</span>
          <button type="button" className="btn btn-xs" onClick={() => setErrMsg(null)}>
            关闭
          </button>
        </div>
      )}

      {/* Human Gate Approval Banner */}
      {detail?.run.status === 'WAITING_APPROVAL' && canWrite && (
        <div className="gate-banner">
          <div className="gate-banner-row" style={{ justifyContent: 'space-between' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--amber)', fontWeight: 600 }}>
              <GitCompare size={14} /> 人工 Diff 审批门禁就绪（未解决行内批注：{unresolvedComments} 条）
            </span>
            <span className="muted">点击 Diff 任意行号即可添加行内批注，打回后自动注入 AI 编码阶段定向修复</span>
          </div>
          <div className="gate-banner-row">
            <input
              className="input"
              style={{ flex: 1, minWidth: 200 }}
              value={decisionComment}
              onChange={(e) => setDecisionComment(e.target.value)}
              placeholder="可选：填写审批备注或打回修复总体意见..."
            />
            <button type="button" className="btn btn-danger" disabled={deciding} onClick={() => handleDecision('REJECT')}>
              <RotateCcw size={12} /> 打回 AI 重做{unresolvedComments > 0 ? `（附 ${unresolvedComments} 条批注）` : ''}
            </button>
            <button type="button" className="btn btn-ok" disabled={deciding} onClick={() => handleDecision('APPROVE')}>
              <CheckCircle2 size={12} /> 审批通过
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      {!activeRunUid ? (
        <div className="page-scroll">
          <div className="panel-box">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <strong>需求上下文</strong>
              <span className="pill">{requirement.sourceType}</span>
            </div>
            <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
              {requirement.description || '暂无详细描述。直接点击右上角「启动流水线」即可拉起独立 Git Worktree 沙箱并观察实时流式执行与 Diff 审阅。'}
            </p>
            {project && (
              <div className="muted" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                <span>所属项目：{project.name}</span>
                <span className="mono">base: {project.baseBranch}</span>
                <span className="mono">merge: {project.mergeStrategy}</span>
                {project.repoPath && <span className="mono">repo: {project.repoPath}</span>}
              </div>
            )}
          </div>

          {activeTemplateObj && (
            <div className="panel-box">
              <strong>预设流水线拓扑预览 — {activeTemplateObj.name}</strong>
              <PipelineFlowGraph graphJson={activeTemplateObj.graphJson} />
            </div>
          )}
        </div>
      ) : paneMode === 'graph' ? (
        <div className="page-scroll">
          <div className="panel-box">
            <strong>实时流水线执行图 — {detail?.template.name}</strong>
            <PipelineFlowGraph graphJson={detail?.template.graphJson || '{"nodes":[]}'} stages={detail?.stages || []} />
          </div>
        </div>
      ) : paneMode === 'artifacts' ? (
        <div className="page-scroll">
          {docArtifacts.length === 0 ? (
            <div className="empty-state">暂无阶段文档产物</div>
          ) : (
            docArtifacts.map((art) => (
              <div key={art.uid} className="panel-box">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="pill is-blue">{art.kind}</span>
                  <strong>{art.title}</strong>
                </div>
                <pre className="artifact-pre">{art.content}</pre>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className={`ws-split ${paneMode === 'split' ? '' : 'is-single'}`}>
          {(paneMode === 'split' || paneMode === 'stream') && (
            <div className="ws-pane">
              <div className="ws-pane-head">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Terminal size={13} /> Agent 实时执行流 (SSE)
                </span>
                <span className="mono muted">{detail?.run.uid}</span>
              </div>

              {detail && detail.stages.length > 0 && (
                <div className="stage-strip">
                  {detail.stages.map((st) => (
                    <div key={st.uid} className={`stage-pill is-${st.status.toLowerCase()}`}>
                      <span
                        className={`dot ${
                          st.status === 'RUNNING'
                            ? 'is-running'
                            : st.status === 'WAITING_APPROVAL'
                            ? 'is-waiting'
                            : st.status === 'COMPLETED'
                            ? 'is-done'
                            : st.status === 'FAILED' || st.status === 'REJECTED'
                            ? 'is-failed'
                            : ''
                        }`}
                      />
                      <span>
                        {st.nodeName} <span className="mono muted">#{st.attempt}</span>
                      </span>
                      {st.durationMs > 0 && <span className="mono muted">{st.durationMs}ms</span>}
                    </div>
                  ))}
                </div>
              )}

              <div className="terminal-canvas">
                {events.length === 0 ? (
                  <span className="muted">等待 SSE 实时事件流入...</span>
                ) : (
                  events.map((ev) => (
                    <div key={ev.seq} className={`term-line is-${ev.type}`}>
                      <span className="term-tag">{ev.type}</span>
                      {ev.nodeKey && <span className="muted">[{ev.nodeKey}]</span>}
                      <span>{ev.content || (ev.meta ? JSON.stringify(ev.meta) : '')}</span>
                    </div>
                  ))
                )}
                <div ref={termEndRef} />
              </div>
            </div>
          )}

          {(paneMode === 'split' || paneMode === 'diff') && (
            <div className="ws-pane">
              <div className="ws-pane-head">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <GitCompare size={13} /> Annotate AI Diff 审阅
                </span>
                <span className="mono muted">{detail?.comments.length || 0} 条批注</span>
              </div>
              <div className="ws-pane-scroll">
                <DiffViewer
                  diffArtifact={latestDiff}
                  comments={detail?.comments || []}
                  branchName={detail?.run.branchName}
                  canRefresh={Boolean(detail?.run.worktreePath)}
                  onRefreshDiff={handleRefreshDiff}
                  onAddComment={handleAddComment}
                  onToggleResolve={handleToggleResolve}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
