/**
 * The hub keeps track of every connected PC, every running session and every open dashboard.
 * The server is the only place time is counted: clients just show what the server tells them.
 */
import type { WebSocket } from 'ws';
import { config } from './config.js';
import { db, getSettings, openSessions, transaction, type CustomerRow, type OpenSession, type Settings } from './db.js';
import { hashSecret, verifySecret, safeEqual, PC_NAME_RE, PIN_RE } from './security.js';
import { checkDetails, registerCustomer } from './customers.js';
import { waitingPrints } from './prints.js';
import { menuForClient, placeOrder, waitingOrders } from './store.js';
import { startOfMonth } from './reports.js';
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
/** Wrong guesses at someone's name and birth date, per PC and per account. */
const PIN_REQUEST_TRIES = 5;
const PIN_REQUEST_WINDOW_MS = 30 * 60_000;
const PIN_REQUEST_KEEP_MS = 24 * 3_600_000;
const CALL_STAFF_COOLDOWN_MS = 30_000;
/** A PC that has not been heard from this long (heartbeats come every 5 s) counts as silent. */
const SILENT_MS = 12_000;
/** PCs that went silent within this long of each other went down together. */
const TOGETHER_MS = 20_000;
/** After a server restart, how long PCs still showing a session have to pick it up again. Clients lock at 60 s. */
const RESUME_WINDOW_MS = 90_000;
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

export interface Interruption {
  startedAt: number;
  endedAt: number | null;
  pcs: number;
  customers: { pcName: string; username: string; remainingSec: number }[];
}

const conns = new Map<string, PcConn>();
const lastHeard = new Map<string, number>();
let interruption: Interruption | null = null;
/** Sessions from before a server restart, waiting for their PC. */
const resumable = new Map<string, OpenSession>();
const active = new Map<string, ActiveSession>();
const adminSockets = new Map<WebSocket, StaffUser>();
/** Which PC each dashboard is viewing: one at a time. */
const watches = new Map<WebSocket, Watch>();
const registrations = new Map<string, number[]>();
const pinRequestMisses = new Map<string, number[]>();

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
  if (reason === 'offline') {
    logActivity(null, 'interrupted', `${pcName} (${session.username}), ${timeText(getBalanceMs(session.customerId))} saved`);
  }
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
      lastHeard.set(pcName, now);
      const settings = getSettings();
      resumeOrClose(pcName, msg.inSession);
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
    lastHeard.set(conn.name, conn.lastHeartbeat);
    switch (type) {
      case 'heartbeat':
        db.prepare(`UPDATE pcs SET last_seen_at = ? WHERE name = ?`).run(conn.lastHeartbeat, conn.name);
        break;
      case 'register':
        handleRegister(conn, msg);
        break;
      case 'forgotPin':
        handleForgotPin(conn, msg);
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
      case 'order':
        handleOrder(conn, msg);
        break;
      case 'restartFailed': {
        const problem = String(msg.problem ?? '').slice(0, 100);
        logActivity(null, 'restart_failed', `${conn.name}: ${problem}`);
        alertStaff('restartFailed', conn.name, null);
        break;
      }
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

function handleRegister(conn: PcConn, msg: Record<string, unknown>): void {
  const username = String(msg.username ?? '');
  const fail = (message: string) => send(conn.socket, { type: 'registerError', message });
  if (!getSettings().allowRegistration) return fail('Sign-up is closed. Ask the staff to make your account.');
  const now = Date.now();
  const recent = (registrations.get(conn.name) ?? []).filter((t) => now - t < REGISTRATION_WINDOW_MS);
  if (recent.length >= REGISTRATIONS_PER_PC) return fail('Too many new accounts from this PC. Ask the staff.');
  // A PC still on a version before 1.4 does not ask for these.
  const details = msg.fullName === undefined ? null : checkDetails(msg.fullName, msg.birthDate);
  if (typeof details === 'string') return fail(details);
  const result = registerCustomer(username, String(msg.pin ?? ''), details);
  if (!result.ok) return fail(result.error);
  recent.push(now);
  registrations.set(conn.name, recent);
  send(conn.socket, { type: 'registerOk', username });
}

/** The customer asks for a reset and picks a new PIN; the staff approve it after checking who is asking. */
function handleForgotPin(conn: PcConn, msg: Record<string, unknown>): void {
  const fail = (message: string) => send(conn.socket, { type: 'forgotPinError', message });
  const username = String(msg.username ?? '').trim();
  const pin = String(msg.pin ?? '');
  if (!PIN_RE.test(pin)) return fail('PIN: 4 to 6 digits');
  const now = Date.now();
  const keys = [`pc ${conn.name}`, `account ${username.toLowerCase()}`];
  const misses = (key: string) => (pinRequestMisses.get(key) ?? []).filter((t) => now - t < PIN_REQUEST_WINDOW_MS);
  if (keys.some((key) => misses(key).length >= PIN_REQUEST_TRIES)) return fail('Too many tries. Please go to the counter.');
  const customer = getCustomerByName(username);
  if (!customer || customer.banned) {
    for (const key of keys) pinRequestMisses.set(key, [...misses(key), now]);
    logActivity(null, 'pin_request_failed', `${username.slice(0, 20)} on ${conn.name}`);
    // Same answer whether the account exists or not, so a username cannot be fished out.
    return fail('We could not find that. Go to the counter and the staff will help you.');
  }
  db.prepare(
    `INSERT INTO pin_requests (customer_id, pc_name, pin_hash, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(customer_id) DO UPDATE SET pc_name = excluded.pc_name, pin_hash = excluded.pin_hash, created_at = excluded.created_at`,
  ).run(customer.id, conn.name, hashSecret(pin), now);
  send(conn.socket, { type: 'forgotPinOk' });
  alertStaff('pinRequest', conn.name, customer.username);
  broadcastSnapshot();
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

function handleOrder(conn: PcConn, msg: Record<string, unknown>): void {
  const session = active.get(conn.name);
  if (!session) return send(conn.socket, { type: 'orderError', message: 'Log in first.' });
  if (!getSettings().store) return send(conn.socket, { type: 'orderError', message: 'Snacks are not available right now.' });
  const result = placeOrder(session.customerId, session.username, conn.name, msg.items, msg.note);
  if (typeof result === 'string') return send(conn.socket, { type: 'orderError', message: result });
  send(conn.socket, { type: 'orderOk', total: result.total });
  alertStaff('order', conn.name, session.username);
  broadcastSnapshot();
}

function handleCallStaff(conn: PcConn): void {
  const now = Date.now();
  if (now - conn.lastCallStaff < CALL_STAFF_COOLDOWN_MS) return;
  conn.lastCallStaff = now;
  const session = active.get(conn.name);
  alertStaff('callStaff', conn.name, session?.username ?? null);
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
      } else if (now - (lastHeard.get(session.pcName) ?? 0) > OFFLINE_END_MS) {
        // A dropped connection alone does not end a session: the PC has a minute to come back.
        endSession(session.pcName, 'offline');
      } else if (conn && now - session.lastPushAt >= TIME_PUSH_MS) {
        session.lastPushAt = now;
        send(conn.socket, { type: 'time', remainingSec: Math.floor(balance / 1000) });
      }
    }
    checkInterruption(now);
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

function waitingRequests(): number {
  db.prepare(`DELETE FROM pin_requests WHERE created_at < ?`).run(Date.now() - PIN_REQUEST_KEEP_MS);
  const pins = db.prepare(`SELECT COUNT(*) AS n FROM pin_requests`).get() as { n: number };
  return pins.n + waitingPrints() + waitingOrders();
}

export function broadcastAdmins(message: Record<string, unknown>): void {
  for (const socket of adminSockets.keys()) send(socket, message);
}

export function broadcastSnapshot(): void {
  lastBroadcast = Date.now();
  if (adminSockets.size === 0) return;
  broadcastAdmins({ type: 'pcs', pcs: snapshot(), interruption, requests: waitingRequests() });
}

export function addAdminSocket(socket: WebSocket, staff: StaffUser): void {
  adminSockets.set(socket, staff);
  send(socket, { type: 'pcs', pcs: snapshot(), interruption, requests: waitingRequests() });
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

/** A sound and a banner on every open dashboard. */
export function alertStaff(kind: 'callStaff' | 'restartFailed' | 'pinRequest' | 'print' | 'order', pcName: string, username: string | null): void {
  broadcastAdmins({ type: 'alert', kind, pcName, username, at: Date.now() });
}

export function sessionOn(pcName: string): { customerId: number; username: string } | null {
  const session = active.get(pcName);
  return session ? { customerId: session.customerId, username: session.username } : null;
}

/** Whether that PC is connected from this address. */
export function isPcAt(pcName: string, ip: string): boolean {
  return conns.get(pcName)?.ip === ip;
}

/** Shows a message on the PC where the customer is playing, if they are. */
export function messageCustomer(customerId: number, text: string): void {
  const session = sessionForCustomer(customerId);
  if (session) messagePc(session.pcName, text);
}

export function messagePc(pcName: string, text: string): boolean {
  return sendToPc(pcName, { type: 'message', text });
}

function timeText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

// ---------------------------------------------------------------------------
// Brownouts and restarts
// ---------------------------------------------------------------------------

/** Call once at startup. Returns how many sessions were running when the server stopped. */
export function prepareResume(): number {
  for (const s of openSessions()) resumable.set(s.pc_name, s);
  const count = resumable.size;
  setTimeout(() => {
    for (const s of [...resumable.values()]) closeStale(s);
  }, RESUME_WINDOW_MS).unref();
  return count;
}

function closeStale(s: OpenSession): void {
  resumable.delete(s.pc_name);
  db.prepare(`UPDATE sessions SET ended_at = ?, end_reason = 'server_restart' WHERE id = ?`).run(Date.now(), s.id);
}

/**
 * A PC says who is playing when it connects. Someone still on screen carries on, also after a server restart.
 * A PC that was switched off comes back with nobody, so its old session ends and the customer logs in with their PIN.
 */
function resumeOrClose(pcName: string, inSession: unknown): void {
  const old = resumable.get(pcName);
  if (old) {
    if (inSession === old.username && !sessionForCustomer(old.customer_id) && !active.has(pcName)) {
      const now = Date.now();
      resumable.delete(pcName);
      active.set(pcName, {
        sessionId: old.id,
        customerId: old.customer_id,
        username: old.username,
        pcName,
        startedAt: old.started_at,
        lastChargeAt: now,
        lastPushAt: now,
        site: null,
        siteSince: now,
        sites: new Map(),
      });
    } else {
      closeStale(old);
    }
  }
  // Clients before v1.3 do not send inSession; their session carries on as it always did.
  if (inSession === null && active.has(pcName)) {
    active.get(pcName)!.lastChargeAt = Date.now(); // the time it was off is not charged
    endSession(pcName, 'offline', { reboot: false, message: 'This PC was switched off. Your time is saved. Log in again to continue.' });
  }
}

/** When every PC goes silent together while people were playing, it is a brownout or the switch, not one bad PC. */
function checkInterruption(now: number): void {
  if (lastHeard.size === 0) return;
  const latest = Math.max(...lastHeard.values());
  if (now - latest <= SILENT_MS) {
    if (interruption && interruption.endedAt === null) {
      interruption.endedAt = latest;
      logActivity(null, 'interruption_over', `after ${Math.max(1, Math.round((latest - interruption.startedAt) / 60_000))} min`);
      broadcastSnapshot();
    }
    return;
  }
  if (interruption && interruption.startedAt === latest) return;
  const lost = [...lastHeard].filter(([, at]) => latest - at <= TOGETHER_MS).map(([name]) => name);
  const customers = lost
    .flatMap((name) => active.get(name) ?? [])
    .map((s) => ({ pcName: s.pcName, username: s.username, remainingSec: Math.floor(getBalanceMs(s.customerId) / 1000) }));
  if (lost.length < 2 || customers.length === 0) return;
  interruption = { startedAt: latest, endedAt: null, pcs: lost.length, customers };
  logActivity(
    null,
    'interruption',
    `${lost.length} PCs. Playing: ${customers.map((c) => `${c.username} on ${c.pcName} (${timeText(c.remainingSec * 1000)} left)`).join(', ')}`,
  );
  broadcastSnapshot();
}

export function endAllSessions(staff: StaffUser): number {
  const names = [...active.keys()];
  if (names.length === 0) return 0;
  logActivity(staff, 'end_all', names.map(describe).join(', '));
  for (const name of names) endSession(name, 'staff', { message: 'All sessions were ended by the staff. Your unused time is saved.' });
  return names.length;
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
  lastHeard.delete(pcName);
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
    forgotPin: s.forgotPin,
    printing: s.printing,
    printEmail: s.printEmail,
    store: s.store,
    storeName: s.storeName,
    menu: s.store ? menuForClient() : [],
    topLoaders: s.topSpenders ? topLoaders() : [],
  };
}

export function pushMenuChange(): void {
  onSettingsChanged();
}
/** The top payers this month, names masked so the board is fun but not nosy. */
function topLoaders(): { name: string; pesos: number }[] {
  const rows = db
    .prepare(
      `SELECT c.username AS name, SUM(t.pesos) AS pesos FROM topups t JOIN customers c ON c.id = t.customer_id
       WHERE t.created_at >= ? AND t.pesos > 0 GROUP BY c.id ORDER BY pesos DESC, c.id LIMIT 5`,
    )
    .all(startOfMonth()) as { name: string; pesos: number }[];
  return rows.map((r) => ({ name: maskName(r.name), pesos: Math.round(r.pesos) }));
}

function maskName(name: string): string {
  if (name.length <= 2) return name[0] + '*';
  if (name.length <= 4) return name[0] + '*'.repeat(name.length - 2) + name.slice(-1);
  return name.slice(0, 2) + '*'.repeat(Math.min(4, name.length - 3)) + name.slice(-1);
}

/** Sends fresh settings (with the top-loaders board) to every PC. */
export function pushClientSettings(): void {
  const settings = clientSettings(getSettings());
  for (const conn of conns.values()) send(conn.socket, { type: 'settings', ...settings });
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
