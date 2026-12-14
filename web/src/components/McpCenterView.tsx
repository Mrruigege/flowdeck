import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  FileCode2,
  History,
  Pencil,
  Play,
  Plug,
  Plus,
  Search,
  Share2,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { fetchAPI, LOCAL_API_BASE } from '../api';
import type { MCPTool, MCPToolCallLog, Scope } from '../types';

interface McpCenterViewProps {
  canWrite: boolean;
  onDataChanged: () => void;
}

interface ParamRow {
  name: string;
  type: 'string' | 'number' | 'boolean';
  required: boolean;
  description: string;
}

interface InvokeResponse {
  statusCode: number;
  body: string;
  isError: boolean;
}

function methodPillClass(method: string): string {
  switch ((method || 'GET').toUpperCase()) {
    case 'GET':
      return 'is-cyan';
    case 'POST':
      return 'is-blue';
    case 'PUT':
    case 'PATCH':
      return 'is-amber';
    case 'DELETE':
      return 'is-red';
    default:
      return '';
  }
}

function parseSchemaParams(schemaJson: string, urlTemplate: string): ParamRow[] {
  const rows: ParamRow[] = [];
  const seen = new Set<string>();
  try {
    const parsed = JSON.parse(schemaJson || '{}') as {
      properties?: Record<string, { type?: string; description?: string }>;
      required?: string[];
    };
    const reqSet = new Set(Array.isArray(parsed.required) ? parsed.required : []);
    if (parsed.properties && typeof parsed.properties === 'object') {
      for (const [k, v] of Object.entries(parsed.properties)) {
        const t = v?.type === 'number' || v?.type === 'integer' ? 'number' : v?.type === 'boolean' ? 'boolean' : 'string';
        rows.push({
          name: k,
          type: t,
          required: reqSet.has(k),
          description: v?.description || '',
        });
        seen.add(k);
      }
    }
  } catch {
    // ignore malformed schema
  }
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(urlTemplate || '')) !== null) {
    if (!seen.has(m[1])) {
      rows.push({ name: m[1], type: 'string', required: true, description: 'URL 路径/查询参数' });
      seen.add(m[1]);
    }
  }
  return rows;
}

function buildSchemaFromParams(rows: ParamRow[]): string {
  const properties: Record<string, { type: string; description?: string }> = {};
  const required: string[] = [];
  for (const r of rows) {
    const key = r.name.trim();
    if (!key) continue;
    properties[key] = {
      type: r.type,
      ...(r.description.trim() ? { description: r.description.trim() } : {}),
    };
    if (r.required) required.push(key);
  }
  return JSON.stringify({ type: 'object', properties, required }, null, 2);
}

function generateSampleArgs(tool: MCPTool): string {
  const params = parseSchemaParams(tool.inputSchemaJson, tool.urlTemplate);
  const sample: Record<string, unknown> = {};
  for (const p of params) {
    if (p.type === 'number') sample[p.name] = 1;
    else if (p.type === 'boolean') sample[p.name] = true;
    else sample[p.name] = `sample_${p.name}`;
  }
  return JSON.stringify(sample, null, 2);
}

function prettyResponse(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function McpCenterView({ canWrite, onDataChanged }: McpCenterViewProps) {
  const [tools, setTools] = useState<MCPTool[]>([]);
  const [logs, setLogs] = useState<MCPToolCallLog[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'test' | 'logs'>('test');
  const [query, setQuery] = useState('');
  const [methodFilter, setMethodFilter] = useState<string>('ALL');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Dry-Run state
  const [testArgs, setTestArgs] = useState('{}');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<(InvokeResponse & { elapsedMs: number }) | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  // Create/Edit Tool Modal
  const formRef = useRef<HTMLDialogElement | null>(null);
  const [editing, setEditing] = useState<MCPTool | null>(null);
  const [fName, setFName] = useState('');
  const [fMethod, setFMethod] = useState('GET');
  const [fUrl, setFUrl] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fScope, setFScope] = useState<Scope>('TEAM');
  const [fHeaders, setFHeaders] = useState('');
  const [fBody, setFBody] = useState('');
  const [fParams, setFParams] = useState<ParamRow[]>([]);

  // OpenAPI Batch Import Modal
  const openapiRef = useRef<HTMLDialogElement | null>(null);
  const [oaBaseUrl, setOaBaseUrl] = useState('');
  const [oaPrefix, setOaPrefix] = useState('');
  const [oaHeaders, setOaHeaders] = useState('');
  const [oaSpec, setOaSpec] = useState('');
  const [oaImporting, setOaImporting] = useState(false);

  // Share Snippets Modal
  const shareRef = useRef<HTMLDialogElement | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const load = async () => {
    try {
      const [tl, lg] = await Promise.all([
        fetchAPI<MCPTool[]>('/api/v1/mcp/tools'),
        fetchAPI<MCPToolCallLog[]>('/api/v1/mcp/logs'),
      ]);
      setTools(tl);
      setLogs(lg);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载 MCP 工具失败');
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

  const active = tools.find((t) => t.uid === selectedUid) || null;

  const openDetail = (tool: MCPTool) => {
    setSelectedUid(tool.uid);
    setDetailTab('test');
    setTestArgs(generateSampleArgs(tool));
    setTestResult(null);
    setTestError(null);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tools.filter((t) => {
      if (methodFilter !== 'ALL' && t.method.toUpperCase() !== methodFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        t.urlTemplate.toLowerCase().includes(q)
      );
    });
  }, [tools, query, methodFilter]);

  const activeParams = useMemo(
    () => (active ? parseSchemaParams(active.inputSchemaJson, active.urlTemplate) : []),
    [active]
  );

  const activeLogs = useMemo(
    () => (active ? logs.filter((l) => l.toolUid === active.uid || l.toolName === active.name) : logs),
    [active, logs]
  );

  const openCreate = () => {
    setEditing(null);
    setFName('');
    setFMethod('GET');
    setFUrl('');
    setFDesc('');
    setFScope('TEAM');
    setFHeaders('');
    setFBody('');
    setFParams([]);
    formRef.current?.showModal();
  };

  const openEdit = (tool: MCPTool) => {
    setEditing(tool);
    setFName(tool.name);
    setFMethod(tool.method || 'GET');
    setFUrl(tool.urlTemplate);
    setFDesc(tool.description || '');
    setFScope(tool.scope);
    setFHeaders(tool.headersJson || '');
    setFBody(tool.bodyTemplate || '');
    setFParams(parseSchemaParams(tool.inputSchemaJson, tool.urlTemplate));
    formRef.current?.showModal();
  };

  const extractParamsFromUrl = () => {
    const merged = parseSchemaParams(buildSchemaFromParams(fParams), `${fUrl} ${fBody}`);
    setFParams(merged);
  };

  const handleSaveTool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fName.trim() || !fUrl.trim()) return;
    setErr(null);
    if (fHeaders.trim()) {
      try {
        JSON.parse(fHeaders);
      } catch {
        setErr('Headers JSON 格式无效，请检查引号与逗号');
        return;
      }
    }
    const schemaJson = buildSchemaFromParams(fParams);
    try {
      if (editing) {
        const updated = await fetchAPI<MCPTool>(`/api/v1/mcp/tools/${editing.uid}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: fName.trim(),
            method: fMethod,
            urlTemplate: fUrl.trim(),
            description: fDesc.trim(),
            headersJson: fHeaders.trim(),
            bodyTemplate: fBody.trim(),
            inputSchemaJson: schemaJson,
          }),
        });
        setTestArgs(generateSampleArgs(updated));
        flash(`MCP 工具「${updated.name}」已更新`);
      } else {
        const created = await fetchAPI<MCPTool>('/api/v1/mcp/tools', {
          method: 'POST',
          body: JSON.stringify({
            scope: fScope,
            name: fName.trim(),
            method: fMethod,
            urlTemplate: fUrl.trim(),
            description: fDesc.trim() || fName.trim(),
            headersJson: fHeaders.trim(),
            bodyTemplate: fBody.trim(),
            inputSchemaJson: schemaJson,
          }),
        });
        openDetail(created);
        flash(`已注册 MCP 工具「${created.name}」`);
      }
      formRef.current?.close();
      await load();
      onDataChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存 MCP 工具失败');
    }
  };

  const handleDeleteTool = async (tool: MCPTool) => {
    await fetchAPI(`/api/v1/mcp/tools/${tool.uid}`, { method: 'DELETE' });
    setSelectedUid(null);
    await load();
    onDataChanged();
    flash(`已删除 MCP 工具「${tool.name}」`);
  };

  const handleDryRun = async () => {
    if (!active || testing) return;
    setTestError(null);
    setTestResult(null);
    let parsedArgs: Record<string, unknown> = {};
    if (testArgs.trim()) {
      try {
        parsedArgs = JSON.parse(testArgs) as Record<string, unknown>;
      } catch {
        setTestError('调用参数 JSON 格式无效，请检查后重试');
        return;
      }
    }
    setTesting(true);
    const t0 = performance.now();
    try {
      const res = await fetchAPI<InvokeResponse>(`/api/v1/mcp/tools/${active.uid}/invoke`, {
        method: 'POST',
        body: JSON.stringify({ arguments: parsedArgs }),
      });
      setTestResult({ ...res, elapsedMs: Math.round(performance.now() - t0) });
      await load();
    } catch (e) {
      setTestError(e instanceof Error ? e.message : '调用失败');
      await load();
    } finally {
      setTesting(false);
    }
  };

  const handleImportOpenAPI = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oaSpec.trim() || oaImporting) return;
    setOaImporting(true);
    setErr(null);
    try {
      const res = await fetchAPI<{ importedCount: number; tools: MCPTool[] }>('/api/v1/mcp/tools/import-openapi', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl: oaBaseUrl.trim(),
          prefix: oaPrefix.trim(),
          headersJson: oaHeaders.trim(),
          specJson: oaSpec.trim(),
        }),
      });
      openapiRef.current?.close();
      setOaSpec('');
      await load();
      onDataChanged();
      flash(`OpenAPI 导入成功：共注册/更新 ${res.importedCount} 个 MCP 工具`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'OpenAPI 导入失败');
    } finally {
      setOaImporting(false);
    }
  };

  const handleReadOpenAPIFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setOaSpec(reader.result);
    };
    reader.readAsText(file);
  };

  const gatewayUrl = `${LOCAL_API_BASE || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:18420')}/api/v1/mcp/rpc`;

  const cursorSnippet = JSON.stringify(
    {
      mcpServers: {
        'flowdeck-gateway': {
          url: gatewayUrl,
          headers: {
            Authorization: 'Bearer <YOUR_FLOWDECK_TOKEN>',
          },
        },
      },
    },
    null,
    2
  );

  const claudeCodeSnippet = `claude mcp add --transport http flowdeck-gateway ${gatewayUrl} \\\n  --header "Authorization: Bearer <YOUR_FLOWDECK_TOKEN>"`;

  const curlSnippet = `curl -X POST ${gatewayUrl} \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
  };

  return (
    <div className="page-shell">
      {active ? (
        <>
          {/* MCP Detail Workbench */}
          <div className="ws-topbar">
            <div className="ws-topbar-left">
              <button type="button" className="btn btn-xs" onClick={() => setSelectedUid(null)}>
                <ArrowLeft size={12} /> 返回 MCP 中心
              </button>
              <span className={`pill mono ${methodPillClass(active.method)}`}>{active.method}</span>
              <h2 className="ws-title mono">{active.name}</h2>
              <span className={`pill ${active.scope === 'TEAM' ? 'is-blue' : 'is-violet'}`}>
                {active.scope === 'TEAM' ? '团队共享' : '个人'}
              </span>
            </div>
            <div className="ws-topbar-right">
              <button type="button" className="btn btn-xs" onClick={() => shareRef.current?.showModal()}>
                <Share2 size={12} /> 接入配置
              </button>
              {canWrite && (
                <>
                  <button type="button" className="btn btn-ink btn-xs" onClick={() => openEdit(active)}>
                    <Pencil size={12} /> 编辑接口
                  </button>
                  <button type="button" className="btn btn-danger btn-xs" onClick={() => handleDeleteTool(active)}>
                    <Trash2 size={12} /> 删除
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="ws-subbar">
            <div className="ws-pane-tabs">
              <button
                type="button"
                className={`ws-tab ${detailTab === 'test' ? 'active' : ''}`}
                onClick={() => setDetailTab('test')}
              >
                <Play size={12} /> 在线试跑与接口配置 (Dry-Run)
              </button>
              <button
                type="button"
                className={`ws-tab ${detailTab === 'logs' ? 'active' : ''}`}
                onClick={() => setDetailTab('logs')}
              >
                <History size={12} /> 调用审计日志 ({activeLogs.length})
              </button>
            </div>
          </div>

          {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
          {err && <div className="alert-strip">{err}</div>}

          <div className="page-scroll">
            {detailTab === 'test' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 1fr) minmax(340px, 1.25fr)', gap: 14, alignItems: 'start' }}>
                {/* Left: Structured Endpoint Specification */}
                <div className="panel-box">
                  <strong>接口定义与参数契约</strong>
                  <div className="muted">{active.description || '无描述'}</div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', background: 'var(--surface-elevated)', borderRadius: 6, border: '1px solid var(--border)' }}>
                    <span className={`pill mono ${methodPillClass(active.method)}`}>{active.method}</span>
                    <code className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>{active.urlTemplate}</code>
                  </div>

                  <div>
                    <div className="muted" style={{ marginBottom: 6, fontWeight: 500 }}>入参 Schema（{activeParams.length} 个参数）</div>
                    {activeParams.length === 0 ? (
                      <div className="muted" style={{ fontSize: 11.5 }}>该接口无必填参数，可直接空对象 `{}` 调用。</div>
                    ) : (
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>参数名</th>
                            <th>类型</th>
                            <th>说明</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeParams.map((p) => (
                            <tr key={p.name}>
                              <td className="mono" style={{ fontWeight: 600 }}>
                                {p.name} {p.required && <span style={{ color: 'var(--red)' }}>*</span>}
                              </td>
                              <td><span className="pill mono">{p.type}</span></td>
                              <td className="muted">{p.description || '-'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  {active.headersJson && (
                    <div>
                      <div className="muted" style={{ marginBottom: 4 }}>自定义 Headers（支持 `${'{ENV}'}` 环境变量展开）</div>
                      <pre className="artifact-pre" style={{ maxHeight: 110 }}>{active.headersJson}</pre>
                    </div>
                  )}

                  {active.bodyTemplate && (
                    <div>
                      <div className="muted" style={{ marginBottom: 4 }}>Body 模板</div>
                      <pre className="artifact-pre" style={{ maxHeight: 130 }}>{active.bodyTemplate}</pre>
                    </div>
                  )}
                </div>

                {/* Right: Interactive Online Dry-Run Tester */}
                <div className="panel-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Play size={14} /> 在线试跑调试（实发 HTTP 请求并写入审计日志）
                    </strong>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setTestArgs(generateSampleArgs(active))}
                    >
                      重置示例参数
                    </button>
                  </div>

                  <label className="field">
                    <span>调用参数（JSON Arguments）</span>
                    <textarea
                      className="textarea"
                      rows={6}
                      value={testArgs}
                      onChange={(e) => setTestArgs(e.target.value)}
                      placeholder='{"id": "123"}'
                    />
                  </label>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-ink"
                      disabled={testing || !canWrite}
                      onClick={handleDryRun}
                    >
                      <Play size={12} /> {testing ? '请求执行中...' : '发送试跑请求'}
                    </button>
                  </div>

                  {testError && <div className="alert-strip">{testError}</div>}

                  {testResult && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className={`pill mono ${testResult.isError ? 'is-red' : 'is-green'}`}>
                          HTTP {testResult.statusCode}
                        </span>
                        <span className="pill mono">{testResult.elapsedMs} ms</span>
                        <span className="muted" style={{ fontSize: 11.5 }}>
                          {testResult.isError ? '目标接口返回非 2xx 错误' : '调用成功，Agent 可直接消费此结果'}
                        </span>
                      </div>
                      <pre className="artifact-pre" style={{ maxHeight: 320 }}>
                        {prettyResponse(testResult.body || '(empty response)')}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="panel-box">
                <strong>调用审计记录（{activeLogs.length} 条）</strong>
                {activeLogs.length === 0 ? (
                  <div className="muted">该工具尚无调用记录。点击「在线试跑」或由 Cursor / Claude Code 经 `/api/v1/mcp/rpc` 调用后自动记录。</div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>来源</th>
                        <th>目标 URL</th>
                        <th>入参</th>
                        <th>状态</th>
                        <th>耗时</th>
                        <th>错误信息</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeLogs.map((lg) => (
                        <tr key={lg.uid}>
                          <td><span className="pill">{lg.callerSource}</span></td>
                          <td className="mono" style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={lg.resolvedUrl}>
                            {lg.resolvedUrl}
                          </td>
                          <td className="mono muted" style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={lg.requestArgsJson}>
                            {lg.requestArgsJson || '{}'}
                          </td>
                          <td>
                            <span className={`pill mono ${lg.success ? 'is-green' : 'is-red'}`}>
                              {lg.statusCode || 'ERR'}
                            </span>
                          </td>
                          <td className="mono">{lg.elapsedMs}ms</td>
                          <td className="muted">{lg.errorMessage || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          {/* MCP Catalog View */}
          <div className="ws-topbar">
            <div className="ws-topbar-left">
              <Plug size={15} />
              <h2 className="ws-title">MCP 能力中心（{tools.length}）</h2>
              <span className="muted">零代码将内部 HTTP / OpenAPI 转为标准 MCP 工具，支持在线试跑与一键下发给 Cursor / Claude Code</span>
            </div>
            <div className="ws-topbar-right">
              <button type="button" className="btn" onClick={() => shareRef.current?.showModal()}>
                <Share2 size={13} /> 接入配置分享
              </button>
              {canWrite && (
                <>
                  <button type="button" className="btn" onClick={() => openapiRef.current?.showModal()}>
                    <FileCode2 size={13} /> OpenAPI 批量导入
                  </button>
                  <button type="button" className="btn btn-ink" onClick={openCreate}>
                    <Plus size={13} /> 注册 MCP 工具
                  </button>
                </>
              )}
            </div>
          </div>

          {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
          {err && <div className="alert-strip">{err}</div>}

          <div className="page-scroll">
            <div className="catalog-toolbar">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <div className="sidebar-search" style={{ width: 280 }}>
                  <Search size={13} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索工具名、URL 或描述..." />
                </div>
                <div className="ws-pane-tabs">
                  {(['ALL', 'GET', 'POST', 'PUT', 'DELETE'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`ws-tab ${methodFilter === m ? 'active' : ''}`}
                      onClick={() => setMethodFilter(m)}
                    >
                      {m === 'ALL' ? `全部 (${tools.length})` : m}
                    </button>
                  ))}
                </div>
              </div>
              <span className="pill is-cyan mono">JSON-RPC 2.0: /api/v1/mcp/rpc</span>
            </div>

            {filtered.length === 0 ? (
              <div className="empty-state">
                <Plug size={28} />
                <span>没有匹配的 MCP 工具</span>
                {canWrite && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn" onClick={() => openapiRef.current?.showModal()}>
                      <FileCode2 size={12} /> OpenAPI 批量导入
                    </button>
                    <button type="button" className="btn btn-ink" onClick={openCreate}>
                      <Plus size={12} /> 注册首个 MCP 工具
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="catalog-grid">
                {filtered.map((tl) => {
                  const pCount = parseSchemaParams(tl.inputSchemaJson, tl.urlTemplate).length;
                  const callCount = logs.filter((l) => l.toolUid === tl.uid || l.toolName === tl.name).length;
                  return (
                    <article key={tl.uid} className="catalog-card" onClick={() => openDetail(tl)}>
                      <div className="catalog-card-head">
                        <div className="catalog-icon">
                          <Plug size={16} />
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="mono" style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {tl.name}
                          </div>
                          <div className="mono muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {tl.urlTemplate}
                          </div>
                        </div>
                        <span className={`pill mono ${methodPillClass(tl.method)}`}>{tl.method}</span>
                      </div>
                      <p className="catalog-desc">{tl.description || '点击进入详情页在线试跑与查看调用日志'}</p>
                      <div className="catalog-foot">
                        <span>{pCount} 个参数 · 调用 {callCount} 次</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          在线试跑 <ArrowRight size={11} />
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

      {/* Create / Edit MCP Tool Dialog */}
      <dialog
        ref={formRef}
        className="ide-dialog"
        style={{ width: 'min(720px, calc(100vw - 24px))' }}
        onClick={(e) => e.target === formRef.current && formRef.current?.close()}
      >
        <form className="dialog-body" onSubmit={handleSaveTool}>
          <h3>{editing ? `编辑 MCP 工具：${editing.name}` : '注册 HTTP → MCP 工具'}</h3>
          <div className="field-row">
            <label className="field" style={{ flex: 1.5 }}>
              <span>工具名称（Agent 可见的函数名）</span>
              <input
                className="input mono"
                value={fName}
                onChange={(e) => setFName(e.target.value)}
                placeholder="如：jira_get_issue 或 order_query"
                required
              />
            </label>
            <label className="field" style={{ maxWidth: 130 }}>
              <span>HTTP 方法</span>
              <select className="select" value={fMethod} onChange={(e) => setFMethod(e.target.value)}>
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>
            </label>
          </div>

          <label className="field">
            <span>URL 模板（用 `{'{{param}}'}` 声明动态路径或查询参数）</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={fUrl}
                onChange={(e) => setFUrl(e.target.value)}
                placeholder="https://api.company.com/v1/orders/{{orderId}}?env={{env}}"
                required
              />
              <button type="button" className="btn btn-xs" onClick={extractParamsFromUrl} title="自动从 URL 与 Body 模板中提取 {{参数}}">
                <Wand2 size={12} /> 提取参数
              </button>
            </div>
          </label>

          <label className="field">
            <span>功能说明（帮助 AI 判断何时调用此工具）</span>
            <input
              className="input"
              value={fDesc}
              onChange={(e) => setFDesc(e.target.value)}
              placeholder="例如：根据订单号查询订单详情、物流状态与退款记录"
            />
          </label>

          {/* Visual Parameter Builder */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, border: '1px solid var(--border)', borderRadius: 7, background: 'var(--surface-elevated)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>入参定义（可视化配置，自动生成 JSON Schema）</span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setFParams((prev) => [...prev, { name: '', type: 'string', required: true, description: '' }])}
              >
                <Plus size={11} /> 添加参数
              </button>
            </div>
            {fParams.length === 0 ? (
              <div className="muted" style={{ fontSize: 11.5 }}>暂无参数。点击「提取参数」或「添加参数」定义入参。</div>
            ) : (
              fParams.map((p, idx) => (
                <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    className="input mono"
                    style={{ width: 130 }}
                    value={p.name}
                    onChange={(e) => setFParams((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                    placeholder="参数名"
                  />
                  <select
                    className="select"
                    style={{ width: 96 }}
                    value={p.type}
                    onChange={(e) => setFParams((prev) => prev.map((x, i) => (i === idx ? { ...x, type: e.target.value as ParamRow['type'] } : x)))}
                  >
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                  </select>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    value={p.description}
                    onChange={(e) => setFParams((prev) => prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))}
                    placeholder="参数说明"
                  />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, whiteSpace: 'nowrap' }}>
                    <input
                      type="checkbox"
                      checked={p.required}
                      onChange={(e) => setFParams((prev) => prev.map((x, i) => (i === idx ? { ...x, required: e.target.checked } : x)))}
                    />
                    必填
                  </label>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setFParams((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="field-row">
            <label className="field">
              <span>自定义 Headers JSON（可选，支持 `${'{API_TOKEN}'}` 引用环境变量）</span>
              <input
                className="input mono"
                value={fHeaders}
                onChange={(e) => setFHeaders(e.target.value)}
                placeholder='{"Authorization": "Bearer ${INTERNAL_API_TOKEN}"}'
              />
            </label>
          </div>

          {fMethod !== 'GET' && fMethod !== 'DELETE' && (
            <label className="field">
              <span>请求 Body 模板（可选，支持 `{'{{param}}'}` 占位符）</span>
              <textarea
                className="textarea"
                rows={4}
                value={fBody}
                onChange={(e) => setFBody(e.target.value)}
                placeholder='{"orderId": "{{orderId}}", "reason": "{{reason}}"}'
              />
            </label>
          )}

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => formRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">{editing ? '保存修改' : '注册 MCP 工具'}</button>
          </div>
        </form>
      </dialog>

      {/* OpenAPI 3.0 Batch Import Dialog */}
      <dialog
        ref={openapiRef}
        className="ide-dialog"
        style={{ width: 'min(700px, calc(100vw - 24px))' }}
        onClick={(e) => e.target === openapiRef.current && openapiRef.current?.close()}
      >
        <form className="dialog-body" onSubmit={handleImportOpenAPI}>
          <h3>OpenAPI 3.0 / Swagger JSON 批量导入为 MCP 工具</h3>
          <p className="muted" style={{ margin: 0 }}>
            自动解析所有 paths 与 path/query 参数，将 <code>{'{id}'}</code> 转换为 <code>{'{{id}}'}</code> 并幂等注册为 MCP 工具。
          </p>
          <div className="field-row">
            <label className="field" style={{ flex: 2 }}>
              <span>Base URL（留空则自动读取 spec.servers[0].url）</span>
              <input className="input mono" value={oaBaseUrl} onChange={(e) => setOaBaseUrl(e.target.value)} placeholder="https://api.internal.company.com" />
            </label>
            <label className="field">
              <span>工具名前缀（可选）</span>
              <input className="input mono" value={oaPrefix} onChange={(e) => setOaPrefix(e.target.value)} placeholder="如：crm" />
            </label>
          </div>
          <label className="field">
            <span>公共认证 Headers JSON（可选，支持 `${'{ENV}'}`）</span>
            <input className="input mono" value={oaHeaders} onChange={(e) => setOaHeaders(e.target.value)} placeholder='{"Authorization": "Bearer ${CRM_TOKEN}"}' />
          </label>
          <label className="field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>OpenAPI JSON 内容</span>
              <label className="btn btn-xs" style={{ cursor: 'pointer' }}>
                <Upload size={11} /> 选择本地 .json 文件
                <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={handleReadOpenAPIFile} />
              </label>
            </div>
            <textarea
              className="textarea"
              rows={9}
              value={oaSpec}
              onChange={(e) => setOaSpec(e.target.value)}
              placeholder='{"openapi":"3.0.0","servers":[{"url":"https://api.example.com"}],"paths":{"/users/{id}":{"get":{"operationId":"get_user","summary":"查询用户"}}}}'
              required
            />
          </label>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => openapiRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink" disabled={oaImporting || !oaSpec.trim()}>
              {oaImporting ? '正在解析导入...' : '立即批量导入'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Share / Client Integration Snippets Dialog */}
      <dialog
        ref={shareRef}
        className="ide-dialog"
        style={{ width: 'min(660px, calc(100vw - 24px))' }}
        onClick={(e) => e.target === shareRef.current && shareRef.current?.close()}
      >
        <div className="dialog-body">
          <h3>一键接入到 Cursor / Claude Code / 外部 Agent</h3>
          <p className="muted" style={{ margin: 0 }}>
            团队成员登录 FlowDeck Desktop 后会自动生成 <code>.flowdeck/mcp.json</code>；也可以复制下方配置手动接入任意支持 Streamable HTTP MCP 的客户端。
          </p>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <strong style={{ fontSize: 12.5 }}>Cursor / Windsurf (`mcp.json`)</strong>
              <button type="button" className="btn btn-xs" onClick={() => copyText('cursor', cursorSnippet)}>
                {copiedKey === 'cursor' ? <Check size={11} /> : <Copy size={11} />}
                {copiedKey === 'cursor' ? '已复制' : '复制'}
              </button>
            </div>
            <pre className="artifact-pre">{cursorSnippet}</pre>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <strong style={{ fontSize: 12.5 }}>Claude Code CLI</strong>
              <button type="button" className="btn btn-xs" onClick={() => copyText('claude', claudeCodeSnippet)}>
                {copiedKey === 'claude' ? <Check size={11} /> : <Copy size={11} />}
                {copiedKey === 'claude' ? '已复制' : '复制'}
              </button>
            </div>
            <pre className="artifact-pre">{claudeCodeSnippet}</pre>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <strong style={{ fontSize: 12.5 }}>cURL 验证 (`tools/list`)</strong>
              <button type="button" className="btn btn-xs" onClick={() => copyText('curl', curlSnippet)}>
                {copiedKey === 'curl' ? <Check size={11} /> : <Copy size={11} />}
                {copiedKey === 'curl' ? '已复制' : '复制'}
              </button>
            </div>
            <pre className="artifact-pre">{curlSnippet}</pre>
          </div>

          <div className="dialog-foot">
            <button type="button" className="btn btn-ink" onClick={() => shareRef.current?.close()}>关闭</button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
