import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  FolderGit2,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  Sparkles,
  Wand2,
  Workflow,
  X,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, Project, Requirement, WorkflowRun, WorkflowTemplate } from '../types';
import { parseTemplateGraph, resolveBotForNode } from '../utils/workflow';

interface LaunchGroupModalProps {
  open: boolean;
  defaultProjectUid?: string;
  projectLocked?: boolean;
  projects: Project[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  onClose: () => void;
  onLaunched: (req: Requirement, run?: WorkflowRun | null) => void;
}

interface StoredLaunchPrefs {
  runMode?: 'PIPELINE' | 'AUTONOMOUS';
  templateUid?: string;
  refereeBotUid?: string;
  memberBotUids?: string[];
  maxTurns?: number;
  refineBotUid?: string;
}

interface RefineRequirementResp {
  title: string;
  description: string;
  botUid: string;
  botName: string;
  model?: string;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
}

const LAUNCH_PREFS_KEY = 'flowdeck.launchPrefs.v1';

function loadLaunchPrefs(): StoredLaunchPrefs {
  try {
    const raw = localStorage.getItem(LAUNCH_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredLaunchPrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLaunchPrefs(patch: StoredLaunchPrefs) {
  try {
    const cur = loadLaunchPrefs();
    localStorage.setItem(LAUNCH_PREFS_KEY, JSON.stringify({ ...cur, ...patch }));
  } catch {
    // ignore storage errors
  }
}

export function LaunchGroupModal({
  open,
  defaultProjectUid,
  projectLocked = false,
  projects,
  templates,
  bots,
  onClose,
  onLaunched,
}: LaunchGroupModalProps) {
  const [projectUid, setProjectUid] = useState(defaultProjectUid || projects[0]?.uid || '');
  const [runMode, setRunMode] = useState<'PIPELINE' | 'AUTONOMOUS'>(() => {
    const saved = loadLaunchPrefs().runMode;
    return saved === 'AUTONOMOUS' ? 'AUTONOMOUS' : 'PIPELINE';
  });
  const [templateUid, setTemplateUid] = useState(() => loadLaunchPrefs().templateUid || templates[0]?.uid || '');
  const [refereeBotUid, setRefereeBotUid] = useState(() => loadLaunchPrefs().refereeBotUid || '');
  const [memberBotUids, setMemberBotUids] = useState<string[]>(() => loadLaunchPrefs().memberBotUids || []);
  const [maxTurns, setMaxTurns] = useState<number>(() => loadLaunchPrefs().maxTurns || 8);
  const [collabExpanded, setCollabExpanded] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Read-only AI Requirement Refiner state
  const [refineBotUid, setRefineBotUid] = useState(() => loadLaunchPrefs().refineBotUid || '');
  const [refining, setRefining] = useState(false);
  const [refineSnapshot, setRefineSnapshot] = useState<{ title: string; description: string } | null>(null);
  const [refineMeta, setRefineMeta] = useState<{ botName: string; durationMs: number } | null>(null);
  const refineAbortRef = useRef<AbortController | null>(null);
  const openSessionRef = useRef(0);

  const enabledBots = useMemo(() => bots.filter((b) => b.enabled !== false), [bots]);
  const sortedRefineBots = useMemo(() => {
    // Local CLI bots can read the repository directly, so sort them first.
    return [...enabledBots].sort((a, b) => {
      const aCli = a.executorKind === 'local_cli' ? 0 : 1;
      const bCli = b.executorKind === 'local_cli' ? 0 : 1;
      return aCli - bCli;
    });
  }, [enabledBots]);

  // Reset form fields strictly on open/close transitions (never on background data refreshes)
  useEffect(() => {
    openSessionRef.current += 1;
    refineAbortRef.current?.abort();
    refineAbortRef.current = null;
    setRefining(false);
    setTitle('');
    setDescription('');
    setRefineMeta(null);
    setRefineSnapshot(null);
    setErr(null);
    setCollabExpanded(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prefs = loadLaunchPrefs();
    setProjectUid(defaultProjectUid || projects[0]?.uid || '');
    setTemplateUid((prev) => {
      const candidate = prev || prefs.templateUid || '';
      return candidate && templates.some((t) => t.uid === candidate) ? candidate : templates[0]?.uid || '';
    });
    if (enabledBots.length > 0) {
      setRefereeBotUid((prev) => {
        const candidate = prev || prefs.refereeBotUid || '';
        return candidate && enabledBots.some((b) => b.uid === candidate) ? candidate : enabledBots[0].uid;
      });
      setMemberBotUids((prev) => {
        const source = prev.length > 0 ? prev : prefs.memberBotUids || [];
        const valid = source.filter((id) => enabledBots.some((b) => b.uid === id));
        if (valid.length > 0) return valid;
        const localCli = enabledBots.filter((b) => b.executorKind === 'local_cli');
        if (localCli.length >= 2) return localCli.slice(0, 3).map((b) => b.uid);
        return enabledBots.slice(0, Math.min(3, enabledBots.length)).map((b) => b.uid);
      });
      setRefineBotUid((prev) => {
        const candidate = prev || prefs.refineBotUid || '';
        if (candidate && enabledBots.some((b) => b.uid === candidate)) return candidate;
        return sortedRefineBots[0]?.uid || enabledBots[0].uid;
      });
    }
  }, [open, defaultProjectUid, projects, templates, enabledBots, sortedRefineBots]);

  useEffect(() => {
    if (!open) return;
    saveLaunchPrefs({ runMode, templateUid, refereeBotUid, memberBotUids, maxTurns, refineBotUid });
  }, [open, runMode, templateUid, refereeBotUid, memberBotUids, maxTurns, refineBotUid]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.uid === projectUid) || null,
    [projects, projectUid],
  );

  const primaryRepoPath = useMemo(
    () =>
      selectedProject?.repositories?.find((r) => r.primaryRepo)?.repoPath ||
      selectedProject?.repositories?.[0]?.repoPath ||
      selectedProject?.repoPath ||
      '',
    [selectedProject],
  );

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.uid === templateUid) || templates[0] || null,
    [templates, templateUid],
  );

  const templateNodes = useMemo(
    () => parseTemplateGraph(selectedTemplate?.graphJson),
    [selectedTemplate],
  );

  const selectedRefereeBot = useMemo(
    () => enabledBots.find((b) => b.uid === refereeBotUid) || enabledBots[0] || null,
    [enabledBots, refereeBotUid],
  );

  const selectedRefineBot = useMemo(
    () => sortedRefineBots.find((b) => b.uid === refineBotUid) || sortedRefineBots[0] || null,
    [sortedRefineBots, refineBotUid],
  );

  if (!open) return null;

  const handleClose = () => {
    openSessionRef.current += 1;
    refineAbortRef.current?.abort();
    refineAbortRef.current = null;
    setRefining(false);
    setTitle('');
    setDescription('');
    setRefineMeta(null);
    setRefineSnapshot(null);
    setErr(null);
    onClose();
  };

  const handleRefine = async (useOriginalSource = false) => {
    const srcTitle = useOriginalSource && refineSnapshot ? refineSnapshot.title : title;
    const srcDesc = useOriginalSource && refineSnapshot ? refineSnapshot.description : description;
    if (!srcTitle.trim() && !srcDesc.trim()) {
      setErr('请先在标题或描述中输入一句话想法，再点击 AI 读仓完善');
      return;
    }
    if (!selectedRefineBot) {
      setErr('当前没有可用的 Bot，请先前往「我的 BOTS」启用一个本机或 API 机器人');
      return;
    }
    if (refining) return;

    const snapshot = refineSnapshot || { title, description };
    setRefineSnapshot(snapshot);
    setRefineMeta(null);
    setErr(null);
    setRefining(true);

    const ctrl = new AbortController();
    refineAbortRef.current = ctrl;
    const reqSession = openSessionRef.current;

    try {
      const res = await fetchAPI<RefineRequirementResp>('/api/v1/requirements/refine', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({
          projectUid,
          botUid: selectedRefineBot.uid,
          title: srcTitle.trim(),
          description: srcDesc.trim(),
        }),
      });
      if (ctrl.signal.aborted || reqSession !== openSessionRef.current) {
        return;
      }
      if (res.title?.trim()) {
        setTitle(res.title.trim());
      }
      if (res.description?.trim()) {
        setDescription(res.description.trim());
      }
      setRefineMeta({
        botName: res.botName || selectedRefineBot.name,
        durationMs: res.durationMs || 0,
      });
    } catch (e2) {
      if (ctrl.signal.aborted || reqSession !== openSessionRef.current) {
        return;
      }
      setErr(e2 instanceof Error ? e2.message : 'AI 读仓完善失败');
    } finally {
      if (refineAbortRef.current === ctrl) {
        refineAbortRef.current = null;
      }
      if (reqSession === openSessionRef.current) {
        setRefining(false);
      }
    }
  };

  const handleCancelRefine = () => {
    refineAbortRef.current?.abort();
    refineAbortRef.current = null;
    setRefining(false);
  };

  const handleRestoreOriginal = () => {
    if (!refineSnapshot) return;
    setTitle(refineSnapshot.title);
    setDescription(refineSnapshot.description);
    setRefineMeta(null);
    setRefineSnapshot(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (refining || submitting) return;
    if (!title.trim() && !description.trim()) {
      setErr('请填写需求标题或需求描述');
      return;
    }
    if (runMode === 'AUTONOMOUS') {
      if (!refereeBotUid) {
        setCollabExpanded(true);
        setErr('请选择 1 位裁判 Bot 负责调度与裁决');
        return;
      }
      if (memberBotUids.length === 0) {
        setCollabExpanded(true);
        setErr('请至少选择 1 位参与干活的群成员 Bot');
        return;
      }
    }
    setSubmitting(true);
    setErr(null);
    try {
      const finalTitle = title.trim() || description.trim().split('\n')[0].slice(0, 40);
      const res = await fetchAPI<{ requirement: Requirement; run?: WorkflowRun | null }>(
        '/api/v1/requirements/launch-group',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: 'PERSONAL',
            projectUid,
            title: finalTitle,
            description: description.trim(),
            priority: 'MEDIUM',
            repoPath: primaryRepoPath,
            runMode,
            templateUid: runMode === 'PIPELINE' ? selectedTemplate?.uid || '' : '',
            refereeBotUid: runMode === 'AUTONOMOUS' ? refereeBotUid : undefined,
            memberBotUids: runMode === 'AUTONOMOUS' ? memberBotUids : undefined,
            maxTurns: runMode === 'AUTONOMOUS' ? maxTurns : undefined,
            autoStart: true,
            dryRun: false,
          }),
        },
      );
      setTitle('');
      setDescription('');
      setRefineMeta(null);
      setRefineSnapshot(null);
      onLaunched(res.requirement, res.run);
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '创建需求失败');
    } finally {
      setSubmitting(false);
    }
  };

  const onFieldKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      void handleRefine(false);
    }
  };

  const collabSummaryText =
    runMode === 'PIPELINE'
      ? `流程模版 · ${selectedTemplate?.name || '默认流程'}${templateNodes.length > 0 ? `（${templateNodes.length} 阶段）` : ''}`
      : `裁判自治群 · 裁判 ${selectedRefereeBot?.name || '未选'} + ${memberBotUids.length} 位成员`;

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal-sheet launch-modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Sparkles size={15} color="var(--accent)" />
            <strong>创建需求</strong>
            {projectLocked && selectedProject && (
              <span className="launch-ctx-pill" title={primaryRepoPath || selectedProject.name}>
                <FolderGit2 size={11} />
                <span>{selectedProject.name}</span>
                {selectedProject.baseBranch && (
                  <span className="launch-ctx-branch mono">
                    <GitBranch size={10} /> {selectedProject.baseBranch}
                  </span>
                )}
              </span>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={handleClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <form className="dialog-body" onSubmit={handleSubmit}>
          {err && <div className="alert-strip">{err}</div>}

          {/* Only show project selector when opened from a global entry (e.g. Overview / Cmd+K) */}
          {!projectLocked && (
            <label className="field">
              <span>所属项目</span>
              <select className="select" value={projectUid} onChange={(e) => setProjectUid(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="field">
            <span>需求标题</span>
            <input
              className="input"
              placeholder="简短概括目标（也可先只填下方描述，让 AI 读仓自动提炼标题）"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={onFieldKeyDown}
              disabled={refining}
              autoFocus
            />
          </label>

          <div className="field">
            <div className="launch-desc-head">
              <span>需求描述</span>
              <div className="launch-refine-controls">
                {sortedRefineBots.length > 0 && (
                  <select
                    className="select launch-refine-bot-select"
                    value={selectedRefineBot?.uid || ''}
                    onChange={(e) => setRefineBotUid(e.target.value)}
                    disabled={refining}
                    title="选择用于只读分析代码并完善需求的 Agent（优先推荐本机 CLI）"
                  >
                    {sortedRefineBots.map((b) => (
                      <option key={b.uid} value={b.uid}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="btn btn-xs launch-refine-btn"
                  disabled={refining || submitting || (!title.trim() && !description.trim()) || !selectedRefineBot}
                  onClick={() => void handleRefine(false)}
                  title="让 Agent 以只读方式扫描项目代码，将一句话想法自动补全为带文件路径与验收标准的详细需求 (⌘⇧E)"
                >
                  {refining ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
                  <span>{refining ? '读仓分析中...' : 'AI 读仓完善'}</span>
                </button>
              </div>
            </div>

            <textarea
              className="textarea launch-desc-textarea"
              rows={6}
              placeholder="输入一句话想法或详细说明，点击右上角「AI 读仓完善」(⌘⇧E) 自动结合项目源码补齐改造点与验收标准..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={onFieldKeyDown}
              disabled={refining}
            />

            {refining && (
              <div className="launch-refine-status">
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <Loader2 size={12} className="spin" color="var(--accent)" />
                  <span>
                    正在使用 <strong>{selectedRefineBot?.name}</strong> 只读检索项目代码并梳理需求...
                  </span>
                </div>
                <button type="button" className="btn btn-xs" onClick={handleCancelRefine}>
                  取消
                </button>
              </div>
            )}

            {!refining && refineMeta && (
              <div className="launch-refine-done">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <Sparkles size={12} color="var(--accent)" />
                  <span>
                    已由 <strong>{refineMeta.botName}</strong> 结合项目代码完善
                    {refineMeta.durationMs > 0 ? `（${(refineMeta.durationMs / 1000).toFixed(1)}s）` : ''}，可直接微调
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {refineSnapshot && (
                    <button type="button" className="btn btn-xs" onClick={handleRestoreOriginal}>
                      <RotateCcw size={11} /> 还原原文
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => void handleRefine(true)}
                    title="基于原始输入重新生成"
                  >
                    <RefreshCw size={11} /> 重试
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Collapsible 1-line Collaboration Mode Summary (remembers last selection) */}
          <div className="launch-collab-bar">
            <button
              type="button"
              className="launch-collab-summary"
              onClick={() => setCollabExpanded((v) => !v)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                {runMode === 'AUTONOMOUS' ? (
                  <Scale size={13} color="var(--violet)" style={{ flexShrink: 0 }} />
                ) : (
                  <Workflow size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
                )}
                <span className="muted" style={{ flexShrink: 0 }}>协作方式</span>
                <strong className="launch-collab-summary-text">{collabSummaryText}</strong>
              </div>
              <span className="launch-collab-toggle-label">
                {collabExpanded ? '收起' : '切换'}
                {collabExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </span>
            </button>

            {collabExpanded && (
              <div className="launch-collab-panel">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span className="muted" style={{ fontSize: 11.5 }}>选择多 Agent 协作模式（自动记住本次设置）</span>
                  <div className="usage-window-tabs">
                    <button
                      type="button"
                      className={`usage-window-tab ${runMode === 'PIPELINE' ? 'active' : ''}`}
                      onClick={() => setRunMode('PIPELINE')}
                    >
                      <Workflow size={11} /> 流程模版
                    </button>
                    <button
                      type="button"
                      className={`usage-window-tab ${runMode === 'AUTONOMOUS' ? 'active' : ''}`}
                      onClick={() => setRunMode('AUTONOMOUS')}
                    >
                      <Scale size={11} /> 裁判自治群
                    </button>
                  </div>
                </div>

                {runMode === 'PIPELINE' ? (
                  <>
                    <label className="field">
                      <select
                        className="select"
                        value={templateUid}
                        onChange={(e) => setTemplateUid(e.target.value)}
                      >
                        {templates.map((t) => (
                          <option key={t.uid} value={t.uid}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    {templateNodes.length > 0 && (
                      <div className="launch-flow-preview">
                        {templateNodes.map((node, idx) => {
                          const boundBot = node.type === 'ai' ? resolveBotForNode(node, bots) : null;
                          return (
                            <React.Fragment key={node.key}>
                              <div className={`launch-flow-step is-${node.type}`}>
                                <span className="launch-step-num">{idx + 1}</span>
                                <div style={{ minWidth: 0 }}>
                                  <div className="launch-step-name">{node.name}</div>
                                  <div className="launch-step-sub">
                                    {node.type === 'ai' ? (
                                      <>
                                        <Bot size={10} /> {boundBot?.name || node.role || 'AI'}
                                      </>
                                    ) : node.type === 'human_gate' ? (
                                      <>
                                        <ShieldCheck size={10} /> 人工确认
                                      </>
                                    ) : node.type === 'parallel' ? (
                                      <span>并行 {node.branches?.length || 0} 分支</span>
                                    ) : (
                                      <span>自动门禁</span>
                                    )}
                                  </div>
                                </div>
                              </div>
                              {idx < templateNodes.length - 1 && (
                                <ArrowRight size={12} className="muted" style={{ flexShrink: 0 }} />
                              )}
                            </React.Fragment>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className="field-row">
                      <label className="field" style={{ flex: 1.4 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Scale size={11} /> 裁判 Bot（动态派单与裁决）
                        </span>
                        <select
                          className="select"
                          value={refereeBotUid}
                          onChange={(e) => setRefereeBotUid(e.target.value)}
                        >
                          {enabledBots.map((b) => (
                            <option key={b.uid} value={b.uid}>
                              {b.name} ({b.provider || b.executorKind})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field" style={{ flex: 0.65 }}>
                        <span>最大轮次</span>
                        <select
                          className="select mono"
                          value={maxTurns}
                          onChange={(e) => setMaxTurns(Number(e.target.value))}
                        >
                          {[4, 6, 8, 12, 16, 20].map((n) => (
                            <option key={n} value={n}>
                              {n} 轮
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="field">
                      <span>群成员 Bot（已选 {memberBotUids.length} 位）</span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {enabledBots.map((b) => {
                          const on = memberBotUids.includes(b.uid);
                          return (
                            <button
                              key={b.uid}
                              type="button"
                              className={`equip-chip ${on ? 'active' : ''}`}
                              onClick={() =>
                                setMemberBotUids((prev) =>
                                  prev.includes(b.uid) ? prev.filter((x) => x !== b.uid) : [...prev, b.uid],
                                )
                              }
                            >
                              {on ? <Check size={11} /> : <Bot size={11} />}
                              <span>{b.name}</span>
                              <span className="muted mono" style={{ fontSize: 10 }}>
                                {b.provider}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={handleClose} disabled={submitting}>
              取消
            </button>
            <button
              type="submit"
              className="btn btn-ink"
              disabled={submitting || refining || (!title.trim() && !description.trim())}
            >
              {submitting ? (
                <Loader2 size={12} className="spin" />
              ) : runMode === 'AUTONOMOUS' ? (
                <Scale size={12} />
              ) : (
                <Play size={12} />
              )}
              {submitting
                ? '正在启动...'
                : runMode === 'AUTONOMOUS'
                  ? '创建并开启裁判自治'
                  : '创建并启动'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
