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
/** Waits for something to become true, however slow this machine is, and returns it (or the last value after the limit). */
async function until(check, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value || Date.now() > end) return value;
    await wait(20);
  }
}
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
  ws.json = (m) => ((ws.mark = ws.inbox.length), ws.send(JSON.stringify(m)));
  /** The answer of this type to the last thing sent with json(). */
  ws.reply = (type) => until(() => ws.inbox.slice(ws.mark).filter((m) => m.type === type).at(-1));
  await new Promise((res, rej) => (ws.on('open', res), ws.on('error', rej)));
  return ws;
}
async function pc(name) {
  const ws = await socket('/ws/client');
  ws.json({ type: 'hello', pcName: name, key: 'test-client-key', version: 'test' });
  await ws.reply('welcome');
  return ws;
}
async function customer(username, minutes) {
  const c = await call('/api/customers', 'POST', { username, pin: '1234' });
  if (minutes) await call(`/api/customers/${c.body.id}/topup`, 'POST', { minutes, note: 'test' });
  return c.body.id;
}
const pcRow = async (name) => (await call('/api/pcs')).body.find((p) => p.name === name);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);

async function startServer() {
  server = spawn('node', ['dist/index.js'], {
    cwd: root,
    env: { ...process.env, PORT, CLIENT_KEY: 'test-client-key', DATA_DIR: dataDir, OWNER_USERNAME: 'owner', OWNER_PASSWORD: 'test-password', STAFF_UNLOCK_MINUTES: '0.05', OWNER_UNLOCK_MINUTES: '60' },
    stdio: 'inherit',
  });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${base}/api/health`); break; } catch { await wait(100); }
  }
}
async function stopServer() {
  const gone = new Promise((r) => server.on('exit', r));
  server.kill();
  await gone;
}
before(async () => {
  await startServer();
  cookie = (await call('/api/auth/login', 'POST', { username: 'owner', password: 'test-password' })).cookie;
});
after(async () => {
  await stopServer();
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
  assert.equal((await until(() => p.last('settings'))).theme, 'liquid-glass');
  p.close();
});

test('register on a rental PC: starts with no time, limited per PC, can be closed', async () => {
  const p = await pc('T2');
  const register = async (username, pin = '1234') => {
    p.inbox.length = 0;
    p.json({ type: 'register', username, pin });
    const answer = await until(() => p.last('registerOk') ?? p.last('registerError'));
    return answer.type === 'registerOk' ? 'ok' : answer.message;
  };
  assert.equal(await register('ana'), 'ok');
  assert.match(await register('ANA'), /taken/);
  assert.match(await register('x'), /Username/);
  assert.match(await register('ana2', 'abcd'), /PIN/);
  assert.equal((await call('/api/customers')).body.find((c) => c.username === 'ana').balanceSec, 0);
  p.json({ type: 'login', username: 'ana', pin: '1234' });
  assert.match((await p.reply('loginError')).message, /No time left/);

  await call('/api/settings', 'PUT', { allowRegistration: false });
  assert.match(await register('late'), /closed/);
  await call('/api/settings', 'PUT', { allowRegistration: true });
  for (let i = 0; i < 4; i++) assert.equal(await register(`many${i}`), 'ok');
  assert.match(await register('many9'), /Too many/);
  p.close();
});

test('nothing but the shop name and look is public', async () => {
  assert.deepEqual(Object.keys((await call('/api/public/shop', 'GET', undefined, '')).body), ['shopName', 'theme', 'accent']);
  assert.equal((await call('/api/public/register', 'POST', { username: 'wifi', pin: '1234' }, '')).status, 404);
  assert.equal((await call('/api/customers', 'GET', undefined, '')).status, 401);
});

test('websites: site name only, only when on, gone after the session', async () => {
  await customer('webby', 60);
  const p = await pc('T3');
  p.json({ type: 'login', username: 'webby', pin: '1234' });
  await p.reply('loginOk');
  p.json({ type: 'web', site: 'youtube.com' });
  await wait(100);
  assert.equal((await pcRow('T3')).session.site, null);

  await call('/api/settings', 'PUT', { webActivity: true });
  p.json({ type: 'web', site: 'youtube.com' });
  assert.ok(await until(async () => (await pcRow('T3')).session.site === 'youtube.com'));
  await wait(1200);
  p.json({ type: 'web', site: 'https://mail.example.com/inbox?secret=1' });
  assert.ok(await until(async () => (await pcRow('T3')).session.site === null));
  const sites = (await call('/api/pcs/T3/sites')).body;
  assert.deepEqual(sites.map((s) => s.site), ['youtube.com']);
  assert.ok(sites[0].seconds >= 1, `${sites[0].seconds}`);
  assert.equal((await call('/api/pcs/T3/sites', 'GET', undefined, '')).status, 401);
  p.json({ type: 'logout' });
  await p.reply('lock');
  assert.deepEqual((await call('/api/pcs/T3/sites')).body, []);
  p.close();
});

test('live view: only when on and during a session, tells the PC, logs it, stops cleanly', async () => {
  await customer('viewed', 60);
  const p = await pc('T4');
  const admin = await socket('/ws/admin', { cookie });
  admin.json({ type: 'watch', pcName: 'T4' });
  assert.match((await admin.reply('watchEnded')).message, /turned off/);
  await call('/api/settings', 'PUT', { liveView: true });
  admin.json({ type: 'watch', pcName: 'T4' });
  assert.match((await admin.reply('watchEnded')).message, /Nobody/);

  p.json({ type: 'login', username: 'viewed', pin: '1234' });
  await p.reply('loginOk');
  p.send(JPEG); // nobody is watching yet
  admin.json({ type: 'watch', pcName: 'T4' });
  assert.ok(await until(() => p.last('watch')?.on === true));
  assert.equal(admin.frames.length, 0);
  p.send(JPEG);
  p.send(Buffer.from('<html>'));
  await until(() => admin.frames.length > 0);
  await wait(100); // time for a second one, which must not come
  assert.equal(admin.frames.length, 1);
  assert.equal((await pcRow('T4')).viewing, true);

  admin.json({ type: 'unwatch' });
  assert.ok(await until(() => p.last('watch').on === false));
  admin.json({ type: 'watch', pcName: 'T4' });
  assert.ok(await until(() => p.last('watch').on === true));
  await call('/api/pcs/T4/end', 'POST');
  assert.match((await admin.reply('watchEnded')).message, /session ended/);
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

const activity = async () => (await call('/api/activity')).body.events;
async function admin(username) {
  await call('/api/staff', 'POST', { username, password: 'password123', role: 'staff' });
  return (await call('/api/auth/login', 'POST', { username, password: 'password123' }, '')).cookie;
}

test('admins: free minutes need a reason and stop at the daily limit', async () => {
  const bro = await admin('bro');
  const id = await customer('freebie');
  const give = (minutes, note, who = bro) => call(`/api/customers/${id}/topup`, 'POST', { minutes, note }, who);
  assert.equal((await give(10, '')).status, 400);
  assert.equal((await call(`/api/customers/${id}/topup`, 'POST', { pesos: 1, minutes: 600, note: 'x' }, bro)).status, 400);
  assert.equal((await give(20, 'PC froze')).status, 200);
  assert.equal((await give(-20, 'undo')).status, 200); // taking it back does not reset the limit
  const refused = await give(11, 'more');
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /10 more free min/);
  assert.equal((await give(10, 'rest')).status, 200);
  assert.equal((await give(1, 'over')).status, 403);
  assert.equal((await give(120, 'owner gift', cookie)).status, 200);
  const log = (await call('/api/activity')).body;
  assert.deepEqual(log.freeToday.find((f) => f.staff === 'bro').minutes, 30);
  assert.ok(log.events.some((e) => e.action === 'free_minutes_refused' && e.staff === 'bro'));
});

test('admins cannot see the activity log or change the limit', async () => {
  const c = await admin('nosy');
  assert.equal((await call('/api/activity', 'GET', undefined, c)).status, 403);
  assert.equal((await call('/api/settings', 'PUT', { freeMinutesPerDay: 999 }, c)).status, 403);
  assert.equal((await call('/api/settings', 'PUT', { freeMinutesPerDay: 0 })).status, 200);
  const id = await customer('nobody');
  assert.equal((await call(`/api/customers/${id}/topup`, 'POST', { minutes: 1, note: 'x' }, c)).status, 403);
  await call('/api/settings', 'PUT', { freeMinutesPerDay: 30 });
});

test('maintenance unlock is logged, locks itself again, and keeps the PC informed', async () => {
  const c = await admin('fixer');
  const p = await pc('T5');
  assert.equal((await call('/api/pcs/T5/command', 'POST', { action: 'unlock' }, c)).status, 200);
  assert.ok(await until(() => p.last('maintenance')?.on === true));
  assert.ok((await pcRow('T5')).unlockedUntil > Date.now());
  assert.ok(await until(() => p.last('maintenance').on === false)); // after 0.05 min = 3 s
  assert.equal((await pcRow('T5')).maintenance, false);
  const mine = (await activity()).filter((e) => e.detail.startsWith('T5'));
  assert.deepEqual(mine.map((e) => [e.action, e.staff]), [['auto_lock', 'CafeTime'], ['unlock', 'fixer']]);
  await call('/api/pcs/T5/command', 'POST', { action: 'unlock' });
  await wait(6500);
  assert.equal((await pcRow('T5')).maintenance, true); // the super admin gets longer
  assert.ok(p.last('ping'));
  p.close();
});

test('PIN resets, bans, settings and account changes are logged', async () => {
  const id = await customer('logged');
  await call(`/api/customers/${id}/pin`, 'POST', { pin: '9999' });
  await call(`/api/customers/${id}/ban`, 'POST', { banned: true });
  await call('/api/settings', 'PUT', { ratePerHour: 20 });
  await call('/api/settings', 'PUT', { ratePerHour: 15 });
  const events = await activity();
  const has = (action, text) => assert.ok(events.some((e) => e.action === action && e.detail.includes(text)), `${action} ${text}`);
  has('reset_pin', 'logged');
  has('ban', 'logged');
  has('settings', 'ratePerHour: 15 → 20');
  has('add_account', 'fixer (admin)');
  assert.ok(!JSON.stringify(events).includes('9999'));
});

test('cash count compares with sales since the last count, and names survive a removed account', async () => {
  const c = await admin('cashier');
  await call('/api/cash', 'POST', { counted: 0 });
  const id = await customer('payer');
  await call(`/api/customers/${id}/topup`, 'POST', { pesos: 50 }, c);
  await call(`/api/customers/${id}/topup`, 'POST', { pesos: 20 }, c);
  assert.equal((await call('/api/cash', 'POST', { counted: '' }, c)).status, 400);
  assert.deepEqual((await call('/api/cash', 'POST', { counted: 60, note: 'short' }, c)).body, { expected: 70, counted: 60, difference: -10 });
  assert.equal((await call('/api/cash', 'POST', { counted: 0 }, c)).body.expected, 0);
  await call(`/api/staff/${(await call('/api/staff')).body.find((s) => s.username === 'cashier').id}`, 'DELETE');
  const recent = (await call('/api/reports/summary')).body.recent;
  assert.equal(recent.find((t) => t.customer === 'payer').staff, 'cashier');
});

const requests = async () => (await call('/api/requests')).body;
const signUp = async (p, more) => {
  p.json({ type: 'register', username: 'nina', pin: '1234', fullName: 'Ma. Niña dela Cruz', birthDate: '2011-02-28', ...more });
  const answer = await until(() => p.inbox.slice(p.mark).find((m) => m.type === 'registerOk' || m.type === 'registerError'));
  return answer.message ?? 'ok';
};
const forgot = async (p, more) => {
  p.json({ type: 'forgotPin', username: 'nina', pin: '8888', ...more });
  const answer = await until(() => p.inbox.slice(p.mark).find((m) => m.type.startsWith('forgotPin')));
  return answer.message ?? 'ok';
};

test('sign-up asks for a full name and a real birth date, and only staff see them', async () => {
  const p = await pc('R1');
  assert.match(await signUp(p, { fullName: 'Nina' }), /first and last name/);
  assert.match(await signUp(p, { fullName: '<b>Nina</b> Cruz' }), /first and last name/);
  assert.match(await signUp(p, { birthDate: '2011-02-30' }), /Birth date/);
  assert.match(await signUp(p, { birthDate: '2090-01-01' }), /year/);
  assert.equal(await signUp(p), 'ok');
  assert.ok(!JSON.stringify(p.inbox).includes('dela'));
  const c = (await call('/api/customers?q=dela%20cruz')).body[0];
  assert.deepEqual([c.username, c.fullName], ['nina', 'Ma. Niña dela Cruz']);
  const detail = (await call(`/api/customers/${c.id}`)).body;
  assert.equal(detail.birthDate, '2011-02-28');
  assert.ok(detail.age >= 14 && detail.age < 100);
  assert.equal((await call(`/api/customers/${c.id}/details`, 'POST', { fullName: 'Nina', birthDate: '2011-02-28' })).status, 400);
  assert.equal((await call(`/api/customers/${c.id}/details`, 'POST', { fullName: 'Nina Cruz', birthDate: '2011-02-28' }, '')).status, 401);
  p.close();
});

test('forgot PIN: customer asks, staff see the name and birth date and approve, guessing is limited', async () => {
  const c = await admin('approver');
  const id = (await call('/api/customers?q=nina')).body[0].id;
  await call(`/api/customers/${id}/topup`, 'POST', { minutes: 60, note: 'test' });
  const p = await pc('R2');
  const dashboard = await socket('/ws/admin', { cookie });
  // The customer only gives a username and the PIN they want; they do not type their name or birth date.
  assert.match(await forgot(p, { pin: '12' }), /4 to 6 digits/);
  assert.equal(await forgot(p), 'ok');
  assert.equal((await until(() => dashboard.last('alert'))).kind, 'pinRequest');

  const login = async (pin) => {
    p.json({ type: 'login', username: 'nina', pin });
    return (await until(() => p.inbox.slice(p.mark).find((m) => m.type.startsWith('login')))).type;
  };
  assert.equal(await login('8888'), 'loginError'); // not approved yet
  // Staff see who to check against, not the PIN.
  const [asked] = (await requests()).pins;
  assert.deepEqual([asked.username, asked.fullName, asked.birthDate, asked.pcName], ['nina', 'Ma. Niña dela Cruz', '2011-02-28', 'R2']);
  assert.equal(asked.age, (await call(`/api/customers/${id}`)).body.age);
  assert.ok(!JSON.stringify(asked).includes('8888') && !JSON.stringify(asked).includes('hash'));
  assert.equal((await call(`/api/pin-requests/${asked.id}`, 'POST', { approve: true }, '')).status, 401);
  assert.equal((await call(`/api/pin-requests/${asked.id}`, 'POST', { approve: true }, c)).status, 200);
  assert.match((await until(() => p.last('message'))).text, /new PIN works/);
  assert.equal(await login('1234'), 'loginError'); // old PIN gone
  assert.equal(await login('8888'), 'loginOk');
  p.json({ type: 'logout' });
  await p.reply('lock');

  // Refusing keeps the old PIN.
  assert.equal(await forgot(p, { pin: '7777' }), 'ok');
  assert.equal((await call(`/api/pin-requests/${(await requests()).pins[0].id}`, 'POST', { approve: false }, c)).status, 200);
  assert.equal(await login('7777'), 'loginError');

  // A made-up username gets the same answer and makes no request.
  assert.match(await forgot(p, { username: 'nosuchuser' }), /could not find/i);
  assert.equal((await requests()).pins.length, 0);

  for (let i = 0; i < 5; i++) await forgot(p, { username: 'nope' });
  assert.match(await forgot(p), /Too many tries/); // the PC is now rate-limited
  const log = await activity();
  assert.ok(log.some((e) => e.action === 'approve_pin' && e.staff === 'approver'));
  assert.ok(!JSON.stringify(log).includes('8888') && !JSON.stringify(log).includes('2011-02-28'));
  for (const sock of [p, dashboard]) sock.close();
});

test('printing: only from a PC in use, real files only, staff get it, customer is told', async () => {
  const id = await customer('printer', 60);
  const p = await pc('P1');
  const dashboard = await socket('/ws/admin', { cookie });
  const PDF = Buffer.from('%PDF-1.4 my school project');
  const sendFile = async (name, data, headers = {}) => {
    const r = await fetch(`${base}/api/pc/print`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-client-key': 'test-client-key', 'x-pc-name': 'P1', 'x-file-name': encodeURIComponent(name), 'x-copies': '2', 'x-color': '1', ...headers },
      body: data,
    });
    return { status: r.status, body: await r.json() };
  };
  assert.match((await sendFile('a.pdf', PDF)).body.error, /Log in/);
  p.json({ type: 'login', username: 'printer', pin: '1234' });
  await p.reply('loginOk');
  assert.equal((await sendFile('a.pdf', PDF, { 'x-client-key': 'wrong' })).status, 403);
  assert.equal((await sendFile('a.pdf', PDF, { 'x-pc-name': 'P9' })).status, 403);
  assert.match((await sendFile('virus.exe', Buffer.from('MZ'))).body.error, /PDF, Word/);
  assert.match((await sendFile('page.html', Buffer.from('<script>'))).body.error, /PDF, Word/);
  assert.match((await sendFile('fake.pdf', Buffer.from('<html>'))).body.error, /cannot be opened/);
  assert.match((await sendFile('a.pdf', Buffer.alloc(0))).body.error, /empty/);
  assert.match((await sendFile('a.pdf', PDF, { 'x-copies': '99' })).body.error, /Copies/);
  assert.equal((await requests()).prints.length, 0);

  const sent = await sendFile('..\\..\\Proyekto ñ "1".pdf', PDF, { 'x-note': encodeURIComponent('stapled po') });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal((await until(() => dashboard.last('alert'))).kind, 'print');
  assert.ok(await until(() => dashboard.last('pcs').requests === 1));
  const [job] = (await requests()).prints;
  assert.deepEqual([job.username, job.pcName, job.fileName, job.copies, job.color, job.note, job.status], ['printer', 'P1', 'Proyekto ñ 1.pdf', 2, true, 'stapled po', 'waiting']);

  assert.equal((await fetch(`${base}/api/prints/${job.id}/file`)).status, 401);
  const file = await fetch(`${base}/api/prints/${job.id}/file`, { headers: { cookie } });
  assert.deepEqual([file.headers.get('content-type'), file.headers.get('x-content-type-options')], ['application/pdf', 'nosniff']);
  assert.match(file.headers.get('content-disposition'), /^inline/);
  assert.equal(Buffer.from(await file.arrayBuffer()).toString(), PDF.toString());

  assert.equal((await call(`/api/prints/${job.id}`, 'POST', { status: 'printed' })).status, 200);
  assert.match((await until(() => p.last('message'))).text, /is printed/);
  assert.equal((await requests()).prints[0].status, 'printed');
  assert.equal((await call(`/api/prints/${job.id}`, 'POST', { status: 'waiting' })).status, 200); // paper jam

  const word = await sendFile('letter.docx', Buffer.from([0x50, 0x4b, 3, 4, 1, 2]));
  const attachment = await fetch(`${base}/api/prints/${word.body.id}/file`, { headers: { cookie } });
  assert.match(attachment.headers.get('content-disposition'), /^attachment/);
  await attachment.arrayBuffer();

  const big = await sendFile('big.pdf', Buffer.concat([PDF, Buffer.alloc(51 * 1024 * 1024)]), { connection: 'close' }).catch(() => ({ status: 413 }));
  assert.notEqual(big.status, 200);
  await call('/api/settings', 'PUT', { printing: false });
  assert.match((await sendFile('a.pdf', PDF)).body.error, /turned off/);
  assert.equal((await call('/api/settings', 'PUT', { printing: true, printEmail: 'not an email' })).status, 400);
  await call('/api/settings', 'PUT', { printing: true, printEmail: 'prints@example.com' });
  assert.equal((await until(() => p.last('settings')?.printEmail && p.last('settings'))).printEmail, 'prints@example.com');
  assert.ok(id);
  p.json({ type: 'logout' });
  await p.reply('lock');
  p.close();
  dashboard.close();
});

test('merienda: staff keep a stock list, orders use shop prices, only when turned on', async () => {
  const id = await customer('hungry', 60);
  const p = await pc('S1');
  const dashboard = await socket('/ws/admin', { cookie });
  const order = async (items, note) => {
    p.json({ type: 'order', items, note });
    return (await until(() => p.inbox.slice(p.mark).find((m) => m.type.startsWith('order')))) ?? { type: 'none' };
  };
  // Off by default.
  assert.match((await order([{ id: 1, qty: 1 }])).message, /./);
  await call('/api/settings', 'PUT', { store: true, storeName: 'Merienda' });

  const coke = (await call('/api/store/items', 'POST', { name: '  Coke mismo ', price: 25 })).body;
  assert.deepEqual([coke.name, coke.price, coke.in_stock], ['Coke mismo', 25, 1]);
  const chips = (await call('/api/store/items', 'POST', { name: 'Piattos', price: 18.5 })).body;
  assert.equal((await call('/api/store/items', 'POST', { name: 'Free?', price: -1 })).status, 400);
  assert.equal((await call('/api/store/items', 'POST', { name: '', price: 5 })).status, 400);
  assert.equal((await call('/api/store/items', 'POST', { name: 'Staff only?', price: 5 }, '')).status, 401);
  assert.ok(await until(() => p.last('settings')?.menu?.length === 2));

  p.json({ type: 'login', username: 'hungry', pin: '1234' });
  await p.reply('loginOk');
  // The price comes from the shop, not the PC. Out-of-stock and junk lines are dropped.
  await call(`/api/store/items/${chips.id}`, 'POST', { inStock: false });
  assert.ok(await until(() => p.last('settings').menu.length === 1));
  assert.match((await order([{ id: chips.id, qty: 1 }])).message, /no longer in stock/);
  const ok = await order([{ id: coke.id, qty: 2, price: 0 }, { id: 9999, qty: 1 }], 'Yelo pedeng extra');
  assert.equal(ok.type, 'orderOk');
  assert.equal(ok.total, 50);
  assert.equal((await until(() => dashboard.last('alert'))).kind, 'order');

  const [o] = (await call('/api/requests')).body.orders;
  assert.deepEqual([o.username, o.pcName, o.total, o.note, o.status], ['hungry', 'S1', 50, 'Yelo pedeng extra', 'waiting']);
  assert.deepEqual(o.lines, [{ name: 'Coke mismo', price: 25, qty: 2 }]);
  assert.ok(await until(() => dashboard.last('pcs').requests >= 1));

  assert.equal((await call(`/api/orders/${o.id}`, 'POST', { status: 'delivered' }, '')).status, 401);
  await call(`/api/orders/${o.id}`, 'POST', { status: 'delivered' });
  assert.match((await until(() => p.last('message'))).text, /on the way/);
  const after = (await call('/api/requests')).body;
  assert.equal(after.orders[0].status, 'delivered');
  assert.deepEqual([after.soldToday.count, after.soldToday.pesos], [1, 50]);

  // Editing the menu later does not change past orders.
  await call(`/api/store/items/${coke.id}`, 'POST', { price: 30, name: 'Coke 1.5L' });
  assert.equal((await call('/api/requests')).body.orders[0].lines[0].price, 25);
  await call(`/api/store/items/${chips.id}`, 'DELETE');
  assert.equal((await call('/api/requests')).body.menu.length, 1);

  await call('/api/settings', 'PUT', { store: false });
  assert.ok(await until(() => p.last('settings').menu.length === 0));
  assert.match((await order([{ id: coke.id, qty: 1 }])).message, /./);
  assert.ok(id);
  p.json({ type: 'logout' });
  await p.reply('lock');
  p.close();
  dashboard.close();
});

test('top loaders: masked names, only when turned on, refreshed after a payment', async () => {
  const mask = (n) => (n.length <= 2 ? n[0] + '*' : n.length <= 4 ? n[0] + '*'.repeat(n.length - 2) + n.slice(-1) : n.slice(0, 2) + '*'.repeat(Math.min(4, n.length - 3)) + n.slice(-1));
  const p = await pc('L1');
  assert.deepEqual(p.last('welcome').topLoaders, []); // off by default
  // Unique names and big amounts so these five top the board whatever else the test run loaded.
  const names = ['topmarko', 'tj9', 'topana', 'topbea', 'topcj'];
  const spend = [9000, 8000, 7000, 6000, 5000];
  const ids = {};
  for (let i = 0; i < names.length; i++) {
    ids[names[i]] = await customer(names[i]);
    await call(`/api/customers/${ids[names[i]]}/topup`, 'POST', { pesos: spend[i] });
  }
  await call('/api/settings', 'PUT', { topSpenders: true });
  const board = (await until(() => { const sx = p.last('settings'); return sx?.topLoaders?.length ? sx : null; })).topLoaders;
  assert.deepEqual(board.map((r) => r.name), names.map(mask)); // masked and in spend order
  assert.deepEqual(board.map((r) => r.pesos), spend);
  assert.deepEqual([mask('tj9'), mask('topana')], ['t*9', 'to***a']); // short and long names both masked
  assert.ok(!board.some((r) => names.includes(r.name))); // never a real username

  p.mark = p.inbox.length;
  await call(`/api/customers/${ids.topcj}/topup`, 'POST', { pesos: 9000 }); // now tops 18000
  assert.equal((await p.reply('settings')).topLoaders[0].name, mask('topcj'));
  // A free top-up (minutes, no pesos) is not a spend and does not push the board.
  p.mark = p.inbox.length;
  await call(`/api/customers/${ids.tj9}/topup`, 'POST', { minutes: 10, note: 'free' });
  await wait(200);
  assert.equal(p.inbox.slice(p.mark).filter((m) => m.type === 'settings').length, 0);
  await call('/api/settings', 'PUT', { topSpenders: false });
  p.close();
});

test('refuses to start with the example key or password', async () => {
  const start = (env) =>
    new Promise((resolve) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafetime-bad-'));
      const child = spawn('node', ['dist/index.js'], { cwd: root, env: { ...process.env, PORT: '4098', DATA_DIR: dir, OWNER_USERNAME: 'owner', ...env } });
      let text = '';
      child.stderr.on('data', (d) => (text += d));
      child.on('exit', (code) => resolve({ code, text }));
      setTimeout(() => child.kill(), 8000);
    });
  const key = await start({ CLIENT_KEY: 'change-me-to-a-long-random-string', OWNER_PASSWORD: 'fine-password' });
  assert.match(key.text, /CLIENT_KEY/);
  const password = await start({ CLIENT_KEY: 'a-proper-client-key', OWNER_PASSWORD: 'change-this-password' });
  assert.equal(password.code, 1);
  assert.match(password.text, /OWNER_PASSWORD/);
});

test('brownout: all PCs go silent together, customers are listed and keep their time', async () => {
  await customer('dark1', 60);
  await customer('dark2', 30);
  const a = await pc('B1');
  const b = await pc('B2');
  a.json({ type: 'login', username: 'dark1', pin: '1234' });
  b.json({ type: 'login', username: 'dark2', pin: '1234' });
  await a.reply('loginOk');
  await b.reply('loginOk');
  const admin = await socket('/ws/admin', { cookie });
  a.terminate();
  b.terminate();
  const event = await until(() => admin.last('pcs')?.interruption, 40_000);
  assert.equal(event.endedAt, null);
  assert.deepEqual(event.customers.map((c) => c.username).sort(), ['dark1', 'dark2']);

  // Power is back: the PC booted fresh, so nobody is on screen. The time off is not charged.
  const back = await socket('/ws/client');
  back.json({ type: 'hello', pcName: 'B1', key: 'test-client-key', version: '1.3.0', inSession: null });
  assert.equal((await back.reply('welcome')).session, null);
  assert.ok(await until(() => admin.last('pcs').interruption?.endedAt));
  const left = (await call('/api/customers?q=dark1')).body[0].balanceSec;
  assert.ok(left > 3590, `${left}`);
  back.json({ type: 'login', username: 'dark1', pin: '1234' });
  assert.equal((await back.reply('loginOk')).username, 'dark1');

  const ended = await call('/api/sessions/end-all', 'POST');
  assert.equal(ended.body.ended, 2); // dark1, and dark2 whose PC is still off
  assert.ok(await until(() => back.last('lock')?.reason === 'staff'));
  const actions = (await activity()).slice(0, 12).map((e) => e.action);
  for (const x of ['interruption', 'interruption_over', 'interrupted', 'end_all']) assert.ok(actions.includes(x), x);
  back.close();
  admin.close();
});

test('server restart: whoever is still on screen carries on, a rebooted PC does not', async () => {
  await customer('stay', 60);
  await customer('gone', 60);
  const hello = async (name, inSession) => {
    const ws = await socket('/ws/client');
    ws.json({ type: 'hello', pcName: name, key: 'test-client-key', version: '1.3.0', inSession });
    await ws.reply('welcome');
    return ws;
  };
  for (const [name, user] of [['R1', 'stay'], ['R2', 'gone']]) {
    const ws = await hello(name, null);
    ws.json({ type: 'login', username: user, pin: '1234' });
    await ws.reply('loginOk');
  }
  await stopServer();
  await startServer();
  const r1 = await hello('R1', 'stay');
  const r2 = await hello('R2', null);
  assert.equal(r1.last('welcome').session.username, 'stay');
  assert.equal(r2.last('welcome').session, null);
  r2.json({ type: 'login', username: 'stay', pin: '1234' });
  assert.match((await r2.reply('loginError')).message, /already logged in on R1/);
  r2.json({ type: 'login', username: 'gone', pin: '1234' });
  assert.equal((await r2.reply('loginOk')).username, 'gone');
  await call('/api/sessions/end-all', 'POST');
  r1.close();
  r2.close();
});

test('a short network drop does not end the session or charge for the gap', async () => {
  await customer('blip', 60);
  const connect = async (inSession) => {
    const ws = await socket('/ws/client');
    ws.json({ type: 'hello', pcName: 'N1', key: 'test-client-key', version: '1.3.0', inSession });
    await ws.reply('welcome');
    return ws;
  };
  const first = await connect(null);
  first.json({ type: 'login', username: 'blip', pin: '1234' });
  await first.reply('loginOk');
  first.terminate();
  await wait(8000);
  const again = await connect('blip');
  const session = again.last('welcome').session;
  assert.equal(session.username, 'blip');
  assert.ok(session.remainingSec >= 3595, `${session.remainingSec}`);
  again.json({ type: 'logout' });
  await again.reply('lock');
  again.close();
});
