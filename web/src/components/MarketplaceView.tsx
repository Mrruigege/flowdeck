import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  BookOpen,
  Bot,
  Download,
  Package,
  Plus,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type {
  BotAgent,
  ImportPackSummary,
  MemoryItem,
  NotificationChannel,
  Scope,
  SkillDefinition,
} from '../types';

interface MarketplaceViewProps {
  section: 'bots' | 'memories' | 'packs_channels';
  activeScope?: 'PERSONAL' | 'TEAM';
  bots: BotAgent[];
  memories: MemoryItem[];
  canWrite: boolean;
  onDataChanged: () => void;
}

export function MarketplaceView({ section, activeScope = 'TEAM', bots, memories, canWrite, onDataChanged }: MarketplaceViewProps) {
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Bot Modal
  const botModalRef = useRef<HTMLDialogElement | null>(null);
  const [botName, setBotName] = useState('');
  const [botRoleKey, setBotRoleKey] = useState('local-coder');
  const [botKind, setBotKind] = useState<BotAgent['executorKind']>(
    activeScope === 'PERSONAL' ? 'local_cli' : 'builtin_api',
  );
  const [botProvider, setBotProvider] = useState(activeScope === 'PERSONAL' ? 'claude' : 'openai');
  const [botModel, setBotModel] = useState('gpt-4o-mini');
  const [botApiKeyEnv, setBotApiKeyEnv] = useState('OPENAI_API_KEY');
  const [botDesc, setBotDesc] = useState('');

  // Memory Modal + Filter
  const memModalRef = useRef<HTMLDialogElement | null>(null);
  const [memFilter, setMemFilter] = useState<'ALL' | 'TEAM_GLOBAL' | 'TEAM_PROJECT' | 'PERSONAL'>('ALL');
  const [memLayer, setMemLayer] = useState<'PERSONAL' | 'TEAM_PROJECT' | 'TEAM_GLOBAL'>('TEAM_PROJECT');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');

  // Pack & Channel
  const [packScope, setPackScope] = useState<'ALL' | Scope>('ALL');
  const [packImportScope, setPackImportScope] = useState<Scope>('TEAM');
  const [packJSON, setPackJSON] = useState('');
  const [chProvider, setChProvider] = useState<'feishu' | 'wecom' | 'dingtalk' | 'slack' | 'webhook'>('feishu');
  const [chName, setChName] = useState('');
  const [chURL, setChURL] = useState('');
  const [chEvents, setChEvents] = useState('gate_waiting,done,error');

  const loadAux = async () => {
    try {
      const [sk, chs] = await Promise.all([
        fetchAPI<SkillDefinition[]>('/api/v1/skills'),
        fetchAPI<NotificationChannel[]>('/api/v1/channels'),
      ]);
      setSkills(sk);
      setChannels(chs);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载辅助数据失败');
    }
  };

  useEffect(() => {
    loadAux();
  }, [section]);

  const flash = (m: string) => {
    setErr(null);
    setMsg(m);
    setTimeout(() => setMsg((cur) => (cur === m ? null : cur)), 3500);
  };

  const handleCreateBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botName.trim() || !botRoleKey.trim()) return;
    try {
      await fetchAPI('/api/v1/bots', {
        method: 'POST',
        body: JSON.stringify({
          scope: activeScope,
          name: botName.trim(),
          roleKey: botRoleKey.trim(),
          description: botDesc.trim(),
          executorKind: botKind,
          provider: botProvider.trim(),
          model: botModel.trim(),
          apiKeyEnv: botApiKeyEnv.trim(),
        }),
      });
      setBotName('');
      setBotDesc('');
      botModalRef.current?.close();
      flash('已新增角色机器人');
      onDataChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '新增机器人失败');
    }
  };

  const toggleBotSkill = async (bot: BotAgent, skillUid: string) => {
    const cur = (bot.skillUidsCsv || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const next = cur.includes(skillUid) ? cur.filter((x) => x !== skillUid) : [...cur, skillUid];
    await fetchAPI(`/api/v1/bots/${bot.uid}`, {
      method: 'PATCH',
      body: JSON.stringify({ skillUidsCsv: next.join(',') }),
    });
    flash(`已更新「${bot.name}」的 Skill 挂载`);
    onDataChanged();
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memTitle.trim() || !memContent.trim()) return;
    await fetchAPI('/api/v1/memories', {
      method: 'POST',
      body: JSON.stringify({
        scope: memLayer === 'PERSONAL' ? 'PERSONAL' : 'TEAM',
        layer: memLayer,
        title: memTitle.trim(),
        content: memContent.trim(),
        pinned: true,
      }),
    });
    setMemTitle('');
    setMemContent('');
    memModalRef.current?.close();
    flash('已写入三层记忆库');
    onDataChanged();
  };

  const handlePromoteMemory = async (uid: string) => {
    await fetchAPI(`/api/v1/memories/${uid}/promote`, { method: 'POST', body: '{}' });
    flash('已沉淀到团队项目记忆（TEAM_PROJECT）');
    onDataChanged();
  };

  const handleExportPack = async () => {
    const pack = await fetchAPI<Record<string, unknown>>(`/api/v1/packs/export?scope=${packScope}&name=FlowDeck-${packScope}`);
    const pretty = JSON.stringify(pack, null, 2);
    setPackJSON(pretty);
    const blob = new Blob([pretty], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flowdeck-pack-${packScope.toLowerCase()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    flash('已导出 Workflow Pack JSON 并下载');
  };

  const handleImportPack = async () => {
    if (!packJSON.trim()) return;
    try {
      const parsed = JSON.parse(packJSON);
      const res = await fetchAPI<ImportPackSummary>('/api/v1/packs/import', {
        method: 'POST',
        body: JSON.stringify({ targetScope: packImportScope, pack: parsed }),
      });
      flash(`导入完成：模板 ${res.importedTemplates} · 机器人 ${res.importedBots} · 记忆 ${res.importedMemories} · MCP ${res.importedMcpTools}`);
      await loadAux();
      onDataChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '导入 Pack 失败');
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chName.trim() || !chURL.trim()) return;
    await fetchAPI('/api/v1/channels', {
      method: 'POST',
      body: JSON.stringify({
        provider: chProvider,
        name: chName.trim(),
        webhookUrl: chURL.trim(),
        eventsCsv: chEvents.trim() || 'gate_waiting,done,error',
      }),
    });
    setChName('');
    setChURL('');
    flash('已添加外部通知渠道');
    await loadAux();
  };

  // ==================== Section 1: Hybrid Bots Pool ====================
  if (section === 'bots') {
    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <Bot size={15} />
            <h2 className="ws-title">混合执行机器人池（{bots.length}）</h2>
            <span className="muted">统一调度云端 API、本机 CLI（Claude Code / Codex）、Ollama 与远程 Runner</span>
          </div>
          {canWrite && (
            <button type="button" className="btn btn-ink" onClick={() => botModalRef.current?.showModal()}>
              <Plus size={13} /> 新增角色机器人
            </button>
          )}
        </div>

        {err && <div className="alert-strip">{err}</div>}
        {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}

        <div className="page-scroll">
          <div className="catalog-grid">
            {bots.map((b) => {
              const mounted = (b.skillUidsCsv || '').split(',').map((s) => s.trim()).filter(Boolean);
              return (
                <div key={b.uid} className="panel-box" style={{ gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <div className="catalog-icon">
                        <Bot size={16} />
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13.5 }}>{b.name}</div>
                        <div className="mono muted" style={{ fontSize: 11 }}>role:{b.roleKey}</div>
                      </div>
                    </div>
                    <span className={`pill ${b.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>{b.scope}</span>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className="pill is-cyan mono">{b.executorKind}</span>
                    {b.provider && <span className="pill mono">{b.provider}{b.model ? `/${b.model}` : ''}</span>}
                    {b.apiKeyEnv && <span className="pill mono">env:{b.apiKeyEnv}</span>}
                  </div>

                  {b.description && <div className="muted" style={{ fontSize: 12 }}>{b.description}</div>}

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                    <span className="muted" style={{ fontSize: 11 }}>已挂载 Skills（点击快速切换）：</span>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {skills.map((sk) => {
                        const isMounted = mounted.includes(sk.uid);
                        return (
                          <button
                            key={sk.uid}
                            type="button"
                            disabled={!canWrite}
                            className={`btn btn-xs ${isMounted ? 'btn-ink' : ''}`}
                            onClick={() => toggleBotSkill(b, sk.uid)}
                          >
                            {isMounted ? '✓ ' : '+ '}
                            {sk.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <dialog ref={botModalRef} className="ide-dialog" onClick={(e) => e.target === botModalRef.current && botModalRef.current?.close()}>
          <form className="dialog-body" onSubmit={handleCreateBot}>
            <h3>新增混合执行角色机器人</h3>
            <div className="field-row">
              <label className="field">
                <span>机器人名称</span>
                <input className="input" value={botName} onChange={(e) => setBotName(e.target.value)} placeholder="如：前端专家 / 架构师" required />
              </label>
              <label className="field">
                <span>流程角色标识 (roleKey)</span>
                <input className="input mono" value={botRoleKey} onChange={(e) => setBotRoleKey(e.target.value)} placeholder="frontend-expert" required />
              </label>
            </div>
            <div className="field-row">
              <label className="field">
                <span>执行器引擎</span>
                <select className="select" value={botKind} onChange={(e) => setBotKind(e.target.value as BotAgent['executorKind'])}>
                  <option value="builtin_api">builtin_api（云端 API）</option>
                  <option value="local_cli">local_cli（本机 CLI 如 Claude/Codex）</option>
                  <option value="local_ollama">local_ollama（本机 Ollama）</option>
                  <option value="remote_runner">remote_runner（内网 Runner）</option>
                </select>
              </label>
              <label className="field">
                <span>Provider</span>
                <input className="input" value={botProvider} onChange={(e) => setBotProvider(e.target.value)} placeholder="openai / anthropic / claude" />
              </label>
            </div>
            <div className="field-row">
              <label className="field">
                <span>模型名称</span>
                <input className="input mono" value={botModel} onChange={(e) => setBotModel(e.target.value)} placeholder="gpt-4o / claude-sonnet-4" />
              </label>
              <label className="field">
                <span>API Key 环境变量名（绝不明文入库）</span>
                <input className="input mono" value={botApiKeyEnv} onChange={(e) => setBotApiKeyEnv(e.target.value)} placeholder="OPENAI_API_KEY" />
              </label>
            </div>
            <label className="field">
              <span>职责描述</span>
              <input className="input" value={botDesc} onChange={(e) => setBotDesc(e.target.value)} placeholder="简述该角色擅长的开发或评审任务" />
            </label>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => botModalRef.current?.close()}>取消</button>
              <button type="submit" className="btn btn-ink">创建机器人</button>
            </div>
          </form>
        </dialog>
      </div>
    );
  }

  // ==================== Section 2: Three-Layer Memories ====================
  if (section === 'memories') {
    const filteredMemories = memories.filter((m) => memFilter === 'ALL' || (m.layer || m.scope) === memFilter);
    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <BookOpen size={15} />
            <h2 className="ws-title">三层记忆规范库（{memories.length}）</h2>
            <span className="muted">执行 AI 阶段与同步本地 Worktree 时，按 TEAM_GLOBAL → TEAM_PROJECT → PERSONAL 自动叠加注入</span>
          </div>
          {canWrite && (
            <button type="button" className="btn btn-ink" onClick={() => memModalRef.current?.showModal()}>
              <Plus size={13} /> 新增规范记忆
            </button>
          )}
        </div>

        {err && <div className="alert-strip">{err}</div>}
        {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}

        <div className="page-scroll">
          <div className="catalog-toolbar">
            <div className="ws-pane-tabs">
              {([
                ['ALL', `全部 (${memories.length})`],
                ['TEAM_GLOBAL', '团队全局规范'],
                ['TEAM_PROJECT', '团队项目记忆'],
                ['PERSONAL', '个人沉淀'],
              ] as const).map(([k, lbl]) => (
                <button key={k} type="button" className={`ws-tab ${memFilter === k ? 'active' : ''}`} onClick={() => setMemFilter(k)}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="catalog-grid">
            {filteredMemories.map((m) => (
              <div key={m.uid} className="panel-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong>{m.title}</strong>
                  <span className={`pill ${m.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>{m.layer || m.scope}</span>
                </div>
                <div className="muted" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6, fontSize: 12.5 }}>{m.content}</div>
                {canWrite && m.scope === 'PERSONAL' && !m.promotedToUid && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-xs" onClick={() => handlePromoteMemory(m.uid)}>
                      <ArrowUpRight size={11} /> 沉淀到团队规范
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        <dialog ref={memModalRef} className="ide-dialog" onClick={(e) => e.target === memModalRef.current && memModalRef.current?.close()}>
          <form className="dialog-body" onSubmit={handleCreateMemory}>
            <h3>新增三层记忆规范</h3>
            <div className="field-row">
              <label className="field">
                <span>记忆层级</span>
                <select className="select" value={memLayer} onChange={(e) => setMemLayer(e.target.value as typeof memLayer)}>
                  <option value="TEAM_GLOBAL">TEAM_GLOBAL（团队全局架构/安全规范）</option>
                  <option value="TEAM_PROJECT">TEAM_PROJECT（团队项目级上下文）</option>
                  <option value="PERSONAL">PERSONAL（个人编码习惯）</option>
                </select>
              </label>
              <label className="field" style={{ flex: 1.5 }}>
                <span>标题</span>
                <input className="input" value={memTitle} onChange={(e) => setMemTitle(e.target.value)} placeholder="如：MySQL 索引与事务规范" required />
              </label>
            </div>
            <label className="field">
              <span>规范正文（将自动注入 AI System Prompt 与 `.flowdeck/CONTEXT.md`）</span>
              <textarea className="textarea" rows={7} value={memContent} onChange={(e) => setMemContent(e.target.value)} placeholder="写下团队约定、避坑经验或接口约束..." required />
            </label>
            <div className="dialog-foot">
              <button type="button" className="btn" onClick={() => memModalRef.current?.close()}>取消</button>
              <button type="submit" className="btn btn-ink">保存记忆</button>
            </div>
          </form>
        </dialog>
      </div>
    );
  }

  // ==================== Section 3: Packs & Notification Channels ====================
  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Package size={15} />
          <h2 className="ws-title">Workflow Pack 资产分发与外部通知渠道</h2>
        </div>
      </div>

      {err && <div className="alert-strip">{err}</div>}
      {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}

      <div className="page-scroll">
        <div className="panel-box">
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Package size={14} /> Workflow Pack 一键导出 / 跨空间幂等导入（flowdeck.pack/v1）
          </strong>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <select className="select" value={packScope} onChange={(e) => setPackScope(e.target.value as 'ALL' | Scope)}>
              <option value="ALL">导出全部资产</option>
              <option value="TEAM">仅团队资产</option>
              <option value="PERSONAL">仅个人资产</option>
            </select>
            <button type="button" className="btn btn-ink" onClick={handleExportPack}>
              <Download size={12} /> 导出 Pack JSON
            </button>
            {canWrite && (
              <>
                <select className="select" value={packImportScope} onChange={(e) => setPackImportScope(e.target.value as Scope)}>
                  <option value="TEAM">导入至团队空间</option>
                  <option value="PERSONAL">导入至个人空间</option>
                </select>
                <button type="button" className="btn" disabled={!packJSON.trim()} onClick={handleImportPack}>
                  <Upload size={12} /> 幂等导入下方 JSON
                </button>
              </>
            )}
          </div>
          <textarea className="textarea" rows={9} value={packJSON} onChange={(e) => setPackJSON(e.target.value)} placeholder="导出或粘贴 flowdeck.pack/v1 JSON..." />
        </div>

        <div className="panel-box">
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Bell size={14} /> 可插拔外部通知渠道（飞书 · 企业微信 · 钉钉 · Slack · Webhook）
          </strong>
          {canWrite && (
            <form className="field-row" onSubmit={handleCreateChannel}>
              <select className="select" value={chProvider} onChange={(e) => setChProvider(e.target.value as typeof chProvider)}>
                <option value="feishu">飞书</option>
                <option value="wecom">企业微信</option>
                <option value="dingtalk">钉钉</option>
                <option value="slack">Slack</option>
                <option value="webhook">通用 Webhook</option>
              </select>
              <input className="input" value={chName} onChange={(e) => setChName(e.target.value)} placeholder="渠道名" required />
              <input className="input" style={{ flex: 2 }} value={chURL} onChange={(e) => setChURL(e.target.value)} placeholder="Webhook URL" required />
              <input className="input mono" value={chEvents} onChange={(e) => setChEvents(e.target.value)} placeholder="gate_waiting,done,error" />
              <button type="submit" className="btn btn-ink">
                <Plus size={12} /> 添加
              </button>
            </form>
          )}
          {channels.length === 0 ? (
            <div className="muted">暂未配置外部通知渠道（核心闭环零 IM 强依赖）。</div>
          ) : (
            channels.map((ch) => (
              <div key={ch.uid} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--border)' }}>
                <div>
                  <span className="pill is-blue" style={{ marginRight: 8 }}>{ch.provider}</span>
                  <strong>{ch.name}</strong>
                  <div className="muted mono">{ch.webhookUrl}</div>
                </div>
                {canWrite && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={async () => {
                        try {
                          await fetchAPI(`/api/v1/channels/${ch.uid}/test`, { method: 'POST', body: '{}' });
                          flash('测试推送已发送');
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : '推送失败');
                        }
                      }}
                    >
                      <Send size={11} /> 测试
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={async () => {
                        await fetchAPI(`/api/v1/channels/${ch.uid}`, { method: 'DELETE' });
                        await loadAux();
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
