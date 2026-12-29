import { useCallback, useEffect, useState } from 'react';
import { api, type PinRequest, type PrintJob } from '../api';
import { Badge, Button, Card, ErrorText } from '../components/ui';
import { birthday, fileSize, timeAgo } from '../format';

/** What customers asked for from a rental PC: files to print and new PINs. */
export function RequestsPage({ waiting, printEmail }: { waiting: number; printEmail: string }) {
  const [pins, setPins] = useState<PinRequest[]>([]);
  const [prints, setPrints] = useState<PrintJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    () =>
      api<{ pins: PinRequest[]; prints: PrintJob[] }>('/api/requests').then(
        (r) => (setPins(r.pins), setPrints(r.prints), setLoaded(true)),
        (e) => setError(e.message),
      ),
    [],
  );
  // The count changes the moment something is sent or handled, also by someone else.
  useEffect(() => {
    load();
    const t = window.setInterval(load, 20_000);
    return () => window.clearInterval(t);
  }, [load, waiting]);

  const act = async (path: string, body: unknown, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setError('');
    await api(path, { method: 'POST', body }).catch((e) => setError(e.message));
    load();
  };

  if (!loaded) return <ErrorText>{error}</ErrorText>;
  const toPrint = prints.filter((p) => p.status === 'waiting').reverse(); // first come, first printed
  const done = prints.filter((p) => p.status !== 'waiting');

  return (
    <div className="space-y-4">
      <ErrorText>{error}</ErrorText>
      <Card>
        <h2 className="text-sm font-semibold">To print</h2>
        {toPrint.length === 0 && <p className="mt-2 text-sm text-zinc-600">Nothing to print.</p>}
        <ul className="divide-y divide-zinc-200">
          {toPrint.map((p) => (
            <li key={p.id} className="py-3">
              <p className="font-medium [overflow-wrap:anywhere]">{p.fileName}</p>
              <p className="mt-0.5 text-sm text-zinc-600">
                {p.username} on {p.pcName} · {timeAgo(p.createdAt)} · {fileSize(p.bytes)}
              </p>
              <p className="mt-1 text-sm">
                <strong className="font-semibold">
                  {p.copies} {p.copies === 1 ? 'copy' : 'copies'}, {p.color ? 'color' : 'black and white'}
                </strong>
                {p.note && <span className="[overflow-wrap:anywhere]"> · {p.note}</span>}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <a href={`/api/prints/${p.id}/file`} target="_blank" rel="noreferrer" className="inline-flex items-center ct-btn ct-primary px-3 py-2 text-sm font-medium">
                  {p.opensInBrowser ? 'Open to print' : 'Download to print'}
                </a>
                <Button onClick={() => act(`/api/prints/${p.id}`, { status: 'printed' })}>Printed</Button>
                <Button variant="danger" onClick={() => act(`/api/prints/${p.id}`, { status: 'cancelled' }, `Cancel "${p.fileName}"? ${p.username} is told it was not printed.`)}>
                  Cancel
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {printEmail && <p className="mt-3 text-xs text-zinc-600">Some customers may email files to {printEmail} instead. Check that inbox too.</p>}
      </Card>

      <Card>
        <h2 className="text-sm font-semibold">New PIN requests</h2>
        {pins.length === 0 && <p className="mt-2 text-sm text-zinc-600">None waiting.</p>}
        <ul className="divide-y divide-zinc-200">
          {pins.map((p) => (
            <li key={p.id} className="py-3">
              <p className="font-medium">{p.username}</p>
              <p className="mt-0.5 text-sm text-zinc-600">
                {p.fullName} · born {birthday(p.birthDate)} ({p.age}) · asked on {p.pcName}, {timeAgo(p.createdAt)}
              </p>
              <p className="mt-1 text-sm">They typed the right name and birth date. Check that the person at the counter fits before you approve.</p>
              <div className="mt-2 flex gap-2">
                <Button variant="primary" onClick={() => act(`/api/pin-requests/${p.id}`, { approve: true })}>
                  Approve new PIN
                </Button>
                <Button variant="danger" onClick={() => act(`/api/pin-requests/${p.id}`, { approve: false })}>
                  Refuse
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      {done.length > 0 && (
        <Card>
          <h2 className="text-sm font-semibold">Done in the last 24 hours</h2>
          <p className="mt-1 text-xs text-zinc-600">Files are deleted an hour after they are printed or cancelled.</p>
          <ul className="mt-2 space-y-2 text-sm">
            {done.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate">
                  {p.fileName} <span className="text-zinc-600">· {p.username} · {p.handledBy}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <Badge tone={p.status === 'printed' ? 'green' : 'gray'}>{p.status === 'printed' ? 'Printed' : 'Cancelled'}</Badge>
                  {p.hasFile && (
                    <button className="text-sm underline" onClick={() => act(`/api/prints/${p.id}`, { status: 'waiting' })}>
                      Put back
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
