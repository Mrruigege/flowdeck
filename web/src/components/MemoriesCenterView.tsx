import React, { useMemo, useState } from 'react';
import { BookOpen, FolderGit2, Globe, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { fetchAPI } from '../api';
import type { MemoryItem, Project } from '../types';
import { confirmAction } from './ConfirmDialog';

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
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const [query, setQuery] = useState('');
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
    const q = query.trim().toLowerCase();
    return memories.filter((m) => {
      if (filterKey === 'GLOBAL' && m.projectUid) return false;
      if (filterKey !== 'ALL' && filterKey !== 'GLOBAL' && m.projectUid !== filterKey) return false;
      if (catFilter !== 'ALL' && m.category !== catFilter) return false;
      if (!q) return true;
      return m.title.toLowerCase().includes(q) || m.content.toLowerCase().includes(q);
    });
  }, [memories, filterKey, catFilter, query]);

  const globalCount = useMemo(() => memories.filter((m) => !m.projectUid).length, [memories]);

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
    const ok = await confirmAction({
      title: '删除规范记忆',
      message: `确定删除记忆「${m.title}」？`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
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

      {/* Properly left-aligned Filter Bar (no space-between stretching!) */}
      <div className="ws-filterbar">
        <div className="ws-filterbar-left">
          <button type="button" className={`ws-tab ${filterKey === 'ALL' ? 'active' : ''}`} onClick={() => setFilterKey('ALL')}>
            全部 ({memories.length})
          </button>
          <button type="button" className={`ws-tab ${filterKey === 'GLOBAL' ? 'active' : ''}`} onClick={() => setFilterKey('GLOBAL')}>
            <Globe size={12} /> 全局个人规范 ({globalCount})
          </button>
          {projects.map((p) => {
            const cnt = memories.filter((m) => m.projectUid === p.uid).length;
            return (
              <button
                key={p.uid}
                type="button"
                className={`ws-tab ${filterKey === p.uid ? 'active' : ''}`}
                onClick={() => setFilterKey(p.uid)}
              >
                <FolderGit2 size={12} /> {p.name} ({cnt})
              </button>
            );
          })}
        </div>

        <div className="ws-filterbar-right">
          <select
            className="select"
            style={{ height: 28, fontSize: 12, width: 112 }}
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
          >
            <option value="ALL">全部分类</option>
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
          <div style={{ position: 'relative', width: 200 }}>
            <Search size={12} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              className="input"
              style={{ paddingLeft: 27, height: 28, fontSize: 12 }}
              placeholder="搜索标题或规范..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {toast && <div className="toast-strip">{toast}</div>}
      {err && <div className="alert-strip">{err}</div>}

      <div className="page-scroll">
        {filtered.length === 0 ? (
          <div className="group-empty-state">
            <div className="empty-state-icon"><BookOpen size={22} /></div>
            <strong>当前筛选条件下暂无规范记忆</strong>
            <p className="muted" style={{ maxWidth: 420, textAlign: 'center', margin: 0 }}>
              记录你的编码习惯（全局生效）或某个项目的踩坑经验（仅在该项目生效），Bot 执行时会自动注入遵守。
            </p>
            <button type="button" className="btn btn-ink" onClick={openCreate}>
              <Plus size={13} /> 新增规范记忆
            </button>
          </div>
        ) : (
          <div className="memory-grid">
            {filtered.map((m) => {
              const proj = m.projectUid ? projectMap.get(m.projectUid) : null;
              const catLabel = CATEGORIES.find((c) => c.id === m.category)?.label || m.category;
              return (
                <article
                  key={m.uid}
                  className={`catalog-card memory-card ${!m.pinned ? 'is-dimmed' : ''}`}
                  onClick={() => openEdit(m)}
                >
                  <div className="catalog-card-top">
                    <strong style={{ fontSize: 13.5, lineHeight: 1.35, minWidth: 0 }}>{m.title}</strong>
                    <span className={`pill ${proj ? 'is-cyan' : 'is-violet'}`} style={{ flexShrink: 0 }}>
                      {proj ? (
                        <><FolderGit2 size={10} /> {proj.name}</>
                      ) : (
                        <><Globe size={10} /> 全局规范</>
                      )}
                    </span>
                  </div>

                  <p className="memory-body">{m.content}</p>

                  <div className="catalog-card-foot" onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="pill">{catLabel}</span>
                      <button
                        type="button"
                        className={`pill ${m.pinned ? 'is-green' : ''}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => togglePinned(m)}
                      >
                        <span className={`dot ${m.pinned ? 'is-done' : ''}`} style={{ width: 6, height: 6 }} />
                        {m.pinned ? '已启用注入' : '已停用'}
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 5 }}>
                      <button type="button" className="btn btn-xs" title="编辑" onClick={() => openEdit(m)}>
                        <Pencil size={11} />
                      </button>
                      <button type="button" className="btn btn-xs btn-danger" title="删除" onClick={() => handleDelete(m)}>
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
