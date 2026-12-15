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

export interface RemoteProfile {
  serverUrl: string;
  token: string;
  username: string;
  role: string;
}

const STORAGE_KEY = 'flowdeck.remoteProfile.v1';

let activeBase = LOCAL_API_BASE;
let activeToken = '';

export function setActiveConnection(base: string, token: string) {
  activeBase = base.replace(/\/+$/, '');
  activeToken = token.trim();
}

export function loadRemoteProfile(): RemoteProfile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RemoteProfile;
    if (!parsed.serverUrl || !parsed.token) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveRemoteProfile(profile: RemoteProfile | null) {
  try {
    if (!profile) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export async function fetchAPI<T>(path: string, init?: RequestInit): Promise<T> {
  return fetchAt<T>(activeBase, activeToken, path, init);
}

export async function fetchLocalAPI<T>(path: string, init?: RequestInit): Promise<T> {
  return fetchAt<T>(LOCAL_API_BASE, '', path, init);
}

export async function fetchAt<T>(base: string, token: string, path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const resp = await fetch(`${base.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers,
  });
  const json = (await resp.json()) as ApiEnvelope<T>;
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || `HTTP ${resp.status}`);
  }
  return json.data;
}

export function runStreamURL(runUid: string): string {
  const base = `${activeBase}/api/v1/runs/${encodeURIComponent(runUid)}/stream`;
  if (activeToken) {
    return `${base}?token=${encodeURIComponent(activeToken)}`;
  }
  return base;
}

export function sessionTerminalWSURL(sessionUid: string, cmd = ''): string {
  const origin =
    LOCAL_API_BASE ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:18420');
  const wsOrigin = origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:').replace(/\/+$/, '');
  const q = cmd ? `?cmd=${encodeURIComponent(cmd)}` : '';
  return `${wsOrigin}/api/v1/sessions/${encodeURIComponent(sessionUid)}/terminal/ws${q}`;
}

export async function streamPostSSE(
  path: string,
  body: unknown,
  onEvent: (eventType: string, data: any) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (activeToken) {
    headers['Authorization'] = `Bearer ${activeToken}`;
  }
  const resp = await fetch(`${activeBase.replace(/\/+$/, '')}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!resp.ok) {
    const raw = await resp.text();
    try {
      const parsed = JSON.parse(raw) as { error?: string };
      throw new Error(parsed.error || `HTTP ${resp.status}`);
    } catch {
      throw new Error(raw || `HTTP ${resp.status}`);
    }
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
