import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, quote, type Customer, type CustomerDetail, type Settings, type Staff } from '../api';
import { Badge, Button, Card, ErrorText, Field, Modal } from '../components/ui';
import { birthday, dateTime, duration, END_REASONS, minutesLabel, pesos } from '../format';

export function CustomersPage({ settings, me }: { settings: Settings; me: Staff }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Customer[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => {
    api<Customer[]>(`/api/customers${q ? `?q=${encodeURIComponent(q)}` : ''}`).then(setList, () => undefined);
  }, [q]);

  useEffect(() => {
    const t = window.setTimeout(load, 200);
    return () => window.clearTimeout(t);
  }, [load]);

  return (
    <>
      <div className="mb-3 flex gap-2">
        <input className="min-w-0 flex-1" placeholder="Search username or name" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button variant="primary" onClick={() => setCreating(true)}>
          New
        </Button>
      </div>
      <Card flush className="divide-y divide-zinc-100">
        {list.length === 0 && <p className="p-4 text-sm text-zinc-600">No customers found.</p>}
        {list.map((c) => (
          <button key={c.id} onClick={() => setOpenId(c.id)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left ct-hover">
            <div className="min-w-0">
              <p className="truncate font-medium">
                {c.username}
                {c.fullName && <span className="font-normal text-zinc-600"> · {c.fullName}</span>}
              </p>
              <p className="text-xs text-zinc-600">{c.lastSeenAt ? `Last seen ${dateTime(c.lastSeenAt)}` : `Registered ${dateTime(c.createdAt)}`}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {c.banned && <Badge tone="red">Banned</Badge>}
              {!c.playing && !c.lastSeenAt && Date.now() - c.createdAt < 3_600_000 && <Badge tone="green">New</Badge>}
              {c.playing && <Badge tone="blue">Playing</Badge>}
              <span className="font-mono text-sm">{duration(c.balanceSec)}</span>
            </div>
          </button>
        ))}
      </Card>
      {openId !== null && <CustomerModal id={openId} settings={settings} me={me} onClose={() => setOpenId(null)} onChanged={load} />}
      {creating && (
        <NewCustomerModal
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            load();
            setOpenId(c.id);
          }}
        />
      )}
    </>
  );
}

function NewCustomerModal({ onClose, onCreated }: { onClose: () => void; onCreated: (c: Customer) => void }) {
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [fullName, setFullName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return setError('Username: 3 to 20 letters, numbers or _');
    if (!/^\d{4,6}$/.test(pin)) return setError('PIN: 4 to 6 digits');
    try {
      onCreated(await api<Customer>('/api/customers', { method: 'POST', body: { username, pin, fullName, birthDate } }));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Modal title="New customer" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Username">
          <input className="w-full" value={username} onChange={(e) => (setUsername(e.target.value), setError(''))} />
        </Field>
        <DetailFields fullName={fullName} birthDate={birthDate} onName={(v) => (setFullName(v), setError(''))} onDate={(v) => (setBirthDate(v), setError(''))} />
        <Field label="PIN (4–6 digits, the customer types it on the PC)">
          <input className="w-full" inputMode="numeric" value={pin} onChange={(e) => (setPin(e.target.value.replace(/\D/g, '')), setError(''))} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" className="w-full">
          Create
        </Button>
      </form>
    </Modal>
  );
}

function DetailFields({ fullName, birthDate, onName, onDate }: { fullName: string; birthDate: string; onName: (v: string) => void; onDate: (v: string) => void }) {
  return (
    <>
      <Field label="Full name">
        <input className="w-full" value={fullName} maxLength={60} autoComplete="off" onChange={(e) => onName(e.target.value)} />
      </Field>
      <Field label="Birth date">
        <input className="w-full" type="date" value={birthDate} onChange={(e) => onDate(e.target.value)} />
      </Field>
    </>
  );
}

/** Name and birth date, used to check who is asking when a PIN is forgotten. */
function Details({ c, onSave }: { c: CustomerDetail; onSave: (d: { fullName: string; birthDate: string }) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState(c.fullName ?? '');
  const [birthDate, setBirthDate] = useState(c.birthDate ?? '');
  if (editing) {
    return (
      <form
        className="space-y-3 rounded-xl ct-inset p-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await onSave({ fullName, birthDate })) setEditing(false);
        }}
      >
        <DetailFields fullName={fullName} birthDate={birthDate} onName={setFullName} onDate={setBirthDate} />
        <div className="flex gap-2">
          <Button variant="primary">Save details</Button>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="flex items-start justify-between gap-3 text-sm">
      <div className="min-w-0">
        <p className="font-medium">{c.fullName ?? 'No name yet'}</p>
        <p className="text-zinc-600">{c.birthDate ? `Born ${birthday(c.birthDate)} (${c.age} years old)` : 'Add a name and birth date so they can ask for a new PIN.'}</p>
      </div>
      <Button type="button" onClick={() => (setFullName(c.fullName ?? ''), setBirthDate(c.birthDate ?? ''), setEditing(true))}>
        {c.fullName ? 'Edit' : 'Add'}
      </Button>
    </div>
  );
}

const QUICK_PESOS = [15, 20, 30, 50, 100];

function CustomerModal({ id, settings, me, onClose, onChanged }: { id: number; settings: Settings; me: Staff; onClose: () => void; onChanged: () => void }) {
  const [c, setC] = useState<CustomerDetail | null>(null);
  const [mode, setMode] = useState<'pesos' | 'minutes'>('pesos');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [newPin, setNewPin] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(() => api<CustomerDetail>(`/api/customers/${id}`).then(setC, (e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);

  const value = Number(amount);
  const preview =
    mode === 'pesos' && value > 0
      ? (() => {
          const q = quote(value, settings);
          return `${minutesLabel(q.totalMinutes)}${q.bonusMinutes ? ` (includes ${q.bonusMinutes} min promo)` : ''}`;
        })()
      : mode === 'minutes' && amount && Number.isInteger(value)
        ? value < 0
          ? `Removes ${minutesLabel(-value)}, no charge`
          : `Adds ${minutesLabel(value)}, no charge`
        : '';

  const act = async (fn: () => Promise<unknown>, message: string) => {
    setError('');
    setDone('');
    try {
      await fn();
      setDone(message);
      await load();
      onChanged();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  };

  const topup = (e: FormEvent) => {
    e.preventDefault();
    if (!amount || !Number.isFinite(value) || value === 0) return setError(mode === 'pesos' ? 'Enter how much they paid.' : 'Enter minutes.');
    if (mode === 'pesos' && value < 0) return setError('Pesos cannot be negative.');
    if (mode === 'minutes' && !Number.isInteger(value)) return setError('Minutes must be a whole number.');
    if (mode === 'minutes' && !note.trim()) return setError('Type the reason. It goes in the log.');
    if (mode === 'pesos' && !window.confirm(`Load ${pesos(value)} for ${c?.username}? That is ${preview}.`)) return;
    act(
      () => api(`/api/customers/${id}/topup`, { method: 'POST', body: mode === 'pesos' ? { pesos: value, note } : { minutes: value, note } }),
      'Time loaded',
    ).then(() => (setAmount(''), setNote('')));
  };

  if (!c) {
    return (
      <Modal title="Customer" onClose={onClose}>
        <ErrorText>{error}</ErrorText>
      </Modal>
    );
  }

  return (
    <Modal title={c.username} onClose={onClose}>
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs text-zinc-600">Time left</p>
            <p className="font-mono text-2xl font-semibold">{duration(c.balanceSec)}</p>
          </div>
          <div className="flex gap-2">
            {c.banned && <Badge tone="red">Banned</Badge>}
            {c.playing && <Badge tone="blue">Playing now</Badge>}
          </div>
        </div>

        <Details key={c.id} c={c} onSave={(body) => act(() => api(`/api/customers/${id}/details`, { method: 'POST', body }), 'Details saved')} />

        <form onSubmit={topup} className="space-y-3 rounded-xl ct-inset p-3">
          <div className="flex gap-1 rounded-lg bg-zinc-200 p-1 text-sm">
            {(['pesos', 'minutes'] as const).map((m) => (
              <button
                type="button"
                key={m}
                onClick={() => (setMode(m), setAmount(''), setError(''))}
                className={`flex-1 rounded-md py-1.5 font-medium ${mode === m ? 'bg-white shadow-sm' : 'text-zinc-600'}`}
              >
                {m === 'pesos' ? 'Paid (₱)' : 'Adjust minutes'}
              </button>
            ))}
          </div>
          {mode === 'pesos' && (
            <div className="flex flex-wrap gap-2">
              {QUICK_PESOS.map((p) => (
                <Button type="button" key={p} onClick={() => (setAmount(String(p)), setError(''))} className={amount === String(p) ? 'outline-2 outline-[var(--accent)]' : ''}>
                  ₱{p}
                </Button>
              ))}
            </div>
          )}
          <input
            className="w-full"
            inputMode={mode === 'pesos' ? 'decimal' : 'numeric'}
            placeholder={mode === 'pesos' ? 'Amount paid in pesos' : 'Minutes (negative to remove)'}
            value={amount}
            onChange={(e) => (setAmount(e.target.value), setError(''))}
          />
          <input className="w-full" placeholder={mode === 'minutes' ? 'Reason (required)' : 'Note (optional)'} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          {mode === 'minutes' && me.role !== 'owner' && (
            <p className="text-xs text-zinc-600">You can give up to {settings.freeMinutesPerDay} free minutes a day in total.</p>
          )}
          {preview && <p className="text-sm text-zinc-600">{preview}</p>}
          <Button variant="primary" className="w-full">
            {mode === 'pesos' ? 'Load time' : 'Apply'}
          </Button>
        </form>

        <div className="grid grid-cols-2 gap-2">
          <div className="col-span-2 flex gap-2">
            <input
              className="min-w-0 flex-1"
              inputMode="numeric"
              placeholder="New PIN"
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
            />
            <Button
              type="button"
              onClick={() => {
                if (!/^\d{4,6}$/.test(newPin)) return setError('PIN: 4 to 6 digits');
                act(() => api(`/api/customers/${id}/pin`, { method: 'POST', body: { pin: newPin } }), 'PIN changed').then(() => setNewPin(''));
              }}
            >
              Reset PIN
            </Button>
          </div>
          <Button
            type="button"
            variant={c.banned ? 'secondary' : 'danger'}
            className="col-span-2"
            onClick={() => {
              if (!c.banned && !window.confirm(`Ban ${c.username}? If they are playing, their session ends now.`)) return;
              act(() => api(`/api/customers/${id}/ban`, { method: 'POST', body: { banned: !c.banned } }), c.banned ? 'Unbanned' : 'Banned');
            }}
          >
            {c.banned ? 'Unban' : 'Ban'}
          </Button>
        </div>

        {done && <p className="text-sm text-emerald-700">{done}.</p>}
        <ErrorText>{error}</ErrorText>

        <section>
          <h3 className="mb-2 text-sm font-semibold">Recent top-ups</h3>
          {c.topups.length === 0 && <p className="text-sm text-zinc-600">None yet.</p>}
          <ul className="space-y-1 text-sm">
            {c.topups.map((t) => (
              <li key={t.id} className="flex justify-between gap-2">
                <span className="text-zinc-600">
                  {dateTime(t.createdAt)} · {t.staff ?? '—'}
                  {t.note ? ` · ${t.note}` : ''}
                </span>
                <span className="shrink-0">
                  {t.pesos > 0 ? `${pesos(t.pesos)} · ` : ''}
                  {minutesLabel(Math.round(t.addedSec / 60))}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">Recent sessions</h3>
          {c.sessions.length === 0 && <p className="text-sm text-zinc-600">None yet.</p>}
          <ul className="space-y-1 text-sm">
            {c.sessions.map((s) => (
              <li key={s.id} className="flex justify-between gap-2">
                <span className="text-zinc-600">
                  {dateTime(s.startedAt)} · {s.pcName} · {s.endedAt ? END_REASONS[s.endReason ?? ''] ?? s.endReason : 'Playing'}
                </span>
                <span className="shrink-0 font-mono">{duration(s.usedSec)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Modal>
  );
}
