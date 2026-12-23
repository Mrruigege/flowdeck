interface ApiEnvelope<T> {
  ok: boolean;
  data: T;
  error?: string;
}

function detectLocalApiBase(): string {
  const envBase = import.meta.env.VITE_API_BASE;
  if (envBase) return envBase.replace(/\/+$/, '');
  if (typeof window !== 'undefined') {
    const isTauri =
      '__TAURI_INTERNALS__' in window ||
      window.location.protocol === 'tauri:' ||
      window.location.hostname === 'tauri.localhost';
    if (isTauri) {
      return 'http://127.0.0.1:18420';
    }
  }
  return '';
}

export const LOCAL_API_BASE = detectLocalApiBase();

export async function fetchAPI<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  const resp = await fetch(`${LOCAL_API_BASE}${path}`, {
    ...init,
    headers,
  });
  const json = (await resp.json()) as ApiEnvelope<T>;
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || `HTTP ${resp.status}`);
  }
  return json.data;
}

export function runStreamURL(runUid: string, afterSeq?: number): string {
  const base = `${LOCAL_API_BASE}/api/v1/runs/${encodeURIComponent(runUid)}/stream`;
  if (typeof afterSeq === 'number' && afterSeq > 0) {
    return `${base}?afterSeq=${encodeURIComponent(String(afterSeq))}`;
  }
  return base;
}

export function mentionStreamURL(streamId: string): string {
  return `${LOCAL_API_BASE}/api/v1/mentions/${encodeURIComponent(streamId)}/stream`;
}

export function chatStreamURL(streamId: string): string {
  return `${LOCAL_API_BASE}/api/v1/chat/streams/${encodeURIComponent(streamId)}/stream`;
}

export function sessionTerminalWSURL(sessionUid: string, cmd = ''): string {
  const origin =
    LOCAL_API_BASE ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:18420');
  const wsOrigin = origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:').replace(/\/+$/, '');
  const q = cmd ? `?cmd=${encodeURIComponent(cmd)}` : '';
  return `${wsOrigin}/api/v1/sessions/${encodeURIComponent(sessionUid)}/terminal/ws${q}`;
}

export function chatTerminalWSURL(
  sessionUid: string,
  opts?: { takeover?: boolean; cmd?: string; fresh?: boolean },
): string {
  const origin =
    LOCAL_API_BASE ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:18420');
  const wsOrigin = origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:').replace(/\/+$/, '');
  const params = new URLSearchParams();
  if (opts?.takeover) params.set('takeover', '1');
  if (opts?.cmd) params.set('cmd', opts.cmd);
  if (opts?.fresh) params.set('fresh', '1');
  const qs = params.toString();
  return `${wsOrigin}/api/v1/chat/sessions/${encodeURIComponent(sessionUid)}/terminal/ws${qs ? `?${qs}` : ''}`;
}

export function attachmentURL(uid: string): string {
  return `${LOCAL_API_BASE}/api/v1/attachments/${encodeURIComponent(uid)}`;
}

export async function uploadAttachment(file: File): Promise<{
  uid: string;
  name: string;
  path: string;
  mime: string;
  size: number;
  isImage: boolean;
}> {
  const dataBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`));
    reader.readAsDataURL(file);
  });
  return fetchAPI('/api/v1/attachments', {
    method: 'POST',
    body: JSON.stringify({
      name: file.name || (file.type.startsWith('image/') ? 'screenshot.png' : 'file.bin'),
      mime: file.type || '',
      dataBase64,
    }),
  });
}

export async function streamPostSSE(
  path: string,
  body: unknown,
  onEvent: (eventType: string, data: any) => void,
  signal?: AbortSignal,
): Promise<void> {
  const resp = await fetch(`${LOCAL_API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) {
    const raw = await resp.text();
    let message = raw || `HTTP ${resp.status}`;
    try {
      const parsed = JSON.parse(raw) as { error?: string };
      if (parsed?.error) {
        message = parsed.error;
      }
    } catch {
      // Non-JSON response body; keep raw text
    }
    throw new Error(message);
  }
  if (!resp.body) {
    throw new Error('当前浏览器不支持流式响应');
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchBlock = (block: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    try {
      onEvent(eventName, JSON.parse(rawData));
    } catch {
      onEvent(eventName, rawData);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (block.trim()) dispatchBlock(block);
    }
  }
  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}
