import React, { useEffect, useState } from 'react';
import { Activity, Cpu, Radio, RefreshCw } from 'lucide-react';
import { fetchAPI } from '../api';
import type { AnalyticsOverview, LocalTool, RunnerNode } from '../types';

interface AnalyticsViewProps {
  runners: RunnerNode[];
  tools: LocalTool[];
  embedded?: boolean;
}

export function AnalyticsView({ runners, tools, embedded = false }: AnalyticsViewProps) {
  const [data, setData] = useState<AnalyticsOverview | null>(null);

  const load = async () => {
    try {
      const ov = await fetchAPI<AnalyticsOverview>('/api/v1/analytics/overview');
      setData(ov);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
  }, []);

  const content = (
    <>
      {data && (
        <>
            <div className="kpi-grid">
              <div className="kpi-card">
                <span className="kpi-label">需求完成率</span>
                <span className="kpi-val">{data.completionRate.toFixed(0)}%</span>
                <span className="muted">
                  已完成 {data.doneRequirements} / 总计 {data.totalRequirements}（待审 {data.waitingReview}）
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">流水线运行次数</span>
                <span className="kpi-val">{data.totalRuns}</span>
                <span className="muted">
                  通过 {data.approvedRuns} · 失败 {data.failedRuns}
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">累计 AI Token / 估算成本</span>
                <span className="kpi-val">${data.estimatedCostUsd.toFixed(4)}</span>
                <span className="muted mono">
                  {data.totalPromptTokens.toLocaleString()}↑ / {data.totalCompletionTokens.toLocaleString()}↓
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">在线 Runner / MCP 成功率</span>
                <span className="kpi-val">{data.onlineRunners}</span>
                <span className="muted">
                  MCP 调用 {data.mcpSuccessCalls}/{data.mcpTotalCalls}
                </span>
              </div>
            </div>

            <div className="panel-box">
              <strong>机器人算力与成本明细</strong>
              {data.botStats.length === 0 ? (
                <div className="muted">暂无执行记录，启动一条流水线后即实时统计各机器人 Token、耗时与失败率。</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>机器人</th>
                      <th>执行器</th>
                      <th>调用次数</th>
                      <th>失败</th>
                      <th>平均耗时</th>
                      <th>Token (In/Out)</th>
                      <th>估算费用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.botStats.map((b) => (
                      <tr key={b.botName + b.executorKind}>
                        <td style={{ fontWeight: 600 }}>{b.botName}</td>
                        <td><span className="pill mono">{b.executorKind}</span></td>
                        <td className="mono">{b.calls}</td>
                        <td className="mono" style={{ color: b.failures > 0 ? 'var(--red)' : undefined }}>{b.failures}</td>
                        <td className="mono">{b.avgDurationMs}ms</td>
                        <td className="mono">{b.promptTokens}/{b.completionTokens}</td>
                        <td className="mono">${b.estimatedCostUsd.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="panel-box">
              <strong>阶段返工与耗时瓶颈分析</strong>
              {data.stageBottlenecks.length === 0 ? (
                <div className="muted">暂无阶段统计数据。</div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>阶段</th>
                      <th>执行总次</th>
                      <th>返工/重试次</th>
                      <th>失败/打回</th>
                      <th>平均耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.stageBottlenecks.map((s) => (
                      <tr key={s.nodeKey}>
                        <td>
                          <strong>{s.nodeName}</strong> <span className="mono muted">({s.nodeKey})</span>
                        </td>
                        <td className="mono">{s.executions}</td>
                        <td className="mono" style={{ color: s.retries > 0 ? 'var(--amber)' : undefined }}>{s.retries}</td>
                        <td className="mono" style={{ color: s.failures > 0 ? 'var(--red)' : undefined }}>{s.failures}</td>
                        <td className="mono">{s.avgDurationMs}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}

        <div className="panel-box">
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Radio size={14} /> 反向 WebSocket Runner 节点监控（{runners.length}）
          </strong>
          {runners.length === 0 ? (
            <div className="muted">
              当前无已注册远程 Runner。点击左下角「连接团队服务器」可自动注册本机 Sidecar 为个人 Local Runner，或在远程 Linux 执行 <code>flowdeck-core --mode=runner</code>。
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>节点名</th>
                  <th>状态</th>
                  <th>作用域</th>
                  <th>归属用户</th>
                  <th>路由标签</th>
                </tr>
              </thead>
              <tbody>
                {runners.map((r) => (
                  <tr key={r.uid}>
                    <td style={{ fontWeight: 600 }}>{r.name}</td>
                    <td>
                      <span className={`pill ${r.status === 'ONLINE' ? 'is-green' : r.status === 'BUSY' ? 'is-amber' : ''}`}>
                        {r.status}
                      </span>
                    </td>
                    <td><span className="pill">{r.scope}</span></td>
                    <td className="mono">{r.ownerUsername || '-'}</td>
                    <td className="mono">{r.tagsCsv}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="panel-box">
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Cpu size={14} /> 本机已探测执行环境（Local Capabilities）
          </strong>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {tools.map((t) => (
              <span key={t.command} className={`pill ${t.available ? 'is-green' : ''}`}>
                <span className={`dot ${t.available ? 'is-done' : ''}`} />
                {t.name}
              </span>
            ))}
          </div>
        </div>
      </>
  );

  if (embedded) {
    return content;
  }

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Activity size={15} />
          <h2 className="ws-title">交付效能 · AI 成本分析 · Runner 运行监控</h2>
        </div>
        <button type="button" className="btn btn-xs" onClick={load}>
          <RefreshCw size={11} /> 刷新指标
        </button>
      </div>
      <div className="page-scroll">{content}</div>
    </div>
  );
}
