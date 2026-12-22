// End-to-end checks against a real server on a throwaway database. Run: npm run build && npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const PORT = 4099;
const base = `http://127.0.0.1:${PORT}`;
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafetime-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
let cookie;

async function call(url, method = 'GET', body, useCookie = cookie) {
  const r = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(useCookie ? { cookie: useCookie } : {}) },
    body: body && JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, body: json, text, cookie: r.headers.get('set-cookie')?.split(';')[0] };
}

async function socket(url, headers) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${url}`, { headers });
  ws.inbox = [];
  ws.frames = [];
  ws.on('message', (d, bin) => (bin ? ws.frames.push(d) : ws.inbox.push(JSON.parse(d))));
  ws.last = (type) => ws.inbox.filter((m) => m.type === type).at(-1);
  ws.json = (m) => ws.send(JSON.stringify(m));
  await new Promise((res, rej) => (ws.on('open', res), ws.on('error', rej)));
  return ws;
}
async function pc(name) {
  const ws = await socket('/ws/client');
  ws.json({ type: 'hello', pcName: name, key: 'test-key', version: 'test' });
  await wait(100);
  return ws;
}
async function customer(username, minutes) {
  const c = await call('/api/customers', 'POST', { username, pin: '1234' });
  if (minutes) await call(`/api/customers/${c.body.id}/topup`, 'POST', { minutes });
  return c.body.id;
}
const pcRow = async (name) => (await call('/api/pcs')).body.find((p) => p.name === name);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);

before(async () => {
  server = spawn('node', ['dist/index.js'], {
    cwd: root,
    env: { ...process.env, PORT, CLIENT_KEY: 'test-key', DATA_DIR: dataDir, OWNER_USERNAME: 'owner', OWNER_PASSWORD: 'test-password' },
    stdio: 'inherit',
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${base}/api/health`); break; } catch { await wait(100); }
  }
  cookie = (await call('/api/auth/login', 'POST', { username: 'owner', password: 'test-password' })).cookie;
});
after(async () => {
  const gone = new Promise((r) => server.on('exit', r));
  server.kill();
  await gone;
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('settings: monitoring starts off, bad themes and colors are refused', async () => {
  const s = (await call('/api/settings')).body;
  assert.deepEqual([s.theme, s.webActivity, s.liveView, s.allowRegistration], ['classic', false, false, true]);
  assert.equal((await call('/api/settings', 'PUT', { theme: 'nope' })).status, 400);
  assert.equal((await call('/api/settings', 'PUT', { accent: 'red;}' })).status, 400);
  const saved = await call('/api/settings', 'PUT', { theme: 'material', accent: '#FF6600' });
  assert.deepEqual([saved.body.theme, saved.body.accent, saved.body.ratePerHour], ['material', '#ff6600', 15]);
});

test('settings reach connected PCs', async () => {
  const p = await pc('T1');
  assert.equal(p.last('welcome').theme, 'material');
  await call('/api/settings', 'PUT', { theme: 'liquid-glass', accent: '' });
  await wait(100);
  assert.equal(p.last('settings').theme, 'liquid-glass');
  p.close();
});

test('phone sign-up: works, limits per phone, and can be closed', async () => {
  const signUp = (username, pin = '1234', ip) =>
    fetch(`${base}/api/public/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) },
      body: JSON.stringify({ username, pin }),
    });
  assert.equal((await signUp('ana')).status, 200);
  assert.equal((await signUp('ANA')).status, 400);
  assert.equal((await signUp('x')).status, 400);
  assert.equal((await signUp('ana2', 'abcd')).status, 400);
  for (let i = 0; i < 4; i++) assert.equal((await signUp(`many${i}`)).status, 200);
  assert.equal((await signUp('many9')).status, 429);
  assert.equal((await signUp('other', '1234', '10.0.0.9')).status, 200);
  const list = (await call('/api/customers')).body;
  assert.equal(list.find((c) => c.username === 'ana').balanceSec, 0);

  await call('/api/settings', 'PUT', { allowRegistration: false });
  assert.equal((await signUp('late', '1234', '10.0.0.8')).status, 403);
  const p = await pc('T2');
  p.json({ type: 'register', username: 'late', pin: '1234' });
  await wait(100);
  assert.match(p.last('registerError').message, /closed/);
  await call('/api/settings', 'PUT', { allowRegistration: true });
  p.json({ type: 'register', username: 'late', pin: '1234' });
  await wait(150);
  assert.equal(p.last('registerOk').username, 'late');
  p.close();
});

test('websites: site name only, only when on, gone after the session', async () => {
  await customer('webby', 60);
  const p = await pc('T3');
  p.json({ type: 'login', username: 'webby', pin: '1234' });
  await wait(150);
  p.json({ type: 'web', site: 'youtube.com' });
  await wait(100);
  assert.equal((await pcRow('T3')).session.site, null);

  await call('/api/settings', 'PUT', { webActivity: true });
  p.json({ type: 'web', site: 'youtube.com' });
  await wait(1200);
  assert.equal((await pcRow('T3')).session.site, 'youtube.com');
  p.json({ type: 'web', site: 'https://mail.example.com/inbox?secret=1' });
  await wait(100);
  assert.equal((await pcRow('T3')).session.site, null);
  const sites = (await call('/api/pcs/T3/sites')).body;
  assert.deepEqual(sites.map((s) => [s.site, s.seconds]), [['youtube.com', 1]]);
  assert.equal((await call('/api/pcs/T3/sites', 'GET', undefined, '')).status, 401);
  p.json({ type: 'logout' });
  await wait(100);
  assert.deepEqual((await call('/api/pcs/T3/sites')).body, []);
  p.close();
});

test('live view: only when on and during a session, tells the PC, logs it, stops cleanly', async () => {
  await customer('viewed', 60);
  const p = await pc('T4');
  const admin = await socket('/ws/admin', { cookie });
  admin.json({ type: 'watch', pcName: 'T4' });
  await wait(100);
  assert.match(admin.last('watchEnded').message, /turned off/);
  await call('/api/settings', 'PUT', { liveView: true });
  admin.json({ type: 'watch', pcName: 'T4' });
  await wait(100);
  assert.match(admin.last('watchEnded').message, /Nobody/);

  p.json({ type: 'login', username: 'viewed', pin: '1234' });
  await wait(150);
  p.send(JPEG); // nobody is watching yet
  admin.json({ type: 'watch', pcName: 'T4' });
  await wait(100);
  assert.equal(admin.frames.length, 0);
  assert.equal(p.last('watch').on, true);
  p.send(JPEG);
  p.send(Buffer.from('<html>'));
  await wait(100);
  assert.equal(admin.frames.length, 1);
  assert.equal((await pcRow('T4')).viewing, true);

  admin.json({ type: 'unwatch' });
  await wait(100);
  assert.equal(p.last('watch').on, false);
  admin.json({ type: 'watch', pcName: 'T4' });
  await wait(100);
  await call('/api/pcs/T4/end', 'POST');
  await wait(100);
  assert.match(admin.last('watchEnded').message, /session ended/);
  const log = (await call('/api/screen-views')).body;
  assert.equal(log.length, 2);
  assert.deepEqual([log[0].staff, log[0].customer], ['owner', 'viewed']);
  assert.ok(log.every((v) => v.endedAt));
  p.close();
  admin.close();
});

test('removed staff lose open dashboards; staff cannot change settings or read the view log', async () => {
  await call('/api/staff', 'POST', { username: 'joy', password: 'password123', role: 'staff' });
  const joy = (await call('/api/auth/login', 'POST', { username: 'joy', password: 'password123' }, '')).cookie;
  assert.equal((await call('/api/settings', 'PUT', { liveView: false }, joy)).status, 403);
  assert.equal((await call('/api/screen-views', 'GET', undefined, joy)).status, 403);
  const admin = await socket('/ws/admin', { cookie: joy });
  const closed = new Promise((r) => admin.on('close', r));
  const id = (await call('/api/staff')).body.find((s) => s.username === 'joy').id;
  await call(`/api/staff/${id}`, 'DELETE');
  assert.equal(await closed, 4401);
});

test('sign-up page and link are served', async (t) => {
  assert.match((await call('/api/signup-link')).body.url, /^http:\/\/.+:4099\/register$/);
  const page = await call('/register', 'GET', undefined, '');
  if (page.status === 404) return t.skip('dashboard not built');
  assert.match(page.text, /<div id="root">/);
});
