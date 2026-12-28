/**
 * The hub keeps track of every connected PC, every running session and every open dashboard.
 * The server is the only place time is counted: clients just show what the server tells them.
 */
import type { WebSocket } from 'ws';
import { config } from './config.js';
import { db, getSettings, transaction, type CustomerRow, type Settings } from './db.js';
import { verifySecret, safeEqual, PC_NAME_RE } from './security.js';
import { registerCustomer } from './customers.js';
import type { StaffUser } from './auth.js';
import { logActivity } from './activity.js';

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
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
const MAX_SITES = 200;
/** Skip frames for a dashboard that cannot keep up. */
const MAX_BUFFERED = 2 * 1024 * 1024;

export type EndReason = 'logout' | 'time_up' | 'staff' | 'offline' | 'banned';
export type PcAction = 'restart' | 'shutdown' | 'unlock' | 'lock';

interface PcConn {
  name: string;
  socket: WebSocket;
  ip: string;
  version: string;
  lastHeartbeat: number;
  /** When a maintenance unlock runs out, or null while locked or in use. */
  unlockedUntil: number | null;
  lastPingAt: number;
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
  /** Browser site in front right now. Site name only; memory only. */
  site: string | null;
  siteSince: number;
  sites: Map<string, { ms: number; lastAt: number }>;
}

interface Watch {
  pcName: string;
  viewId: number;
}

export interface PcSnapshot {
  name: string;
  online: boolean;
  ip: string | null;
  version: string | null;
  maintenance: boolean;
  unlockedUntil: number | null;
  lastSeenAt: number;
  viewing: boolean;
  session: { customerId: number; username: string; startedAt: number; remainingSec: number; site: string | null } | null;
}

const conns = new Map<string, PcConn>();
const active = new Map<string, ActiveSession>();
const adminSockets = new Map<WebSocket, StaffUser>();
/** Which PC each dashboard is viewing: one at a time. */
const watches = new Map<WebSocket, Watch>();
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

const chargeTx = (customerId: number, sessionId: number, deltaMs: number): number =>
  transaction(() => {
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
  endWatches(pcName, 'The session ended.');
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

  socket.on('message', (raw, isBinary) => {
    if (isBinary) {
      if (conn) forwardFrame(conn, raw as Buffer);
      return;
    }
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
        unlockedUntil: null,
        lastPingAt: 0,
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
        ...clientSettings(settings),
        session: session
          ? { username: session.username, remainingSec: Math.floor(getBalanceMs(session.customerId) / 1000) }
          : null,
      });
      if ([...watches.values()].some((w) => w.pcName === pcName)) send(socket, { type: 'watch', on: true });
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
      case 'web':
        handleWeb(conn, msg.site);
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
      endWatches(conn.name, 'The PC went offline.');
      broadcastSnapshot();
    }
  });
  socket.on('error', () => socket.close());
}

function handleRegister(conn: PcConn, username: string, pin: string): void {
  const fail = (message: string) => send(conn.socket, { type: 'registerError', message });
  if (!getSettings().allowRegistration) return fail('Sign-up is closed. Ask the staff to make your account.');
  const now = Date.now();
  const recent = (registrations.get(conn.name) ?? []).filter((t) => now - t < REGISTRATION_WINDOW_MS);
  if (recent.length >= REGISTRATIONS_PER_PC) return fail('Too many new accounts from this PC. Ask the staff.');
  const result = registerCustomer(username, pin);
  if (!result.ok) return fail(result.error);
  recent.push(now);
  registrations.set(conn.name, recent);
  send(conn.socket, { type: 'registerOk', username });
}

function handleLogin(conn: PcConn, username: string, pin: string): void {
  const fail = (message: string) => send(conn.socket, { type: 'loginError', message });
  if (active.has(conn.name)) return fail('This PC already has a session.');
  if (conn.unlockedUntil !== null) return fail('This PC is in maintenance mode.');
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
    site: null,
    siteSince: now,
    sites: new Map(),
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
    for (const conn of conns.values()) {
      if (conn.unlockedUntil === null) continue;
      if (now >= conn.unlockedUntil) {
        logActivity(null, 'auto_lock', conn.name);
        relock(conn);
      } else if (now - conn.lastPingAt >= TIME_PUSH_MS) {
        // An unlocked PC that stops hearing from us locks itself, so pulling the cable does not keep it open.
        conn.lastPingAt = now;
        send(conn.socket, { type: 'ping' });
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
        maintenance: conn !== undefined && conn.unlockedUntil !== null,
        unlockedUntil: conn?.unlockedUntil ?? null,
        viewing: [...watches.values()].some((w) => w.pcName === row.name),
        lastSeenAt: row.last_seen_at,
        session: session
          ? {
              customerId: session.customerId,
              username: session.username,
              startedAt: session.startedAt,
              remainingSec: Math.floor(getBalanceMs(session.customerId) / 1000),
              site: session.site,
            }
          : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function broadcastAdmins(message: Record<string, unknown>): void {
  for (const socket of adminSockets.keys()) send(socket, message);
}

export function broadcastSnapshot(): void {
  lastBroadcast = Date.now();
  if (adminSockets.size === 0) return;
  broadcastAdmins({ type: 'pcs', pcs: snapshot() });
}

export function addAdminSocket(socket: WebSocket, staff: StaffUser): void {
  adminSockets.set(socket, staff);
  send(socket, { type: 'pcs', pcs: snapshot() });
  socket.on('message', (raw, isBinary) => {
    if (isBinary) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg?.type === 'watch') startWatch(socket, staff, String(msg.pcName ?? ''));
    if (msg?.type === 'unwatch') stopWatch(socket);
  });
  socket.on('close', () => {
    stopWatch(socket);
    adminSockets.delete(socket);
  });
  socket.on('error', () => socket.close());
}

/** Cut off open dashboards when an account is removed or its password changes. */
export function closeStaffSockets(staffId: number): void {
  for (const [socket, staff] of adminSockets) if (staff.id === staffId) socket.close(4401, 'login required');
}

// ---------------------------------------------------------------------------
// Live view: only during a session, only while a dashboard has it open, never saved.
// ---------------------------------------------------------------------------

function startWatch(socket: WebSocket, staff: StaffUser, pcName: string): void {
  stopWatch(socket);
  const session = active.get(pcName);
  const refuse = (message: string) => send(socket, { type: 'watchEnded', pcName, message });
  if (!getSettings().liveView) return refuse('Live view is turned off in Settings.');
  if (!conns.has(pcName)) return refuse('That PC is offline.');
  if (!session) return refuse('Nobody is playing on that PC.');
  const viewId = Number(
    db
      .prepare(`INSERT INTO screen_views (staff_name, pc_name, customer_name, started_at) VALUES (?, ?, ?, ?)`)
      .run(staff.username, pcName, session.username, Date.now()).lastInsertRowid,
  );
  logActivity(staff, 'view_screen', describe(pcName));
  watches.set(socket, { pcName, viewId });
  sendToPc(pcName, { type: 'watch', on: true });
  broadcastSnapshot();
}

function stopWatch(socket: WebSocket): void {
  const watch = watches.get(socket);
  if (!watch) return;
  watches.delete(socket);
  db.prepare(`UPDATE screen_views SET ended_at = ? WHERE id = ?`).run(Date.now(), watch.viewId);
  if (![...watches.values()].some((w) => w.pcName === watch.pcName)) sendToPc(watch.pcName, { type: 'watch', on: false });
  broadcastSnapshot();
}

function endWatches(pcName: string | null, message: string): void {
  for (const [socket, watch] of [...watches]) {
    if (pcName !== null && watch.pcName !== pcName) continue;
    stopWatch(socket);
    send(socket, { type: 'watchEnded', pcName: watch.pcName, message });
  }
}

function forwardFrame(conn: PcConn, frame: Buffer): void {
  if (!active.has(conn.name) || frame[0] !== 0xff || frame[1] !== 0xd8) return; // JPEG only
  for (const [socket, watch] of watches) {
    if (watch.pcName === conn.name && socket.readyState === 1 && socket.bufferedAmount < MAX_BUFFERED) socket.send(frame);
  }
}

// ---------------------------------------------------------------------------
// Web activity: site names for the current session, in memory only
// ---------------------------------------------------------------------------

function countSiteTime(session: ActiveSession, now: number): void {
  if (session.site) {
    const entry = session.sites.get(session.site);
    if (entry) {
      entry.ms += now - session.siteSince;
      entry.lastAt = now;
    }
  }
  session.siteSince = now;
}

function handleWeb(conn: PcConn, value: unknown): void {
  const session = active.get(conn.name);
  if (!session || !getSettings().webActivity) return;
  const site = typeof value === 'string' && HOST_RE.test(value) ? value : null;
  const now = Date.now();
  countSiteTime(session, now);
  if (site && !session.sites.has(site)) {
    if (session.sites.size >= MAX_SITES) return;
    session.sites.set(site, { ms: 0, lastAt: now });
  }
  session.site = site;
  broadcastSnapshot();
}

export function sitesFor(pcName: string): { site: string; seconds: number; lastAt: number }[] {
  const session = active.get(pcName);
  if (!session) return [];
  countSiteTime(session, Date.now());
  return [...session.sites]
    .map(([site, s]) => ({ site, seconds: Math.floor(s.ms / 1000), lastAt: s.lastAt }))
    .sort((a, b) => b.lastAt - a.lastAt);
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

function relock(conn: PcConn): void {
  conn.unlockedUntil = null;
  send(conn.socket, { type: 'maintenance', on: false });
  broadcastSnapshot();
}

export function commandPc(pcName: string, action: PcAction, staff: StaffUser): string | null {
  const conn = conns.get(pcName);
  if (!conn) return 'That PC is offline.';
  switch (action) {
    case 'restart':
    case 'shutdown':
      logActivity(staff, action, describe(pcName));
      endSession(pcName, 'staff', { reboot: false });
      send(conn.socket, { type: 'command', action });
      return null;
    case 'unlock': {
      if (active.has(pcName)) return 'End the customer session first.';
      const ms = staff.role === 'owner' ? config.ownerUnlockMs : config.staffUnlockMs;
      conn.unlockedUntil = Date.now() + ms;
      conn.lastPingAt = Date.now();
      logActivity(staff, 'unlock', `${pcName} for ${Math.round(ms / 60_000)} min`);
      send(conn.socket, { type: 'maintenance', on: true });
      broadcastSnapshot();
      return null;
    }
    case 'lock':
      logActivity(staff, 'lock', describe(pcName));
      if (active.has(pcName)) endSession(pcName, 'staff');
      else relock(conn);
      return null;
  }
}

/** "PC03 (juan23)" while someone is playing, otherwise just the PC. */
function describe(pcName: string): string {
  const session = active.get(pcName);
  return session ? `${pcName} (${session.username})` : pcName;
}

export function endSessionByStaff(pcName: string, staff: StaffUser): boolean {
  if (active.has(pcName)) logActivity(staff, 'end_session', describe(pcName));
  return endSession(pcName, 'staff', { message: 'Your session was ended by the staff. Unused time is saved.' });
}

export function forgetPc(pcName: string): string | null {
  if (conns.has(pcName)) return 'Only offline PCs can be removed.';
  db.prepare(`DELETE FROM pcs WHERE name = ?`).run(pcName);
  broadcastSnapshot();
  return null;
}

/** What each PC needs to know about the shop's settings. */
function clientSettings(s: Settings) {
  return {
    shopName: s.shopName,
    ratePerHour: s.ratePerHour,
    theme: s.theme,
    accent: s.accent,
    allowRegistration: s.allowRegistration,
    webActivity: s.webActivity,
    liveView: s.liveView,
  };
}

export function onSettingsChanged(): void {
  const settings = getSettings();
  if (!settings.liveView) endWatches(null, 'Live view was turned off.');
  if (!settings.webActivity) {
    for (const session of active.values()) {
      session.site = null;
      session.sites.clear();
    }
  }
  for (const conn of conns.values()) send(conn.socket, { type: 'settings', ...clientSettings(settings) });
  broadcastSnapshot();
}

export function isCustomerActive(customerId: number): boolean {
  return sessionForCustomer(customerId) !== undefined;
}
