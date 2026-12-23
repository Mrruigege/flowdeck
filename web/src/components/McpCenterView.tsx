import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  Code2,
  Copy,
  FileCode2,
  FileJson2,
  FileUp,
  FolderOpen,
  Globe,
  History,
  KeyRound,
  Layers,
  Pencil,
  Play,
  Plug,
  Plus,
  Search,
  Server,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { fetchAPI, LOCAL_API_BASE } from '../api';
import type { MCPHttpGroup, MCPServer, MCPTool, MCPToolCallLog, Scope } from '../types';
import { McpHttpGroupConfigModal } from './McpHttpGroupConfigModal';
import { McpServersPanel, type McpServersPanelHandle } from './McpServersPanel';

interface McpCenterViewProps {
  canWrite?: boolean;
  onDataChanged: () => void;
}

interface ParamRow {
  name: string;
  type: 'string' | 'integer' | 'number' | 'boolean' | 'object' | 'array';
  required: boolean;
  description: string;
}

interface KvRow {
  key: string;
  value: string;
}

interface InvokeResponse {
  statusCode: number;
  body: string;
  isError: boolean;
}

interface OpenApiCandidate {
  toolName: string;
  description: string;
  method: string;
  pathTemplate: string;
  urlTemplate: string;
  tag?: string;
  inputSchemaJson: string;
}

interface OpenApiPreviewResult {
  specTitle: string;
  specVersion: string;
  suggestedBaseUrl: string;
  tools: OpenApiCandidate[];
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

function splitUrlAndQuery(urlTemplate: string): { basePath: string; queries: KvRow[] } {
  const idx = (urlTemplate || '').indexOf('?');
  if (idx < 0) return { basePath: urlTemplate || '', queries: [] };
  const basePath = urlTemplate.slice(0, idx);
  const qs = urlTemplate.slice(idx + 1);
  const queries: KvRow[] = [];
  for (const part of qs.split('&')) {
    if (!part.trim()) continue;
    const eq = part.indexOf('=');
    if (eq < 0) queries.push({ key: part, value: '' });
    else queries.push({ key: part.slice(0, eq), value: part.slice(eq + 1) });
  }
  return { basePath, queries };
}

function composeUrlWithQuery(basePath: string, queries: KvRow[]): string {
  const cleanBase = basePath.trim();
  const valid = queries.filter((q) => q.key.trim());
  if (valid.length === 0) return cleanBase;
  const qs = valid.map((q) => `${q.key.trim()}=${q.value.trim()}`).join('&');
  return `${cleanBase}${cleanBase.includes('?') ? '&' : '?'}${qs}`;
}

function parseHeadersToKv(headersJson?: string): KvRow[] {
  if (!headersJson || !headersJson.trim()) return [];
  try {
    const obj = JSON.parse(headersJson) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
    return Object.entries(obj).map(([key, v]) => ({ key, value: typeof v === 'string' ? v : JSON.stringify(v) }));
  } catch {
    return [];
  }
}

function serializeKvToJson(rows: KvRow[]): string {
  const valid = rows.filter((r) => r.key.trim());
  if (valid.length === 0) return '';
  const obj: Record<string, string> = {};
  for (const r of valid) obj[r.key.trim()] = r.value;
  return JSON.stringify(obj, null, 2);
}

function parseSchemaParams(schemaJson: string, urlTemplate: string): ParamRow[] {
  const rows: ParamRow[] = [];
  const seen = new Set<string>();
  const allowed = new Set(['string', 'integer', 'number', 'boolean', 'object', 'array']);
  try {
    const parsed = JSON.parse(schemaJson || '{}') as {
      properties?: Record<string, { type?: string; description?: string }>;
      required?: string[];
    };
    const reqSet = new Set(Array.isArray(parsed.required) ? parsed.required : []);
    if (parsed.properties && typeof parsed.properties === 'object') {
      for (const [k, v] of Object.entries(parsed.properties)) {
        const t = (v?.type && allowed.has(v.type) ? v.type : 'string') as ParamRow['type'];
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
    if (!seen.has(m[1]) && !m[1].startsWith('secret.')) {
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
    if (p.type === 'number' || p.type === 'integer') sample[p.name] = 1;
    else if (p.type === 'boolean') sample[p.name] = true;
    else if (p.type === 'array') sample[p.name] = [];
    else if (p.type === 'object') sample[p.name] = {};
    else sample[p.name] = p.name === 'build_number' ? 'lastBuild' : `sample_${p.name}`;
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

function effectiveGroupSlug(tool: MCPTool): string {
  if (tool.groupName && tool.groupName.trim()) return tool.groupName.trim().toLowerCase();
  const n = (tool.name || '').trim().toLowerCase();
  for (const sep of ['_', '-', '.', '/']) {
    const idx = n.indexOf(sep);
    if (idx >= 2 && idx <= 32) return n.slice(0, idx);
  }
  return 'default';
}

function authTypeLabel(authType?: string): string {
  switch ((authType || 'none').toLowerCase()) {
    case 'bearer':
      return 'Bearer Token';
    case 'basic':
      return 'Basic Auth';
    case 'api_key':
      return 'API Key';
    default:
      return '无统一鉴权';
  }
}

export function McpCenterView({ canWrite = true, onDataChanged }: McpCenterViewProps) {
  const [section, setSection] = useState<'servers' | 'http'>('servers');
  const [serverCount, setServerCount] = useState<number>(0);
  const [serverDetailOpen, setServerDetailOpen] = useState<boolean>(false);
  const serversPanelRef = useRef<McpServersPanelHandle | null>(null);
  const [httpGroups, setHttpGroups] = useState<MCPHttpGroup[]>([]);
  const [tools, setTools] = useState<MCPTool[]>([]);
  const [logs, setLogs] = useState<MCPToolCallLog[]>([]);
  const [selectedGroupSlug, setSelectedGroupSlug] = useState<string | null>(null);
  const [httpViewMode, setHttpViewMode] = useState<'groups' | 'all'>('groups');
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<MCPHttpGroup | null>(null);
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

  // DevFlow-grade Two-Zone Create/Edit Tool Modal
  const formRef = useRef<HTMLDialogElement | null>(null);
  const [editing, setEditing] = useState<MCPTool | null>(null);
  const [fGroupName, setFGroupName] = useState('');
  const [fName, setFName] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fScope, setFScope] = useState<Scope>('PERSONAL');
  const [paramMode, setParamMode] = useState<'visual' | 'json'>('visual');
  const [fParams, setFParams] = useState<ParamRow[]>([]);
  const [fRawSchema, setFRawSchema] = useState('{\n  "type": "object",\n  "properties": {}\n}');
  const [fMethod, setFMethod] = useState('GET');
  const [fBasePath, setFBasePath] = useState('');
  const [fQueryRows, setFQueryRows] = useState<KvRow[]>([]);
  const [fHeaderRows, setFHeaderRows] = useState<KvRow[]>([]);
  const [fBody, setFBody] = useState('');
  const [downstreamTab, setDownstreamTab] = useState<'query' | 'body' | 'headers'>('query');
  const [chipCopied, setChipCopied] = useState<string | null>(null);

  // DevFlow-grade 2-step OpenAPI Import Modal (Paste JSON OR Fetch Spec URL -> Preview & Select -> Import)
  const openapiRef = useRef<HTMLDialogElement | null>(null);
  const [oaMode, setOaMode] = useState<'json' | 'url'>('json');
  const [oaSpec, setOaSpec] = useState('');
  const [oaUrl, setOaUrl] = useState('');
  const [oaBaseUrl, setOaBaseUrl] = useState('');
  const [oaPrefix, setOaPrefix] = useState('');
  const [oaHeaders, setOaHeaders] = useState('');
  const [oaParsing, setOaParsing] = useState(false);
  const [oaImporting, setOaImporting] = useState(false);
  const [oaPreview, setOaPreview] = useState<OpenApiPreviewResult | null>(null);
  const [oaSelected, setOaSelected] = useState<Set<string>>(new Set());
  const [oaKeyword, setOaKeyword] = useState('');
  const [oaOverwrite, setOaOverwrite] = useState(true);

  // Share Snippets Modal
  const shareRef = useRef<HTMLDialogElement | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const load = async () => {
    try {
      const [srvs, grps, tl, lg] = await Promise.all([
        fetchAPI<MCPServer[]>('/api/v1/mcp/servers').catch(() => []),
        fetchAPI<MCPHttpGroup[]>('/api/v1/mcp/http-groups').catch(() => []),
        fetchAPI<MCPTool[]>('/api/v1/mcp/tools'),
        fetchAPI<MCPToolCallLog[]>('/api/v1/mcp/logs'),
      ]);
      setServerCount(srvs.length);
      setHttpGroups(grps);
      setTools(tl);
      setLogs(lg);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载 MCP 数据失败');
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
  const activeGroup = useMemo(
    () => (selectedGroupSlug ? httpGroups.find((g) => g.slug === selectedGroupSlug) || null : null),
    [httpGroups, selectedGroupSlug]
  );
  const activeToolGroup = useMemo(() => {
    if (!active) return null;
    const slug = effectiveGroupSlug(active);
    return httpGroups.find((g) => g.slug === slug) || null;
  }, [active, httpGroups]);

  const toolsByGroup = useMemo(() => {
    const map = new Map<string, MCPTool[]>();
    for (const tl of tools) {
      const slug = effectiveGroupSlug(tl);
      const arr = map.get(slug) || [];
      arr.push(tl);
      map.set(slug, arr);
    }
    return map;
  }, [tools]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return httpGroups;
    return httpGroups.filter((g) => {
      if (
        g.slug.toLowerCase().includes(q) ||
        g.displayName.toLowerCase().includes(q) ||
        (g.baseUrl || '').toLowerCase().includes(q)
      ) {
        return true;
      }
      const gTools = toolsByGroup.get(g.slug) || [];
      return gTools.some(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          (t.description || '').toLowerCase().includes(q) ||
          t.urlTemplate.toLowerCase().includes(q)
      );
    });
  }, [httpGroups, toolsByGroup, query]);

  const openGroupConfig = (grp: MCPHttpGroup | null) => {
    setEditingGroup(grp);
    setGroupModalOpen(true);
  };

  const openDetail = (tool: MCPTool) => {
    setSelectedUid(tool.uid);
    setDetailTab('test');
    setTestArgs(generateSampleArgs(tool));
    setTestResult(null);
    setTestError(null);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const baseList = selectedGroupSlug ? toolsByGroup.get(selectedGroupSlug) || [] : tools;
    return baseList.filter((t) => {
      if (methodFilter !== 'ALL' && t.method.toUpperCase() !== methodFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        t.urlTemplate.toLowerCase().includes(q)
      );
    });
  }, [tools, toolsByGroup, selectedGroupSlug, query, methodFilter]);

  const activeParams = useMemo(
    () => (active ? parseSchemaParams(active.inputSchemaJson, active.urlTemplate) : []),
    [active]
  );

  const activeLogs = useMemo(
    () => (active ? logs.filter((l) => l.toolUid === active.uid || l.toolName === active.name) : logs),
    [active, logs]
  );

  const syncParams = (next: ParamRow[]) => {
    setFParams(next);
    setFRawSchema(buildSchemaFromParams(next));
  };

  const availableParamNames = useMemo(() => {
    if (paramMode === 'visual') {
      return fParams.map((r) => r.name.trim()).filter(Boolean);
    }
    try {
      const obj = JSON.parse(fRawSchema) as { properties?: Record<string, unknown> };
      return obj?.properties ? Object.keys(obj.properties) : [];
    } catch {
      return [];
    }
  }, [paramMode, fParams, fRawSchema]);

  const resolvedPreviewUrl = useMemo(
    () => composeUrlWithQuery(fBasePath || 'https://api.example.com/resource/{{id}}', fQueryRows),
    [fBasePath, fQueryRows]
  );

  const openCreate = (presetGroupSlug?: string) => {
    setEditing(null);
    setFGroupName(presetGroupSlug || selectedGroupSlug || '');
    setFName('');
    setFDesc('');
    setFScope('PERSONAL');
    const starter: ParamRow[] = [{ name: 'id', type: 'string', required: true, description: '业务主键或资源标识' }];
    setParamMode('visual');
    setFParams(starter);
    setFRawSchema(buildSchemaFromParams(starter));
    setFMethod('GET');
    const grpObj = (presetGroupSlug || selectedGroupSlug)
      ? httpGroups.find((g) => g.slug === (presetGroupSlug || selectedGroupSlug))
      : null;
    setFBasePath(grpObj?.baseUrl ? `${grpObj.baseUrl}/api/{{id}}` : 'https://api.example.com/v1/items/{{id}}');
    setFQueryRows([]);
    setFHeaderRows([]);
    setFBody('');
    setDownstreamTab('query');
    formRef.current?.showModal();
  };

  const openEdit = (tool: MCPTool) => {
    setEditing(tool);
    setFGroupName(effectiveGroupSlug(tool));
    setFName(tool.name);
    setFDesc(tool.description || '');
    setFScope(tool.scope);
    const parsed = parseSchemaParams(tool.inputSchemaJson, tool.urlTemplate);
    setParamMode('visual');
    setFParams(parsed);
    setFRawSchema(tool.inputSchemaJson || buildSchemaFromParams(parsed));
    setFMethod(tool.method || 'GET');
    const { basePath, queries } = splitUrlAndQuery(tool.urlTemplate);
    setFBasePath(basePath);
    setFQueryRows(queries);
    setFHeaderRows(parseHeadersToKv(tool.headersJson));
    setFBody(tool.bodyTemplate || '');
    setDownstreamTab(tool.bodyTemplate?.trim() ? 'body' : queries.length > 0 ? 'query' : 'headers');
    formRef.current?.showModal();
  };

  const handleToggleParamMode = () => {
    if (paramMode === 'visual') {
      setFRawSchema(buildSchemaFromParams(fParams));
      setParamMode('json');
    } else {
      try {
        JSON.parse(fRawSchema);
        setFParams(parseSchemaParams(fRawSchema, ''));
        setParamMode('visual');
      } catch {
        setErr('JSON Schema 格式无效，修复后可切回可视化表格');
      }
    }
  };

  const generateBodyFromParams = () => {
    const obj: Record<string, string> = {};
    for (const p of availableParamNames) {
      obj[p] = `{{${p}}}`;
    }
    setFBody(JSON.stringify(obj, null, 2));
    setDownstreamTab('body');
  };

  const handleSaveTool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fName.trim() || !fBasePath.trim()) return;
    setErr(null);

    const finalSchema = paramMode === 'visual' ? buildSchemaFromParams(fParams) : fRawSchema.trim();
    try {
      JSON.parse(finalSchema);
    } catch {
      setErr('入参 JSON Schema 格式无效，请检查');
      return;
    }

    const fullUrl = composeUrlWithQuery(fBasePath, fQueryRows);
    const headersJson = serializeKvToJson(fHeaderRows);

    try {
      if (editing) {
        const updated = await fetchAPI<MCPTool>(`/api/v1/mcp/tools/${editing.uid}`, {
          method: 'PATCH',
          body: JSON.stringify({
            groupName: fGroupName.trim() || undefined,
            name: fName.trim(),
            method: fMethod,
            urlTemplate: fullUrl,
            description: fDesc.trim(),
            headersJson,
            bodyTemplate: fBody.trim(),
            inputSchemaJson: finalSchema,
          }),
        });
        setTestArgs(generateSampleArgs(updated));
        flash(`MCP 工具「${updated.name}」已更新`);
      } else {
        const created = await fetchAPI<MCPTool>('/api/v1/mcp/tools', {
          method: 'POST',
          body: JSON.stringify({
            scope: fScope,
            groupName: fGroupName.trim() || undefined,
            name: fName.trim(),
            method: fMethod,
            urlTemplate: fullUrl,
            description: fDesc.trim() || fName.trim(),
            headersJson,
            bodyTemplate: fBody.trim(),
            inputSchemaJson: finalSchema,
          }),
        });
        flash(`已注册 MCP 工具「${created.name}」`);
      }
      formRef.current?.close();
      setSelectedUid(null);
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

  // ==================== 2-Step OpenAPI Preview & Import ====================
  const openOpenApiModal = () => {
    setOaPreview(null);
    setOaSelected(new Set());
    setOaKeyword('');
    setErr(null);
    openapiRef.current?.showModal();
  };

  const handlePreviewOpenAPI = async () => {
    if (oaParsing) return;
    setOaParsing(true);
    setErr(null);
    try {
      const res = await fetchAPI<OpenApiPreviewResult>('/api/v1/mcp/tools/import-openapi/preview', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl: oaBaseUrl.trim(),
          prefix: oaPrefix.trim(),
          specJson: oaMode === 'json' ? oaSpec.trim() : '',
          specUrl: oaMode === 'url' ? oaUrl.trim() : '',
        }),
      });
      setOaPreview(res);
      if (!oaBaseUrl.trim() && res.suggestedBaseUrl) {
        setOaBaseUrl(res.suggestedBaseUrl);
      }
      setOaSelected(new Set(res.tools.map((t) => t.toolName)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '解析 OpenAPI 失败');
    } finally {
      setOaParsing(false);
    }
  };

  const filteredOaCandidates = useMemo(() => {
    if (!oaPreview) return [];
    const kw = oaKeyword.trim().toLowerCase();
    if (!kw) return oaPreview.tools;
    return oaPreview.tools.filter(
      (t) =>
        t.toolName.toLowerCase().includes(kw) ||
        t.pathTemplate.toLowerCase().includes(kw) ||
        t.description.toLowerCase().includes(kw) ||
        (t.tag || '').toLowerCase().includes(kw)
    );
  }, [oaPreview, oaKeyword]);

  const toggleAllVisibleOa = () => {
    const names = filteredOaCandidates.map((t) => t.toolName);
    const allChecked = names.every((n) => oaSelected.has(n));
    setOaSelected((prev) => {
      const next = new Set(prev);
      for (const n of names) {
        if (allChecked) next.delete(n);
        else next.add(n);
      }
      return next;
    });
  };

  const handleApplyOpenAPI = async () => {
    if (!oaPreview || oaSelected.size === 0 || oaImporting) return;
    setOaImporting(true);
    setErr(null);
    try {
      const res = await fetchAPI<{ importedCount: number; skippedCount: number }>('/api/v1/mcp/tools/import-openapi', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl: oaBaseUrl.trim() || oaPreview.suggestedBaseUrl,
          prefix: oaPrefix.trim(),
          headersJson: oaHeaders.trim(),
          specJson: oaMode === 'json' ? oaSpec.trim() : '',
          specUrl: oaMode === 'url' ? oaUrl.trim() : '',
          selectedNames: Array.from(oaSelected),
          overwriteExisting: oaOverwrite,
        }),
      });
      openapiRef.current?.close();
      await load();
      onDataChanged();
      flash(`OpenAPI 导入完成：成功 ${res.importedCount} 个${res.skippedCount ? `，跳过 ${res.skippedCount} 个` : ''}`);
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
          headers: { Authorization: 'Bearer <YOUR_FLOWDECK_TOKEN>' },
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
      {/* Unified MCP Center Top Header + Mode Tabs */}
      {!active && !activeGroup && !(section === 'servers' && serverDetailOpen) && (
        <div className="ws-topbar">
          <div className="ws-topbar-left">
            <Plug size={15} />
            <h2 className="ws-title">MCP 中心</h2>
            <div className="ws-pane-tabs" style={{ marginLeft: 6 }}>
              <button
                type="button"
                className={`ws-tab ${section === 'servers' ? 'active' : ''}`}
                onClick={() => setSection('servers')}
              >
                <Server size={12} /> 标准 MCP 服务 ({serverCount})
              </button>
              <button
                type="button"
                className={`ws-tab ${section === 'http' ? 'active' : ''}`}
                onClick={() => setSection('http')}
              >
                <Globe size={12} /> HTTP 接口转 MCP ({httpGroups.length} 服务 / {tools.length} 工具)
              </button>
            </div>
          </div>
          {section === 'servers' ? (
            <div className="ws-topbar-right">
              {serverCount > 0 && (
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => serversPanelRef.current?.openExport()}
                  title="导出为 Cursor / Claude Desktop / Claude Code 通用 mcp.json"
                >
                  <Code2 size={12} /> 导出配置
                </button>
              )}
              {canWrite && (
                <>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => serversPanelRef.current?.openImportJson()}
                    title="粘贴标准 mcpServers JSON 批量导入"
                  >
                    <FileJson2 size={12} /> 导入 JSON
                  </button>
                  <span className="topbar-vsep" aria-hidden="true" />
                  <button
                    type="button"
                    className="btn btn-ink btn-xs"
                    onClick={() => serversPanelRef.current?.openCreateForm()}
                  >
                    <Plus size={12} /> 接入 MCP 服务
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="ws-topbar-right">
              <button type="button" className="btn btn-xs" onClick={() => shareRef.current?.showModal()}>
                <Share2 size={12} /> 网关接入配置
              </button>
              {canWrite && (
                <>
                  <button type="button" className="btn btn-xs" onClick={() => openGroupConfig(null)}>
                    <Layers size={12} /> 新建服务分组
                  </button>
                  <button type="button" className="btn btn-xs" onClick={openOpenApiModal}>
                    <FileCode2 size={12} /> OpenAPI 批量导入
                  </button>
                  <span className="topbar-vsep" aria-hidden="true" />
                  <button type="button" className="btn btn-ink btn-xs" onClick={() => openCreate()}>
                    <Plus size={12} /> 封装 HTTP 接口
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {section === 'servers' && !active && !activeGroup ? (
        <McpServersPanel
          ref={serversPanelRef}
          canWrite={canWrite}
          onDataChanged={onDataChanged}
          onCountChange={setServerCount}
          onDetailModeChange={setServerDetailOpen}
        />
      ) : active ? (
        <>
          {/* MCP Detail Workbench */}
          <div className="ws-topbar">
            <div className="ws-topbar-left">
              <button type="button" className="btn btn-xs" onClick={() => setSelectedUid(null)}>
                <ArrowLeft size={12} /> {activeGroup ? `返回 ${activeGroup.displayName}` : '返回 MCP 中心'}
              </button>
              <span className={`pill mono ${methodPillClass(active.method)}`}>{active.method}</span>
              <h2 className="ws-title mono">{active.name}</h2>
              {activeToolGroup && (
                <span className="pill is-violet">
                  <Layers size={10} /> {activeToolGroup.displayName}
                </span>
              )}
            </div>
            <div className="ws-topbar-right">
              {canWrite && activeToolGroup && (
                <button
                  type="button"
                  className={`btn btn-xs ${!activeToolGroup.authReady ? 'btn-ink' : ''}`}
                  onClick={() => openGroupConfig(activeToolGroup)}
                >
                  <KeyRound size={12} /> 分组鉴权与变量
                </button>
              )}
              <button type="button" className="btn btn-xs" onClick={() => shareRef.current?.showModal()}>
                <Share2 size={12} /> 接入配置
              </button>
              {canWrite && (
                <>
                  <button type="button" className="btn btn-xs" onClick={() => openEdit(active)}>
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
              <button type="button" className={`ws-tab ${detailTab === 'test' ? 'active' : ''}`} onClick={() => setDetailTab('test')}>
                <Play size={12} /> 在线试跑与接口配置
              </button>
              <button type="button" className={`ws-tab ${detailTab === 'logs' ? 'active' : ''}`} onClick={() => setDetailTab('logs')}>
                <History size={12} /> 调用审计日志 ({activeLogs.length})
              </button>
            </div>
          </div>

          {activeToolGroup && !activeToolGroup.authReady && (
            <div className="alert-strip" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={13} />
                当前接口所属分组「{activeToolGroup.displayName}」缺少变量：
                <code>{activeToolGroup.missingVariables.map((v) => '${' + v + '}').join(', ')}</code>
                ，直接试跑会鉴权失败。
              </span>
              {canWrite && (
                <button type="button" className="btn btn-ink btn-xs" onClick={() => openGroupConfig(activeToolGroup)}>
                  <KeyRound size={11} /> 立即配置鉴权 / 注入变量
                </button>
              )}
            </div>
          )}

          {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
          {err && <div className="alert-strip">{err}</div>}

          <div className="page-scroll">
            {detailTab === 'test' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 1fr) minmax(340px, 1.25fr)', gap: 14, alignItems: 'start' }}>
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
                      <div className="muted" style={{ fontSize: 11.5 }}>该接口为无参工具，可直接以空对象 `{}` 调用。</div>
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
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span className="muted">自定义 Headers（`${'{VAR}'}` 由所属服务分组统一注入）</span>
                        {canWrite && activeToolGroup && (
                          <button type="button" className="btn btn-xs" onClick={() => openGroupConfig(activeToolGroup)}>
                            <KeyRound size={11} /> 注入变量 / 配鉴权
                          </button>
                        )}
                      </div>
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

                <div className="panel-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Play size={14} /> 在线试跑调试（实发 HTTP 请求并写入审计日志）
                    </strong>
                    <button type="button" className="btn btn-xs" onClick={() => setTestArgs(generateSampleArgs(active))}>
                      重置示例参数
                    </button>
                  </div>

                  <label className="field">
                    <span>调用参数（JSON Arguments）</span>
                    <textarea className="textarea" rows={6} value={testArgs} onChange={(e) => setTestArgs(e.target.value)} placeholder='{"id": "123"}' />
                  </label>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="btn btn-ink" disabled={testing || !canWrite} onClick={handleDryRun}>
                      <Play size={12} /> {testing ? '请求执行中...' : '发送试跑请求'}
                    </button>
                  </div>

                  {testError && <div className="alert-strip">{testError}</div>}

                  {testResult && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className={`pill mono ${testResult.isError ? 'is-red' : 'is-green'}`}>HTTP {testResult.statusCode}</span>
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
                  <div className="muted">该工具尚无调用记录。</div>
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
                            <span className={`pill mono ${lg.success ? 'is-green' : 'is-red'}`}>{lg.statusCode || 'ERR'}</span>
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
      ) : activeGroup ? (
        <>
          {/* Service Group Workbench (Aggregated Tools + Unified Auth) */}
          <div className="ws-topbar">
            <div className="ws-topbar-left">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  setSelectedGroupSlug(null);
                  setMethodFilter('ALL');
                }}
              >
                <ArrowLeft size={12} /> 返回服务分组
              </button>
              <Layers size={15} style={{ color: 'var(--accent)' }} />
              <h2 className="ws-title">{activeGroup.displayName}</h2>
              <span className="pill mono">{activeGroup.slug}</span>
              <span className={`pill ${activeGroup.authReady ? 'is-green' : 'is-amber'}`}>
                {activeGroup.authReady ? (
                  <>
                    <ShieldCheck size={10} /> {activeGroup.authType !== 'none' ? `${authTypeLabel(activeGroup.authType)} 已就绪` : '鉴权就绪'}
                  </>
                ) : (
                  <>
                    <AlertTriangle size={10} /> 缺少变量 ({activeGroup.missingVariables.length})
                  </>
                )}
              </span>
            </div>
            <div className="ws-topbar-right">
              {canWrite && (
                <>
                  <button
                    type="button"
                    className={`btn btn-xs ${!activeGroup.authReady ? 'btn-ink' : ''}`}
                    onClick={() => openGroupConfig(activeGroup)}
                  >
                    <KeyRound size={12} /> 鉴权与变量配置
                  </button>
                  <button type="button" className="btn btn-ink btn-xs" onClick={() => openCreate(activeGroup.slug)}>
                    <Plus size={12} /> 新增本组接口
                  </button>
                </>
              )}
            </div>
          </div>

          {!activeGroup.authReady && (
            <div className="alert-strip" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={13} />
                本组接口引用了未配置的变量：<code>{activeGroup.missingVariables.map((v) => '${' + v + '}').join(', ')}</code>。配置一次统一鉴权（如 Basic Auth / Bearer Token）或注入变量，组内全部 {activeGroup.toolCount} 个接口立即可用。
              </span>
              {canWrite && (
                <button type="button" className="btn btn-ink btn-xs" onClick={() => openGroupConfig(activeGroup)}>
                  <KeyRound size={11} /> 立即配置鉴权
                </button>
              )}
            </div>
          )}

          {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
          {err && <div className="alert-strip">{err}</div>}

          <div className="page-scroll">
            <div className="catalog-toolbar">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <div className="sidebar-search" style={{ width: 260 }}>
                  <Search size={13} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`搜索 ${activeGroup.displayName} 下的工具...`} />
                </div>
                <div className="ws-pane-tabs">
                  {(['ALL', 'GET', 'POST', 'PUT', 'DELETE'] as const).map((m) => (
                    <button key={m} type="button" className={`ws-tab ${methodFilter === m ? 'active' : ''}`} onClick={() => setMethodFilter(m)}>
                      {m === 'ALL' ? `全部 (${(toolsByGroup.get(activeGroup.slug) || []).length})` : m}
                    </button>
                  ))}
                </div>
              </div>
              <span className="pill is-cyan mono" title="Bot 挂载该分组时将自动通过此聚合 MCP 地址接入">
                聚合网关: /api/v1/mcp/rpc?group={activeGroup.slug}
              </span>
            </div>

            {filtered.length === 0 ? (
              <div className="empty-state">
                <Plug size={26} />
                <span>该服务分组下暂无匹配的接口</span>
                {canWrite && (
                  <button type="button" className="btn btn-ink btn-xs" onClick={() => openCreate(activeGroup.slug)}>
                    <Plus size={12} /> 新增本组首个接口
                  </button>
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
      ) : (
        <>
          {msg && <div className="ws-subbar" style={{ color: 'var(--green)' }}>{msg}</div>}
          {err && <div className="alert-strip">{err}</div>}

          <div className="page-scroll">
            <div className="catalog-toolbar">
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <div className="sidebar-search" style={{ width: 280 }}>
                  <Search size={13} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索服务分组、工具名、URL 或描述..." />
                </div>
                <div className="ws-pane-tabs">
                  <button
                    type="button"
                    className={`ws-tab ${httpViewMode === 'groups' ? 'active' : ''}`}
                    onClick={() => setHttpViewMode('groups')}
                  >
                    <Layers size={11} /> 按服务聚合 ({httpGroups.length})
                  </button>
                  <button
                    type="button"
                    className={`ws-tab ${httpViewMode === 'all' ? 'active' : ''}`}
                    onClick={() => setHttpViewMode('all')}
                  >
                    <Globe size={11} /> 全部接口 ({tools.length})
                  </button>
                </div>
                {httpViewMode === 'all' && (
                  <div className="ws-pane-tabs">
                    {(['ALL', 'GET', 'POST', 'PUT', 'DELETE'] as const).map((m) => (
                      <button key={m} type="button" className={`ws-tab ${methodFilter === m ? 'active' : ''}`} onClick={() => setMethodFilter(m)}>
                        {m === 'ALL' ? '全部方法' : m}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <span className="pill is-cyan mono">内置聚合网关: /api/v1/mcp/rpc</span>
            </div>

            {httpViewMode === 'groups' ? (
              filteredGroups.length === 0 ? (
                <div className="empty-state">
                  <Layers size={28} />
                  <span>暂无匹配的 HTTP 服务分组</span>
                  {canWrite && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn" onClick={openOpenApiModal}>
                        <FileCode2 size={12} /> OpenAPI 预览导入
                      </button>
                      <button type="button" className="btn btn-ink" onClick={() => openCreate()}>
                        <Plus size={12} /> 封装首个 HTTP 接口
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="catalog-grid">
                  {filteredGroups.map((grp) => {
                    const gTools = toolsByGroup.get(grp.slug) || [];
                    return (
                      <article
                        key={grp.uid}
                        className="catalog-card"
                        onClick={() => {
                          setSelectedGroupSlug(grp.slug);
                          setMethodFilter('ALL');
                          setQuery('');
                        }}
                      >
                        <div className="catalog-card-head">
                          <div className="catalog-icon">
                            <FolderOpen size={16} />
                          </div>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 600, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {grp.displayName}
                              </span>
                              <span className="pill mono" style={{ fontSize: 10.5 }}>{grp.slug}</span>
                            </div>
                            <div className="mono muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {grp.baseUrl || `${gTools.length} 个聚合接口`}
                            </div>
                          </div>
                          <span className={`pill ${grp.authReady ? 'is-green' : 'is-amber'}`} style={{ flexShrink: 0 }}>
                            {grp.authReady ? (
                              <>
                                <ShieldCheck size={10} /> {grp.authType !== 'none' ? authTypeLabel(grp.authType) : '已就绪'}
                              </>
                            ) : (
                              <>
                                <AlertTriangle size={10} /> 待配鉴权
                              </>
                            )}
                          </span>
                        </div>

                        {!grp.authReady && (
                          <div className="muted" style={{ fontSize: 11.5, color: 'var(--amber)' }}>
                            缺少变量：{grp.missingVariables.map((v) => '${' + v + '}').join(', ')}（点下方「鉴权配置」一键注入）
                          </div>
                        )}

                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                          {gTools.slice(0, 4).map((tl) => (
                            <span key={tl.uid} className="pill mono" style={{ fontSize: 10.5 }}>
                              {tl.name}
                            </span>
                          ))}
                          {gTools.length > 4 && (
                            <span className="pill" style={{ fontSize: 10.5 }}>+{gTools.length - 4} 个</span>
                          )}
                        </div>

                        <div className="catalog-foot" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className={`btn btn-xs ${!grp.authReady ? 'btn-ink' : ''}`}
                            onClick={() => openGroupConfig(grp)}
                          >
                            <KeyRound size={11} /> 鉴权与变量
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => {
                              setSelectedGroupSlug(grp.slug);
                              setMethodFilter('ALL');
                              setQuery('');
                            }}
                          >
                            管理 {gTools.length} 个工具 <ArrowRight size={11} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )
            ) : filtered.length === 0 ? (
              <div className="empty-state">
                <Plug size={28} />
                <span>没有匹配的 MCP 工具</span>
                {canWrite && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn" onClick={openOpenApiModal}>
                      <FileCode2 size={12} /> OpenAPI 预览导入
                    </button>
                    <button type="button" className="btn btn-ink" onClick={() => openCreate()}>
                      <Plus size={12} /> 新增首个 MCP 工具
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
                        <span>
                          <span className="pill mono" style={{ marginRight: 6, fontSize: 10 }}>{effectiveGroupSlug(tl)}</span>
                          {pCount} 个参数 · 调用 {callCount} 次
                        </span>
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

      {/* ==================== DevFlow-Grade Two-Zone Create / Edit MCP Tool Dialog ==================== */}
      <dialog
        ref={formRef}
        className="ide-dialog"
        style={{ width: 'min(860px, calc(100vw - 24px))' }}
        onClick={(e) => e.target === formRef.current && formRef.current?.close()}
      >
        <form className="dialog-body" onSubmit={handleSaveTool}>
          <h3 style={{ margin: 0 }}>{editing ? `编辑 MCP 工具：${editing.name}` : '新增 MCP 工具（HTTP 接口可视化封装）'}</h3>

          {/* ZONE 1: MCP Tool Definition */}
          <section className="tool-zone-card">
            <div className="tool-zone-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <span className="tool-zone-step">1</span>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Sparkles size={14} style={{ color: 'var(--accent)' }} />
                    MCP 工具定义（对外暴露给 AI / Cursor / Claude Code）
                  </div>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    定义 AI 看到的工具英文标识、用途描述以及需要 AI 传入哪些参数
                  </div>
                </div>
              </div>
            </div>

            <div className="field-row">
              <label className="field" style={{ flex: 0.75 }}>
                <span>所属服务分组（聚合维度）</span>
                <input
                  className="input mono"
                  list="mcp-http-group-suggestions"
                  value={fGroupName}
                  onChange={(e) => setFGroupName(e.target.value)}
                  placeholder="留空按前缀推断，如 jenkins"
                />
                <datalist id="mcp-http-group-suggestions">
                  {httpGroups.map((g) => (
                    <option key={g.slug} value={g.slug}>{g.displayName}</option>
                  ))}
                </datalist>
              </label>
              <label className="field">
                <span>工具英文标识（Tool Name）</span>
                <input
                  className="input mono"
                  value={fName}
                  onChange={(e) => setFName(e.target.value)}
                  placeholder="例如：jenkins_trigger_build"
                  required
                />
              </label>
              <label className="field" style={{ flex: 1.3 }}>
                <span>工具用途描述（告诉 AI 何时调用它）</span>
                <input
                  className="input"
                  value={fDesc}
                  onChange={(e) => setFDesc(e.target.value)}
                  placeholder="例如：指定分支触发 Jenkins Job 构建并返回队列信息"
                  required
                />
              </label>
            </div>

            <div className="field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span>工具入参列表（AI 调用时传入的参数）</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {paramMode === 'visual' && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => syncParams([...fParams, { name: '', type: 'string', required: true, description: '' }])}
                    >
                      <Plus size={11} /> 添加入参
                    </button>
                  )}
                  <button type="button" className="btn btn-xs" onClick={handleToggleParamMode}>
                    <Code2 size={11} /> {paramMode === 'visual' ? 'JSON Schema 源码' : '切换可视化表格'}
                  </button>
                </div>
              </div>

              {paramMode === 'visual' ? (
                fParams.length === 0 ? (
                  <div style={{ padding: '10px 12px', border: '1px dashed var(--border-strong)', borderRadius: 7, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="muted" style={{ fontSize: 12 }}>当前为无参工具（AI 调用时无需传参）。</span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => syncParams([{ name: '', type: 'string', required: true, description: '' }])}
                    >
                      <Plus size={11} /> 添加第一个入参
                    </button>
                  </div>
                ) : (
                  <div className="param-table-wrap">
                    <div className="param-table-head">
                      <span>参数名 (英文)</span>
                      <span>参数类型</span>
                      <span>必填</span>
                      <span>参数说明 (给 AI 的提示)</span>
                      <span />
                    </div>
                    {fParams.map((row, idx) => (
                      <div key={idx} className="param-table-row">
                        <input
                          className="input mono"
                          style={{ height: 30, padding: '0 8px', fontSize: 12 }}
                          value={row.name}
                          onChange={(e) => syncParams(fParams.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                          placeholder="如 job_name"
                        />
                        <select
                          className="select"
                          style={{ height: 30, padding: '0 26px 0 8px', fontSize: 12 }}
                          value={row.type}
                          onChange={(e) => syncParams(fParams.map((x, i) => (i === idx ? { ...x, type: e.target.value as ParamRow['type'] } : x)))}
                        >
                          <option value="string">文本 (string)</option>
                          <option value="integer">整数 (integer)</option>
                          <option value="number">数字 (number)</option>
                          <option value="boolean">布尔 (boolean)</option>
                          <option value="object">对象 (object)</option>
                          <option value="array">数组 (array)</option>
                        </select>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={row.required}
                            onChange={(e) => syncParams(fParams.map((x, i) => (i === idx ? { ...x, required: e.target.checked } : x)))}
                          />
                          必填
                        </label>
                        <input
                          className="input"
                          style={{ height: 30, padding: '0 8px', fontSize: 12 }}
                          value={row.description}
                          onChange={(e) => syncParams(fParams.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))}
                          placeholder="如：Jenkins 任务名称"
                        />
                        <button type="button" className="btn btn-xs" onClick={() => syncParams(fParams.filter((_, i) => i !== idx))}>
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <textarea className="textarea" rows={6} value={fRawSchema} onChange={(e) => setFRawSchema(e.target.value)} required />
              )}
            </div>
          </section>

          {/* Visual Flow Connector Arrow */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 11.5 }} className="muted">
            <ArrowDown size={13} style={{ color: 'var(--accent)' }} />
            <span>平台收到上方 MCP 工具调用后，自动将入参填入下方模板并转发至下游接口</span>
          </div>

          {/* ZONE 2: Downstream HTTP Mapping */}
          <section className="tool-zone-card">
            <div className="tool-zone-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <span className="tool-zone-step">2</span>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Globe size={14} style={{ color: 'var(--cyan)' }} />
                    下游 HTTP 接口映射（Postman 风格配置）
                  </div>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    配置目标接口的方法、URL、Query 参数、请求体 Body 与鉴权请求头
                  </div>
                </div>
              </div>
            </div>

            {/* Clickable {{param}} Chips */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }} className="muted">
              <span>可引用的入参占位符（点击复制）：</span>
              {availableParamNames.length > 0 ? (
                availableParamNames.map((pName) => {
                  const token = `{{${pName}}}`;
                  return (
                    <button
                      key={pName}
                      type="button"
                      className="btn btn-xs mono"
                      onClick={() => {
                        navigator.clipboard?.writeText(token).catch(() => {});
                        setChipCopied(token);
                        setTimeout(() => setChipCopied((c) => (c === token ? null : c)), 1500);
                      }}
                    >
                      {chipCopied === token ? <Check size={10} /> : <Copy size={10} />} {token}
                    </button>
                  );
                })
              ) : (
                <span>（上方暂未定义入参）</span>
              )}
              <span>· 请求头支持 <code>{'${ENV_NAME}'}</code> 运行时读取环境变量密钥</span>
            </div>

            {/* Postman-style Method + URL Combo Bar */}
            <div className="field">
              <span>下游请求方式与目标 URL 模板</span>
              <div className="url-combo-bar">
                <select
                  className="mono"
                  value={fMethod}
                  onChange={(e) => {
                    const m = e.target.value;
                    setFMethod(m);
                    if (m !== 'GET' && downstreamTab === 'query' && fQueryRows.length === 0) {
                      setDownstreamTab('body');
                    }
                  }}
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
                <input
                  className="mono"
                  value={fBasePath}
                  onChange={(e) => setFBasePath(e.target.value)}
                  placeholder="http://42.193.21.128:8090/job/{{job_name}}/build"
                  required
                />
              </div>
              <div className="mono muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                实际转发请求预览：{fMethod} {resolvedPreviewUrl}
              </div>
            </div>

            {/* Downstream Config Tabs: Query / Body / Headers */}
            <div>
              <div className="ws-pane-tabs" style={{ marginBottom: 10 }}>
                <button type="button" className={`ws-tab ${downstreamTab === 'query' ? 'active' : ''}`} onClick={() => setDownstreamTab('query')}>
                  Query URL 参数 {fQueryRows.filter((q) => q.key.trim()).length > 0 ? `(${fQueryRows.filter((q) => q.key.trim()).length})` : ''}
                </button>
                <button type="button" className={`ws-tab ${downstreamTab === 'body' ? 'active' : ''}`} onClick={() => setDownstreamTab('body')}>
                  请求体 Body {fBody.trim() ? '●' : ''}
                </button>
                <button type="button" className={`ws-tab ${downstreamTab === 'headers' ? 'active' : ''}`} onClick={() => setDownstreamTab('headers')}>
                  Headers 请求头 {fHeaderRows.filter((h) => h.key.trim()).length > 0 ? `(${fHeaderRows.filter((h) => h.key.trim()).length})` : ''}
                </button>
              </div>

              {downstreamTab === 'query' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {fQueryRows.map((q, idx) => (
                    <div key={idx} className="kv-table-row">
                      <input
                        className="input mono"
                        style={{ padding: '5px 8px', fontSize: 12 }}
                        value={q.key}
                        onChange={(e) => setFQueryRows((prev) => prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)))}
                        placeholder="参数键（如 BRANCH）"
                      />
                      <input
                        className="input mono"
                        style={{ padding: '5px 8px', fontSize: 12 }}
                        value={q.value}
                        onChange={(e) => setFQueryRows((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))}
                        placeholder="参数值（如 {{branch}}）"
                      />
                      <button type="button" className="btn btn-xs" onClick={() => setFQueryRows((prev) => prev.filter((_, i) => i !== idx))}>
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                  <div>
                    <button type="button" className="btn btn-xs" onClick={() => setFQueryRows((prev) => [...prev, { key: '', value: '' }])}>
                      <Plus size={11} /> 添加 Query 参数
                    </button>
                  </div>
                </div>
              )}

              {downstreamTab === 'body' && (
                <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="muted" style={{ fontSize: 11.5 }}>适用于 POST / PUT / PATCH，支持 <code>{'{{param}}'}</code> 变量插值</span>
                    {availableParamNames.length > 0 && (
                      <button type="button" className="btn btn-xs" onClick={generateBodyFromParams}>
                        <Wand2 size={11} /> 按上方入参生成 JSON Body
                      </button>
                    )}
                  </div>
                  <textarea
                    className="textarea"
                    rows={5}
                    value={fBody}
                    onChange={(e) => setFBody(e.target.value)}
                    placeholder='{"job": "{{job_name}}", "branch": "{{branch}}"}'
                  />
                </div>
              )}

              {downstreamTab === 'headers' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="muted" style={{ fontSize: 11.5, padding: '6px 9px', borderRadius: 6, background: 'var(--bg)', border: '1px solid var(--border)' }}>
                    提示：推荐在<strong>所属服务分组的「鉴权与变量配置」</strong>中统一填写 Bearer Token / Basic Auth 账号密码或注入 <code>{'${VAR}'}</code>，无需在每个接口重复配置密钥。
                  </div>
                  {fHeaderRows.map((h, idx) => (
                    <div key={idx} className="kv-table-row">
                      <input
                        className="input mono"
                        style={{ padding: '5px 8px', fontSize: 12 }}
                        value={h.key}
                        onChange={(e) => setFHeaderRows((prev) => prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)))}
                        placeholder="Header 名（如 Authorization）"
                      />
                      <input
                        className="input mono"
                        style={{ padding: '5px 8px', fontSize: 12 }}
                        value={h.value}
                        onChange={(e) => setFHeaderRows((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))}
                        placeholder="Header 值（如 Basic ${JENKINS_BASIC_AUTH}）"
                      />
                      <button type="button" className="btn btn-xs" onClick={() => setFHeaderRows((prev) => prev.filter((_, i) => i !== idx))}>
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                  <div>
                    <button type="button" className="btn btn-xs" onClick={() => setFHeaderRows((prev) => [...prev, { key: 'Authorization', value: 'Bearer ${API_TOKEN}' }])}>
                      <Plus size={11} /> 添加请求头
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => formRef.current?.close()}>取消</button>
            <button type="submit" className="btn btn-ink">{editing ? '保存修改' : '保存并注册 MCP 工具'}</button>
          </div>
        </form>
      </dialog>

      {/* ==================== DevFlow-Grade 2-Step OpenAPI Import Modal ==================== */}
      <dialog
        ref={openapiRef}
        className="ide-dialog"
        style={{ width: 'min(780px, calc(100vw - 24px))', maxHeight: '90vh' }}
        onClick={(e) => e.target === openapiRef.current && openapiRef.current?.close()}
      >
        <div className="dialog-body" style={{ overflowY: 'auto', maxHeight: '86vh' }}>
          <h3 style={{ margin: 0 }}>从 OpenAPI / Swagger 一键预览并勾选导入</h3>

          <div className="ws-pane-tabs">
            <button type="button" className={`ws-tab ${oaMode === 'json' ? 'active' : ''}`} onClick={() => setOaMode('json')}>
              粘贴 / 上传 OpenAPI JSON
            </button>
            <button type="button" className={`ws-tab ${oaMode === 'url' ? 'active' : ''}`} onClick={() => setOaMode('url')}>
              通过 Spec URL 拉取（/v3/api-docs）
            </button>
          </div>

          {oaMode === 'json' ? (
            <label className="field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>OpenAPI 3.x / Swagger 2.0 JSON 内容</span>
                <label className="btn btn-xs" style={{ cursor: 'pointer' }}>
                  <Upload size={11} /> 选择本地 .json 文件
                  <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={handleReadOpenAPIFile} />
                </label>
              </div>
              <textarea
                className="textarea"
                rows={6}
                value={oaSpec}
                onChange={(e) => setOaSpec(e.target.value)}
                placeholder='粘贴 /v3/api-docs 或 swagger.json 内容…'
              />
            </label>
          ) : (
            <label className="field">
              <span>OpenAPI JSON 地址</span>
              <input
                className="input mono"
                value={oaUrl}
                onChange={(e) => setOaUrl(e.target.value)}
                placeholder="例如：http://127.0.0.1:8081/v3/api-docs"
              />
            </label>
          )}

          <div className="field-row">
            <label className="field" style={{ flex: 2 }}>
              <span>目标服务 Base URL（留空自动取文档 servers[0] 或 Spec 域名）</span>
              <input className="input mono" value={oaBaseUrl} onChange={(e) => setOaBaseUrl(e.target.value)} placeholder="https://api.internal.company.com" />
            </label>
            <label className="field">
              <span>工具名前缀（选填）</span>
              <input className="input mono" value={oaPrefix} onChange={(e) => setOaPrefix(e.target.value)} placeholder="如：crm" />
            </label>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ink" disabled={oaParsing} onClick={handlePreviewOpenAPI}>
              <FileUp size={12} /> {oaParsing ? '解析中…' : '解析并预览接口列表'}
            </button>
          </div>

          {oaPreview && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <strong>{oaPreview.specTitle}</strong>
                  {oaPreview.specVersion && <span className="pill mono">v{oaPreview.specVersion}</span>}
                  <span className="pill is-blue">已选 {oaSelected.size} / {oaPreview.tools.length}</span>
                </div>
                <button type="button" className="btn btn-xs" onClick={toggleAllVisibleOa}>
                  全选 / 反选当前列表
                </button>
              </div>

              <div className="sidebar-search">
                <Search size={13} />
                <input value={oaKeyword} onChange={(e) => setOaKeyword(e.target.value)} placeholder="按工具名、路径、标签或描述筛选…" />
              </div>

              <div style={{ maxHeight: 250, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {filteredOaCandidates.map((t) => {
                  const checked = oaSelected.has(t.toolName);
                  return (
                    <label
                      key={t.toolName}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 9,
                        padding: '8px 10px',
                        borderRadius: 7,
                        border: `1px solid ${checked ? 'var(--accent)' : 'var(--border)'}`,
                        background: checked ? 'var(--accent-soft)' : 'var(--surface-elevated)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setOaSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(t.toolName)) next.delete(t.toolName);
                            else next.add(t.toolName);
                            return next;
                          })
                        }
                        style={{ marginTop: 3 }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`pill mono ${methodPillClass(t.method)}`}>{t.method}</span>
                          <strong className="mono" style={{ fontSize: 12.5 }}>{t.toolName}</strong>
                          <code className="mono muted" style={{ fontSize: 11 }}>{t.pathTemplate}</code>
                          {t.tag && <span className="pill">{t.tag}</span>}
                        </div>
                        <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>{t.description}</div>
                      </div>
                    </label>
                  );
                })}
              </div>

              <label className="field">
                <span>公共鉴权 Headers JSON（选填，支持 `${'{ENV}'}`）</span>
                <input className="input mono" value={oaHeaders} onChange={(e) => setOaHeaders(e.target.value)} placeholder='{"Authorization": "Bearer ${SERVICE_TOKEN}"}' />
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                <input type="checkbox" checked={oaOverwrite} onChange={(e) => setOaOverwrite(e.target.checked)} />
                <span>若存在同名 MCP 工具则覆盖更新</span>
              </label>
            </div>
          )}

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => openapiRef.current?.close()}>取消</button>
            {oaPreview && (
              <button
                type="button"
                className="btn btn-ink"
                disabled={oaImporting || oaSelected.size === 0}
                onClick={handleApplyOpenAPI}
              >
                {oaImporting ? '导入中…' : `一键导入 (${oaSelected.size})`}
              </button>
            )}
          </div>
        </div>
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
            本地启动 FlowDeck 后会自动生成 <code>.flowdeck/mcp.json</code>；也可以复制下方配置手动接入任意支持 Streamable HTTP MCP 的客户端。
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

      {/* Group Auth & Variables Config Modal */}
      <McpHttpGroupConfigModal
        open={groupModalOpen}
        group={editingGroup}
        onClose={() => setGroupModalOpen(false)}
        onSaved={async (saved) => {
          setGroupModalOpen(false);
          await load();
          onDataChanged();
          flash(`服务分组「${saved.displayName}」鉴权与变量已保存`);
        }}
      />
    </div>
  );
}
