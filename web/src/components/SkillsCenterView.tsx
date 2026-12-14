import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Download,
  FolderInput,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, Scope, SkillDefinition } from '../types';

interface SkillsCenterViewProps {
  bots: BotAgent[];
  canWrite: boolean;
  onDataChanged: () => void;
}

export function SkillsCenterView({ bots, canWrite, onDataChanged }: SkillsCenterViewProps) {
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'BUILTIN' | 'CUSTOM'>('ALL');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Create/Edit modal
  const formRef = useRef<HTMLDialogElement | null>(null);
  const [editing, setEditing] = useState<SkillDefinition | null>(null);
  const [fName, setFName] = useState('');
  const [fCode, setFCode] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fScope, setFScope] = useState<Scope>('TEAM');
  const [fContent, setFContent] = useState('');

  // Local import modal
  const importRef = useRef<HTMLDialogElement | null>(null);
  const [impPath, setImpPath] = useState('');
  const [impName, setImpName] = useState('');

  const load = async () => {
    try {
      const list = await fetchAPI<SkillDefinition[]>('/api/v1/skills');
      setSkills(list);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载 Skills 失败');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const flash = (m: string) => {
    setErr(null);
    setMsg(m);
    setTimeout(() => setMsg((cur) => (cur === m ? null : cur)), 3500);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      if (filter === 'BUILTIN' && !s.builtin) return false;
      if (filter === 'CUSTOM' && s.builtin) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q)
      );
    });
  }, [skills, filter, query]);

  const active = skills.find((s) => s.uid === selectedUid) || null;

  const mountedBotsOf = (skillUid: string) =>
    bots.filter((b) =>
      (b.skillUidsCsv || '')
        .split(',')
        .map((x) => x.trim())
        .includes(skillUid)
    );

  const openCreate = () => {
    setEditing(null);
    setFName('');
    setFCode('');
    setFDesc('');
    setFScope('TEAM');
    setFContent('# Skill 规范说明\n\n## 执行步骤\n1. ...\n2. ...\n');
    formRef.current?.showModal();
  };

  const openEdit = (sk: SkillDefinition) => {
    setEditing(sk);
    setFName(sk.name);
    setFCode(sk.code);
    setFDesc(sk.description || '');
    setFScope(sk.scope);
    setFContent(sk.contentMd);
    formRef.current?.showModal();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fName.trim() || !fContent.trim()) return;
    try {
      if (editing) {
        await fetchAPI(`/api/v1/skills/${editing.uid}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: fName.trim(), description: fDesc.trim(), contentMd: fContent.trim() }),
        });
        flash('Skill 已更新');
      } else {
        const created = await fetchAPI<SkillDefinition>('/api/v1/skills', {
          method: 'POST',
          body: JSON.stringify({
            name: fName.trim(),
            code: fCode.trim(),
            description: fDesc.trim(),
            scope: fScope,
            contentMd: fContent.trim(),
          }),
        });
        setSelectedUid(created.uid);
        flash('Skill 创建成功');
      }
      formRef.current?.close();
      await load();
      onDataChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存 Skill 失败');
    }
  };

  const handleImportLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!impPath.trim()) return;
    try {
      const saved = await fetchAPI<SkillDefinition>('/api/v1/skills/import-local', {
        method: 'POST',
        body: JSON.stringify({ localPath: impPath.trim(), name: impName.trim(), scope: 'TEAM' }),
      });
      setImpPath('');
      setImpName('');
      importRef.current?.close();
      await load();
      setSelectedUid(saved.uid);
      flash(`已从本地导入 SKILL.md：${saved.name}`);
      onDataChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '导入本地 SKILL.md 失败');
    }
  };

  const handleToggleBotMount = async (bot: BotAgent, skillUid: string) => {
    const cur = (bot.skillUidsCsv || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const next = cur.includes(skillUid) ? cur.filter((x) => x !== skillUid) : [...cur, skillUid];
    await fetchAPI(`/api/v1/bots/${bot.uid}`, {
      method: 'PATCH',
      body: JSON.stringify({ skillUidsCsv: next.join(',') }),
    });
    flash(`已${cur.includes(skillUid) ? '取消挂载' : '挂载'}到「${bot.name}」`);
    onDataChanged();
  };

  const handleDownload = (sk: SkillDefinition) => {
    const blob = new Blob([sk.contentMd], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sk.code || 'SKILL'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDelete = async (sk: SkillDefinition) => {
    await fetchAPI(`/api/v1/skills/${sk.uid}`, { method: 'DELETE' });
    setSelectedUid(null);
    await load();
    onDataChanged();
    flash(`已删除 Skill「${sk.name}」`);
  };

  return (
    <div className="page-shell">
      {active ? (
        <>
          <div className="ws-topbar">
            <div className="ws-topbar-left">
              <button type="button" className="btn btn-xs" onClick={() => setSelectedUid(null)}>
                <ArrowLeft size={12} /> 返回 Skills 集市
              </button>
              <h2 className="ws-title">{active.name}</h2>
              <span className="pill mono">{active.code}</span>
              <span className={`pill ${active.builtin ? 'is-cyan' : 'is-blue'}`}>
                {active.builtin ? '系统内置' : active.sourceType === 'LOCAL_IMPORT' ? '本地导入' : '团队沉淀'}
              </span>
            </div>
            <div className="ws-topbar-right">
              <button type="button" className="btn btn-xs" onClick={() => handleDownload(active)}>
                <Download size={12} /> 下载 SKILL.md
              </button>
              {canWrite && (
                <>
                  <button type="button" className="btn btn-ink btn-xs" onClick={() => openEdit(active)}>
                    <Pencil size={12} /> 编辑内容
                  </button>
                  {!active.builtin && (
                    <button type="button" className="btn btn-danger btn-xs" onClick={() => handleDelete(active)}>
                      <Trash2 size={12} /> 删除
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
          {err && <div className="alert-strip">{err}</div>}

          <div className="page-scroll">
            <div className="panel-box">
              <strong>一键挂载到角色机器人（生效后自动注入该机器人的 System Prompt 与本地 Worktree）</strong>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {bots.map((b) => {
                  const isMounted = (b.skillUidsCsv || '')
                    .split(',')
                    .map((s) => s.trim())
                    .includes(active.uid);
                  return (
                    <button
                      key={b.uid}
                      type="button"
                      disabled={!canWrite}
                      className={`btn btn-xs ${isMounted ? 'btn-ink' : ''}`}
                      onClick={() => handleToggleBotMount(b, active.uid)}
                    >
                      {isMounted ? '✓ ' : '+ '}
                      {b.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="panel-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>SKILL.md 规范正文</strong>
                <span className="muted">{active.description}</span>
              </div>
              <pre className="artifact-pre" style={{ lineHeight: 1.7 }}>{active.contentMd}</pre>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="ws-topbar">
            <div className="ws-topbar-left">
              <Sparkles size={15} />
              <h2 className="ws-title">Skills 技能集市（{skills.length}）</h2>
              <span className="muted">点击任意卡片查看全文、一键挂载到机器人或下载 SKILL.md</span>
            </div>
            {canWrite && (
              <div className="ws-topbar-right">
                <button type="button" className="btn" onClick={() => importRef.current?.showModal()}>
                  <FolderInput size={13} /> 本地导入 SKILL.md
                </button>
                <button type="button" className="btn btn-ink" onClick={openCreate}>
                  <Plus size={13} /> 新建 Skill
                </button>
              </div>
            )}
          </div>

          {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
          {err && <div className="alert-strip">{err}</div>}

          <div className="page-scroll">
            <div className="catalog-toolbar">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <div className="sidebar-search" style={{ width: 260 }}>
                  <Search size={13} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索 Skill 名称、编码或说明..." />
                </div>
                <div className="ws-pane-tabs">
                  {([
                    ['ALL', `全部 (${skills.length})`],
                    ['BUILTIN', `内置规范 (${skills.filter((s) => s.builtin).length})`],
                    ['CUSTOM', `团队沉淀 (${skills.filter((s) => !s.builtin).length})`],
                  ] as const).map(([k, lbl]) => (
                    <button key={k} type="button" className={`ws-tab ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="empty-state">
                <Sparkles size={26} />
                <span>没有匹配的 Skill</span>
              </div>
            ) : (
              <div className="catalog-grid">
                {filtered.map((sk) => {
                  const mountedCount = mountedBotsOf(sk.uid).length;
                  return (
                    <article key={sk.uid} className="catalog-card" onClick={() => setSelectedUid(sk.uid)}>
                      <div className="catalog-card-head">
                        <div className="catalog-icon">
                          {sk.builtin ? <BookOpen size={16} /> : <Sparkles size={16} />}
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {sk.name}
                          </div>
                          <div className="mono muted" style={{ fontSize: 11 }}>{sk.code}</div>
                        </div>
                        <span className={`pill ${sk.builtin ? 'is-cyan' : 'is-blue'}`}>
                          {sk.builtin ? '内置' : '团队'}
                        </span>
                      </div>
                      <p className="catalog-desc">{sk.description || '点击查看详细 Markdown 规范内容'}</p>
                      <div className="catalog-foot">
                        <span>已挂载 {mountedCount} 个机器人</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          详情与挂载 <ArrowRight size={11} />
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* Create / Edit Skill Dialog */}
      <dialog ref={formRef} className="ide-dialog" style={{ width: 'min(680px, calc(100vw - 24px))' }} onClick={(e) => e.target === formRef.current && formRef.current?.close()}>
        <form className="dialog-body" onSubmit={handleSave}>
          <h3>{editing ? `编辑 Skill：${editing.name}` : '新建 Skill 规范'}</h3>
          <div className="field-row">
            <label className="field">
              <span>Skill 名称</span>
              <input className="input" value={fName} onChange={(e) => setFName(e.target.value)} placeholder="如：Go 并发安全与单测规范" required />
            </label>
            {!editing && (
              <label className="field">
                <span>编码 (code)</span>
                <input className="input mono" value={fCode} onChange={(e) => setFCode(e.target.value)} placeholder="go-race-tdd" />
              </label>
            )}
          </div>
          <label className="field">
            <span>简短说明</span>
            <input className="input" value={fDesc} onChange={(e) => setFDesc(e.target.value)} placeholder="一句话说明该 Skill 的触发场景与价值..." />
          </label>
          <label className="field">
            <span>SKILL.md 正文（Markdown）</span>
            <textarea className="textarea" rows={11} value={fContent} onChange={(e) => setFContent(e.target.value)} required />
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => formRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">保存 Skill</button>
          </div>
        </form>
      </dialog>

      {/* Local Import SKILL.md Dialog */}
      <dialog ref={importRef} className="ide-dialog" onClick={(e) => e.target === importRef.current && importRef.current?.close()}>
        <form className="dialog-body" onSubmit={handleImportLocal}>
          <h3>从本机目录导入 SKILL.md</h3>
          <p className="muted" style={{ margin: 0 }}>
            支持直接填本机某个 Skill 目录路径（自动读取其中的 <code>SKILL.md</code>）或具体的 <code>.md</code> 文件路径。
          </p>
          <label className="field">
            <span>本地路径</span>
            <input className="input mono" value={impPath} onChange={(e) => setImpPath(e.target.value)} placeholder="~/.gemini/config/skills/your-skill/SKILL.md" required />
          </label>
          <label className="field">
            <span>自定义名称（可选，留空自动取目录/文件名）</span>
            <input className="input" value={impName} onChange={(e) => setImpName(e.target.value)} placeholder="可选" />
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => importRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">立即导入</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
