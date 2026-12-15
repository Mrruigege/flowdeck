import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Cpu,
  Globe,
  Layers,
  Loader2,
  MessageSquare,
  Pencil,
  Plug,
  Plus,
  RotateCcw,
  Search,
  Send,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { fetchAPI, streamPostSSE } from '../api';
import type { BotAgent, LocalTool, MCPHttpGroup, MCPServer, MCPTool, SkillDefinition, ToolStep } from '../types';
import { botAvatarColor, executorMeta } from '../utils/workflow';
import {
  AgentStreamCard,
  applyToolResult,
  upsertToolStep,
  type AgentCardStatus,
} from './AgentStreamCard';

interface BotsCenterViewProps {
  bots: BotAgent[];
  tools: LocalTool[];
  ollamaModels?: string[];
  onDataChanged: () => void;
}

type RuntimeMode = 'local_cli' | 'local_ollama' | 'builtin_api';

interface TestTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status?: AgentCardStatus;
  thinking?: string;
  toolSteps?: ToolStep[];
  durationMs?: number;
  binary?: string;
  promptTokens?: number;
  completionTokens?: number;
  error?: boolean;
}

const KNOWN_CLI_ENGINES = [
  { id: 'claude', label: 'Claude Code CLI (claude)', hint: '复用本机 Claude 订阅/登录态，原生支持 --mcp-config' },
  { id: 'codex', label: 'OpenAI Codex CLI (codex)', hint: '调用本机 codex exec，适合代码生成与跨模型审查' },
  { id: 'gemini', label: 'Gemini CLI (gemini)', hint: '调用本机 gemini -p，支持超长上下文代码分析' },
  { id: 'aider', label: 'Aider CLI (aider)', hint: '调用本机 aider --message 执行自动改代码' },
  { id: 'opencode', label: 'OpenCode CLI (opencode)', hint: '调用本机 opencode run 执行开发任务' },
  { id: '__custom__', label: '自定义本机 CLI 命令...', hint: '输入任意本机可执行文件名（将把提示词作为参数传入）' },
];

const CLOUD_API_PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic (Claude API)', defaultModel: 'claude-sonnet-4-6', defaultKeyEnv: 'ANTHROPIC_API_KEY', defaultBaseUrl: '' },
  { id: 'openai', label: 'OpenAI (GPT API)', defaultModel: 'gpt-4.1', defaultKeyEnv: 'OPENAI_API_KEY', defaultBaseUrl: '' },
  { id: 'deepseek', label: 'DeepSeek API', defaultModel: 'deepseek-chat', defaultKeyEnv: 'DEEPSEEK_API_KEY', defaultBaseUrl: 'https://api.deepseek.com' },
  { id: 'openai-compat', label: 'OpenAI 兼容接口（中转 / 私有部署）', defaultModel: 'gpt-4o-mini', defaultKeyEnv: 'OPENAI_API_KEY', defaultBaseUrl: '' },
];

const ROLE_PRESETS = [
  {
    label: '架构师',
    roleKey: 'architect',
    name: '架构设计专家',
    prompt: '你是资深系统架构师。分析需求后输出清晰的技术方案、接口契约、数据模型改动与风险点，避免过度设计。',
  },
  {
    label: '编码工程师',
    roleKey: 'local-coder',
    name: '全栈研发工程师',
    prompt: '你是高效务实的研发工程师。严格遵循项目规范，编写简洁、可测试、边界健壮的代码，并补充关键单元测试。',
  },
  {
    label: '代码审查',
    roleKey: 'reviewer',
    name: 'Code Review 审查员',
    prompt: '你是严格的代码审查员。重点检查并发竞态、空指针/边界条件、安全漏洞与性能退化，给出具体到文件与行号的修改建议。',
  },
  {
    label: '测试工程师',
    roleKey: 'qa',
    name: 'QA 质量专家',
    prompt: '你是自动化测试专家。针对需求改动设计核心路径与异常边界测试用例，并验证回归通过。',
  },
];

function splitCsv(csv?: string): string[] {
  return (csv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function runtimeFromKind(kind: BotAgent['executorKind']): RuntimeMode {
  if (kind === 'local_ollama') return 'local_ollama';
  if (kind === 'builtin_api') return 'builtin_api';
  return 'local_cli';
}

function effectiveToolGroupSlug(tl: MCPTool): string {
  if (tl.groupName && tl.groupName.trim()) return tl.groupName.trim().toLowerCase();
  const n = (tl.name || '').trim().toLowerCase();
  for (const sep of ['_', '-', '.', '/']) {
    const idx = n.indexOf(sep);
    if (idx >= 2 && idx <= 32) return n.slice(0, idx);
  }
  return 'default';
}

export function BotsCenterView({ bots, tools, ollamaModels = [], onDataChanged }: BotsCenterViewProps) {
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [mcpServers, setMcpServers] = useState<MCPServer[]>([]);
  const [mcpHttpGroups, setMcpHttpGroups] = useState<MCPHttpGroup[]>([]);
  const [mcpTools, setMcpTools] = useState<MCPTool[]>([]);
  const [equipTab, setEquipTab] = useState<'mcp' | 'http' | 'skills'>('http');
  const [equipSearch, setEquipSearch] = useState('');
  const [expandedHttpGroups, setExpandedHttpGroups] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Create / Edit Modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingBot, setEditingBot] = useState<BotAgent | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>('local_cli');
  const [cliChoice, setCliChoice] = useState('claude');
  const [customCliCmd, setCustomCliCmd] = useState('');
  const [apiProvider, setApiProvider] = useState('anthropic');
  const [name, setName] = useState('');
  const [roleKey, setRoleKey] = useState('local-coder');
  const [description, setDescription] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKeyEnv, setApiKeyEnv] = useState('ANTHROPIC_API_KEY');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedMcpServers, setSelectedMcpServers] = useState<string[]>([]);
  const [selectedMcpTools, setSelectedMcpTools] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  // Real Live Multi-turn Test Chat Modal (always real execution, no DryRun clutter)
  const [testingBot, setTestingBot] = useState<BotAgent | null>(null);
  const [chatTurns, setChatTurns] = useState<TestTurn[]>([]);
  const [testInput, setTestInput] = useState('');
  const [testLoading, setTestLoading] = useState(false);
  const testSendingRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3200);
  };

  useEffect(() => {
    Promise.all([
      fetchAPI<SkillDefinition[]>('/api/v1/skills').catch(() => []),
      fetchAPI<MCPServer[]>('/api/v1/mcp/servers').catch(() => []),
      fetchAPI<MCPHttpGroup[]>('/api/v1/mcp/http-groups').catch(() => []),
      fetchAPI<MCPTool[]>('/api/v1/mcp/tools').catch(() => []),
    ]).then(([sks, srvs, grps, tls]) => {
      setSkills(sks);
      setMcpServers(srvs);
      setMcpHttpGroups(grps);
      setMcpTools(tls);
    });
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatTurns, testLoading]);

  const toolByCmd = useMemo(() => {
    const m = new Map<string, LocalTool>();
    for (const t of tools) m.set(t.command, t);
    return m;
  }, [tools]);

  const firstReadyCli = useMemo(() => {
    for (const c of KNOWN_CLI_ENGINES) {
      if (c.id !== '__custom__' && toolByCmd.get(c.id)?.available) return c.id;
    }
    return 'claude';
  }, [toolByCmd]);

  const openCreate = () => {
    setEditingBot(null);
    setRuntimeMode('local_cli');
    setCliChoice(firstReadyCli);
    setCustomCliCmd('');
    setApiProvider('anthropic');
    setName('');
    setRoleKey('local-coder');
    setDescription('');
    setModel('');
    setBaseUrl('');
    setApiKeyEnv('ANTHROPIC_API_KEY');
    setSystemPrompt(ROLE_PRESETS[1].prompt);
    setSelectedSkills([]);
    setSelectedMcpServers([]);
    setSelectedMcpTools([]);
    setEquipSearch('');
    setExpandedHttpGroups({});
    setEquipTab(mcpServers.length > 0 ? 'mcp' : mcpTools.length > 0 ? 'http' : 'skills');
    setErr(null);
    setEditorOpen(true);
  };

  const openEdit = (bot: BotAgent) => {
    setEditingBot(bot);
    const mode = runtimeFromKind(bot.executorKind);
    setRuntimeMode(mode);
    const prov = (bot.provider || '').trim().toLowerCase();
    if (mode === 'local_cli') {
      const known = KNOWN_CLI_ENGINES.some((c) => c.id === prov && c.id !== '__custom__');
      setCliChoice(known ? prov : '__custom__');
      setCustomCliCmd(known ? '' : bot.provider || '');
    } else if (mode === 'builtin_api') {
      const known = CLOUD_API_PROVIDERS.some((p) => p.id === prov);
      setApiProvider(known ? prov : 'openai-compat');
    }
    setName(bot.name);
    setRoleKey(bot.roleKey);
    setDescription(bot.description || '');
    setModel(bot.model || '');
    setBaseUrl(bot.baseUrl || '');
    setApiKeyEnv(bot.apiKeyEnv || 'ANTHROPIC_API_KEY');
    setSystemPrompt(bot.systemPrompt || '');
    setSelectedSkills(splitCsv(bot.skillUidsCsv));
    setSelectedMcpServers(splitCsv(bot.mcpServerUidsCsv));
    setSelectedMcpTools(splitCsv(bot.mcpToolUidsCsv));
    setEquipSearch('');
    setExpandedHttpGroups({});
    setEquipTab(
      splitCsv(bot.mcpToolUidsCsv).length > 0
        ? 'http'
        : mcpServers.length > 0
          ? 'mcp'
          : mcpTools.length > 0
            ? 'http'
            : 'skills',
    );
    setErr(null);
    setEditorOpen(true);
  };

  const handleRuntimeChange = (mode: RuntimeMode) => {
    setRuntimeMode(mode);
    if (mode === 'local_cli') {
      setCliChoice(firstReadyCli);
      setModel('');
      setBaseUrl('');
    } else if (mode === 'local_ollama') {
      setModel(ollamaModels[0] || 'qwen2.5-coder:14b');
      setBaseUrl('http://127.0.0.1:11434');
    } else {
      const p = CLOUD_API_PROVIDERS[0];
      setApiProvider(p.id);
      setModel(p.defaultModel);
      setApiKeyEnv(p.defaultKeyEnv);
      setBaseUrl(p.defaultBaseUrl);
    }
  };

  const handleApiProviderChange = (provId: string) => {
    setApiProvider(provId);
    const p = CLOUD_API_PROVIDERS.find((x) => x.id === provId);
    if (p) {
      setModel(p.defaultModel);
      setApiKeyEnv(p.defaultKeyEnv);
      setBaseUrl(p.defaultBaseUrl);
    }
  };

  const toggleItem = (list: string[], uid: string, setter: (v: string[]) => void) => {
    setter(list.includes(uid) ? list.filter((x) => x !== uid) : [...list, uid]);
  };

  // Group HTTP-to-MCP tools by service group for aggregated mounting & 1-click select-all
  const groupedHttpCatalog = useMemo(() => {
    const bySlug = new Map<string, MCPTool[]>();
    for (const tl of mcpTools) {
      const slug = effectiveToolGroupSlug(tl);
      const arr = bySlug.get(slug) || [];
      arr.push(tl);
      bySlug.set(slug, arr);
    }
    const metaBySlug = new Map<string, MCPHttpGroup>();
    for (const g of mcpHttpGroups) metaBySlug.set(g.slug.toLowerCase(), g);

    const slugs = Array.from(new Set([...Array.from(metaBySlug.keys()), ...Array.from(bySlug.keys())]));
    return slugs
      .map((slug) => {
        const gTools = bySlug.get(slug) || [];
        const meta = metaBySlug.get(slug);
        return {
          slug,
          displayName: meta?.displayName || slug,
          baseUrl: meta?.baseUrl || '',
          authReady: meta ? meta.authReady : true,
          missingVariables: meta?.missingVariables || [],
          tools: gTools,
        };
      })
      .filter((g) => g.tools.length > 0);
  }, [mcpTools, mcpHttpGroups]);

  const toggleHttpGroupAll = (groupTools: MCPTool[]) => {
    const uids = groupTools.map((t) => t.uid);
    const allSelected = uids.length > 0 && uids.every((id) => selectedMcpTools.includes(id));
    if (allSelected) {
      const drop = new Set(uids);
      setSelectedMcpTools((prev) => prev.filter((id) => !drop.has(id)));
    } else {
      setSelectedMcpTools((prev) => Array.from(new Set([...prev, ...uids])));
    }
  };

  const selectedHttpGroupCount = useMemo(() => {
    const picked = new Set(selectedMcpTools);
    return groupedHttpCatalog.filter((g) => g.tools.some((t) => picked.has(t.uid))).length;
  }, [groupedHttpCatalog, selectedMcpTools]);

  const equipQuery = equipSearch.trim().toLowerCase();
  const filteredMcpServers = useMemo(() => {
    if (!equipQuery) return mcpServers;
    return mcpServers.filter(
      (s) =>
        s.name.toLowerCase().includes(equipQuery) ||
        (s.description || '').toLowerCase().includes(equipQuery) ||
        (s.transport || '').toLowerCase().includes(equipQuery),
    );
  }, [mcpServers, equipQuery]);

  const filteredHttpGroups = useMemo(() => {
    if (!equipQuery) return groupedHttpCatalog;
    return groupedHttpCatalog.filter(
      (g) =>
        g.slug.toLowerCase().includes(equipQuery) ||
        g.displayName.toLowerCase().includes(equipQuery) ||
        g.tools.some(
          (t) =>
            t.name.toLowerCase().includes(equipQuery) ||
            (t.description || '').toLowerCase().includes(equipQuery),
        ),
    );
  }, [groupedHttpCatalog, equipQuery]);

  const filteredSkills = useMemo(() => {
    if (!equipQuery) return skills;
    return skills.filter(
      (sk) =>
        sk.name.toLowerCase().includes(equipQuery) ||
        (sk.code || '').toLowerCase().includes(equipQuery) ||
        (sk.description || '').toLowerCase().includes(equipQuery),
    );
  }, [skills, equipQuery]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !roleKey.trim() || saving) return;

    const resolvedProvider =
      runtimeMode === 'local_cli'
        ? (cliChoice === '__custom__' ? customCliCmd.trim() : cliChoice)
        : runtimeMode === 'local_ollama'
          ? 'ollama'
          : apiProvider === 'openai-compat'
            ? 'openai'
            : apiProvider;

    if (!resolvedProvider) {
      setErr('请指定本机 CLI 命令名称');
      return;
    }

    setSaving(true);
    setErr(null);
    const payload = {
      scope: 'PERSONAL',
      name: name.trim(),
      roleKey: roleKey.trim(),
      description: description.trim(),
      executorKind: runtimeMode,
      provider: resolvedProvider,
      model: model.trim(),
      baseUrl: runtimeMode === 'builtin_api' || runtimeMode === 'local_ollama' ? baseUrl.trim() : '',
      apiKeyEnv: runtimeMode === 'builtin_api' ? apiKeyEnv.trim() : '',
      systemPrompt: systemPrompt.trim(),
      skillUidsCsv: selectedSkills.join(','),
      mcpServerUidsCsv: selectedMcpServers.join(','),
      mcpToolUidsCsv: selectedMcpTools.join(','),
    };
    try {
      if (editingBot) {
        await fetchAPI(`/api/v1/bots/${editingBot.uid}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        flash(`已更新 Bot「${name.trim()}」`);
      } else {
        await fetchAPI('/api/v1/bots', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        flash(`已创建 Bot「${name.trim()}」`);
      }
      setEditorOpen(false);
      onDataChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '保存 Bot 失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (bot: BotAgent) => {
    if (!window.confirm(`确定删除 Bot「${bot.name}」？`)) return;
    try {
      await fetchAPI(`/api/v1/bots/${bot.uid}`, { method: 'DELETE' });
      flash(`已删除「${bot.name}」`);
      onDataChanged();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '删除失败');
    }
  };

  const openTestChat = (bot: BotAgent) => {
    setTestingBot(bot);
    setChatTurns([]);
    setTestInput('请用两句话说明你的职责，并确认当前运行环境已连通。');
  };

  const sendTestMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const prompt = testInput.trim();
    if (!testingBot || !prompt || testSendingRef.current) return;
    testSendingRef.current = true;

    const userId = `u_${Date.now()}`;
    const botMsgId = `a_${Date.now()}`;
    const priorHistory = chatTurns
      .filter((t) => !t.error && t.content.trim())
      .map((t) => ({ role: t.role, content: t.content }));

    setChatTurns((prev) => [
      ...prev,
      { id: userId, role: 'user', content: prompt },
      {
        id: botMsgId,
        role: 'assistant',
        content: '',
        status: 'thinking',
        thinking: '',
        toolSteps: [],
      },
    ]);
    setTestInput('');
    setTestLoading(true);

    const patchBotTurn = (updater: (cur: TestTurn) => TestTurn) => {
      setChatTurns((prev) => prev.map((t) => (t.id === botMsgId ? updater(t) : t)));
    };

    try {
      await streamPostSSE(
        `/api/v1/bots/${testingBot.uid}/test/stream`,
        {
          prompt,
          dryRun: false,
          messages: [...priorHistory, { role: 'user', content: prompt }],
        },
        (eventType, data) => {
          switch (eventType) {
            case 'thinking':
              if (data?.delta) {
                patchBotTurn((cur) => ({
                  ...cur,
                  status: cur.content ? 'streaming' : 'thinking',
                  thinking: (cur.thinking || '') + data.delta,
                }));
              }
              break;
            case 'tool_call':
              patchBotTurn((cur) => ({
                ...cur,
                status: 'tool',
                toolSteps: upsertToolStep(cur.toolSteps || [], {
                  id: data?.id,
                  kind: data?.kind || 'tool',
                  server: data?.server,
                  name: data?.name || data?.content || 'tool',
                  summary: data?.summary,
                  status: data?.status || 'running',
                }),
              }));
              break;
            case 'tool_result':
              patchBotTurn((cur) => ({
                ...cur,
                toolSteps: applyToolResult(cur.toolSteps || [], data || {}),
              }));
              break;
            case 'text':
              if (data?.delta) {
                patchBotTurn((cur) => ({
                  ...cur,
                  status: 'streaming',
                  content: cur.content + data.delta,
                }));
              }
              break;
            case 'usage':
              patchBotTurn((cur) => ({
                ...cur,
                promptTokens: data?.promptTokens ?? cur.promptTokens,
                completionTokens: data?.completionTokens ?? cur.completionTokens,
              }));
              break;
            case 'done':
              patchBotTurn((cur) => ({
                ...cur,
                status: 'done',
                content: cur.content.trim() ? cur.content : (data?.reply || '连接正常，但引擎未返回文本内容。'),
                thinking: data?.thinking || cur.thinking,
                toolSteps: Array.isArray(data?.toolSteps) ? data.toolSteps : cur.toolSteps,
                durationMs: data?.durationMs,
                binary: data?.binary,
                promptTokens: data?.promptTokens ?? cur.promptTokens,
                completionTokens: data?.completionTokens ?? cur.completionTokens,
              }));
              break;
            case 'error':
              patchBotTurn((cur) => ({
                ...cur,
                status: 'error',
                error: true,
                content: data?.error || '真实调用失败，请检查本机 CLI 登录态或 API Key 配置',
                durationMs: data?.durationMs,
              }));
              break;
          }
        },
      );
    } catch (e2) {
      patchBotTurn((cur) => ({
        ...cur,
        status: 'error',
        error: true,
        content: e2 instanceof Error ? e2.message : '真实调用失败，请检查本机 CLI 登录态或 API Key 配置',
      }));
    } finally {
      testSendingRef.current = false;
      setTestLoading(false);
    }
  };

  // Readiness badge for a bot card
  const getBotReadiness = (bot: BotAgent): { label: string; ok: boolean; title: string } => {
    if (bot.executorKind === 'local_cli') {
      const t = toolByCmd.get((bot.provider || 'claude').toLowerCase());
      if (t?.available) {
        return { label: `${t.command} 已就绪`, ok: true, title: t.path || '' };
      }
      return { label: `${bot.provider || 'cli'} 未安装`, ok: false, title: '本机 PATH 中未检测到该命令' };
    }
    if (bot.executorKind === 'local_ollama') {
      const t = toolByCmd.get('ollama');
      return t?.available
        ? { label: 'Ollama 已就绪', ok: true, title: t.path || '' }
        : { label: 'Ollama 未安装', ok: false, title: '未检测到本机 ollama 命令' };
    }
    if (bot.executorKind === 'builtin_api') {
      return {
        label: `${bot.provider || 'API'}`,
        ok: true,
        title: bot.apiKeyEnv ? `密钥环境变量: ${bot.apiKeyEnv}` : '内置云端 API',
      };
    }
    return { label: '远程节点', ok: false, title: '需连接团队远程 Runner' };
  };

  // Local-first list (put local_cli / local_ollama / builtin_api before dormant remote_runner)
  const sortedBots = useMemo(
    () =>
      [...bots].sort((a, b) => {
        const score = (k: BotAgent['executorKind']) => (k === 'local_cli' ? 0 : k === 'local_ollama' ? 1 : k === 'builtin_api' ? 2 : 3);
        return score(a.executorKind) - score(b.executorKind);
      }),
    [bots],
  );

  const selectedCliInfo = cliChoice !== '__custom__' ? toolByCmd.get(cliChoice) : undefined;

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Bot size={15} />
          <h2 className="ws-title">我的 BOTS（{bots.length}）</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            用本机已安装的 CLI（Claude / Codex / Gemini 等）、Ollama 或云端 API 装配你的专属 AI 研发成员
          </span>
        </div>
        <button type="button" className="btn btn-ink btn-xs" onClick={openCreate}>
          <Plus size={12} /> 新建 Bot
        </button>
      </div>

      {toast && <div className="toast-strip">{toast}</div>}
      {err && <div className="alert-strip">{err}</div>}

      <div className="page-scroll">
        <div className="catalog-grid">
          {sortedBots.map((bot) => {
            const em = executorMeta(bot.executorKind);
            const readiness = getBotReadiness(bot);
            const mountedSkills = splitCsv(bot.skillUidsCsv);
            const mountedStdServers = splitCsv(bot.mcpServerUidsCsv);
            const mountedHttpToolUids = splitCsv(bot.mcpToolUidsCsv);
            const mountedHttpGroupSlugs = new Set(
              mountedHttpToolUids
                .map((uid) => mcpTools.find((t) => t.uid === uid))
                .filter((t): t is MCPTool => Boolean(t))
                .map((t) => effectiveToolGroupSlug(t)),
            );
            const mountedMcpServiceCount = mountedStdServers.length + mountedHttpGroupSlugs.size;
            const mountedMcpTooltip = `标准 MCP 服务 ${mountedStdServers.length} 个，HTTP 聚合服务 ${mountedHttpGroupSlugs.size} 组（共 ${mountedHttpToolUids.length} 个接口）`;
            return (
              <article key={bot.uid} className="catalog-card bot-card" onClick={() => openEdit(bot)}>
                <div className="catalog-card-top">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <div
                      className="gmsg-avatar"
                      style={{ background: botAvatarColor(bot.roleKey || bot.name), marginTop: 0, width: 32, height: 32, fontSize: 13 }}
                    >
                      {bot.name.slice(0, 1).toUpperCase()}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 13.5, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {bot.name}
                      </strong>
                      <div className="muted mono" style={{ fontSize: 11 }}>@{bot.roleKey}</div>
                    </div>
                  </div>
                  <span className={`pill ${em.cls}`} style={{ flexShrink: 0 }}>{em.label}</span>
                </div>

                <p className="catalog-desc" style={{ margin: 0 }}>
                  {bot.description || bot.systemPrompt || '点击配置角色职责、提示词与装备'}
                </p>

                <div className="bot-meta-row">
                  <span className={`pill mono ${readiness.ok ? 'is-green' : ''}`} title={readiness.title}>
                    <span className={`dot ${readiness.ok ? 'is-done' : ''}`} style={{ width: 6, height: 6 }} />
                    {readiness.label}
                    {bot.model ? ` · ${bot.model}` : ''}
                  </span>
                  <span className="pill">
                    <Sparkles size={10} /> {mountedSkills.length} Skills
                  </span>
                  <span className="pill" title={mountedMcpTooltip}>
                    <Plug size={10} /> {mountedMcpServiceCount} MCP 服务
                  </span>
                </div>

                <div className="catalog-card-foot" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="btn btn-ink btn-xs"
                    onClick={() => openTestChat(bot)}
                  >
                    <MessageSquare size={11} /> 实时试聊
                  </button>
                  <div style={{ display: 'flex', gap: 5 }}>
                    <button type="button" className="btn btn-xs" onClick={() => openEdit(bot)}>
                      <Pencil size={11} /> 配置
                    </button>
                    <button type="button" className="btn btn-xs btn-danger" title="删除 Bot" onClick={() => handleDelete(bot)}>
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>

      {/* Create / Edit Bot Modal — Clean Dropdown-based Engine Picker */}
      {editorOpen && (
        <div className="modal-backdrop" onClick={() => setEditorOpen(false)}>
          <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <strong>{editingBot ? `配置 Bot：${editingBot.name}` : '新建本地 Bot'}</strong>
              <button type="button" className="icon-btn" onClick={() => setEditorOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <form className="dialog-body" onSubmit={handleSave}>
              {err && <div className="alert-strip">{err}</div>}

              {/* Step 1: Compact Dropdown Engine Selector */}
              <div className="inspector-section">
                <div className="inspector-section-title">1. 驱动引擎配置</div>
                <div className="field-row">
                  <label className="field" style={{ flex: 0.85 }}>
                    <span>运行方式</span>
                    <select
                      className="select"
                      value={runtimeMode}
                      onChange={(e) => handleRuntimeChange(e.target.value as RuntimeMode)}
                    >
                      <option value="local_cli">本机 CLI 工具（免 Key，复用本机登录态）</option>
                      <option value="local_ollama">本机 Ollama（离线大模型）</option>
                      <option value="builtin_api">云端 API 模型（直连大模型接口）</option>
                    </select>
                  </label>

                  {runtimeMode === 'local_cli' && (
                    <label className="field" style={{ flex: 1.15 }}>
                      <span>选择本机 CLI 引擎</span>
                      <select
                        className="select"
                        value={cliChoice}
                        onChange={(e) => setCliChoice(e.target.value)}
                      >
                        {KNOWN_CLI_ENGINES.map((c) => {
                          const info = c.id !== '__custom__' ? toolByCmd.get(c.id) : null;
                          const suffix =
                            c.id === '__custom__'
                              ? ''
                              : info?.available
                                ? '  [本机已安装 ✓]'
                                : '  [未检测到]';
                          return (
                            <option key={c.id} value={c.id}>
                              {c.label}{suffix}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                  )}

                  {runtimeMode === 'local_ollama' && (
                    <label className="field" style={{ flex: 1.15 }}>
                      <span>选择或输入 Ollama 模型</span>
                      {ollamaModels.length > 0 ? (
                        <select className="select mono" value={model} onChange={(e) => setModel(e.target.value)}>
                          {ollamaModels.map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="input mono"
                          placeholder="例如：qwen2.5-coder:14b"
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                        />
                      )}
                    </label>
                  )}

                  {runtimeMode === 'builtin_api' && (
                    <label className="field" style={{ flex: 1.15 }}>
                      <span>API 服务商</span>
                      <select
                        className="select"
                        value={apiProvider}
                        onChange={(e) => handleApiProviderChange(e.target.value)}
                      >
                        {CLOUD_API_PROVIDERS.map((p) => (
                          <option key={p.id} value={p.id}>{p.label}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                {/* Engine-specific secondary fields */}
                {runtimeMode === 'local_cli' && (
                  <>
                    <div className="field-row">
                      {cliChoice === '__custom__' && (
                        <label className="field">
                          <span>自定义 CLI 命令名</span>
                          <input
                            className="input mono"
                            placeholder="例如：goose / cody / custom-agent"
                            value={customCliCmd}
                            onChange={(e) => setCustomCliCmd(e.target.value)}
                            required
                          />
                        </label>
                      )}
                      <label className="field">
                        <span>指定模型（可选，留空沿用该 CLI 默认模型）</span>
                        <input
                          className="input mono"
                          placeholder={cliChoice === 'claude' ? 'sonnet / opus / claude-sonnet-4-6' : cliChoice === 'codex' ? 'o3 / gpt-5' : '留空使用默认'}
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                        />
                      </label>
                    </div>
                    {selectedCliInfo && (
                      <div className="muted mono" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Terminal size={11} />
                        {selectedCliInfo.available ? (
                          <span style={{ color: 'var(--green)' }}>已检测到可执行文件：{selectedCliInfo.path}</span>
                        ) : (
                          <span>当前本机 PATH 未检测到 {cliChoice}，请先安装或切换到已就绪的 CLI</span>
                        )}
                      </div>
                    )}
                  </>
                )}

                {runtimeMode === 'local_ollama' && (
                  <label className="field">
                    <span>Ollama 服务地址</span>
                    <input
                      className="input mono"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="http://127.0.0.1:11434"
                    />
                  </label>
                )}

                {runtimeMode === 'builtin_api' && (
                  <div className="field-row">
                    <label className="field">
                      <span>模型名 (Model)</span>
                      <input className="input mono" value={model} onChange={(e) => setModel(e.target.value)} required />
                    </label>
                    <label className="field">
                      <span>API Key 环境变量名</span>
                      <input className="input mono" value={apiKeyEnv} onChange={(e) => setApiKeyEnv(e.target.value)} placeholder="ANTHROPIC_API_KEY" />
                    </label>
                    <label className="field">
                      <span>Base URL（可选）</span>
                      <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="默认官方地址" />
                    </label>
                  </div>
                )}
              </div>

              {/* Step 2: Role & Prompt */}
              <div className="inspector-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span className="inspector-section-title">2. 角色人设与提示词</span>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {ROLE_PRESETS.map((preset) => (
                      <button
                        key={preset.roleKey}
                        type="button"
                        className="btn btn-xs"
                        onClick={() => {
                          if (!name.trim()) setName(preset.name);
                          setRoleKey(preset.roleKey);
                          setSystemPrompt(preset.prompt);
                        }}
                      >
                        套用：{preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field-row">
                  <label className="field">
                    <span>Bot 名称</span>
                    <input className="input" placeholder="例如：Claude 编码工程师" value={name} onChange={(e) => setName(e.target.value)} required />
                  </label>
                  <label className="field" style={{ flex: 0.7 }}>
                    <span>角色标识 (roleKey)</span>
                    <input className="input mono" placeholder="local-coder" value={roleKey} onChange={(e) => setRoleKey(e.target.value)} required />
                  </label>
                </div>

                <label className="field">
                  <span>一句话职责说明（显示在卡片上）</span>
                  <input className="input" placeholder="例如：负责在 Worktree 中编写后端 Go 代码与单元测试" value={description} onChange={(e) => setDescription(e.target.value)} />
                </label>

                <label className="field">
                  <span>System Prompt（角色职责与输出约束）</span>
                  <textarea className="textarea" rows={3} value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} />
                </label>
              </div>

              {/* Step 3: Scalable Grouped Equipment Mounting (Standard MCP | Aggregated HTTP Services | Skills) */}
              <div className="inspector-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span className="inspector-section-title">3. 挂载能力装备（按服务分组聚合，支持整组一键挂载）</span>
                  <div className="sidebar-search" style={{ width: 220, height: 28 }}>
                    <Search size={12} />
                    <input
                      value={equipSearch}
                      onChange={(e) => setEquipSearch(e.target.value)}
                      placeholder="搜索 MCP / 分组 / Skills..."
                    />
                  </div>
                </div>

                <div className="ws-pane-tabs">
                  <button
                    type="button"
                    className={`ws-tab ${equipTab === 'mcp' ? 'active' : ''}`}
                    onClick={() => setEquipTab('mcp')}
                  >
                    <Server size={11} /> 标准 MCP 服务 ({selectedMcpServers.length}/{mcpServers.length})
                  </button>
                  <button
                    type="button"
                    className={`ws-tab ${equipTab === 'http' ? 'active' : ''}`}
                    onClick={() => setEquipTab('http')}
                  >
                    <Layers size={11} /> HTTP 聚合服务 ({selectedHttpGroupCount} 组 · {selectedMcpTools.length} 工具)
                  </button>
                  <button
                    type="button"
                    className={`ws-tab ${equipTab === 'skills' ? 'active' : ''}`}
                    onClick={() => setEquipTab('skills')}
                  >
                    <Sparkles size={11} /> SKILLS 规范 ({selectedSkills.length}/{skills.length})
                  </button>
                </div>

                {equipTab === 'mcp' && (
                  <div className="equip-picker-scroll">
                    {filteredMcpServers.length === 0 ? (
                      <div className="muted" style={{ fontSize: 11.5, padding: '8px 2px' }}>
                        {mcpServers.length === 0
                          ? '暂无标准 MCP 服务，可在左侧「MCP 中心」接入 Stdio / HTTP / SSE 服务'
                          : '无匹配的标准 MCP 服务'}
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {filteredMcpServers.map((srv) => {
                          const on = selectedMcpServers.includes(srv.uid);
                          return (
                            <label key={srv.uid} className={`equip-group-row ${on ? 'active' : ''}`}>
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={() => toggleItem(selectedMcpServers, srv.uid, setSelectedMcpServers)}
                              />
                              <Server size={13} style={{ color: on ? 'var(--accent)' : 'var(--text-muted)', flexShrink: 0 }} />
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <strong className="mono" style={{ fontSize: 12.5 }}>{srv.name}</strong>
                                  <span className="pill mono" style={{ fontSize: 10 }}>{srv.transport}</span>
                                  {srv.toolCount > 0 && <span className="pill" style={{ fontSize: 10 }}>{srv.toolCount} 个工具</span>}
                                </div>
                                {srv.description && (
                                  <div className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {srv.description}
                                  </div>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {equipTab === 'http' && (
                  <div className="equip-picker-scroll">
                    {filteredHttpGroups.length === 0 ? (
                      <div className="muted" style={{ fontSize: 11.5, padding: '8px 2px' }}>
                        {groupedHttpCatalog.length === 0
                          ? '暂无 HTTP 接口转 MCP 服务，可在「MCP 中心 → HTTP 接口转 MCP」封装或通过 OpenAPI 导入'
                          : '无匹配的 HTTP 聚合服务或工具'}
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                        {filteredHttpGroups.map((grp) => {
                          const selectedCount = grp.tools.filter((t) => selectedMcpTools.includes(t.uid)).length;
                          const allChecked = selectedCount === grp.tools.length && grp.tools.length > 0;
                          const partial = selectedCount > 0 && !allChecked;
                          const expanded = Boolean(expandedHttpGroups[grp.slug]) || Boolean(equipQuery);
                          return (
                            <div key={grp.slug} className={`equip-group-card ${selectedCount > 0 ? 'active' : ''}`}>
                              <div className="equip-group-head">
                                <label
                                  style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1, cursor: 'pointer' }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={allChecked}
                                    ref={(el) => {
                                      if (el) el.indeterminate = partial;
                                    }}
                                    onChange={() => toggleHttpGroupAll(grp.tools)}
                                  />
                                  <Globe size={13} style={{ color: selectedCount > 0 ? 'var(--accent)' : 'var(--text-muted)', flexShrink: 0 }} />
                                  <div style={{ minWidth: 0, flex: 1 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                      <strong style={{ fontSize: 12.5 }}>{grp.displayName}</strong>
                                      <span className="pill mono" style={{ fontSize: 10 }}>{grp.slug}</span>
                                      <span className={`pill ${allChecked ? 'is-green' : partial ? 'is-blue' : ''}`} style={{ fontSize: 10 }}>
                                        已选 {selectedCount} / {grp.tools.length}
                                      </span>
                                      {!grp.authReady && (
                                        <span className="pill is-amber" style={{ fontSize: 10 }} title={`缺少变量: ${grp.missingVariables.join(', ')}`}>
                                          <AlertTriangle size={9} /> 待配鉴权
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </label>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                                  <button
                                    type="button"
                                    className="btn btn-xs"
                                    onClick={() => toggleHttpGroupAll(grp.tools)}
                                  >
                                    {allChecked ? '取消全选' : '全选本组'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-xs"
                                    onClick={() =>
                                      setExpandedHttpGroups((prev) => ({ ...prev, [grp.slug]: !prev[grp.slug] }))
                                    }
                                    title="展开精细勾选单个接口"
                                  >
                                    {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                    明细
                                  </button>
                                </div>
                              </div>

                              {expanded && (
                                <div className="equip-group-children">
                                  {grp.tools.map((tl) => {
                                    const on = selectedMcpTools.includes(tl.uid);
                                    return (
                                      <button
                                        key={tl.uid}
                                        type="button"
                                        className={`equip-chip ${on ? 'active' : ''}`}
                                        onClick={() => toggleItem(selectedMcpTools, tl.uid, setSelectedMcpTools)}
                                        title={tl.description || tl.urlTemplate}
                                      >
                                        {on ? <Check size={10} /> : <Globe size={10} />}
                                        <span className="mono">{tl.name}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {equipTab === 'skills' && (
                  <div className="equip-picker-scroll">
                    {filteredSkills.length === 0 ? (
                      <div className="muted" style={{ fontSize: 11.5, padding: '8px 2px' }}>
                        {skills.length === 0 ? '暂无 Skills，可在左侧「SKILLS」创建或导入' : '无匹配的 Skills'}
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {filteredSkills.map((sk) => {
                          const on = selectedSkills.includes(sk.uid);
                          return (
                            <button
                              key={sk.uid}
                              type="button"
                              className={`equip-chip ${on ? 'active' : ''}`}
                              onClick={() => toggleItem(selectedSkills, sk.uid, setSelectedSkills)}
                            >
                              {on ? <Check size={11} /> : <Sparkles size={11} />}
                              <span>{sk.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="dialog-foot">
                <button type="button" className="btn" onClick={() => setEditorOpen(false)}>取消</button>
                <button type="submit" className="btn btn-ink" disabled={saving}>
                  {saving ? '保存中...' : '保存 Bot'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Real Interactive Multi-turn Test Chat Modal */}
      {testingBot && (
        <div className="modal-backdrop" onClick={() => setTestingBot(null)}>
          <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <div
                  className="gmsg-avatar"
                  style={{ background: botAvatarColor(testingBot.roleKey || testingBot.name), marginTop: 0 }}
                >
                  {testingBot.name.slice(0, 1).toUpperCase()}
                </div>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: 'block', fontSize: 13.5 }}>{testingBot.name} · 实时试聊</strong>
                  <div className="muted mono" style={{ fontSize: 11 }}>
                    {testingBot.executorKind === 'local_cli'
                      ? `真实调用本机 CLI: ${testingBot.provider || 'claude'}${testingBot.model ? ` (${testingBot.model})` : ''}`
                      : testingBot.executorKind === 'local_ollama'
                        ? `真实调用本机 Ollama: ${testingBot.model || 'default'}`
                        : `真实调用云端 API: ${testingBot.provider} · ${testingBot.model}`}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {chatTurns.length > 0 && (
                  <button type="button" className="btn btn-xs" onClick={() => setChatTurns([])} title="清空对话">
                    <RotateCcw size={11} /> 清空
                  </button>
                )}
                <button type="button" className="icon-btn" onClick={() => setTestingBot(null)}>
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="bot-test-thread">
              {chatTurns.length === 0 ? (
                <div className="empty-state" style={{ padding: '28px 16px' }}>
                  {testingBot.executorKind === 'local_cli' ? <Terminal size={22} /> : testingBot.executorKind === 'local_ollama' ? <Cpu size={22} /> : <Cloud size={22} />}
                  <strong style={{ color: 'var(--text)' }}>准备直接调用你的真实引擎</strong>
                  <span style={{ maxWidth: 420, fontSize: 12 }}>
                    下方发送消息后，FlowDeck 将直接拉起 <code>{testingBot.provider || testingBot.executorKind}</code> 并携带该 Bot 的 System Prompt、已挂载 Skills 与 MCP 配置进行真实对话。
                  </span>
                </div>
              ) : (
                chatTurns.map((turn) =>
                  turn.role === 'user' ? (
                    <div key={turn.id} className="bot-test-bubble is-user">
                      <div className="gmsg-text" style={{ fontSize: 12.5 }}>{turn.content}</div>
                    </div>
                  ) : (
                    <div key={turn.id} style={{ width: '100%', maxWidth: '94%', alignSelf: 'flex-start' }}>
                      <AgentStreamCard
                        compact
                        botName={testingBot.name}
                        roleKey={testingBot.roleKey}
                        status={turn.status || (turn.error ? 'error' : 'done')}
                        content={turn.content}
                        thinking={turn.thinking}
                        toolSteps={turn.toolSteps}
                        durationMs={turn.durationMs}
                        binary={turn.binary}
                        promptTokens={turn.promptTokens}
                        completionTokens={turn.completionTokens}
                      />
                    </div>
                  ),
                )
              )}
              <div ref={chatEndRef} />
            </div>

            <form className="bot-test-composer" onSubmit={sendTestMessage}>
              <textarea
                className="textarea"
                rows={2}
                placeholder={`给 ${testingBot.name} 发消息（Enter 发送，Shift+Enter 换行）...`}
                value={testInput}
                onChange={(e) => setTestInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendTestMessage();
                  }
                }}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  Enter 发送 · Shift+Enter 换行
                </span>
                <button type="submit" className="btn btn-ink btn-xs" disabled={testLoading || !testInput.trim()}>
                  {testLoading ? <Loader2 size={12} className="spin" /> : <Send size={12} />}
                  {testLoading ? '等待响应...' : '发送'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
