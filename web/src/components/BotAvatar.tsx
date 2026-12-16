import React, { useRef, useState } from 'react';
import { RotateCcw, Upload } from 'lucide-react';
import { botAvatarColor } from '../utils/workflow';

export interface BotAvatarPreset {
  id: string;
  label: string;
  bg: string;
  svg: React.ReactNode;
}

export const BOT_AVATAR_PRESETS: BotAvatarPreset[] = [
  {
    id: 'preset:mecha-blue',
    label: '机甲工程师',
    bg: 'linear-gradient(135deg, #2563eb 0%, #06b6d4 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <rect x="7" y="10" width="22" height="17" rx="5" fill="#fff" fillOpacity="0.95" />
        <rect x="11" y="15" width="5" height="5" rx="2.5" fill="#1d4ed8" />
        <rect x="20" y="15" width="5" height="5" rx="2.5" fill="#0891b2" />
        <rect x="14" y="22.5" width="8" height="2.2" rx="1.1" fill="#334155" />
        <path d="M18 6v4" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="18" cy="5.5" r="2" fill="#bae6fd" />
      </svg>
    ),
  },
  {
    id: 'preset:cyber-violet',
    label: '架构智核',
    bg: 'linear-gradient(135deg, #7c3aed 0%, #ec4899 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <circle cx="18" cy="18" r="10.5" fill="#fff" fillOpacity="0.94" />
        <path d="M12.5 16.5a2 2 0 1 1 4 0 2 2 0 0 1-4 0zm7 0a2 2 0 1 1 4 0 2 2 0 0 1-4 0z" fill="#6d28d9" />
        <path d="M13.5 22c1.2 1.6 3 2.3 4.5 2.3s3.3-.7 4.5-2.3" stroke="#db2777" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M9 12l2.5 2M27 12l-2.5 2" stroke="#fbcfe8" strokeWidth="2" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'preset:terminal-emerald',
    label: '终端极客',
    bg: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <rect x="6" y="8" width="24" height="20" rx="4.5" fill="#0f172a" fillOpacity="0.88" />
        <path d="M11 15l4.2 3.2L11 21.4" stroke="#34d399" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M18.5 21.4h6.5" stroke="#a7f3d0" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'preset:owl-amber',
    label: '审阅猫头鹰',
    bg: 'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <path d="M10 10l4 3.5h8l4-3.5v11.5c0 4.2-3.6 7.5-8 7.5s-8-3.3-8-7.5V10z" fill="#fff" fillOpacity="0.95" />
        <circle cx="14.2" cy="18" r="3" fill="#1e293b" />
        <circle cx="21.8" cy="18" r="3" fill="#1e293b" />
        <circle cx="14.8" cy="17.2" r="1" fill="#fff" />
        <circle cx="22.4" cy="17.2" r="1" fill="#fff" />
        <path d="M16.5 22l1.5 2 1.5-2h-3z" fill="#d97706" />
      </svg>
    ),
  },
  {
    id: 'preset:rocket-coral',
    label: '发布火箭',
    bg: 'linear-gradient(135deg, #e11d48 0%, #f97316 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <path d="M18 6c4.5 3.5 6 8.5 6 14l-6 3-6-3c0-5.5 1.5-10.5 6-14z" fill="#fff" fillOpacity="0.96" />
        <circle cx="18" cy="15.5" r="2.6" fill="#e11d48" />
        <path d="M12 18l-3.5 4 3.5 1v-5zm12 0l3.5 4-3.5 1v-5z" fill="#fed7aa" />
        <path d="M15.5 24.5L18 29.5l2.5-5h-5z" fill="#fde047" />
      </svg>
    ),
  },
  {
    id: 'preset:shield-indigo',
    label: '安全门禁',
    bg: 'linear-gradient(135deg, #4338ca 0%, #6366f1 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <path d="M18 6.5l9.5 4v7.2c0 5.6-3.9 9.9-9.5 11.8-5.6-1.9-9.5-6.2-9.5-11.8v-7.2l9.5-4z" fill="#fff" fillOpacity="0.94" />
        <path d="M13.8 18.2l2.9 2.9 5.6-5.8" stroke="#4338ca" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: 'preset:cat-pink',
    label: '灵巧助手',
    bg: 'linear-gradient(135deg, #ec4899 0%, #a855f7 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <path d="M9 11l4.5 3.5h9L27 11v11.5c0 3.8-4 6.5-9 6.5s-9-2.7-9-6.5V11z" fill="#fff" fillOpacity="0.95" />
        <circle cx="14.5" cy="19" r="1.9" fill="#3b0764" />
        <circle cx="21.5" cy="19" r="1.9" fill="#3b0764" />
        <path d="M16.5 22.5c.8.8 2.2.8 3 0" stroke="#ec4899" strokeWidth="2" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'preset:spark-teal',
    label: '灵感星核',
    bg: 'linear-gradient(135deg, #0d9488 0%, #38bdf8 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <path d="M18 6l2.8 9.2L30 18l-9.2 2.8L18 30l-2.8-9.2L6 18l9.2-2.8L18 6z" fill="#fff" fillOpacity="0.96" />
        <circle cx="18" cy="18" r="3" fill="#0d9488" />
      </svg>
    ),
  },
  {
    id: 'preset:brain-slate',
    label: '深度推理',
    bg: 'linear-gradient(135deg, #1e293b 0%, #475569 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <circle cx="18" cy="18" r="10" stroke="#38bdf8" strokeWidth="2" fill="#0f172a" />
        <circle cx="14" cy="15" r="2" fill="#38bdf8" />
        <circle cx="22" cy="15" r="2" fill="#818cf8" />
        <circle cx="18" cy="22" r="2.2" fill="#34d399" />
        <path d="M14 15l8 0M14 15l4 7M22 15l-4 7" stroke="#94a3b8" strokeWidth="1.5" />
      </svg>
    ),
  },
  {
    id: 'preset:astro-sky',
    label: '云端领航',
    bg: 'linear-gradient(135deg, #0284c7 0%, #6366f1 100%)',
    svg: (
      <svg viewBox="0 0 36 36" fill="none" width="100%" height="100%">
        <circle cx="18" cy="18" r="10.5" fill="#fff" fillOpacity="0.95" />
        <rect x="11" y="13" width="14" height="8.5" rx="4.2" fill="#0f172a" />
        <path d="M14 16.5c1-1 3-1 4 0" stroke="#38bdf8" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="21.5" cy="17.2" r="1.3" fill="#38bdf8" />
      </svg>
    ),
  },
];

const PRESET_MAP = new Map(BOT_AVATAR_PRESETS.map((p) => [p.id, p]));

interface BotAvatarProps {
  name: string;
  roleKey?: string;
  avatar?: string;
  size?: number;
  radius?: number;
  className?: string;
}

export function BotAvatar({
  name,
  roleKey,
  avatar,
  size = 28,
  radius,
  className = '',
}: BotAvatarProps) {
  const borderRadius = radius ?? Math.max(6, Math.round(size * 0.28));
  const trimmed = (avatar || '').trim();

  if (trimmed.startsWith('data:image/') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return (
      <span
        className={`bot-avatar-box ${className}`}
        style={{ width: size, height: size, borderRadius }}
      >
        <img src={trimmed} alt={name} className="bot-avatar-img" />
      </span>
    );
  }

  const preset = trimmed ? PRESET_MAP.get(trimmed) : undefined;
  if (preset) {
    return (
      <span
        className={`bot-avatar-box ${className}`}
        style={{ width: size, height: size, borderRadius, background: preset.bg }}
        title={preset.label}
      >
        {preset.svg}
      </span>
    );
  }

  return (
    <span
      className={`bot-avatar-box bot-avatar-initial ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius,
        background: botAvatarColor(roleKey || name),
        fontSize: Math.max(10, Math.round(size * 0.42)),
      }}
    >
      {(name || 'B').slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * Resizes and center-crops an uploaded image file to a crisp 160x160 JPEG Data URL (~10-20KB).
 */
function resizeAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片格式不支持'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('无法处理图片'));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

interface BotAvatarPickerProps {
  value: string;
  name: string;
  roleKey?: string;
  onChange: (next: string) => void;
}

export function BotAvatarPicker({ value, name, roleKey, onChange }: BotAvatarPickerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setUploadErr('请选择 PNG / JPG / WebP 等图片文件');
      return;
    }
    setUploadErr(null);
    try {
      const dataUrl = await resizeAvatarFile(file);
      onChange(dataUrl);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : '图片处理失败');
    }
  };

  return (
    <div className="avatar-picker-box">
      <div className="avatar-picker-preview-row">
        <BotAvatar name={name || 'Bot'} roleKey={roleKey} avatar={value} size={48} radius={12} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>机器人头像</div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
            选择内置卡通/极客头像，或上传本地照片（自动裁剪为高清方图）
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            style={{ display: 'none' }}
            onChange={(e) => void handleFileChange(e)}
          />
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={11} /> 上传照片
          </button>
          {value && (
            <button
              type="button"
              className="btn btn-xs"
              title="恢复默认字母头像"
              onClick={() => onChange('')}
            >
              <RotateCcw size={11} /> 恢复默认
            </button>
          )}
        </div>
      </div>

      {uploadErr && <div className="alert-strip">{uploadErr}</div>}

      <div className="avatar-preset-grid">
        {BOT_AVATAR_PRESETS.map((p) => {
          const isSel = value === p.id;
          return (
            <button
              key={p.id}
              type="button"
              className={`avatar-preset-btn ${isSel ? 'active' : ''}`}
              title={p.label}
              onClick={() => onChange(p.id)}
            >
              <BotAvatar name={name || p.label} avatar={p.id} size={32} radius={9} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
