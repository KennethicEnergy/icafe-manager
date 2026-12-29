// Runs the real CafeTimeClient.exe (test mode) against the real server on Windows and drives it like a customer.
// Usage: node client/tests/windows-e2e.mjs <publish folder> <output folder>
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const { WebSocket } = createRequire(path.join(root, 'server', 'package.json'))('ws');
const publish = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
fs.mkdirSync(out, { recursive: true });
const base = 'http://127.0.0.1:4000';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ui = (...args) =>
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'ui.ps1'), ...args], { encoding: 'utf8' }).trim();
const shot = (name) => ui('shot', path.join(out, `${name}.png`));
async function until(what, check, seconds = 20) {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await check();
    if (value) return value;
    await wait(500);
  }
  shot(`failed-${what.replace(/\W+/g, '-')}`);
  throw new Error(`Timed out: ${what}`);
}
let cookie = '';
async function call(url, method = 'GET', body) {
  const r = await fetch(base + url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie }, body: body && JSON.stringify(body) });
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  const data = await r.json();
  assert.ok(r.ok, `${method} ${url}: ${JSON.stringify(data)}`);
  return data;
}

const children = [];
try {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-'));
  const startServer = () => (children[0] = spawn('node', ['dist/index.js'], {
    cwd: path.join(root, 'server'),
    stdio: 'inherit',
    env: { ...process.env, CLIENT_KEY: 'ci-client-key', DATA_DIR: dataDir, OWNER_USERNAME: 'owner', OWNER_PASSWORD: 'ci-password' },
  }));
  startServer();
  await until('server up', () => fetch(`${base}/api/health`).then(() => true, () => false));
  await call('/api/auth/login', 'POST', { username: 'owner', password: 'ci-password' });

  fs.writeFileSync(path.join(publish, 'config.json'), JSON.stringify({ serverUrl: 'ws://127.0.0.1:4000/ws/client', clientKey: 'ci-client-key', pcName: 'PC01', testMode: true, restartTimeoutSec: 6 }));
  const startedAt = Date.now();
  children.push(spawn(path.join(publish, 'CafeTimeClient.exe'), { stdio: 'ignore' }));
  const pc = async () => (await call('/api/pcs')).find((p) => p.name === 'PC01');
  await until('PC online', async () => (await pc())?.online, 40);
  console.log('ok connected', Date.now() - startedAt, 'ms after start (checked every 500 ms)');

  await call('/api/settings', 'PUT', { shopName: "Ken's PC Shop", webActivity: true, liveView: true });
  for (const theme of ['classic', 'material', 'liquid-glass']) {
    await call('/api/settings', 'PUT', { theme });
    await wait(1500);
    shot(`lock-${theme}`);
  }
  assert.match(ui('exists', 'NoticeText'), /^yes .*view this screen/);
  console.log('ok themes and monitoring notice');

  await call('/api/settings', 'PUT', { allowRegistration: false });
  await until('sign-up hidden', () => ui('exists', 'SwitchModeButton') === 'no');
  await call('/api/settings', 'PUT', { allowRegistration: true });
  await until('sign-up shown', () => ui('exists', 'SwitchModeButton').startsWith('yes'));
  ui('invoke', 'SwitchModeButton');
  ui('set', 'UsernameBox', 'juan23');
  ui('set', 'PinBox', '1234');
  ui('set', 'ConfirmPinBox', '1234');
  shot('register');
  ui('invoke', 'SubmitButton');
  const customer = await until('registered', async () => (await call('/api/customers')).find((c) => c.username === 'juan23'));
  console.log('ok register on the lock screen');

  await call(`/api/customers/${customer.id}/topup`, 'POST', { pesos: 50 });
  await wait(1000);
  ui('set', 'PinBox', '1234');
  ui('invoke', 'SubmitButton');
  await until('logged in', async () => (await pc()).session?.username === 'juan23');
  console.log('ok log in');

  children.push(spawn('cmd', ['/c', 'start', 'msedge', '--no-first-run', '--start-maximized', `--user-data-dir=${path.join(os.tmpdir(), 'edge-ct')}`, 'https://example.com/some/page?private=1'], { stdio: 'ignore' }));
  await until('website seen', async () => (await pc()).session.site === 'example.com', 60);
  const sites = await call('/api/pcs/PC01/sites');
  assert.ok(sites.every((s) => !/[/?]/.test(s.site)), JSON.stringify(sites));
  console.log('ok website name only', JSON.stringify(sites));

  const admin = new WebSocket('ws://127.0.0.1:4000/ws/admin', { headers: { cookie } });
  const frames = [];
  admin.on('message', (d, binary) => binary && frames.push(d));
  await new Promise((r) => admin.on('open', r));
  admin.send(JSON.stringify({ type: 'watch', pcName: 'PC01' }));
  await until('three live pictures', () => frames.length >= 3);
  fs.writeFileSync(path.join(out, 'live-frame.jpg'), frames.at(-1));
  assert.match(ui('exists', 'ViewingText'), /^yes Staff is viewing/);
  ui('clicktop');
  await wait(800);
  shot('session-viewing');
  console.log('ok live view', frames.length, 'pictures,', Math.round(frames.at(-1).length / 1024), 'KB each');

  admin.send(JSON.stringify({ type: 'unwatch' }));
  await until('viewing notice gone', () => ui('exists', 'ViewingText') === 'no');
  await wait(1000); // pictures already on the way when we stopped
  const stopped = frames.length;
  await wait(3000);
  assert.equal(frames.length, stopped);
  shot('session');
  console.log('ok live view stops');

  children[0].kill();
  await wait(4000);
  startServer();
  await until('session carries on after a server restart', async () => (await pc().catch(() => null))?.session?.username === 'juan23', 40);
  assert.equal(ui('exists', 'UsernameBox'), 'no');
  console.log('ok session carries on after a server restart');

  await call('/api/pcs/PC01/end', 'POST');
  await until('locked again', () => ui('exists', 'UsernameBox').startsWith('yes'));
  assert.equal((await pc()).session, null);
  console.log('ok locks when the session ends');
  // Test mode never restarts, which is exactly a PC that Windows refused to restart.
  assert.match(ui('exists', 'StatusText'), /^yes .*restart/);
  await until('back to the log-in screen when the PC does not restart', () => ui('exists', 'StatusText') === 'no', 20);
  assert.match(ui('exists', 'MessageText'), /did not restart/);
  shot('restart-failed');
  assert.ok((await call('/api/activity')).events.some((e) => e.action === 'restart_failed' && e.detail.startsWith('PC01')));
  console.log('ok a PC that does not restart goes back to the log-in screen and is reported');
  admin.close();

  await wait(1000);
  await call('/api/pcs/PC01/command', 'POST', { action: 'unlock' });
  await until('unlocked for maintenance', () => ui('exists', 'UsernameBox') === 'no');
  await wait(1000);
  shot('maintenance');
  children[0].kill(); // like pulling the network cable
  await until('locks itself without the server', () => ui('exists', 'UsernameBox').startsWith('yes'), 90);
  console.log('ok unlocked PC locks itself when the server is gone');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  const log = path.join(process.env.ProgramData ?? '', 'CafeTime', 'client.log');
  if (fs.existsSync(log)) fs.copyFileSync(log, path.join(out, 'client.log'));
  for (const child of children) child.kill();
  try { execFileSync('taskkill', ['/f', '/im', 'msedge.exe', '/im', 'CafeTimeClient.exe'], { stdio: 'ignore' }); } catch { /* already closed */ }
  setTimeout(() => process.exit(), 1000);
}
