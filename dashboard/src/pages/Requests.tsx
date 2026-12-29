import { useCallback, useEffect, useState } from 'react';
import { useState as useReactState } from 'react';
import { api, type Order, type PinRequest, type PrintJob, type StoreItem } from '../api';
import { Badge, Button, Card, ErrorText } from '../components/ui';
import { birthday, fileSize, pesos, timeAgo } from '../format';

/** What customers asked for from a rental PC: files to print and new PINs. */
export function RequestsPage({ waiting, printEmail, store, storeName }: { waiting: number; printEmail: string; store: boolean; storeName: string }) {
  const [pins, setPins] = useState<PinRequest[]>([]);
  const [prints, setPrints] = useState<PrintJob[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [menu, setMenu] = useState<StoreItem[]>([]);
  const [sold, setSold] = useState({ count: 0, pesos: 0 });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    () =>
      api<{ pins: PinRequest[]; prints: PrintJob[]; orders: Order[]; menu: StoreItem[]; soldToday: { count: number; pesos: number } }>('/api/requests').then(
        (r) => (setPins(r.pins), setPrints(r.prints), setOrders(r.orders), setMenu(r.menu), setSold(r.soldToday), setLoaded(true)),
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
  const waitingOrders = orders.filter((o) => o.status === 'waiting').reverse();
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
              <p className="mt-1 text-sm">Ask the customer for their full name and birth date. Approve the new PIN only if they match what is shown here.</p>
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

      {(store || waitingOrders.length > 0) && (
        <Card>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{storeName} orders</h2>
            {sold.count > 0 && <span className="text-xs text-zinc-600">{sold.count} delivered today · {pesos(sold.pesos)}</span>}
          </div>
          {waitingOrders.length === 0 && <p className="mt-2 text-sm text-zinc-600">No orders waiting.</p>}
          <ul className="divide-y divide-zinc-200">
            {waitingOrders.map((o) => (
              <li key={o.id} className="py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="font-medium">{o.username} <span className="font-normal text-zinc-600">on {o.pcName}</span></p>
                  <p className="font-mono font-semibold">{pesos(o.total)}</p>
                </div>
                <ul className="mt-1 text-sm">
                  {o.lines.map((l, i) => (
                    <li key={i}>{l.qty}× {l.name} <span className="text-zinc-600">({pesos(l.price)})</span></li>
                  ))}
                </ul>
                {o.note && <p className="mt-1 text-sm [overflow-wrap:anywhere]">Note: {o.note}</p>}
                <p className="mt-0.5 text-xs text-zinc-600">{timeAgo(o.createdAt)} · collect {pesos(o.total)} at the counter</p>
                <div className="mt-2 flex gap-2">
                  <Button variant="primary" onClick={() => act(`/api/orders/${o.id}`, { status: 'delivered' })}>Delivered</Button>
                  <Button variant="danger" onClick={() => act(`/api/orders/${o.id}`, { status: 'cancelled' }, `Cancel ${o.username}'s order?`)}>Cancel</Button>
                </div>
              </li>
            ))}
          </ul>
          {store && <Menu items={menu} reload={load} storeName={storeName} />}
        </Card>
      )}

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

/** Staff manage what the sari-sari store sells, and what is in stock. */
function Menu({ items, reload, storeName }: { items: StoreItem[]; reload: () => void; storeName: string }) {
  const [open, setOpen] = useReactState(false);
  const [name, setName] = useReactState('');
  const [price, setPrice] = useReactState('');
  const [error, setError] = useReactState('');

  const add = async () => {
    const value = Number(price);
    if (!name.trim()) return setError('Type the item name.');
    if (!(value >= 0)) return setError('Type the price.');
    setError('');
    await api('/api/store/items', { method: 'POST', body: { name, price: value } }).then(
      () => (setName(''), setPrice(''), reload()),
      (e) => setError(e.message),
    );
  };
  const edit = (id: number, body: unknown) => api(`/api/store/items/${id}`, { method: 'POST', body }).then(reload, (e) => setError(e.message));

  return (
    <div className="mt-3 border-t border-zinc-200 pt-3">
      <button className="text-sm font-medium text-[var(--accent)]" onClick={() => setOpen(!open)}>
        {open ? 'Hide stock list' : `Edit stock list (${items.length})`}
      </button>
      {open && (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-zinc-600">Turn an item off when you run out. Prices are what you charge; {storeName} is paid in cash at the counter.</p>
          {items.map((it) => (
            <div key={it.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={it.in_stock === 1} title="In stock" onChange={(e) => edit(it.id, { inStock: e.target.checked })} />
              <input className="min-w-0 flex-1" defaultValue={it.name} onBlur={(e) => e.target.value.trim() && e.target.value !== it.name && edit(it.id, { name: e.target.value })} />
              <span>₱</span>
              <input className="w-20" inputMode="decimal" defaultValue={String(it.price)} onBlur={(e) => Number(e.target.value) !== it.price && edit(it.id, { price: Number(e.target.value) })} />
              <button className="text-zinc-500 hover:text-red-600" aria-label="Remove" onClick={() => api(`/api/store/items/${it.id}`, { method: 'DELETE' }).then(reload)}>✕</button>
            </div>
          ))}
          <div className="flex items-center gap-2 text-sm">
            <input className="min-w-0 flex-1" placeholder="New item (e.g. Coke mismo)" value={name} onChange={(e) => (setName(e.target.value), setError(''))} />
            <span>₱</span>
            <input className="w-20" inputMode="decimal" placeholder="0" value={price} onChange={(e) => (setPrice(e.target.value), setError(''))} onKeyDown={(e) => e.key === 'Enter' && add()} />
            <Button onClick={add}>Add</Button>
          </div>
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </div>
  );
}
