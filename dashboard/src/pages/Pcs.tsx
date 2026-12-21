import { useState } from 'react';
import { api, type Pc, type Staff } from '../api';
import { Badge, Button, Card, ErrorText, Field, Modal } from '../components/ui';
import { duration, timeAgo } from '../format';

function status(pc: Pc) {
  if (!pc.online) return <Badge tone="gray">Offline</Badge>;
  if (pc.session) return <Badge tone={pc.session.remainingSec <= 300 ? 'amber' : 'blue'}>In use</Badge>;
  if (pc.maintenance) return <Badge tone="amber">Maintenance</Badge>;
  return <Badge tone="green">Free</Badge>;
}

export function PcsPage({ pcs, me }: { pcs: Pc[]; me: Staff }) {
  const [selected, setSelected] = useState<string | null>(null);
  const pc = pcs.find((p) => p.name === selected) ?? null;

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
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-5">
        {pcs.map((p) => (
          <button key={p.name} onClick={() => setSelected(p.name)} className="text-left">
            <Card className={`h-full transition hover:ring-zinc-400 ${p.online ? '' : 'opacity-60'}`}>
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
                </div>
              ) : (
                <p className="mt-3 text-sm text-zinc-400">
                  {!p.online ? `Seen ${timeAgo(p.lastSeenAt)}` : p.maintenance ? 'Unlocked for maintenance' : 'Waiting for a customer'}
                </p>
              )}
            </Card>
          </button>
        ))}
      </div>
      {pc && <PcActions pc={pc} me={me} onClose={() => setSelected(null)} />}
    </>
  );
}

function PcActions({ pc, me, onClose }: { pc: Pc; me: Staff; onClose: () => void }) {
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
              {pc.session && (
                <Button
                  variant="danger"
                  onClick={() => run('Session ended', `${base}/end`, undefined, `End ${pc.session!.username}'s session? Unused time is kept.`)}
                >
                  End session
                </Button>
              )}
              {!pc.session && !pc.maintenance && (
                <Button onClick={() => run('Unlocked for maintenance', `${base}/command`, { action: 'unlock' })}>Maintenance unlock</Button>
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
