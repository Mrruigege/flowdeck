import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  Cloud,
  Download,
  Plug,
  RefreshCw,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react';
import { fetchAt, fetchLocalAPI, type RemoteProfile } from '../api';
import type { BotAgent, MCPTool, SkillDefinition, WorkflowTemplate } from '../types';
import { executorMeta, parseTemplateGraph } from '../utils/workflow';

export type PullTab = 'templates' | 'bots' | 'skills' | 'mcp';

interface PullFromTeamModalProps {
  open: boolean;
  initialTab?: PullTab;
  remoteProfile: RemoteProfile | null;
  onClose: () => void;
  onConnectTeam: () => void;
  onImported: () => void;
  onOpenLocalPipelines?: () => void;
}

export function PullFromTeamModal({
  open,
  initialTab = 'templates',
  remoteProfile,
  onClose,
  onConnectTeam,
  onImported,
  onOpenLocalPipelines,
}: PullFromTeamModalProps) {
  const [tab, setTab] = useState<PullTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [teamTemplates, setTeamTemplates] = useState<WorkflowTemplate[]>([]);
  const [teamBots, setTeamBots] = useState<BotAgent[]>([]);
  const [teamSkills, setTeamSkills] = useState<SkillDefinition[]>([]);
  const [teamTools, setTeamTools] = useState<MCPTool[]>([]);

  // Per-bot target local CLI binding choice (default: claude)
  const [botCliTarget, setBotCliTarget] = useState<Record<string, string>>({});
  const [downloadedIds, setDownloadedIds] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setErr(null);
      setToast(null);
    }
  }, [open, initialTab]);

  const loadTeamCatalog = async () => {
    if (!remoteProfile) return;
    setLoading(true);
    setErr(null);
    try {
      const [tpls, bots, sks, mcs] = await Promise.all([
        fetchAt<WorkflowTemplate[]>(remoteProfile.serverUrl, remoteProfile.token, '/api/v1/templates'),
        fetchAt<BotAgent[]>(remoteProfile.serverUrl, remoteProfile.token, '/api/v1/bots'),
        fetchAt<SkillDefinition[]>(remoteProfile.serverUrl, remoteProfile.token, '/api/v1/skills'),
        fetchAt<MCPTool[]>(remoteProfile.serverUrl, remoteProfile.token, '/api/v1/mcp/tools'),
      ]);
      setTeamTemplates(tpls);
      setTeamBots(bots);
      setTeamSkills(sks);
      setTeamTools(mcs);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '拉取团队资产目录失败，请检查团队服务器连接');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && remoteProfile) {
      loadTeamCatalog();
    }
  }, [open, remoteProfile?.serverUrl, remoteProfile?.token]);

  if (!open) return null;

  const markDone = (id: string, msg: string) => {
    setDownloadedIds((prev) => ({ ...prev, [id]: true }));
    setToast(msg);
    onImported();
  };

  const downloadTemplate = async (tpl: WorkflowTemplate) => {
    setBusyId(tpl.uid);
    setErr(null);
    try {
      await fetchLocalAPI('/api/v1/local/import-from-team/template', {
        method: 'POST',
        body: JSON.stringify({
          originUid: tpl.uid,
          name: tpl.name,
          description: tpl.description,
          graphJson: tpl.graphJson,
        }),
      });
      markDone(tpl.uid, `已将流程模板「${tpl.name}」下载到本地空间，可在本地自由挂载本地机器人`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载流程模板失败');
    } finally {
      setBusyId(null);
    }
  };

  const downloadBot = async (bot: BotAgent) => {
    const cli = botCliTarget[bot.uid] || 'claude';
    setBusyId(bot.uid);
    setErr(null);
    try {
      await fetchLocalAPI('/api/v1/local/import-from-team/bot', {
        method: 'POST',
        body: JSON.stringify({
          originUid: bot.uid,
          name: bot.name,
          roleKey: bot.roleKey,
          description: bot.description,
          executorKind: bot.executorKind,
          provider: bot.provider,
          model: bot.model,
          baseUrl: bot.baseUrl,
          apiKeyEnv: bot.apiKeyEnv,
          systemPrompt: bot.systemPrompt,
          skillUidsCsv: bot.skillUidsCsv,
          mcpToolUidsCsv: bot.mcpToolUidsCsv,
          bindLocalCli: cli,
        }),
      });
      const cliLabel = cli === 'keep' ? '保留原配置' : `本机 ${cli.toUpperCase()}`;
      markDone(bot.uid, `已下载机器人「${bot.name}」到本地并绑定至 ${cliLabel}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载机器人配置失败');
    } finally {
      setBusyId(null);
    }
  };

  const downloadSkill = async (sk: SkillDefinition) => {
    setBusyId(sk.uid);
    setErr(null);
    try {
      await fetchLocalAPI('/api/v1/local/import-from-team/skill', {
        method: 'POST',
        body: JSON.stringify({
          code: sk.code,
          name: sk.name,
          description: sk.description,
          contentMd: sk.contentMd,
        }),
      });
      markDone(sk.uid, `已下载 Skill「${sk.name}」到本地空间`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载 Skill 失败');
    } finally {
      setBusyId(null);
    }
  };

  const downloadMcp = async (tl: MCPTool) => {
    setBusyId(tl.uid);
    setErr(null);
    try {
      await fetchLocalAPI('/api/v1/local/import-from-team/mcp', {
        method: 'POST',
        body: JSON.stringify({
          name: tl.name,
          description: tl.description,
          method: tl.method,
          urlTemplate: tl.urlTemplate,
          headersJson: tl.headersJson,
          inputSchemaJson: tl.inputSchemaJson,
          bodyTemplate: tl.bodyTemplate,
        }),
      });
      markDone(tl.uid, `已下载 MCP 工具「${tl.name}」到本地空间`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '下载 MCP 工具失败');
    } finally {
      setBusyId(null);
    }
  };

  const downloadAllCurrentTab = async () => {
    setErr(null);
    if (tab === 'skills') {
      for (const sk of teamSkills) await downloadSkill(sk);
    } else if (tab === 'mcp') {
      for (const tl of teamTools) await downloadMcp(tl);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet modal-sheet-lg" style={{ width: 'min(820px, calc(100vw - 32px))' }} onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Download size={16} />
            <strong>从团队空间下载资产到本地</strong>
            {remoteProfile && (
              <span className="pill is-green mono" style={{ fontSize: 10.5 }}>
                {remoteProfile.serverUrl}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {remoteProfile && (
              <button type="button" className="icon-btn" onClick={loadTeamCatalog} title="重新拉取团队目录">
                <RefreshCw size={14} className={loading ? 'spin' : ''} />
              </button>
            )}
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
              <X size={15} />
            </button>
          </div>
        </div>

        {!remoteProfile ? (
          <div className="dialog-body" style={{ alignItems: 'center', padding: 36, textAlign: 'center' }}>
            <Cloud size={28} className="muted" />
            <strong>尚未登录团队空间</strong>
            <p className="muted" style={{ maxWidth: 420, margin: 0 }}>
              登录团队服务端后，你可以把团队维护的流程模板、机器人配置（可一键绑定到本机 Claude / Codex）、Skills 和 MCP 工具按需下载到本地独立使用。
            </p>
            <button
              type="button"
              className="btn btn-ink"
              onClick={() => {
                onClose();
                onConnectTeam();
              }}
            >
              <Cloud size={13} /> 登录团队空间
            </button>
          </div>
        ) : (
          <>
            <div className="hub-header" style={{ padding: '8px 16px' }}>
              <div className="hub-tabs">
                <button type="button" className={`hub-tab ${tab === 'templates' ? 'active' : ''}`} onClick={() => setTab('templates')}>
                  <Workflow size={13} /> 流程模板 <span className="hub-tab-count">{teamTemplates.length}</span>
                </button>
                <button type="button" className={`hub-tab ${tab === 'bots' ? 'active' : ''}`} onClick={() => setTab('bots')}>
                  <Bot size={13} /> 机器人配置 <span className="hub-tab-count">{teamBots.length}</span>
                </button>
                <button type="button" className={`hub-tab ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>
                  <Sparkles size={13} /> Skills <span className="hub-tab-count">{teamSkills.length}</span>
                </button>
                <button type="button" className={`hub-tab ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>
                  <Plug size={13} /> MCP 工具 <span className="hub-tab-count">{teamTools.length}</span>
                </button>
              </div>
              {(tab === 'skills' || tab === 'mcp') && (
                <button type="button" className="btn btn-xs" onClick={downloadAllCurrentTab}>
                  <Download size={11} /> 全部下载到本地
                </button>
              )}
            </div>

            {toast && (
              <div className="toast-strip" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span>{toast}</span>
                {tab === 'templates' && onOpenLocalPipelines && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      onClose();
                      onOpenLocalPipelines();
                    }}
                  >
                    去挂载本地机器人 <ArrowRight size={11} />
                  </button>
                )}
              </div>
            )}
            {err && <div className="alert-strip">{err}</div>}

            <div className="dialog-body" style={{ gap: 8 }}>
              {loading ? (
                <div className="muted" style={{ padding: 24, textAlign: 'center' }}>正在读取团队资产目录...</div>
              ) : (
                <>
                  {tab === 'templates' &&
                    teamTemplates.map((tpl) => {
                      const nodes = parseTemplateGraph(tpl.graphJson);
                      const done = downloadedIds[tpl.uid];
                      return (
                        <div key={tpl.uid} className="pull-item-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: 13 }}>{tpl.name}</strong>
                              <span className="pill mono">{nodes.length} 阶段</span>
                            </div>
                            <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                              {tpl.description || '下载到本地后，可在本地流程编排中把任意节点改挂为本机机器人'}
                            </div>
                          </div>
                          <button
                            type="button"
                            className={`btn btn-xs ${done ? '' : 'btn-ink'}`}
                            disabled={busyId === tpl.uid}
                            onClick={() => downloadTemplate(tpl)}
                          >
                            {done ? <Check size={12} /> : <Download size={12} />}
                            {busyId === tpl.uid ? '下载中...' : done ? '已下载 (覆盖更新)' : '下载到本地'}
                          </button>
                        </div>
                      );
                    })}

                  {tab === 'bots' &&
                    teamBots.map((bot) => {
                      const em = executorMeta(bot.executorKind);
                      const done = downloadedIds[bot.uid];
                      const targetCli = botCliTarget[bot.uid] || 'claude';
                      return (
                        <div key={bot.uid} className="pull-item-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: 13 }}>{bot.name}</strong>
                              <span className="pill mono">{bot.roleKey}</span>
                              <span className={`pill ${em.cls}`}>原：{em.label}</span>
                            </div>
                            <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                              {bot.description || bot.systemPrompt?.slice(0, 88) || '保留角色提示词、Skill 与 MCP 挂载配置'}
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            <select
                              className="select"
                              style={{ height: 28, fontSize: 11.5, width: 152 }}
                              value={targetCli}
                              onChange={(e) => setBotCliTarget((prev) => ({ ...prev, [bot.uid]: e.target.value }))}
                              title="选择下载后在本地绑定的执行器"
                            >
                              <option value="claude">绑定本机 Claude CLI</option>
                              <option value="codex">绑定本机 Codex CLI</option>
                              <option value="gemini">绑定本机 Gemini CLI</option>
                              <option value="ollama">绑定本机 Ollama</option>
                              <option value="keep">保留原云端配置</option>
                            </select>
                            <button
                              type="button"
                              className={`btn btn-xs ${done ? '' : 'btn-ink'}`}
                              disabled={busyId === bot.uid}
                              onClick={() => downloadBot(bot)}
                            >
                              {done ? <Check size={12} /> : <Download size={12} />}
                              {busyId === bot.uid ? '下载中' : done ? '已下载' : '下载'}
                            </button>
                          </div>
                        </div>
                      );
                    })}

                  {tab === 'skills' &&
                    teamSkills.map((sk) => {
                      const done = downloadedIds[sk.uid];
                      return (
                        <div key={sk.uid} className="pull-item-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <strong style={{ fontSize: 13 }}>{sk.name}</strong>
                              <span className="pill mono">{sk.code}</span>
                            </div>
                            <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>{sk.description || '团队 Markdown Skill 规范'}</div>
                          </div>
                          <button
                            type="button"
                            className={`btn btn-xs ${done ? '' : 'btn-ink'}`}
                            disabled={busyId === sk.uid}
                            onClick={() => downloadSkill(sk)}
                          >
                            {done ? <Check size={12} /> : <Download size={12} />}
                            {done ? '已下载' : '下载到本地'}
                          </button>
                        </div>
                      );
                    })}

                  {tab === 'mcp' &&
                    teamTools.map((tl) => {
                      const done = downloadedIds[tl.uid];
                      return (
                        <div key={tl.uid} className="pull-item-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className="pill is-cyan mono">{tl.method}</span>
                              <strong className="mono" style={{ fontSize: 12.5 }}>{tl.name}</strong>
                            </div>
                            <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                              {tl.description} · <span className="mono">{tl.urlTemplate}</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            className={`btn btn-xs ${done ? '' : 'btn-ink'}`}
                            disabled={busyId === tl.uid}
                            onClick={() => downloadMcp(tl)}
                          >
                            {done ? <Check size={12} /> : <Download size={12} />}
                            {done ? '已下载' : '下载到本地'}
                          </button>
                        </div>
                      );
                    })}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
