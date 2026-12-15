import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bot,
  Code2,
  Download,
  GitBranch,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Workflow,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, GraphNode, WorkflowTemplate } from '../types';
import { executorMeta, resolveBotForNode } from '../utils/workflow';

interface PipelinesViewProps {
  activeScope?: 'PERSONAL' | 'TEAM';
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  canWrite: boolean;
  onChanged: () => void;
  onPullFromTeam?: () => void;
  onDownloadToLocal?: (tpl: WorkflowTemplate) => Promise<void>;
}

interface Selection {
  nodeIndex: number;
  branchIndex?: number;
}

const PRESETS: Array<{ id: string; label: string; desc: string; nodes: GraphNode[] }> = [
  {
    id: 'hybrid-parallel',
    label: '混合并行交付（推荐）',
    desc: '架构分析 → Worktree 编码 → 并行单测门禁 + 跨模型审查 → 人工 Diff 审批',
    nodes: [
      { key: 'analyze', name: '需求分析与技术方案', type: 'ai', role: 'architect', artifactKind: 'TECH_PLAN' },
      { key: 'implement', name: 'Worktree 自动编码', type: 'ai', role: 'local-coder', artifactKind: 'SUMMARY', captureDiff: true },
      {
        key: 'verify',
        name: '并行质量门禁',
        type: 'parallel',
        branches: [
          { key: 'unit_test', name: '自动单测门禁', type: 'auto_gate', cmd: 'git status --short', maxRetries: 1, retryTarget: 'implement' },
          { key: 'codex_review', name: '跨模型代码审查', type: 'ai', role: 'local-codex', artifactKind: 'SUMMARY' },
        ],
      },
      { key: 'approve', name: '人工 Diff 审批', type: 'human_gate', diffReview: true, rejectTarget: 'implement' },
    ],
  },
  {
    id: 'three-stage',
    label: '标准三阶段交付',
    desc: '方案设计 → 编码实现 → 人工 Diff 审批',
    nodes: [
      { key: 'analyze', name: '需求拆解与架构设计', type: 'ai', role: 'architect', artifactKind: 'TECH_PLAN' },
      { key: 'implement', name: '代码实现', type: 'ai', role: 'local-coder', artifactKind: 'SUMMARY', captureDiff: true },
      { key: 'approve', name: '人工 Diff 审批', type: 'human_gate', diffReview: true, rejectTarget: 'implement' },
    ],
  },
  {
    id: 'hotfix',
    label: '紧急 Bug 速修',
    desc: '快速定位修复 → 回归测试门禁 → 人工确认',
    nodes: [
      { key: 'fix', name: 'Bug 定位与修复', type: 'ai', role: 'local-coder', artifactKind: 'SUMMARY', captureDiff: true },
      { key: 'regression', name: '回归单测门禁', type: 'auto_gate', cmd: 'go test ./...', maxRetries: 2, retryTarget: 'fix' },
      { key: 'approve', name: '人工上线确认', type: 'human_gate', diffReview: true, rejectTarget: 'fix' },
    ],
  },
];

function parseGraph(graphJson: string): GraphNode[] {
  try {
    const parsed = JSON.parse(graphJson) as { nodes?: GraphNode[] };
    if (Array.isArray(parsed.nodes)) {
      return parsed.nodes.map((n, i) => ({
        ...n,
        key: n.key || `stage_${i + 1}`,
        name: n.name || n.key || `阶段 ${i + 1}`,
        type: (['ai', 'auto_gate', 'human_gate', 'parallel'].includes(n.type) ? n.type : 'ai') as GraphNode['type'],
        branches: Array.isArray(n.branches)
          ? n.branches.map((b, bi) => ({
              ...b,
              key: b.key || `branch_${bi + 1}`,
              name: b.name || b.key || `分支 ${bi + 1}`,
              type: (b.type === 'auto_gate' ? 'auto_gate' : 'ai') as GraphNode['type'],
            }))
          : undefined,
      }));
    }
  } catch {
    // ignore
  }
  return [];
}

function nodeTypeLabel(type: GraphNode['type']): string {
  switch (type) {
    case 'ai':
      return 'AI 角色';
    case 'auto_gate':
      return '自动门禁';
    case 'human_gate':
      return '人工审批';
    case 'parallel':
      return '并行分支';
    default:
      return type;
  }
}

function nodeTypePill(type: GraphNode['type']): string {
  switch (type) {
    case 'ai':
      return 'is-violet';
    case 'auto_gate':
      return 'is-cyan';
    case 'human_gate':
      return 'is-amber';
    case 'parallel':
      return 'is-green';
    default:
      return '';
  }
}

function makeUniqueKey(nodes: GraphNode[], base: string): string {
  const used = new Set<string>();
  for (const n of nodes) {
    used.add(n.key);
    for (const b of n.branches || []) used.add(b.key);
  }
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

export function PipelinesView({
  activeScope = 'TEAM',
  templates,
  bots,
  canWrite,
  onChanged,
  onPullFromTeam,
  onDownloadToLocal,
}: PipelinesViewProps) {
  const [view, setView] = useState<'list' | 'editor'>('list');
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const flash = (m: string) => {
    setErr(null);
    setMsg(m);
    setTimeout(() => setMsg((cur) => (cur === m ? null : cur)), 3500);
  };

  const botNameForRole = (roleKey?: string) => {
    if (!roleKey) return '未指定角色';
    const found = bots.find((b) => b.roleKey === roleKey);
    return found ? `${found.name} (${found.executorKind})` : roleKey;
  };

  const openTemplate = (tpl: WorkflowTemplate) => {
    const parsed = parseGraph(tpl.graphJson);
    setEditingUid(tpl.uid);
    setName(tpl.name);
    setDescription(tpl.description || '');
    setNodes(parsed);
    setSelection(parsed.length > 0 ? { nodeIndex: 0 } : null);
    setErr(null);
    setMsg(null);
    setView('editor');
  };

  const openNewTemplate = (preset = PRESETS[0]) => {
    const cloned = JSON.parse(JSON.stringify(preset.nodes)) as GraphNode[];
    setEditingUid(null);
    setName(preset.label.replace('（推荐）', '') + '模板');
    setDescription(preset.desc);
    setNodes(cloned);
    setSelection({ nodeIndex: 0 });
    setErr(null);
    setMsg(null);
    setView('editor');
  };

  const applyPreset = (presetId: string) => {
    const found = PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    const cloned = JSON.parse(JSON.stringify(found.nodes)) as GraphNode[];
    setNodes(cloned);
    if (!description.trim()) setDescription(found.desc);
    setSelection({ nodeIndex: 0 });
    flash(`已套用预设拓扑：${found.label}`);
  };

  const insertNodeAt = (index: number) => {
    const defaultRole = bots[0]?.roleKey || 'local-coder';
    const newNode: GraphNode = {
      key: makeUniqueKey(nodes, 'stage'),
      name: '新 AI 执行阶段',
      type: 'ai',
      role: defaultRole,
      artifactKind: 'SUMMARY',
      captureDiff: false,
    };
    const next = [...nodes];
    next.splice(index, 0, newNode);
    setNodes(next);
    setSelection({ nodeIndex: index });
  };

  const moveNode = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= nodes.length) return;
    const next = [...nodes];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setNodes(next);
    setSelection({ nodeIndex: target });
  };

  const deleteNode = (index: number) => {
    if (nodes.length <= 1) {
      setErr('流程模板至少需要保留 1 个节点');
      return;
    }
    const next = nodes.filter((_, i) => i !== index);
    setNodes(next);
    setSelection({ nodeIndex: Math.max(0, index - 1) });
  };

  const updateSelectedNode = (patch: Partial<GraphNode>) => {
    if (!selection) return;
    setNodes((prev) =>
      prev.map((n, idx) => {
        if (idx !== selection.nodeIndex) return n;
        if (selection.branchIndex !== undefined) {
          const branches = (n.branches || []).map((b, bi) =>
            bi === selection.branchIndex ? { ...b, ...patch } : b
          );
          return { ...n, branches };
        }
        const merged = { ...n, ...patch };
        if (patch.type === 'parallel' && (!merged.branches || merged.branches.length === 0)) {
          merged.branches = [
            { key: makeUniqueKey(prev, 'gate'), name: '自动单测门禁', type: 'auto_gate', cmd: 'git status --short', maxRetries: 1, retryTarget: prev[0]?.key || 'implement' },
            { key: makeUniqueKey(prev, 'review'), name: '跨模型代码审查', type: 'ai', role: bots.find((b) => b.roleKey.includes('codex'))?.roleKey || bots[0]?.roleKey || 'local-codex', artifactKind: 'SUMMARY' },
          ];
        }
        if (patch.type && patch.type !== 'parallel') {
          delete merged.branches;
        }
        return merged;
      })
    );
  };

  const addParallelBranch = (nodeIndex: number, kind: 'ai' | 'auto_gate') => {
    setNodes((prev) =>
      prev.map((n, idx) => {
        if (idx !== nodeIndex) return n;
        const newBranch: GraphNode =
          kind === 'auto_gate'
            ? {
                key: makeUniqueKey(prev, 'gate'),
                name: '自动检查门禁',
                type: 'auto_gate',
                cmd: 'npm test',
                maxRetries: 1,
                retryTarget: prev[Math.max(0, nodeIndex - 1)]?.key || 'implement',
              }
            : {
                key: makeUniqueKey(prev, 'review'),
                name: 'AI 专项审查',
                type: 'ai',
                role: bots[0]?.roleKey || 'local-codex',
                artifactKind: 'SUMMARY',
              };
        const branches = [...(n.branches || []), newBranch];
        return { ...n, branches };
      })
    );
  };

  const deleteParallelBranch = (nodeIndex: number, branchIndex: number) => {
    setNodes((prev) =>
      prev.map((n, idx) => {
        if (idx !== nodeIndex) return n;
        const branches = (n.branches || []).filter((_, bi) => bi !== branchIndex);
        return { ...n, branches };
      })
    );
    setSelection({ nodeIndex });
  };

  const serializedGraph = useMemo(() => JSON.stringify({ nodes }, null, 2), [nodes]);

  const handleSave = async () => {
    if (!name.trim()) {
      setErr('请输入流程模板名称');
      return;
    }
    if (nodes.length === 0) {
      setErr('请至少添加一个流程节点');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      if (editingUid) {
        await fetchAPI(`/api/v1/templates/${editingUid}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            description: description.trim(),
            graphJson: serializedGraph,
          }),
        });
        flash('流程模板变更已保存');
      } else {
        const created = await fetchAPI<WorkflowTemplate>('/api/v1/templates', {
          method: 'POST',
          body: JSON.stringify({
            scope: activeScope,
            name: name.trim(),
            description: description.trim(),
            graphJson: serializedGraph,
          }),
        });
        setEditingUid(created.uid);
        flash('新流程模板已创建');
      }
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存模板失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTemplate = async (uid: string) => {
    await fetchAPI(`/api/v1/templates/${uid}`, { method: 'DELETE' });
    setView('list');
    onChanged();
    flash('已删除流程模板');
  };

  const selectedNode: GraphNode | null = useMemo(() => {
    if (!selection) return null;
    const top = nodes[selection.nodeIndex];
    if (!top) return null;
    if (selection.branchIndex !== undefined) {
      return top.branches?.[selection.branchIndex] || null;
    }
    return top;
  }, [nodes, selection]);

  const earlierNodes = useMemo(() => {
    if (!selection) return [];
    return nodes.slice(0, selection.nodeIndex).filter((n) => n.type !== 'parallel');
  }, [nodes, selection]);

  // ==================== List View (Template Catalog) ====================
  if (view === 'list') {
    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <Workflow size={15} />
            <h2 className="ws-title">流程模板中心（{templates.length}）</h2>
            <span className="muted">可视化拖拽式阶段编排，无需手写 JSON；支持串行、并行分支、自动门禁重试与人工 Diff 审批</span>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {onPullFromTeam && (
              <button type="button" className="btn" onClick={onPullFromTeam}>
                <Download size={13} /> 从团队下载模板
              </button>
            )}
            {canWrite && (
              <button type="button" className="btn btn-ink" onClick={() => openNewTemplate(PRESETS[0])}>
                <Plus size={13} /> 新建流程模板
              </button>
            )}
          </div>
        </div>

        {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
        {err && <div className="alert-strip">{err}</div>}

        <div className="page-scroll">
          <div className="catalog-grid">
            {templates.map((tpl) => {
              const parsed = parseGraph(tpl.graphJson);
              return (
                <article key={tpl.uid} className="catalog-card" onClick={() => openTemplate(tpl)}>
                  <div className="catalog-card-head">
                    <div className="catalog-icon">
                      <Workflow size={16} />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {tpl.name}
                      </div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        共 {parsed.length} 个阶段
                      </div>
                    </div>
                    <span className={`pill ${tpl.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>
                      {tpl.scope === 'TEAM' ? '团队' : '个人'}
                    </span>
                  </div>

                  <p className="catalog-desc">{tpl.description || '点击进入可视化编排画布'}</p>

                  {/* Mini Flow Preview Pills */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    {parsed.map((n, idx) => (
                      <React.Fragment key={n.key + idx}>
                        {idx > 0 && <ArrowRight size={10} className="muted" />}
                        <span className={`pill ${nodeTypePill(n.type)}`} style={{ fontSize: 10.5 }}>
                          {n.name}
                          {n.type === 'parallel' ? ` ×${(n.branches || []).length}` : ''}
                        </span>
                      </React.Fragment>
                    ))}
                  </div>

                  <div className="catalog-foot">
                    <span className="mono">{tpl.uid}</span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {onDownloadToLocal && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={async (e) => {
                            e.stopPropagation();
                            await onDownloadToLocal(tpl);
                            flash(`已下载「${tpl.name}」到本地空间，切回个人空间即可挂载本地机器人`);
                          }}
                        >
                          <Download size={11} /> 下载到本地
                        </button>
                      )}
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        {canWrite ? '可视化编排' : '查看拓扑'} <ArrowRight size={11} />
                      </span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // ==================== Visual Builder View ====================
  const isBranchSelected = selection?.branchIndex !== undefined;

  return (
    <div className="page-shell">
      <div className="ws-topbar" style={{ flexWrap: 'nowrap' }}>
        <div className="ws-topbar-left" style={{ flex: 1, minWidth: 0, flexWrap: 'nowrap' }}>
          <button type="button" className="btn" onClick={() => setView('list')}>
            <ArrowLeft size={13} /> 返回
          </button>
          <input
            className="input"
            style={{ width: 220, height: 32, fontWeight: 600 }}
            value={name}
            disabled={!canWrite}
            onChange={(e) => setName(e.target.value)}
            placeholder="流程模板名称"
          />
          <input
            className="input"
            style={{ flex: 1, minWidth: 140, height: 32 }}
            value={description}
            disabled={!canWrite}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="一句话描述适用场景..."
          />
        </div>

        <div className="ws-topbar-right" style={{ flexWrap: 'nowrap', flexShrink: 0 }}>
          {canWrite && (
            <>
              <select
                className="select"
                style={{ height: 32, width: 175, fontSize: 12 }}
                value=""
                onChange={(e) => {
                  if (e.target.value) applyPreset(e.target.value);
                }}
              >
                <option value="">套用预设模板...</option>
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {editingUid && templates.length > 1 && (
                <button type="button" className="btn btn-danger" onClick={() => handleDeleteTemplate(editingUid)}>
                  <Trash2 size={13} /> 删除
                </button>
              )}
              <button type="button" className="btn btn-ink" disabled={saving} onClick={handleSave}>
                <Save size={13} /> {saving ? '保存中...' : '保存模板'}
              </button>
            </>
          )}
        </div>
      </div>

      {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
      {err && <div className="alert-strip">{err}</div>}

      <div className="builder-split">
        {/* Left: Interactive Visual Flow Canvas */}
        <div className="builder-canvas">
          <div className="pill is-green" style={{ padding: '4px 12px', fontSize: 11.5 }}>
            ▶ 流程起点 · 自动创建隔离 Git Worktree
          </div>

          <div className="vnode-conn">
            {canWrite && (
              <button
                type="button"
                className="vnode-insert-btn"
                title="在此处插入新阶段"
                onClick={() => insertNodeAt(0)}
              >
                <Plus size={12} />
              </button>
            )}
          </div>

          {nodes.map((node, idx) => {
            const isSelected = selection?.nodeIndex === idx && selection.branchIndex === undefined;
            return (
              <React.Fragment key={node.key + idx}>
                <div
                  className={`vnode-card is-${node.type} ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelection({ nodeIndex: idx })}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                      <span className="mono muted" style={{ fontSize: 11 }}>#{idx + 1}</span>
                      {node.type === 'human_gate' ? (
                        <ShieldCheck size={14} style={{ color: 'var(--amber)' }} />
                      ) : node.type === 'auto_gate' ? (
                        <Terminal size={14} style={{ color: 'var(--cyan)' }} />
                      ) : node.type === 'parallel' ? (
                        <GitBranch size={14} style={{ color: 'var(--green)' }} />
                      ) : (
                        <Bot size={14} style={{ color: 'var(--violet)' }} />
                      )}
                      <strong style={{ fontSize: 13 }}>{node.name || node.key}</strong>
                      <span className={`pill ${nodeTypePill(node.type)}`}>{nodeTypeLabel(node.type)}</span>
                    </div>

                    {canWrite && (
                      <div style={{ display: 'flex', gap: 3 }} onClick={(e) => e.stopPropagation()}>
                        <button type="button" className="btn btn-xs" disabled={idx === 0} title="上移" onClick={() => moveNode(idx, -1)}>
                          <ArrowUp size={11} />
                        </button>
                        <button type="button" className="btn btn-xs" disabled={idx === nodes.length - 1} title="下移" onClick={() => moveNode(idx, 1)}>
                          <ArrowDown size={11} />
                        </button>
                        <button type="button" className="btn btn-xs" title="删除阶段" onClick={() => deleteNode(idx)}>
                          <Trash2 size={11} />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Summary Metadata Chips */}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }}>
                    {node.type === 'ai' && (() => {
                      const mounted = resolveBotForNode(node, bots);
                      const em = mounted ? executorMeta(mounted.executorKind) : null;
                      return (
                        <>
                          <span className="pill">{mounted ? mounted.name : botNameForRole(node.role)}</span>
                          {em && <span className={`pill ${em.cls}`}>{em.label}</span>}
                          {node.botUid && <span className="pill">已指定机器人</span>}
                          {node.artifactKind && <span className="pill mono">{node.artifactKind}</span>}
                          {node.captureDiff && <span className="pill is-cyan">自动捕获 Git Diff</span>}
                        </>
                      );
                    })()}
                    {node.type === 'auto_gate' && (
                      <>
                        <span className="pill mono">$ {node.cmd || '(未设置命令)'}</span>
                        {node.maxRetries ? (
                          <span className="pill is-amber">
                            <RotateCcw size={10} /> 失败重试 ×{node.maxRetries} → {node.retryTarget || '前序阶段'}
                          </span>
                        ) : null}
                      </>
                    )}
                    {node.type === 'human_gate' && (
                      <>
                        {node.diffReview && <span className="pill is-cyan">Diff 行级批注审阅</span>}
                        {node.rejectTarget && (
                          <span className="pill is-red">
                            <RotateCcw size={10} /> 驳回打回 → {node.rejectTarget}
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  {/* Nested Parallel Branches */}
                  {node.type === 'parallel' && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8, marginTop: 4 }}>
                      {(node.branches || []).map((br, bi) => {
                        const brSelected = selection?.nodeIndex === idx && selection.branchIndex === bi;
                        return (
                          <div
                            key={br.key + bi}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelection({ nodeIndex: idx, branchIndex: bi });
                            }}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 7,
                              border: `1px solid ${brSelected ? 'var(--accent)' : 'var(--border-strong)'}`,
                              background: brSelected ? 'var(--accent-soft)' : 'var(--surface-elevated)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                              cursor: 'pointer',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                              <span style={{ fontWeight: 600, fontSize: 12 }}>{br.name}</span>
                              <span className={`pill ${nodeTypePill(br.type)}`} style={{ fontSize: 10 }}>
                                {nodeTypeLabel(br.type)}
                              </span>
                            </div>
                            <span className="muted mono" style={{ fontSize: 11 }}>
                              {br.type === 'auto_gate'
                                ? `$ ${br.cmd || ''}`
                                : (() => {
                                    const bBot = resolveBotForNode(br, bots);
                                    return bBot
                                      ? `${bBot.name} [${executorMeta(bBot.executorKind).short}]`
                                      : botNameForRole(br.role);
                                  })()}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="vnode-conn">
                  {canWrite && (
                    <button
                      type="button"
                      className="vnode-insert-btn"
                      title="在此处插入新阶段"
                      onClick={() => insertNodeAt(idx + 1)}
                    >
                      <Plus size={12} />
                    </button>
                  )}
                </div>
              </React.Fragment>
            );
          })}

          <div className="pill" style={{ padding: '4px 12px', fontSize: 11.5 }}>
            ✓ 流程结束 · 产物归档至团队空间
          </div>
        </div>

        {/* Right: Visual Node Property Inspector */}
        <aside className="builder-inspector">
          {selectedNode && selection ? (
            <>
              <div className="inspector-head">
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                  {isBranchSelected ? '并行子分支属性' : `阶段 #${selection.nodeIndex + 1} 属性配置`}
                </strong>
                {isBranchSelected && canWrite ? (
                  <button
                    type="button"
                    className="btn btn-danger btn-xs"
                    onClick={() => deleteParallelBranch(selection.nodeIndex, selection.branchIndex!)}
                  >
                    <Trash2 size={11} /> 移除分支
                  </button>
                ) : (
                  <span className={`pill ${nodeTypePill(selectedNode.type)}`}>{nodeTypeLabel(selectedNode.type)}</span>
                )}
              </div>

              <div className="inspector-body">
                <div className="inspector-section">
                  <span className="inspector-section-title">基础定义</span>
                  <label className="field">
                    <span>节点显示名称</span>
                    <input
                      className="input"
                      disabled={!canWrite}
                      value={selectedNode.name}
                      onChange={(e) => updateSelectedNode({ name: e.target.value })}
                    />
                  </label>

                  <label className="field">
                    <span>节点标识 (key)</span>
                    <input
                      className="input mono"
                      disabled={!canWrite}
                      value={selectedNode.key}
                      onChange={(e) => updateSelectedNode({ key: e.target.value })}
                    />
                  </label>

                  <label className="field">
                    <span>节点类型</span>
                    <select
                      className="select"
                      disabled={!canWrite}
                      value={selectedNode.type}
                      onChange={(e) => updateSelectedNode({ type: e.target.value as GraphNode['type'] })}
                    >
                      <option value="ai">AI 角色阶段（调用机器人执行）</option>
                      <option value="auto_gate">自动门禁（Worktree 命令校验）</option>
                      {!isBranchSelected && <option value="human_gate">人工审批门禁（Diff 审阅与回退）</option>}
                      {!isBranchSelected && <option value="parallel">并行分支容器（Fan-out / Fan-in）</option>}
                    </select>
                  </label>
                </div>

                {/* Type-specific Visual Controls */}
                <div className="inspector-section">
                  <span className="inspector-section-title">执行与流转策略</span>
                  {selectedNode.type === 'ai' && (
                    <>
                      <label className="field">
                        <span>挂载具体机器人（云端 / 本地自由选择）</span>
                        <select
                          className="select"
                          disabled={!canWrite}
                          value={selectedNode.botUid || ''}
                          onChange={(e) => {
                            const uid = e.target.value;
                            const picked = bots.find((b) => b.uid === uid);
                            if (picked) {
                              updateSelectedNode({ botUid: picked.uid, role: picked.roleKey });
                            } else {
                              updateSelectedNode({ botUid: undefined });
                            }
                          }}
                        >
                          <option value="">按角色自动匹配（跟随下方角色 Key）</option>
                          {bots.map((b) => {
                            const em = executorMeta(b.executorKind);
                            return (
                              <option key={b.uid} value={b.uid}>
                                {b.name} [{em.label} · {b.provider || b.roleKey}]
                              </option>
                            );
                          })}
                        </select>
                        <span className="muted" style={{ fontSize: 11 }}>
                          模板下发/拉群发起需求时，开发者仍可针对单次任务灵活替换该节点的机器人。
                        </span>
                      </label>

                      <label className="field">
                        <span>默认角色标识 (roleKey)</span>
                        <select
                          className="select"
                          disabled={!canWrite}
                          value={selectedNode.role || ''}
                          onChange={(e) => updateSelectedNode({ role: e.target.value })}
                        >
                          {!bots.some((b) => b.roleKey === selectedNode.role) && selectedNode.role && (
                            <option value={selectedNode.role}>{selectedNode.role}（自定义角色）</option>
                          )}
                          {bots.map((b) => (
                            <option key={b.uid} value={b.roleKey}>
                              {b.roleKey} — {b.name} ({executorMeta(b.executorKind).label})
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field">
                        <span>主产物类型</span>
                        <select
                          className="select"
                          disabled={!canWrite}
                          value={selectedNode.artifactKind || 'SUMMARY'}
                          onChange={(e) => updateSelectedNode({ artifactKind: e.target.value })}
                        >
                          <option value="TECH_PLAN">TECH_PLAN（技术设计方案）</option>
                          <option value="PRD">PRD（需求规格文档）</option>
                          <option value="SUMMARY">SUMMARY（编码 / 审查总结）</option>
                          <option value="TEST_REPORT">TEST_REPORT（测试报告）</option>
                        </select>
                      </label>

                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', paddingTop: 2 }}>
                        <input
                          type="checkbox"
                          disabled={!canWrite}
                          checked={Boolean(selectedNode.captureDiff)}
                          onChange={(e) => updateSelectedNode({ captureDiff: e.target.checked })}
                        />
                        <span>执行后自动捕获 Worktree Git Diff 产物</span>
                      </label>
                    </>
                  )}

                  {selectedNode.type === 'auto_gate' && (
                    <>
                      <label className="field">
                        <span>自动门禁命令（在 Worktree 目录运行）</span>
                        <input
                          className="input mono"
                          disabled={!canWrite}
                          value={selectedNode.cmd || ''}
                          onChange={(e) => updateSelectedNode({ cmd: e.target.value })}
                          placeholder="例如：go test ./... 或 npm run build"
                        />
                      </label>

                      <div className="field-row">
                        <label className="field">
                          <span>失败重试次数</span>
                          <input
                            type="number"
                            min={0}
                            max={5}
                            className="input mono"
                            disabled={!canWrite}
                            value={selectedNode.maxRetries ?? 1}
                            onChange={(e) => updateSelectedNode({ maxRetries: Number(e.target.value) })}
                          />
                        </label>
                        <label className="field">
                          <span>打回目标阶段</span>
                          <select
                            className="select"
                            disabled={!canWrite}
                            value={selectedNode.retryTarget || ''}
                            onChange={(e) => updateSelectedNode({ retryTarget: e.target.value })}
                          >
                            <option value="">不自动打回</option>
                            {earlierNodes.map((en) => (
                              <option key={en.key} value={en.key}>
                                {en.name} ({en.key})
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </>
                  )}

                  {selectedNode.type === 'human_gate' && (
                    <>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          disabled={!canWrite}
                          checked={selectedNode.diffReview !== false}
                          onChange={(e) => updateSelectedNode({ diffReview: e.target.checked })}
                        />
                        <span>启用 Git Diff 行级批注审阅视图</span>
                      </label>

                      <label className="field">
                        <span>审批驳回时回退到的阶段</span>
                        <select
                          className="select"
                          disabled={!canWrite}
                          value={selectedNode.rejectTarget || ''}
                          onChange={(e) => updateSelectedNode({ rejectTarget: e.target.value })}
                        >
                          <option value="">直接终止流程</option>
                          {earlierNodes.map((en) => (
                            <option key={en.key} value={en.key}>
                              {en.name} ({en.key})
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}

                  {selectedNode.type === 'parallel' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.55 }}>
                        并行容器内的所有子分支会同时在 Worktree 中执行，全部通过后汇合进入下一阶段。点击左侧画布中的子分支卡片即可编辑其配置。
                      </div>
                      {canWrite && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-xs"
                            style={{ flex: 1 }}
                            onClick={() => addParallelBranch(selection.nodeIndex, 'ai')}
                          >
                            <Plus size={11} /> 添加 AI 分支
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs"
                            style={{ flex: 1 }}
                            onClick={() => addParallelBranch(selection.nodeIndex, 'auto_gate')}
                          >
                            <Plus size={11} /> 添加自动门禁
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Optional Collapsed JSON Preview directly below sections (no awkward hollow gap) */}
                <details className="inspector-section" style={{ padding: '9px 12px' }}>
                  <summary className="muted" style={{ fontSize: 11.5, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, listStyle: 'none' }}>
                    <Code2 size={12} /> 高级：查看实时生成的 Graph JSON
                  </summary>
                  <pre className="artifact-pre" style={{ marginTop: 8, maxHeight: 220, fontSize: 10.5 }}>
                    {serializedGraph}
                  </pre>
                </details>
              </div>
            </>
          ) : (
            <div className="empty-state" style={{ flex: 1 }}>
              <Workflow size={22} />
              <span>点击左侧画布任意节点进行可视化配置</span>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
