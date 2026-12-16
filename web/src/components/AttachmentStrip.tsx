import React from 'react';
import { FileText, Image as ImageIcon, Loader2, X } from 'lucide-react';
import { attachmentURL, uploadAttachment } from '../api';
import type { AttachmentRef } from '../types';

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function uploadFilesList(files: FileList | File[]): Promise<AttachmentRef[]> {
  const arr = Array.from(files);
  const uploaded: AttachmentRef[] = [];
  for (const f of arr) {
    if (f.size > 12 * 1024 * 1024) {
      throw new Error(`文件「${f.name}」超过 12MB 限制`);
    }
    const res = await uploadAttachment(f);
    uploaded.push(res);
  }
  return uploaded;
}

export function extractClipboardFiles(e: React.ClipboardEvent): File[] {
  const items = e.clipboardData?.items;
  if (!items) return [];
  const files: File[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === 'file') {
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  return files;
}

interface AttachmentStripProps {
  attachments: AttachmentRef[];
  uploading?: boolean;
  onRemove?: (uid: string) => void;
  compact?: boolean;
}

export function AttachmentStrip({ attachments, uploading, onRemove, compact }: AttachmentStripProps) {
  if (!uploading && attachments.length === 0) return null;
  return (
    <div className={`att-strip ${compact ? 'is-compact' : ''}`}>
      {attachments.map((att) => (
        <div key={att.uid} className="att-chip" title={att.path || att.name}>
          {att.isImage ? (
            <img
              src={attachmentURL(att.uid)}
              alt={att.name}
              className="att-thumb"
              loading="lazy"
            />
          ) : (
            <span className="att-icon">
              <FileText size={13} />
            </span>
          )}
          <div className="att-chip-info">
            <span className="att-chip-name">{att.name}</span>
            <span className="att-chip-meta mono">
              {att.isImage ? <ImageIcon size={9} /> : null}
              {formatFileSize(att.size)}
            </span>
          </div>
          {onRemove && (
            <button
              type="button"
              className="att-remove-btn"
              title="移除附件"
              onClick={() => onRemove(att.uid)}
            >
              <X size={11} />
            </button>
          )}
        </div>
      ))}
      {uploading && (
        <div className="att-chip is-uploading">
          <Loader2 size={12} className="spin" />
          <span className="att-chip-name">上传附件中...</span>
        </div>
      )}
    </div>
  );
}
