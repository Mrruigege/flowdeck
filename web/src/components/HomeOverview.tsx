import React, { useMemo } from 'react';
import {
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  FolderGit2,
  GitBranch,
  MessageSquare,
  Plug,
  Plus,
  ShieldAlert,
  Sparkles,
  Terminal,
  Workflow,
} from 'lucide-react';
import type {
  BotAgent,
  LocalTool,
  MemoryItem,
  Project,
  Requirement,
  WorkflowRun,
  WorkflowTemplate,
} from '../types';

export type PersonalNavTab =
  | 'overview'
  | 'chat'
  | 'projects'
  | 'automations'
  | 'bots'
  | 'pipelines'
  | 'mcp'
  | 'skills'
  | 'memories';

interface HomeOverviewProps {
  projects: Project[];
  requirements: Requirement[];
  runs: WorkflowRun[];
  bots: BotAgent[];
  templates: WorkflowTemplate[];
  memories: MemoryItem[];
  tools: LocalTool[];
  onNavigate: (tab: PersonalNavTab) => void;
  onOpenProject: (projectUid: string, reqUid?: string) => void;
  onLaunchGroup: (projectUid?: string) => void;
  onAddProject: () => void;
}

export function HomeOverview({
  projects,
  requirements,
  runs,
  bots,
  templates,
  memories,
  tools,
  onNavigate,
  onOpenProject,
  onLaunchGroup,
  onAddProject,
}: HomeOverviewProps) {
  const waitingReqs = useMemo(
    () =>
      requirements.filter(
        (r) =>
          r.status === 'WAITING_REVIEW' ||
          runs.some((run) => run.requirementUid === r.uid && run.status === 'WAITING_APPROVAL'),
      ),
    [requirements, runs],
  );

  const recentReqs = useMemo(() => requirements.slice(0, 5), [requirements]);

  const reqCountByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of requirements) {
      if (r.projectUid) map.set(r.projectUid, (map.get(r.projectUid) || 0) + 1);
    }
    return map;
  }, [requirements]);

  const cliAgents = useMemo(() => tools.filter((t) => t.category === 'cli_agent'), [tools]);
  const readyCliAgents = useMemo(() => cliAgents.filter((t) => t.available), [cliAgents]);
  const acpAgentCount = useMemo(() => cliAgents.filter((t) => t.protocol === 'acp').length, [cliAgents]);
  const readyRuntimes = useMemo(
    () => tools.filter((t) => t.category !== 'cli_agent' && t.available),
    [tools],
  );

  return (
    <div className="page-shell">
      {/* Top Bar */}
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <h2 className="ws-title">个人概览</h2>
          <span className="muted" style={{ fontSize: 12 }}>本机私有 AI 多 Agent 研发工作台</span>
        </div>
        <div className="ws-topbar-right">
          <button type="button" className="btn btn-xs" onClick={onAddProject}>
            <FolderGit2 size={12} /> 添加本地项目
          </button>
          <button type="button" className="btn btn-ink btn-xs" onClick={() => onLaunchGroup(projects[0]?.uid)}>
            <Plus size={12} /> 发起需求群
          </button>
        </div>
      </div>

      <div className="page-scroll">
        {/* Local CLI Engine Readiness Strip */}
        <section className="local-engine-strip">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Terminal size={14} color="var(--accent)" />
            <strong style={{ fontSize: 12.5 }}>本机引擎检测</strong>
            <span className="muted" style={{ fontSize: 11.5 }}>
              已就绪 {readyCliAgents.length} / {cliAgents.length || 25} 款 Coding Agent（含 {acpAgentCount || 19} 款 ACP 协议引擎）
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {tools.length === 0 ? (
              <span className="muted" style={{ fontSize: 12 }}>检测中...</span>
            ) : (
              <>
                {readyCliAgents.map((t) => (
                  <span
                    key={t.id || t.command}
                    className="pill mono is-green"
                    title={`${t.name} (${t.path || t.command})${t.protocol === 'acp' ? ' · ACP 协议' : ''}`}
                  >
                    <span className="dot is-done" style={{ width: 6, height: 6 }} />
                    {t.command}
                    {t.protocol === 'acp' ? ' · ACP' : ''}
                  </span>
                ))}
                {readyRuntimes.map((t) => (
                  <span key={t.command} className="pill mono" title={t.path || t.command}>
                    <span className="dot is-done" style={{ width: 6, height: 6 }} />
                    {t.command}
                  </span>
                ))}
                {readyCliAgents.length === 0 && (
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    暂未检测到本机 CLI Agent，可安装 Claude / Codex / Gemini / OpenCode 等
                  </span>
                )}
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => onNavigate('bots')}
                  style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                >
                  查看全部 {cliAgents.length || 25} 款引擎 <ArrowRight size={11} />
                </button>
              </>
            )}
          </div>
        </section>

        {/* Core 4-Number Asset Strip */}
        <section className="home-cap-strip">
          <button type="button" className="home-cap-tile" onClick={() => onNavigate('projects')}>
            <FolderGit2 size={16} color="var(--accent)" />
            <div>
              <strong>{projects.length} 个项目</strong>
              <span>{requirements.length} 个需求群聊</span>
            </div>
          </button>
          <button type="button" className="home-cap-tile" onClick={() => onNavigate('bots')}>
            <Bot size={16} color="var(--violet)" />
            <div>
              <strong>{bots.length} 个 BOTS</strong>
              <span>25+ CLI / ACP / Ollama / API</span>
            </div>
          </button>
          <button type="button" className="home-cap-tile" onClick={() => onNavigate('pipelines')}>
            <Workflow size={16} color="var(--green)" />
            <div>
              <strong>{templates.length} 套流程模版</strong>
              <span>多节点接力与审批卡点</span>
            </div>
          </button>
          <button type="button" className="home-cap-tile" onClick={() => onNavigate('memories')}>
            <BookOpen size={16} color="var(--amber)" />
            <div>
              <strong>{memories.length} 条规范记忆</strong>
              <span>全局偏好与项目避坑</span>
            </div>
          </button>
        </section>

        {/* Actionable Focus: Pending Gates + Recent Requirement Rooms */}
        <div className="home-two-col">
          <section className="panel-box">
            <div className="home-section-head">
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <ShieldAlert size={14} color="var(--amber)" />
                待我处理的审批卡点
              </strong>
              <span className={`pill ${waitingReqs.length > 0 ? 'is-amber' : ''}`}>{waitingReqs.length}</span>
            </div>

            {waitingReqs.length === 0 ? (
              <div className="home-empty-inline">
                <CheckCircle2 size={15} color="var(--green)" />
                <span>暂无等待审阅 Diff 的卡点，你可以随时发起新的需求群。</span>
              </div>
            ) : (
              <div className="home-list">
                {waitingReqs.map((r) => (
                  <button
                    key={r.uid}
                    type="button"
                    className="home-list-item is-wait"
                    onClick={() => onOpenProject(r.projectUid || projects[0]?.uid || '', r.uid)}
                  >
                    <div style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="pill mono">{r.code}</span>
                      <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.title}
                      </strong>
                    </div>
                    <span className="muted" style={{ fontSize: 11.5, flexShrink: 0 }}>进群审阅 →</span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="panel-box">
            <div className="home-section-head">
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <MessageSquare size={14} color="var(--accent)" />
                最近活跃的需求群
              </strong>
              <button type="button" className="btn btn-xs" onClick={() => onLaunchGroup(projects[0]?.uid)}>
                <Plus size={11} /> 发起需求群
              </button>
            </div>

            {recentReqs.length === 0 ? (
              <div className="home-empty-inline">
                <Sparkles size={15} color="var(--accent)" />
                <span>还没有需求群。先在「我的项目」选一个本地仓库，拉群让多个 Bot 帮你干活。</span>
              </div>
            ) : (
              <div className="home-list">
                {recentReqs.map((r) => {
                  const proj = projects.find((p) => p.uid === r.projectUid);
                  return (
                    <button
                      key={r.uid}
                      type="button"
                      className="home-list-item"
                      onClick={() => onOpenProject(r.projectUid || projects[0]?.uid || '', r.uid)}
                    >
                      <div style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="pill mono">{r.code}</span>
                        <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.title}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {proj && <span className="muted" style={{ fontSize: 11 }}>{proj.name}</span>}
                        <span className="pill">{r.status}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Quick Projects Grid */}
        <section className="panel-box">
          <div className="home-section-head">
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <FolderGit2 size={14} /> 我的本地项目
            </strong>
            <button type="button" className="btn btn-xs" onClick={() => onNavigate('projects')}>
              全部项目 <ArrowRight size={11} />
            </button>
          </div>

          {projects.length === 0 ? (
            <div className="home-empty-inline">
              <FolderGit2 size={15} className="muted" />
              <span>尚未添加本地 Git 项目，点击右上角「添加本地项目」绑定一个代码目录即可开始。</span>
            </div>
          ) : (
            <div className="catalog-grid">
              {projects.slice(0, 6).map((p) => (
                <div key={p.uid} className="catalog-card" onClick={() => onOpenProject(p.uid)}>
                  <div className="catalog-card-top">
                    <div>
                      <strong style={{ fontSize: 13.5 }}>{p.name}</strong>
                      <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>{p.code}</div>
                    </div>
                    <span className="pill mono"><GitBranch size={10} /> {p.baseBranch}</span>
                  </div>
                  <p className="muted mono" style={{ margin: 0, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.repoPath || p.description || '点击进入项目工作区'}
                  </p>
                  <div className="catalog-card-foot">
                    <span className="muted" style={{ fontSize: 11.5 }}>{reqCountByProject.get(p.uid) || 0} 个需求群</span>
                    <button
                      type="button"
                      className="btn btn-ink btn-xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        onLaunchGroup(p.uid);
                      }}
                    >
                      <Plus size={11} /> 发起需求群
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Subtle 3-step Equipment Quick Links */}
        <section className="home-equip-bar">
          <span className="muted" style={{ fontSize: 11.5 }}>装备快捷入口：</span>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('mcp')}>
            <Plug size={11} /> MCP 中心
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('skills')}>
            <Sparkles size={11} /> SKILLS
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('bots')}>
            <Bot size={11} /> 给 Bot 挂装备
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('pipelines')}>
            <Workflow size={11} /> 编排流程模版
          </button>
        </section>
      </div>
    </div>
  );
}
