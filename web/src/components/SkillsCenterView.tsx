import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ClipboardPaste,
  Download,
  Eye,
  FileUp,
  FolderInput,
  FolderOpen,
  Loader2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, Scope, SkillDefinition } from '../types';

function slugifySkillCode(raw: string): string {
  const ascii = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return ascii.slice(0, 48);
}

function unquoteYaml(val: string): string {
  const s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseSkillMarkdown(raw: string): { code: string; name: string; description: string } {
  const text = (raw || '').replace(/\r\n/g, '\n').trim();
  if (!text) return { code: '', name: '', description: '' };

  let fmName = '';
  let fmDesc = '';
  let body = text;

  if (text.startsWith('---\n')) {
    const endIdx = text.indexOf('\n---', 3);
    if (endIdx > 0) {
      const fmBlock = text.slice(4, endIdx);
      body = text.slice(endIdx + 4).trim();
      const lines = fmBlock.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(/^(name|title|description)\s*:\s*(.*)$/i);
        if (!m) continue;
        const key = m[1].toLowerCase();
        let val = m[2].trim();
        if (val === '|' || val === '>' || val === '|-' || val === '>-' || val === '') {
          const buf: string[] = [];
          while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
            i++;
            const nextTrim = lines[i].trim();
            if (nextTrim) buf.push(nextTrim);
          }
          val = buf.join(' ');
        } else {
          val = unquoteYaml(val);
        }
        if ((key === 'name' || key === 'title') && !fmName) fmName = val;
        if (key === 'description' && !fmDesc) fmDesc = val;
      }
    }
  }

  const h1Match = body.match(/^#\s+(.+)$/m);
  const h1 = h1Match ? h1Match[1].trim() : '';

  let firstPara = '';
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('```') || t.startsWith('---')) continue;
    firstPara = t.replace(/^[-*>\d.]+\s*/, '').trim();
    if (firstPara) break;
  }

  const name = h1 || fmName || firstPara.slice(0, 32) || '未命名 Skill';
  const code = slugifySkillCode(fmName || h1) || `skill-${Math.random().toString(36).slice(2, 8)}`;
  const description = (fmDesc || firstPara).slice(0, 160);
  return { code, name, description };
}

interface SkillsCenterViewProps {
  bots: BotAgent[];
  canWrite?: boolean;
  onDataChanged: () => void;
}

const SKILL_TEMPLATES: Array<{ label: string; code: string; name: string; desc: string; md: string }> = [
  {
    label: '空白规范模板',
    code: 'engineering-rule',
    name: '工程研发规范',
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

export function SkillsCenterView({ bots, canWrite = true, onDataChanged }: SkillsCenterViewProps) {
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<'rendered' | 'raw'>('rendered');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'BUILTIN' | 'CUSTOM'>('ALL');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Create/Edit modal (Edit / Live Preview toggle + .md upload)
  const formRef = useRef<HTMLDialogElement | null>(null);
  const [editing, setEditing] = useState<SkillDefinition | null>(null);
  const [fName, setFName] = useState('');
  const [fCode, setFCode] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fScope, setFScope] = useState<Scope>('PERSONAL');
  const [fContent, setFContent] = useState('');
  const [previewMd, setPreviewMd] = useState(false);

  // Unified Import modal (Paste Markdown Direct Import | Local Directory/File Import)
  const importRef = useRef<HTMLDialogElement | null>(null);
  const [importTab, setImportTab] = useState<'paste' | 'local'>('paste');
  const [pasteMd, setPasteMd] = useState('');
  const [importing, setImporting] = useState(false);
  const [pickingPath, setPickingPath] = useState(false);
  const [mountingBotUid, setMountingBotUid] = useState<string | null>(null);
  const [impPath, setImpPath] = useState('');
  const [impCode, setImpCode] = useState('');
  const [impName, setImpName] = useState('');

  const parsedPaste = useMemo(() => parseSkillMarkdown(pasteMd), [pasteMd]);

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
    setFScope('PERSONAL');
    setFContent('');
    setPreviewMd(false);
    formRef.current?.showModal();
  };

  const openImport = (tab: 'paste' | 'local') => {
    setImportTab(tab);
    setErr(null);
    if (tab === 'paste') setPasteMd('');
    importRef.current?.showModal();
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
        const parsed = parseSkillMarkdown(text);
        setFContent(text);
        if (!fCode.trim()) {
          setFCode(parsed.code || slugifySkillCode(file.name.replace(/\.md$/i, '')));
        }
        if (!fName.trim()) {
          setFName(parsed.name || file.name.replace(/\.md$/i, ''));
        }
        if (!fDesc.trim() && parsed.description) {
          setFDesc(parsed.description);
        }
      }
    };
    reader.readAsText(file);
  };

  const handlePasteContentChange = (text: string) => {
    setFContent(text);
    if (!editing && text.trim().length > 10) {
      const parsed = parseSkillMarkdown(text);
      if (!fName.trim() && parsed.name) setFName(parsed.name);
      if (!fCode.trim() && parsed.code) setFCode(parsed.code);
      if (!fDesc.trim() && parsed.description) setFDesc(parsed.description);
    }
  };

  const handleDirectPasteImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteMd.trim() || importing) return;
    setImporting(true);
    setErr(null);
    try {
      const parsed = parseSkillMarkdown(pasteMd);
      const saved = await fetchAPI<SkillDefinition>('/api/v1/skills', {
        method: 'POST',
        body: JSON.stringify({
          name: parsed.name,
          code: parsed.code,
          description: parsed.description,
          scope: 'PERSONAL',
          contentMd: pasteMd.trim(),
        }),
      });
      setPasteMd('');
      importRef.current?.close();
      await load();
      setSelectedUid(saved.uid);
      flash(`已自动解析并导入 Skill：${saved.name}`);
      onDataChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '导入 Skill Markdown 失败');
    } finally {
      setImporting(false);
    }
  };

  const handlePickLocalSkillPath = async (mode: 'directory' | 'file') => {
    if (pickingPath) return;
    setPickingPath(true);
    setErr(null);
    try {
      const res = await fetchAPI<{ cancelled?: boolean; path?: string }>('/api/v1/system/pick-directory', {
        method: 'POST',
        body: JSON.stringify({
          mode,
          prompt: mode === 'file' ? '选择 SKILL.md 文件' : '选择包含 SKILL.md 的目录',
        }),
      });
      if (!res.cancelled && res.path) {
        setImpPath(res.path);
      }
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '打开系统选择器失败');
    } finally {
      setPickingPath(false);
    }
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
        await fetchAPI<SkillDefinition>('/api/v1/skills', {
          method: 'POST',
          body: JSON.stringify({
            name: fName.trim(),
            code: fCode.trim(),
            description: fDesc.trim(),
            scope: fScope,
            contentMd: fContent.trim(),
          }),
        });
        flash('Skill 创建成功');
      }
      formRef.current?.close();
      setSelectedUid(null);
      await load();
      onDataChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存 Skill 失败');
    }
  };

  const handleImportLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!impPath.trim() || importing) return;
    setImporting(true);
    setErr(null);
    try {
      const saved = await fetchAPI<SkillDefinition>('/api/v1/skills/import-local', {
        method: 'POST',
        body: JSON.stringify({ localPath: impPath.trim(), code: impCode.trim(), name: impName.trim(), scope: 'PERSONAL' }),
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
    } finally {
      setImporting(false);
    }
  };

  const handleToggleBotMount = async (bot: BotAgent, skillUid: string) => {
    if (mountingBotUid) return;
    setMountingBotUid(bot.uid);
    setErr(null);
    try {
      const cur = (bot.skillUidsCsv || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const isRemoving = cur.includes(skillUid);
      const next = isRemoving ? cur.filter((x) => x !== skillUid) : [...cur, skillUid];
      await fetchAPI(`/api/v1/bots/${bot.uid}`, {
        method: 'PATCH',
        body: JSON.stringify({ skillUidsCsv: next.join(',') }),
      });
      const isCodex = (bot.provider || '').toLowerCase() === 'codex';
      flash(
        `已${isRemoving ? '取消挂载' : '挂载'}到「${bot.name}」${isCodex ? '（已同步至 ~/.codex/skills）' : ''}`,
      );
      onDataChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : `更新「${bot.name}」Skill 挂载失败`);
    } finally {
      setMountingBotUid(null);
    }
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
              {active.builtin && <span className="pill is-cyan">系统内置</span>}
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
              <strong>一键挂载到角色机器人（生效后自动注入 System Prompt，Codex 会同步写入 ~/.codex/skills）</strong>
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
                      disabled={!canWrite || mountingBotUid === b.uid}
                      className={`btn btn-xs ${isMounted ? 'btn-ink' : ''}`}
                      onClick={() => handleToggleBotMount(b, active.uid)}
                    >
                      {mountingBotUid === b.uid ? <Loader2 size={11} className="spin" /> : isMounted ? '✓ ' : '+ '}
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
              <span className="muted">管理 SKILL.md 技能规范，支持粘贴 Markdown 一键导入、本地读取与挂载机器人</span>
            </div>
            {canWrite && (
              <div className="ws-topbar-right">
                <button type="button" className="btn btn-xs" onClick={() => openImport('local')}>
                  <FolderInput size={12} /> 本地导入
                </button>
                <button type="button" className="btn btn-xs" onClick={() => openImport('paste')}>
                  <ClipboardPaste size={12} /> 粘贴 MD 导入
                </button>
                <button type="button" className="btn btn-ink btn-xs" onClick={openCreate}>
                  <Plus size={12} /> 新建 Skill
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
                    ['CUSTOM', `自定义 (${skills.filter((s) => !s.builtin).length})`],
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
                        {sk.builtin && <span className="pill is-cyan">内置</span>}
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
              <textarea
                className="textarea"
                rows={12}
                placeholder="直接粘贴 SKILL.md 源码，将自动提取名称、编码与说明..."
                value={fContent}
                onChange={(e) => handlePasteContentChange(e.target.value)}
                required
              />
            )}
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => formRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">保存 Skill</button>
          </div>
        </form>
      </dialog>

      {/* Unified Import SKILL.md Dialog (Paste MD Direct Import | Local Directory/File Picker) */}
      <dialog ref={importRef} className="ide-dialog" style={{ width: 'min(680px, calc(100vw - 24px))' }} onClick={(e) => e.target === importRef.current && importRef.current?.close()}>
        <div className="dialog-body">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>导入 SKILL.md</h3>
            <div className="ws-pane-tabs">
              <button
                type="button"
                className={`ws-tab ${importTab === 'paste' ? 'active' : ''}`}
                onClick={() => setImportTab('paste')}
              >
                <ClipboardPaste size={12} /> 粘贴 MD 直导
              </button>
              <button
                type="button"
                className={`ws-tab ${importTab === 'local' ? 'active' : ''}`}
                onClick={() => setImportTab('local')}
              >
                <FolderInput size={12} /> 本地目录 / 文件
              </button>
            </div>
          </div>

          {importTab === 'paste' ? (
            <form style={{ display: 'flex', flexDirection: 'column', gap: 12 }} onSubmit={handleDirectPasteImport}>
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                直接把 <code>SKILL.md</code> 完整源码粘贴到下方，系统会自动从 YAML Frontmatter（<code>name</code> / <code>description</code>）或标题中提取元信息并一键导入，无需手动填表。
              </p>
              <textarea
                className="textarea mono"
                rows={12}
                placeholder={`---\nname: my-awesome-skill\ndescription: 一句话描述本 Skill 的用途与触发时机\n---\n\n# 技能标题\n\n在这里粘贴 SKILL.md 源码...`}
                value={pasteMd}
                onChange={(e) => setPasteMd(e.target.value)}
                required
                autoFocus
              />
              {pasteMd.trim() && (
                <div className="skill-parse-preview">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="pill is-green">自动识别</span>
                    <strong>{parsedPaste.name}</strong>
                    <span className="pill mono">{parsedPaste.code}</span>
                  </div>
                  {parsedPaste.description && (
                    <div className="muted" style={{ fontSize: 11.5 }}>{parsedPaste.description}</div>
                  )}
                </div>
              )}
              <div className="dialog-foot">
                <button type="button" className="btn" onClick={() => importRef.current?.close()}>取消</button>
                <button type="submit" className="btn btn-ink" disabled={importing || !pasteMd.trim()}>
                  {importing ? <Loader2 size={12} className="spin" /> : <ClipboardPaste size={12} />}
                  {importing ? '导入中...' : '直接导入 Skill'}
                </button>
              </div>
            </form>
          ) : (
            <form style={{ display: 'flex', flexDirection: 'column', gap: 12 }} onSubmit={handleImportLocal}>
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                选择本机包含 <code>SKILL.md</code> 的技能目录，或直接选择 <code>.md</code> 文件一键导入。
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={pickingPath}
                  onClick={() => handlePickLocalSkillPath('directory')}
                >
                  {pickingPath ? <Loader2 size={12} className="spin" /> : <FolderOpen size={12} />}
                  选择技能目录
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={pickingPath}
                  onClick={() => handlePickLocalSkillPath('file')}
                >
                  <FileUp size={12} /> 选择 .md 文件
                </button>
              </div>
              <label className="field">
                <span>已选路径（也支持手动粘贴）</span>
                <input
                  className="input mono"
                  value={impPath}
                  onChange={(e) => setImpPath(e.target.value)}
                  placeholder="点击上方按钮选择目录或 SKILL.md 文件"
                  required
                />
              </label>
              <div className="dialog-foot">
                <button type="button" className="btn" onClick={() => importRef.current?.close()}>取消</button>
                <button type="submit" className="btn btn-ink" disabled={importing || !impPath.trim()}>
                  {importing ? '导入中...' : '开始导入'}
                </button>
              </div>
            </form>
          )}
        </div>
      </dialog>
    </div>
  );
}
