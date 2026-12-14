import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Download,
  Eye,
  FileUp,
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

const SKILL_TEMPLATES: Array<{ label: string; code: string; name: string; desc: string; md: string }> = [
  {
    label: '空白规范模板',
    code: 'team-engineering-rule',
    name: '团队工程研发规范',
    desc: '定义适用场景、执行检查清单与产物标准',
    md: `---\nname: team-engineering-rule\ndescription: Standard engineering workflow skill\n---\n\n# 规范目标\n\n简述本 Skill 在何种场景下生效。\n\n## 执行步骤\n1. 阅读项目架构规范与上下文。\n2. 编写变更代码并补充单元测试。\n3. 执行完整构建与静态检查。\n`,
  },
  {
    label: '代码审查清单',
    code: 'code-review-checklist',
    name: '高危变更代码审查规范',
    desc: '重点检查并发安全、SQL 注入、越权与事务一致性',
    md: `---\nname: code-review-checklist\ndescription: Security and reliability review checklist\n---\n\n# 高危代码审查清单\n\n## 必查项\n- **SQL 安全**：所有数据库查询必须使用参数化绑定，严禁字符串拼接。\n- **鉴权与越权**：写接口必须校验租户/角色权限。\n- **并发与事务**：共享状态读写需加锁或使用数据库事务。\n- **测试覆盖**：核心分支与边界条件必须有自动化单测。\n`,
  },
  {
    label: 'CI/CD 发布规范',
    code: 'cicd-release-guide',
    name: 'CI/CD 自动化发布规范',
    desc: '指导 DevOps 机器人完成构建、冒烟检查与回滚准备',
    md: `---\nname: cicd-release-guide\ndescription: Automated CI/CD deployment runbook\n---\n\n# CI/CD 自动发布流程\n\n1. 先调用 \`jenkins_list_jobs\` 确认目标服务是否已有流水线。\n2. 触发构建前核对目标分支与变更 Diff。\n3. 调用 \`jenkins_get_build_status\` 轮询直至完成，并做 \`/health\` 冒烟验证。\n`,
  },
];

function SimpleMarkdownView({ content }: { content: string }) {
  const { frontmatter, body } = useMemo(() => {
    const trimmed = content.trim();
    if (trimmed.startsWith('---')) {
      const endIdx = trimmed.indexOf('\n---', 3);
      if (endIdx > 0) {
        const fm = trimmed.slice(3, endIdx).trim();
        const rest = trimmed.slice(endIdx + 4).trim();
        return { frontmatter: fm, body: rest };
      }
    }
    return { frontmatter: '', body: trimmed };
  }, [content]);

  const blocks = useMemo(() => {
    const lines = body.split('\n');
    const out: React.ReactNode[] = [];
    let inCode = false;
    let codeBuf: string[] = [];

    const flushCode = (key: number) => {
      out.push(
        <pre key={`code-${key}`} className="artifact-pre" style={{ margin: '6px 0' }}>
          {codeBuf.join('\n')}
        </pre>
      );
      codeBuf = [];
    };

    lines.forEach((line, idx) => {
      if (line.trim().startsWith('```')) {
        if (inCode) {
          flushCode(idx);
          inCode = false;
        } else {
          inCode = true;
        }
        return;
      }
      if (inCode) {
        codeBuf.push(line);
        return;
      }
      const t = line.trim();
      if (!t) {
        out.push(<div key={idx} style={{ height: 6 }} />);
      } else if (t.startsWith('### ')) {
        out.push(<h4 key={idx} style={{ margin: '10px 0 4px', fontSize: 13.5, color: 'var(--text)' }}>{t.slice(4)}</h4>);
      } else if (t.startsWith('## ')) {
        out.push(<h3 key={idx} style={{ margin: '12px 0 6px', fontSize: 14.5, color: 'var(--text)', borderBottom: '1px solid var(--border)', paddingBottom: 4 }}>{t.slice(3)}</h3>);
      } else if (t.startsWith('# ')) {
        out.push(<h2 key={idx} style={{ margin: '6px 0 8px', fontSize: 16, color: 'var(--text)' }}>{t.slice(2)}</h2>);
      } else if (/^(\d+\.|-|\*)\s+/.test(t)) {
        out.push(
          <div key={idx} style={{ paddingLeft: 12, fontSize: 13, lineHeight: 1.7, color: 'var(--text-secondary)' }}>
            {t}
          </div>
        );
      } else {
        out.push(
          <p key={idx} style={{ margin: '3px 0', fontSize: 13, lineHeight: 1.7, color: 'var(--text-secondary)' }}>
            {t}
          </p>
        );
      }
    });
    if (inCode && codeBuf.length > 0) flushCode(lines.length);
    return out;
  }, [body]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {frontmatter && (
        <div
          className="mono"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            background: 'var(--surface-elevated)',
            border: '1px solid var(--border)',
            fontSize: 11.5,
            color: 'var(--cyan)',
            whiteSpace: 'pre-wrap',
          }}
        >
          {frontmatter}
        </div>
      )}
      <div>{blocks}</div>
    </div>
  );
}

export function SkillsCenterView({ bots, canWrite, onDataChanged }: SkillsCenterViewProps) {
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<'rendered' | 'raw'>('rendered');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'BUILTIN' | 'CUSTOM'>('ALL');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Create/Edit modal (DevFlow-style Edit / Live Preview toggle + .md upload)
  const formRef = useRef<HTMLDialogElement | null>(null);
  const [editing, setEditing] = useState<SkillDefinition | null>(null);
  const [fName, setFName] = useState('');
  const [fCode, setFCode] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fScope, setFScope] = useState<Scope>('TEAM');
  const [fContent, setFContent] = useState('');
  const [previewMd, setPreviewMd] = useState(false);

  // Local import modal
  const importRef = useRef<HTMLDialogElement | null>(null);
  const [impPath, setImpPath] = useState('');
  const [impCode, setImpCode] = useState('');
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
    setFCode('');
    setFName('');
    setFDesc('');
    setFScope('TEAM');
    setFContent(SKILL_TEMPLATES[0].md);
    setPreviewMd(false);
    formRef.current?.showModal();
  };

  const openEdit = (sk: SkillDefinition) => {
    setEditing(sk);
    setFName(sk.name);
    setFCode(sk.code);
    setFDesc(sk.description || '');
    setFScope(sk.scope);
    setFContent(sk.contentMd);
    setPreviewMd(false);
    formRef.current?.showModal();
  };

  const handleUploadMdFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        const text = reader.result;
        setFContent(text);
        if (!fCode.trim()) {
          setFCode(file.name.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-'));
        }
        if (!fName.trim()) {
          const h1 = text.match(/^#\s+(.+)$/m);
          setFName(h1 ? h1[1].trim() : file.name.replace(/\.md$/i, ''));
        }
      }
    };
    reader.readAsText(file);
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
        body: JSON.stringify({ localPath: impPath.trim(), code: impCode.trim(), name: impName.trim(), scope: 'TEAM' }),
      });
      setImpPath('');
      setImpCode('');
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
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <strong>SKILL.md 规范正文</strong>
                  {active.description && <span className="muted" style={{ marginLeft: 10 }}>{active.description}</span>}
                </div>
                <div className="ws-pane-tabs">
                  <button type="button" className={`ws-tab ${detailMode === 'rendered' ? 'active' : ''}`} onClick={() => setDetailMode('rendered')}>
                    <Eye size={12} /> 阅读视图
                  </button>
                  <button type="button" className={`ws-tab ${detailMode === 'raw' ? 'active' : ''}`} onClick={() => setDetailMode('raw')}>
                    Markdown 源码
                  </button>
                </div>
              </div>
              {detailMode === 'rendered' ? (
                <SimpleMarkdownView content={active.contentMd} />
              ) : (
                <pre className="artifact-pre" style={{ lineHeight: 1.7 }}>{active.contentMd}</pre>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="ws-topbar">
            <div className="ws-topbar-left">
              <Sparkles size={15} />
              <h2 className="ws-title">Skills 技能集市（{skills.length}）</h2>
              <span className="muted">沉淀团队 SKILL.md 工程规范，支持实时预览、本地目录/文件导入与一键挂载机器人</span>
            </div>
            {canWrite && (
              <div className="ws-topbar-right">
                <button type="button" className="btn" onClick={() => importRef.current?.showModal()}>
                  <FolderInput size={13} /> 本地目录导入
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
                          阅读与挂载 <ArrowRight size={11} />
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

      {/* Create / Edit Skill Dialog (DevFlow-style Edit / Live Preview + Starter Templates + Upload .md) */}
      <dialog ref={formRef} className="ide-dialog" style={{ width: 'min(760px, calc(100vw - 24px))' }} onClick={(e) => e.target === formRef.current && formRef.current?.close()}>
        <form className="dialog-body" onSubmit={handleSave}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>{editing ? `编辑 Skill：${editing.name}` : '新建 Skill 规范'}</h3>
            {!editing && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {SKILL_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.code}
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      setFCode(tpl.code);
                      setFName(tpl.name);
                      setFDesc(tpl.desc);
                      setFContent(tpl.md);
                    }}
                  >
                    套用：{tpl.label}
                  </button>
                ))}
                <label className="btn btn-xs" style={{ cursor: 'pointer' }}>
                  <FileUp size={11} /> 上传 .md 文件
                  <input type="file" accept=".md,text/markdown,text/plain" style={{ display: 'none' }} onChange={handleUploadMdFile} />
                </label>
              </div>
            )}
          </div>

          <div className="field-row">
            <label className="field">
              <span>Skill 编码（唯一标识）</span>
              <input
                className="input mono"
                value={fCode}
                onChange={(e) => setFCode(e.target.value)}
                disabled={Boolean(editing)}
                placeholder="例如：java-code-review"
              />
            </label>
            <label className="field">
              <span>显示名称</span>
              <input
                className="input"
                value={fName}
                onChange={(e) => setFName(e.target.value)}
                placeholder="例如：Java 代码审查规范"
                required
              />
            </label>
          </div>
          <label className="field">
            <span>简介</span>
            <input className="input" value={fDesc} onChange={(e) => setFDesc(e.target.value)} placeholder="一句话说明该 Skill 的触发场景与价值..." />
          </label>
          <div className="field">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span>SKILL.md 正文（Markdown）</span>
              <div className="ws-pane-tabs">
                <button type="button" className={`ws-tab ${!previewMd ? 'active' : ''}`} onClick={() => setPreviewMd(false)}>
                  <Pencil size={11} /> 编辑
                </button>
                <button type="button" className={`ws-tab ${previewMd ? 'active' : ''}`} onClick={() => setPreviewMd(true)}>
                  <Eye size={11} /> 实时预览
                </button>
              </div>
            </div>
            {previewMd ? (
              <div
                style={{
                  padding: '12px 14px',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 7,
                  background: 'var(--code-bg)',
                  maxHeight: 340,
                  overflowY: 'auto',
                }}
              >
                <SimpleMarkdownView content={fContent} />
              </div>
            ) : (
              <textarea className="textarea" rows={12} value={fContent} onChange={(e) => setFContent(e.target.value)} required />
            )}
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => formRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">保存 Skill</button>
          </div>
        </form>
      </dialog>

      {/* Local Import SKILL.md Dialog */}
      <dialog ref={importRef} className="ide-dialog" onClick={(e) => e.target === importRef.current && importRef.current?.close()}>
        <form className="dialog-body" onSubmit={handleImportLocal}>
          <h3>从本地目录导入 SKILL.md</h3>
          <p className="muted" style={{ margin: 0 }}>
            支持填写本机或服务器上的 Skill 目录（自动读取其中的 <code>SKILL.md</code>）或 <code>.md</code> 文件绝对路径。
          </p>
          <label className="field">
            <span>本地目录或 SKILL.md 绝对路径</span>
            <input className="input mono" value={impPath} onChange={(e) => setImpPath(e.target.value)} placeholder="/Users/yourname/.claude/skills/my-skill" required />
          </label>
          <div className="field-row">
            <label className="field">
              <span>自定义编码（留空自动取目录名）</span>
              <input className="input mono" value={impCode} onChange={(e) => setImpCode(e.target.value)} placeholder="可选" />
            </label>
            <label className="field">
              <span>显示名称（选填）</span>
              <input className="input" value={impName} onChange={(e) => setImpName(e.target.value)} placeholder="可选" />
            </label>
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => importRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">开始导入</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
