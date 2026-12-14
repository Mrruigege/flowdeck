import React, { useEffect, useState } from 'react';
import { Clock, Play, Plus, Trash2, Webhook, Zap } from 'lucide-react';
import { fetchAPI } from '../api';
import type { AutopilotJob, AutopilotRun, BotAgent, Project } from '../types';

interface AutopilotsViewProps {
  bots: BotAgent[];
  projects: Project[];
  canWrite: boolean;
  onInboxChanged: () => void;
}

export function AutopilotsView({ bots, projects, canWrite, onInboxChanged }: AutopilotsViewProps) {
  const [jobs, setJobs] = useState<AutopilotJob[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [runs, setRuns] = useState<AutopilotRun[]>([]);
  const [name, setName] = useState('');
  const [runbook, setRunbook] = useState('');
  const [triggerType, setTriggerType] = useState<'CRON' | 'WEBHOOK' | 'MANUAL'>('CRON');
  const [cronExpr, setCronExpr] = useState('0 9 * * 1-5');
  const [botUid, setBotUid] = useState('');
  const [projectUid, setProjectUid] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [runningUid, setRunningUid] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadJobs = async () => {
    try {
      const list = await fetchAPI<AutopilotJob[]>('/api/v1/autopilots');
      setJobs(list);
      if (!selectedUid && list.length > 0) setSelectedUid(list[0].uid);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载自动化任务失败');
    }
  };

  const loadRuns = async (uid: string) => {
    try {
      const list = await fetchAPI<AutopilotRun[]>(`/api/v1/autopilots/${uid}/runs`);
      setRuns(list);
    } catch {
      setRuns([]);
    }
  };

  useEffect(() => {
    loadJobs();
  }, []);

  useEffect(() => {
    if (selectedUid) loadRuns(selectedUid);
  }, [selectedUid]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !runbook.trim()) return;
    setErr(null);
    try {
      const created = await fetchAPI<AutopilotJob>('/api/v1/autopilots', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          runbook: runbook.trim(),
          triggerType,
          cronExpr: triggerType === 'CRON' ? cronExpr.trim() : '',
          botUid: botUid || bots[0]?.uid || '',
          projectUid,
          dryRun: true,
        }),
      });
      setName('');
      setRunbook('');
      setShowCreate(false);
      await loadJobs();
      setSelectedUid(created.uid);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建任务失败');
    }
  };

  const handleTrigger = async (uid: string) => {
    setRunningUid(uid);
    setErr(null);
    try {
      await fetchAPI(`/api/v1/autopilots/${uid}/trigger`, { method: 'POST', body: '{}' });
      setTimeout(() => {
        loadJobs();
        if (selectedUid === uid) loadRuns(uid);
        onInboxChanged();
        setRunningUid(null);
      }, 900);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '触发任务失败');
      setRunningUid(null);
    }
  };

  const handleDelete = async (uid: string) => {
    await fetchAPI(`/api/v1/autopilots/${uid}`, { method: 'DELETE' });
    if (selectedUid === uid) setSelectedUid(null);
    await loadJobs();
  };

  const selectedJob = jobs.find((j) => j.uid === selectedUid) || null;

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Zap size={15} />
          <h2 className="ws-title">自动化巡检与 Runbook 调度（Autopilots: {jobs.length}）</h2>
        </div>
        {canWrite && (
          <button type="button" className="btn btn-ink" onClick={() => setShowCreate((v) => !v)}>
            <Plus size={12} /> {showCreate ? '收起表单' : '新建自动化任务'}
          </button>
        )}
      </div>

      {err && <div className="alert-strip">{err}</div>}

      <div className="page-scroll">
        {showCreate && canWrite && (
          <form className="panel-box" onSubmit={handleCreate}>
            <strong>新建 Cron / Webhook 自动化任务</strong>
            <div className="field-row">
              <label className="field">
                <span>任务名称</span>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：每日安全与依赖漏洞巡检" required />
              </label>
              <label className="field">
                <span>触发类型</span>
                <select className="select" value={triggerType} onChange={(e) => setTriggerType(e.target.value as typeof triggerType)}>
                  <option value="CRON">Cron 定时调度</option>
                  <option value="WEBHOOK">Webhook 事件触发</option>
                  <option value="MANUAL">仅手动触发</option>
                </select>
              </label>
              {triggerType === 'CRON' && (
                <label className="field">
                  <span>Cron 表达式（5 位）</span>
                  <input className="input mono" value={cronExpr} onChange={(e) => setCronExpr(e.target.value)} placeholder="30 9 * * 1-5" />
                </label>
              )}
            </div>
            <div className="field-row">
              <label className="field">
                <span>执行机器人</span>
                <select className="select" value={botUid} onChange={(e) => setBotUid(e.target.value)}>
                  {bots.map((b) => (
                    <option key={b.uid} value={b.uid}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>绑定项目</span>
                <select className="select" value={projectUid} onChange={(e) => setProjectUid(e.target.value)}>
                  <option value="">全局</option>
                  {projects.map((p) => (
                    <option key={p.uid} value={p.uid}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="field">
              <span>AI Runbook 执行剧本</span>
              <textarea className="textarea" rows={3} value={runbook} onChange={(e) => setRunbook(e.target.value)} placeholder="详细描述巡检步骤、检查维度和输出格式..." required />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="btn btn-ink">
                保存任务
              </button>
            </div>
          </form>
        )}

        <div className="panel-box">
          <table className="data-table">
            <thead>
              <tr>
                <th>任务</th>
                <th>触发方式</th>
                <th>执行机器人</th>
                <th>最近状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr
                  key={j.uid}
                  style={{
                    cursor: 'pointer',
                    background: selectedUid === j.uid ? 'var(--surface-active)' : undefined,
                  }}
                  onClick={() => setSelectedUid(j.uid)}
                >
                  <td>
                    <div style={{ fontWeight: 600 }}>{j.name}</div>
                    <div className="muted">{j.description || j.code}</div>
                  </td>
                  <td className="mono">
                    {j.triggerType === 'CRON' ? (
                      <span className="pill is-cyan">
                        <Clock size={10} /> {j.cronExpr}
                      </span>
                    ) : j.triggerType === 'WEBHOOK' ? (
                      <span className="pill is-violet">
                        <Webhook size={10} /> /api/v1/intake/autopilot/{j.webhookToken}
                      </span>
                    ) : (
                      <span className="pill">MANUAL</span>
                    )}
                  </td>
                  <td>{j.botName || '-'}</td>
                  <td>
                    <span
                      className={`pill ${
                        j.lastStatus === 'COMPLETED' ? 'is-green' : j.lastStatus === 'FAILED' ? 'is-red' : ''
                      }`}
                    >
                      {j.lastStatus || 'IDLE'}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {canWrite && (
                        <>
                          <button
                            type="button"
                            className="btn btn-ink btn-xs"
                            disabled={runningUid === j.uid}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleTrigger(j.uid);
                            }}
                          >
                            <Play size={11} /> {runningUid === j.uid ? '运行中...' : '立即运行'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDelete(j.uid);
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {selectedJob && (
          <div className="panel-box">
            <strong>执行历史 — {selectedJob.name}（自动沉淀回执至统一收件箱）</strong>
            <div className="muted">Runbook：{selectedJob.runbook}</div>
            {runs.length === 0 ? (
              <div className="empty-state" style={{ padding: 16 }}>
                暂无运行记录，点击上方「立即运行」体验一次巡检并将结果自动送达收件箱。
              </div>
            ) : (
              runs.map((r) => (
                <div key={r.uid} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                      <span className="mono">{r.uid}</span>
                      <span className={`pill ${r.status === 'COMPLETED' ? 'is-green' : r.status === 'FAILED' ? 'is-red' : 'is-blue'}`}>
                        {r.status}
                      </span>
                      <span className="pill">{r.triggerSource}</span>
                    </span>
                    <span className="mono muted">
                      {r.durationMs}ms · {r.promptTokens}↑/{r.completionTokens}↓ tok
                    </span>
                  </div>
                  <pre className="artifact-pre">{r.outputSummary || r.errorMessage || '(无输出)'}</pre>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
