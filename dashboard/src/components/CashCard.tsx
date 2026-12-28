import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type CashCount } from '../api';
import { dateTime, pesos } from '../format';
import { Button, Card, ErrorText, Field } from './ui';

function differenceText(difference: number): string {
  if (difference === 0) return 'Matches';
  return difference < 0 ? `Short ${pesos(-difference)}` : `Over ${pesos(difference)}`;
}

/** Count the drawer at closing or when someone else takes over. Every count is kept. */
export function CashCard() {
  const [data, setData] = useState<{ since: number; counts: CashCount[] } | null>(null);
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');

  const load = useCallback(() => api<{ since: number; counts: CashCount[] }>('/api/cash').then(setData, (e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = Number(counted);
    if (counted === '' || !Number.isFinite(value) || value < 0) return setError('Enter the cash you counted.');
    if (!window.confirm(`Save a count of ${pesos(value)}? It cannot be changed afterwards.`)) return;
    try {
      const r = await api<{ expected: number; difference: number }>('/api/cash', { method: 'POST', body: { counted: value, note } });
      setResult(`${differenceText(r.difference)}. Sales were ${pesos(r.expected)}.`);
      setError('');
      setCounted('');
      setNote('');
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Card>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <h2 className="text-sm font-semibold">Cash count</h2>
          <p className="text-xs text-zinc-600">
            Count the cash from sales{data ? ` since ${dateTime(data.since)}` : ''}. Leave out the change you started with.
          </p>
        </div>
        <div className="grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
          <Field label="Cash counted (₱)">
            <input className="w-full" inputMode="decimal" value={counted} onChange={(e) => (setCounted(e.target.value), setError(''), setResult(''))} />
          </Field>
          <Field label="Note (optional)">
            <input className="w-full" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Button variant="primary">Save count</Button>
        </div>
        {result && <p className="text-sm font-medium">{result}</p>}
        <ErrorText>{error}</ErrorText>
      </form>
      {data && data.counts.length > 0 && (
        <ul className="mt-4 max-h-56 space-y-1.5 overflow-y-auto text-sm">
          {data.counts.map((c) => {
            const difference = Math.round((c.counted - c.expected) * 100) / 100;
            return (
              <li key={c.id} className="flex justify-between gap-3">
                <span className="min-w-0 truncate text-zinc-600">
                  {dateTime(c.createdAt)} · {c.staff} · counted {pesos(c.counted)}
                  {c.note ? ` · ${c.note}` : ''}
                </span>
                <span className={`shrink-0 font-medium ${difference < 0 ? 'text-red-700' : difference > 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
                  {differenceText(difference)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
