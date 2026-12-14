import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCheck, CheckCircle2, ExternalLink, Inbox, Zap } from 'lucide-react';
import { fetchAPI } from '../api';
import type { InboxItem } from '../types';

interface InboxViewProps {
  canWrite: boolean;
  onOpenRun: (runUid: string) => void;
  onCountChanged: () => void;
}

export function InboxView({ canWrite, onOpenRun, onCountChanged }: InboxViewProps) {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [catFilter, setCatFilter] = useState<string>('ALL');

  const load = async () => {
    const q = catFilter === 'ALL' ? '' : `?category=${catFilter}`;
    const list = await fetchAPI<InboxItem[]>(`/api/v1/inbox${q}`);
    setItems(list);
    onCountChanged();
  };

  useEffect(() => {
    load();
  }, [catFilter]);

  const markRead = async (uid: string) => {
    await fetchAPI(`/api/v1/inbox/${uid}/read`, { method: 'POST', body: '{}' });
    await load();
  };

  const markAllRead = async () => {
    await fetchAPI('/api/v1/inbox/read-all', { method: 'POST', body: '{}' });
    await load();
  };

  return (
    <div className="page-shell">
      <div className="ws-topbar">
        <div className="ws-topbar-left">
          <Inbox size={15} />
          <h2 className="ws-title">统一收件箱（审批 · 异常 · 自动化回执）</h2>
        </div>
        <div className="ws-topbar-right">
          {(['ALL', 'APPROVAL', 'ERROR', 'AUTOPILOT'] as const).map((c) => (
            <button
              key={c}
              type="button"
              className={`ws-tab ${catFilter === c ? 'active' : ''}`}
              onClick={() => setCatFilter(c)}
            >
              {c === 'ALL' ? '全部' : c === 'APPROVAL' ? '待审批' : c === 'ERROR' ? '异常' : '自动化'}
            </button>
          ))}
          {canWrite && (
            <button type="button" className="btn btn-xs" onClick={markAllRead}>
              <CheckCheck size={12} /> 全部标为已读
            </button>
          )}
        </div>
      </div>

      <div className="page-scroll">
        {items.length === 0 ? (
          <div className="empty-state">
            <Inbox size={26} />
            <strong style={{ color: 'var(--text)' }}>收件箱已清空</strong>
            <span className="muted">流水线进入人工 Diff 审批、执行报错或自动化巡检完成时，会自动推送提醒至此。</span>
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.uid}
              className="panel-box"
              style={{
                opacity: item.status === 'READ' ? 0.68 : 1,
                borderColor: item.status === 'UNREAD' && item.severity === 'WARNING' ? 'var(--amber)' : undefined,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {item.category === 'ERROR' ? (
                    <AlertTriangle size={14} color="var(--red)" />
                  ) : item.category === 'AUTOPILOT' ? (
                    <Zap size={14} color="var(--cyan)" />
                  ) : (
                    <CheckCircle2 size={14} color="var(--amber)" />
                  )}
                  <strong>{item.title}</strong>
                  <span className={`pill ${item.status === 'UNREAD' ? 'is-amber' : ''}`}>
                    {item.status === 'UNREAD' ? '未读' : '已读'}
                  </span>
                  <span className="pill">{item.category}</span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {item.refType === 'RUN' && item.refUid && (
                    <button
                      type="button"
                      className="btn btn-ink btn-xs"
                      onClick={() => {
                        if (item.status === 'UNREAD' && canWrite) markRead(item.uid);
                        onOpenRun(item.refUid!);
                      }}
                    >
                      <ExternalLink size={11} /> 直达审阅
                    </button>
                  )}
                  {item.status === 'UNREAD' && canWrite && (
                    <button type="button" className="btn btn-xs" onClick={() => markRead(item.uid)}>
                      标为已读
                    </button>
                  )}
                </div>
              </div>
              <p style={{ margin: 0, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>{item.body}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
