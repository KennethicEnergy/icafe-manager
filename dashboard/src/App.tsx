import { useEffect, useState } from 'react';
import { api, type Settings, type Staff } from './api';
import { useLive } from './useLive';
import { Login } from './pages/Login';
import { PcsPage } from './pages/Pcs';
import { CustomersPage } from './pages/Customers';
import { SalesPage } from './pages/Sales';
import { SettingsPage } from './pages/Settings';

type Tab = 'pcs' | 'customers' | 'sales' | 'settings';

const TABS: { id: Tab; label: string }[] = [
  { id: 'pcs', label: 'PCs' },
  { id: 'customers', label: 'Customers' },
  { id: 'sales', label: 'Sales' },
  { id: 'settings', label: 'Settings' },
];

function tabFromHash(): Tab {
  const id = location.hash.replace('#', '') as Tab;
  return TABS.some((t) => t.id === id) ? id : 'pcs';
}

export default function App() {
  const [me, setMe] = useState<Staff | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [settings, setSettings] = useState<Settings | null>(null);
  const live = useLive(Boolean(me));

  useEffect(() => {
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

  if (me === undefined) return null;
  if (me === null) return <Login onLogin={setMe} />;

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setMe(null);
  };

  const busy = live.pcs.filter((p) => p.session).length;
  const online = live.pcs.filter((p) => p.online).length;

  return (
    <div className="mx-auto min-h-screen max-w-5xl pb-24 sm:pb-8">
      <header className="sticky top-0 z-40 border-b border-zinc-200 bg-zinc-50/90 px-4 py-3 backdrop-blur">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold">{settings?.shopName ?? 'CafeTime'}</h1>
            <p className="text-xs text-zinc-500">
              {live.connected ? `${busy} in use · ${online} online` : 'Reconnecting…'} · {me.username}
            </p>
          </div>
          <nav className="hidden gap-1 sm:flex">
            {TABS.map((t) => (
              <a
                key={t.id}
                href={`#${t.id}`}
                className={`rounded-lg px-3 py-2 text-sm font-medium ${tab === t.id ? 'bg-zinc-900 text-white' : 'text-zinc-700 hover:bg-zinc-100'}`}
              >
                {t.label}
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
            <div key={a.id} className="flex items-center justify-between rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900">
              <span>
                <strong>{a.pcName}</strong> is calling staff{a.username ? ` (${a.username})` : ''} ·{' '}
                {new Date(a.at).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' })}
              </span>
              <button onClick={() => live.dismiss(a.id)} className="font-medium underline">
                Done
              </button>
            </div>
          ))}
        </div>
      )}

      <main className="px-4 pt-4">
        {tab === 'pcs' && <PcsPage pcs={live.pcs} me={me} />}
        {tab === 'customers' && settings && <CustomersPage settings={settings} />}
        {tab === 'sales' && <SalesPage />}
        {tab === 'settings' && settings && <SettingsPage me={me} settings={settings} onSaved={setSettings} />}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-zinc-200 bg-white pb-[env(safe-area-inset-bottom)] sm:hidden">
        {TABS.map((t) => (
          <a key={t.id} href={`#${t.id}`} className={`py-3 text-center text-sm font-medium ${tab === t.id ? 'text-zinc-900' : 'text-zinc-400'}`}>
            {t.label}
          </a>
        ))}
      </nav>
    </div>
  );
}
