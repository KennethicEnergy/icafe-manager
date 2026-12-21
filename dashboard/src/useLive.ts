import { useEffect, useRef, useState } from 'react';
import type { Pc } from './api';

export interface StaffAlert {
  id: string;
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
  const [alerts, setAlerts] = useState<StaffAlert[]>([]);
  const retry = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!enabled) return;
    let socket: WebSocket | null = null;
    let stopped = false;

    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${scheme}://${location.host}/ws/admin`);
      socket.onopen = () => setConnected(true);
      socket.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'pcs') setPcs(msg.pcs);
        if (msg.type === 'alert' && msg.kind === 'callStaff') {
          beep();
          setAlerts((list) => [{ id: `${msg.pcName}-${msg.at}`, pcName: msg.pcName, username: msg.username, at: msg.at }, ...list].slice(0, 10));
        }
      };
      socket.onclose = (event) => {
        setConnected(false);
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
  }, [enabled]);

  const dismiss = (id: string) => setAlerts((list) => list.filter((a) => a.id !== id));
  return { pcs, connected, alerts, dismiss };
}
