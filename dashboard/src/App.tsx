import { useEffect, useState } from 'react';
import { api, type PublicShop, type Settings, type Staff } from './api';
import { useLive, type AlertKind, type StaffAlert } from './useLive';
import { applyTheme } from './theme';
import { Login } from './pages/Login';
import { PcsPage } from './pages/Pcs';
import { CustomersPage } from './pages/Customers';
import { RequestsPage } from './pages/Requests';
import { SalesPage } from './pages/Sales';
import { SettingsPage } from './pages/Settings';
import { InterruptionBanner } from './components/InterruptionBanner';
import { ActivityPage } from './pages/Activity';

type Tab = 'pcs' | 'customers' | 'requests' | 'sales' | 'activity' | 'settings';

const TABS: { id: Tab; label: string; superOnly?: boolean }[] = [
  { id: 'pcs', label: 'PCs' },
  { id: 'customers', label: 'Customers' },
  { id: 'requests', label: 'Requests' },
  { id: 'sales', label: 'Sales' },
  { id: 'activity', label: 'Activity', superOnly: true },
  { id: 'settings', label: 'Settings' },
];

const ALERT_TEXT: Record<AlertKind, string> = {
  callStaff: 'is calling staff',
  restartFailed: 'did not restart after a session. Restart it by hand when it is free',
  pinRequest: 'asks for a new PIN',
  print: 'sent a file to print',
  order: 'ordered merienda',
};

function AlertBanner({ alert: a, onDismiss }: { alert: StaffAlert; onDismiss: () => void }) {
  const [reply, setReply] = useState('');
  const [sent, setSent] = useState(false);
  const canReply = a.kind === 'callStaff';
  const send = async () => {
    if (!reply.trim()) return;
    try {
      await api(`/api/pcs/${encodeURIComponent(a.pcName)}/message`, { method: 'POST', body: { text: reply } });
      setSent(true);
      setTimeout(onDismiss, 1200);
    } catch {
      /* the PC may have gone offline; the banner stays so staff can go over */
    }
  };
  return (
    <div className="rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900">
      <div className="flex items-center justify-between gap-3">
        <span>
          <strong>{a.pcName}</strong> {ALERT_TEXT[a.kind]}{a.username ? ` (${a.username})` : ''} ·{' '}
          {new Date(a.at).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' })}
        </span>
        {a.kind === 'print' || a.kind === 'pinRequest' || a.kind === 'order' ? (
          <a href="#requests" onClick={onDismiss} className="shrink-0 font-medium underline">
            Open
          </a>
        ) : (
          <button onClick={onDismiss} className="shrink-0 font-medium underline">
            Done
          </button>
        )}
      </div>
      {canReply && !sent && (
        <div className="mt-2 flex gap-2">
          <input
            className="min-w-0 flex-1 bg-white"
            placeholder="Reply on their screen (e.g. Coming, one moment)"
            value={reply}
            maxLength={300}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
          />
          <button onClick={send} className="shrink-0 rounded-lg bg-amber-800 px-3 py-1.5 font-medium text-white">
            Send
          </button>
        </div>
      )}
      {sent && <p className="mt-2 text-xs">Reply sent to {a.pcName}.</p>}
    </div>
  );
}

function tabFromHash(): Tab {
  const id = location.hash.replace('#', '') as Tab;
  return TABS.some((t) => t.id === id) ? id : 'pcs';
}

export default function App() {
  const [me, setMe] = useState<Staff | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [dismissed, setDismissed] = useState(0);
  const live = useLive(Boolean(me));

  useEffect(() => {
    api<PublicShop>('/api/public/shop').then((s) => applyTheme(s.theme, s.accent), () => undefined);
    api<Staff>('/api/auth/me').then(setMe, () => setMe(null));
    const onLogout = () => setMe(null);
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('cafetime:logout', onLogout);
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('cafetime:logout', onLogout);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  useEffect(() => {
    if (me) api<Settings>('/api/settings').then(setSettings, () => undefined);
  }, [me]);

  useEffect(() => {
    if (settings) applyTheme(settings.theme, settings.accent);
  }, [settings]);

  if (me === undefined) return null;
  if (me === null) return <Login onLogin={setMe} />;

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setMe(null);
  };

  const tabs = TABS.filter((t) => !t.superOnly || me.role === 'owner');
  const busy = live.pcs.filter((p) => p.session).length;
  const online = live.pcs.filter((p) => p.online).length;

  return (
    <div className="mx-auto min-h-screen max-w-5xl pb-24 sm:pb-8">
      <header className="sticky top-0 z-40 ct-bar border-b px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold">{settings?.shopName ?? 'CafeTime'}</h1>
            <p className="text-xs text-zinc-600">
              {live.connected ? `${busy} in use · ${online} online` : 'Reconnecting…'} · {me.username}
            </p>
          </div>
          <nav className="hidden gap-1 sm:flex">
            {tabs.map((t) => (
              <a
                key={t.id}
                href={`#${t.id}`}
                className={`ct-btn px-3 py-2 text-sm font-medium ${tab === t.id ? 'ct-primary' : 'ct-hover text-zinc-700'}`}
              >
                {t.label}
                {t.id === 'requests' && <Count n={live.requests} />}
              </a>
            ))}
          </nav>
          <button onClick={logout} className="rounded-lg px-3 py-2 text-sm text-zinc-600 hover:bg-zinc-100">
            Log out
          </button>
        </div>
      </header>

      {live.alerts.length > 0 && (
        <div className="space-y-2 px-4 pt-3">
          {live.alerts.map((a) => (
            <AlertBanner key={a.id} alert={a} onDismiss={() => live.dismiss(a.id)} />
          ))}
        </div>
      )}

      {live.interruption && live.interruption.startedAt !== dismissed && (
        <InterruptionBanner event={live.interruption} onDismiss={() => setDismissed(live.interruption!.startedAt)} />
      )}

      <main className="px-4 pt-4">
        {tab === 'pcs' && <PcsPage pcs={live.pcs} me={me} live={live} settings={settings} />}
        {tab === 'customers' && settings && <CustomersPage settings={settings} me={me} />}
        {tab === 'requests' && <RequestsPage waiting={live.requests} printEmail={settings?.printing ? settings.printEmail : ''} store={settings?.store ?? false} storeName={settings?.storeName ?? 'Merienda'} />}
        {tab === 'sales' && <SalesPage />}
        {tab === 'activity' && me.role === 'owner' && <ActivityPage />}
        {tab === 'settings' && settings && <SettingsPage me={me} settings={settings} onSaved={setSettings} />}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-40 flex ct-bar border-t pb-[env(safe-area-inset-bottom)] sm:hidden">
        {tabs.map((t) => (
          <a key={t.id} href={`#${t.id}`} className={`flex-auto px-0.5 py-3 text-center text-xs font-medium ${tab === t.id ? 'text-zinc-900' : 'text-zinc-600'}`}>
            {t.label}
            {t.id === 'requests' && <Count n={live.requests} />}
          </a>
        ))}
      </nav>
    </div>
  );
}

function Count({ n }: { n: number }) {
  if (!n) return null;
  return <span className="ml-1 inline-flex min-w-5 justify-center rounded-full bg-red-700 px-1.5 text-xs font-semibold leading-5 text-white">{n}</span>;
}
