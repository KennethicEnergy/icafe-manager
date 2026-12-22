import { useEffect, useState, type FormEvent } from 'react';
import { api, type PublicShop } from '../api';
import { applyTheme } from '../theme';
import { Button, ErrorText, Field } from '../components/ui';
import { monitoringNotice } from '../format';

/** Opened by customers on their own phone (http://SERVER:4000/register, or the QR code at the counter). */
export function Register() {
  const [shop, setShop] = useState<PublicShop | null>(null);
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState('');

  useEffect(() => {
    api<PublicShop>('/api/public/shop').then(
      (s) => {
        setShop(s);
        applyTheme(s.theme, s.accent);
        document.title = `Sign up · ${s.shopName}`;
      },
      () => setError('Cannot reach the shop server. Check that you are on the shop Wi-Fi.'),
    );
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return setError('Username: 3 to 20 letters, numbers or _');
    if (!/^\d{4,6}$/.test(pin)) return setError('PIN: 4 to 6 digits');
    if (pin !== again) return setError('The two PINs are different.');
    setBusy(true);
    setError('');
    try {
      const result = await api<{ username: string }>('/api/public/register', { method: 'POST', body: { username, pin } });
      setCreated(result.username);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const notice = shop ? monitoringNotice(shop) : '';

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="ct-card w-full max-w-sm p-6">
        <p className="text-sm text-zinc-600">{shop?.shopName}</p>
        {created ? (
          <div className="space-y-3">
            <h1 className="text-xl font-semibold">You're in, {created}</h1>
            <p className="text-sm text-zinc-700">Pay at the counter and tell the staff your username. Then log in on any free PC.</p>
            {shop && <p className="text-sm text-zinc-700">₱{shop.ratePerHour} per hour. Unused time stays on your account.</p>}
          </div>
        ) : shop && !shop.allowRegistration ? (
          <>
            <h1 className="text-xl font-semibold">Sign-up is closed</h1>
            <p className="mt-2 text-sm text-zinc-700">Ask the staff at the counter to make your account.</p>
          </>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <h1 className="text-xl font-semibold">Create your account</h1>
            <Field label="Username (a nickname, not your full name)">
              <input className="w-full" autoComplete="off" autoCapitalize="none" maxLength={20} value={username} onChange={(e) => (setUsername(e.target.value.trim()), setError(''))} />
            </Field>
            <Field label="PIN (4 to 6 digits)">
              <input className="w-full" type="password" autoComplete="off" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => (setPin(e.target.value.replace(/\D/g, '')), setError(''))} />
            </Field>
            <Field label="PIN again">
              <input className="w-full" type="password" autoComplete="off" inputMode="numeric" maxLength={6} value={again} onChange={(e) => (setAgain(e.target.value.replace(/\D/g, '')), setError(''))} />
            </Field>
            {notice && <p className="text-xs text-zinc-600">{notice}</p>}
            <ErrorText>{error}</ErrorText>
            <Button variant="primary" className="w-full" disabled={busy || !shop}>
              {busy ? 'Creating…' : 'Create account'}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
