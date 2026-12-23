import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  FolderGit2,
  Loader2,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { AutopilotJob, AutopilotRun, BotAgent, Project } from '../types';
import { confirmAction } from './ConfirmDialog';
import { BotAvatar } from './BotAvatar';

interface AutomationsViewProps {
  bots: BotAgent[];
  projects: Project[];
  onDataChanged?: () => void;
}

const CRON_PRESETS = [
  { label: '每天 09:00', expr: '0 9 * * *', desc: '每日早间巡检 / 晨报' },
  { label: '工作日 09:30', expr: '30 9 * * 1-5', desc: '周一至周五自动执行' },
  { label: '每小时整点', expr: '0 * * * *', desc: '高频健康检查 / 监控' },
  { label: '每周一 10:00', expr: '0 10 * * 1', desc: '周报 / 依赖升级检查' },
];

const RUNBOOK_TEMPLATES = [
  {
    label: '昨日提交与变更巡检',
    name: '每日代码变更巡检',
    cron: '0 9 * * 1-5',
    runbook: '请检查当前项目仓库最近 24 小时的 git log 和未提交改动，总结关键代码变更、潜在风险点，并给出今日优先关注建议。',
  },
  {
    label: '自动化测试与构建验证',
    name: '每日回归测试巡检',
    cron: '30 9 * * 1-5',
    runbook: '请在当前项目目录执行单元测试与静态检查（如 go test / npm test / tsc），汇总通过率、失败用例详情与修复建议。',
  },
  {
    label: '依赖与安全风险扫描',
    name: '每周依赖安全扫描',
    cron: '0 10 * * 1',
    runbook: '请扫描项目依赖清单（package.json / go.mod 等），识别过时版本、已知漏洞或高风险配置，输出结构化升级建议。',
  },
];

function fmtTime(iso?: string): string {
  if (!iso) return '从未执行';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function AutomationsView({ bots, projects, onDataChanged }: AutomationsViewProps) {
  const [jobs, setJobs] = useState<AutopilotJob[]>([]);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [runs, setRuns] = useState<AutopilotRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [triggeringUid, setTriggeringUid] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Create/Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<AutopilotJob | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [botUid, setBotUid] = useState('');
  const [projectUid, setProjectUid] = useState('');
  const [triggerType, setTriggerType] = useState<'CRON' | 'MANUAL' | 'WEBHOOK'>('CRON');
  const [cronExpr, setCronExpr] = useState('0 9 * * 1-5');
  const [runbook, setRunbook] = useState('');
  const [saving, setSaving] = useState(false);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3200);
  };

  const loadJobs = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchAPI<AutopilotJob[]>('/api/v1/autopilots');
      setJobs(list);
      setSelectedUid((prev) => {
        if (prev && list.some((j) => j.uid === prev)) return prev;
        return list[0]?.uid || null;
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载定时任务失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRuns = useCallback(async (jobUid: string) => {
    try {
      const list = await fetchAPI<AutopilotRun[]>(`/api/v1/autopilots/${jobUid}/runs`);
      setRuns(list);
    } catch {
      setRuns([]);
    }
  }, []);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    if (!selectedUid) {
      setRuns([]);
      return;
    }
    loadRuns(selectedUid);
  }, [selectedUid, loadRuns]);

  // Auto-poll while any run of the selected job is RUNNING
  useEffect(() => {
    if (!selectedUid) return;
    const hasRunning = runs.some((r) => r.status === 'RUNNING');
    if (!hasRunning) return;
    const timer = window.setInterval(() => {
      loadRuns(selectedUid);
      loadJobs();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [selectedUid, runs, loadRuns, loadJobs]);

  const botByUid = useMemo(() => {
    const m = new Map<string, BotAgent>();
    for (const b of bots) m.set(b.uid, b);
    return m;
  }, [bots]);

  const projByUid = useMemo(() => {
    const m = new Map<string, Project>();
    for (const p of projects) m.set(p.uid, p);
    return m;
  }, [projects]);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.uid === selectedUid) || null,
    [jobs, selectedUid],
  );

  const openCreate = () => {
    setEditingJob(null);
    setName('');
    setDescription('');
    setBotUid(bots[0]?.uid || '');
    setProjectUid(projects[0]?.uid || '');
    setTriggerType('CRON');
    setCronExpr('0 9 * * 1-5');
    setRunbook('');
    setErr(null);
    setModalOpen(true);
  };

  const openEdit = (job: AutopilotJob) => {
    setEditingJob(job);
    setName(job.name);
    setDescription(job.description || '');
    setBotUid(job.botUid || bots[0]?.uid || '');
    setProjectUid(job.projectUid || '');
    setTriggerType((job.triggerType as 'CRON' | 'MANUAL' | 'WEBHOOK') || 'CRON');
    setCronExpr(job.cronExpr || '0 9 * * 1-5');
    setRunbook(job.runbook);
    setErr(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !runbook.trim() || saving) return;
    setSaving(true);
    setErr(null);
    try {
      if (editingJob) {
        await fetchAPI(`/api/v1/autopilots/${editingJob.uid}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            description: description.trim(),
            botUid,
            projectUid,
            triggerType,
            cronExpr: triggerType === 'CRON' ? cronExpr.trim() : '',
            runbook: runbook.trim(),
            dryRun: false,
          }),
        });
        flash(`已更新定时任务「${name.trim()}」`);
      } else {
        const created = await fetchAPI<AutopilotJob>('/api/v1/autopilots', {
          method: 'POST',
          body: JSON.stringify({
            scope: 'PERSONAL',
            name: name.trim(),
            description: description.trim(),
            botUid,
            projectUid,
            triggerType,
            cronExpr: triggerType === 'CRON' ? cronExpr.trim() : '',
            runbook: runbook.trim(),
            dryRun: false,
          }),
        });
        setSelectedUid(created.uid);
        flash(`已创建定时任务「${name.trim()}」`);
      }
      setModalOpen(false);
      await loadJobs();
      onDataChanged?.();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '保存定时任务失败');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (job: AutopilotJob) => {
    try {
      await fetchAPI(`/api/v1/autopilots/${job.uid}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !job.enabled }),
      });
      await loadJobs();
      flash(job.enabled ? `已暂停「${job.name}」` : `已启用「${job.name}」`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '切换状态失败');
    }
  };

  const handleTrigger = async (job: AutopilotJob) => {
    setTriggeringUid(job.uid);
    try {
      await fetchAPI(`/api/v1/autopilots/${job.uid}/trigger`, {
        method: 'POST',
        body: JSON.stringify({ payload: '由桌面端手动触发执行' }),
      });
      setSelectedUid(job.uid);
      flash(`已触发执行「${job.name}」`);
      await loadJobs();
      await loadRuns(job.uid);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '触发执行失败');
    } finally {
      setTriggeringUid(null);
    }
  };

  const handleDelete = async (job: AutopilotJob) => {
    const ok = await confirmAction({
      title: '删除定时任务',
      message: `确认删除定时任务「${job.name}」及其执行记录？`,
      confirmLabel: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await fetchAPI(`/api/v1/autopilots/${job.uid}`, { method: 'DELETE' });
      await loadJobs();
      onDataChanged?.();
      flash(`已删除「${job.name}」`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '删除失败');
    }
  };

  const copyWebhook = (token?: string) => {
    if (!token) return;
    const url = `http://127.0.0.1:18420/api/v1/intake/autopilot/${token}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    flash('已复制本地 Webhook 触发地址');
  };

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Clock size={15} />
          <h2 className="ws-title">定时任务（{jobs.length}）</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            按 Cron 计划、Webhook 或手动触发本地 Bot 自动巡检项目与执行 Runbook
          </span>
        </div>
        <div className="ws-topbar-right">
          <button type="button" className="btn btn-xs" onClick={loadJobs} disabled={loading}>
            <RefreshCw size={12} /> 刷新
          </button>
          <button type="button" className="btn btn-ink btn-xs" onClick={openCreate}>
            <Plus size={12} /> 新建定时任务
          </button>
        </div>
      </div>

      {toast && <div className="toast-strip">{toast}</div>}
      {err && <div className="alert-strip">{err}</div>}

      <div className="auto-split">
        {/* Left Job List */}
        <aside className="auto-list-pane">
          {jobs.length === 0 ? (
            <div className="empty-state" style={{ padding: '40px 18px' }}>
              <Clock size={22} className="muted" />
              <strong>尚未配置自动化定时任务</strong>
              <span className="muted" style={{ fontSize: 12, textAlign: 'center' }}>
                可让 Bot 每天早上自动巡检昨日提交、运行测试或扫描依赖风险
              </span>
              <button type="button" className="btn btn-ink btn-xs" onClick={openCreate}>
                <Plus size={12} /> 创建第一个任务
              </button>
            </div>
          ) : (
            <div className="auto-job-list">
              {jobs.map((job) => {
                const bot = botByUid.get(job.botUid);
                const proj = job.projectUid ? projByUid.get(job.projectUid) : undefined;
                const active = job.uid === selectedUid;
                return (
                  <div
                    key={job.uid}
                    className={`auto-job-card ${active ? 'active' : ''} ${!job.enabled ? 'is-paused' : ''}`}
                    onClick={() => setSelectedUid(job.uid)}
                  >
                    <div className="auto-job-head">
                      <BotAvatar name={bot?.name || job.botName || 'Bot'} roleKey={bot?.roleKey} avatar={bot?.avatar} size={26} radius={7} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <strong className="auto-job-name">{job.name}</strong>
                        <div className="auto-job-sub">
                          <span className="mono">{job.triggerType === 'CRON' ? (job.cronExpr || 'CRON') : job.triggerType}</span>
                          {proj && <span>· {proj.name}</span>}
                        </div>
                      </div>
                      <span className={`pill ${job.enabled ? 'is-green' : ''}`} style={{ fontSize: 10 }}>
                        {job.enabled ? '启用中' : '已暂停'}
                      </span>
                    </div>
                    <div className="auto-job-foot">
                      <span className="muted" style={{ fontSize: 11 }}>
                        最近：{fmtTime(job.lastRunAt)}
                        {job.lastStatus ? ` (${job.lastStatus})` : ''}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }} onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={triggeringUid === job.uid}
                          onClick={() => handleTrigger(job)}
                          title="立即执行一次"
                        >
                          {triggeringUid === job.uid ? <Loader2 size={11} className="spin" /> : <Play size={11} />}
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => handleToggleEnabled(job)}
                          title={job.enabled ? '暂停调度' : '启用调度'}
                        >
                          <Power size={11} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right Detail & Run History */}
        <section className="auto-detail-pane">
          {!selectedJob ? (
            <div className="empty-state" style={{ margin: 'auto' }}>
              <Clock size={22} className="muted" />
              <span className="muted">选择左侧任务查看 Runbook 与历史执行报告</span>
            </div>
          ) : (
            <div className="page-scroll" style={{ padding: 18 }}>
              <div className="panel-box" style={{ marginBottom: 14 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 15 }}>{selectedJob.name}</strong>
                      <span className={`pill ${selectedJob.enabled ? 'is-green' : ''}`}>
                        {selectedJob.enabled ? '调度启用' : '已暂停'}
                      </span>
                      <span className="pill is-violet mono">
                        {selectedJob.triggerType === 'CRON' ? `Cron: ${selectedJob.cronExpr}` : selectedJob.triggerType}
                      </span>
                    </div>
                    {selectedJob.description && (
                      <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>{selectedJob.description}</p>
                    )}
                    <div className="muted" style={{ marginTop: 8, display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12 }}>
                      <span>执行 Bot：{botByUid.get(selectedJob.botUid)?.name || selectedJob.botName || selectedJob.botUid}</span>
                      {selectedJob.projectUid && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <FolderGit2 size={12} /> {projByUid.get(selectedJob.projectUid)?.name || selectedJob.projectUid}
                        </span>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-ink btn-xs"
                      disabled={triggeringUid === selectedJob.uid}
                      onClick={() => handleTrigger(selectedJob)}
                    >
                      {triggeringUid === selectedJob.uid ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
                      立即执行
                    </button>
                    {selectedJob.webhookToken && (
                      <button type="button" className="btn btn-xs" onClick={() => copyWebhook(selectedJob.webhookToken)}>
                        <Copy size={11} /> Webhook
                      </button>
                    )}
                    <button type="button" className="btn btn-xs" onClick={() => openEdit(selectedJob)}>
                      <Pencil size={11} /> 编辑
                    </button>
                    <button type="button" className="btn btn-xs btn-danger" onClick={() => handleDelete(selectedJob)}>
                      <Trash2 size={11} /> 删除
                    </button>
                  </div>
                </div>
                <pre className="auto-runbook-pre">{selectedJob.runbook}</pre>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>执行历史记录（{runs.length}）</strong>
                <button type="button" className="btn btn-xs" onClick={() => loadRuns(selectedJob.uid)}>
                  <RefreshCw size={11} /> 刷新记录
                </button>
              </div>

              {runs.length === 0 ? (
                <div className="panel-box muted" style={{ textAlign: 'center', padding: 24, fontSize: 12.5 }}>
                  暂无执行记录，点击上方「立即执行」即可实测一次。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {runs.map((r) => (
                    <article key={r.uid} className="panel-box">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          {r.status === 'RUNNING' ? (
                            <Loader2 size={13} className="spin" color="var(--accent)" />
                          ) : r.status === 'COMPLETED' ? (
                            <CheckCircle2 size={13} color="var(--green)" />
                          ) : (
                            <XCircle size={13} color="var(--red)" />
                          )}
                          <strong style={{ fontSize: 12.5 }}>{r.status}</strong>
                          <span className="pill" style={{ fontSize: 10 }}>{r.triggerSource}</span>
                          <span className="muted mono" style={{ fontSize: 11 }}>{fmtTime(r.startedAt)}</span>
                        </div>
                        <div className="muted mono" style={{ fontSize: 11 }}>
                          {r.durationMs > 0 ? `${(r.durationMs / 1000).toFixed(1)}s` : ''}
                          {r.promptTokens + r.completionTokens > 0 ? ` · ${r.promptTokens + r.completionTokens} tok` : ''}
                        </div>
                      </div>
                      {r.errorMessage && (
                        <div className="alert-strip" style={{ marginBottom: 8 }}>{r.errorMessage}</div>
                      )}
                      <pre className="auto-output-pre">
                        {r.outputSummary || (r.status === 'RUNNING' ? 'Bot 正在后台执行 Runbook，完成后自动刷新结果...' : '无文本输出')}
                      </pre>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {modalOpen && (
        <div className="modal-backdrop" onClick={() => setModalOpen(false)}>
          <div className="modal-sheet modal-sheet-lg" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-head">
              <strong>{editingJob ? `编辑定时任务：${editingJob.name}` : '新建定时任务'}</strong>
              <button type="button" className="icon-btn" onClick={() => setModalOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <form className="dialog-body" onSubmit={handleSave}>
              {!editingJob && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="muted" style={{ fontSize: 11.5 }}>常用模板：</span>
                  {RUNBOOK_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      className="btn btn-xs"
                      onClick={() => {
                        setName(tpl.name);
                        setCronExpr(tpl.cron);
                        setTriggerType('CRON');
                        setRunbook(tpl.runbook);
                      }}
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="field-row">
                <label className="field" style={{ flex: 1.2 }}>
                  <span>任务名称</span>
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：每日代码变更巡检" required />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span>执行 Bot</span>
                  <select className="select" value={botUid} onChange={(e) => setBotUid(e.target.value)}>
                    {bots.map((b) => (
                      <option key={b.uid} value={b.uid}>{b.name} ({b.provider || b.executorKind})</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="field-row">
                <label className="field">
                  <span>关联项目目录（可选）</span>
                  <select className="select" value={projectUid} onChange={(e) => setProjectUid(e.target.value)}>
                    <option value="">不关联特定项目</option>
                    {projects.map((p) => (
                      <option key={p.uid} value={p.uid}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>触发方式</span>
                  <select
                    className="select"
                    value={triggerType}
                    onChange={(e) => setTriggerType(e.target.value as 'CRON' | 'MANUAL' | 'WEBHOOK')}
                  >
                    <option value="CRON">Cron 定时计划</option>
                    <option value="MANUAL">仅手动触发</option>
                    <option value="WEBHOOK">Webhook 回调触发</option>
                  </select>
                </label>
              </div>

              {triggerType === 'CRON' && (
                <div className="field">
                  <span>Cron 表达式（分 时 日 月 周）</span>
                  <input
                    className="input mono"
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    placeholder="0 9 * * 1-5"
                    required
                  />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                    {CRON_PRESETS.map((p) => (
                      <button
                        key={p.expr}
                        type="button"
                        className={`btn btn-xs ${cronExpr === p.expr ? 'btn-ink' : ''}`}
                        onClick={() => setCronExpr(p.expr)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <label className="field">
                <span>执行指令 / Runbook（自动继承该 Bot 的 Skills、MCP 与规范记忆）</span>
                <textarea
                  className="textarea"
                  rows={5}
                  value={runbook}
                  onChange={(e) => setRunbook(e.target.value)}
                  placeholder="详细描述 Bot 每次被触发时需要完成的检查或开发步骤..."
                  required
                />
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                <button type="button" className="btn" onClick={() => setModalOpen(false)}>取消</button>
                <button type="submit" className="btn btn-ink" disabled={saving || !name.trim() || !runbook.trim()}>
                  {saving ? '保存中...' : editingJob ? '保存修改' : '创建任务'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
