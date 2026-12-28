import { useEffect, useState } from 'react';
import type { Live } from '../useLive';
import { api, type Pc, type Settings, type SiteVisit, type Staff } from '../api';
import { Badge, Button, Card, ErrorText, Field, Modal } from '../components/ui';
import { clock, duration, minutesLabel, timeAgo } from '../format';

function status(pc: Pc) {
  if (!pc.online) return <Badge tone="gray">Offline</Badge>;
  if (pc.session) return <Badge tone={pc.session.remainingSec <= 300 ? 'amber' : 'blue'}>In use</Badge>;
  if (pc.maintenance) return <Badge tone="amber">Maintenance</Badge>;
  return <Badge tone="green">Free</Badge>;
}

export function PcsPage({ pcs, me, live, settings }: { pcs: Pc[]; me: Staff; live: Live; settings: Settings | null }) {
  const [viewing, setViewing] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const pc = pcs.find((p) => p.name === selected) ?? null;

  const [notice, setNotice] = useState('');
  const playing = pcs.filter((p) => p.session).length;
  const endAll = async () => {
    if (!window.confirm(`End all ${playing} session${playing === 1 ? '' : 's'} now? Everyone's unused time is saved. Use this for a brownout, no internet, or closing.`)) return;
    setNotice('');
    await api('/api/sessions/end-all', { method: 'POST' }).catch((e) => setNotice(e.message));
  };

  if (pcs.length === 0) {
    return (
      <Card>
        <p className="text-sm text-zinc-600">
          No PCs yet. A PC shows up here the first time its CafeTime client connects to this server.
        </p>
      </Card>
    );
  }

  return (
    <>
      {playing > 0 && (
        <div className="mb-3 flex items-center justify-end gap-3">
          {notice && <span className="text-sm text-red-700">{notice}</span>}
          <Button onClick={endAll}>End all sessions</Button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-5">
        {pcs.map((p) => (
          <button key={p.name} onClick={() => setSelected(p.name)} className="text-left">
            <Card className={`h-full transition ct-hover ${p.online ? '' : 'opacity-60'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{p.name}</span>
                {status(p)}
              </div>
              {p.session ? (
                <div className="mt-3">
                  <p className="truncate text-sm text-zinc-600">{p.session.username}</p>
                  <p className={`font-mono text-xl font-semibold ${p.session.remainingSec <= 60 ? 'text-red-600' : ''}`}>
                    {duration(p.session.remainingSec)}
                  </p>
                  {p.session.site && <p className="mt-1 truncate text-xs text-zinc-600">{p.session.site}</p>}
                  {p.viewing && <p className="mt-1 text-xs font-medium text-amber-800">Screen being viewed</p>}
                </div>
              ) : (
                <p className="mt-3 text-sm text-zinc-600">
                  {!p.online ? `Seen ${timeAgo(p.lastSeenAt)}` : p.maintenance ? `Unlocked until ${clock(p.unlockedUntil)}` : 'Waiting for a customer'}
                </p>
              )}
            </Card>
          </button>
        ))}
      </div>
      {pc && !viewing && (
        <PcActions pc={pc} me={me} settings={settings} onView={() => setViewing(pc.name)} onClose={() => setSelected(null)} />
      )}
      {viewing && <LiveView pcName={viewing} live={live} onClose={() => setViewing(null)} />}
    </>
  );
}

function LiveView({ pcName, live, onClose }: { pcName: string; live: Live; onClose: () => void }) {
  const { watch } = live;
  useEffect(() => {
    watch(pcName);
    return () => watch(null);
  }, [pcName, watch]);
  const user = live.pcs.find((p) => p.name === pcName)?.session?.username;

  return (
    <Modal wide title={`${pcName} live${user ? ` · ${user}` : ''}`} onClose={onClose}>
      <div className="flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-zinc-900 text-sm text-zinc-300">
        {live.frame ? (
          <img src={live.frame} alt={`Screen of ${pcName}`} className="h-full w-full object-contain" />
        ) : (
          <p className="px-4 text-center">{live.watchError || 'Waiting for the first picture…'}</p>
        )}
      </div>
      <p className="mt-3 text-sm text-zinc-600">About one picture per second. The customer sees "Staff is viewing this screen". Nothing is recorded.</p>
    </Modal>
  );
}

function Sites({ pcName }: { pcName: string }) {
  const [sites, setSites] = useState<SiteVisit[]>([]);
  useEffect(() => {
    const load = () => api<SiteVisit[]>(`/api/pcs/${encodeURIComponent(pcName)}/sites`).then(setSites, () => undefined);
    load();
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, [pcName]);
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">Websites this session</h3>
      {sites.length === 0 && <p className="text-sm text-zinc-600">None yet.</p>}
      <ul className="space-y-1 text-sm">
        {sites.map((s) => (
          <li key={s.site} className="flex justify-between gap-3">
            <span className="truncate">{s.site}</span>
            <span className="shrink-0 text-zinc-600">{s.seconds < 60 ? 'under 1 min' : minutesLabel(Math.round(s.seconds / 60))}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PcActions({ pc, me, settings, onView, onClose }: { pc: Pc; me: Staff; settings: Settings | null; onView: () => void; onClose: () => void }) {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const run = async (label: string, path: string, body?: unknown, confirmText?: string, method = 'POST') => {
    if (confirmText && !window.confirm(confirmText)) return;
    setError('');
    setDone('');
    try {
      await api(path, { method, body });
      setDone(label);
      if (method === 'DELETE') onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const base = `/api/pcs/${encodeURIComponent(pc.name)}`;

  return (
    <Modal title={pc.name} onClose={onClose}>
      <div className="space-y-4">
        <div className="text-sm text-zinc-600">
          {pc.online ? `Online · ${pc.ip} · client ${pc.version}` : `Offline · seen ${timeAgo(pc.lastSeenAt)}`}
          {pc.session && (
            <p className="mt-1">
              <strong className="text-zinc-900">{pc.session.username}</strong> · {duration(pc.session.remainingSec)} left
            </p>
          )}
        </div>

        {pc.online && (
          <>
            <div className="grid grid-cols-2 gap-2">
              {pc.session && settings?.liveView && (
                <Button variant="primary" onClick={onView}>
                  View screen
                </Button>
              )}
              {pc.session && (
                <Button
                  variant="danger"
                  onClick={() => run('Session ended', `${base}/end`, undefined, `End ${pc.session!.username}'s session? Unused time is kept.`)}
                >
                  End session
                </Button>
              )}
              {!pc.session && !pc.maintenance && (
                <Button onClick={() => run('Unlocked. It locks again by itself', `${base}/command`, { action: 'unlock' }, `Unlock ${pc.name} without a customer? This is logged, and it locks itself again after ${me.role === 'owner' ? '60' : '15'} minutes.`)}>Maintenance unlock</Button>
              )}
              {pc.maintenance && <Button onClick={() => run('Locked', `${base}/command`, { action: 'lock' })}>Lock again</Button>}
              <Button onClick={() => run('Restarting', `${base}/command`, { action: 'restart' }, `Restart ${pc.name}?`)}>Restart</Button>
              <Button onClick={() => run('Shutting down', `${base}/command`, { action: 'shutdown' }, `Shut down ${pc.name}?`)}>
                Shut down
              </Button>
            </div>
            <Field label="Message to this PC">
              <div className="flex gap-2">
                <input className="min-w-0 flex-1" value={message} maxLength={300} onChange={(e) => setMessage(e.target.value)} />
                <Button
                  onClick={() => {
                    if (!message.trim()) return setError('Type a message first.');
                    run('Message sent', `${base}/message`, { text: message }).then(() => setMessage(''));
                  }}
                >
                  Send
                </Button>
              </div>
            </Field>
          </>
        )}

        {pc.session && settings?.webActivity && <Sites pcName={pc.name} />}
        {!pc.online && me.role === 'owner' && (
          <Button variant="danger" onClick={() => run('Removed', base, undefined, `Remove ${pc.name} from the list? It comes back if it connects again.`, 'DELETE')}>
            Remove from list
          </Button>
        )}
        {done && <p className="text-sm text-emerald-700">{done}.</p>}
        <ErrorText>{error}</ErrorText>
      </div>
    </Modal>
  );
}
