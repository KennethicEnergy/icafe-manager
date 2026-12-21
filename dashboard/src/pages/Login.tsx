import { useState, type FormEvent } from 'react';
import { api, type Staff } from '../api';
import { Button, ErrorText, Field } from '../components/ui';

export function Login({ onLogin }: { onLogin: (staff: Staff) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username || !password) return setError('Enter your username and password.');
    setBusy(true);
    setError('');
    try {
      onLogin(await api<Staff>('/api/auth/login', { method: 'POST', body: { username, password } }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 ring-1 ring-zinc-200">
        <div>
          <h1 className="text-xl font-semibold">CafeTime</h1>
          <p className="text-sm text-zinc-500">Staff login</p>
        </div>
        <Field label="Username">
          <input className="w-full" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label="Password">
          <input className="w-full" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" className="w-full" disabled={busy}>
          {busy ? 'Logging in…' : 'Log in'}
        </Button>
      </form>
    </div>
  );
}
