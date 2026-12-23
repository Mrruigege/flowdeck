import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  FileJson2,
  Globe,
  Loader2,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Server,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { DiscoveredMCPTool, MCPServer } from '../types';
import { confirmAction } from './ConfirmDialog';

export interface McpServersPanelHandle {
  openCreateForm: () => void;
  openImportJson: () => void;
  openExport: () => void;
}

interface McpServersPanelProps {
  canWrite?: boolean;
  onDataChanged: () => void;
  onCountChange?: (count: number) => void;
  onDetailModeChange?: (isDetail: boolean) => void;
}

interface KvRow {
  key: string;
  value: string;
}

const SERVER_PRESETS: Array<{
  label: string;
  name: string;
  description: string;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  url?: string;
}> = [
  {
    label: 'Filesystem 本地文件',
    name: 'filesystem',
    description: '官方文件系统 MCP：安全读写指定本地目录',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '/Users'],
  },
  {
    label: 'Fetch 网页抓取',
    name: 'fetch',
    description: '抓取网页并转换为 Markdown 供 Agent 阅读',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
  },
  {
    label: 'Git 仓库操作',
    name: 'git',
    description: '读取 Git 状态、历史、Diff 与分支信息',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-git', '--repository', '.'],
  },
  {
    label: 'Sequential Thinking',
    name: 'sequential-thinking',
    description: '结构化分步推理与复杂问题拆解 MCP',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
  },
  {
    label: '远程 HTTP MCP',
    name: 'remote-mcp',
    description: '连接标准 Streamable HTTP 远程 MCP 服务',
    transport: 'http',
    url: 'https://mcp.example.com/mcp',
  },
];

const SAMPLE_IMPORT_JSON = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/yourname/project"]
    },
    "remote-docs": {
      "type": "http",
      "url": "https://mcp.context7.com/mcp"
    }
  }
}`;

function parseDiscoveredTools(raw?: string): DiscoveredMCPTool[] {
  if (!raw || !raw.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function parseArgsList(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

function parseKvMap(raw?: string): KvRow[] {
  if (!raw || !raw.trim()) return [];
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
    return Object.entries(obj).map(([key, v]) => ({ key, value: String(v ?? '') }));
  } catch {
    return [];
  }
}

function serializeKv(rows: KvRow[]): string {
  const valid = rows.filter((r) => r.key.trim());
  if (valid.length === 0) return '';
  const obj: Record<string, string> = {};
  for (const r of valid) obj[r.key.trim()] = r.value;
  return JSON.stringify(obj);
}

function buildSampleArgsForTool(tool: DiscoveredMCPTool): string {
  const props = tool.inputSchema?.properties || {};
  const sample: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(props)) {
    const t = def?.type || 'string';
    if (t === 'number' || t === 'integer') sample[k] = 1;
    else if (t === 'boolean') sample[k] = true;
    else if (t === 'array') sample[k] = [];
    else if (t === 'object') sample[k] = {};
    else sample[k] = '';
  }
  return JSON.stringify(sample, null, 2);
}

function transportBadge(t: string): { label: string; cls: string } {
  switch ((t || 'stdio').toLowerCase()) {
    case 'http':
      return { label: 'Streamable HTTP', cls: 'is-blue' };
    case 'sse':
      return { label: 'SSE', cls: 'is-amber' };
    default:
      return { label: 'Stdio 本地', cls: 'is-violet' };
  }
}

function serverEndpointPreview(s: MCPServer): string {
  if (s.transport === 'stdio') {
    const args = parseArgsList(s.argsJson);
    return [s.command, ...args].filter(Boolean).join(' ');
  }
  return s.url || '-';
}

export const McpServersPanel = forwardRef<McpServersPanelHandle, McpServersPanelProps>(
  function McpServersPanel({ canWrite = true, onDataChanged, onCountChange, onDetailModeChange }, ref) {
  const [servers, setServers] = useState<MCPServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [transportFilter, setTransportFilter] = useState<'ALL' | 'stdio' | 'remote'>('ALL');
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [syncingUid, setSyncingUid] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Tool debug inside detail view
  const [toolQuery, setToolQuery] = useState<string>('');
  const [selectedToolName, setSelectedToolName] = useState<string>('');
  const [callArgs, setCallArgs] = useState('{}');
  const [calling, setCalling] = useState(false);
  const [callResult, setCallResult] = useState<{ isError: boolean; rawText: string; elapsedMs: number } | null>(null);
  const [callErr, setCallErr] = useState<string | null>(null);

  // Add / Edit modal (supports Form + Paste Standard JSON)
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'form' | 'json'>('form');
  const [editing, setEditing] = useState<MCPServer | null>(null);
  const [fName, setFName] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fTransport, setFTransport] = useState<'stdio' | 'http' | 'sse'>('stdio');
  const [fCommand, setFCommand] = useState('npx');
  const [fArgsText, setFArgsText] = useState('');
  const [fUrl, setFUrl] = useState('');
  const [fKvRows, setFKvRows] = useState<KvRow[]>([]);
  const [fAutoSync, setFAutoSync] = useState(true);
  const [jsonInput, setJsonInput] = useState(SAMPLE_IMPORT_JSON);
  const [jsonOverwrite, setJsonOverwrite] = useState(true);
  const [saving, setSaving] = useState(false);

  // Export mcpServers JSON modal
  const [exportOpen, setExportOpen] = useState(false);
  const [exportJson, setExportJson] = useState('');
  const [copied, setCopied] = useState(false);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3400);
  };

  const load = async () => {
    setLoading(true);
    try {
      const list = await fetchAPI<MCPServer[]>('/api/v1/mcp/servers');
      setServers(list);
      onCountChange?.(list.length);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载 MCP 服务列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const active = useMemo(() => servers.find((s) => s.uid === selectedUid) || null, [servers, selectedUid]);

  useEffect(() => {
    onDetailModeChange?.(Boolean(active));
    return () => {
      onDetailModeChange?.(false);
    };
  }, [active, onDetailModeChange]);

  const activeTools = useMemo(() => (active ? parseDiscoveredTools(active.discoveredToolsJson) : []), [active]);
  const filteredTools = useMemo(() => {
    const q = toolQuery.trim().toLowerCase();
    if (!q) return activeTools;
    return activeTools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q),
    );
  }, [activeTools, toolQuery]);
  const activeTool = useMemo(
    () => activeTools.find((t) => t.name === selectedToolName) || filteredTools[0] || activeTools[0] || null,
    [activeTools, filteredTools, selectedToolName],
  );

  useEffect(() => {
    setToolQuery('');
  }, [active?.uid]);

  useEffect(() => {
    if (activeTool) {
      setSelectedToolName(activeTool.name);
      setCallArgs(buildSampleArgsForTool(activeTool));
      setCallResult(null);
      setCallErr(null);
    }
  }, [active?.uid, activeTool?.name]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return servers.filter((s) => {
      if (transportFilter === 'stdio' && (s.transport || 'stdio') !== 'stdio') return false;
      if (transportFilter === 'remote' && (s.transport || 'stdio') === 'stdio') return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q) ||
        serverEndpointPreview(s).toLowerCase().includes(q)
      );
    });
  }, [servers, query, transportFilter]);

  const serverStats = useMemo(() => {
    const connected = servers.filter((s) => s.status === 'connected').length;
    const totalTools = servers.reduce((acc, s) => acc + (s.toolCount || 0), 0);
    const stdioCount = servers.filter((s) => (s.transport || 'stdio') === 'stdio').length;
    const remoteCount = servers.length - stdioCount;
    return { connected, totalTools, stdioCount, remoteCount };
  }, [servers]);

  const openCreate = (mode: 'form' | 'json') => {
    setEditing(null);
    setModalMode(mode);
    setFName('');
    setFDesc('');
    setFTransport('stdio');
    setFCommand('npx');
    setFArgsText('-y\n@modelcontextprotocol/server-filesystem\n/Users');
    setFUrl('');
    setFKvRows([]);
    setFAutoSync(true);
    setJsonInput(SAMPLE_IMPORT_JSON);
    setErr(null);
    setModalOpen(true);
  };

  const openEdit = (srv: MCPServer) => {
    setEditing(srv);
    setModalMode('form');
    setFName(srv.name);
    setFDesc(srv.description || '');
    setFTransport((srv.transport === 'http' || srv.transport === 'sse' ? srv.transport : 'stdio'));
    setFCommand(srv.command || '');
    setFArgsText(parseArgsList(srv.argsJson).join('\n'));
    setFUrl(srv.url || '');
    setFKvRows(parseKvMap(srv.transport === 'stdio' ? srv.envJson : srv.headersJson));
    setFAutoSync(false);
    setErr(null);
    setModalOpen(true);
  };

  const applyPreset = (p: (typeof SERVER_PRESETS)[number]) => {
    setFName(p.name);
    setFDesc(p.description);
    setFTransport(p.transport);
    setFCommand(p.command || '');
    setFArgsText((p.args || []).join('\n'));
    setFUrl(p.url || '');
    setFKvRows([]);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fName.trim() || saving) return;
    setSaving(true);
    setErr(null);

    const argsList = fArgsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const kvJson = serializeKv(fKvRows);

    const payload = {
      scope: 'PERSONAL',
      name: fName.trim(),
      description: fDesc.trim(),
      transport: fTransport,
      command: fTransport === 'stdio' ? fCommand.trim() : '',
      argsJson: fTransport === 'stdio' ? JSON.stringify(argsList) : '',
      envJson: fTransport === 'stdio' ? kvJson : '',
      url: fTransport !== 'stdio' ? fUrl.trim() : '',
      headersJson: fTransport !== 'stdio' ? kvJson : '',
      autoSync: !editing && fAutoSync,
    };

    try {
      if (editing) {
        await fetchAPI(`/api/v1/mcp/servers/${editing.uid}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        flash(`MCP 服务「${fName.trim()}」已更新`);
      } else {
        const created = await fetchAPI<MCPServer>('/api/v1/mcp/servers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        flash(
          created.status === 'connected'
            ? `已接入「${created.name}」，自动发现 ${created.toolCount} 个 MCP 工具`
            : `已添加「${created.name}」${created.lastError ? `（首次探测提示：${created.lastError}）` : ''}`,
        );
      }
      setModalOpen(false);
      setSelectedUid(null);
      await load();
      onDataChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '保存 MCP 服务失败');
    } finally {
      setSaving(false);
    }
  };

  const handleImportJSON = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jsonInput.trim() || saving) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await fetchAPI<{ importedCount: number; skippedCount: number; skipped?: string[] }>(
        '/api/v1/mcp/servers/import-json',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: 'PERSONAL',
            configJson: jsonInput,
            overwrite: jsonOverwrite,
          }),
        },
      );
      setModalOpen(false);
      await load();
      onDataChanged();
      flash(
        `已导入 ${res.importedCount} 个标准 MCP 服务${res.skippedCount ? `（跳过 ${res.skippedCount} 个）` : ''}，点击「探测工具」即可拉取能力列表`,
      );
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '导入 JSON 失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async (srv: MCPServer) => {
    if (syncingUid) return;
    setSyncingUid(srv.uid);
    setErr(null);
    try {
      const res = await fetchAPI<{ server: MCPServer; ok: boolean; error?: string; elapsedMs?: number }>(
        `/api/v1/mcp/servers/${srv.uid}/sync`,
        { method: 'POST' },
      );
      await load();
      onDataChanged();
      if (res.ok) {
        flash(`「${srv.name}」连接成功：发现 ${res.server.toolCount} 个标准 MCP 工具（${res.elapsedMs}ms）`);
      } else {
        setErr(`「${srv.name}」连接失败：${res.error || '请检查命令/地址或环境变量'}`);
      }
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '探测失败');
    } finally {
      setSyncingUid(null);
    }
  };

  const handleToggleEnabled = async (srv: MCPServer) => {
    await fetchAPI(`/api/v1/mcp/servers/${srv.uid}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !srv.enabled }),
    });
    await load();
    onDataChanged();
  };

  const handleDelete = async (srv: MCPServer) => {
    const ok = await confirmAction({
      title: '移除 MCP 服务',
      message: `确定移除 MCP 服务「${srv.name}」？`,
      confirmLabel: '确认移除',
      danger: true,
    });
    if (!ok) return;
    await fetchAPI(`/api/v1/mcp/servers/${srv.uid}`, { method: 'DELETE' });
    if (selectedUid === srv.uid) setSelectedUid(null);
    await load();
    onDataChanged();
    flash(`已移除 MCP 服务「${srv.name}」`);
  };

  const handleCallTool = async () => {
    if (!active || !activeTool || calling) return;
    let parsed: Record<string, unknown> = {};
    if (callArgs.trim()) {
      try {
        parsed = JSON.parse(callArgs) as Record<string, unknown>;
      } catch {
        setCallErr('参数 JSON 格式无效，请检查');
        return;
      }
    }
    setCalling(true);
    setCallErr(null);
    setCallResult(null);
    try {
      const res = await fetchAPI<{ isError: boolean; rawText: string; elapsedMs: number }>(
        `/api/v1/mcp/servers/${active.uid}/call`,
        {
          method: 'POST',
          body: JSON.stringify({ toolName: activeTool.name, arguments: parsed }),
        },
      );
      setCallResult(res);
    } catch (e2) {
      setCallErr(e2 instanceof Error ? e2.message : '调用 MCP 工具失败');
    } finally {
      setCalling(false);
    }
  };

  const openExportModal = async () => {
    try {
      const cfg = await fetchAPI<Record<string, unknown>>('/api/v1/mcp/servers/export-config');
      setExportJson(JSON.stringify(cfg, null, 2));
      setCopied(false);
      setExportOpen(true);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '导出配置失败');
    }
  };

  useImperativeHandle(ref, () => ({
    openCreateForm: () => openCreate('form'),
    openImportJson: () => openCreate('json'),
    openExport: () => {
      void openExportModal();
    },
  }));

  // ==================== Detail View: Inspect Discovered Tools & Live Call ====================
  if (active) {
    const tb = transportBadge(active.transport);
    const props = activeTool?.inputSchema?.properties || {};
    const requiredSet = new Set(activeTool?.inputSchema?.required || []);

    return (
      <div className="page-shell">
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <button type="button" className="btn btn-xs" onClick={() => setSelectedUid(null)}>
              <ArrowLeft size={12} /> 返回 MCP 服务列表
            </button>
            <span className={`pill ${tb.cls}`}>{tb.label}</span>
            <h2 className="ws-title mono">{active.name}</h2>
            <span className={`pill ${active.status === 'connected' ? 'is-green' : active.status === 'error' ? 'is-red' : ''}`}>
              {active.status === 'connected'
                ? `已连接 · ${active.toolCount} 个工具`
                : active.status === 'error'
                  ? '连接异常'
                  : '未探测'}
            </span>
          </div>
          <div className="ws-topbar-right">
            <button
              type="button"
              className="btn btn-ink btn-xs"
              disabled={syncingUid === active.uid}
              onClick={() => handleSync(active)}
            >
              {syncingUid === active.uid ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
              {syncingUid === active.uid ? '探测中...' : '连接并同步工具'}
            </button>
            {canWrite && (
              <>
                <button type="button" className="btn btn-xs" onClick={() => openEdit(active)}>
                  <Pencil size={12} /> 编辑配置
                </button>
                <button type="button" className="btn btn-danger btn-xs" onClick={() => handleDelete(active)}>
                  <Trash2 size={12} /> 删除
                </button>
              </>
            )}
          </div>
        </div>

        {toast && <div className="toast-strip">{toast}</div>}
        {err && <div className="alert-strip">{err}</div>}
        {active.status === 'error' && active.lastError && (
          <div className="alert-strip">最近一次连接报错：{active.lastError}</div>
        )}

        <div className="mcp-detail-viewport">
          {/* Connection Metadata Bar */}
          <div className="panel-box" style={{ gap: 8, flexShrink: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                {active.transport === 'stdio' ? <Terminal size={14} color="var(--violet)" /> : <Globe size={14} color="var(--accent)" />}
                <code className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                  {serverEndpointPreview(active)}
                </code>
              </div>
              <span className="muted" style={{ fontSize: 11.5 }}>
                {active.description || '挂载到 Bot 后，Claude / Codex / ACP 引擎将自动加载该 MCP 服务'}
              </span>
            </div>
          </div>

          {activeTools.length === 0 ? (
            <div className="group-empty-state" style={{ flex: 1 }}>
              <div className="empty-state-icon"><Wrench size={22} /></div>
              <strong>尚未拉取到该 MCP 服务的工具清单</strong>
              <p className="muted" style={{ maxWidth: 440, textAlign: 'center', margin: 0 }}>
                点击右上角「连接并同步工具」，FlowDeck 会按标准 MCP JSON-RPC 协议执行 <code>initialize</code> + <code>tools/list</code> 自动发现该服务暴露的全部工具。
              </p>
              <button
                type="button"
                className="btn btn-ink"
                disabled={syncingUid === active.uid}
                onClick={() => handleSync(active)}
              >
                {syncingUid === active.uid ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                立即连接并探测工具
              </button>
            </div>
          ) : (
            <div className="mcp-server-detail-grid">
              {/* Left: Independently Scrollable & Searchable Discovered Tools List */}
              <div className="panel-box mcp-tools-pane">
                <div className="mcp-tools-pane-head">
                  <strong style={{ fontSize: 12.5 }}>
                    发现的 MCP 工具（{toolQuery.trim() ? `${filteredTools.length}/${activeTools.length}` : activeTools.length}）
                  </strong>
                  <div className="sidebar-search" style={{ width: '100%', height: 28 }}>
                    <Search size={12} />
                    <input
                      value={toolQuery}
                      onChange={(e) => setToolQuery(e.target.value)}
                      placeholder={`搜索 ${activeTools.length} 个工具名或描述...`}
                    />
                    {toolQuery && (
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 16, height: 16 }}
                        onClick={() => setToolQuery('')}
                      >
                        <X size={10} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="mcp-tools-scroll">
                  {filteredTools.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12, padding: '16px 8px', textAlign: 'center' }}>
                      没有匹配「{toolQuery}」的工具
                    </div>
                  ) : (
                    filteredTools.map((t) => {
                      const isSel = activeTool?.name === t.name;
                      return (
                        <button
                          key={t.name}
                          type="button"
                          className={`mcp-tool-list-item ${isSel ? 'active' : ''}`}
                          onClick={() => setSelectedToolName(t.name)}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <Wrench size={12} style={{ flexShrink: 0 }} color={isSel ? 'var(--accent)' : 'var(--text-muted)'} />
                            <span className="mono" style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {t.name}
                            </span>
                          </div>
                          {t.description && (
                            <div className="muted mcp-tool-item-desc">
                              {t.description}
                            </div>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right: Always-Visible Independently Scrollable Schema + Live tools/call Tester */}
              {activeTool && (
                <div className="panel-box mcp-tool-inspector">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div>
                      <strong className="mono" style={{ fontSize: 14 }}>{activeTool.name}</strong>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        {activeTool.description || '标准 MCP 工具'}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setCallArgs(buildSampleArgsForTool(activeTool))}
                    >
                      填充示例入参
                    </button>
                  </div>

                  {Object.keys(props).length > 0 && (
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>参数</th>
                          <th>类型</th>
                          <th>说明</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(props).map(([k, v]) => (
                          <tr key={k}>
                            <td className="mono" style={{ fontWeight: 600 }}>
                              {k} {requiredSet.has(k) && <span style={{ color: 'var(--red)' }}>*</span>}
                            </td>
                            <td><span className="pill mono">{v?.type || 'any'}</span></td>
                            <td className="muted">{v?.description || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  <label className="field">
                    <span>在线调试入参（JSON Arguments，将实发标准 MCP <code>tools/call</code>）</span>
                    <textarea
                      className="textarea mono"
                      rows={5}
                      value={callArgs}
                      onChange={(e) => setCallArgs(e.target.value)}
                    />
                  </label>

                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-ink" disabled={calling} onClick={handleCallTool}>
                      {calling ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
                      {calling ? '调用 MCP 服务中...' : `调用 ${activeTool.name}`}
                    </button>
                  </div>

                  {callErr && <div className="alert-strip">{callErr}</div>}
                  {callResult && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className={`pill ${callResult.isError ? 'is-red' : 'is-green'}`}>
                          {callResult.isError ? '返回错误' : 'MCP 调用成功'}
                        </span>
                        <span className="pill mono">{callResult.elapsedMs} ms</span>
                      </div>
                      <pre className="artifact-pre" style={{ maxHeight: 320 }}>
                        {callResult.rawText || '(空返回)'}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ==================== List View: Standard MCP Servers ====================
  return (
    <>
      {toast && <div className="toast-strip">{toast}</div>}
      {err && <div className="alert-strip">{err}</div>}

      <div className="page-scroll">
        <div className="catalog-toolbar">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="sidebar-search" style={{ width: 260 }}>
              <Search size={13} />
              <input
                placeholder="搜索 MCP 服务名、命令或地址..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="ws-pane-tabs">
              <button
                type="button"
                className={`ws-tab ${transportFilter === 'ALL' ? 'active' : ''}`}
                onClick={() => setTransportFilter('ALL')}
              >
                全部 ({servers.length})
              </button>
              <button
                type="button"
                className={`ws-tab ${transportFilter === 'stdio' ? 'active' : ''}`}
                onClick={() => setTransportFilter('stdio')}
              >
                <Terminal size={11} /> Stdio 本地 ({serverStats.stdioCount})
              </button>
              <button
                type="button"
                className={`ws-tab ${transportFilter === 'remote' ? 'active' : ''}`}
                onClick={() => setTransportFilter('remote')}
              >
                <Globe size={11} /> HTTP / SSE ({serverStats.remoteCount})
              </button>
            </div>
          </div>

          <span className={`pill ${serverStats.connected > 0 ? 'is-green' : 'is-cyan'} mono`}>
            {servers.length > 0
              ? `已连接 ${serverStats.connected}/${servers.length} · ${serverStats.totalTools} 个工具`
              : '支持 Stdio / Streamable HTTP / SSE'}
          </span>
        </div>

        {loading ? (
          <div className="empty-state">加载中...</div>
        ) : servers.length === 0 ? (
          <div className="mcp-empty-shell">
            <div className="empty-state-icon"><Server size={22} /></div>
            <strong>尚未接入标准 MCP 服务</strong>
            <p className="muted" style={{ maxWidth: 500, textAlign: 'center', margin: 0, lineHeight: 1.55 }}>
              支持直接粘贴 Cursor / Claude Desktop 的 <code>mcpServers</code> JSON，或通过表单接入本地 <code>npx</code> / <code>uvx</code> 与远程 Streamable HTTP / SSE MCP 服务。
              接入后自动探测真实工具清单，并可一键挂载给任意 Bot。
            </p>
            {canWrite && (
              <>
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <button type="button" className="btn btn-ink" onClick={() => openCreate('form')}>
                    <Plus size={13} /> 接入 MCP 服务
                  </button>
                  <button type="button" className="btn" onClick={() => openCreate('json')}>
                    <FileJson2 size={13} /> 导入 mcpServers JSON
                  </button>
                </div>
                <div className="mcp-quick-presets">
                  <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>常用官方预设（点击快速填充）：</div>
                  <div className="mcp-quick-preset-grid">
                    {SERVER_PRESETS.map((p) => (
                      <button
                        key={p.name}
                        type="button"
                        className="mcp-preset-card"
                        onClick={() => {
                          openCreate('form');
                          applyPreset(p);
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <strong style={{ fontSize: 12.5 }}>{p.label}</strong>
                          <span className={`pill ${transportBadge(p.transport).cls}`} style={{ fontSize: 10 }}>
                            {p.transport.toUpperCase()}
                          </span>
                        </div>
                        <span className="muted" style={{ fontSize: 11.5 }}>{p.description}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            <Server size={24} />
            <span>没有匹配当前筛选条件的 MCP 服务</span>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setQuery('');
                setTransportFilter('ALL');
              }}
            >
              清空筛选
            </button>
          </div>
        ) : (
          <div className="catalog-grid">
            {filtered.map((srv) => {
              const tb = transportBadge(srv.transport);
              const isSyncing = syncingUid === srv.uid;
              return (
                <article
                  key={srv.uid}
                  className={`catalog-card ${!srv.enabled ? 'is-dimmed' : ''}`}
                  onClick={() => setSelectedUid(srv.uid)}
                >
                  <div className="catalog-card-top">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                      <div className="catalog-icon">
                        {srv.transport === 'stdio' ? <Terminal size={15} /> : <Globe size={15} />}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <strong className="mono" style={{ fontSize: 13.5, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {srv.name}
                        </strong>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                          <span className={`pill ${tb.cls}`}>{tb.label}</span>
                          <span className={`pill ${srv.status === 'connected' ? 'is-green' : srv.status === 'error' ? 'is-red' : ''}`}>
                            <span className={`dot ${srv.status === 'connected' ? 'is-done' : srv.status === 'error' ? 'is-failed' : ''}`} style={{ width: 6, height: 6 }} />
                            {srv.status === 'connected' ? `${srv.toolCount} 个工具` : srv.status === 'error' ? '连接失败' : '待探测'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <p className="catalog-desc" style={{ margin: 0 }}>
                    {srv.description || (srv.status === 'error' && srv.lastError ? `报错：${srv.lastError}` : '点击查看发现的 MCP 工具并在线调试')}
                  </p>

                  <code className="code-preview-line mono" title={serverEndpointPreview(srv)}>
                    {serverEndpointPreview(srv)}
                  </code>

                  <div className="catalog-card-foot" onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={isSyncing}
                        onClick={() => handleSync(srv)}
                      >
                        {isSyncing ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />}
                        {isSyncing ? '探测中' : '探测工具'}
                      </button>
                      <button
                        type="button"
                        className={`pill ${srv.enabled ? 'is-green' : ''}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => handleToggleEnabled(srv)}
                      >
                        {srv.enabled ? '已启用' : '已停用'}
                      </button>
                    </div>
                    {canWrite && (
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button type="button" className="btn btn-xs" title="编辑" onClick={() => openEdit(srv)}>
                          <Pencil size={11} />
                        </button>
                        <button type="button" className="btn btn-xs btn-danger" title="删除" onClick={() => handleDelete(srv)}>
                          <Trash2 size={11} />
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Add / Edit / JSON Import Modal */}
      {modalOpen && (
        <div className="modal-backdrop" onClick={() => setModalOpen(false)}>
          <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Plug size={15} />
                <strong>{editing ? `编辑 MCP 服务：${editing.name}` : '接入标准 MCP 服务'}</strong>
              </div>
              <button type="button" className="icon-btn" onClick={() => setModalOpen(false)}>
                <X size={15} />
              </button>
            </div>

            {!editing && (
              <div className="ws-filterbar" style={{ background: 'var(--sidebar-bg)' }}>
                <div className="ws-pane-tabs">
                  <button
                    type="button"
                    className={`ws-tab ${modalMode === 'form' ? 'active' : ''}`}
                    onClick={() => setModalMode('form')}
                  >
                    <Server size={12} /> 表单配置（Stdio / HTTP / SSE）
                  </button>
                  <button
                    type="button"
                    className={`ws-tab ${modalMode === 'json' ? 'active' : ''}`}
                    onClick={() => setModalMode('json')}
                  >
                    <FileJson2 size={12} /> 粘贴标准 mcpServers JSON
                  </button>
                </div>
              </div>
            )}

            {modalMode === 'json' && !editing ? (
              <form className="dialog-body" onSubmit={handleImportJSON}>
                {err && <div className="alert-strip">{err}</div>}
                <div className="muted" style={{ fontSize: 12 }}>
                  直接粘贴 Cursor、Claude Desktop 或 GitHub 文档中的 <code>{`{"mcpServers": {...}}`}</code> 配置，一次可导入多个标准 MCP 服务。
                </div>
                <textarea
                  className="textarea mono"
                  rows={12}
                  value={jsonInput}
                  onChange={(e) => setJsonInput(e.target.value)}
                  required
                />
                <label className="checkbox-inline">
                  <input type="checkbox" checked={jsonOverwrite} onChange={(e) => setJsonOverwrite(e.target.checked)} />
                  <span>同名服务已存在时自动覆盖更新</span>
                </label>
                <div className="dialog-foot">
                  <button type="button" className="btn" onClick={() => setModalOpen(false)}>取消</button>
                  <button type="submit" className="btn btn-ink" disabled={saving}>
                    {saving ? '导入中...' : '解析并导入 MCP 服务'}
                  </button>
                </div>
              </form>
            ) : (
              <form className="dialog-body" onSubmit={handleSaveForm}>
                {err && <div className="alert-strip">{err}</div>}

                {!editing && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="muted" style={{ fontSize: 11.5 }}>常用模板一键填入：</span>
                    {SERVER_PRESETS.map((p) => (
                      <button key={p.name} type="button" className="btn btn-xs" onClick={() => applyPreset(p)}>
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="field-row">
                  <label className="field">
                    <span>服务名称（唯一标识，如 filesystem / github / context7）</span>
                    <input
                      className="input mono"
                      placeholder="filesystem"
                      value={fName}
                      onChange={(e) => setFName(e.target.value)}
                      required
                    />
                  </label>
                  <label className="field" style={{ flex: 0.75 }}>
                    <span>协议类型 (Transport)</span>
                    <select
                      className="select"
                      value={fTransport}
                      onChange={(e) => {
                        setFTransport(e.target.value as 'stdio' | 'http' | 'sse');
                        setFKvRows([]);
                      }}
                    >
                      <option value="stdio">Stdio 本地命令 (npx / uvx / node)</option>
                      <option value="http">Streamable HTTP (远程 MCP URL)</option>
                      <option value="sse">SSE 远程服务 (Legacy MCP SSE)</option>
                    </select>
                  </label>
                </div>

                <label className="field">
                  <span>用途说明（可选）</span>
                  <input
                    className="input"
                    placeholder="例如：允许 Agent 读取指定文档目录或查询上下文"
                    value={fDesc}
                    onChange={(e) => setFDesc(e.target.value)}
                  />
                </label>

                {fTransport === 'stdio' ? (
                  <>
                    <div className="field-row">
                      <label className="field" style={{ flex: 0.65 }}>
                        <span>启动命令 (command)</span>
                        <input
                          className="input mono"
                          placeholder="npx / uvx / node / python3"
                          value={fCommand}
                          onChange={(e) => setFCommand(e.target.value)}
                          required
                        />
                      </label>
                      <label className="field" style={{ flex: 1.5 }}>
                        <span>启动参数 (args，每行一个参数)</span>
                        <textarea
                          className="textarea mono"
                          rows={3}
                          placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/me/project'}
                          value={fArgsText}
                          onChange={(e) => setFArgsText(e.target.value)}
                        />
                      </label>
                    </div>
                  </>
                ) : (
                  <label className="field">
                    <span>MCP 服务地址 (URL)</span>
                    <input
                      className="input mono"
                      placeholder={fTransport === 'sse' ? 'https://mcp.example.com/sse' : 'https://mcp.example.com/mcp'}
                      value={fUrl}
                      onChange={(e) => setFUrl(e.target.value)}
                      required
                    />
                  </label>
                )}

                {/* Env Vars (Stdio) or HTTP Headers (HTTP/SSE) */}
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {fTransport === 'stdio'
                        ? '环境变量 (env，支持 ${HOST_ENV} 引用，避免明文存密钥)'
                        : '请求头 (headers，如 Authorization: Bearer ${TOKEN})'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setFKvRows((prev) => [...prev, { key: '', value: '' }])}
                    >
                      <Plus size={11} /> 添加项
                    </button>
                  </div>
                  {fKvRows.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {fKvRows.map((row, idx) => (
                        <div key={idx} className="kv-table-row">
                          <input
                            className="input mono"
                            placeholder={fTransport === 'stdio' ? 'GITHUB_TOKEN' : 'Authorization'}
                            value={row.key}
                            onChange={(e) =>
                              setFKvRows((prev) => prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)))
                            }
                          />
                          <input
                            className="input mono"
                            placeholder={fTransport === 'stdio' ? '${GITHUB_TOKEN}' : 'Bearer ${API_TOKEN}'}
                            value={row.value}
                            onChange={(e) =>
                              setFKvRows((prev) => prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))
                            }
                          />
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => setFKvRows((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {!editing && (
                  <label className="checkbox-inline">
                    <input type="checkbox" checked={fAutoSync} onChange={(e) => setFAutoSync(e.target.checked)} />
                    <span>保存后立即按 MCP 协议连接并自动发现工具列表</span>
                  </label>
                )}

                <div className="dialog-foot">
                  <button type="button" className="btn" onClick={() => setModalOpen(false)}>取消</button>
                  <button type="submit" className="btn btn-ink" disabled={saving}>
                    {saving ? '保存并探测中...' : editing ? '保存修改' : '保存 MCP 服务'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Export Standard mcp.json Modal */}
      {exportOpen && (
        <div className="modal-backdrop" onClick={() => setExportOpen(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <strong>导出标准 mcp.json（Cursor / Claude Desktop / Claude Code 通用）</strong>
              <button type="button" className="icon-btn" onClick={() => setExportOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="dialog-body">
              <pre className="artifact-pre" style={{ maxHeight: 360 }}>{exportJson}</pre>
              <div className="dialog-foot">
                <button
                  type="button"
                  className="btn btn-ink"
                  onClick={() => {
                    navigator.clipboard?.writeText(exportJson).catch(() => {});
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? '已复制' : '复制 JSON'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
});
