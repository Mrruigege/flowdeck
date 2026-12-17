import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronUp, ShieldAlert, Sparkles, Zap } from 'lucide-react';

export type PermissionMode = 'review' | 'auto' | 'turbo';

const STORAGE_KEY = 'flowdeck.permissionMode';

export function loadSavedPermissionMode(): PermissionMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'review' || raw === 'auto' || raw === 'turbo') {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'auto';
}

export function savePermissionMode(mode: PermissionMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // ignore
  }
}

export interface PermissionModeMeta {
  value: PermissionMode;
  shortLabel: string;
  enLabel: string;
  title: string;
  desc: string;
  cls: string;
}

export const PERMISSION_MODES: PermissionModeMeta[] = [
  {
    value: 'review',
    shortLabel: '审阅',
    enLabel: 'Request Review',
    title: '审阅模式 (Request Review)',
    desc: '只读分析并先给出方案；写文件或执行命令前需要你点按钮授权',
    cls: 'is-review',
  },
  {
    value: 'auto',
    shortLabel: '自动',
    enLabel: 'Auto',
    title: '自动模式 (Auto)',
    desc: '自动读写工作区文件与运行常规命令；遇到沙箱/高危限制时可一键提权',
    cls: 'is-auto',
  },
  {
    value: 'turbo',
    shortLabel: '全权',
    enLabel: 'Turbo',
    title: '全权模式 (Turbo)',
    desc: '跳过沙箱与审批拦截，允许直接写入文件、执行 Git Push 与任意本机命令',
    cls: 'is-turbo',
  },
];

export function getPermissionMeta(mode: PermissionMode): PermissionModeMeta {
  return PERMISSION_MODES.find((m) => m.value === mode) || PERMISSION_MODES[1];
}

function ModeIcon({ mode, size = 12 }: { mode: PermissionMode; size?: number }) {
  if (mode === 'review') return <ShieldAlert size={size} />;
  if (mode === 'turbo') return <Zap size={size} />;
  return <Sparkles size={size} />;
}

interface PermissionModePickerProps {
  value: PermissionMode;
  onChange: (next: PermissionMode) => void;
  disabled?: boolean;
  align?: 'left' | 'right';
}

export function PermissionModePicker({
  value,
  onChange,
  disabled = false,
  align = 'right',
}: PermissionModePickerProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (ev: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = getPermissionMeta(value);

  return (
    <div ref={wrapRef} className="perm-picker-wrap">
      <button
        type="button"
        className={`perm-picker-trigger ${current.cls} ${open ? 'open' : ''}`}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        title={`${current.title}：${current.desc}`}
      >
        <ModeIcon mode={value} size={12} />
        <span>{current.shortLabel}</span>
        <ChevronUp size={11} className={`perm-picker-chevron ${open ? 'open' : ''}`} />
      </button>

      {open && (
        <div className={`perm-picker-popover ${align === 'right' ? 'is-right' : ''}`} role="listbox">
          <div className="perm-picker-head">
            <span>执行权限模式</span>
            <span className="muted" style={{ fontSize: 10.5 }}>类 Antigravity 授权控制</span>
          </div>
          <div className="perm-picker-list">
            {PERMISSION_MODES.map((m) => {
              const active = m.value === value;
              return (
                <button
                  key={m.value}
                  type="button"
                  className={`perm-picker-item ${m.cls} ${active ? 'active' : ''}`}
                  onClick={() => {
                    savePermissionMode(m.value);
                    onChange(m.value);
                    setOpen(false);
                  }}
                >
                  <span className={`perm-item-icon ${m.cls}`}>
                    <ModeIcon mode={m.value} size={13} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <strong style={{ fontSize: 12.5 }}>{m.shortLabel}</strong>
                      <span className="muted mono" style={{ fontSize: 10.5 }}>{m.enLabel}</span>
                    </div>
                    <div className="perm-item-desc">{m.desc}</div>
                  </div>
                  {active && <Check size={13} color="var(--accent)" style={{ flexShrink: 0 }} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
