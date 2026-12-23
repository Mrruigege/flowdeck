import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bot, Check, FolderGit2, GitBranch, Play, Scale, ShieldCheck, Sparkles, Workflow, X } from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, Project, Requirement, WorkflowRun, WorkflowTemplate } from '../types';
import { parseTemplateGraph, resolveBotForNode } from '../utils/workflow';

interface LaunchGroupModalProps {
  open: boolean;
  defaultProjectUid?: string;
  projects: Project[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  onClose: () => void;
  onLaunched: (req: Requirement, run?: WorkflowRun | null) => void;
}

export function LaunchGroupModal({
  open,
  defaultProjectUid,
  projects,
  templates,
  bots,
  onClose,
  onLaunched,
}: LaunchGroupModalProps) {
  const [projectUid, setProjectUid] = useState(defaultProjectUid || projects[0]?.uid || '');
  const [runMode, setRunMode] = useState<'PIPELINE' | 'AUTONOMOUS'>('PIPELINE');
  const [templateUid, setTemplateUid] = useState(templates[0]?.uid || '');
  const [refereeBotUid, setRefereeBotUid] = useState('');
  const [memberBotUids, setMemberBotUids] = useState<string[]>([]);
  const [maxTurns, setMaxTurns] = useState<number>(8);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'HIGH' | 'MEDIUM' | 'LOW'>('MEDIUM');
  const [submitting, setSubmitting] = useState<'run' | 'draft' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const enabledBots = useMemo(() => bots.filter((b) => b.enabled !== false), [bots]);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setProjectUid(defaultProjectUid || projects[0]?.uid || '');
    setTemplateUid((prev) => (prev && templates.some((t) => t.uid === prev) ? prev : templates[0]?.uid || ''));
    if (enabledBots.length > 0) {
      setRefereeBotUid((prev) => (prev && enabledBots.some((b) => b.uid === prev) ? prev : enabledBots[0].uid));
      setMemberBotUids((prev) => {
        const valid = prev.filter((id) => enabledBots.some((b) => b.uid === id));
        if (valid.length > 0) return valid;
        const localCli = enabledBots.filter((b) => b.executorKind === 'local_cli');
        if (localCli.length >= 2) return localCli.slice(0, 3).map((b) => b.uid);
        return enabledBots.slice(0, Math.min(3, enabledBots.length)).map((b) => b.uid);
      });
    }
  }, [open, defaultProjectUid, projects, templates, enabledBots]);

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

  if (!open) return null;

  const submitLaunch = async (autoStart: boolean) => {
    if (!title.trim() && !description.trim()) {
      setErr('请填写需求标题或需求描述');
      return;
    }
    if (autoStart && runMode === 'AUTONOMOUS') {
      if (!refereeBotUid) {
        setErr('请选择 1 位裁判 Bot 负责调度与裁决');
        return;
      }
      if (memberBotUids.length === 0) {
        setErr('请至少选择 1 位参与干活的群成员 Bot');
        return;
      }
    }
    if (submitting) return;
    setSubmitting(autoStart ? 'run' : 'draft');
    setErr(null);
    try {
      const res = await fetchAPI<{ requirement: Requirement; run?: WorkflowRun | null }>(
        '/api/v1/requirements/launch-group',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: 'PERSONAL',
            projectUid,
            title: title.trim(),
            description: description.trim(),
            priority,
            repoPath: primaryRepoPath,
            runMode,
            templateUid: runMode === 'PIPELINE' ? selectedTemplate?.uid || '' : '',
            refereeBotUid: runMode === 'AUTONOMOUS' ? refereeBotUid : undefined,
            memberBotUids: runMode === 'AUTONOMOUS' ? memberBotUids : undefined,
            maxTurns: runMode === 'AUTONOMOUS' ? maxTurns : undefined,
            autoStart,
            dryRun: false,
          }),
        },
      );
      setTitle('');
      setDescription('');
      onLaunched(res.requirement, res.run);
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '创建需求失败');
    } finally {
      setSubmitting(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitLaunch(true);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={15} />
            <strong>新建需求</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <form className="dialog-body" onSubmit={handleSubmit}>
          {err && <div className="alert-strip">{err}</div>}

          <div className="field-row">
            <label className="field">
              <span>所属项目</span>
              <select className="select" value={projectUid} onChange={(e) => setProjectUid(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.name} ({p.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="field" style={{ flex: 0.55 }}>
              <span>优先级</span>
              <select
                className="select"
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'HIGH' | 'MEDIUM' | 'LOW')}
              >
                <option value="HIGH">高</option>
                <option value="MEDIUM">中</option>
                <option value="LOW">低</option>
              </select>
            </label>
          </div>

          {primaryRepoPath && (
            <div className="launch-repo-badge">
              <FolderGit2 size={12} />
              <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {primaryRepoPath}
              </span>
              {selectedProject?.baseBranch && (
                <span className="pill mono" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                  <GitBranch size={10} /> {selectedProject.baseBranch}
                </span>
              )}
            </div>
          )}

          <label className="field">
            <span>需求标题</span>
            <input
              className="input"
              placeholder="例如：新增用户欢迎语接口并补充单元测试"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              autoFocus
            />
          </label>

          <label className="field">
            <span>需求描述（将直接发给流程中的 Bot 执行）</span>
            <textarea
              className="textarea"
              rows={3}
              placeholder="写清目标接口、验收条件、边界情况或希望改动的模块..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          {/* Dual Mode Switcher: Fixed Pipeline Template vs Referee-Driven Autonomous Group */}
          <div className="launch-template-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>协作方式</span>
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
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Workflow size={12} /> 流程模版（按模版内置节点与 Bot 依次执行）
                  </span>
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
                          {idx < templateNodes.length - 1 && <ArrowRight size={12} className="muted" style={{ flexShrink: 0 }} />}
                        </React.Fragment>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                  无需预设步骤：由<strong>裁判 Bot</strong> 根据代码改动与审查结果动态派单、打回返工，完成后进入人工确认卡点。
                </div>
                <div className="field-row">
                  <label className="field" style={{ flex: 1.4 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Scale size={11} /> 裁判 Bot（只裁决派单，不直接改代码）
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
                        <option key={n} value={n}>{n} 轮</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="field">
                  <span>群成员 Bot（已选 {memberBotUids.length} 位，裁判将按特长自动分派）</span>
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
                          <span className="muted mono" style={{ fontSize: 10 }}>{b.provider}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={onClose} disabled={submitting !== null}>
              取消
            </button>
            <button
              type="button"
              className="btn"
              disabled={submitting !== null}
              onClick={() => submitLaunch(false)}
            >
              {submitting === 'draft' ? '创建中...' : '仅建群暂不运行'}
            </button>
            <button type="submit" className="btn btn-ink" disabled={submitting !== null}>
              {runMode === 'AUTONOMOUS' ? <Scale size={12} /> : <Play size={12} />}
              {submitting === 'run'
                ? '正在启动...'
                : runMode === 'AUTONOMOUS'
                  ? '创建并开启裁判自治'
                  : '创建并启动流程'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
