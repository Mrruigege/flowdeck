import React, { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Cloud,
  Cpu,
  FlaskConical,
  Loader2,
  Pencil,
  Plug,
  Plus,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { BotAgent, LocalTool, MCPTool, SkillDefinition } from '../types';
import { botAvatarColor, executorMeta } from '../utils/workflow';

interface BotsCenterViewProps {
  bots: BotAgent[];
  tools: LocalTool[];
  onDataChanged: () => void;
}

type EnginePreset = 'claude_cli' | 'codex_cli' | 'ollama' | 'api';

const ENGINE_CARDS: Array<{
  id: EnginePreset;
  title: string;
  desc: string;
  executorKind: BotAgent['executorKind'];
  defaultProvider: string;
  defaultModel: string;
  icon: 'terminal' | 'cpu' | 'cloud';
}> = [
  {
    id: 'claude_cli',
    title: '本机 Claude CLI',
    desc: '调用本机 claude 命令，免填 API Key',
    executorKind: 'local_cli',
    defaultProvider: 'claude',
    defaultModel: '',
    icon: 'terminal',
  },
  {
    id: 'codex_cli',
    title: '本机 Codex CLI',
    desc: '调用本机 codex 命令，适合编码与重构',
    executorKind: 'local_cli',
    defaultProvider: 'codex',
    defaultModel: '',
    icon: 'terminal',
  },
  {
    id: 'ollama',
    title: '本机 Ollama',
    desc: '调用本机离线大模型，零网络延迟',
    executorKind: 'local_ollama',
    defaultProvider: 'ollama',
    defaultModel: 'qwen2.5-coder:14b',
    icon: 'cpu',
  },
  {
    id: 'api',
    title: '云端 API 模型',
    desc: 'OpenAI / Anthropic / DeepSeek 兼容接口',
    executorKind: 'builtin_api',
    defaultProvider: 'anthropic',
    defaultModel: 'claude-sonnet-4-6',
    icon: 'cloud',
  },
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
    prompt: '你是严格的代码审查员。重点检查并发竞态、空指针/边界条件、SQL 注入/安全漏洞与性能退化，给出具体到文件与行号的修改建议。',
  },
  {
    label: '测试工程师',
    roleKey: 'qa',
    name: 'QA 质量专家',
    prompt: '你是自动化测试专家。针对需求改动设计核心路径与异常边界测试用例，并验证回归通过。',
  },
];

function detectEnginePreset(bot?: BotAgent | null): EnginePreset {
  if (!bot) return 'claude_cli';
  if (bot.executorKind === 'local_ollama') return 'ollama';
  if (bot.executorKind === 'builtin_api') return 'api';
  if ((bot.provider || '').toLowerCase().includes('codex')) return 'codex_cli';
  return 'claude_cli';
}

function splitCsv(csv?: string): string[] {
  return (csv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function BotsCenterView({ bots, tools, onDataChanged }: BotsCenterViewProps) {
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [mcpTools, setMcpTools] = useState<MCPTool[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Create / Edit Modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingBot, setEditingBot] = useState<BotAgent | null>(null);
  const [engine, setEngine] = useState<EnginePreset>('claude_cli');
  const [name, setName] = useState('');
  const [roleKey, setRoleKey] = useState('local-coder');
  const [description, setDescription] = useState('');
  const [provider, setProvider] = useState('claude');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKeyEnv, setApiKeyEnv] = useState('ANTHROPIC_API_KEY');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedMcps, setSelectedMcps] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  // Test Chat Modal
  const [testingBot, setTestingBot] = useState<BotAgent | null>(null);
  const [testPrompt, setTestPrompt] = useState('请用两句话确认你已就绪，并复述你的核心职责。');
  const [testDryRun, setTestDryRun] = useState(true);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{ reply: string; durationMs: number; dryRun: boolean } | null>(null);
  const [testErr, setTestErr] = useState<string | null>(null);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3200);
  };

  useEffect(() => {
    Promise.all([
      fetchAPI<SkillDefinition[]>('/api/v1/skills').catch(() => []),
      fetchAPI<MCPTool[]>('/api/v1/mcp/tools').catch(() => []),
    ]).then(([sks, mcs]) => {
      setSkills(sks);
      setMcpTools(mcs);
    });
  }, []);

  const openCreate = () => {
    setEditingBot(null);
    setEngine('claude_cli');
    setName('');
    setRoleKey('local-coder');
    setDescription('');
    setProvider('claude');
    setModel('');
    setBaseUrl('');
    setApiKeyEnv('ANTHROPIC_API_KEY');
    setSystemPrompt(ROLE_PRESETS[1].prompt);
    setSelectedSkills([]);
    setSelectedMcps([]);
    setErr(null);
    setEditorOpen(true);
  };

  const openEdit = (bot: BotAgent) => {
    setEditingBot(bot);
    setEngine(detectEnginePreset(bot));
    setName(bot.name);
    setRoleKey(bot.roleKey);
    setDescription(bot.description || '');
    setProvider(bot.provider || 'claude');
    setModel(bot.model || '');
    setBaseUrl(bot.baseUrl || '');
    setApiKeyEnv(bot.apiKeyEnv || 'ANTHROPIC_API_KEY');
    setSystemPrompt(bot.systemPrompt || '');
    setSelectedSkills(splitCsv(bot.skillUidsCsv));
    setSelectedMcps(splitCsv(bot.mcpToolUidsCsv));
    setErr(null);
    setEditorOpen(true);
  };

  const chooseEngine = (presetId: EnginePreset) => {
    const cfg = ENGINE_CARDS.find((c) => c.id === presetId)!;
    setEngine(presetId);
    setProvider(cfg.defaultProvider);
    setModel(cfg.defaultModel);
  };

  const toggleItem = (list: string[], uid: string, setter: (v: string[]) => void) => {
    setter(list.includes(uid) ? list.filter((x) => x !== uid) : [...list, uid]);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !roleKey.trim() || saving) return;
    setSaving(true);
    setErr(null);
    const engineCfg = ENGINE_CARDS.find((c) => c.id === engine)!;
    const payload = {
      scope: 'PERSONAL',
      name: name.trim(),
      roleKey: roleKey.trim(),
      description: description.trim(),
      executorKind: engineCfg.executorKind,
      provider: provider.trim() || engineCfg.defaultProvider,
      model: model.trim(),
      baseUrl: engine === 'api' || engine === 'ollama' ? baseUrl.trim() : '',
      apiKeyEnv: engine === 'api' ? apiKeyEnv.trim() : '',
      systemPrompt: systemPrompt.trim(),
      skillUidsCsv: selectedSkills.join(','),
      mcpToolUidsCsv: selectedMcps.join(','),
    };
    try {
      if (editingBot) {
        await fetchAPI(`/api/v1/bots/${editingBot.uid}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        flash(`已更新「${name.trim()}」`);
      } else {
        await fetchAPI('/api/v1/bots', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        flash(`已创建本地 Bot「${name.trim()}」`);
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

  const runBotTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testingBot || testLoading) return;
    setTestLoading(true);
    setTestErr(null);
    setTestResult(null);
    try {
      const res = await fetchAPI<{ reply: string; durationMs: number; dryRun: boolean }>(
        `/api/v1/bots/${testingBot.uid}/test`,
        {
          method: 'POST',
          body: JSON.stringify({ prompt: testPrompt.trim(), dryRun: testDryRun }),
        },
      );
      setTestResult(res);
    } catch (e2) {
      setTestErr(e2 instanceof Error ? e2.message : '测试调用失败');
    } finally {
      setTestLoading(false);
    }
  };

  const cliReady = (cmd: string) => tools.some((t) => t.command === cmd && t.available);

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Bot size={15} />
          <h2 className="ws-title">我的 BOTS（{bots.length}）</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            把本机 Claude / Codex / Ollama 或 API 封装为专属角色员工，并按需挂载 SKILLS 与 MCP 工具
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
          {bots.map((bot) => {
            const em = executorMeta(bot.executorKind);
            const mountedSkills = splitCsv(bot.skillUidsCsv);
            const mountedMcps = splitCsv(bot.mcpToolUidsCsv);
            return (
              <article key={bot.uid} className="catalog-card" onClick={() => openEdit(bot)}>
                <div className="catalog-card-top">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                    <div
                      className="gmsg-avatar"
                      style={{ background: botAvatarColor(bot.roleKey || bot.name), marginTop: 0 }}
                    >
                      {bot.name.slice(0, 1).toUpperCase()}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 13.5, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {bot.name}
                      </strong>
                      <div className="muted mono" style={{ fontSize: 11 }}>{bot.roleKey}</div>
                    </div>
                  </div>
                  <span className={`pill ${em.cls}`}>{em.label}</span>
                </div>

                <p className="catalog-desc" style={{ margin: 0 }}>
                  {bot.description || bot.systemPrompt?.slice(0, 88) || '点击配置角色提示词、SKILLS 与 MCP 工具'}
                </p>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="pill mono">{bot.provider || bot.executorKind}{bot.model ? ` · ${bot.model}` : ''}</span>
                  <span className="pill">
                    <Sparkles size={10} /> {mountedSkills.length} Skills
                  </span>
                  <span className="pill">
                    <Plug size={10} /> {mountedMcps.length} MCP
                  </span>
                </div>

                <div className="catalog-card-foot" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      setTestingBot(bot);
                      setTestResult(null);
                      setTestErr(null);
                    }}
                  >
                    <FlaskConical size={11} /> 试聊验证
                  </button>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="btn btn-xs" onClick={() => openEdit(bot)}>
                      <Pencil size={11} /> 编辑
                    </button>
                    <button type="button" className="btn btn-xs btn-danger" onClick={() => handleDelete(bot)}>
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>

      {/* Create / Edit Bot Modal */}
      {editorOpen && (
        <div className="modal-backdrop" onClick={() => setEditorOpen(false)}>
          <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <strong>{editingBot ? `编辑 Bot：${editingBot.name}` : '新建本地 Bot'}</strong>
              <button type="button" className="icon-btn" onClick={() => setEditorOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <form className="dialog-body" onSubmit={handleSave}>
              {err && <div className="alert-strip">{err}</div>}

              {/* Step 1: Choose 1 of 4 Engines */}
              <div>
                <div className="field-section-label">1. 选择驱动引擎</div>
                <div className="engine-card-grid">
                  {ENGINE_CARDS.map((card) => {
                    const active = engine === card.id;
                    const ready =
                      card.id === 'claude_cli'
                        ? cliReady('claude')
                        : card.id === 'codex_cli'
                          ? cliReady('codex')
                          : card.id === 'ollama'
                            ? cliReady('ollama')
                            : true;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        className={`engine-pick-card ${active ? 'active' : ''}`}
                        onClick={() => chooseEngine(card.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: 12.5 }}>
                            {card.icon === 'terminal' ? <Terminal size={13} /> : card.icon === 'cpu' ? <Cpu size={13} /> : <Cloud size={13} />}
                            {card.title}
                          </span>
                          {card.id !== 'api' && (
                            <span className={`dot ${ready ? 'is-done' : ''}`} title={ready ? '本机已安装' : '未检测到命令'} />
                          )}
                        </div>
                        <span className="muted" style={{ fontSize: 11 }}>{card.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 2: Role Identity & Presets */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span className="field-section-label" style={{ margin: 0 }}>2. 角色人设与提示词</span>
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
                    <input className="input" placeholder="例如：本机 Claude 工程师" value={name} onChange={(e) => setName(e.target.value)} required />
                  </label>
                  <label className="field" style={{ flex: 0.75 }}>
                    <span>角色标识 (roleKey)</span>
                    <input className="input mono" placeholder="local-coder" value={roleKey} onChange={(e) => setRoleKey(e.target.value)} required />
                  </label>
                </div>

                {(engine === 'api' || engine === 'ollama') && (
                  <div className="field-row" style={{ marginTop: 8 }}>
                    <label className="field">
                      <span>Provider</span>
                      <input className="input mono" value={provider} onChange={(e) => setProvider(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>模型名 (Model)</span>
                      <input className="input mono" value={model} onChange={(e) => setModel(e.target.value)} />
                    </label>
                    {engine === 'api' && (
                      <label className="field">
                        <span>API Key 环境变量名</span>
                        <input className="input mono" value={apiKeyEnv} onChange={(e) => setApiKeyEnv(e.target.value)} placeholder="ANTHROPIC_API_KEY" />
                      </label>
                    )}
                  </div>
                )}

                {engine === 'api' && (
                  <label className="field" style={{ marginTop: 8 }}>
                    <span>自定义 Base URL（可选，中转或私有兼容接口填这里）</span>
                    <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" />
                  </label>
                )}

                <label className="field" style={{ marginTop: 8 }}>
                  <span>System Prompt（角色职责与输出风格）</span>
                  <textarea className="textarea" rows={3} value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} />
                </label>
              </div>

              {/* Step 3: Visual Equipment Mounting */}
              <div className="launch-roster-box">
                <div className="field-section-label" style={{ margin: 0 }}>
                  3. 挂载装备（点选即可挂载 SKILLS 与 MCP 工具）
                </div>
                <div>
                  <div className="muted" style={{ fontSize: 11.5, marginBottom: 5 }}>SKILLS 规范（已选 {selectedSkills.length}）</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {skills.length === 0 ? (
                      <span className="muted" style={{ fontSize: 11.5 }}>暂无 Skills，可先到左侧「SKILLS」创建或导入</span>
                    ) : (
                      skills.map((sk) => {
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
                      })
                    )}
                  </div>
                </div>

                <div>
                  <div className="muted" style={{ fontSize: 11.5, marginBottom: 5 }}>MCP 工具（已选 {selectedMcps.length}）</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {mcpTools.length === 0 ? (
                      <span className="muted" style={{ fontSize: 11.5 }}>暂无 MCP 工具，可先到左侧「MCP 中心」添加</span>
                    ) : (
                      mcpTools.map((tl) => {
                        const on = selectedMcps.includes(tl.uid);
                        return (
                          <button
                            key={tl.uid}
                            type="button"
                            className={`equip-chip ${on ? 'active' : ''}`}
                            onClick={() => toggleItem(selectedMcps, tl.uid, setSelectedMcps)}
                          >
                            {on ? <Check size={11} /> : <Plug size={11} />}
                            <span className="mono">{tl.name}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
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

      {/* Smoke Test Modal */}
      {testingBot && (
        <div className="modal-backdrop" onClick={() => setTestingBot(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <FlaskConical size={15} />
                <strong>试聊验证：{testingBot.name}</strong>
                <span className={`pill ${executorMeta(testingBot.executorKind).cls}`}>
                  {executorMeta(testingBot.executorKind).label}
                </span>
              </div>
              <button type="button" className="icon-btn" onClick={() => setTestingBot(null)}>
                <X size={15} />
              </button>
            </div>
            <form className="dialog-body" onSubmit={runBotTest}>
              <label className="field">
                <span>测试消息</span>
                <textarea className="textarea" rows={2} value={testPrompt} onChange={(e) => setTestPrompt(e.target.value)} required />
              </label>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <label className="checkbox-inline">
                  <input type="checkbox" checked={testDryRun} onChange={(e) => setTestDryRun(e.target.checked)} />
                  <span>模拟运行（DryRun）— 取消勾选将真实调用 {testingBot.provider || testingBot.executorKind}</span>
                </label>
                <button type="submit" className="btn btn-ink btn-xs" disabled={testLoading}>
                  {testLoading ? <Loader2 size={12} className="spin" /> : <Send size={12} />}
                  {testLoading ? '调用中...' : '发送测试'}
                </button>
              </div>
              {testErr && <div className="alert-strip">{testErr}</div>}
              {testResult && (
                <div className="panel-box" style={{ gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span className="pill is-green">调用成功 · {testResult.durationMs}ms</span>
                    {testResult.dryRun && <span className="pill">DryRun 模拟响应</span>}
                  </div>
                  <div className="gmsg-text" style={{ fontSize: 12.5 }}>{testResult.reply}</div>
                </div>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
