import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Building2,
  CheckCircle2,
  Clock,
  Cloud,
  Database,
  Download,
  FolderGit2,
  GitBranch,
  Laptop,
  MessageSquare,
  Plus,
  ShieldAlert,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react';
import type { BotAgent, Project, Requirement, WorkflowRun, WorkflowTemplate } from '../types';

export type WorkspaceMode = 'personal' | 'team';

interface HomeOverviewProps {
  workspaceMode: WorkspaceMode;
  dbDriver: string;
  coreMode: string;
  remoteConnected: boolean;
  remoteServerUrl?: string;
  projects: Project[];
  requirements: Requirement[];
  runs: WorkflowRun[];
  templates: WorkflowTemplate[];
  bots: BotAgent[];
  onOpenRequirement: (reqUid: string) => void;
  onLaunchGroup: (projectUid?: string) => void;
  onOpenLocalWorktree: () => void;
  onOpenPipelines: () => void;
  onOpenCapabilities: (subTab?: 'bots' | 'skills' | 'mcp' | 'memories') => void;
  onManageProjects: () => void;
  onConnectTeam: () => void;
  onPullFromTeam?: () => void;
}

export function HomeOverview({
  workspaceMode,
  dbDriver,
  coreMode,
  remoteConnected,
  remoteServerUrl,
  projects,
  requirements,
  runs,
  templates,
  bots,
  onOpenRequirement,
  onLaunchGroup,
  onOpenLocalWorktree,
  onOpenPipelines,
  onOpenCapabilities,
  onManageProjects,
  onConnectTeam,
  onPullFromTeam,
}: HomeOverviewProps) {
  const [guideDismissed, setGuideDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('flowdeck.homeGuideHidden') === '1';
    } catch {
      return false;
    }
  });

  const dismissGuide = () => {
    setGuideDismissed(true);
    try {
      localStorage.setItem('flowdeck.homeGuideHidden', '1');
    } catch {
      // ignore
    }
  };

  const waitingReqs = useMemo(
    () =>
      requirements.filter(
        (r) =>
          r.status === 'WAITING_REVIEW' ||
          runs.some((run) => run.requirementUid === r.uid && run.status === 'WAITING_APPROVAL'),
      ),
    [requirements, runs],
  );

  const runningReqs = useMemo(
    () =>
      requirements.filter(
        (r) =>
          r.status === 'RUNNING' ||
          runs.some((run) => run.requirementUid === r.uid && run.status === 'RUNNING'),
      ),
    [requirements, runs],
  );

  const recentReqs = useMemo(() => requirements.slice(0, 6), [requirements]);

  const projectReqCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of requirements) {
      if (r.projectUid) map.set(r.projectUid, (map.get(r.projectUid) || 0) + 1);
    }
    return map;
  }, [requirements]);

  const isTeam = workspaceMode === 'team';

  return (
    <div className="page-shell">
      {/* Clean Workspace Banner */}
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          {isTeam ? <Building2 size={16} /> : <Laptop size={16} />}
          <h2 className="ws-title">
            {isTeam ? '团队协作空间 · 概览' : '个人本地空间 · 概览'}
          </h2>
          <span className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : ''}`}>
            <Database size={10} /> {dbDriver}
          </span>
          {isTeam && remoteServerUrl && (
            <span className="muted mono" style={{ fontSize: 11 }}>{remoteServerUrl}</span>
          )}
        </div>
        <div className="ws-topbar-right">
          {!isTeam && onPullFromTeam && (
            <button type="button" className="btn btn-xs" onClick={onPullFromTeam}>
              <Download size={12} /> 从团队下载模板 / Bot / MCP
            </button>
          )}
          {!isTeam && coreMode !== 'server' && (
            <button type="button" className="btn btn-xs" onClick={onOpenLocalWorktree}>
              <Laptop size={12} /> 打开本地 Worktree
            </button>
          )}
          <button type="button" className="btn btn-ink btn-xs" onClick={() => onLaunchGroup(projects[0]?.uid)}>
            <Plus size={12} /> 拉群发起需求
          </button>
        </div>
      </div>

      <div className="page-scroll">
        {/* Hero: Clear 1-sentence value prop + 4-step mental model */}
        <section className="home-hero">
          <div className="home-hero-top">
            <div>
              <div className="home-space-eyebrow">
                {isTeam
                  ? 'TEAM WORKSPACE · 团队共享项目、需求群聊与能力资产'
                  : 'PERSONAL SPACE · 本机私有隔离工作台，离线可用、密钥不上传'}
              </div>
              <h1 className="home-hero-title">
                {isTeam
                  ? '把团队项目交给多 Agent 协同群，按标准链路自动推进与卡点审阅'
                  : '在本机隔离 Worktree 与个人需求群中，自由组合本地与云端 AI 机器人'}
              </h1>
            </div>
            {!isTeam && !remoteConnected && coreMode !== 'server' && (
              <button type="button" className="btn" onClick={onConnectTeam}>
                <Cloud size={14} /> 连接团队 MySQL 空间
              </button>
            )}
          </div>

          {!guideDismissed && (
            <div className="home-flow-strip">
              <div className="home-flow-head">
                <span className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>
                  这些模块怎么配合？4 步看懂 FlowDeck
                </span>
                <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} onClick={dismissGuide} title="收起引导">
                  <X size={12} />
                </button>
              </div>
              <div className="home-flow-steps">
                <button type="button" className="home-step-card" onClick={onManageProjects}>
                  <span className="home-step-num">1</span>
                  <div className="home-step-text">
                    <strong>准备项目 (Projects)</strong>
                    <span>绑定 Git 仓库与项目规范，作为需求与代码的容器</span>
                  </div>
                </button>
                <ArrowRight size={14} className="home-step-arrow" />
                <button type="button" className="home-step-card" onClick={() => onOpenCapabilities('bots')}>
                  <span className="home-step-num">2</span>
                  <div className="home-step-text">
                    <strong>给机器人配装备 ({bots.length})</strong>
                    <span>为机器人挂载 Skills 规范、MCP 工具与避坑记忆</span>
                  </div>
                </button>
                <ArrowRight size={14} className="home-step-arrow" />
                <button type="button" className="home-step-card" onClick={onOpenPipelines}>
                  <span className="home-step-num">3</span>
                  <div className="home-step-text">
                    <strong>编排协作流程 ({templates.length})</strong>
                    <span>串联各节点机器人（云端/本地任选）与审批卡点</span>
                  </div>
                </button>
                <ArrowRight size={14} className="home-step-arrow" />
                <button type="button" className="home-step-card" onClick={() => onLaunchGroup(projects[0]?.uid)}>
                  <span className="home-step-num">4</span>
                  <div className="home-step-text">
                    <strong>拉群接力与卡点交付</strong>
                    <span>群内自动接力 + @机器人插话 + 审批 Diff / 终端接管</span>
                  </div>
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Actionable Focus: Pending Approval Gates & Active Requirement Rooms */}
        <div className="home-two-col">
          {/* Left: Pending Approvals & Running */}
          <section className="panel-box">
            <div className="home-section-head">
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <ShieldAlert size={14} color="var(--amber)" />
                需要你关注的卡点与进展
              </strong>
              <span className="pill is-amber">{waitingReqs.length} 待审批</span>
            </div>

            {waitingReqs.length === 0 && runningReqs.length === 0 ? (
              <div className="home-empty-inline">
                <CheckCircle2 size={16} color="var(--green)" />
                <span>当前没有阻塞的审批卡点或运行中任务，一切清爽。</span>
              </div>
            ) : (
              <div className="home-list">
                {waitingReqs.map((r) => (
                  <button
                    key={r.uid}
                    type="button"
                    className="home-list-item is-wait"
                    onClick={() => onOpenRequirement(r.uid)}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="pill mono">{r.code}</span>
                        <span className="pill is-amber">待卡点审批</span>
                        <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.title}
                        </strong>
                      </div>
                    </div>
                    <span className="muted" style={{ fontSize: 11.5, flexShrink: 0 }}>进群审批 →</span>
                  </button>
                ))}
                {runningReqs
                  .filter((r) => !waitingReqs.some((w) => w.uid === r.uid))
                  .map((r) => (
                    <button
                      key={r.uid}
                      type="button"
                      className="home-list-item"
                      onClick={() => onOpenRequirement(r.uid)}
                    >
                      <div style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="pill mono">{r.code}</span>
                        <span className="pill is-cyan">执行中</span>
                        <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.title}
                        </strong>
                      </div>
                      <span className="muted" style={{ fontSize: 11.5, flexShrink: 0 }}>查看群聊 →</span>
                    </button>
                  ))}
              </div>
            )}
          </section>

          {/* Right: Recent Requirement Group Rooms */}
          <section className="panel-box">
            <div className="home-section-head">
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <MessageSquare size={14} color="var(--accent)" />
                最近活跃的需求群聊 ({requirements.length})
              </strong>
              <button type="button" className="btn btn-xs" onClick={() => onLaunchGroup(projects[0]?.uid)}>
                <Plus size={11} /> 发起需求群
              </button>
            </div>

            {recentReqs.length === 0 ? (
              <div className="home-empty-inline">
                <Sparkles size={15} color="var(--accent)" />
                <span>当前空间还没有需求群聊，点击右上角「发起需求群」体验多 Agent 协作。</span>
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
                      onClick={() => onOpenRequirement(r.uid)}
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

        {/* Projects Grid in Current Space */}
        <section className="panel-box">
          <div className="home-section-head">
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <FolderGit2 size={14} />
              {isTeam ? '团队项目空间 (Projects)' : '我的本地项目 (Projects)'} ({projects.length})
            </strong>
            <button type="button" className="btn btn-xs" onClick={onManageProjects}>
              管理项目与仓库
            </button>
          </div>

          {projects.length === 0 ? (
            <div className="home-empty-inline">
              <FolderGit2 size={15} className="muted" />
              <span>暂无项目。点击「管理项目与仓库」创建一个 Project，或直接「打开本地 Worktree」开始写代码。</span>
            </div>
          ) : (
            <div className="catalog-grid">
              {projects.map((p) => {
                const count = projectReqCount.get(p.uid) || 0;
                const repoCount = p.repositories?.length || (p.repoPath ? 1 : 0);
                return (
                  <div key={p.uid} className="catalog-card">
                    <div className="catalog-card-top">
                      <div>
                        <strong style={{ fontSize: 13.5 }}>{p.name}</strong>
                        <div className="muted mono" style={{ fontSize: 11, marginTop: 2 }}>{p.code}</div>
                      </div>
                      <span className="pill mono">
                        <GitBranch size={10} /> {p.baseBranch}
                      </span>
                    </div>
                    <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.5 }}>
                      {p.description || p.repoPath || '已配置项目代码与规范上下文'}
                    </p>
                    <div className="catalog-card-foot">
                      <span className="muted" style={{ fontSize: 11.5 }}>
                        <Clock size={11} style={{ verticalAlign: '-1px' }} /> {repoCount} 仓库 · {count} 需求群
                      </span>
                      <button
                        type="button"
                        className="btn btn-ink btn-xs"
                        onClick={() => onLaunchGroup(p.uid)}
                      >
                        <Plus size={11} /> 发起需求群
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Compact Capability Summary Strip */}
        <section className="home-cap-strip">
          <button type="button" className="home-cap-tile" onClick={() => onOpenCapabilities('bots')}>
            <Bot size={15} color="var(--violet)" />
            <div>
              <strong>{bots.length} 个机器人</strong>
              <span>云端 API 与本机 CLI 混合池</span>
            </div>
          </button>
          <button type="button" className="home-cap-tile" onClick={() => onOpenCapabilities('skills')}>
            <Sparkles size={15} color="var(--cyan)" />
            <div>
              <strong>Skills 技能库</strong>
              <span>给机器人挂载专业研发规范</span>
            </div>
          </button>
          <button type="button" className="home-cap-tile" onClick={() => onOpenCapabilities('mcp')}>
            <Cloud size={15} color="var(--amber)" />
            <div>
              <strong>MCP 能力网关</strong>
              <span>Jenkins / OpenAPI 零代码接入</span>
            </div>
          </button>
          <button type="button" className="home-cap-tile" onClick={onOpenPipelines}>
            <Workflow size={15} color="var(--green)" />
            <div>
              <strong>{templates.length} 条流程模板</strong>
              <span>可视化编排阶段、节点机器人与卡点</span>
            </div>
          </button>
        </section>
      </div>
    </div>
  );
}
