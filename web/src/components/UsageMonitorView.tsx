import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  DollarSign,
  FolderGit2,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  Timer,
  Users,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { AnalyticsOverview, DailyUsagePoint, PaginatedUsageCalls } from '../types';

export function formatTokensCompact(n?: number): string {
  const v = n || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(2)}K`;
  return String(v);
}

export function formatDurationMs(ms?: number): string {
  const v = ms || 0;
  if (v <= 0) return '—';
  if (v < 1000) return `${v}ms`;
  if (v < 60_000) return `${(v / 1000).toFixed(1)}s`;
  const m = Math.floor(v / 60_000);
  const s = Math.round((v % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function formatUSD(usd?: number): string {
  const v = usd || 0;
  if (v <= 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

function formatTraceTime(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

const WINDOW_OPTIONS: Array<{ days: number; label: string }> = [
  { days: 1, label: '今日' },
  { days: 7, label: '近 7 天' },
  { days: 30, label: '近 30 天' },
  { days: 0, label: '全部' },
];

const SOURCE_COLORS: Record<string, string> = {
  chat: 'var(--accent)',
  group_mention: 'var(--violet)',
  pipeline: 'var(--green)',
  autopilot: 'var(--amber)',
};

export function UsageMonitorView({ spaceMode = 'personal' }: { spaceMode?: 'personal' | 'team' }) {
  const isTeam = spaceMode === 'team';
  const [windowDays, setWindowDays] = useState<number>(7);
  const [data, setData] = useState<AnalyticsOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [err, setErr] = useState<string | null>(null);

  const [chartMetric, setChartMetric] = useState<'tokens' | 'calls'>('tokens');
  const [hoverDay, setHoverDay] = useState<DailyUsagePoint | null>(null);
  const [rankTab, setRankTab] = useState<'bots' | 'models' | 'stages'>('bots');
  const [rightTab, setRightTab] = useState<'projects' | 'members' | 'mcp'>(isTeam ? 'members' : 'projects');

  // Server-side paginated AI call traces (default 10 rows/page)
  const [traceSource, setTraceSource] = useState<string>('all');
  const [traceQuery, setTraceQuery] = useState<string>('');
  const [tracePage, setTracePage] = useState<number>(1);
  const [traceData, setTraceData] = useState<PaginatedUsageCalls | null>(null);
  const [traceLoading, setTraceLoading] = useState<boolean>(false);

  const loadOverview = useCallback(async (days: number) => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetchAPI<AnalyticsOverview>(`/api/v1/analytics/overview?days=${days}`);
      setData(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载用量监控数据失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTraces = useCallback(async (days: number, source: string, q: string, page: number) => {
    setTraceLoading(true);
    try {
      const params = new URLSearchParams({
        days: String(days),
        source,
        page: String(page),
        pageSize: '10',
      });
      if (q.trim()) params.set('q', q.trim());
      const res = await fetchAPI<PaginatedUsageCalls>(`/api/v1/analytics/calls?${params.toString()}`);
      setTraceData(res);
    } catch {
      // ignore transient trace fetch error
    } finally {
      setTraceLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview(windowDays);
  }, [windowDays, loadOverview]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadTraces(windowDays, traceSource, traceQuery, tracePage);
    }, traceQuery ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [windowDays, traceSource, traceQuery, tracePage, loadTraces]);

  const handleRefreshAll = () => {
    void loadOverview(windowDays);
    void loadTraces(windowDays, traceSource, traceQuery, tracePage);
  };

  const dailyPoints = data?.dailyUsage || [];
  const maxDailyVal = useMemo(() => {
    let m = 0;
    for (const d of dailyPoints) {
      const val = chartMetric === 'tokens' ? d.totalTokens : d.calls;
      if (val > m) m = val;
    }
    return m || 1;
  }, [dailyPoints, chartMetric]);

  const inputPct = useMemo(() => {
    if (!data || data.totalTokens <= 0) return 0;
    return Math.round((data.totalPromptTokens / data.totalTokens) * 100);
  }, [data]);

  const mcpSuccessPct = useMemo(() => {
    if (!data || data.mcpTotalCalls <= 0) return 100;
    return Math.round((data.mcpSuccessCalls / data.mcpTotalCalls) * 100);
  }, [data]);

  const traceItems = traceData?.items || [];
  const traceTotal = traceData?.total || 0;
  const traceTotalPages = traceData?.totalPages || 1;

  const maxProjectTokens = useMemo(() => {
    const list = data?.projectStats || [];
    return Math.max(1, ...list.map((p) => p.totalTokens));
  }, [data?.projectStats]);

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <BarChart3 size={16} color="var(--accent)" />
          <h2 className="ws-title">用量监控</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            Token 消耗、AI 调用耗时、成功率与 MCP 健康度实时观测
          </span>
        </div>
        <div className="ws-topbar-right">
          <div className="usage-window-tabs" role="tablist" aria-label="统计时间范围">
            {WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                className={`usage-window-tab ${windowDays === opt.days ? 'active' : ''}`}
                onClick={() => {
                  setWindowDays(opt.days);
                  setTracePage(1);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-xs" onClick={handleRefreshAll} disabled={loading}>
            {loading ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />} 刷新
          </button>
        </div>
      </div>

      {err && <div className="alert-strip">{err}</div>}

      <div className="page-scroll">
        {/* Top 5 KPI Cards */}
        <section className="usage-kpi-grid">
          <div className="usage-kpi-card">
            <div className="usage-kpi-head">
              <span className="muted">窗口总 Token</span>
              <Zap size={14} color="var(--accent)" />
            </div>
            <div className="usage-kpi-value mono">{formatTokensCompact(data?.totalTokens)}</div>
            <div className="usage-io-bar" title={`输入 ${inputPct}% · 输出 ${100 - inputPct}%`}>
              <span className="usage-io-in" style={{ width: `${data?.totalTokens ? inputPct : 0}%` }} />
            </div>
            <div className="usage-kpi-sub mono">
              <span>输入 {formatTokensCompact(data?.totalPromptTokens)}</span>
              <span>·</span>
              <span>输出 {formatTokensCompact(data?.totalCompletionTokens)}</span>
            </div>
          </div>

          <div className="usage-kpi-card">
            <div className="usage-kpi-head">
              <span className="muted">今日实时消耗</span>
              <Activity size={14} color="var(--green)" />
            </div>
            <div className="usage-kpi-value mono">{formatTokensCompact(data?.todayTokens)}</div>
            <div className="usage-kpi-sub">
              <span>今日调用 {data?.todayCalls ?? 0} 次</span>
              <span>·</span>
              <span className="mono">{formatUSD(data?.todayCostUsd)}</span>
            </div>
          </div>

          <div className="usage-kpi-card">
            <div className="usage-kpi-head">
              <span className="muted">AI 调用与成功率</span>
              <CheckCircle2 size={14} color={(data?.successRate ?? 100) >= 90 ? 'var(--green)' : 'var(--amber)'} />
            </div>
            <div className="usage-kpi-value mono">
              {data?.totalCalls ?? 0}
              <span className="usage-kpi-badge">
                {data && data.totalCalls > 0 ? `${data.successRate.toFixed(1)}%` : '—'}
              </span>
            </div>
            <div className="usage-kpi-sub">
              <span>失败 {data?.failedCalls ?? 0} 次</span>
              <span>·</span>
              <span>平均耗时 {formatDurationMs(data?.avgDurationMs)}</span>
            </div>
          </div>

          <div className="usage-kpi-card">
            <div className="usage-kpi-head">
              <span className="muted">等价参考成本</span>
              <DollarSign size={14} color="var(--violet)" />
            </div>
            <div className="usage-kpi-value mono">{formatUSD(data?.estimatedCostUsd)}</div>
            <div className="usage-kpi-sub" title="按主流模型 API 单价折算；本机 Ollama 计 $0，CLI 订阅仅供参考">
              <span>按模型单价折算 · Ollama 计 $0</span>
            </div>
          </div>

          <div className="usage-kpi-card">
            <div className="usage-kpi-head">
              <span className="muted">MCP 工具调用</span>
              <Plug size={14} color="var(--cyan)" />
            </div>
            <div className="usage-kpi-value mono">
              {data?.mcpTotalCalls ?? 0}
              <span className="usage-kpi-badge">
                {data && data.mcpTotalCalls > 0 ? `${mcpSuccessPct}%` : '—'}
              </span>
            </div>
            <div className="usage-kpi-sub">
              <span>成功 {data?.mcpSuccessCalls ?? 0} 次</span>
              <span>·</span>
              <span>均延 {formatDurationMs(data?.mcpAvgLatencyMs)}</span>
            </div>
          </div>
        </section>

        {/* Row 2: Daily Trend Bar Chart + Channel Breakdown */}
        <div className="usage-two-col">
          <section className="panel-box">
            <div className="home-section-head">
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <BarChart3 size={14} color="var(--accent)" />
                每日消耗趋势
              </strong>
              <div className="usage-window-tabs">
                <button
                  type="button"
                  className={`usage-window-tab ${chartMetric === 'tokens' ? 'active' : ''}`}
                  onClick={() => setChartMetric('tokens')}
                >
                  Tokens
                </button>
                <button
                  type="button"
                  className={`usage-window-tab ${chartMetric === 'calls' ? 'active' : ''}`}
                  onClick={() => setChartMetric('calls')}
                >
                  调用次数
                </button>
              </div>
            </div>

            <div className="usage-chart-wrap" onMouseLeave={() => setHoverDay(null)}>
              <div className="usage-chart-bars">
                {dailyPoints.map((pt) => {
                  const totalVal = chartMetric === 'tokens' ? pt.totalTokens : pt.calls;
                  const heightPct = totalVal > 0 ? Math.max(6, Math.round((totalVal / maxDailyVal) * 100)) : 2;
                  const inRatio =
                    chartMetric === 'tokens' && pt.totalTokens > 0
                      ? Math.round((pt.promptTokens / pt.totalTokens) * 100)
                      : 100;
                  const isActive = hoverDay?.date === pt.date;
                  return (
                    <div
                      key={pt.date}
                      className={`usage-chart-col ${isActive ? 'active' : ''}`}
                      onMouseEnter={() => setHoverDay(pt)}
                      title={`${pt.date}\n总 Token: ${pt.totalTokens.toLocaleString()} (输入 ${pt.promptTokens.toLocaleString()} / 输出 ${pt.completionTokens.toLocaleString()})\n调用: ${pt.calls} 次 · 估算 ${formatUSD(pt.estimatedCostUsd)}`}
                    >
                      <div className="usage-chart-bar-track">
                        <div
                          className={`usage-chart-bar-stack ${totalVal === 0 ? 'is-empty' : ''}`}
                          style={{ height: `${heightPct}%` }}
                        >
                          {chartMetric === 'tokens' && pt.totalTokens > 0 ? (
                            <>
                              <span
                                className="usage-bar-out"
                                style={{ height: `${Math.max(0, 100 - inRatio)}%` }}
                              />
                              <span className="usage-bar-in" style={{ height: `${inRatio}%` }} />
                            </>
                          ) : (
                            <span className="usage-bar-in" style={{ height: '100%' }} />
                          )}
                        </div>
                      </div>
                      <span className="usage-chart-label mono">{pt.label}</span>
                    </div>
                  );
                })}
              </div>
              <div className="usage-chart-foot">
                {chartMetric === 'tokens' ? (
                  <div className="usage-chart-legend">
                    <span>
                      <i className="usage-legend-dot is-in" /> 输入
                    </span>
                    <span>
                      <i className="usage-legend-dot is-out" /> 输出
                    </span>
                  </div>
                ) : (
                  <div className="usage-chart-legend">
                    <span>
                      <i className="usage-legend-dot is-in" /> 调用次数
                    </span>
                  </div>
                )}
                <div className="usage-chart-inspector mono">
                  {hoverDay
                    ? `${hoverDay.date} · ${formatTokensCompact(hoverDay.totalTokens)} tok (入 ${formatTokensCompact(hoverDay.promptTokens)} / 出 ${formatTokensCompact(hoverDay.completionTokens)}) · ${hoverDay.calls} 次`
                    : '悬停柱状图查看当日精确明细'}
                </div>
              </div>
            </div>
          </section>

          <section className="panel-box">
            <div className="home-section-head">
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Cpu size={14} color="var(--violet)" />
                使用场景分布
              </strong>
              <span className="muted" style={{ fontSize: 11 }}>按 Token 占比</span>
            </div>

            <div className="usage-source-list">
              {(data?.sourceBreakdown || []).map((src) => {
                const pct = data && data.totalTokens > 0 ? Math.round((src.totalTokens / data.totalTokens) * 100) : 0;
                const color = SOURCE_COLORS[src.source] || 'var(--accent)';
                return (
                  <div key={src.source} className="usage-source-row">
                    <div className="usage-source-top">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                        <span className="usage-source-dot" style={{ background: color }} />
                        {src.label}
                      </span>
                      <span className="mono" style={{ fontSize: 11.5 }}>
                        <strong>{formatTokensCompact(src.totalTokens)}</strong>
                        <span className="muted"> · {src.calls} 次 ({pct}%)</span>
                      </span>
                    </div>
                    <div className="usage-progress-track">
                      <div className="usage-progress-fill" style={{ width: `${pct}%`, background: color }} />
                    </div>
                    <div className="usage-source-meta muted mono">
                      <span>入 {formatTokensCompact(src.promptTokens)} / 出 {formatTokensCompact(src.completionTokens)}</span>
                      <span>{formatUSD(src.estimatedCostUsd)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* Row 3: Bot/Model/Stage Rankings + Project & MCP Breakdown */}
        <div className="usage-two-col is-equal">
          <section className="panel-box">
            <div className="home-section-head">
              <div className="usage-subtabs">
                <button
                  type="button"
                  className={`usage-subtab ${rankTab === 'bots' ? 'active' : ''}`}
                  onClick={() => setRankTab('bots')}
                >
                  <Bot size={12} /> 按 Bot 排行
                </button>
                <button
                  type="button"
                  className={`usage-subtab ${rankTab === 'models' ? 'active' : ''}`}
                  onClick={() => setRankTab('models')}
                >
                  <Cpu size={12} /> 按引擎与模型
                </button>
                <button
                  type="button"
                  className={`usage-subtab ${rankTab === 'stages' ? 'active' : ''}`}
                  onClick={() => setRankTab('stages')}
                >
                  <Workflow size={12} /> 阶段耗时
                </button>
              </div>
            </div>

            {rankTab === 'bots' && (
              (data?.botStats || []).length === 0 ? (
                <div className="home-empty-inline">
                  <Bot size={14} className="muted" />
                  <span>当前时间窗口内暂无 Bot 调用记录</span>
                </div>
              ) : (
                <div className="usage-table-wrap">
                  <table className="usage-table">
                    <thead>
                      <tr>
                        <th>Bot / 引擎</th>
                        <th className="num">调用</th>
                        <th className="num">输入 / 输出 Token</th>
                        <th className="num">均耗时</th>
                        <th className="num">参考成本</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.botStats || []).slice(0, 10).map((b, idx) => (
                        <tr key={`${b.botUid || b.botName}-${idx}`}>
                          <td>
                            <div className="usage-cell-main">{b.botName}</div>
                            <div className="usage-cell-sub mono">
                              {b.provider || b.executorKind || 'local'}
                              {b.model ? ` · ${b.model}` : ''}
                            </div>
                          </td>
                          <td className="num mono">
                            {b.calls}
                            {b.failures > 0 && <span className="usage-fail-tag"> ({b.failures}败)</span>}
                          </td>
                          <td className="num mono">
                            <strong>{formatTokensCompact(b.totalTokens)}</strong>
                            <div className="usage-cell-sub">
                              {formatTokensCompact(b.promptTokens)} / {formatTokensCompact(b.completionTokens)}
                            </div>
                          </td>
                          <td className="num mono">{formatDurationMs(b.avgDurationMs)}</td>
                          <td className="num mono">{formatUSD(b.estimatedCostUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {rankTab === 'models' && (
              (data?.modelStats || []).length === 0 ? (
                <div className="home-empty-inline">
                  <Cpu size={14} className="muted" />
                  <span>当前时间窗口内暂无模型消耗数据</span>
                </div>
              ) : (
                <div className="usage-table-wrap">
                  <table className="usage-table">
                    <thead>
                      <tr>
                        <th>引擎 / Provider</th>
                        <th>实际模型</th>
                        <th className="num">调用</th>
                        <th className="num">总 Token</th>
                        <th className="num">均耗时</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.modelStats || []).slice(0, 10).map((m, idx) => (
                        <tr key={`${m.provider}-${m.model}-${idx}`}>
                          <td>
                            <span className="pill mono" style={{ fontSize: 10.5 }}>
                              {m.provider || 'local'}
                            </span>
                          </td>
                          <td>
                            <div
                              className={`usage-cell-main ${m.modelResolved === false ? 'muted' : 'mono'}`}
                              title={m.modelResolved === false ? '该历史调用未指定或未上报底层模型，新版本执行会自动读取 CLI 实际模型' : m.model}
                            >
                              {m.model}
                            </div>
                          </td>
                          <td className="num mono">{m.calls}</td>
                          <td className="num mono">
                            <strong>{formatTokensCompact(m.totalTokens)}</strong>
                            <div className="usage-cell-sub">
                              {formatTokensCompact(m.promptTokens)} / {formatTokensCompact(m.completionTokens)}
                            </div>
                          </td>
                          <td className="num mono">{formatDurationMs(m.avgDurationMs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {rankTab === 'stages' && (
              (data?.stageBottlenecks || []).length === 0 ? (
                <div className="home-empty-inline">
                  <Timer size={14} className="muted" />
                  <span>当前时间窗口内暂无流水线阶段执行数据</span>
                </div>
              ) : (
                <div className="usage-table-wrap">
                  <table className="usage-table">
                    <thead>
                      <tr>
                        <th>流水线阶段</th>
                        <th className="num">执行次数</th>
                        <th className="num">重试 / 失败</th>
                        <th className="num">平均耗时</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.stageBottlenecks || []).slice(0, 10).map((s) => (
                        <tr key={s.nodeKey}>
                          <td>
                            <div className="usage-cell-main">{s.nodeName}</div>
                            <div className="usage-cell-sub mono">{s.nodeKey}</div>
                          </td>
                          <td className="num mono">{s.executions}</td>
                          <td className="num mono">
                            {s.retries} / {s.failures}
                          </td>
                          <td className="num mono">{formatDurationMs(s.avgDurationMs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </section>

          <section className="panel-box">
            <div className="home-section-head">
              <div className="usage-subtabs">
                {isTeam && (
                  <button
                    type="button"
                    className={`usage-subtab ${rightTab === 'members' ? 'active' : ''}`}
                    onClick={() => setRightTab('members')}
                  >
                    <Users size={12} /> 按成员统计
                  </button>
                )}
                <button
                  type="button"
                  className={`usage-subtab ${rightTab === 'projects' ? 'active' : ''}`}
                  onClick={() => setRightTab('projects')}
                >
                  <FolderGit2 size={12} /> 按项目消耗 Top 10
                </button>
                <button
                  type="button"
                  className={`usage-subtab ${rightTab === 'mcp' ? 'active' : ''}`}
                  onClick={() => setRightTab('mcp')}
                >
                  <Plug size={12} /> MCP 工具健康度
                </button>
              </div>
            </div>

            {rightTab === 'members' && (
              (data?.memberStats || []).length === 0 ? (
                <div className="home-empty-inline">
                  <Users size={14} className="muted" />
                  <span>当前时间窗口内暂无成员统计数据</span>
                </div>
              ) : (
                <div className="usage-table-wrap">
                  <table className="usage-table">
                    <thead>
                      <tr>
                        <th>成员</th>
                        <th className="num">负责需求 (完成)</th>
                        <th className="num">AI 调用</th>
                        <th className="num">总 Token</th>
                        <th className="num">参考成本</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.memberStats || []).map((m) => (
                        <tr key={m.userUid}>
                          <td>
                            <div className="usage-cell-main">{m.displayName || m.username}</div>
                            <div className="usage-cell-sub mono">
                              {m.userUid === '_unassigned' ? '未指派' : `@${m.username}${m.role ? ` · ${m.role}` : ''}`}
                            </div>
                          </td>
                          <td className="num mono">
                            {m.assignedReqs}
                            <span className="muted"> ({m.doneReqs})</span>
                          </td>
                          <td className="num mono">{m.calls}</td>
                          <td className="num mono">{formatTokensCompact(m.totalTokens)}</td>
                          <td className="num mono">{formatUSD(m.estimatedCostUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {rightTab === 'projects' && (
              (data?.projectStats || []).length === 0 ? (
                <div className="home-empty-inline">
                  <FolderGit2 size={14} className="muted" />
                  <span>当前时间窗口内暂无项目消耗记录</span>
                </div>
              ) : (
                <div className="usage-project-bars">
                  {(data?.projectStats || []).slice(0, 10).map((p) => {
                    const widthPct = Math.max(4, Math.round((p.totalTokens / maxProjectTokens) * 100));
                    return (
                      <div key={p.projectUid} className="usage-proj-row">
                        <div className="usage-source-top">
                          <span className="usage-proj-name" title={p.projectName}>
                            {p.projectName}
                          </span>
                          <span className="mono" style={{ fontSize: 11.5, flexShrink: 0 }}>
                            <strong>{formatTokensCompact(p.totalTokens)}</strong>
                            <span className="muted"> · {p.calls} 次 · {formatUSD(p.estimatedCostUsd)}</span>
                          </span>
                        </div>
                        <div className="usage-progress-track">
                          <div className="usage-progress-fill" style={{ width: `${widthPct}%`, background: 'var(--accent)' }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            )}

            {rightTab === 'mcp' && (
              (data?.mcpTopTools || []).length === 0 ? (
                <div className="home-empty-inline">
                  <Plug size={14} className="muted" />
                  <span>当前时间窗口内暂无 MCP 工具调用记录</span>
                </div>
              ) : (
                <div className="usage-table-wrap">
                  <table className="usage-table">
                    <thead>
                      <tr>
                        <th>MCP 工具名</th>
                        <th className="num">调用</th>
                        <th className="num">成功率</th>
                        <th className="num">平均延迟</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.mcpTopTools || []).map((t) => {
                        const rate = t.calls > 0 ? Math.round((t.successCalls / t.calls) * 100) : 100;
                        return (
                          <tr key={t.toolName}>
                            <td className="mono">{t.toolName}</td>
                            <td className="num mono">{t.calls}</td>
                            <td className="num mono">
                              <span className={`pill ${rate >= 90 ? 'is-green' : 'is-amber'}`} style={{ fontSize: 10 }}>
                                {rate}%
                              </span>
                            </td>
                            <td className="num mono">{formatDurationMs(t.avgLatencyMs)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </section>
        </div>

        {/* Row 4: Server-Side Paginated AI Calls Trace Table (10 rows per page) */}
        <section className="panel-box">
          <div className="home-section-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Clock size={14} className="muted" />
                AI 调用明细
              </strong>
              <span className="pill mono" style={{ fontSize: 10.5 }}>
                共 {traceTotal} 条
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="usage-trace-search">
                <Search size={12} className="muted" />
                <input
                  value={traceQuery}
                  onChange={(e) => {
                    setTraceQuery(e.target.value);
                    setTracePage(1);
                  }}
                  placeholder="搜 Bot / 模型 / 项目..."
                />
                {traceQuery && (
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 16, height: 16 }}
                    onClick={() => {
                      setTraceQuery('');
                      setTracePage(1);
                    }}
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
              <div className="usage-window-tabs">
                {[
                  { key: 'all', label: '全部' },
                  { key: 'chat', label: 'Agent 对话' },
                  { key: 'group_mention', label: '需求群' },
                  { key: 'pipeline', label: '流水线' },
                  { key: 'autopilot', label: '定时任务' },
                ].map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    className={`usage-window-tab ${traceSource === t.key ? 'active' : ''}`}
                    onClick={() => {
                      setTraceSource(t.key);
                      setTracePage(1);
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {traceLoading && traceItems.length === 0 ? (
            <div className="home-empty-inline">
              <Loader2 size={14} className="spin muted" />
              <span>加载调用明细中...</span>
            </div>
          ) : traceItems.length === 0 ? (
            <div className="home-empty-inline">
              <Activity size={14} className="muted" />
              <span>暂无符合条件的调用记录，发起一次 Agent 对话或需求流水线后这里将按页展示明细。</span>
            </div>
          ) : (
            <>
              <div className="usage-table-wrap">
                <table className="usage-table">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>场景</th>
                      <th>Bot / 引擎与模型</th>
                      <th>关联项目 / 会话</th>
                      <th className="num">输入 / 输出</th>
                      <th className="num">耗时</th>
                      <th className="num">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {traceItems.map((rec) => {
                      const isFail = rec.status === 'FAILED' || rec.status === 'REJECTED' || rec.status === 'ERROR';
                      return (
                        <tr key={`${rec.source}-${rec.id}`}>
                          <td className="mono muted" style={{ whiteSpace: 'nowrap' }}>
                            {formatTraceTime(rec.createdAt)}
                          </td>
                          <td>
                            <span className="pill" style={{ fontSize: 10 }}>
                              {rec.sourceLabel}
                            </span>
                          </td>
                          <td>
                            <div className="usage-cell-main">{rec.botName}</div>
                            <div className="usage-cell-sub mono">
                              {rec.provider ? `${rec.provider} · ` : ''}
                              {rec.model || 'CLI 默认模型'}
                            </div>
                          </td>
                          <td>
                            <div className="usage-cell-main" title={rec.contextTitle || rec.projectName}>
                              {rec.contextTitle || '—'}
                            </div>
                            {rec.projectName && <div className="usage-cell-sub">{rec.projectName}</div>}
                          </td>
                          <td className="num mono">
                            <strong>{formatTokensCompact(rec.totalTokens)}</strong>
                            <div className="usage-cell-sub">
                              {formatTokensCompact(rec.promptTokens)} / {formatTokensCompact(rec.completionTokens)}
                            </div>
                          </td>
                          <td className="num mono">{formatDurationMs(rec.durationMs)}</td>
                          <td className="num">
                            <span className={`pill ${isFail ? 'is-red' : 'is-green'}`} style={{ fontSize: 10 }}>
                              {isFail ? '失败' : '完成'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="usage-pager">
                <span className="muted" style={{ fontSize: 11.5 }}>
                  第 <strong className="mono">{tracePage}</strong> / <span className="mono">{traceTotalPages}</span> 页 · 每页 10 条 · 共 <span className="mono">{traceTotal}</span> 条
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={tracePage <= 1 || traceLoading}
                    onClick={() => setTracePage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft size={12} /> 上一页
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={tracePage >= traceTotalPages || traceLoading}
                    onClick={() => setTracePage((p) => Math.min(traceTotalPages, p + 1))}
                  >
                    下一页 <ChevronRight size={12} />
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
