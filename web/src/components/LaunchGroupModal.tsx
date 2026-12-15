import React, { useEffect, useMemo, useState } from 'react';
import { Bot, FolderGit2, Play, Sparkles, Users, Workflow, X } from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, Project, Requirement, WorkflowRun, WorkflowTemplate } from '../types';
import { executorMeta, flattenAINodes, parseTemplateGraph, resolveBotForNode } from '../utils/workflow';

interface LaunchGroupModalProps {
  open: boolean;
  activeScope?: 'PERSONAL' | 'TEAM';
  defaultProjectUid?: string;
  projects: Project[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  onClose: () => void;
  onLaunched: (req: Requirement, run?: WorkflowRun | null) => void;
}

export function LaunchGroupModal({
  open,
  activeScope = 'TEAM',
  defaultProjectUid,
  projects,
  templates,
  bots,
  onClose,
  onLaunched,
}: LaunchGroupModalProps) {
  const [projectUid, setProjectUid] = useState(defaultProjectUid || projects[0]?.uid || '');
  const [templateUid, setTemplateUid] = useState(templates[0]?.uid || '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'HIGH' | 'MEDIUM' | 'LOW'>('MEDIUM');
  const [repoPath, setRepoPath] = useState('');
  const [dryRun, setDryRun] = useState(true);
  const [autoStart, setAutoStart] = useState(true);
  const [nodeOverrides, setNodeOverrides] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setProjectUid(defaultProjectUid || projects[0]?.uid || '');
    setTemplateUid((prev) => (prev && templates.some((t) => t.uid === prev) ? prev : templates[0]?.uid || ''));
    setNodeOverrides({});
  }, [open, defaultProjectUid, projects, templates]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.uid === projectUid) || null,
    [projects, projectUid],
  );

  useEffect(() => {
    if (!open) return;
    const primaryRepo =
      selectedProject?.repositories?.find((r) => r.primaryRepo)?.repoPath ||
      selectedProject?.repositories?.[0]?.repoPath ||
      selectedProject?.repoPath ||
      '';
    setRepoPath(primaryRepo);
  }, [open, selectedProject]);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.uid === templateUid) || templates[0] || null,
    [templates, templateUid],
  );

  const aiNodes = useMemo(
    () => flattenAINodes(parseTemplateGraph(selectedTemplate?.graphJson)),
    [selectedTemplate],
  );

  const uniqueGroupBots = useMemo(() => {
    const seen = new Set<string>();
    const result: BotAgent[] = [];
    for (const node of aiNodes) {
      const b = resolveBotForNode(node, bots, nodeOverrides);
      if (b && !seen.has(b.uid)) {
        seen.add(b.uid);
        result.push(b);
      }
    }
    return result;
  }, [aiNodes, bots, nodeOverrides]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() && !description.trim()) {
      setErr('请填写需求标题或需求描述');
      return;
    }
    setSubmitting(true);
    setErr(null);
    try {
      const cleanedOverrides: Record<string, string> = {};
      for (const [k, v] of Object.entries(nodeOverrides)) {
        if (v.trim()) cleanedOverrides[k] = v.trim();
      }
      const res = await fetchAPI<{ requirement: Requirement; run?: WorkflowRun | null }>(
        '/api/v1/requirements/launch-group',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: activeScope,
            projectUid,
            title: title.trim(),
            description: description.trim(),
            priority,
            repoPath: repoPath.trim(),
            templateUid: selectedTemplate?.uid || '',
            nodeBotOverrides: cleanedOverrides,
            autoStart,
            dryRun,
          }),
        },
      );
      setTitle('');
      setDescription('');
      setNodeOverrides({});
      onLaunched(res.requirement, res.run);
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '发起需求群聊失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Users size={16} />
            <strong>拉群发起需求（多 Agent 协同）</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <form className="dialog-body" onSubmit={handleSubmit}>
          {err && <div className="alert-strip">{err}</div>}

          <div className="field-row">
            <label className="field">
              <span><FolderGit2 size={12} style={{ verticalAlign: '-2px' }} /> 所属项目 (Project)</span>
              <select className="select" value={projectUid} onChange={(e) => setProjectUid(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.name} ({p.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span><Workflow size={12} style={{ verticalAlign: '-2px' }} /> 流程编排模板</span>
              <select
                className="select"
                value={templateUid}
                onChange={(e) => {
                  setTemplateUid(e.target.value);
                  setNodeOverrides({});
                }}
              >
                {templates.map((t) => (
                  <option key={t.uid} value={t.uid}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="field-row">
            <label className="field" style={{ flex: 2 }}>
              <span>需求标题</span>
              <input
                className="input"
                placeholder="例如：订单下单接口增加 Redis 滑动窗口限流与告警"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </label>
            <label className="field" style={{ flex: 0.7 }}>
              <span>优先级</span>
              <select className="select" value={priority} onChange={(e) => setPriority(e.target.value as 'HIGH' | 'MEDIUM' | 'LOW')}>
                <option value="HIGH">高 (HIGH)</option>
                <option value="MEDIUM">中 (MEDIUM)</option>
                <option value="LOW">低 (LOW)</option>
              </select>
            </label>
          </div>

          <label className="field">
            <span>需求描述（将作为建群首条消息发给群内所有 Agent）</span>
            <textarea
              className="textarea"
              rows={3}
              placeholder="描述目标接口、验收标准、需要避开的坑或部署环境..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          {/* Per-node flexible Bot mounting */}
          <div className="launch-roster-box">
            <div className="launch-roster-head">
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12.5 }}>
                  <Bot size={14} /> 群成员机器人挂载（按节点灵活调整云端 / 本地）
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  模板默认挂载以下机器人；你可以针对本次需求把任意节点替换成云端 API 或本机 CLI 机器人，不影响团队原模板。
                </div>
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {uniqueGroupBots.map((b) => {
                  const meta = executorMeta(b.executorKind);
                  return (
                    <span key={b.uid} className={`pill ${meta.cls}`}>
                      @{b.name} · {meta.short}
                    </span>
                  );
                })}
              </div>
            </div>

            {aiNodes.length === 0 ? (
              <div className="muted" style={{ fontSize: 12 }}>当前模板无 AI 执行节点</div>
            ) : (
              <div className="launch-node-list">
                {aiNodes.map((node, idx) => {
                  const effectiveBot = resolveBotForNode(node, bots, nodeOverrides);
                  const meta = executorMeta(effectiveBot?.executorKind);
                  const currentVal = nodeOverrides[node.key] ?? '';
                  return (
                    <div key={node.key} className="launch-node-row">
                      <div className="launch-node-meta">
                        <span className="pill mono">{idx + 1}</span>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 12.5 }}>{node.name}</div>
                          <div className="muted mono" style={{ fontSize: 11 }}>
                            节点: {node.key} {node.role ? `· 默认角色 ${node.role}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="launch-node-picker">
                        <span className={`pill ${meta.cls}`}>{meta.label}</span>
                        <select
                          className="select"
                          value={currentVal}
                          onChange={(e) =>
                            setNodeOverrides((prev) => ({
                              ...prev,
                              [node.key]: e.target.value,
                            }))
                          }
                        >
                          <option value="">
                            跟随模板默认（{effectiveBot ? `${effectiveBot.name} · ${meta.short}` : '自动匹配'}）
                          </option>
                          {bots.map((b) => {
                            const bm = executorMeta(b.executorKind);
                            return (
                              <option key={b.uid} value={b.uid}>
                                {b.name} [{bm.label} · {b.provider || b.roleKey}]
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="field-row" style={{ alignItems: 'center' }}>
            <label className="field">
              <span>代码仓库路径（可选，默认取 Project 主仓库）</span>
              <input
                className="input mono"
                placeholder="留空时 DryRun 会自动创建隔离沙箱仓库"
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
              />
            </label>
          </div>

          <div className="launch-options-bar">
            <label className="checkbox-inline">
              <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
              <span>建群后立即按流程模板启动接力</span>
            </label>
            <label className="checkbox-inline">
              <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
              <span>模拟运行（DryRun，无需真实 API Key 快速演练完整卡点与 Diff）</span>
            </label>
          </div>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-ink" disabled={submitting}>
              {autoStart ? <Play size={13} /> : <Sparkles size={13} />}
              {submitting ? '正在拉群并启动...' : autoStart ? '拉群并启动多 Agent 流程' : '仅建立需求群聊'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
