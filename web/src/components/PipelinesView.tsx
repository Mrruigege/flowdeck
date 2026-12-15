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
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Settings2,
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

type StageTaskKind = 'design' | 'implement' | 'review' | 'test' | 'custom';

const STAGE_TASK_TEMPLATES: Array<{
  id: StageTaskKind;
  label: string;
  shortDesc: string;
  allowWrite: boolean;
  captureDiff: boolean;
  artifactKind: string;
  defaultName: string;
  defaultPrompt: string;
}> = [
  {
    id: 'design',
    label: '方案设计（只读）',
    shortDesc: '分析需求并输出技术设计方案，禁止直接改代码',
    allowWrite: false,
    captureDiff: false,
    artifactKind: 'TECH_PLAN',
    defaultName: '需求分析与技术设计',
    defaultPrompt:
      '1. 先阅读项目现有代码结构，理解技术栈、目录规范与相关模块实现。\n2. 输出清晰可执行的技术设计方案：目标拆解、涉及改动的文件清单、接口/数据模型设计、边界条件与验证方案。\n3. 严禁在本阶段直接修改或新增任何业务代码文件，等待确认后再进入编码。',
  },
  {
    id: 'implement',
    label: '编码实现（可写代码）',
    shortDesc: '按上游方案在 Worktree 编写代码并自动捕获 Diff',
    allowWrite: true,
    captureDiff: true,
    artifactKind: 'SUMMARY',
    defaultName: 'Worktree 编码实现',
    defaultPrompt:
      '1. 严格按照上游已确认的技术方案与项目规范，在当前隔离 Git Worktree 中编写或修改代码。\n2. 保持改动聚焦，同步补充关键单元测试并在本地运行验证。\n3. 完成后汇总改动文件清单、核心实现说明与测试结果。',
  },
  {
    id: 'review',
    label: '代码审查（只读）',
    shortDesc: '审查上游 Git Diff，输出 Bug 与改进建议，不乱改代码',
    allowWrite: false,
    captureDiff: false,
    artifactKind: 'SUMMARY',
    defaultName: '跨模型代码审查',
    defaultPrompt:
      '1. 结合需求目标、上游方案与当前 Worktree 的 Git Diff 进行严格 Code Review。\n2. 重点检查逻辑 Bug、空指针与边界条件、并发安全、错误处理与代码规范。\n3. 按严重程度列出具体文件路径、行号与修改建议；本阶段只做审查，不要大规模改动业务代码。',
  },
  {
    id: 'test',
    label: '测试验证（可写测试）',
    shortDesc: '补充自动化测试用例并运行验证，输出测试报告',
    allowWrite: true,
    captureDiff: true,
    artifactKind: 'TEST_REPORT',
    defaultName: '自动化测试验证',
    defaultPrompt:
      '1. 针对本次需求改动补充核心正常路径与异常边界的自动化测试用例。\n2. 运行测试或构建命令验证回归通过。\n3. 汇总测试覆盖范围、执行命令、通过情况以及发现的缺陷。',
  },
  {
    id: 'custom',
    label: '自定义任务',
    shortDesc: '自由编写本阶段任务指令与权限边界',
    allowWrite: true,
    captureDiff: false,
    artifactKind: 'SUMMARY',
    defaultName: '自定义 AI 阶段',
    defaultPrompt: '',
  },
];

function inferTaskKind(node: GraphNode): StageTaskKind {
  const explicit = (node.taskKind || '').toLowerCase();
  if (explicit === 'design' || explicit === 'implement' || explicit === 'review' || explicit === 'test' || explicit === 'custom') {
    return explicit;
  }
  const keyName = `${node.key || ''} ${node.name || ''}`.toLowerCase();
  if (node.artifactKind === 'TECH_PLAN' || node.artifactKind === 'PRD' || /design|analyze|plan|设计|方案|分析/.test(keyName)) {
    return 'design';
  }
  if (/review|cr|审查/.test(keyName)) {
    return 'review';
  }
  if (node.artifactKind === 'TEST_REPORT' || /test|qa|测试/.test(keyName)) {
    return 'test';
  }
  if (node.captureDiff || /implement|code|fix|编码|实现|开发|修复/.test(keyName)) {
    return 'implement';
  }
  return 'custom';
}

function getTaskTemplate(kind: StageTaskKind) {
  return STAGE_TASK_TEMPLATES.find((t) => t.id === kind) || STAGE_TASK_TEMPLATES[STAGE_TASK_TEMPLATES.length - 1];
}

function effectiveAllowWrite(node: GraphNode): boolean {
  if (typeof node.allowWrite === 'boolean') return node.allowWrite;
  return getTaskTemplate(inferTaskKind(node)).allowWrite;
}

function effectiveStagePrompt(node: GraphNode): string {
  if (node.stagePrompt && node.stagePrompt.trim()) return node.stagePrompt;
  return getTaskTemplate(inferTaskKind(node)).defaultPrompt;
}

const PRESETS: Array<{ id: string; label: string; desc: string; nodes: GraphNode[] }> = [
  {
    id: 'design-gate-delivery',
    label: '方案确认 + 研发交付（推荐）',
    desc: '方案设计 → 人工确认方案（可驳回重设计）→ 自动编码 → 跨模型审查 → 人工确认完结',
    nodes: [
      {
        key: 'design',
        name: '需求分析与技术设计',
        type: 'ai',
        taskKind: 'design',
        allowWrite: false,
        stagePrompt: getTaskTemplate('design').defaultPrompt,
        role: 'architect',
        artifactKind: 'TECH_PLAN',
      },
      { key: 'design_confirm', name: '方案人工确认卡点', type: 'human_gate', diffReview: false, rejectTarget: 'design' },
      {
        key: 'implement',
        name: 'Worktree 编码实现',
        type: 'ai',
        taskKind: 'implement',
        allowWrite: true,
        stagePrompt: getTaskTemplate('implement').defaultPrompt,
        role: 'local-coder',
        artifactKind: 'SUMMARY',
        captureDiff: true,
      },
      {
        key: 'codex_review',
        name: '跨模型代码审查',
        type: 'ai',
        taskKind: 'review',
        allowWrite: false,
        stagePrompt: getTaskTemplate('review').defaultPrompt,
        role: 'local-codex',
        artifactKind: 'SUMMARY',
      },
      { key: 'approve', name: '最终 Diff 审批完结', type: 'human_gate', diffReview: true, rejectTarget: 'implement' },
    ],
  },
  {
    id: 'hybrid-parallel',
    label: '混合并行交付',
    desc: '方案设计 → Worktree 编码 → 并行单测门禁 + 跨模型审查 → 人工 Diff 审批',
    nodes: [
      {
        key: 'analyze',
        name: '需求分析与技术方案',
        type: 'ai',
        taskKind: 'design',
        allowWrite: false,
        stagePrompt: getTaskTemplate('design').defaultPrompt,
        role: 'architect',
        artifactKind: 'TECH_PLAN',
      },
      {
        key: 'implement',
        name: 'Worktree 自动编码',
        type: 'ai',
        taskKind: 'implement',
        allowWrite: true,
        stagePrompt: getTaskTemplate('implement').defaultPrompt,
        role: 'local-coder',
        artifactKind: 'SUMMARY',
        captureDiff: true,
      },
      {
        key: 'verify',
        name: '并行质量门禁',
        type: 'parallel',
        branches: [
          { key: 'unit_test', name: '自动单测门禁', type: 'auto_gate', cmd: 'git status --short', maxRetries: 1, retryTarget: 'implement' },
          {
            key: 'codex_review',
            name: '跨模型代码审查',
            type: 'ai',
            taskKind: 'review',
            allowWrite: false,
            stagePrompt: getTaskTemplate('review').defaultPrompt,
            role: 'local-codex',
            artifactKind: 'SUMMARY',
          },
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
      {
        key: 'analyze',
        name: '需求拆解与架构设计',
        type: 'ai',
        taskKind: 'design',
        allowWrite: false,
        stagePrompt: getTaskTemplate('design').defaultPrompt,
        role: 'architect',
        artifactKind: 'TECH_PLAN',
      },
      {
        key: 'implement',
        name: '代码实现',
        type: 'ai',
        taskKind: 'implement',
        allowWrite: true,
        stagePrompt: getTaskTemplate('implement').defaultPrompt,
        role: 'local-coder',
        artifactKind: 'SUMMARY',
        captureDiff: true,
      },
      { key: 'approve', name: '人工 Diff 审批', type: 'human_gate', diffReview: true, rejectTarget: 'implement' },
    ],
  },
  {
    id: 'hotfix',
    label: '紧急 Bug 速修',
    desc: '快速定位修复 → 回归测试门禁 → 人工确认',
    nodes: [
      {
        key: 'fix',
        name: 'Bug 定位与修复',
        type: 'ai',
        taskKind: 'implement',
        allowWrite: true,
        stagePrompt: getTaskTemplate('implement').defaultPrompt,
        role: 'local-coder',
        artifactKind: 'SUMMARY',
        captureDiff: true,
      },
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
  const [inspectorTab, setInspectorTab] = useState<'node' | 'meta'>('node');
  const [insertMenuIdx, setInsertMenuIdx] = useState<number | null>(null);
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
    setInspectorTab(parsed.length > 0 ? 'node' : 'meta');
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
    setInspectorTab('meta');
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

  const insertNodeAt = (index: number, kind: GraphNode['type'] = 'ai') => {
    const prevNode = index > 0 ? nodes[index - 1] : null;
    const defaultRole = bots[0]?.roleKey || 'local-coder';
    let newNode: GraphNode;

    if (kind === 'human_gate') {
      const isDesignGate = prevNode?.artifactKind === 'TECH_PLAN' || prevNode?.artifactKind === 'PRD';
      newNode = {
        key: makeUniqueKey(nodes, isDesignGate ? 'design_confirm' : 'human_confirm'),
        name: isDesignGate ? '方案人工确认卡点' : '人工确认卡点',
        type: 'human_gate',
        diffReview: !isDesignGate,
        rejectTarget: prevNode?.key || '',
      };
    } else if (kind === 'auto_gate') {
      newNode = {
        key: makeUniqueKey(nodes, 'auto_gate'),
        name: '自动门禁检查',
        type: 'auto_gate',
        cmd: 'go test ./...',
        maxRetries: 1,
        retryTarget: prevNode?.key || '',
      };
    } else if (kind === 'parallel') {
      newNode = {
        key: makeUniqueKey(nodes, 'parallel'),
        name: '并行验证阶段',
        type: 'parallel',
        branches: [
          {
            key: makeUniqueKey(nodes, 'gate'),
            name: '自动测试门禁',
            type: 'auto_gate',
            cmd: 'git status --short',
            maxRetries: 1,
            retryTarget: prevNode?.key || '',
          },
          {
            key: makeUniqueKey(nodes, 'review'),
            name: '跨模型审查',
            type: 'ai',
            role: bots.find((b) => b.roleKey.includes('codex'))?.roleKey || defaultRole,
            artifactKind: 'SUMMARY',
          },
        ],
      };
    } else {
      const tpl = getTaskTemplate('implement');
      newNode = {
        key: makeUniqueKey(nodes, 'stage'),
        name: tpl.defaultName,
        type: 'ai',
        taskKind: 'implement',
        allowWrite: tpl.allowWrite,
        stagePrompt: tpl.defaultPrompt,
        role: defaultRole,
        artifactKind: tpl.artifactKind,
        captureDiff: tpl.captureDiff,
      };
    }

    const next = [...nodes];
    next.splice(index, 0, newNode);
    setNodes(next);
    setSelection({ nodeIndex: index });
    setInspectorTab('node');
    setInsertMenuIdx(null);
  };

  const renderConnector = (insertIdx: number) => {
    const menuOpen = insertMenuIdx === insertIdx;
    return (
      <div className="vnode-conn" onClick={(e) => e.stopPropagation()}>
        <div className="vnode-conn-stem" />
        {canWrite && (
          <div className="vnode-insert-wrap">
            <button
              type="button"
              className={`vnode-insert-btn ${menuOpen ? 'active' : ''}`}
              title="点击在此处插入新节点（AI 阶段 / 人工卡点 / 自动门禁 / 并行分支）"
              onClick={() => setInsertMenuIdx((cur) => (cur === insertIdx ? null : insertIdx))}
            >
              <Plus size={12} />
            </button>
            {menuOpen && (
              <div className="vnode-insert-popover">
                <div className="vnode-insert-popover-head">选择要插入的节点类型</div>
                <button type="button" className="vnode-insert-opt" onClick={() => insertNodeAt(insertIdx, 'ai')}>
                  <Bot size={13} style={{ color: 'var(--violet)' }} />
                  <div>
                    <strong>AI 执行阶段</strong>
                    <span>绑定指定 Bot 负责分析、编码或审查</span>
                  </div>
                </button>
                <button type="button" className="vnode-insert-opt" onClick={() => insertNodeAt(insertIdx, 'human_gate')}>
                  <ShieldCheck size={13} style={{ color: 'var(--amber)' }} />
                  <div>
                    <strong>人工确认卡点</strong>
                    <span>暂停等待人工确认放行，或驳回上一阶段重做</span>
                  </div>
                </button>
                <button type="button" className="vnode-insert-opt" onClick={() => insertNodeAt(insertIdx, 'auto_gate')}>
                  <Terminal size={13} style={{ color: 'var(--cyan)' }} />
                  <div>
                    <strong>自动门禁</strong>
                    <span>运行测试/构建命令，失败自动打回修复</span>
                  </div>
                </button>
                <button type="button" className="vnode-insert-opt" onClick={() => insertNodeAt(insertIdx, 'parallel')}>
                  <GitBranch size={13} style={{ color: 'var(--green)' }} />
                  <div>
                    <strong>并行分支</strong>
                    <span>同时运行多个 Bot 或自动检查后汇合</span>
                  </div>
                </button>
              </div>
            )}
          </div>
        )}
        <div className="vnode-conn-stem" />
        <div className="vnode-conn-arrow" aria-hidden="true" />
      </div>
    );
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
      setInspectorTab('meta');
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
        flash('流程模板已保存');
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
      setInsertMenuIdx(null);
      setView('list');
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
      <div className="ws-topbar pipeline-editor-topbar">
        <div className="ws-topbar-left" style={{ flex: 1, minWidth: 0, gap: 10 }}>
          <button type="button" className="btn btn-xs" onClick={() => setView('list')}>
            <ArrowLeft size={13} /> 返回列表
          </button>
          <button
            type="button"
            className={`pipeline-title-trigger ${inspectorTab === 'meta' ? 'active' : ''}`}
            title="点击编辑模板名称与适用说明"
            onClick={() => setInspectorTab('meta')}
          >
            <strong className="ws-title">{name.trim() || '未命名流程模板'}</strong>
            <Pencil size={12} className="muted" />
          </button>
          <span className="pill">{nodes.length} 个阶段</span>
        </div>

        <div className="ws-topbar-right" style={{ flexWrap: 'nowrap', flexShrink: 0 }}>
          {canWrite && (
            <>
              <select
                className="select"
                style={{ height: 30, width: 165, fontSize: 12 }}
                value=""
                onChange={(e) => {
                  if (e.target.value) applyPreset(e.target.value);
                }}
              >
                <option value="">套用预设流程...</option>
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {editingUid && templates.length > 1 && (
                <button type="button" className="btn btn-danger btn-xs" onClick={() => handleDeleteTemplate(editingUid)}>
                  <Trash2 size={12} /> 删除
                </button>
              )}
              <button type="button" className="btn btn-ink btn-xs" disabled={saving} onClick={handleSave}>
                <Save size={12} /> {saving ? '保存中...' : '保存模板'}
              </button>
            </>
          )}
        </div>
      </div>

      {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
      {err && <div className="alert-strip">{err}</div>}

      <div className="builder-split">
        {/* Left: Interactive Visual Flow Canvas */}
        <div className="builder-canvas" onClick={() => setInsertMenuIdx(null)}>
          <div className="pill is-green" style={{ padding: '4px 12px', fontSize: 11.5 }}>
            ▶ 流程起点 · 自动创建隔离 Git Worktree
          </div>

          {renderConnector(0)}

          {nodes.map((node, idx) => {
            const isSelected = selection?.nodeIndex === idx && selection.branchIndex === undefined;
            return (
              <React.Fragment key={node.key + idx}>
                <div
                  className={`vnode-card is-${node.type} ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    setSelection({ nodeIndex: idx });
                    setInspectorTab('node');
                  }}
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
                      const tk = inferTaskKind(node);
                      const tkMeta = getTaskTemplate(tk);
                      const writable = effectiveAllowWrite(node);
                      return (
                        <>
                          <span className="pill is-violet">{tkMeta.label.split('（')[0]}</span>
                          <span className="pill">
                            <Bot size={10} /> {mounted ? mounted.name : botNameForRole(node.role)}
                          </span>
                          <span className={`pill ${writable ? 'is-cyan' : ''}`}>
                            {writable ? '可写代码' : '只读不改代码'}
                          </span>
                          {writable && node.captureDiff && <span className="pill is-green">自动捕获 Diff</span>}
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
                        <span className="pill is-amber">暂停等待人工确认</span>
                        {node.diffReview && <span className="pill is-cyan">Diff 行级批注审阅</span>}
                        <span className="pill is-red">
                          <RotateCcw size={10} /> 驳回打回 →{' '}
                          {(() => {
                            const targetKey = node.rejectTarget || (idx > 0 ? nodes[idx - 1].key : '');
                            const found = nodes.find((x) => x.key === targetKey);
                            return found ? found.name : targetKey || '上一阶段';
                          })()}
                        </span>
                      </>
                    )}
                  </div>

                  {/* 1-line Stage Prompt preview on AI cards */}
                  {node.type === 'ai' && effectiveStagePrompt(node) && (
                    <div className="vnode-prompt-preview">
                      {effectiveStagePrompt(node).replace(/\s+/g, ' ')}
                    </div>
                  )}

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
                              setInspectorTab('node');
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

                {renderConnector(idx + 1)}
              </React.Fragment>
            );
          })}

          <div className="pill" style={{ padding: '4px 12px', fontSize: 11.5 }}>
            ✓ 流程结束 · 需求自动完结
          </div>
        </div>

        {/* Right: Unified Property Inspector (Node Config | Template Info) */}
        <aside className="builder-inspector">
          <div className="inspector-head">
            <div className="ws-pane-tabs">
              <button
                type="button"
                className={`ws-tab ${inspectorTab === 'node' ? 'active' : ''}`}
                onClick={() => setInspectorTab('node')}
              >
                <Sparkles size={12} /> 节点配置
              </button>
              <button
                type="button"
                className={`ws-tab ${inspectorTab === 'meta' ? 'active' : ''}`}
                onClick={() => setInspectorTab('meta')}
              >
                <Settings2 size={12} /> 模板信息
              </button>
            </div>
            {inspectorTab === 'node' && isBranchSelected && canWrite ? (
              <button
                type="button"
                className="btn btn-danger btn-xs"
                onClick={() => deleteParallelBranch(selection!.nodeIndex, selection!.branchIndex!)}
              >
                <Trash2 size={11} /> 移除分支
              </button>
            ) : inspectorTab === 'node' && selectedNode ? (
              <span className={`pill ${nodeTypePill(selectedNode.type)}`}>{nodeTypeLabel(selectedNode.type)}</span>
            ) : null}
          </div>

          {inspectorTab === 'meta' ? (
            <div className="inspector-body">
              <div className="inspector-section">
                <span className="inspector-section-title">模板基本信息</span>
                <label className="field">
                  <span>流程模板名称</span>
                  <input
                    className="input"
                    disabled={!canWrite}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：标准需求研发流"
                  />
                </label>
                <label className="field">
                  <span>适用说明（可选）</span>
                  <textarea
                    className="textarea"
                    rows={3}
                    disabled={!canWrite}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="说明这套流程模板适合哪类需求（如：中大型需求、线上紧急 Bug 速修）..."
                  />
                </label>
              </div>

              <details className="inspector-section" style={{ padding: '9px 12px' }}>
                <summary className="muted" style={{ fontSize: 11.5, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, listStyle: 'none' }}>
                  <Code2 size={12} /> 高级：查看实时生成的 Graph JSON
                </summary>
                <pre className="artifact-pre" style={{ marginTop: 8, maxHeight: 260, fontSize: 10.5 }}>
                  {serializedGraph}
                </pre>
              </details>
            </div>
          ) : selectedNode && selection ? (
            <>
              <div className="inspector-body">
                <div className="inspector-section">
                  <span className="inspector-section-title">基础定义</span>
                  <label className="field">
                    <span>阶段名称</span>
                    <input
                      className="input"
                      disabled={!canWrite}
                      value={selectedNode.name}
                      onChange={(e) => updateSelectedNode({ name: e.target.value })}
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
                      <option value="ai">AI 执行阶段（调用 Bot 干活）</option>
                      <option value="auto_gate">自动门禁（Worktree 命令校验）</option>
                      {!isBranchSelected && <option value="human_gate">人工确认卡点（确认放行 / 驳回重做）</option>}
                      {!isBranchSelected && <option value="parallel">并行分支（多任务同时执行）</option>}
                    </select>
                  </label>
                </div>

                {/* Type-specific Visual Controls */}
                <div className="inspector-section">
                  <span className="inspector-section-title">
                    {selectedNode.type === 'ai' ? '阶段职责与执行 Bot' : '执行与流转策略'}
                  </span>
                  {selectedNode.type === 'ai' && (() => {
                    const currentTaskKind = inferTaskKind(selectedNode);
                    const currentTaskMeta = getTaskTemplate(currentTaskKind);
                    const currentWritable = effectiveAllowWrite(selectedNode);
                    const currentPromptVal =
                      selectedNode.stagePrompt !== undefined
                        ? selectedNode.stagePrompt
                        : currentTaskMeta.defaultPrompt;
                    const resolvedBot = resolveBotForNode(selectedNode, bots);

                    const handleTaskKindChange = (nextKind: StageTaskKind) => {
                      const nextMeta = getTaskTemplate(nextKind);
                      const prevDefault = currentTaskMeta.defaultPrompt.trim();
                      const curTrimmed = (selectedNode.stagePrompt ?? '').trim();
                      const shouldReplacePrompt = curTrimmed === '' || curTrimmed === prevDefault;
                      updateSelectedNode({
                        taskKind: nextKind,
                        allowWrite: nextMeta.allowWrite,
                        captureDiff: nextMeta.captureDiff,
                        artifactKind: nextMeta.artifactKind,
                        ...(shouldReplacePrompt ? { stagePrompt: nextMeta.defaultPrompt } : {}),
                      });
                    };

                    return (
                      <>
                        <label className="field">
                          <span>执行 Bot（本阶段由谁负责）</span>
                          <select
                            className="select"
                            disabled={!canWrite}
                            value={selectedNode.botUid || resolvedBot?.uid || ''}
                            onChange={(e) => {
                              const picked = bots.find((b) => b.uid === e.target.value);
                              if (picked) {
                                updateSelectedNode({ botUid: picked.uid, role: picked.roleKey });
                              } else {
                                updateSelectedNode({ botUid: undefined });
                              }
                            }}
                          >
                            {bots.filter((b) => b.executorKind !== 'remote_runner').map((b) => (
                              <option key={b.uid} value={b.uid}>
                                {b.name}（{b.provider || b.executorKind}{b.model ? ` · ${b.model}` : ''}）
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="field">
                          <span>阶段任务类型（自动配置默认指令与读写权限）</span>
                          <select
                            className="select"
                            disabled={!canWrite}
                            value={currentTaskKind}
                            onChange={(e) => handleTaskKindChange(e.target.value as StageTaskKind)}
                          >
                            {STAGE_TASK_TEMPLATES.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                          <span className="muted" style={{ fontSize: 11 }}>{currentTaskMeta.shortDesc}</span>
                        </label>

                        <label className="field">
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                            <span>本阶段任务指令（告诉 AI 这一步做什么、交付什么）</span>
                            {canWrite && currentTaskMeta.defaultPrompt && (
                              <button
                                type="button"
                                className="btn btn-xs"
                                style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                                onClick={() => updateSelectedNode({ stagePrompt: currentTaskMeta.defaultPrompt })}
                              >
                                恢复默认指令
                              </button>
                            )}
                          </div>
                          <textarea
                            className="textarea"
                            rows={6}
                            disabled={!canWrite}
                            value={currentPromptVal}
                            placeholder="写清本阶段的目标、输出结构与约束（会自动注入到该阶段 Bot 的 Prompt 顶部）..."
                            onChange={(e) => updateSelectedNode({ stagePrompt: e.target.value })}
                          />
                        </label>

                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer', paddingTop: 2 }}>
                          <input
                            type="checkbox"
                            disabled={!canWrite}
                            checked={currentWritable}
                            onChange={(e) =>
                              updateSelectedNode({
                                allowWrite: e.target.checked,
                                captureDiff: e.target.checked ? selectedNode.captureDiff ?? true : false,
                              })
                            }
                          />
                          <span>允许本阶段修改代码文件（关闭则以只读模式执行，防止误改代码）</span>
                        </label>

                        {currentWritable && (
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              disabled={!canWrite}
                              checked={Boolean(selectedNode.captureDiff)}
                              onChange={(e) => updateSelectedNode({ captureDiff: e.target.checked })}
                            />
                            <span>完成后自动捕获 Worktree Git Diff 供审查</span>
                          </label>
                        )}
                      </>
                    );
                  })()}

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
                      <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.55, padding: '7px 9px', borderRadius: 7, background: 'var(--bg)', border: '1px solid var(--border)' }}>
                        流程运行到此节点时会自动暂停，在需求群聊弹出「确认通过 / 驳回重做」操作卡。可放在<strong>方案设计 → 编码开发之间</strong>做方案把关，也可放在<strong>最后一步</strong>作为完结确认。
                      </div>

                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          disabled={!canWrite}
                          checked={Boolean(selectedNode.diffReview)}
                          onChange={(e) => updateSelectedNode({ diffReview: e.target.checked })}
                        />
                        <span>同时展示 Git Diff 审阅按钮（代码阶段建议勾选，纯方案设计确认可不勾）</span>
                      </label>

                      <label className="field">
                        <span>驳回时打回重做的目标阶段</span>
                        <select
                          className="select"
                          disabled={!canWrite}
                          value={selectedNode.rejectTarget || ''}
                          onChange={(e) => updateSelectedNode({ rejectTarget: e.target.value })}
                        >
                          <option value="">默认打回上一阶段</option>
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

                {/* Optional Collapsed Advanced Details (node key + raw Graph JSON) */}
                <details className="inspector-section" style={{ padding: '9px 12px' }}>
                  <summary className="muted" style={{ fontSize: 11.5, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, listStyle: 'none' }}>
                    <Code2 size={12} /> 高级：节点标识与 Graph JSON
                  </summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                    <label className="field">
                      <span>内部节点标识 (key)</span>
                      <input
                        className="input mono"
                        disabled={!canWrite}
                        value={selectedNode.key}
                        onChange={(e) => updateSelectedNode({ key: e.target.value })}
                      />
                    </label>
                    <pre className="artifact-pre" style={{ maxHeight: 200, fontSize: 10.5 }}>
                      {serializedGraph}
                    </pre>
                  </div>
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
