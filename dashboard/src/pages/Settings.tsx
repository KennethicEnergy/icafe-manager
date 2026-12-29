import { useEffect, useState, type FormEvent } from 'react';
import { api, quote, type Promo, type ScreenView, type Settings, type Staff, ROLE_NAMES } from '../api';
import { applyTheme, THEMES } from '../theme';
import { Button, Card, ErrorText, Field } from '../components/ui';
import { dateTime, minutesLabel, monitoringNotice } from '../format';

export function SettingsPage({ me, settings, onSaved }: { me: Staff; settings: Settings; onSaved: (s: Settings) => void }) {
  return (
    <div className="space-y-4">
      {me.role === 'owner' ? <ShopSettings settings={settings} onSaved={onSaved} /> : <RateInfo settings={settings} />}
      {me.role === 'owner' && settings.liveView && <ScreenViews />}
      {me.role === 'owner' && <StaffList me={me} />}
      <MyPassword me={me} />
    </div>
  );
}

function RateInfo({ settings }: { settings: Settings }) {
  return (
    <Card>
      <h2 className="text-sm font-semibold">Rates</h2>
      <p className="mt-1 text-sm text-zinc-600">₱{settings.ratePerHour} per hour. Only the super admin can change rates and promos.</p>
    </Card>
  );
}

function ShopSettings({ settings, onSaved }: { settings: Settings; onSaved: (s: Settings) => void }) {
  const [shopName, setShopName] = useState(settings.shopName);
  const [rate, setRate] = useState(String(settings.ratePerHour));
  const [promos, setPromos] = useState<{ minPesos: string; bonusMinutes: string }[]>(
    settings.promos.map((p) => ({ minPesos: String(p.minPesos), bonusMinutes: String(p.bonusMinutes) })),
  );
  const [rebootOnEnd, setRebootOnEnd] = useState(settings.rebootOnEnd);
  const [theme, setTheme] = useState(settings.theme);
  const [accent, setAccent] = useState(settings.accent);
  const [allowRegistration, setAllowRegistration] = useState(settings.allowRegistration);
  const [webActivity, setWebActivity] = useState(settings.webActivity);
  const [liveView, setLiveView] = useState(settings.liveView);
  const [forgotPin, setForgotPin] = useState(settings.forgotPin);
  const [printing, setPrinting] = useState(settings.printing);
  const [printEmail, setPrintEmail] = useState(settings.printEmail);
  const [topSpenders, setTopSpenders] = useState(settings.topSpenders);
  const [store, setStore] = useState(settings.store);
  const [storeName, setStoreName] = useState(settings.storeName);

  // Preview the look right away; leaving without saving puts the saved one back.
  useEffect(() => {
    applyTheme(theme, accent);
    return () => applyTheme(settings.theme, settings.accent);
  }, [theme, accent, settings]);
  const [freeMinutes, setFreeMinutes] = useState(String(settings.freeMinutesPerDay));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const ratePerHour = Number(rate);
    if (!(ratePerHour > 0)) return setError('Enter the price per hour.');
    const parsed: Promo[] = promos.map((p) => ({ minPesos: Number(p.minPesos), bonusMinutes: Number(p.bonusMinutes) }));
    if (parsed.some((p) => !(p.minPesos > 0) || !Number.isInteger(p.bonusMinutes) || p.bonusMinutes <= 0)) {
      return setError('Each promo needs a peso amount and whole bonus minutes.');
    }
    const freeMinutesPerDay = Number(freeMinutes);
    if (freeMinutes === '' || !Number.isInteger(freeMinutesPerDay) || freeMinutesPerDay < 0) return setError('Free minutes per day must be a whole number, or 0.');
    try {
      onSaved(await api<Settings>('/api/settings', { method: 'PUT', body: { shopName, ratePerHour, promos: parsed, rebootOnEnd, theme, accent, allowRegistration, webActivity, liveView, freeMinutesPerDay, forgotPin, printing, printEmail, store, storeName, topSpenders } }));
      setError('');
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const example = Number(rate) > 0 ? quote(50, { ...settings, ratePerHour: Number(rate), promos: promos.map((p) => ({ minPesos: Number(p.minPesos), bonusMinutes: Number(p.bonusMinutes) })) }) : null;

  return (
    <Card>
      <form onSubmit={save} className="space-y-4">
        <h2 className="text-sm font-semibold">Shop and rates</h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Shop name (shown on the PCs)">
            <input className="w-full" value={shopName} maxLength={40} onChange={(e) => setShopName(e.target.value)} />
          </Field>
          <Field label="Pesos per hour">
            <input className="w-full" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
        </div>
        {example && <p className="text-sm text-zinc-600">Example: ₱50 buys {minutesLabel(example.totalMinutes)}.</p>}

        <div>
          <p className="mb-2 text-xs font-medium text-zinc-600">Promos: paying at least ₱X adds free minutes (only the biggest promo that applies)</p>
          <div className="space-y-2">
            {promos.map((p, i) => (
              <div key={i} className="flex items-center gap-2 whitespace-nowrap text-sm">
                <span>₱</span>
                <input
                  className="w-16"
                  inputMode="decimal"
                  value={p.minPesos}
                  onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, minPesos: e.target.value } : x)))}
                />
                <span>or more →</span>
                <input
                  className="w-14"
                  inputMode="numeric"
                  value={p.bonusMinutes}
                  onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, bonusMinutes: e.target.value } : x)))}
                />
                <span>min free</span>
                <button type="button" className="ml-auto text-zinc-600 hover:text-red-600" onClick={() => setPromos(promos.filter((_, j) => j !== i))} aria-label="Remove promo">
                  ✕
                </button>
              </div>
            ))}
          </div>
          <Button type="button" variant="ghost" className="mt-2" onClick={() => setPromos([...promos, { minPesos: '', bonusMinutes: '' }])}>
            + Add promo
          </Button>
        </div>

        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1" checked={rebootOnEnd} onChange={(e) => setRebootOnEnd(e.target.checked)} />
          <span>
            Restart the PC when a session ends
            <span className="block text-xs text-zinc-600">On diskless PCs this wipes everything the last customer did.</span>
          </span>
        </label>

        <Field label="Free minutes each admin can give per day (0 = none). You have no limit.">
          <input className="w-24" inputMode="numeric" value={freeMinutes} onChange={(e) => setFreeMinutes(e.target.value.replace(/\D/g, ''))} />
        </Field>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-xs font-medium text-zinc-600">What customers can do on the rental PCs</legend>
          <Toggle label="Create an account" hint="On the lock screen. Asks for a full name and birth date. Off: only staff make accounts." checked={allowRegistration} onChange={setAllowRegistration} />
          <Toggle label="Ask for a new PIN" hint="&quot;Forgot your PIN?&quot; on the lock screen. You check their name and birth date in person, then approve." checked={forgotPin} onChange={setForgotPin} />
          <Toggle label="Print a file" hint="&quot;Print a file&quot; on the notch. Files land in Requests." checked={printing} onChange={setPrinting} />
          {printing && (
            <Field label="Email customers can send files to instead (empty = none)">
              <input className="w-full" type="email" value={printEmail} maxLength={100} placeholder="prints@example.com" onChange={(e) => setPrintEmail(e.target.value)} />
            </Field>
          )}
          <Toggle label="Order merienda" hint="Lets customers order snacks from the notch. Keep the stock list under Requests." checked={store} onChange={setStore} />
          {store && (
            <Field label="Name for it on the PCs">
              <input className="w-40" value={storeName} maxLength={30} placeholder="Merienda" onChange={(e) => setStoreName(e.target.value)} />
            </Field>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-xs font-medium text-zinc-600">Theme (lock screen, notch and this dashboard)</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {THEMES.map((t) => (
              <button
                type="button"
                key={t.id}
                aria-pressed={theme === t.id}
                onClick={() => (setTheme(t.id), setAccent(''))}
                className={`ct-inset rounded-xl p-3 text-left text-sm ${theme === t.id ? 'outline-2 outline-[var(--accent)]' : ''}`}
              >
                <span className="mb-2 block h-4 w-4 rounded-full" style={{ background: t.accent }} />
                <span className="block font-medium">{t.name}</span>
                <span className="block text-xs text-zinc-600">{t.hint}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="color"
                className="h-9 w-12 cursor-pointer"
                value={accent || THEMES.find((t) => t.id === theme)!.accent}
                onChange={(e) => setAccent(e.target.value)}
              />
              Shop color
            </label>
            {accent && (
              <Button type="button" variant="ghost" onClick={() => setAccent('')}>
                Use the theme's color
              </Button>
            )}
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-xs font-medium text-zinc-600">Monitoring (customers are told on the lock screen)</legend>
          <Toggle label="Show which website is open" hint="The site name only, such as youtube.com. Cleared when the session ends." checked={webActivity} onChange={setWebActivity} />
          <Toggle label="Let staff view a PC's screen" hint="Only during a session. The customer sees a notice, nothing is recorded, and each view is logged here." checked={liveView} onChange={setLiveView} />
          {(webActivity || liveView) && <p className="text-xs text-zinc-600">Customers will read: "{monitoringNotice({ webActivity, liveView })}"</p>}
          <Toggle label="Show a top-loaders board on the lock screen" hint="A short leaderboard of who loaded the most this month. Usernames are masked (e.g. ma**o)." checked={topSpenders} onChange={setTopSpenders} />
        </fieldset>

        <ErrorText>{error}</ErrorText>
        {saved && <p className="text-sm text-emerald-700">Saved. The PCs are updated.</p>}
        <Button variant="primary">Save</Button>
      </form>
    </Card>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        <span className="block text-xs text-zinc-600">{hint}</span>
      </span>
    </label>
  );
}

function ScreenViews() {
  const [views, setViews] = useState<ScreenView[]>([]);
  useEffect(() => {
    api<ScreenView[]>('/api/screen-views').then(setViews, () => undefined);
  }, []);
  return (
    <Card>
      <h2 className="mb-2 text-sm font-semibold">Who viewed which screen</h2>
      {views.length === 0 && <p className="text-sm text-zinc-600">No views yet.</p>}
      <ul className="max-h-60 space-y-1 overflow-y-auto text-sm">
        {views.map((v) => (
          <li key={v.id} className="flex justify-between gap-3">
            <span className="min-w-0 truncate">
              <strong className="font-medium">{v.staff}</strong> viewed {v.pcName} ({v.customer})
            </span>
            <span className="shrink-0 text-zinc-600">{v.endedAt ? dateTime(v.startedAt) : 'Now'}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function StaffList({ me }: { me: Staff }) {
  const [list, setList] = useState<(Staff & { createdAt: number })[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'staff' | 'owner'>('staff');
  const [error, setError] = useState('');

  const load = () => api<(Staff & { createdAt: number })[]>('/api/staff').then(setList, (e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return setError('Username: 3 to 20 letters, numbers or _');
    if (password.length < 8) return setError('Password: at least 8 characters.');
    try {
      await api('/api/staff', { method: 'POST', body: { username, password, role } });
      setUsername('');
      setPassword('');
      setError('');
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold">Admin accounts</h2>
      <ul className="mb-4 divide-y divide-zinc-100 text-sm">
        {list.map((s) => (
          <li key={s.id} className="flex items-center justify-between py-2">
            <span>
              {s.username} <span className="text-zinc-600">· {ROLE_NAMES[s.role]}</span>
            </span>
            {s.id !== me.id && (
              <button
                className="text-red-600 hover:underline"
                onClick={async () => {
                  if (!window.confirm(`Remove ${s.username}? They can no longer log in.`)) return;
                  await api(`/api/staff/${s.id}`, { method: 'DELETE' }).catch((err) => setError(err.message));
                  load();
                }}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <input placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
        <input placeholder="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <select value={role} onChange={(e) => setRole(e.target.value as 'staff' | 'owner')}>
          <option value="staff">Admin</option>
          <option value="owner">Super admin</option>
        </select>
        <Button>Add account</Button>
      </form>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

function MyPassword({ me }: { me: Staff }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < 8) return setError('Password: at least 8 characters.');
    try {
      await api(`/api/staff/${me.id}/password`, { method: 'POST', body: { password } });
      setDone(true);
      setError('');
      window.setTimeout(() => window.dispatchEvent(new Event('cafetime:logout')), 1500);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Card>
      <form onSubmit={save} className="space-y-3">
        <h2 className="text-sm font-semibold">Change my password</h2>
        <div className="flex gap-2">
          <input className="min-w-0 flex-1" type="password" autoComplete="new-password" placeholder="New password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <Button>Save</Button>
        </div>
        {done && <p className="text-sm text-emerald-700">Password changed. Log in again with the new one.</p>}
        <ErrorText>{error}</ErrorText>
      </form>
    </Card>
  );
}
