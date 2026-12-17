import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Paperclip, Send } from 'lucide-react';
import type { AttachmentRef, BotAgent } from '../types';
import { AttachmentStrip, extractClipboardFiles, uploadFilesList } from './AttachmentStrip';
import { BotAvatar } from './BotAvatar';
import { PermissionModePicker, type PermissionMode } from './PermissionModePicker';

interface MentionComposerProps {
  bots: BotAgent[];
  sending: boolean;
  resetKey: string;
  placeholder?: string;
  prefill?: { bot?: BotAgent | null; text: string; seq: number } | null;
  permissionMode: PermissionMode;
  onPermissionModeChange: (next: PermissionMode) => void;
  onSend: (payload: { text: string; mentionBotUid: string; attachments?: AttachmentRef[] }) => void;
}

interface MentionTrigger {
  node: Text;
  start: number;
  end: number;
}

function isMentionChip(node: Node | null): node is HTMLElement {
  return (
    node !== null &&
    node.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).classList.contains('composer-mention-chip')
  );
}

function createMentionChipElement(bot: BotAgent): HTMLSpanElement {
  const chip = document.createElement('span');
  chip.className = 'composer-mention-chip';
  chip.setAttribute('contenteditable', 'false');
  chip.dataset.botUid = bot.uid;
  chip.dataset.botName = bot.name;
  chip.textContent = `@${bot.name}`;
  return chip;
}

export function MentionComposer({
  bots,
  sending,
  resetKey,
  placeholder = '输入消息，键入 @ 选择机器人，支持拖拽文件或 Cmd+V 粘贴截图（Enter 发送）',
  prefill,
  permissionMode,
  onPermissionModeChange,
  onSend,
}: MentionComposerProps) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const triggerRef = useRef<MentionTrigger | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [hasContent, setHasContent] = useState(false);
  const [popupOpen, setPopupOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const [uploadingAtt, setUploadingAtt] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [attErr, setAttErr] = useState<string | null>(null);

  const filteredBots = useMemo(() => {
    const kw = filterText.trim().toLowerCase();
    if (!kw) return bots;
    return bots.filter(
      (b) =>
        b.name.toLowerCase().includes(kw) ||
        (b.roleKey || '').toLowerCase().includes(kw) ||
        (b.provider || '').toLowerCase().includes(kw),
    );
  }, [bots, filterText]);

  useEffect(() => {
    setActiveIdx(0);
  }, [filterText, popupOpen]);

  const clearEditor = useCallback(() => {
    if (editorRef.current) {
      editorRef.current.innerHTML = '';
    }
    triggerRef.current = null;
    setHasContent(false);
    setPopupOpen(false);
    setAttachments([]);
    setAttErr(null);
    setFilterText('');
  }, []);

  useEffect(() => {
    clearEditor();
  }, [resetKey, clearEditor]);

  const extractPayload = useCallback((): { text: string; mentionBotUid: string } => {
    const root = editorRef.current;
    if (!root) return { text: '', mentionBotUid: '' };

    let mentionBotUid = '';
    const walk = (node: Node): string => {
      if (isMentionChip(node)) {
        const uid = node.dataset.botUid || '';
        const name = node.dataset.botName || node.textContent?.replace(/^@/, '') || '';
        if (uid && !mentionBotUid) mentionBotUid = uid;
        return name ? `@${name}` : '';
      }
      if (node.nodeType === Node.TEXT_NODE) {
        return (node.textContent || '').replace(/\u00A0/g, ' ');
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.tagName === 'BR') return '\n';
        let inner = '';
        for (const child of Array.from(el.childNodes)) {
          inner += walk(child);
        }
        if (el.tagName === 'DIV' || el.tagName === 'P') {
          return inner + '\n';
        }
        return inner;
      }
      return '';
    };

    let raw = '';
    for (const child of Array.from(root.childNodes)) {
      raw += walk(child);
    }
    const text = raw.replace(/\r\n/g, '\n').trim();

    // Fallback if user manually typed @BotName or @roleKey without picking from popup
    if (!mentionBotUid && text.includes('@')) {
      const lower = text.toLowerCase();
      const byLongest = [...bots].sort((a, b) => b.name.length - a.name.length);
      for (const b of byLongest) {
        if (b.name && lower.includes('@' + b.name.toLowerCase())) {
          mentionBotUid = b.uid;
          break;
        }
      }
      if (!mentionBotUid) {
        for (const b of byLongest) {
          if (b.roleKey && lower.includes('@' + b.roleKey.toLowerCase())) {
            mentionBotUid = b.uid;
            break;
          }
        }
      }
    }
    return { text, mentionBotUid };
  }, [bots]);

  const syncEmptyState = useCallback(() => {
    const root = editorRef.current;
    if (!root) {
      setHasContent(false);
      return;
    }
    // Remove stray lone <br> left by WebKit after deleting all content so :empty placeholder shows cleanly
    if (
      root.childNodes.length === 1 &&
      root.firstChild?.nodeType === Node.ELEMENT_NODE &&
      (root.firstChild as HTMLElement).tagName === 'BR'
    ) {
      root.innerHTML = '';
    }
    const { text } = extractPayload();
    setHasContent(text.length > 0);
  }, [extractPayload]);

  const detectMentionTrigger = useCallback(() => {
    if (composingRef.current) return;
    const root = editorRef.current;
    const sel = window.getSelection();
    if (!root || !sel || sel.rangeCount === 0 || !sel.isCollapsed) {
      triggerRef.current = null;
      setPopupOpen(false);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) {
      triggerRef.current = null;
      setPopupOpen(false);
      return;
    }
    const textNode = range.startContainer as Text;
    const beforeCaret = (textNode.textContent || '').slice(0, range.startOffset);
    const match = beforeCaret.match(/(?:^|[^a-zA-Z0-9._-])@([^\s@\u00A0]*)$/);
    if (match) {
      const atIdx = beforeCaret.lastIndexOf('@');
      triggerRef.current = { node: textNode, start: atIdx, end: range.startOffset };
      setFilterText(match[1] || '');
      setPopupOpen(true);
    } else {
      triggerRef.current = null;
      setPopupOpen(false);
    }
  }, []);

  const insertBotChip = useCallback(
    (bot: BotAgent) => {
      const root = editorRef.current;
      if (!root) return;
      root.focus();

      const chip = createMentionChipElement(bot);
      const spaceAfter = document.createTextNode('\u00A0');
      const trig = triggerRef.current;

      if (trig && root.contains(trig.node)) {
        const text = trig.node.textContent || '';
        const before = text.slice(0, trig.start);
        const after = text.slice(trig.end);
        const parent = trig.node.parentNode || root;

        const frag = document.createDocumentFragment();
        if (before) frag.appendChild(document.createTextNode(before));
        frag.appendChild(chip);
        frag.appendChild(spaceAfter);
        if (after) frag.appendChild(document.createTextNode(after));

        parent.replaceChild(frag, trig.node);
      } else {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && root.contains(sel.anchorNode)) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          range.insertNode(spaceAfter);
          range.insertNode(chip);
        } else {
          root.appendChild(chip);
          root.appendChild(spaceAfter);
        }
      }

      // Place caret immediately after the trailing space node
      const sel = window.getSelection();
      if (sel) {
        const r = document.createRange();
        r.setStart(spaceAfter, spaceAfter.length);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      }

      triggerRef.current = null;
      setPopupOpen(false);
      setFilterText('');
      syncEmptyState();
    },
    [syncEmptyState],
  );

  // Atomic 1-key deletion of an entire @Bot chip on Backspace / Delete
  const handleAtomicChipDelete = useCallback(
    (direction: 'backward' | 'forward'): boolean => {
      const root = editorRef.current;
      const sel = window.getSelection();
      if (!root || !sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;

      const range = sel.getRangeAt(0);
      const container = range.startContainer;
      const offset = range.startOffset;

      if (direction === 'backward') {
        if (container.nodeType === Node.TEXT_NODE) {
          const txt = container.textContent || '';
          const prev = container.previousSibling;
          // Caret right at start of text node following a chip
          if (offset === 0 && isMentionChip(prev)) {
            prev.remove();
            syncEmptyState();
            return true;
          }
          // Caret right after the single trailing space immediately following a chip (classic Feishu/WeChat UX!)
          if (offset === 1 && (txt[0] === ' ' || txt[0] === '\u00A0') && isMentionChip(prev)) {
            const rest = txt.slice(1);
            if (rest.length === 0) {
              const parent = container.parentNode;
              const prevBeforeChip = prev.previousSibling;
              prev.remove();
              container.parentNode?.removeChild(container);
              if (parent) {
                const r = document.createRange();
                if (prevBeforeChip && prevBeforeChip.nodeType === Node.TEXT_NODE) {
                  r.setStart(prevBeforeChip, (prevBeforeChip.textContent || '').length);
                } else {
                  r.setStart(parent, 0);
                }
                r.collapse(true);
                sel.removeAllRanges();
                sel.addRange(r);
              }
            } else {
              container.textContent = rest;
              prev.remove();
              const r = document.createRange();
              r.setStart(container, 0);
              r.collapse(true);
              sel.removeAllRanges();
              sel.addRange(r);
            }
            syncEmptyState();
            return true;
          }
        } else if (container.nodeType === Node.ELEMENT_NODE && offset > 0) {
          const prev = container.childNodes[offset - 1];
          if (isMentionChip(prev)) {
            prev.remove();
            syncEmptyState();
            return true;
          }
          // If prev is a single space text node right after a chip
          if (
            prev &&
            prev.nodeType === Node.TEXT_NODE &&
            (prev.textContent === ' ' || prev.textContent === '\u00A0') &&
            isMentionChip(prev.previousSibling)
          ) {
            prev.previousSibling.remove();
            prev.parentNode?.removeChild(prev);
            syncEmptyState();
            return true;
          }
        }
      } else {
        // Forward Delete
        if (container.nodeType === Node.TEXT_NODE) {
          const txt = container.textContent || '';
          if (offset === txt.length && isMentionChip(container.nextSibling)) {
            container.nextSibling.remove();
            syncEmptyState();
            return true;
          }
        } else if (container.nodeType === Node.ELEMENT_NODE) {
          const next = container.childNodes[offset];
          if (isMentionChip(next)) {
            next.remove();
            syncEmptyState();
            return true;
          }
        }
      }
      return false;
    },
    [syncEmptyState],
  );

  useEffect(() => {
    if (!prefill || !prefill.seq || !editorRef.current) return;
    const el = editorRef.current;
    el.innerHTML = '';
    if (prefill.bot) {
      el.appendChild(createMentionChipElement(prefill.bot));
      el.appendChild(document.createTextNode(' '));
    }
    el.appendChild(document.createTextNode(prefill.text));
    setHasContent(Boolean(prefill.text.trim() || prefill.bot));
    el.focus();
    const sel = window.getSelection();
    if (sel) {
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }, [prefill]);

  const handleAttachFiles = useCallback(async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setUploadingAtt(true);
    setAttErr(null);
    try {
      const uploaded = await uploadFilesList(files);
      setAttachments((prev) => [...prev, ...uploaded]);
    } catch (e) {
      setAttErr(e instanceof Error ? e.message : '附件上传失败');
    } finally {
      setUploadingAtt(false);
    }
  }, []);

  const submitMessage = useCallback(() => {
    if (sending || uploadingAtt) return;
    const payload = extractPayload();
    if (!payload.text && attachments.length === 0) return;
    const outgoingAtts = [...attachments];
    clearEditor();
    onSend({
      text: payload.text || '请查看并分析附加的文件/图片。',
      mentionBotUid: payload.mentionBotUid,
      attachments: outgoingAtts,
    });
  }, [sending, uploadingAtt, extractPayload, attachments, clearEditor, onSend]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Guard Chinese IME composition on macOS WKWebView
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

    if (popupOpen && filteredBots.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % filteredBots.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + filteredBots.length) % filteredBots.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        insertBotChip(filteredBots[activeIdx]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setPopupOpen(false);
        return;
      }
    }

    if (e.key === 'Backspace') {
      if (handleAtomicChipDelete('backward')) {
        e.preventDefault();
        detectMentionTrigger();
        return;
      }
    }

    if (e.key === 'Delete') {
      if (handleAtomicChipDelete('forward')) {
        e.preventDefault();
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitMessage();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const pastedFiles = extractClipboardFiles(e);
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void handleAttachFiles(pastedFiles);
      return;
    }
    e.preventDefault();
    const plain = e.clipboardData.getData('text/plain');
    if (!plain) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(plain);
    range.insertNode(node);
    range.setStart(node, node.length);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    syncEmptyState();
    detectMentionTrigger();
  };

  return (
    <form
      className="group-composer"
      onSubmit={(e) => {
        e.preventDefault();
        submitMessage();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer?.files?.length) {
          void handleAttachFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleAttachFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      {popupOpen && (
        <div className="mention-popup" role="listbox">
          <div className="mention-popup-head">
            <span>选择群成员（Bot）</span>
            <span className="muted" style={{ fontSize: 10.5 }}>↑↓ 选择 · Enter 确认</span>
          </div>
          {filteredBots.length === 0 ? (
            <div className="muted" style={{ padding: '10px 12px', fontSize: 12 }}>
              没有匹配的 Bot
            </div>
          ) : (
            filteredBots.map((b, idx) => (
              <button
                key={b.uid}
                type="button"
                className={`mention-popup-item ${idx === activeIdx ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertBotChip(b);
                }}
              >
                <BotAvatar name={b.name} roleKey={b.roleKey} avatar={b.avatar} size={24} radius={7} />
                <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                  <div
                    style={{
                      fontWeight: 500,
                      fontSize: 12.5,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {b.name}
                  </div>
                  {b.description && (
                    <div
                      className="muted"
                      style={{
                        fontSize: 11,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {b.description}
                    </div>
                  )}
                </div>
                <span className="pill mono" style={{ fontSize: 10.5, flexShrink: 0 }}>
                  {b.provider || b.roleKey}
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {attErr && <div className="alert-strip" style={{ marginBottom: 4 }}>{attErr}</div>}

      <div className={`group-composer-box ${dragOver ? 'drop-active' : ''}`} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
        <AttachmentStrip
          attachments={attachments}
          uploading={uploadingAtt}
          onRemove={(uid) => setAttachments((prev) => prev.filter((a) => a.uid !== uid))}
        />
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
          <div
            ref={editorRef}
            className="group-composer-editor"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            data-placeholder={placeholder}
            onInput={() => {
              syncEmptyState();
              detectMentionTrigger();
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              syncEmptyState();
              detectMentionTrigger();
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onClick={detectMentionTrigger}
            onBlur={() => {
              window.setTimeout(() => setPopupOpen(false), 120);
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexShrink: 0 }}>
            <PermissionModePicker
              value={permissionMode}
              onChange={onPermissionModeChange}
              disabled={sending}
              align="right"
            />
            <button
              type="button"
              className="icon-btn"
              title="上传文件或图片作为上下文附件（也支持拖拽或 Cmd+V 粘贴截图）"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingAtt}
            >
              <Paperclip size={15} />
            </button>
            <button
              type="submit"
              className="btn btn-ink group-send-btn"
              disabled={sending || uploadingAtt || (!hasContent && attachments.length === 0)}
            >
              {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
              <span>{sending ? '回复中' : '发送'}</span>
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
