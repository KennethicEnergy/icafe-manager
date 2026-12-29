import { useCallback, useEffect, useRef, useState } from 'react';
import type { Interruption, Pc } from './api';

export type AlertKind = 'callStaff' | 'restartFailed' | 'pinRequest' | 'print' | 'order';

export interface StaffAlert {
  id: string;
  kind: AlertKind;
  pcName: string;
  username: string | null;
  at: number;
}

function beep(): void {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.15;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    /* sound is optional */
  }
}

/** Live PC list and call-staff alerts over the admin WebSocket, reconnecting on its own. */
export function useLive(enabled: boolean) {
  const [pcs, setPcs] = useState<Pc[]>([]);
  const [connected, setConnected] = useState(false);
  const [interruption, setInterruption] = useState<Interruption | null>(null);
  const [requests, setRequests] = useState(0);
  const [alerts, setAlerts] = useState<StaffAlert[]>([]);
  const [frame, setFrame] = useState<string | null>(null);
  const [watchError, setWatchError] = useState('');
  const retry = useRef<number | undefined>(undefined);
  const socketRef = useRef<WebSocket | null>(null);
  const frameUrl = useRef<string | null>(null);

  const showFrame = useCallback((blob: Blob | null) => {
    if (frameUrl.current) URL.revokeObjectURL(frameUrl.current);
    frameUrl.current = blob ? URL.createObjectURL(blob) : null;
    setFrame(frameUrl.current);
  }, []);

  /** Ask for one PC's screen, or null to stop. */
  const watch = useCallback(
    (pcName: string | null) => {
      showFrame(null);
      setWatchError('');
      const socket = socketRef.current;
      if (socket?.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify(pcName ? { type: 'watch', pcName } : { type: 'unwatch' }));
    },
    [showFrame],
  );

  useEffect(() => {
    if (!enabled) return;
    let socket: WebSocket | null = null;
    let stopped = false;

    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${scheme}://${location.host}/ws/admin`);
      socket.binaryType = 'blob';
      socketRef.current = socket;
      socket.onopen = () => setConnected(true);
      socket.onmessage = (event) => {
        if (event.data instanceof Blob) {
          showFrame(event.data.slice(0, event.data.size, 'image/jpeg'));
          return;
        }
        const msg = JSON.parse(event.data);
        if (msg.type === 'watchEnded') {
          showFrame(null);
          setWatchError(msg.message);
        }
        if (msg.type === 'pcs') {
          setPcs(msg.pcs);
          setRequests(msg.requests ?? 0);
          setInterruption(msg.interruption ?? null);
        }
        if (msg.type === 'alert') {
          beep();
          setAlerts((list) => [{ id: `${msg.kind}-${msg.pcName}-${msg.at}`, kind: msg.kind, pcName: msg.pcName, username: msg.username, at: msg.at }, ...list].slice(0, 10));
        }
      };
      socket.onclose = (event) => {
        setConnected(false);
        showFrame(null);
        setWatchError('Connection to the server was lost. Close this and open it again.');
        if (event.code === 4401) window.dispatchEvent(new Event('cafetime:logout'));
        if (!stopped) retry.current = window.setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retry.current);
      socket?.close();
    };
  }, [enabled, showFrame]);

  const dismiss = (id: string) => setAlerts((list) => list.filter((a) => a.id !== id));
  return { interruption, requests, pcs, connected, alerts, dismiss, frame, watchError, watch };
}

export type Live = ReturnType<typeof useLive>;
