import React, { useMemo, useState } from 'react';
import { BookOpen, FolderGit2, Globe, Pencil, Plus, Trash2, X } from 'lucide-react';
import { fetchAPI } from '../api';
import type { MemoryItem, Project } from '../types';

interface MemoriesCenterViewProps {
  memories: MemoryItem[];
  projects: Project[];
  onDataChanged: () => void;
}

const CATEGORIES = [
  { id: 'GUIDELINE', label: '编码规范' },
  { id: 'PITFALL', label: '避坑记录' },
  { id: 'PREFERENCE', label: '个人偏好' },
  { id: 'ARCHITECTURE', label: '架构约定' },
];

export function MemoriesCenterView({ memories, projects, onDataChanged }: MemoriesCenterViewProps) {
  const [filterKey, setFilterKey] = useState<string>('ALL'); // ALL | GLOBAL | <projectUid>
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MemoryItem | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('GUIDELINE');
  const [projectUid, setProjectUid] = useState(''); // '' => Global Personal
  const [pinned, setPinned] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3200);
  };

  const projectMap = useMemo(() => {
    const m = new Map<string, Project>();
    for (const p of projects) m.set(p.uid, p);
    return m;
  }, [projects]);

  const filtered = useMemo(() => {
    if (filterKey === 'ALL') return memories;
    if (filterKey === 'GLOBAL') return memories.filter((m) => !m.projectUid);
    return memories.filter((m) => m.projectUid === filterKey);
  }, [memories, filterKey]);

  const openCreate = () => {
    setEditing(null);
    setTitle('');
    setContent('');
    setCategory('GUIDELINE');
    setProjectUid(filterKey !== 'ALL' && filterKey !== 'GLOBAL' ? filterKey : '');
    setPinned(true);
    setErr(null);
    setModalOpen(true);
  };

  const openEdit = (m: MemoryItem) => {
    setEditing(m);
    setTitle(m.title);
    setContent(m.content);
    setCategory(m.category || 'GUIDELINE');
    setProjectUid(m.projectUid || '');
    setPinned(m.pinned);
    setErr(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim() || saving) return;
    setSaving(true);
    setErr(null);
    try {
      if (editing) {
        await fetchAPI(`/api/v1/memories/${editing.uid}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: title.trim(),
            content: content.trim(),
            category,
            projectUid,
            pinned,
          }),
        });
        flash('规范记忆已更新');
      } else {
        await fetchAPI('/api/v1/memories', {
          method: 'POST',
          body: JSON.stringify({
            scope: 'PERSONAL',
            layer: 'PERSONAL',
            projectUid,
            category,
            title: title.trim(),
            content: content.trim(),
            pinned,
          }),
        });
        flash('已新增规范记忆');
      }
      setModalOpen(false);
      onDataChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const togglePinned = async (m: MemoryItem) => {
    await fetchAPI(`/api/v1/memories/${m.uid}`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned: !m.pinned }),
    });
    onDataChanged();
  };

  const handleDelete = async (m: MemoryItem) => {
    if (!window.confirm(`确定删除记忆「${m.title}」？`)) return;
    await fetchAPI(`/api/v1/memories/${m.uid}`, { method: 'DELETE' });
    flash('已删除规范记忆');
    onDataChanged();
  };

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <BookOpen size={15} />
          <h2 className="ws-title">规范记忆（{memories.length}）</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            分为「全局个人规范」与「项目专属避坑」，启用后自动注入对应项目的 Bot 上下文
          </span>
        </div>
        <button type="button" className="btn btn-ink btn-xs" onClick={openCreate}>
          <Plus size={12} /> 新增记忆
        </button>
      </div>

      {/* Filter Bar */}
      <div className="ws-subbar" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className={`mention-pill ${filterKey === 'ALL' ? 'active' : ''}`} onClick={() => setFilterKey('ALL')}>
          全部 ({memories.length})
        </button>
        <button type="button" className={`mention-pill ${filterKey === 'GLOBAL' ? 'active' : ''}`} onClick={() => setFilterKey('GLOBAL')}>
          <Globe size={11} /> 全局个人规范 ({memories.filter((m) => !m.projectUid).length})
        </button>
        {projects.map((p) => {
          const cnt = memories.filter((m) => m.projectUid === p.uid).length;
          return (
            <button
              key={p.uid}
              type="button"
              className={`mention-pill ${filterKey === p.uid ? 'active' : ''}`}
              onClick={() => setFilterKey(p.uid)}
            >
              <FolderGit2 size={11} /> {p.name} ({cnt})
            </button>
          );
        })}
      </div>

      {toast && <div className="toast-strip">{toast}</div>}
      {err && <div className="alert-strip">{err}</div>}

      <div className="page-scroll">
        {filtered.length === 0 ? (
          <div className="group-empty-state">
            <div className="empty-state-icon"><BookOpen size={22} /></div>
            <strong>当前分组暂无规范记忆</strong>
            <p className="muted" style={{ maxWidth: 420, textAlign: 'center', margin: 0 }}>
              记录你的个人编码习惯（全局生效）或某个项目的踩坑经验（仅在该项目生效），Bot 执行时会自动遵守。
            </p>
            <button type="button" className="btn btn-ink" onClick={openCreate}>
              <Plus size={13} /> 新增第一条规范记忆
            </button>
          </div>
        ) : (
          <div className="catalog-grid">
            {filtered.map((m) => {
              const proj = m.projectUid ? projectMap.get(m.projectUid) : null;
              const catLabel = CATEGORIES.find((c) => c.id === m.category)?.label || m.category;
              return (
                <article key={m.uid} className="catalog-card" onClick={() => openEdit(m)}>
                  <div className="catalog-card-top">
                    <strong style={{ fontSize: 13.5 }}>{m.title}</strong>
                    <span className={`pill ${proj ? 'is-cyan' : 'is-violet'}`}>
                      {proj ? (
                        <><FolderGit2 size={10} /> {proj.name}</>
                      ) : (
                        <><Globe size={10} /> 全局规范</>
                      )}
                    </span>
                  </div>

                  <p className="catalog-desc" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                    {m.content}
                  </p>

                  <div className="catalog-card-foot" onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="pill">{catLabel}</span>
                      <button
                        type="button"
                        className={`pill ${m.pinned ? 'is-green' : ''}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => togglePinned(m)}
                      >
                        {m.pinned ? '已启用注入' : '已停用'}
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 5 }}>
                      <button type="button" className="btn btn-xs" onClick={() => openEdit(m)}>
                        <Pencil size={11} />
                      </button>
                      <button type="button" className="btn btn-xs btn-danger" onClick={() => handleDelete(m)}>
                        <Trash2 size={11} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {modalOpen && (
        <div className="modal-backdrop" onClick={() => setModalOpen(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <strong>{editing ? '编辑规范记忆' : '新增规范记忆'}</strong>
              <button type="button" className="icon-btn" onClick={() => setModalOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <form className="dialog-body" onSubmit={handleSave}>
              {err && <div className="alert-strip">{err}</div>}
              <label className="field">
                <span>标题</span>
                <input
                  className="input"
                  placeholder="例如：Go 单元测试必须带 -race，禁止硬编码密钥"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />
              </label>
              <div className="field-row">
                <label className="field">
                  <span>生效范围</span>
                  <select className="select" value={projectUid} onChange={(e) => setProjectUid(e.target.value)}>
                    <option value="">全局个人规范（所有项目生效）</option>
                    {projects.map((p) => (
                      <option key={p.uid} value={p.uid}>
                        项目专属：{p.name} ({p.code})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field" style={{ flex: 0.7 }}>
                  <span>分类</span>
                  <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
                    {CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>{c.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="field">
                <span>具体规范 / 避坑内容</span>
                <textarea
                  className="textarea"
                  rows={4}
                  placeholder="清晰写下要求、禁止事项或已知坑点，Bot 运行时会自动读取..."
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  required
                />
              </label>
              <label className="checkbox-inline">
                <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
                <span>启用（自动注入到匹配项目的 Bot 提示词中）</span>
              </label>
              <div className="dialog-foot">
                <button type="button" className="btn" onClick={() => setModalOpen(false)}>取消</button>
                <button type="submit" className="btn btn-ink" disabled={saving}>
                  {saving ? '保存中...' : '保存记忆'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
