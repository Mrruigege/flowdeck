import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Bot,
  Check,
  CloudDownload,
  Globe,
  Loader2,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Workflow,
} from 'lucide-react';
import { fetchAPI, fetchLocalAPI } from '../api';
import type {
  BotAgent,
  MCPHttpGroup,
  MCPServer,
  MemoryItem,
  SkillDefinition,
  WorkflowTemplate,
} from '../types';
import { BotAvatar } from './BotAvatar';

interface TeamAssetPullViewProps {
  teamServerUrl: string;
  teamToken: string;
  bots: BotAgent[];
  templates: WorkflowTemplate[];
  memories: MemoryItem[];
}

type PullTab = 'mcp_groups' | 'mcp_servers' | 'skills' | 'templates' | 'bots' | 'memories';

export function TeamAssetPullView({
  teamServerUrl,
  teamToken,
  bots,
  templates,
  memories,
}: TeamAssetPullViewProps) {
  const [tab, setTab] = useState<PullTab>('mcp_groups');
  const [httpGroups, setHttpGroups] = useState<MCPHttpGroup[]>([]);
  const [mcpServers, setMcpServers] = useState<MCPServer[]>([]);
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [doneMap, setDoneMap] = useState<Record<string, string>>({});
  const [botCliMap, setBotCliMap] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const flash = (msg: string) => {
    setErr(null);
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const loadRemoteCatalog = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [grps, srvs, skls] = await Promise.all([
        fetchAPI<MCPHttpGroup[]>('/api/v1/mcp/http-groups').catch(() => []),
        fetchAPI<MCPServer[]>('/api/v1/mcp/servers').catch(() => []),
        fetchAPI<SkillDefinition[]>('/api/v1/skills').catch(() => []),
      ]);
      setHttpGroups(grps);
      setMcpServers(srvs);
      setSkills(skls);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载团队资产失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRemoteCatalog();
  }, [loadRemoteCatalog]);

  // Option A: Bind Team HTTP->MCP Gateway Group into local SQLite as a Standard Remote HTTP MCP Server
  // using the user's Team Bearer Token so company downstream credentials stay strictly on the Team Server!
  const pullHttpGroupProxy = async (grp: MCPHttpGroup) => {
    const key = `grp:${grp.slug}`;
    setBusyKey(key);
    setErr(null);
    try {
      const gatewayUrl = `${teamServerUrl.replace(/\/+$/, '')}/api/v1/mcp/rpc?group=${encodeURIComponent(grp.slug)}`;
      const res = await fetchLocalAPI<{ server: MCPServer; updated: boolean }>(
        '/api/v1/local/import-from-team/mcp-server',
        {
          method: 'POST',
          body: JSON.stringify({
            name: `团队 · ${grp.displayName}`,
            description: `${grp.description || grp.displayName}（通过团队 MCP 网关安全代理，密钥留存云端）`,
            transport: 'http',
            url: gatewayUrl,
            bearerToken: teamToken,
            autoSync: true,
          }),
        },
      );
      const label = res.updated ? '已更新本地代理' : '已代理接入本地';
      setDoneMap((prev) => ({ ...prev, [key]: label }));
      flash(`「${grp.displayName}」${label}（发现 ${res.server.toolCount || grp.toolCount} 个工具），切回个人空间即可直接挂载到本机 Bot`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '接入本地失败（请确认本地 flowdeck-core 正在运行）');
    } finally {
      setBusyKey(null);
    }
  };

  const pullMcpServer = async (srv: MCPServer) => {
    const key = `srv:${srv.uid}`;
    setBusyKey(key);
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ server: MCPServer; updated: boolean }>(
        '/api/v1/local/import-from-team/mcp-server',
        {
          method: 'POST',
          body: JSON.stringify({
            name: `团队 · ${srv.name}`,
            description: srv.description || '来自团队标准 MCP 服务',
            transport: srv.transport,
            command: srv.command,
            argsJson: srv.argsJson,
            url: srv.url,
            headersJson: srv.headersJson,
            autoSync: srv.transport !== 'stdio',
          }),
        },
      );
      const label = res.updated ? '已更新本地' : '已下载到本地';
      setDoneMap((prev) => ({ ...prev, [key]: label }));
      flash(`标准 MCP「${srv.name}」${label}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载 MCP 服务失败');
    } finally {
      setBusyKey(null);
    }
  };

  const pullSkill = async (sk: SkillDefinition) => {
    const key = `skl:${sk.uid}`;
    setBusyKey(key);
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ updated: boolean }>('/api/v1/local/import-from-team/skill', {
        method: 'POST',
        body: JSON.stringify({
          code: sk.code,
          name: sk.name,
          description: sk.description,
          contentMd: sk.contentMd,
        }),
      });
      const label = res.updated ? '已覆盖更新' : '已下载到本地';
      setDoneMap((prev) => ({ ...prev, [key]: label }));
      flash(`Skill「${sk.name}」${label}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载 Skill 失败');
    } finally {
      setBusyKey(null);
    }
  };

  const pullTemplate = async (tpl: WorkflowTemplate) => {
    const key = `tpl:${tpl.uid}`;
    setBusyKey(key);
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ updated: boolean }>('/api/v1/local/import-from-team/template', {
        method: 'POST',
        body: JSON.stringify({
          originUid: tpl.uid,
          name: tpl.name,
          description: tpl.description,
          graphJson: tpl.graphJson,
        }),
      });
      const label = res.updated ? '已更新本地' : '已下载到本地';
      setDoneMap((prev) => ({ ...prev, [key]: label }));
      flash(`流程模版「${tpl.name}」${label}，切回个人空间后可为每个节点自由改挂本机 CLI Bot`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载流程模版失败');
    } finally {
      setBusyKey(null);
    }
  };

  const pullBot = async (b: BotAgent) => {
    const key = `bot:${b.uid}`;
    const bindCli = botCliMap[b.uid] || 'claude';
    setBusyKey(key);
    setErr(null);
    try {
      await fetchLocalAPI('/api/v1/local/import-from-team/bot', {
        method: 'POST',
        body: JSON.stringify({
          originUid: b.uid,
          name: b.name,
          roleKey: b.roleKey,
          description: b.description,
          executorKind: b.executorKind,
          provider: b.provider,
          model: b.model,
          baseUrl: b.baseUrl,
          apiKeyEnv: b.apiKeyEnv,
          systemPrompt: b.systemPrompt,
          skillUidsCsv: b.skillUidsCsv,
          mcpToolUidsCsv: b.mcpToolUidsCsv,
          bindLocalCli: bindCli,
        }),
      });
      setDoneMap((prev) => ({ ...prev, [key]: '已克隆到本地' }));
      flash(`Bot「${b.name}」已下载到本地个人空间（绑定引擎：${bindCli}）`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载 Bot 配置失败');
    } finally {
      setBusyKey(null);
    }
  };

  const pullMemory = async (m: MemoryItem) => {
    const key = `mem:${m.uid}`;
    setBusyKey(key);
    setErr(null);
    try {
      const res = await fetchLocalAPI<{ updated: boolean }>('/api/v1/local/import-from-team/memory', {
        method: 'POST',
        body: JSON.stringify({
          originUid: m.uid,
          category: m.category,
          title: m.title,
          content: m.content,
          pinned: m.pinned,
        }),
      });
      const label = res.updated ? '已更新本地' : '已下载到本地';
      setDoneMap((prev) => ({ ...prev, [key]: label }));
      flash(`规范记忆「${m.title}」${label}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载规范记忆失败');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <CloudDownload size={16} color="var(--violet)" />
          <h2 className="ws-title">下载到本地空间</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            将团队共享的 MCP、Skills、流程模版、Bot 配置与规范一键同步到个人本地 SQLite
          </span>
        </div>
        <div className="ws-topbar-right">
          <button type="button" className="btn btn-xs" onClick={() => void loadRemoteCatalog()} disabled={loading}>
            {loading ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />} 刷新团队资产
          </button>
        </div>
      </div>

      {err && <div className="alert-strip">{err}</div>}
      {toast && <div className="toast-strip">{toast}</div>}

      <div className="page-scroll">
        <div className="team-proxy-banner">
          <ShieldCheck size={15} color="var(--green)" style={{ flexShrink: 0 }} />
          <div>
            <strong>团队 MCP 网关安全代理（方案 A）</strong>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
              点击接入团队 HTTP→MCP 服务组时，本地将以远程标准 MCP 指向团队网关（携带你的个人登录 Token），公司底层 Jenkins / 内网密钥不落到个人电脑。
            </div>
          </div>
        </div>

        <div className="usage-subtabs" style={{ marginBottom: 12 }}>
          <button type="button" className={`usage-subtab ${tab === 'mcp_groups' ? 'active' : ''}`} onClick={() => setTab('mcp_groups')}>
            <Globe size={12} /> 团队 HTTP→MCP 网关 ({httpGroups.length})
          </button>
          <button type="button" className={`usage-subtab ${tab === 'mcp_servers' ? 'active' : ''}`} onClick={() => setTab('mcp_servers')}>
            <Plug size={12} /> 标准 MCP ({mcpServers.length})
          </button>
          <button type="button" className={`usage-subtab ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>
            <Sparkles size={12} /> SKILLS ({skills.length})
          </button>
          <button type="button" className={`usage-subtab ${tab === 'templates' ? 'active' : ''}`} onClick={() => setTab('templates')}>
            <Workflow size={12} /> 流程模版 ({templates.length})
          </button>
          <button type="button" className={`usage-subtab ${tab === 'bots' ? 'active' : ''}`} onClick={() => setTab('bots')}>
            <Bot size={12} /> 团队 BOTS ({bots.length})
          </button>
          <button type="button" className={`usage-subtab ${tab === 'memories' ? 'active' : ''}`} onClick={() => setTab('memories')}>
            <BookOpen size={12} /> 规范记忆 ({memories.length})
          </button>
        </div>

        {tab === 'mcp_groups' && (
          <div className="catalog-grid">
            {httpGroups.length === 0 ? (
              <div className="empty-state">团队暂无 HTTP→MCP 服务组</div>
            ) : (
              httpGroups.map((g) => {
                const key = `grp:${g.slug}`;
                return (
                  <div key={g.slug} className="catalog-card">
                    <div className="catalog-card-top">
                      <div>
                        <strong>{g.displayName}</strong>
                        <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>
                          slug: {g.slug} · {g.toolCount} 个接口工具
                        </div>
                      </div>
                      <span className={`pill ${g.authReady ? 'is-green' : 'is-amber'}`} style={{ fontSize: 10 }}>
                        {g.authReady ? '云端鉴权就绪' : '待云端补全鉴权'}
                      </span>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                      {g.description || g.baseUrl || '通过团队 MCP 网关安全转发调用'}
                    </p>
                    <div className="catalog-card-foot">
                      <span className="pill is-cyan" style={{ fontSize: 10 }}>远程网关代理</span>
                      <button
                        type="button"
                        className="btn btn-ink btn-xs"
                        disabled={busyKey === key}
                        onClick={() => void pullHttpGroupProxy(g)}
                      >
                        {busyKey === key ? (
                          <Loader2 size={11} className="spin" />
                        ) : doneMap[key] ? (
                          <Check size={11} />
                        ) : (
                          <CloudDownload size={11} />
                        )}
                        {doneMap[key] || '代理接入到本地'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'mcp_servers' && (
          <div className="catalog-grid">
            {mcpServers.length === 0 ? (
              <div className="empty-state">团队暂无标准 MCP 服务</div>
            ) : (
              mcpServers.map((s) => {
                const key = `srv:${s.uid}`;
                return (
                  <div key={s.uid} className="catalog-card">
                    <div className="catalog-card-top">
                      <div>
                        <strong>{s.name}</strong>
                        <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>
                          {s.transport} · {s.toolCount} tools
                        </div>
                      </div>
                      <span className="pill mono" style={{ fontSize: 10 }}>{s.transport}</span>
                    </div>
                    <p className="muted mono" style={{ margin: 0, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {s.url || s.command || s.description}
                    </p>
                    <div className="catalog-card-foot">
                      <span className="muted" style={{ fontSize: 11 }}>{s.status}</span>
                      <button
                        type="button"
                        className="btn btn-ink btn-xs"
                        disabled={busyKey === key}
                        onClick={() => void pullMcpServer(s)}
                      >
                        {busyKey === key ? <Loader2 size={11} className="spin" /> : doneMap[key] ? <Check size={11} /> : <CloudDownload size={11} />}
                        {doneMap[key] || '下载到本地'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'skills' && (
          <div className="catalog-grid">
            {skills.length === 0 ? (
              <div className="empty-state">团队暂无共享 Skills</div>
            ) : (
              skills.map((sk) => {
                const key = `skl:${sk.uid}`;
                return (
                  <div key={sk.uid} className="catalog-card">
                    <div className="catalog-card-top">
                      <div>
                        <strong>{sk.name}</strong>
                        <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>{sk.code}</div>
                      </div>
                      <span className="pill is-violet" style={{ fontSize: 10 }}>Skill</span>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                      {sk.description || sk.contentMd.slice(0, 90)}
                    </p>
                    <div className="catalog-card-foot">
                      <span className="muted" style={{ fontSize: 11 }}>{sk.contentMd.length} 字符</span>
                      <button
                        type="button"
                        className="btn btn-ink btn-xs"
                        disabled={busyKey === key}
                        onClick={() => void pullSkill(sk)}
                      >
                        {busyKey === key ? <Loader2 size={11} className="spin" /> : doneMap[key] ? <Check size={11} /> : <CloudDownload size={11} />}
                        {doneMap[key] || '下载到本地'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'templates' && (
          <div className="catalog-grid">
            {templates.length === 0 ? (
              <div className="empty-state">团队暂无流程模版</div>
            ) : (
              templates.map((tpl) => {
                const key = `tpl:${tpl.uid}`;
                return (
                  <div key={tpl.uid} className="catalog-card">
                    <div className="catalog-card-top">
                      <strong>{tpl.name}</strong>
                      <span className="pill is-green" style={{ fontSize: 10 }}>团队模版</span>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                      {tpl.description || '下载后可在个人本地空间自由替换各节点绑定的本机 CLI 机器人'}
                    </p>
                    <div className="catalog-card-foot">
                      <span className="muted mono" style={{ fontSize: 11 }}>{tpl.uid}</span>
                      <button
                        type="button"
                        className="btn btn-ink btn-xs"
                        disabled={busyKey === key}
                        onClick={() => void pullTemplate(tpl)}
                      >
                        {busyKey === key ? <Loader2 size={11} className="spin" /> : doneMap[key] ? <Check size={11} /> : <CloudDownload size={11} />}
                        {doneMap[key] || '下载到本地'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'bots' && (
          <div className="catalog-grid">
            {bots.length === 0 ? (
              <div className="empty-state">团队暂无共享 Bot</div>
            ) : (
              bots.map((b) => {
                const key = `bot:${b.uid}`;
                return (
                  <div key={b.uid} className="catalog-card">
                    <div className="catalog-card-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                        <BotAvatar name={b.name} roleKey={b.roleKey} avatar={b.avatar} size={30} radius={8} />
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {b.name}
                          </strong>
                          <div className="muted mono" style={{ fontSize: 10.5 }}>
                            @{b.roleKey} · {b.provider || b.executorKind}
                          </div>
                        </div>
                      </div>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                      {b.description || '克隆角色提示词到本地并绑定你的本机引擎'}
                    </p>
                    <div className="catalog-card-foot" style={{ gap: 6 }}>
                      <select
                        className="select"
                        style={{ height: 26, fontSize: 11, flex: 1 }}
                        value={botCliMap[b.uid] || 'claude'}
                        onChange={(e) => setBotCliMap((prev) => ({ ...prev, [b.uid]: e.target.value }))}
                      >
                        <option value="claude">绑定本机 Claude</option>
                        <option value="codex">绑定本机 Codex</option>
                        <option value="gemini">绑定本机 Gemini</option>
                        <option value="ollama">绑定本机 Ollama</option>
                        <option value="keep">保留原配置</option>
                      </select>
                      <button
                        type="button"
                        className="btn btn-ink btn-xs"
                        disabled={busyKey === key}
                        onClick={() => void pullBot(b)}
                      >
                        {busyKey === key ? <Loader2 size={11} className="spin" /> : doneMap[key] ? <Check size={11} /> : <CloudDownload size={11} />}
                        {doneMap[key] || '下载'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'memories' && (
          <div className="catalog-grid">
            {memories.length === 0 ? (
              <div className="empty-state">团队暂无共享规范记忆</div>
            ) : (
              memories.map((m) => {
                const key = `mem:${m.uid}`;
                return (
                  <div key={m.uid} className="catalog-card">
                    <div className="catalog-card-top">
                      <strong>{m.title}</strong>
                      <span className="pill" style={{ fontSize: 10 }}>{m.category}</span>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.5 }}>
                      {m.content.length > 120 ? m.content.slice(0, 120) + '…' : m.content}
                    </p>
                    <div className="catalog-card-foot">
                      <span className="muted" style={{ fontSize: 11 }}>{m.layer || 'TEAM'}</span>
                      <button
                        type="button"
                        className="btn btn-ink btn-xs"
                        disabled={busyKey === key}
                        onClick={() => void pullMemory(m)}
                      >
                        {busyKey === key ? <Loader2 size={11} className="spin" /> : doneMap[key] ? <Check size={11} /> : <CloudDownload size={11} />}
                        {doneMap[key] || '下载到本地'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
