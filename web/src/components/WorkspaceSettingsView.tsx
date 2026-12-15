import React, { useEffect, useState } from 'react';
import {
  Activity,
  Cloud,
  Database,
  Lock,
  LogOut,
  Package,
  Radio,
  Settings,
  Terminal,
  Users,
  Zap,
} from 'lucide-react';
import { fetchAPI, type RemoteProfile } from '../api';
import type {
  BotAgent,
  LocalTool,
  MemoryItem,
  Project,
  RemoteBridgeStatus,
  RunnerNode,
  UserProfile,
} from '../types';
import { AnalyticsView } from './AnalyticsView';
import { AutopilotsView } from './AutopilotsView';
import type { WorkspaceMode } from './HomeOverview';
import { MarketplaceView } from './MarketplaceView';

type SettingsTab = 'general' | 'autopilots' | 'packs_channels' | 'members_analytics';

interface WorkspaceSettingsViewProps {
  workspaceMode: WorkspaceMode;
  coreMode: string;
  dbDriver: string;
  currentUser: UserProfile | null;
  remoteProfile: RemoteProfile | null;
  bridgeStatus: RemoteBridgeStatus;
  projects: Project[];
  bots: BotAgent[];
  memories: MemoryItem[];
  runners: RunnerNode[];
  tools: LocalTool[];
  onOpenTeamConnect: () => void;
  onDisconnectTeam: () => void;
  onRefreshGlobal: () => void;
  onRefreshInbox: () => void;
}

export function WorkspaceSettingsView({
  workspaceMode,
  coreMode,
  dbDriver,
  currentUser,
  remoteProfile,
  bridgeStatus,
  projects,
  bots,
  memories,
  runners,
  tools,
  onOpenTeamConnect,
  onDisconnectTeam,
  onRefreshGlobal,
  onRefreshInbox,
}: WorkspaceSettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [roleMsg, setRoleMsg] = useState<string | null>(null);
  const [roleErr, setRoleErr] = useState<string | null>(null);

  const isTeam = workspaceMode === 'team';
  const role = currentUser?.role || 'ADMIN';
  const isAdmin = role === 'ADMIN';
  const isMaintainer = role === 'ADMIN' || role === 'MAINTAINER';

  const loadUsers = async () => {
    try {
      const list = await fetchAPI<UserProfile[]>('/api/v1/users');
      setUsers(list);
    } catch {
      setUsers([]);
    }
  };

  useEffect(() => {
    if (!isTeam && tab !== 'general') {
      setTab('general');
    }
  }, [isTeam, tab]);

  useEffect(() => {
    if (tab === 'members_analytics' && isTeam) {
      loadUsers();
    }
  }, [tab, isTeam]);

  const handleChangeRole = async (userUid: string, nextRole: string) => {
    setRoleErr(null);
    setRoleMsg(null);
    try {
      await fetchAPI(`/api/v1/users/${userUid}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      setRoleMsg('成员角色已更新');
      await loadUsers();
    } catch (e) {
      setRoleErr(e instanceof Error ? e.message : '更新角色失败');
    }
  };

  return (
    <div className="hub-shell">
      <div className="hub-header">
        <div className="hub-tabs">
          <button
            type="button"
            className={`hub-tab ${tab === 'general' ? 'active' : ''}`}
            onClick={() => setTab('general')}
          >
            <Settings size={14} /> 空间与连接
          </button>
          {isTeam && (
            <>
              <button
                type="button"
                className={`hub-tab ${tab === 'autopilots' ? 'active' : ''}`}
                onClick={() => setTab('autopilots')}
              >
                <Zap size={14} /> 定时巡检 (Autopilot)
                {!isMaintainer && <Lock size={11} className="muted" />}
              </button>
              <button
                type="button"
                className={`hub-tab ${tab === 'packs_channels' ? 'active' : ''}`}
                onClick={() => setTab('packs_channels')}
              >
                <Package size={14} /> 通知渠道与 Pack 分发
                {!isMaintainer && <Lock size={11} className="muted" />}
              </button>
              <button
                type="button"
                className={`hub-tab ${tab === 'members_analytics' ? 'active' : ''}`}
                onClick={() => setTab('members_analytics')}
              >
                <Activity size={14} /> 成员权限与效能监控
                {!isMaintainer && <Lock size={11} className="muted" />}
              </button>
            </>
          )}
        </div>
        <span className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : ''}`}>
          <Database size={10} /> {isTeam ? '团队空间' : '个人空间'} · {dbDriver}
        </span>
      </div>

      <div className="hub-body">
        {tab === 'general' && (
          <div className="page-scroll">
            {/* Storage & Team Server Connection */}
            <section className="panel-box">
              <div className="home-section-head">
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Cloud size={14} /> 团队服务端连接与存储引擎
                </strong>
                <span className={`pill mono ${dbDriver === 'mysql' ? 'is-green' : ''}`}>
                  <Database size={10} /> 当前存储：{dbDriver.toUpperCase()} ({coreMode})
                </span>
              </div>

              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                FlowDeck 将 <strong>个人本地空间（SQLite）</strong> 与 <strong>团队协作空间（MySQL）</strong> 彻底隔离：
                在个人空间中所有配置、本地 Worktree 与实验需求仅存于本机；连接团队服务端后，可在左上角随时一键切换进入团队 MySQL 空间协作。
              </div>

              <div className="settings-conn-bar">
                <div>
                  {remoteProfile ? (
                    <>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        已连接团队服务端：<span className="mono">{remoteProfile.serverUrl}</span>
                      </div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        当前账号：{remoteProfile.username} ({remoteProfile.role}) · Local Runner：{bridgeStatus.connected ? '在线' : '未连接'}
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>尚未连接远程团队 MySQL 服务端</div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        启动 <code className="mono">make dev-server-mysql</code> 后，点击右侧按钮登录即可开启团队空间。
                      </div>
                    </>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn btn-ink btn-xs" onClick={onOpenTeamConnect}>
                    <Cloud size={12} /> {remoteProfile ? '切换团队服务器 / 账号' : '连接团队 MySQL 服务端'}
                  </button>
                  {remoteProfile && coreMode !== 'server' && (
                    <button type="button" className="btn btn-xs" onClick={onDisconnectTeam}>
                      <LogOut size={12} /> 断开连接
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Local CLI & Runner Capabilities */}
            <section className="panel-box">
              <div className="home-section-head">
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Terminal size={14} /> 本机 AI CLI 工具与 Local Runner 状态
                </strong>
                {bridgeStatus.connected ? (
                  <span className="pill is-green"><Radio size={10} /> Local Runner 在线</span>
                ) : (
                  <span className="pill">仅本机运行</span>
                )}
              </div>
              <div className="catalog-grid">
                {tools.map((t) => (
                  <div key={t.command} className="catalog-card" style={{ padding: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <strong className="mono" style={{ fontSize: 12.5 }}>{t.name}</strong>
                      <span className={`pill ${t.available ? 'is-green' : ''}`}>
                        {t.available ? '已就绪' : '未安装'}
                      </span>
                    </div>
                    <div className="muted mono" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {t.path || `命令: ${t.command}`}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {tab !== 'general' && !isMaintainer && (
          <div className="group-empty-state" style={{ flex: 1 }}>
            <Lock size={28} className="muted" />
            <strong>该治理模块仅对团队 ADMIN / MAINTAINER 开放</strong>
            <span className="muted">当前登录角色为 <code className="mono">{role}</code>。</span>
          </div>
        )}

        {tab === 'autopilots' && isTeam && isMaintainer && (
          <AutopilotsView bots={bots} projects={projects} canWrite={isMaintainer} onInboxChanged={onRefreshInbox} />
        )}

        {tab === 'packs_channels' && isTeam && isMaintainer && (
          <MarketplaceView section="packs_channels" bots={bots} memories={memories} canWrite={isMaintainer} onDataChanged={onRefreshGlobal} />
        )}

        {tab === 'members_analytics' && isTeam && isMaintainer && (
          <div className="page-scroll">
            <div className="panel-box">
              <div className="home-section-head">
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Users size={14} /> 团队成员与 RBAC 权限管理（{users.length}）
                </strong>
                <span className="muted" style={{ fontSize: 12 }}>ADMIN 可调整成员角色</span>
              </div>
              {roleErr && <div className="alert-strip">{roleErr}</div>}
              {roleMsg && <div style={{ color: 'var(--green)', fontSize: 12 }}>{roleMsg}</div>}
              <table className="data-table">
                <thead>
                  <tr>
                    <th>用户名</th>
                    <th>显示名</th>
                    <th>邮箱</th>
                    <th>当前角色</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.uid}>
                      <td className="mono" style={{ fontWeight: 600 }}>{u.username}</td>
                      <td>{u.displayName}</td>
                      <td className="muted">{u.email || '-'}</td>
                      <td>
                        {isAdmin ? (
                          <select
                            className="select"
                            style={{ height: 28, padding: '0 26px 0 8px', fontSize: 11.5 }}
                            value={u.role}
                            onChange={(e) => handleChangeRole(u.uid, e.target.value)}
                          >
                            <option value="ADMIN">ADMIN</option>
                            <option value="MAINTAINER">MAINTAINER</option>
                            <option value="MEMBER">MEMBER</option>
                            <option value="VIEWER">VIEWER</option>
                          </select>
                        ) : (
                          <span className="pill">{u.role}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <AnalyticsView runners={runners} tools={tools} embedded />
          </div>
        )}
      </div>
    </div>
  );
}
