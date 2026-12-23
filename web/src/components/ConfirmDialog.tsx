import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

type PendingConfirm = ConfirmOptions & {
  resolve: (accepted: boolean) => void;
};

type Listener = (req: PendingConfirm | null) => void;

const listeners = new Set<Listener>();
let activeRequest: PendingConfirm | null = null;

function notify(req: PendingConfirm | null) {
  activeRequest = req;
  listeners.forEach((fn) => fn(req));
}

/**
 * In-app confirmation modal that works reliably in Tauri 2 WKWebView / WebView2 and browsers
 * (native window.confirm is blocked/no-op in Tauri WKWebView without dialog plugin overrides).
 */
export function confirmAction(opts: ConfirmOptions | string): Promise<boolean> {
  const normalized: ConfirmOptions =
    typeof opts === 'string'
      ? { title: '确认操作', message: opts, confirmLabel: '确认删除', cancelLabel: '取消', danger: true }
      : {
          title: opts.title || '确认操作',
          message: opts.message,
          confirmLabel: opts.confirmLabel || '确认',
          cancelLabel: opts.cancelLabel || '取消',
          danger: opts.danger !== false,
        };

  return new Promise<boolean>((resolve) => {
    if (activeRequest) {
      activeRequest.resolve(false);
    }
    notify({ ...normalized, resolve });
  });
}

export function ConfirmDialogHost() {
  const [req, setReq] = useState<PendingConfirm | null>(activeRequest);

  useEffect(() => {
    listeners.add(setReq);
    return () => {
      listeners.delete(setReq);
    };
  }, []);

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        req.resolve(false);
        notify(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [req]);

  if (!req) return null;

  const finish = (accepted: boolean) => {
    req.resolve(accepted);
    notify(null);
  };

  return (
    <div className="modal-backdrop" style={{ zIndex: 1200 }} onClick={() => finish(false)}>
      <div className="modal-sheet" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <AlertTriangle size={15} color={req.danger ? 'var(--red)' : 'var(--amber)'} />
            <strong>{req.title || '确认操作'}</strong>
          </div>
          <button type="button" className="icon-btn" onClick={() => finish(false)} aria-label="关闭">
            <X size={14} />
          </button>
        </div>
        <div className="dialog-body" style={{ gap: 14 }}>
          <div style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-secondary)' }}>{req.message}</div>
          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => finish(false)}>
              {req.cancelLabel || '取消'}
            </button>
            <button
              type="button"
              className={`btn ${req.danger ? 'btn-danger' : 'btn-ink'}`}
              onClick={() => finish(true)}
              autoFocus
            >
              {req.confirmLabel || '确认'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
