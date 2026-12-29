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
  ui('set', 'FullNameBox', 'Juan dela Cruz');
  ui('set', 'BirthDateBox', '1/5/2010');
  assert.match(ui('value', 'BirthDateBox'), /^01\/05\/2010$/);
  ui('set', 'PinBox', '1234');
  ui('set', 'ConfirmPinBox', '1234');
  shot('register');
  ui('invoke', 'SubmitButton');
  const customer = await until('registered', async () => (await call('/api/customers')).find((c) => c.username === 'juan23'));
  const born = await call(`/api/customers/${customer.id}`);
  assert.deepEqual([born.fullName, born.birthDate], ['Juan dela Cruz', '2010-01-05']);
  console.log('ok register on the lock screen');

  await call(`/api/customers/${customer.id}/topup`, 'POST', { pesos: 50 });
  await wait(1000);
  ui('set', 'PinBox', '1234');
  ui('invoke', 'SubmitButton');
  await until('logged in', async () => (await pc()).session?.username === 'juan23');
  console.log('ok log in');

  await call('/api/settings', 'PUT', { printEmail: 'prints@example.com' });
  const picker = 'Choose a file to print';
  const homework = path.join(out, 'Science homework.pdf');
  fs.writeFileSync(homework, '%PDF-1.4 homework');
  ui('clicktop');
  await until('print button', () => ui('exists', 'PrintButton').startsWith('yes'));
  shot('notch-open');
  ui('invoke', 'PrintButton');
  await until('print window', () => ui('exists', 'ChooseButton').startsWith('yes'));
  assert.match(ui('exists', 'EmailText'), /prints@example\.com/);
  ui('invoke', 'ChooseButton');
  await until('file picker', () => ui('picker', picker) === 'yes');
  ui('pick', picker, homework);
  await until('file chosen', () => ui('exists', 'FileText').includes('Science homework.pdf'));
  ui('set', 'CopiesBox', '2');
  ui('set', 'NoteBox', 'Stapled po, salamat ñ');
  await wait(500);
  shot('print');
  ui('invoke', 'SendButton');
  const print = await until('print request arrives', async () => (await call('/api/requests')).prints[0]);
  assert.deepEqual([print.fileName, print.copies, print.color, print.note, print.username], ['Science homework.pdf', 2, false, 'Stapled po, salamat ñ', 'juan23']);
  const file = await fetch(`${base}/api/prints/${print.id}/file`, { headers: { cookie } });
  assert.equal(await file.text(), '%PDF-1.4 homework');
  await until('customer sees it was sent', () => ui('exists', 'ResultText').includes('Sent!'));
  await call(`/api/prints/${print.id}`, 'POST', { status: 'printed' });
  await until('customer is told it is printed', () => ui('exists', 'StaffMessageText').includes('is printed'));
  await wait(500);
  shot('message');
  ui('invoke', 'MessageOkButton');
  ui('invoke', 'ClosePrintButton');
  await until('print window closed', () => ui('exists', 'ChooseButton') === 'no');
  console.log('ok print a file from the notch');

  // Merienda: staff add stock, the customer orders from the notch.
  await call('/api/settings', 'PUT', { store: true, storeName: 'Merienda' });
  const coke = await call('/api/store/items', 'POST', { name: 'Coke mismo', price: 25 });
  await call('/api/store/items', 'POST', { name: 'Piattos', price: 18 });
  ui('clicktop');
  await until('order button', () => ui('exists', 'OrderButton').startsWith('yes'));
  ui('invoke', 'OrderButton');
  await until('order window', () => ui('exists', 'TotalText').startsWith('yes'));
  await until('menu loaded', () => Number(ui('count', '+')) >= 2);
  ui('clickplus', 'Coke mismo'); // +1
  ui('clickplus', 'Coke mismo'); // +1 => 2
  await wait(300);
  assert.match(ui('exists', 'TotalText'), /50/);
  ui('set', 'NoteBox', 'Yelo please ñ');
  shot('order');
  ui('invoke', 'SendButton');
  const placed = await until('order arrives', async () => (await call('/api/requests')).orders[0]);
  assert.deepEqual([placed.total, placed.note, placed.lines[0].name, placed.lines[0].qty], [50, 'Yelo please ñ', 'Coke mismo', 2]);
  await until('customer sees it was sent', () => ui('exists', 'ResultText').includes('Order sent'));
  await call(`/api/orders/${placed.id}`, 'POST', { status: 'delivered' });
  await until('customer told it is coming', () => ui('exists', 'StaffMessageText').includes('on the way'));
  ui('invoke', 'MessageOkButton');
  assert.ok(coke.id);
  console.log('ok order merienda from the notch');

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

  // Leave the file picker open while the session ends: it must not stay on the locked PC.
  if (!ui('exists', 'PrintButton').startsWith('yes')) ui('clicktop');
  await until('print button again', () => ui('exists', 'PrintButton').startsWith('yes'));
  ui('invoke', 'PrintButton');
  await until('print window again', () => ui('exists', 'ChooseButton').startsWith('yes'));
  ui('invoke', 'ChooseButton');
  await until('file picker again', () => ui('picker', picker) === 'yes');
  await call('/api/pcs/PC01/end', 'POST');
  await until('file picker closed', () => ui('picker', picker) === 'no');
  assert.equal(ui('exists', 'ChooseButton'), 'no');
  console.log('ok the file picker closes when the PC locks');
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

  ui('invoke', 'ForgotButton');
  // The reset form asks only for the username and the new PIN; staff check the name and birth date in person.
  assert.equal(ui('exists', 'FullNameBox'), 'no');
  ui('set', 'UsernameBox', 'juan23');
  ui('set', 'PinBox', '5678');
  ui('set', 'ConfirmPinBox', '5678');
  await wait(300);
  shot('forgot-pin');
  ui('invoke', 'SubmitButton');
  const [asked] = await until('new PIN request arrives', async () => { const { pins } = await call('/api/requests'); return pins.length && pins; });
  assert.deepEqual([asked.username, asked.fullName, asked.birthDate], ['juan23', 'Juan dela Cruz', '2010-01-05']);
  await until('request sent message', () => ui('exists', 'MessageText').includes('Request sent'));
  await call(`/api/pin-requests/${asked.id}`, 'POST', { approve: true });
  await until('customer is told the PIN works', () => ui('exists', 'StaffMessageText').includes('new PIN works'));
  ui('invoke', 'MessageOkButton');
  ui('set', 'UsernameBox', 'juan23');
  ui('set', 'PinBox', '5678');
  ui('invoke', 'SubmitButton');
  await until('logged in with the new PIN', async () => (await pc()).session?.username === 'juan23');
  await call('/api/pcs/PC01/end', 'POST');
  await until('locked after the new PIN', async () => (await pc()).session === null && ui('exists', 'StatusText') === 'no', 30);
  console.log('ok forgot PIN: asked on the PC, approved by staff, works');

  // Top-loaders board on the lock screen (names masked).
  assert.equal(ui('exists', 'TopLoadersTitle'), 'no'); // off by default
  await call('/api/settings', 'PUT', { topSpenders: true });
  await call(`/api/customers/${customer.id}/topup`, 'POST', { pesos: 250 });
  await until('top-loaders board shows', () => ui('exists', 'TopLoadersTitle').startsWith('yes'));
  shot('top-loaders');
  await call('/api/settings', 'PUT', { topSpenders: false });
  console.log('ok top-loaders board on the lock screen');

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
