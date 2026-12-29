export function duration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function minutesLabel(minutes: number): string {
  const sign = minutes < 0 ? '−' : '';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h === 0) return `${sign}${m} min`;
  return m === 0 ? `${sign}${h} hr` : `${sign}${h} hr ${m} min`;
}

export function pesos(value: number): string {
  return `₱${value.toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;
}

export function dateTime(ms: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function timeAgo(ms: number): string {
  const sec = Math.floor((Date.now() - ms) / 1000);
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} hr ago`;
  return `${Math.floor(sec / 86400)} days ago`;
}

export const END_REASONS: Record<string, string> = {
  logout: 'Logged out',
  time_up: 'Time up',
  staff: 'Ended by staff',
  offline: 'PC went offline',
  banned: 'Banned',
  server_restart: 'Server restarted',
};

/** The same words the lock screen shows, so customers read one message everywhere. */
export function monitoringNotice(s: { webActivity: boolean; liveView: boolean }): string {
  if (s.webActivity && s.liveView) return 'While you play, staff can see which websites are open and can view this screen. You will see a notice when they do.';
  if (s.webActivity) return 'While you play, staff can see which websites are open.';
  if (s.liveView) return 'While you play, staff can view this screen. You will see a notice when they do.';
  return '';
}

export function clock(ms: number | null): string {
  return ms ? new Date(ms).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }) : '';
}

/** "2011-02-28" → "Feb 28, 2011" */
export function birthday(iso: string | null): string {
  return iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
}

export function fileSize(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}
