import React, { useEffect, useState } from 'react';
import {
  Bell,
  Download,
  Package,
  Plug,
  Plus,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { ImportPackSummary, MCPTool, NotificationChannel, Scope } from '../types';

interface EcosystemPanelProps {
  canWrite: boolean;
  onClose: () => void;
  onDataChanged: () => void;
}

export function EcosystemPanel({ canWrite, onClose, onDataChanged }: EcosystemPanelProps) {
  const [tab, setTab] = useState<'packs' | 'mcp' | 'channels'>('packs');
  const [mcpTools, setMcpTools] = useState<MCPTool[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Pack export/import state
  const [packScope, setPackScope] = useState<'ALL' | Scope>('ALL');
  const [packImportScope, setPackImportScope] = useState<Scope>('TEAM');
  const [packJSON, setPackJSON] = useState('');

  // MCP tool create form
  const [toolName, setToolName] = useState('');
  const [toolDesc, setToolDesc] = useState('');
  const [toolMethod, setToolMethod] = useState('GET');
  const [toolURL, setToolURL] = useState('');
  const [toolHeaders, setToolHeaders] = useState('');

  // Channel create form
  const [chName, setChName] = useState('');
  const [chProvider, setChProvider] = useState<'feishu' | 'wecom' | 'dingtalk' | 'slack' | 'webhook'>('feishu');
  const [chURL, setChURL] = useState('');
  const [chEvents, setChEvents] = useState('gate_waiting,done,error');

  const loadEcosystem = async () => {
    setError(null);
    try {
      const [tools, chs] = await Promise.all([
        fetchAPI<MCPTool[]>('/api/v1/mcp/tools'),
        fetchAPI<NotificationChannel[]>('/api/v1/channels'),
      ]);
      setMcpTools(tools);
      setChannels(chs);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载开放生态配置失败');
    }
  };

  useEffect(() => {
    loadEcosystem();
  }, []);

  const handleExportPack = async () => {
    setError(null);
    setStatusMsg(null);
    try {
      const pack = await fetchAPI<Record<string, unknown>>(
        `/api/v1/packs/export?scope=${packScope}&name=${encodeURIComponent(`FlowDeck-${packScope}-Pack`)}`
      );
      const pretty = JSON.stringify(pack, null, 2);
      setPackJSON(pretty);
      const blob = new Blob([pretty], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `flowdeck-pack-${packScope.toLowerCase()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg('已导出 Workflow Pack JSON 并触发本地下载（所有 API Key 仅保留环境变量名，绝不外泄）。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出 Pack 失败');
    }
  };

  const handleImportPack = async () => {
    if (!packJSON.trim()) return;
    setError(null);
    setStatusMsg(null);
    try {
      const parsed = JSON.parse(packJSON);
      const res = await fetchAPI<ImportPackSummary>('/api/v1/packs/import', {
        method: 'POST',
        body: JSON.stringify({
          targetScope: packImportScope,
          pack: parsed,
        }),
      });
      setStatusMsg(
        `导入成功（${res.packName} → ${res.targetScope}）：模板 ${res.importedTemplates}、机器人 ${res.importedBots}、记忆 ${res.importedMemories}、MCP 工具 ${res.importedMcpTools}`
      );
      await loadEcosystem();
      onDataChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入 Pack 失败，请检查 JSON 格式');
    }
  };

  const handleCreateTool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toolName.trim() || !toolURL.trim()) return;
    setError(null);
    setStatusMsg(null);
    try {
      await fetchAPI('/api/v1/mcp/tools', {
        method: 'POST',
        body: JSON.stringify({
          name: toolName.trim(),
          description: toolDesc.trim() || toolName.trim(),
          method: toolMethod,
          urlTemplate: toolURL.trim(),
          headersJson: toolHeaders.trim(),
          inputSchemaJson: JSON.stringify({
            type: 'object',
            properties: {},
          }),
        }),
      });
      setToolName('');
      setToolDesc('');
      setToolURL('');
      setToolHeaders('');
      setStatusMsg('已注册 HTTP→MCP 工具，外部 Agent 现可通过 POST /api/v1/mcp/rpc (tools/list, tools/call) 调用。');
      await loadEcosystem();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建 MCP 工具失败');
    }
  };

  const handleDeleteTool = async (uid: string) => {
    try {
      await fetchAPI(`/api/v1/mcp/tools/${uid}`, { method: 'DELETE' });
      await loadEcosystem();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除 MCP 工具失败');
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chName.trim() || !chURL.trim()) return;
    setError(null);
    setStatusMsg(null);
    try {
      await fetchAPI('/api/v1/channels', {
        method: 'POST',
        body: JSON.stringify({
          name: chName.trim(),
          provider: chProvider,
          webhookUrl: chURL.trim(),
          eventsCsv: chEvents.trim() || 'gate_waiting,done,error',
        }),
      });
      setChName('');
      setChURL('');
      setStatusMsg('已新增外部通知渠道，状态机进入审批门禁/完成/失败时将自动异步推送。');
      await loadEcosystem();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建通知渠道失败');
    }
  };

  const handleTestChannel = async (uid: string) => {
    setError(null);
    setStatusMsg(null);
    try {
      await fetchAPI(`/api/v1/channels/${uid}/test`, { method: 'POST', body: '{}' });
      setStatusMsg('测试通知已成功发送！');
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送测试通知失败');
    }
  };

  const handleDeleteChannel = async (uid: string) => {
    try {
      await fetchAPI(`/api/v1/channels/${uid}`, { method: 'DELETE' });
      await loadEcosystem();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除通知渠道失败');
    }
  };

  return (
    <section className="fd-card fd-run-panel" aria-label="资产沉淀与开放生态中心">
      <div className="fd-run-head">
        <div>
          <h2 className="fd-run-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Package size={17} /> 开放生态与资产中心（Workflow Pack · HTTP→MCP 网关 · 可插拔通知）
          </h2>
          <p className="fd-req-desc">
            零代码将内部 HTTP API 映射为标准 MCP 工具、一键打包迁移工作流资产，并按需接入飞书/企微/钉钉/Slack 通知。
          </p>
        </div>
        <button type="button" className="fd-btn fd-btn-sm" onClick={onClose}>
          <X size={14} /> 收起
        </button>
      </div>

      {error && (
        <div className="fd-alert" role="alert">
          {error}
        </div>
      )}
      {statusMsg && (
        <div className="fd-badge is-ok" style={{ padding: '8px 12px', fontSize: '0.82rem' }}>
          {statusMsg}
        </div>
      )}

      <div className="fd-tabs">
        <button type="button" className={`fd-tab ${tab === 'packs' ? 'active' : ''}`} onClick={() => setTab('packs')}>
          <Package size={14} /> Workflow Pack 导入导出
        </button>
        <button type="button" className={`fd-tab ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>
          <Plug size={14} /> HTTP→MCP 网关（{mcpTools.length}）
        </button>
        <button type="button" className={`fd-tab ${tab === 'channels' ? 'active' : ''}`} onClick={() => setTab('channels')}>
          <Bell size={14} /> 可插拔通知渠道（{channels.length}）
        </button>
      </div>

      {tab === 'packs' && (
        <div className="fd-list">
          <div className="fd-actions-row">
            <select value={packScope} onChange={(e) => setPackScope(e.target.value as 'ALL' | Scope)} className="fd-select-inline">
              <option value="ALL">导出全部资产（团队 + 个人）</option>
              <option value="TEAM">仅导出团队空间资产</option>
              <option value="PERSONAL">仅导出个人空间资产</option>
            </select>
            <button type="button" className="fd-btn fd-btn-primary fd-btn-sm" onClick={handleExportPack}>
              <Download size={13} /> 导出 Workflow Pack JSON
            </button>
            {canWrite && (
              <>
                <select value={packImportScope} onChange={(e) => setPackImportScope(e.target.value as Scope)} className="fd-select-inline">
                  <option value="TEAM">导入目标：团队空间</option>
                  <option value="PERSONAL">导入目标：个人空间</option>
                </select>
                <button
                  type="button"
                  className="fd-btn fd-btn-sm"
                  disabled={!packJSON.trim()}
                  onClick={handleImportPack}
                >
                  <Upload size={13} /> 幂等导入下方 JSON
                </button>
              </>
            )}
          </div>
          <textarea
            className="fd-textarea"
            rows={9}
            value={packJSON}
            onChange={(e) => setPackJSON(e.target.value)}
            placeholder='点击「导出」生成可分享的 flowdeck.pack/v1 JSON，或粘贴他人分享的 Workflow Pack JSON 后点击「导入」...'
          />
        </div>
      )}

      {tab === 'mcp' && (
        <div className="fd-list">
          <div className="fd-muted">
            标准 MCP JSON-RPC 2.0 端点：<code>POST /api/v1/mcp/rpc</code>（支持 <code>initialize</code> / <code>tools/list</code> / <code>tools/call</code>，Header 中支持 <code>{'${ENV_VAR}'}</code> 运行时展开密钥）。
          </div>
          {canWrite && (
            <form className="fd-mem-form" onSubmit={handleCreateTool}>
              <input value={toolName} onChange={(e) => setToolName(e.target.value)} placeholder="工具名（如 jira_get_issue）" required />
              <select value={toolMethod} onChange={(e) => setToolMethod(e.target.value)}>
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="DELETE">DELETE</option>
              </select>
              <input
                value={toolURL}
                onChange={(e) => setToolURL(e.target.value)}
                placeholder="URL 模板（如 https://api.example.com/items/{{id}}）"
                required
              />
              <input value={toolDesc} onChange={(e) => setToolDesc(e.target.value)} placeholder="工具描述" />
              <input
                value={toolHeaders}
                onChange={(e) => setToolHeaders(e.target.value)}
                placeholder='可选 Headers JSON，如 {"Authorization":"Bearer ${API_TOKEN}"}'
              />
              <button type="submit" className="fd-btn fd-btn-primary fd-btn-sm">
                <Plus size={13} /> 注册 MCP 工具
              </button>
            </form>
          )}
          {mcpTools.map((tl) => (
            <div key={tl.uid} className="fd-bot-row">
              <div className="fd-bot-head">
                <div className="fd-req-top">
                  <span className="fd-badge is-team">{tl.method}</span>
                  <strong>{tl.name}</strong>
                  <span className="fd-code">{tl.urlTemplate}</span>
                </div>
                {canWrite && (
                  <button type="button" className="fd-btn fd-btn-xs" onClick={() => handleDeleteTool(tl.uid)}>
                    <Trash2 size={11} /> 删除
                  </button>
                )}
              </div>
              <p className="fd-req-desc">{tl.description}</p>
            </div>
          ))}
        </div>
      )}

      {tab === 'channels' && (
        <div className="fd-list">
          {canWrite && (
            <form className="fd-mem-form" onSubmit={handleCreateChannel}>
              <select value={chProvider} onChange={(e) => setChProvider(e.target.value as typeof chProvider)}>
                <option value="feishu">飞书机器人 (Feishu)</option>
                <option value="wecom">企业微信 (WeCom)</option>
                <option value="dingtalk">钉钉机器人 (DingTalk)</option>
                <option value="slack">Slack Webhook</option>
                <option value="webhook">通用 Webhook</option>
              </select>
              <input value={chName} onChange={(e) => setChName(e.target.value)} placeholder="渠道名称（如：研发审批群）" required />
              <input value={chURL} onChange={(e) => setChURL(e.target.value)} placeholder="Webhook URL" required />
              <input value={chEvents} onChange={(e) => setChEvents(e.target.value)} placeholder="gate_waiting,done,error" />
              <button type="submit" className="fd-btn fd-btn-primary fd-btn-sm">
                <Plus size={13} /> 添加渠道
              </button>
            </form>
          )}
          {channels.length === 0 ? (
            <div className="fd-empty-box">
              尚未配置外部通知渠道（FlowDeck 核心流程零外部 IM 依赖；如需推送审批提醒，可随时按需插拔飞书/企微/钉钉/Slack）。
            </div>
          ) : (
            channels.map((ch) => (
              <div key={ch.uid} className="fd-bot-row">
                <div className="fd-bot-head">
                  <div className="fd-req-top">
                    <span className="fd-badge is-team">{ch.provider}</span>
                    <strong>{ch.name}</strong>
                    <span className="fd-code">events: {ch.eventsCsv}</span>
                  </div>
                  {canWrite && (
                    <div className="fd-actions-row">
                      <button type="button" className="fd-btn fd-btn-xs" onClick={() => handleTestChannel(ch.uid)}>
                        <Send size={11} /> 测试推送
                      </button>
                      <button type="button" className="fd-btn fd-btn-xs" onClick={() => handleDeleteChannel(ch.uid)}>
                        <Trash2 size={11} /> 删除
                      </button>
                    </div>
                  )}
                </div>
                <p className="fd-req-desc">{ch.webhookUrl}</p>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
