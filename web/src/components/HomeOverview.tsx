import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  Bot,
  CheckCircle2,
  Clock,
  FolderGit2,
  GitBranch,
  MessageSquare,
  Plug,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Star,
  Terminal,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import type {
  AnalyticsOverview,
  BotAgent,
  ChatSession,
  LocalTool,
  MemoryItem,
  Project,
  Requirement,
  WorkflowRun,
  WorkflowTemplate,
} from '../types';
import { formatTokensCompact } from './UsageMonitorView';

export type PersonalNavTab =
  | 'overview'
  | 'chat'
  | 'projects'
  | 'automations'
  | 'usage'
  | 'bots'
  | 'pipelines'
  | 'mcp'
  | 'skills'
  | 'memories';

interface HomeOverviewProps {
  projects: Project[];
  requirements: Requirement[];
  runs: WorkflowRun[];
  chatSessions: ChatSession[];
  automationCount: number;
  analytics: AnalyticsOverview | null;
  bots: BotAgent[];
  templates: WorkflowTemplate[];
  memories: MemoryItem[];
  tools: LocalTool[];
  onNavigate: (tab: PersonalNavTab) => void;
  onOpenProject: (projectUid: string, reqUid?: string) => void;
  onOpenChatSession: (sessionUid: string) => void;
  onLaunchGroup: (projectUid?: string) => void;
  onAddProject: () => void;
  onOpenCmdK: () => void;
}

const PINNED_PROJECTS_KEY = 'flowdeck.pinnedProjects';
const MAX_OVERVIEW_PROJECTS = 5;
const MAX_OVERVIEW_RECENT = 4;

function loadPinnedProjects(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function formatCompactTime(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  } catch {
    return '';
  }
}

export function HomeOverview({
  projects,
  requirements,
  runs,
  chatSessions,
  automationCount,
  analytics,
  bots,
  templates,
  memories,
  tools,
  onNavigate,
  onOpenProject,
  onOpenChatSession,
  onLaunchGroup,
  onAddProject,
  onOpenCmdK,
}: HomeOverviewProps) {
  const [pinnedUids, setPinnedUids] = useState<string[]>(() => loadPinnedProjects());
  const [projFilterMode, setProjFilterMode] = useState<'active' | 'pinned'>('active');
  const [projQuery, setProjQuery] = useState('');
  const [activityTab, setActivityTab] = useState<'reqs' | 'chats'>('reqs');

  const scopedRequirements = requirements;

  const pinnedSet = useMemo(() => new Set(pinnedUids), [pinnedUids]);

  const togglePinProject = (uid: string) => {
    setPinnedUids((prev) => {
      const exists = prev.includes(uid);
      const next = exists ? prev.filter((x) => x !== uid) : [uid, ...prev];
      try {
        localStorage.setItem(PINNED_PROJECTS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const waitingReqs = useMemo(
    () =>
      scopedRequirements.filter(
        (r) =>
          r.status === 'WAITING_REVIEW' ||
          runs.some((run) => run.requirementUid === r.uid && run.status === 'WAITING_APPROVAL'),
      ),
    [scopedRequirements, runs],
  );

  const runningReqsCount = useMemo(
    () =>
      scopedRequirements.filter(
        (r) =>
          r.status === 'RUNNING' ||
          runs.some((run) => run.requirementUid === r.uid && run.status === 'RUNNING'),
      ).length,
    [scopedRequirements, runs],
  );

  const projectByUid = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.uid, p);
    return map;
  }, [projects]);

  const reqCountByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of requirements) {
      if (r.projectUid) map.set(r.projectUid, (map.get(r.projectUid) || 0) + 1);
    }
    return map;
  }, [requirements]);

  // Compute last activity timestamp per project across requirements, runs, and chat sessions
  const lastActiveByProject = useMemo(() => {
    const map = new Map<string, number>();
    const bump = (uid: string | undefined, iso?: string) => {
      if (!uid || !iso) return;
      const t = Date.parse(iso);
      if (Number.isNaN(t)) return;
      if ((map.get(uid) || 0) < t) map.set(uid, t);
    };
    const reqProjMap = new Map<string, string>();
    for (const r of requirements) {
      if (r.projectUid) {
        reqProjMap.set(r.uid, r.projectUid);
        bump(r.projectUid, r.createdAt);
      }
    }
    for (const rn of runs) {
      bump(reqProjMap.get(rn.requirementUid), rn.finishedAt || rn.startedAt);
    }
    for (const cs of chatSessions) {
      bump(cs.projectUid, cs.lastMessageAt || cs.createdAt);
    }
    for (const p of projects) {
      bump(p.uid, p.createdAt);
    }
    return map;
  }, [projects, requirements, runs, chatSessions]);

  // Scalable project ranking: pinned first -> recent activity -> requirement count
  const rankedProjects = useMemo(() => {
    const q = projQuery.trim().toLowerCase();
    const list = projects.filter((p) => {
      if (projFilterMode === 'pinned' && !pinnedSet.has(p.uid)) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.code || '').toLowerCase().includes(q) ||
        (p.repoPath || '').toLowerCase().includes(q) ||
        (p.baseBranch || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const aPin = pinnedSet.has(a.uid) ? 1 : 0;
      const bPin = pinnedSet.has(b.uid) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      const aTime = lastActiveByProject.get(a.uid) || 0;
      const bTime = lastActiveByProject.get(b.uid) || 0;
      if (aTime !== bTime) return bTime - aTime;
      return (reqCountByProject.get(b.uid) || 0) - (reqCountByProject.get(a.uid) || 0);
    });
  }, [projects, projFilterMode, projQuery, pinnedSet, lastActiveByProject, reqCountByProject]);

  const visibleProjects = useMemo(
    () => rankedProjects.slice(0, MAX_OVERVIEW_PROJECTS),
    [rankedProjects],
  );
  const pinnedTotal = useMemo(
    () => projects.filter((p) => pinnedSet.has(p.uid)).length,
    [projects, pinnedSet],
  );

  const recentReqs = useMemo(() => scopedRequirements.slice(0, MAX_OVERVIEW_RECENT), [scopedRequirements]);
  const recentChats = useMemo(() => chatSessions.slice(0, MAX_OVERVIEW_RECENT), [chatSessions]);

  const cliAgents = useMemo(() => tools.filter((t) => t.category === 'cli_agent'), [tools]);
  const readyCliAgents = useMemo(() => cliAgents.filter((t) => t.available), [cliAgents]);

  return (
    <div className="page-shell">
      {/* Top Bar */}
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <h2 className="ws-title">工作台概览</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            本机私有 AI 多 Agent 研发工作台
          </span>
        </div>
        <div className="ws-topbar-right">
          <button type="button" className="btn btn-xs" onClick={onOpenCmdK} title="全局快速搜索项目、需求或对话 (⌘K)">
            <Search size={12} /> 速搜 <kbd className="cmdk-kbd">⌘K</kbd>
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onOpenChatSession('__new__')}>
            <MessageSquare size={12} /> 新对话
          </button>
          <button type="button" className="btn btn-xs" onClick={onAddProject}>
            <FolderGit2 size={12} /> 添加项目
          </button>
          <button
            type="button"
            className="btn btn-ink btn-xs"
            onClick={() => onLaunchGroup(visibleProjects[0]?.uid || projects[0]?.uid)}
          >
            <Plus size={12} /> 发起需求群
          </button>
        </div>
      </div>

      <div className="page-scroll">
        {/* Layer 1: 4 High-Density Executive KPI Tiles */}
        <section className="home-kpi-grid">
          <button
            type="button"
            className={`home-kpi-card ${waitingReqs.length > 0 ? 'is-alert' : ''}`}
            onClick={() => {
              if (waitingReqs.length > 0) {
                const first = waitingReqs[0];
                onOpenProject(first.projectUid || projects[0]?.uid || '', first.uid);
              } else {
                onNavigate('projects');
              }
            }}
          >
            <div className="home-kpi-top">
              <span className="muted">待审批卡点</span>
              {waitingReqs.length > 0 ? (
                <ShieldAlert size={14} color="var(--amber)" />
              ) : (
                <CheckCircle2 size={14} color="var(--green)" />
              )}
            </div>
            <div className="home-kpi-val mono">{waitingReqs.length}</div>
            <div className="home-kpi-sub">
              {waitingReqs.length > 0
                ? `${waitingReqs[0].code} 等待审阅 Diff →`
                : runningReqsCount > 0
                  ? `${runningReqsCount} 个需求流水线运行中`
                  : '无阻塞卡点，状态平稳'}
            </div>
          </button>

          <button type="button" className="home-kpi-card" onClick={() => onNavigate('usage')}>
            <div className="home-kpi-top">
              <span className="muted">今日 Token 消耗</span>
              <Zap size={14} color="var(--accent)" />
            </div>
            <div className="home-kpi-val mono">{formatTokensCompact(analytics?.todayTokens)}</div>
            <div className="home-kpi-sub">
              今日 {analytics?.todayCalls ?? 0} 次 · 近7天 {formatTokensCompact(analytics?.totalTokens)} · 详情 →
            </div>
          </button>

          <button type="button" className="home-kpi-card" onClick={() => onNavigate('projects')}>
            <div className="home-kpi-top">
              <span className="muted">项目与协作</span>
              <FolderGit2 size={14} color="var(--violet)" />
            </div>
            <div className="home-kpi-val mono">
              {projects.length}
              <span className="home-kpi-unit">项目</span>
            </div>
            <div className="home-kpi-sub">
              {requirements.length} 个需求群 · {chatSessions.length} 个 Agent 对话
            </div>
          </button>

          <button
            type="button"
            className="home-kpi-card"
            onClick={() => onNavigate('bots')}
          >
            <div className="home-kpi-top">
              <span className="muted">本机 AI 引擎</span>
              <Terminal size={14} color="var(--green)" />
            </div>
            <div className="home-kpi-val mono">
              {readyCliAgents.length}
              <span className="home-kpi-unit">/ {cliAgents.length || 25} 就绪</span>
            </div>
            <div className="home-engine-chips">
              {readyCliAgents.length === 0 ? (
                <span className="muted" style={{ fontSize: 11 }}>点击查看全部 CLI / ACP 引擎</span>
              ) : (
                <>
                  {readyCliAgents.slice(0, 3).map((t) => (
                    <span key={t.id || t.command} className="home-mini-chip mono">
                      <span className="dot is-done" style={{ width: 5, height: 5 }} />
                      {t.command}
                    </span>
                  ))}
                  {readyCliAgents.length > 3 && (
                    <span className="home-mini-chip mono">+{readyCliAgents.length - 3}</span>
                  )}
                </>
              )}
            </div>
          </button>
        </section>

        {/* Layer 2: Balanced 2-Column Main Workbench */}
        <div className="home-main-grid">
          {/* Left: Scalable Active & Starred Projects List (Safe for 500+ projects) */}
          <section className="panel-box home-projects-panel">
            <div className="home-section-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <FolderGit2 size={14} color="var(--accent)" />
                  本地项目
                </strong>
                <div className="usage-window-tabs">
                  <button
                    type="button"
                    className={`usage-window-tab ${projFilterMode === 'active' ? 'active' : ''}`}
                    onClick={() => setProjFilterMode('active')}
                  >
                    最近活跃
                  </button>
                  <button
                    type="button"
                    className={`usage-window-tab ${projFilterMode === 'pinned' ? 'active' : ''}`}
                    onClick={() => setProjFilterMode('pinned')}
                  >
                    星标 ({pinnedTotal})
                  </button>
                </div>
              </div>
              <button type="button" className="btn btn-xs" onClick={() => onNavigate('projects')}>
                全部 {projects.length} 个 <ArrowRight size={11} />
              </button>
            </div>

            {projects.length > MAX_OVERVIEW_PROJECTS && (
              <div className="home-proj-search">
                <Search size={12} className="muted" />
                <input
                  value={projQuery}
                  onChange={(e) => setProjQuery(e.target.value)}
                  placeholder={`在 ${projects.length} 个项目中按名称、代号或路径快速筛选...`}
                />
                {projQuery && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 18, height: 18 }}
                    onClick={() => setProjQuery('')}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            )}

            {projects.length === 0 ? (
              <div className="home-empty-inline">
                <FolderGit2 size={15} className="muted" />
                <span>尚未添加本地 Git 项目，点击右上角「添加项目」绑定代码目录即可开始。</span>
              </div>
            ) : visibleProjects.length === 0 ? (
              <div className="home-empty-inline">
                <Search size={14} className="muted" />
                <span>
                  {projFilterMode === 'pinned' && !projQuery
                    ? '暂无星标项目。点击任意项目左侧星标即可固定到此处。'
                    : '没有匹配的项目，可清除搜索词或按 ⌘K 全局查找。'}
                </span>
              </div>
            ) : (
              <div className="home-proj-list">
                {visibleProjects.map((p) => {
                  const isPinned = pinnedSet.has(p.uid);
                  const reqCnt = reqCountByProject.get(p.uid) || 0;
                  return (
                    <div
                      key={p.uid}
                      className="home-proj-row"
                      onClick={() => onOpenProject(p.uid)}
                    >
                      <button
                        type="button"
                        className={`home-star-btn ${isPinned ? 'active' : ''}`}
                        title={isPinned ? '取消星标置顶' : '星标置顶到概览'}
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePinProject(p.uid);
                        }}
                      >
                        <Star size={13} fill={isPinned ? 'currentColor' : 'none'} />
                      </button>

                      <div className="home-proj-info">
                        <div className="home-proj-title-line">
                          <strong className="home-proj-name">{p.name}</strong>
                          <span className="home-proj-branch mono">
                            <GitBranch size={10} /> {p.baseBranch}
                          </span>
                          {reqCnt > 0 && (
                            <span className="pill" style={{ fontSize: 10, padding: '0 5px' }}>
                              {reqCnt} 需求
                            </span>
                          )}
                        </div>
                        <div className="home-proj-path mono" title={p.repoPath || p.description}>
                          {p.repoPath || p.description || p.code}
                        </div>
                      </div>

                      <div className="home-proj-actions">
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={(e) => {
                            e.stopPropagation();
                            onLaunchGroup(p.uid);
                          }}
                        >
                          <Plus size={11} /> 需求群
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="home-proj-foot">
              <span className="muted" style={{ fontSize: 11.5 }}>
                {rankedProjects.length > MAX_OVERVIEW_PROJECTS
                  ? `已展示最活跃的前 ${MAX_OVERVIEW_PROJECTS} / ${rankedProjects.length} 个项目`
                  : `共 ${projects.length} 个本地项目 · 点击星标可置顶常用仓库`}
              </span>
              {rankedProjects.length > MAX_OVERVIEW_PROJECTS ? (
                <button type="button" className="btn btn-xs" onClick={() => onNavigate('projects')}>
                  查看全部项目 <ArrowRight size={11} />
                </button>
              ) : (
                <button type="button" className="btn btn-xs" onClick={onAddProject}>
                  <Plus size={11} /> 添加项目
                </button>
              )}
            </div>
          </section>

          {/* Right: Pending Approval Gates (only when non-empty) + Compact Recent Activity */}
          <div className="home-right-stack">
            {waitingReqs.length > 0 && (
              <section className="panel-box home-gate-panel">
                <div className="home-section-head">
                  <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <ShieldAlert size={14} color="var(--amber)" />
                    待我处理的审批卡点
                  </strong>
                  <span className="pill is-amber">{waitingReqs.length}</span>
                </div>
                <div className="home-list">
                  {waitingReqs.slice(0, 3).map((r) => (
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
                      <span className="muted" style={{ fontSize: 11.5, flexShrink: 0 }}>审阅 →</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="panel-box home-activity-panel">
              <div className="home-section-head">
                <div className="usage-subtabs">
                  <button
                    type="button"
                    className={`usage-subtab ${activityTab === 'reqs' ? 'active' : ''}`}
                    onClick={() => setActivityTab('reqs')}
                  >
                    <Workflow size={12} /> 最近需求群 ({scopedRequirements.length})
                  </button>
                  <button
                    type="button"
                    className={`usage-subtab ${activityTab === 'chats' ? 'active' : ''}`}
                    onClick={() => setActivityTab('chats')}
                  >
                    <MessageSquare size={12} /> 最近对话 ({chatSessions.length})
                  </button>
                </div>
                {activityTab === 'reqs' ? (
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => onLaunchGroup(visibleProjects[0]?.uid || projects[0]?.uid)}
                  >
                    <Plus size={11} /> 发起
                  </button>
                ) : (
                  <button type="button" className="btn btn-xs" onClick={() => onOpenChatSession('__new__')}>
                    <Plus size={11} /> 新建
                  </button>
                )}
              </div>

              {activityTab === 'reqs' ? (
                recentReqs.length === 0 ? (
                  <div className="home-empty-inline">
                    <Sparkles size={14} color="var(--accent)" />
                    <span>还没有需求群。选一个本地项目，拉群让多个 Agent 接力开发。</span>
                  </div>
                ) : (
                  <div className="home-list">
                    {recentReqs.map((r) => {
                      const proj = r.projectUid ? projectByUid.get(r.projectUid) : null;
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
                )
              ) : recentChats.length === 0 ? (
                <div className="home-empty-inline">
                  <MessageSquare size={14} className="muted" />
                  <span>还没有持久 Agent 对话，点击右上角「新建」随时开聊。</span>
                </div>
              ) : (
                <div className="home-list">
                  {recentChats.map((cs) => (
                    <button
                      key={cs.uid}
                      type="button"
                      className="home-list-item is-chat"
                      onClick={() => onOpenChatSession(cs.uid)}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {cs.title}
                          </strong>
                          <span className="muted mono" style={{ fontSize: 10.5, flexShrink: 0 }}>
                            {formatCompactTime(cs.lastMessageAt || cs.createdAt)}
                          </span>
                        </div>
                        {cs.summary && (
                          <div className="home-chat-gist">{cs.summary}</div>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              <div className="home-proj-foot">
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {activityTab === 'reqs'
                    ? `展示最近 ${Math.min(recentReqs.length, MAX_OVERVIEW_RECENT)} / ${scopedRequirements.length} 个需求群`
                    : `展示最近 ${Math.min(recentChats.length, MAX_OVERVIEW_RECENT)} / ${chatSessions.length} 个对话`}
                </span>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => onNavigate(activityTab === 'reqs' ? 'projects' : 'chat')}
                >
                  查看全部 <ArrowRight size={11} />
                </button>
              </div>
            </section>
          </div>
        </div>

        {/* Layer 3: Compact Capabilities & Telemetry Quick Bar */}
        <section className="home-equip-bar">
          <span className="muted" style={{ fontSize: 11.5 }}>能力与配置：</span>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('bots')}>
            <Bot size={11} /> 我的 BOTS ({bots.length})
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('pipelines')}>
            <Workflow size={11} /> 流程模版 ({templates.length})
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('automations')}>
            <Clock size={11} /> 定时任务 ({automationCount})
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('usage')}>
            <BarChart3 size={11} /> 用量监控
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('mcp')}>
            <Plug size={11} /> MCP 中心
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('skills')}>
            <Sparkles size={11} /> SKILLS
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onNavigate('memories')}>
            <BookOpen size={11} /> 规范记忆 ({memories.length})
          </button>
        </section>
      </div>
    </div>
  );
}
