import React, { useState } from 'react';
import { Plus, Save, Trash2, Workflow } from 'lucide-react';
import { fetchAPI } from '../api';
import type { WorkflowTemplate } from '../types';
import { PipelineFlowGraph } from './PipelineFlowGraph';

interface PipelinesViewProps {
  templates: WorkflowTemplate[];
  canWrite: boolean;
  onChanged: () => void;
}

const DEFAULT_NEW_GRAPH = JSON.stringify(
  {
    nodes: [
      { key: 'analyze', name: '需求分析与拆解', type: 'ai', role: 'architect', artifactKind: 'TECH_PLAN' },
      { key: 'implement', name: 'Worktree 编码', type: 'ai', role: 'local-coder', artifactKind: 'SUMMARY', captureDiff: true },
      {
        key: 'verify',
        name: '并行质量门禁',
        type: 'parallel',
        branches: [
          { key: 'unit_test', name: '单测门禁', type: 'auto_gate', cmd: 'git status --short', maxRetries: 1, retryTarget: 'implement' },
          { key: 'codex_review', name: '跨模型审查', type: 'ai', role: 'local-codex', artifactKind: 'SUMMARY' },
        ],
      },
      { key: 'approve', name: '人工 Diff 审批', type: 'human_gate', diffReview: true, rejectTarget: 'implement' },
    ],
  },
  null,
  2
);

export function PipelinesView({ templates, canWrite, onChanged }: PipelinesViewProps) {
  const [selectedUid, setSelectedUid] = useState<string>(templates[0]?.uid || '');
  const active = templates.find((t) => t.uid === selectedUid) || templates[0] || null;

  const [editingJson, setEditingJson] = useState<string>('');
  const [editingName, setEditingName] = useState<string>('');
  const [editingDesc, setEditingDesc] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const selectTemplate = (t: WorkflowTemplate) => {
    setCreating(false);
    setSelectedUid(t.uid);
    setEditingName(t.name);
    setEditingDesc(t.description);
    try {
      setEditingJson(JSON.stringify(JSON.parse(t.graphJson), null, 2));
    } catch {
      setEditingJson(t.graphJson);
    }
    setMsg(null);
    setErr(null);
  };

  const startCreate = () => {
    setCreating(true);
    setEditingName('自定义混合交付模板');
    setEditingDesc('包含并行 Fan-out/Fan-in、自动门禁重试与人工 Diff 审批');
    setEditingJson(DEFAULT_NEW_GRAPH);
    setMsg(null);
    setErr(null);
  };

  const handleSave = async () => {
    setErr(null);
    setMsg(null);
    try {
      JSON.parse(editingJson);
    } catch {
      setErr('Graph JSON 语法无效，请检查后重试');
      return;
    }
    try {
      if (creating) {
        const created = await fetchAPI<WorkflowTemplate>('/api/v1/templates', {
          method: 'POST',
          body: JSON.stringify({
            scope: 'TEAM',
            name: editingName.trim(),
            description: editingDesc.trim(),
            graphJson: editingJson,
          }),
        });
        setCreating(false);
        setSelectedUid(created.uid);
        setMsg('已创建新流程模板');
      } else if (active) {
        await fetchAPI(`/api/v1/templates/${active.uid}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: editingName.trim() || active.name,
            description: editingDesc.trim(),
            graphJson: editingJson,
          }),
        });
        setMsg('已保存流程模板变更');
      }
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败');
    }
  };

  const handleDelete = async (uid: string) => {
    await fetchAPI(`/api/v1/templates/${uid}`, { method: 'DELETE' });
    onChanged();
  };

  const previewJson = editingJson || active?.graphJson || '{"nodes":[]}';

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Workflow size={15} />
          <h2 className="ws-title">可视化流程模板编排（{templates.length}）</h2>
        </div>
        {canWrite && (
          <button type="button" className="btn btn-ink" onClick={startCreate}>
            <Plus size={12} /> 新建流程模板
          </button>
        )}
      </div>

      {err && <div className="alert-strip">{err}</div>}
      {msg && (
        <div className="ws-subbar" style={{ color: 'var(--green)' }}>
          {msg}
        </div>
      )}

      <div className="page-scroll">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {templates.map((t) => (
            <button
              key={t.uid}
              type="button"
              className={`btn ${!creating && active?.uid === t.uid ? 'btn-ink' : ''}`}
              onClick={() => selectTemplate(t)}
            >
              {t.name}
            </button>
          ))}
        </div>

        <div className="panel-box">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong>实时拓扑流程图（支持串行 · 并行 Fan-out/Fan-in · 自动门禁重试 · 驳回回流）</strong>
            {!creating && active && canWrite && templates.length > 1 && (
              <button type="button" className="btn btn-danger btn-xs" onClick={() => handleDelete(active.uid)}>
                <Trash2 size={11} /> 删除模板
              </button>
            )}
          </div>
          <PipelineFlowGraph graphJson={previewJson} />
        </div>

        {canWrite && (
          <div className="panel-box">
            <strong>{creating ? '新建模板定义' : `编辑模板：${active?.name || ''}`}</strong>
            <div className="field-row">
              <label className="field">
                <span>模板名称</span>
                <input
                  className="input"
                  value={editingName || (!creating && active ? active.name : '')}
                  onChange={(e) => setEditingName(e.target.value)}
                />
              </label>
              <label className="field">
                <span>描述</span>
                <input
                  className="input"
                  value={editingDesc || (!creating && active ? active.description : '')}
                  onChange={(e) => setEditingDesc(e.target.value)}
                />
              </label>
            </div>
            <label className="field">
              <span>DAG Graph JSON（实时联动上方拓扑图预览）</span>
              <textarea
                className="textarea"
                rows={12}
                value={editingJson || (!creating && active ? active.graphJson : '')}
                onChange={(e) => setEditingJson(e.target.value)}
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-ink" onClick={handleSave}>
                <Save size={12} /> {creating ? '创建模板' : '保存模板'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
