/**
 * The hub keeps track of every connected PC, every running session and every open dashboard.
 * The server is the only place time is counted: clients just show what the server tells them.
 */
import type { WebSocket } from 'ws';
import { config } from './config.js';
import { db, getSettings, type CustomerRow } from './db.js';
import { hashSecret, verifySecret, safeEqual, USERNAME_RE, PIN_RE, PC_NAME_RE } from './security.js';

/** Stop charging a session when its PC has been silent this long. */
const HEARTBEAT_GRACE_MS = 15_000;
/** End a session when its PC has been silent this long. The client locks itself at the same point. */
const OFFLINE_END_MS = 60_000;
/** How often each PC gets its remaining time re-synced. */
const TIME_PUSH_MS = 5_000;
const MAX_FAILED_PINS = 5;
const PIN_LOCK_MS = 5 * 60_000;
const REGISTRATIONS_PER_PC = 5;
const REGISTRATION_WINDOW_MS = 10 * 60_000;
const CALL_STAFF_COOLDOWN_MS = 30_000;

export type EndReason = 'logout' | 'time_up' | 'staff' | 'offline' | 'banned';
export type PcAction = 'restart' | 'shutdown' | 'unlock' | 'lock';

interface PcConn {
  name: string;
  socket: WebSocket;
  ip: string;
  version: string;
  lastHeartbeat: number;
  maintenance: boolean;
  lastCallStaff: number;
}

interface ActiveSession {
  sessionId: number;
  customerId: number;
  username: string;
  pcName: string;
  startedAt: number;
  lastChargeAt: number;
  lastPushAt: number;
}

export interface PcSnapshot {
  name: string;
  online: boolean;
  ip: string | null;
  version: string | null;
  maintenance: boolean;
  lastSeenAt: number;
  session: { customerId: number; username: string; startedAt: number; remainingSec: number } | null;
}

const conns = new Map<string, PcConn>();
const active = new Map<string, ActiveSession>();
const adminSockets = new Set<WebSocket>();
const registrations = new Map<string, number[]>();

function send(socket: WebSocket, message: Record<string, unknown>): void {
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
}

function sendToPc(pcName: string, message: Record<string, unknown>): boolean {
  const conn = conns.get(pcName);
  if (!conn) return false;
  send(conn.socket, message);
  return true;
}

function getCustomerByName(username: string): CustomerRow | undefined {
  return db.prepare(`SELECT * FROM customers WHERE username = ?`).get(username) as CustomerRow | undefined;
}

function getBalanceMs(customerId: number): number {
  const row = db.prepare(`SELECT balance_ms FROM customers WHERE id = ?`).get(customerId) as { balance_ms: number } | undefined;
  return row?.balance_ms ?? 0;
}

function sessionForCustomer(customerId: number): ActiveSession | undefined {
  for (const s of active.values()) if (s.customerId === customerId) return s;
  return undefined;
}

const chargeTx = db.transaction((customerId: number, sessionId: number, deltaMs: number) => {
  const balance = getBalanceMs(customerId);
  const charged = Math.min(deltaMs, balance);
  if (charged > 0) {
    db.prepare(`UPDATE customers SET balance_ms = balance_ms - ?, last_seen_at = ? WHERE id = ?`).run(charged, Date.now(), customerId);
    db.prepare(`UPDATE sessions SET used_ms = used_ms + ? WHERE id = ?`).run(charged, sessionId);
  }
  return balance - charged;
});

/** Charge a session for the time since its last charge, only while its PC is heard from. Returns the new balance. */
function charge(session: ActiveSession, now: number): number {
  const conn = conns.get(session.pcName);
  const heard = conn !== undefined && now - conn.lastHeartbeat <= HEARTBEAT_GRACE_MS;
  const delta = heard ? now - session.lastChargeAt : 0;
  session.lastChargeAt = now;
  return chargeTx(session.customerId, session.sessionId, Math.max(0, delta));
}

export function endSession(
  pcName: string,
  reason: EndReason,
  opts: { reboot?: boolean; message?: string } = {},
): boolean {
  const session = active.get(pcName);
  if (!session) return false;
  charge(session, Date.now());
  db.prepare(`UPDATE sessions SET ended_at = ?, end_reason = ? WHERE id = ?`).run(Date.now(), reason, session.sessionId);
  active.delete(pcName);
  const reboot = opts.reboot ?? getSettings().rebootOnEnd;
  sendToPc(pcName, { type: 'lock', reason, reboot, message: opts.message ?? null });
  broadcastSnapshot();
  return true;
}

// ---------------------------------------------------------------------------
// Client (PC) connections
// ---------------------------------------------------------------------------

export function handleClientSocket(socket: WebSocket, ip: string): void {
  let conn: PcConn | null = null;
  const helloTimer = setTimeout(() => {
    if (!conn) socket.close(4001, 'hello timeout');
  }, 10_000);

  socket.on('message', (raw) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const type = String(msg.type ?? '');

    if (!conn) {
      if (type !== 'hello') return socket.close(4002, 'hello first');
      const pcName = String(msg.pcName ?? '');
      const key = String(msg.key ?? '');
      if (!PC_NAME_RE.test(pcName) || !safeEqual(key, config.clientKey)) {
        send(socket, { type: 'error', message: 'Rejected: wrong client key or bad PC name.' });
        return socket.close(4003, 'rejected');
      }
      clearTimeout(helloTimer);
      const previous = conns.get(pcName);
      if (previous && previous.socket !== socket) previous.socket.close(4004, 'replaced by a newer connection');
      const now = Date.now();
      conn = {
        name: pcName,
        socket,
        ip,
        version: String(msg.version ?? '?').slice(0, 20),
        lastHeartbeat: now,
        maintenance: false,
        lastCallStaff: 0,
      };
      conns.set(pcName, conn);
      db.prepare(
        `INSERT INTO pcs (name, first_seen_at, last_seen_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
      ).run(pcName, now, now);
      const settings = getSettings();
      const session = active.get(pcName);
      if (session) session.lastChargeAt = now; // don't bill the gap before the reconnect
      send(socket, {
        type: 'welcome',
        pcName,
        shopName: settings.shopName,
        ratePerHour: settings.ratePerHour,
        session: session
          ? { username: session.username, remainingSec: Math.floor(getBalanceMs(session.customerId) / 1000) }
          : null,
      });
      broadcastSnapshot();
      return;
    }

    conn.lastHeartbeat = Date.now();
    switch (type) {
      case 'heartbeat':
        db.prepare(`UPDATE pcs SET last_seen_at = ? WHERE name = ?`).run(conn.lastHeartbeat, conn.name);
        break;
      case 'register':
        handleRegister(conn, String(msg.username ?? ''), String(msg.pin ?? ''));
        break;
      case 'login':
        handleLogin(conn, String(msg.username ?? '').trim(), String(msg.pin ?? ''));
        break;
      case 'logout':
        endSession(conn.name, 'logout');
        break;
      case 'callStaff':
        handleCallStaff(conn);
        break;
    }
  });

  socket.on('close', () => {
    clearTimeout(helloTimer);
    if (conn && conns.get(conn.name)?.socket === socket) {
      conns.delete(conn.name);
      broadcastSnapshot();
    }
  });
  socket.on('error', () => socket.close());
}

function handleRegister(conn: PcConn, username: string, pin: string): void {
  const fail = (message: string) => send(conn.socket, { type: 'registerError', message });
  const now = Date.now();
  const recent = (registrations.get(conn.name) ?? []).filter((t) => now - t < REGISTRATION_WINDOW_MS);
  if (recent.length >= REGISTRATIONS_PER_PC) return fail('Too many new accounts from this PC. Ask the staff.');
  if (!USERNAME_RE.test(username)) return fail('Username: 3 to 20 letters, numbers or _');
  if (!PIN_RE.test(pin)) return fail('PIN: 4 to 6 digits');
  if (getCustomerByName(username)) return fail('That username is taken.');
  db.prepare(`INSERT INTO customers (username, pin_hash, created_at) VALUES (?, ?, ?)`).run(username, hashSecret(pin), now);
  recent.push(now);
  registrations.set(conn.name, recent);
  send(conn.socket, { type: 'registerOk', username });
}

function handleLogin(conn: PcConn, username: string, pin: string): void {
  const fail = (message: string) => send(conn.socket, { type: 'loginError', message });
  if (active.has(conn.name)) return fail('This PC already has a session.');
  if (conn.maintenance) return fail('This PC is in maintenance mode.');
  const customer = getCustomerByName(username);
  if (!customer) return fail('Wrong username or PIN.');
  if (customer.banned) return fail('This account is banned. Talk to the staff.');
  const now = Date.now();
  if (customer.locked_until > now) {
    const minutes = Math.ceil((customer.locked_until - now) / 60_000);
    return fail(`Too many wrong PINs. Try again in ${minutes} min.`);
  }
  if (!verifySecret(pin, customer.pin_hash)) {
    const attempts = customer.failed_attempts + 1;
    if (attempts >= MAX_FAILED_PINS) {
      db.prepare(`UPDATE customers SET failed_attempts = 0, locked_until = ? WHERE id = ?`).run(now + PIN_LOCK_MS, customer.id);
      return fail('Too many wrong PINs. Account locked for 5 min.');
    }
    db.prepare(`UPDATE customers SET failed_attempts = ? WHERE id = ?`).run(attempts, customer.id);
    return fail('Wrong username or PIN.');
  }
  db.prepare(`UPDATE customers SET failed_attempts = 0, last_seen_at = ? WHERE id = ?`).run(now, customer.id);
  if (customer.balance_ms <= 0) return fail('No time left. Pay at the counter to load time.');
  const other = sessionForCustomer(customer.id);
  if (other) return fail(`You are already logged in on ${other.pcName}.`);

  const sessionId = Number(
    db.prepare(`INSERT INTO sessions (customer_id, pc_name, started_at) VALUES (?, ?, ?)`).run(customer.id, conn.name, now)
      .lastInsertRowid,
  );
  active.set(conn.name, {
    sessionId,
    customerId: customer.id,
    username: customer.username,
    pcName: conn.name,
    startedAt: now,
    lastChargeAt: now,
    lastPushAt: now,
  });
  send(conn.socket, { type: 'loginOk', username: customer.username, remainingSec: Math.floor(customer.balance_ms / 1000) });
  broadcastSnapshot();
}

function handleCallStaff(conn: PcConn): void {
  const now = Date.now();
  if (now - conn.lastCallStaff < CALL_STAFF_COOLDOWN_MS) return;
  conn.lastCallStaff = now;
  const session = active.get(conn.name);
  broadcastAdmins({ type: 'alert', kind: 'callStaff', pcName: conn.name, username: session?.username ?? null, at: now });
  send(conn.socket, { type: 'message', text: 'Staff has been called. Please wait.' });
}

// ---------------------------------------------------------------------------
// The clock: runs every second
// ---------------------------------------------------------------------------

let lastBroadcast = 0;

export function startClock(): NodeJS.Timeout {
  return setInterval(() => {
    const now = Date.now();
    for (const session of [...active.values()]) {
      const balance = charge(session, now);
      const conn = conns.get(session.pcName);
      if (balance <= 0) {
        endSession(session.pcName, 'time_up', { message: 'Your time is up. Thanks for playing!' });
      } else if (!conn || now - conn.lastHeartbeat > OFFLINE_END_MS) {
        endSession(session.pcName, 'offline');
      } else if (now - session.lastPushAt >= TIME_PUSH_MS) {
        session.lastPushAt = now;
        send(conn.socket, { type: 'time', remainingSec: Math.floor(balance / 1000) });
      }
    }
    if (now - lastBroadcast >= 2_000) broadcastSnapshot();
  }, 1_000);
}

// ---------------------------------------------------------------------------
// Dashboard side
// ---------------------------------------------------------------------------

export function snapshot(): PcSnapshot[] {
  const rows = db.prepare(`SELECT name, last_seen_at FROM pcs`).all() as { name: string; last_seen_at: number }[];
  return rows
    .map((row) => {
      const conn = conns.get(row.name);
      const session = active.get(row.name);
      return {
        name: row.name,
        online: conn !== undefined,
        ip: conn?.ip ?? null,
        version: conn?.version ?? null,
        maintenance: conn?.maintenance ?? false,
        lastSeenAt: row.last_seen_at,
        session: session
          ? {
              customerId: session.customerId,
              username: session.username,
              startedAt: session.startedAt,
              remainingSec: Math.floor(getBalanceMs(session.customerId) / 1000),
            }
          : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function broadcastAdmins(message: Record<string, unknown>): void {
  for (const socket of adminSockets) send(socket, message);
}

export function broadcastSnapshot(): void {
  lastBroadcast = Date.now();
  if (adminSockets.size === 0) return;
  broadcastAdmins({ type: 'pcs', pcs: snapshot() });
}

export function addAdminSocket(socket: WebSocket): void {
  adminSockets.add(socket);
  send(socket, { type: 'pcs', pcs: snapshot() });
  socket.on('close', () => adminSockets.delete(socket));
  socket.on('error', () => socket.close());
}

/** Call after a customer's balance changes from the dashboard, so a playing customer sees it at once. */
export function onBalanceChanged(customerId: number): void {
  const session = sessionForCustomer(customerId);
  if (!session) return;
  const balance = getBalanceMs(customerId);
  if (balance <= 0) {
    endSession(session.pcName, 'time_up', { message: 'Your time is up. Thanks for playing!' });
    return;
  }
  session.lastPushAt = Date.now();
  sendToPc(session.pcName, { type: 'time', remainingSec: Math.floor(balance / 1000) });
  broadcastSnapshot();
}

export function onCustomerBanned(customerId: number): void {
  const session = sessionForCustomer(customerId);
  if (session) endSession(session.pcName, 'banned', { message: 'This account was banned by the staff.' });
}

export function messagePc(pcName: string, text: string): boolean {
  return sendToPc(pcName, { type: 'message', text });
}

export function commandPc(pcName: string, action: PcAction): string | null {
  const conn = conns.get(pcName);
  if (!conn) return 'That PC is offline.';
  switch (action) {
    case 'restart':
    case 'shutdown':
      endSession(pcName, 'staff', { reboot: false });
      send(conn.socket, { type: 'command', action });
      return null;
    case 'unlock':
      if (active.has(pcName)) return 'End the customer session first.';
      conn.maintenance = true;
      send(conn.socket, { type: 'maintenance', on: true });
      broadcastSnapshot();
      return null;
    case 'lock':
      if (active.has(pcName)) {
        endSession(pcName, 'staff');
        return null;
      }
      conn.maintenance = false;
      send(conn.socket, { type: 'maintenance', on: false });
      broadcastSnapshot();
      return null;
  }
}

export function endSessionByStaff(pcName: string): boolean {
  return endSession(pcName, 'staff', { message: 'Your session was ended by the staff. Unused time is saved.' });
}

export function forgetPc(pcName: string): string | null {
  if (conns.has(pcName)) return 'Only offline PCs can be removed.';
  db.prepare(`DELETE FROM pcs WHERE name = ?`).run(pcName);
  broadcastSnapshot();
  return null;
}

export function pushSettingsToClients(): void {
  const settings = getSettings();
  for (const conn of conns.values()) {
    send(conn.socket, { type: 'settings', shopName: settings.shopName, ratePerHour: settings.ratePerHour });
  }
}

export function isCustomerActive(customerId: number): boolean {
  return sessionForCustomer(customerId) !== undefined;
}
