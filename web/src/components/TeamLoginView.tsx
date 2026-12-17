import React, { useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  Database,
  KeyRound,
  Loader2,
  LogIn,
  Server,
  ShieldCheck,
  UserPlus,
  Wifi,
} from 'lucide-react';
import { fetchAt } from '../api';
import type { AuthUser, TeamConnectionState } from '../types';

interface TeamLoginViewProps {
  initialServerUrl?: string;
  onLoggedIn: (conn: TeamConnectionState) => void;
  onBackPersonal: () => void;
}

interface HealthInfo {
  status: string;
  mode: string;
  dbDriver: string;
  onlineRunners?: number;
}

export function TeamLoginView({
  initialServerUrl = 'http://127.0.0.1:18421',
  onLoggedIn,
  onBackPersonal,
}: TeamLoginViewProps) {
  const [serverUrl, setServerUrl] = useState(initialServerUrl || 'http://127.0.0.1:18421');
  const [tab, setTab] = useState<'login' | 'register' | 'token'>('login');
  const [username, setUsername] = useState('admin');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rawToken, setRawToken] = useState('');

  const [checking, setChecking] = useState(false);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const normalizedUrl = serverUrl.trim().replace(/\/+$/, '');

  const handleCheckHealth = async () => {
    if (!normalizedUrl) return;
    setChecking(true);
    setErr(null);
    try {
      const h = await fetchAt<HealthInfo>(normalizedUrl, '', '/api/v1/health');
      setHealth(h);
    } catch (e) {
      setHealth(null);
      setErr(
        `无法连接到团队服务端 (${normalizedUrl})：${e instanceof Error ? e.message : '网络错误'}。请确认已启动 flowdeck-core --mode=server。`,
      );
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!normalizedUrl) {
      setErr('请先填写团队服务器地址');
      return;
    }
    setSubmitting(true);
    setErr(null);
    try {
      // Verify server health first
      const h = await fetchAt<HealthInfo>(normalizedUrl, '', '/api/v1/health');
      setHealth(h);

      if (tab === 'token') {
        const tok = rawToken.trim();
        if (!tok) throw new Error('请输入 Access Token');
        const user = await fetchAt<AuthUser>(normalizedUrl, tok, '/api/v1/auth/me');
        onLoggedIn({ serverUrl: normalizedUrl, token: tok, user });
        return;
      }

      if (tab === 'register') {
        if (!username.trim() || !password) throw new Error('请填写用户名和密码');
        const res = await fetchAt<{ token: string; user: AuthUser }>(
          normalizedUrl,
          '',
          '/api/v1/auth/register',
          {
            method: 'POST',
            body: JSON.stringify({
              username: username.trim(),
              displayName: displayName.trim() || username.trim(),
              email: email.trim(),
              password,
            }),
          },
        );
        onLoggedIn({ serverUrl: normalizedUrl, token: res.token, user: res.user });
        return;
      }

      if (!username.trim() || !password) throw new Error('请填写用户名和密码');
      const res = await fetchAt<{ token: string; user: AuthUser }>(
        normalizedUrl,
        '',
        '/api/v1/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            password,
          }),
        },
      );
      onLoggedIn({ serverUrl: normalizedUrl, token: res.token, user: res.user });
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : '登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  const serverBootCmd =
    'FLOWDECK_DB_DSN="root:<password>@tcp(127.0.0.1:3306)/flowdeck?charset=utf8mb4&parseTime=True&loc=Local" make dev-server-mysql';

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Cloud size={16} color="var(--violet)" />
          <h2 className="ws-title">连接团队协作空间</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            连接线上 MySQL 团队服务端，与本地个人空间完全隔离
          </span>
        </div>
        <div className="ws-topbar-right">
          <button type="button" className="btn btn-xs" onClick={onBackPersonal}>
            返回个人空间
          </button>
        </div>
      </div>

      <div className="page-scroll">
        <div className="team-login-shell">
          <div className="team-login-card">
            <div className="team-login-hero">
              <div className="team-login-icon">
                <Cloud size={22} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>登录 FlowDeck 团队空间</h3>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5, lineHeight: 1.55 }}>
                  使用团队云端 Bot、Runner 算力、MySQL 协作数据，并支持一键将团队 Skills / MCP / 流程模版下载到个人本地空间。
                </p>
              </div>
            </div>

            {err && <div className="alert-strip">{err}</div>}

            <form onSubmit={handleSubmit} className="team-login-form">
              <div className="form-field">
                <label>团队服务端地址（flowdeck-core --mode=server）</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input mono"
                    style={{ flex: 1 }}
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    placeholder="http://127.0.0.1:18421 或 https://flowdeck.company.com"
                  />
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={checking || !normalizedUrl}
                    onClick={() => void handleCheckHealth()}
                  >
                    {checking ? <Loader2 size={12} className="spin" /> : <Wifi size={12} />}
                    检测连通
                  </button>
                </div>
                {health && (
                  <div className="team-health-badge">
                    <CheckCircle2 size={13} color="var(--green)" />
                    <span>服务在线</span>
                    <span className="pill mono" style={{ fontSize: 10 }}>
                      <Server size={10} /> {health.mode}
                    </span>
                    <span className="pill mono is-green" style={{ fontSize: 10 }}>
                      <Database size={10} /> {(health.dbDriver || 'mysql').toUpperCase()}
                    </span>
                    <span className="muted" style={{ fontSize: 11 }}>
                      在线 Runner: {health.onlineRunners ?? 0}
                    </span>
                  </div>
                )}
              </div>

              <div className="usage-window-tabs" style={{ alignSelf: 'flex-start' }}>
                <button
                  type="button"
                  className={`usage-window-tab ${tab === 'login' ? 'active' : ''}`}
                  onClick={() => {
                    setTab('login');
                    setErr(null);
                  }}
                >
                  <LogIn size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                  账号密码登录
                </button>
                <button
                  type="button"
                  className={`usage-window-tab ${tab === 'register' ? 'active' : ''}`}
                  onClick={() => {
                    setTab('register');
                    setErr(null);
                  }}
                >
                  <UserPlus size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                  注册新成员
                </button>
                <button
                  type="button"
                  className={`usage-window-tab ${tab === 'token' ? 'active' : ''}`}
                  onClick={() => {
                    setTab('token');
                    setErr(null);
                  }}
                >
                  <KeyRound size={11} style={{ marginRight: 4, verticalAlign: -1 }} />
                  Token 登录
                </button>
              </div>

              {tab === 'token' ? (
                <div className="form-field">
                  <label>Personal Access Token</label>
                  <input
                    className="input mono"
                    type="password"
                    value={rawToken}
                    onChange={(e) => setRawToken(e.target.value)}
                    placeholder="fdt_..."
                    autoFocus
                  />
                </div>
              ) : (
                <>
                  <div className="form-field">
                    <label>用户名</label>
                    <input
                      className="input"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="例如 admin / developer"
                      autoFocus
                    />
                  </div>
                  {tab === 'register' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <div className="form-field">
                        <label>显示名称</label>
                        <input
                          className="input"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="如：张三"
                        />
                      </div>
                      <div className="form-field">
                        <label>邮箱（可选）</label>
                        <input
                          className="input"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@company.com"
                        />
                      </div>
                    </div>
                  )}
                  <div className="form-field">
                    <label>密码</label>
                    <input
                      className="input"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={tab === 'login' ? '输入登录密码（默认种子账号密码：admin123 / dev123）' : '设置登录密码（至少 4 位）'}
                    />
                  </div>
                </>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 4 }}>
                <span className="muted" style={{ fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <ShieldCheck size={13} color="var(--violet)" />
                  团队空间数据读写 MySQL，与本机 SQLite 彻底隔离
                </span>
                <button type="submit" className="btn btn-ink" disabled={submitting}>
                  {submitting ? <Loader2 size={13} className="spin" /> : <LogIn size={13} />}
                  <span>{tab === 'register' ? '注册并进入团队空间' : '登录团队空间'}</span>
                </button>
              </div>
            </form>
          </div>

          <div className="panel-box" style={{ marginTop: 12 }}>
            <div className="home-section-head">
              <strong style={{ fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Database size={13} color="var(--accent)" />
                如何启动连接 MySQL 8 的团队服务端？
              </strong>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  navigator.clipboard?.writeText(serverBootCmd).catch(() => {});
                  setCopiedCmd(true);
                  setTimeout(() => setCopiedCmd(false), 1800);
                }}
              >
                <Copy size={11} /> {copiedCmd ? '已复制命令' : '复制启动命令'}
              </button>
            </div>
            <pre className="team-cmd-pre">{serverBootCmd}</pre>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
              启动后将自动建全所需数据表并保留已有项目、Bots、Skills 与 MCP 配置；也可使用 <code>make dev-server</code> 零配置以 SQLite 启动。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
