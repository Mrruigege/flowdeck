import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { sessionTerminalWSURL } from '../api';

interface XTermPaneProps {
  sessionUid: string;
  initialCmd?: string;
  wsUrl?: string;
  theme: 'dark' | 'light';
}

export function XTermPane({ sessionUid, initialCmd = 'shell', wsUrl, theme }: XTermPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'closed'>('connecting');

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      lineHeight: 1.35,
      fontFamily: "'JetBrains Mono', 'SF Mono', Menlo, Monaco, Consolas, monospace",
      theme:
        theme === 'dark'
          ? {
              background: '#07070a',
              foreground: '#e4e4e7',
              cursor: '#f4f4f5',
              selectionBackground: 'rgba(96, 165, 250, 0.28)',
              black: '#18181b',
              red: '#fb7185',
              green: '#34d399',
              yellow: '#fbbf24',
              blue: '#60a5fa',
              magenta: '#a78bfa',
              cyan: '#22d3ee',
              white: '#f4f4f5',
            }
          : {
              background: '#f8f8fa',
              foreground: '#18181b',
              cursor: '#18181b',
              selectionBackground: 'rgba(37, 99, 235, 0.2)',
            },
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;

    const safeFit = () => {
      try {
        fit.fit();
      } catch {
        // ignore layout race
      }
    };
    safeFit();

    const ws = new WebSocket(wsUrl || sessionTerminalWSURL(sessionUid, initialCmd));
    setStatus('connecting');

    const sendResize = () => {
      safeFit();
      if (ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };

    ws.onopen = () => {
      setStatus('connected');
      sendResize();
      term.focus();
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string; data?: string };
        if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
        }
      } catch {
        if (typeof ev.data === 'string') {
          term.write(ev.data);
        }
      }
    };

    ws.onclose = () => setStatus('closed');

    const onDataDisp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const ro = new ResizeObserver(() => sendResize());
    ro.observe(host);

    return () => {
      ro.disconnect();
      onDataDisp.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
    };
  }, [sessionUid, initialCmd, wsUrl]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.theme =
      theme === 'dark'
        ? { background: '#07070a', foreground: '#e4e4e7', cursor: '#f4f4f5' }
        : { background: '#f8f8fa', foreground: '#18181b', cursor: '#18181b' };
  }, [theme]);

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', background: 'var(--code-bg)' }}>
      <div
        ref={hostRef}
        style={{
          flex: 1,
          minHeight: 0,
          width: '100%',
          padding: '8px 10px',
          overflow: 'hidden',
        }}
      />
      {status === 'closed' && (
        <div
          style={{
            position: 'absolute',
            bottom: 8,
            right: 12,
            fontSize: 11,
            color: 'var(--text-muted)',
            background: 'var(--surface)',
            padding: '2px 8px',
            borderRadius: 4,
            border: '1px solid var(--border)',
          }}
        >
          终端连接已断开
        </div>
      )}
    </div>
  );
}
