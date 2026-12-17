import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Database,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Server,
  Shield,
  Users,
} from 'lucide-react';
import { fetchAPI } from '../api';
import type { AuthUser, RunnerNode } from '../types';

interface TeamAdminViewProps {
  serverUrl: string;
  dbDriver: string;
  currentUser: AuthUser;
  onLogout: () => void;
}

export function TeamAdminView({ serverUrl, dbDriver, currentUser, onLogout }: TeamAdminViewProps) {
  const isAdmin = currentUser.role === 'ADMIN';
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [runners, setRunners] = useState<RunnerNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [issuingTok, setIssuingTok] = useState(false);
  const [runnerToken, setRunnerToken] = useState<string>('');
  const [copiedCmd, setCopiedCmd] = useState(false);

  const flash = (m: string) => {
    setErr(null);
    setToast(m);
    window.setTimeout(() => setToast((cur) => (cur === m ? null : cur)), 3000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [uList, rList] = await Promise.all([
        fetchAPI<AuthUser[]>('/api/v1/users').catch(() => []),
        fetchAPI<RunnerNode[]>('/api/v1/runners').catch(() => []),
      ]);
      setUsers(uList);
      setRunners(rList);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载团队管理数据失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRoleChange = async (user: AuthUser, nextRole: string) => {
    try {
      const updated = await fetchAPI<AuthUser>(`/api/v1/users/${user.uid}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setUsers((prev) => prev.map((u) => (u.uid === updated.uid ? updated : u)));
      flash(`已将「${user.displayName || user.username}」角色更新为 ${nextRole}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '更新角色失败');
    }
  };

  const handleToggleActive = async (user: AuthUser) => {
    try {
      const updated = await fetchAPI<AuthUser>(`/api/v1/users/${user.uid}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !user.active }),
      });
      setUsers((prev) => prev.map((u) => (u.uid === updated.uid ? updated : u)));
      flash(updated.active ? `已启用账号 ${user.username}` : `已禁用账号 ${user.username}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '切换账号状态失败');
    }
  };

  const handleIssueRunnerToken = async () => {
    setIssuingTok(true);
    setErr(null);
    try {
      const res = await fetchAPI<{ token: string; label: string }>('/api/v1/auth/tokens', {
        method: 'POST',
        body: JSON.stringify({ label: 'cloud-runner', ttlDays: 90 }),
      });
      setRunnerToken(res.token);
      flash('已生成 90 天有效期 Runner 接入 Token');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '生成 Token 失败');
    } finally {
      setIssuingTok(false);
    }
  };

  const runnerCmd = runnerToken
    ? `flowdeck-core --mode=runner --server-url=${serverUrl} --token=${runnerToken} --runner-tags=cloud,linux`
    : '';

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Shield size={16} color="var(--violet)" />
          <h2 className="ws-title">团队管理</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            成员权限、云端 Runner 算力节点与服务端连接状态
          </span>
        </div>
        <div className="ws-topbar-right">
          <button type="button" className="btn btn-xs" onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />} 刷新
          </button>
          <button type="button" className="btn btn-xs btn-stop" onClick={onLogout}>
            <LogOut size={12} /> 退出团队登录
          </button>
        </div>
      </div>

      {err && <div className="alert-strip">{err}</div>}
      {toast && <div className="toast-strip">{toast}</div>}

      <div className="page-scroll">
        {/* Server Connection Info Strip */}
        <section className="panel-box">
          <div className="home-section-head">
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Server size={14} color="var(--violet)" />
              当前团队服务端
            </strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="pill is-green mono" style={{ fontSize: 10.5 }}>
                <Database size={10} /> {(dbDriver || 'mysql').toUpperCase()}
              </span>
              <span className="pill is-violet" style={{ fontSize: 10.5 }}>
                {currentUser.displayName || currentUser.username} · {currentUser.role}
              </span>
            </div>
          </div>
          <div className="muted mono" style={{ fontSize: 12 }}>
            服务端地址：{serverUrl}
          </div>
        </section>

        {/* Cloud Runner Nodes */}
        <section className="panel-box">
          <div className="home-section-head">
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Cpu size={14} color="var(--accent)" />
              云端 Runner 算力节点 ({runners.length})
            </strong>
            <button
              type="button"
              className="btn btn-ink btn-xs"
              disabled={issuingTok}
              onClick={() => void handleIssueRunnerToken()}
            >
              {issuingTok ? <Loader2 size={11} className="spin" /> : <KeyRound size={11} />}
              生成 Runner 接入命令
            </button>
          </div>

          {runnerCmd && (
            <div className="team-runner-token-box">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600 }}>在云端构建机/开发机执行以下命令即可挂载为团队算力：</span>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => {
                    navigator.clipboard?.writeText(runnerCmd).catch(() => {});
                    setCopiedCmd(true);
                    setTimeout(() => setCopiedCmd(false), 1800);
                  }}
                >
                  {copiedCmd ? <Check size={11} /> : <Copy size={11} />}
                  {copiedCmd ? '已复制' : '复制命令'}
                </button>
              </div>
              <pre className="team-cmd-pre" style={{ marginTop: 6 }}>{runnerCmd}</pre>
            </div>
          )}

          {runners.length === 0 ? (
            <div className="home-empty-inline">
              <Cpu size={14} className="muted" />
              <span>暂无已注册的云端 Runner 节点，点击右上角即可生成接入命令。</span>
            </div>
          ) : (
            <div className="usage-table-wrap">
              <table className="usage-table">
                <thead>
                  <tr>
                    <th>节点名称</th>
                    <th>状态</th>
                    <th>标签</th>
                    <th>环境</th>
                    <th className="num">最近心跳</th>
                  </tr>
                </thead>
                <tbody>
                  {runners.map((r) => (
                    <tr key={r.uid}>
                      <td>
                        <div className="usage-cell-main">{r.name}</div>
                        <div className="usage-cell-sub mono">{r.uid}</div>
                      </td>
                      <td>
                        <span
                          className={`pill ${r.status === 'ONLINE' ? 'is-green' : r.status === 'BUSY' ? 'is-amber' : ''}`}
                          style={{ fontSize: 10 }}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="mono">{r.tagsCsv || 'default'}</td>
                      <td className="mono muted">{r.osArch || '—'}</td>
                      <td className="num mono muted">
                        {r.lastHeartbeatAt ? new Date(r.lastHeartbeatAt).toLocaleString('zh-CN') : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Team Members & RBAC */}
        <section className="panel-box">
          <div className="home-section-head">
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Users size={14} color="var(--green)" />
              团队成员与角色权限 ({users.length})
            </strong>
            {!isAdmin && (
              <span className="muted" style={{ fontSize: 11 }}>
                仅 ADMIN 管理员可调整成员角色与启用状态
              </span>
            )}
          </div>

          <div className="usage-table-wrap">
            <table className="usage-table">
              <thead>
                <tr>
                  <th>成员</th>
                  <th>用户名</th>
                  <th>角色</th>
                  <th>状态</th>
                  {isAdmin && <th className="num">操作</th>}
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.uid}>
                    <td>
                      <div className="usage-cell-main">{u.displayName || u.username}</div>
                      {u.email && <div className="usage-cell-sub">{u.email}</div>}
                    </td>
                    <td className="mono">{u.username}</td>
                    <td>
                      {isAdmin ? (
                        <select
                          className="select"
                          style={{ height: 26, fontSize: 11.5, width: 130 }}
                          value={u.role}
                          onChange={(e) => void handleRoleChange(u, e.target.value)}
                        >
                          <option value="ADMIN">ADMIN (管理员)</option>
                          <option value="MAINTAINER">MAINTAINER (维护者)</option>
                          <option value="MEMBER">MEMBER (成员)</option>
                          <option value="VIEWER">VIEWER (访客)</option>
                        </select>
                      ) : (
                        <span className="pill mono" style={{ fontSize: 10.5 }}>{u.role}</span>
                      )}
                    </td>
                    <td>
                      <span className={`pill ${u.active ? 'is-green' : 'is-red'}`} style={{ fontSize: 10 }}>
                        {u.active ? '启用中' : '已禁用'}
                      </span>
                    </td>
                    {isAdmin && (
                      <td className="num">
                        {u.uid !== currentUser.uid ? (
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => void handleToggleActive(u)}
                          >
                            {u.active ? '禁用' : '启用'}
                          </button>
                        ) : (
                          <span className="muted" style={{ fontSize: 11 }}>当前登录</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
