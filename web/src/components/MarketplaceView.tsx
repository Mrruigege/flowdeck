import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  BookOpen,
  Bot,
  Download,
  History,
  Package,
  Plug,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type {
  BotAgent,
  ImportPackSummary,
  MCPTool,
  MCPToolCallLog,
  MemoryItem,
  NotificationChannel,
  Scope,
  SkillDefinition,
} from '../types';

interface MarketplaceViewProps {
  bots: BotAgent[];
  memories: MemoryItem[];
  canWrite: boolean;
  onDataChanged: () => void;
}

type TabKey = 'skills' | 'mcp' | 'bots' | 'memories' | 'packs' | 'channels';

export function MarketplaceView({ bots, memories, canWrite, onDataChanged }: MarketplaceViewProps) {
  const [tab, setTab] = useState<TabKey>('skills');
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [mcpTools, setMcpTools] = useState<MCPTool[]>([]);
  const [mcpLogs, setMcpLogs] = useState<MCPToolCallLog[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Skill form
  const [skName, setSkName] = useState('');
  const [skDesc, setSkDesc] = useState('');
  const [skMd, setSkMd] = useState('');

  // MCP form
  const [toolName, setToolName] = useState('');
  const [toolMethod, setToolMethod] = useState('GET');
  const [toolURL, setToolURL] = useState('');
  const [toolDesc, setToolDesc] = useState('');
  const [toolHeaders, setToolHeaders] = useState('');

  // Bot form
  const [botName, setBotName] = useState('');
  const [botRoleKey, setBotRoleKey] = useState('local-coder');
  const [botKind, setBotKind] = useState<BotAgent['executorKind']>('builtin_api');
  const [botProvider, setBotProvider] = useState('openai');
  const [botModel, setBotModel] = useState('gpt-4o-mini');
  const [botApiKeyEnv, setBotApiKeyEnv] = useState('OPENAI_API_KEY');
  const [botSkillCsv, setBotSkillCsv] = useState('');

  // Memory form
  const [memLayer, setMemLayer] = useState<'PERSONAL' | 'TEAM_PROJECT' | 'TEAM_GLOBAL'>('PERSONAL');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');

  // Pack state
  const [packScope, setPackScope] = useState<'ALL' | Scope>('ALL');
  const [packImportScope, setPackImportScope] = useState<Scope>('TEAM');
  const [packJSON, setPackJSON] = useState('');

  // Channel form
  const [chProvider, setChProvider] = useState<'feishu' | 'wecom' | 'dingtalk' | 'slack' | 'webhook'>('feishu');
  const [chName, setChName] = useState('');
  const [chURL, setChURL] = useState('');
  const [chEvents, setChEvents] = useState('gate_waiting,done,error');

  const loadMarket = async () => {
    try {
      const [sk, tools, logs, chs] = await Promise.all([
        fetchAPI<SkillDefinition[]>('/api/v1/skills'),
        fetchAPI<MCPTool[]>('/api/v1/mcp/tools'),
        fetchAPI<MCPToolCallLog[]>('/api/v1/mcp/logs'),
        fetchAPI<NotificationChannel[]>('/api/v1/channels'),
      ]);
      setSkills(sk);
      setMcpTools(tools);
      setMcpLogs(logs);
      setChannels(chs);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载能力集市数据失败');
    }
  };

  useEffect(() => {
    loadMarket();
  }, []);

  const flash = (m: string) => {
    setErr(null);
    setMsg(m);
  };

  const handleCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!skName.trim() || !skMd.trim()) return;
    try {
      await fetchAPI('/api/v1/skills', {
        method: 'POST',
        body: JSON.stringify({ name: skName.trim(), description: skDesc.trim(), contentMd: skMd.trim(), scope: 'TEAM' }),
      });
      setSkName('');
      setSkDesc('');
      setSkMd('');
      flash('已创建 Skill，可在「机器人池」挂载到任意角色机器人');
      await loadMarket();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建 Skill 失败');
    }
  };

  const handleCreateTool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toolName.trim() || !toolURL.trim()) return;
    try {
      await fetchAPI('/api/v1/mcp/tools', {
        method: 'POST',
        body: JSON.stringify({
          name: toolName.trim(),
          method: toolMethod,
          urlTemplate: toolURL.trim(),
          description: toolDesc.trim() || toolName.trim(),
          headersJson: toolHeaders.trim(),
          inputSchemaJson: '{"type":"object","properties":{}}',
        }),
      });
      setToolName('');
      setToolURL('');
      setToolDesc('');
      setToolHeaders('');
      flash('已注册 HTTP→MCP 工具，外部 Agent 现可通过 POST /api/v1/mcp/rpc 调用');
      await loadMarket();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建 MCP 工具失败');
    }
  };

  const handleCreateBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botName.trim() || !botRoleKey.trim()) return;
    try {
      await fetchAPI('/api/v1/bots', {
        method: 'POST',
        body: JSON.stringify({
          scope: 'PERSONAL',
          name: botName.trim(),
          roleKey: botRoleKey.trim(),
          executorKind: botKind,
          provider: botProvider.trim(),
          model: botModel.trim(),
          apiKeyEnv: botApiKeyEnv.trim(),
          skillUidsCsv: botSkillCsv.trim(),
        }),
      });
      setBotName('');
      flash('已新增机器人角色');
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
    flash(`已更新机器人「${bot.name}」的 Skill 挂载`);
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
      await loadMarket();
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
    await loadMarket();
  };

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Sparkles size={15} />
          <h2 className="ws-title">能力集市与资产中心（Skills · MCP · 机器人 · 记忆 · Pack · 渠道）</h2>
        </div>
      </div>

      <div className="ws-subbar">
        <div className="ws-pane-tabs">
          {([
            ['skills', `Skills 中心 (${skills.length})`, Sparkles],
            ['mcp', `MCP 网关 & 日志 (${mcpTools.length})`, Plug],
            ['bots', `混合机器人 (${bots.length})`, Bot],
            ['memories', `三层记忆 (${memories.length})`, BookOpen],
            ['packs', 'Workflow Pack', Package],
            ['channels', `通知渠道 (${channels.length})`, Bell],
          ] as const).map(([key, label, Icon]) => (
            <button key={key} type="button" className={`ws-tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>
              <Icon size={13} /> {label}
            </button>
          ))}
        </div>
      </div>

      {err && <div className="alert-strip">{err}</div>}
      {msg && (
        <div className="ws-subbar" style={{ color: 'var(--green)' }}>
          {msg}
        </div>
      )}

      <div className="page-scroll">
        {tab === 'skills' && (
          <>
            {canWrite && (
              <form className="panel-box" onSubmit={handleCreateSkill}>
                <strong>新增 Markdown Skill（可挂载到任意角色机器人自动注入 Prompt）</strong>
                <div className="field-row">
                  <input className="input" value={skName} onChange={(e) => setSkName(e.target.value)} placeholder="Skill 名称" required />
                  <input className="input" value={skDesc} onChange={(e) => setSkDesc(e.target.value)} placeholder="简短描述" />
                </div>
                <textarea className="textarea" rows={4} value={skMd} onChange={(e) => setSkMd(e.target.value)} placeholder="# Skill 规范内容（Markdown）..." required />
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="submit" className="btn btn-ink">
                    <Plus size={12} /> 保存 Skill
                  </button>
                </div>
              </form>
            )}
            {skills.map((sk) => (
              <div key={sk.uid} className="panel-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <strong>{sk.name}</strong>
                    <span className="pill mono">{sk.code}</span>
                    {sk.builtin && <span className="pill is-cyan">内置</span>}
                  </div>
                  {canWrite && !sk.builtin && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={async () => {
                        await fetchAPI(`/api/v1/skills/${sk.uid}`, { method: 'DELETE' });
                        await loadMarket();
                      }}
                    >
                      <Trash2 size={11} /> 删除
                    </button>
                  )}
                </div>
                <div className="muted">{sk.description}</div>
                <pre className="artifact-pre">{sk.contentMd}</pre>
              </div>
            ))}
          </>
        )}

        {tab === 'mcp' && (
          <>
            <div className="panel-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <strong>HTTP → MCP 零代码网关</strong>
                <span className="pill is-cyan mono">POST /api/v1/mcp/rpc (JSON-RPC 2.0)</span>
              </div>
              {canWrite && (
                <form className="field-row" onSubmit={handleCreateTool}>
                  <input className="input" value={toolName} onChange={(e) => setToolName(e.target.value)} placeholder="工具名（如 jira_get_issue）" required />
                  <select className="select" value={toolMethod} onChange={(e) => setToolMethod(e.target.value)}>
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                    <option value="DELETE">DELETE</option>
                  </select>
                  <input className="input" style={{ flex: 2 }} value={toolURL} onChange={(e) => setToolURL(e.target.value)} placeholder="https://api.example.com/items/{{id}}" required />
                  <input className="input" value={toolDesc} onChange={(e) => setToolDesc(e.target.value)} placeholder="描述" />
                  <input className="input" value={toolHeaders} onChange={(e) => setToolHeaders(e.target.value)} placeholder='{"Authorization":"Bearer ${TOKEN}"}' />
                  <button type="submit" className="btn btn-ink">
                    <Plus size={12} /> 注册工具
                  </button>
                </form>
              )}
              <table className="data-table">
                <thead>
                  <tr>
                    <th>工具名</th>
                    <th>方法</th>
                    <th>URL 模板</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {mcpTools.map((tl) => (
                    <tr key={tl.uid}>
                      <td>
                        <div className="mono" style={{ fontWeight: 600 }}>{tl.name}</div>
                        <div className="muted">{tl.description}</div>
                      </td>
                      <td><span className="pill is-blue mono">{tl.method}</span></td>
                      <td className="mono">{tl.urlTemplate}</td>
                      <td>
                        {canWrite && (
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={async () => {
                              await fetchAPI(`/api/v1/mcp/tools/${tl.uid}`, { method: 'DELETE' });
                              await loadMarket();
                            }}
                          >
                            <Trash2 size={11} /> 删除
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="panel-box">
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <History size={14} /> MCP 调用审计日志（最近 50 条）
              </strong>
              {mcpLogs.length === 0 ? (
                <div className="muted">暂无调用日志。通过 `/api/v1/mcp/rpc` 调用 `tools/call` 后将自动记录耗时与状态码。</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>工具</th>
                      <th>来源</th>
                      <th>目标 URL</th>
                      <th>状态</th>
                      <th>耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mcpLogs.map((lg) => (
                      <tr key={lg.uid}>
                        <td className="mono">{lg.toolName}</td>
                        <td><span className="pill">{lg.callerSource}</span></td>
                        <td className="mono" style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>{lg.resolvedUrl}</td>
                        <td>
                          <span className={`pill ${lg.success ? 'is-green' : 'is-red'}`}>
                            {lg.statusCode || 'ERR'}
                          </span>
                        </td>
                        <td className="mono">{lg.elapsedMs}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}

        {tab === 'bots' && (
          <>
            {canWrite && (
              <form className="panel-box" onSubmit={handleCreateBot}>
                <strong>新增混合执行机器人</strong>
                <div className="field-row">
                  <input className="input" value={botName} onChange={(e) => setBotName(e.target.value)} placeholder="名称" required />
                  <input className="input mono" value={botRoleKey} onChange={(e) => setBotRoleKey(e.target.value)} placeholder="roleKey" required />
                  <select className="select" value={botKind} onChange={(e) => setBotKind(e.target.value as BotAgent['executorKind'])}>
                    <option value="builtin_api">builtin_api</option>
                    <option value="local_cli">local_cli</option>
                    <option value="local_ollama">local_ollama</option>
                    <option value="remote_runner">remote_runner</option>
                  </select>
                  <input className="input" value={botProvider} onChange={(e) => setBotProvider(e.target.value)} placeholder="provider" />
                  <input className="input" value={botModel} onChange={(e) => setBotModel(e.target.value)} placeholder="model" />
                  <input className="input mono" value={botApiKeyEnv} onChange={(e) => setBotApiKeyEnv(e.target.value)} placeholder="APIKey Env" />
                  <input className="input mono" value={botSkillCsv} onChange={(e) => setBotSkillCsv(e.target.value)} placeholder="Skill UIDs CSV" />
                  <button type="submit" className="btn btn-ink">
                    <Plus size={12} /> 新增
                  </button>
                </div>
              </form>
            )}
            {bots.map((b) => {
              const mounted = (b.skillUidsCsv || '').split(',').map((s) => s.trim()).filter(Boolean);
              return (
                <div key={b.uid} className="panel-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong>{b.name}</strong>
                      <span className="pill is-blue mono">{b.executorKind}</span>
                      <span className="pill mono">role:{b.roleKey}</span>
                      {b.provider && <span className="pill mono">{b.provider}{b.model ? `/${b.model}` : ''}</span>}
                    </div>
                    <span className={`pill ${b.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>{b.scope}</span>
                  </div>
                  {b.description && <div className="muted">{b.description}</div>}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="muted">挂载 Skills（点击切换）：</span>
                    {skills.map((sk) => {
                      const active = mounted.includes(sk.uid);
                      return (
                        <button
                          key={sk.uid}
                          type="button"
                          disabled={!canWrite}
                          className={`btn btn-xs ${active ? 'btn-ink' : ''}`}
                          onClick={() => toggleBotSkill(b, sk.uid)}
                        >
                          {active ? '✓ ' : '+ '}
                          {sk.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </>
        )}

        {tab === 'memories' && (
          <>
            {canWrite && (
              <form className="panel-box" onSubmit={handleCreateMemory}>
                <strong>新增三层记忆（执行 AI 阶段时按 TEAM_GLOBAL → TEAM_PROJECT → PERSONAL 自动注入）</strong>
                <div className="field-row">
                  <select className="select" value={memLayer} onChange={(e) => setMemLayer(e.target.value as typeof memLayer)}>
                    <option value="PERSONAL">个人记忆 (PERSONAL)</option>
                    <option value="TEAM_PROJECT">团队项目 (TEAM_PROJECT)</option>
                    <option value="TEAM_GLOBAL">团队全局 (TEAM_GLOBAL)</option>
                  </select>
                  <input className="input" value={memTitle} onChange={(e) => setMemTitle(e.target.value)} placeholder="记忆标题" required />
                  <input className="input" style={{ flex: 2 }} value={memContent} onChange={(e) => setMemContent(e.target.value)} placeholder="规范或踩坑上下文..." required />
                  <button type="submit" className="btn btn-ink">
                    <Plus size={12} /> 添加
                  </button>
                </div>
              </form>
            )}
            {memories.map((m) => (
              <div key={m.uid} className="panel-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <strong>{m.title}</strong>
                    <span className={`pill ${m.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>{m.layer || m.scope}</span>
                  </div>
                  {canWrite && m.scope === 'PERSONAL' && !m.promotedToUid && (
                    <button type="button" className="btn btn-xs" onClick={() => handlePromoteMemory(m.uid)}>
                      <ArrowUpRight size={11} /> 沉淀到团队
                    </button>
                  )}
                </div>
                <div className="muted">{m.content}</div>
              </div>
            ))}
          </>
        )}

        {tab === 'packs' && (
          <div className="panel-box">
            <strong>Workflow Pack 一键打包导出 / 跨空间幂等导入（flowdeck.pack/v1）</strong>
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
            <textarea className="textarea" rows={12} value={packJSON} onChange={(e) => setPackJSON(e.target.value)} placeholder="导出或粘贴 flowdeck.pack/v1 JSON..." />
          </div>
        )}

        {tab === 'channels' && (
          <div className="panel-box">
            <strong>可插拔外部通知渠道（飞书 · 企业微信 · 钉钉 · Slack · Webhook）</strong>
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
                          await loadMarket();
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
        )}
      </div>
    </div>
  );
}
