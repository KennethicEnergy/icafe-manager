import { useEffect, useState } from 'react';
import { api, type Summary } from '../api';
import { Card, ErrorText } from '../components/ui';
import { CashCard } from '../components/CashCard';
import { dateTime, minutesLabel, pesos } from '../format';

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <p className="text-xs text-zinc-600">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
    </Card>
  );
}

export function SalesPage() {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () => api<Summary>('/api/reports/summary').then(setData, (e) => setError(e.message));
    load();
    const t = window.setInterval(load, 30_000);
    return () => window.clearInterval(t);
  }, []);

  if (!data) return <ErrorText>{error}</ErrorText>;
  const max = Math.max(1, ...data.days.map((d) => d.pesos));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Sales today" value={pesos(data.today.pesos)} />
        <Stat label="Top-ups today" value={String(data.today.topups)} />
        <Stat label="Sessions today" value={String(data.today.sessions)} />
        <Stat label="Hours played today" value={data.today.hours.toFixed(1)} />
      </div>

      <CashCard />

      <Card>
        <h2 className="mb-3 text-sm font-semibold">Last 30 days</h2>
        {data.days.length === 0 && <p className="text-sm text-zinc-600">No sales yet.</p>}
        <ul className="space-y-2">
          {data.days.map((d) => (
            <li key={d.day} className="grid grid-cols-[5.5rem_1fr_4.5rem] items-center gap-3 text-sm">
              <span className="text-zinc-600">{new Date(`${d.day}T00:00:00`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', weekday: 'short' })}</span>
              <span className="h-2 rounded-full bg-zinc-100">
                <span className="block h-2 rounded-full ct-fill" style={{ width: `${(d.pesos / max) * 100}%` }} />
              </span>
              <span className="text-right font-medium">{pesos(d.pesos)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card flush>
        <h2 className="px-4 pt-4 text-sm font-semibold">Recent top-ups</h2>
        <ul className="divide-y divide-zinc-100 text-sm">
          {data.recent.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="min-w-0">
                <span className="font-medium">{t.customer}</span>
                <span className="block truncate text-xs text-zinc-600">
                  {dateTime(t.createdAt)} · by {t.staff ?? '—'}
                  {t.note ? ` · ${t.note}` : ''}
                </span>
              </span>
              <span className="shrink-0 text-right">
                {t.pesos > 0 ? pesos(t.pesos) : 'No charge'}
                <span className="block text-xs text-zinc-600">{minutesLabel(Math.round(t.addedSec / 60))}</span>
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
