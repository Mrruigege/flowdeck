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
