import { useEffect, useState } from 'react';
import { api, type ActivityEvent } from '../api';
import { Button, Card, ErrorText } from '../components/ui';
import { dateTime, minutesLabel } from '../format';

const LABELS: Record<string, string> = {
  unlock: 'Unlocked a PC without a customer',
  auto_lock: 'PC locked itself again',
  lock: 'Locked a PC',
  interruption: 'All PCs stopped responding',
  interruption_over: 'PCs came back',
  interrupted: 'A session was cut off',
  server_start: 'Server started',
  end_all: 'Ended all sessions',
  end_session: 'Ended a session',
  restart: 'Restarted a PC',
  restart_failed: 'A PC did not restart',
  shutdown: 'Shut down a PC',
  view_screen: 'Viewed a screen',
  free_minutes: 'Gave free minutes',
  free_minutes_refused: 'Tried to give more free minutes than allowed',
  remove_minutes: 'Removed minutes',
  reset_pin: 'Reset a PIN',
  approve_pin: 'Approved a new PIN',
  refuse_pin: 'Refused a new PIN',
  pin_request_failed: 'New PIN asked with wrong details',
  edit_details: "Changed a customer's name or birth date",
  printed: 'Printed a file',
  cancel_print: 'Cancelled a print',
  reopen_print: 'Put a print back in the list',
  order_delivered: 'Delivered a merienda order',
  order_cancelled: 'Cancelled a merienda order',
  store_add: 'Added a stock item',
  ban: 'Banned a customer',
  unban: 'Unbanned a customer',
  create_customer: 'Created a customer',
  settings: 'Changed settings',
  add_account: 'Added an admin account',
  remove_account: 'Removed an admin account',
  change_password: 'Changed a password',
  cash_count: 'Counted the cash',
  login: 'Logged in',
  login_failed: 'Failed login',
};

/** The ones worth a second look. */
const WATCH = new Set(['interruption', 'restart_failed', 'unlock', 'free_minutes', 'free_minutes_refused', 'reset_pin', 'edit_details', 'pin_request_failed', 'login_failed', 'remove_account']);

export function ActivityPage() {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [freeToday, setFreeToday] = useState<{ staff: string; minutes: number }[]>([]);
  const [onlyWatch, setOnlyWatch] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');

  const load = async (before?: number) => {
    try {
      const r = await api<{ events: ActivityEvent[]; freeToday: { staff: string; minutes: number }[] }>(`/api/activity${before ? `?before=${before}` : ''}`);
      setEvents((list) => (before ? [...list, ...r.events] : r.events));
      setFreeToday(r.freeToday);
      setMore(r.events.length === 100);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const shown = onlyWatch ? events.filter((e) => WATCH.has(e.action)) : events;

  return (
    <div className="space-y-4">
      <Card>
        <h2 className="text-sm font-semibold">Free minutes given today</h2>
        {freeToday.length === 0 && <p className="mt-1 text-sm text-zinc-600">None.</p>}
        <ul className="mt-1 space-y-1 text-sm">
          {freeToday.map((f) => (
            <li key={f.staff} className="flex justify-between">
              <span>{f.staff}</span>
              <span className="font-medium">{minutesLabel(Math.round(f.minutes))}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card flush>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-2">
          <h2 className="text-sm font-semibold">Activity log</h2>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={onlyWatch} onChange={(e) => setOnlyWatch(e.target.checked)} />
            Only what to check
          </label>
        </div>
        {shown.length === 0 && <p className="px-4 pb-4 text-sm text-zinc-600">Nothing here yet.</p>}
        <ul className="divide-y divide-zinc-200/70 text-sm">
          {shown.map((e) => (
            <li key={e.id} className="px-4 py-2.5">
              <div className="flex justify-between gap-3">
                <span className={WATCH.has(e.action) ? 'font-medium text-amber-900' : 'font-medium'}>{LABELS[e.action] ?? e.action}</span>
                <span className="shrink-0 text-xs text-zinc-600">{dateTime(e.at)}</span>
              </div>
              <p className="text-xs break-words text-zinc-600">
                {e.staff}
                {e.detail ? ` · ${e.detail}` : ''}
              </p>
            </li>
          ))}
        </ul>
        {more && (
          <div className="p-3">
            <Button className="w-full" onClick={() => load(events.at(-1)?.id)}>
              Load older
            </Button>
          </div>
        )}
      </Card>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
