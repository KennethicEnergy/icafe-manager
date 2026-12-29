import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { db, getSettings, saveSettings, THEMES, transaction, type CustomerRow, type Settings } from '../db.js';
import { ageOn, checkDetails, registerCustomer } from '../customers.js';
import { COOKIE, createStaffToken, findStaffByUsername, requireStaff, revokeStaffToken } from '../auth.js';
import { hashSecret, verifySecret, USERNAME_RE, PIN_RE } from '../security.js';
import { quote } from '../pricing.js';
import * as hub from '../hub.js';
import { logActivity } from '../activity.js';
import { freeMinutesToday, startOfToday } from '../reports.js';

type Body = Record<string, unknown>;

const loginFailures = new Map<string, { count: number; until: number }>();

function publicCustomer(c: CustomerRow) {
  return {
    id: c.id,
    username: c.username,
    fullName: c.full_name,
    balanceSec: Math.floor(c.balance_ms / 1000),
    banned: c.banned === 1,
    createdAt: c.created_at,
    lastSeenAt: c.last_seen_at,
    playing: hub.isCustomerActive(c.id),
  };
}

function dayKey(ms: number): string {
  return new Date(ms + config.tzOffsetHours * 3_600_000).toISOString().slice(0, 10);
}

function customerName(id: number): string {
  const row = db.prepare(`SELECT username FROM customers WHERE id = ?`).get(id) as { username: string } | undefined;
  return row?.username ?? `#${id}`;
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- Auth ----------------
  app.post('/api/auth/login', async (request, reply) => {
    const body = (request.body ?? {}) as Body;
    const username = String(body.username ?? '').trim();
    const password = String(body.password ?? '');
    const ip = request.ip;
    const now = Date.now();
    const fails = loginFailures.get(ip);
    if (fails && fails.until > now) return reply.code(429).send({ error: 'Too many attempts. Wait a few minutes.' });

    const staff = findStaffByUsername(username);
    if (!staff || !verifySecret(password, staff.password_hash)) {
      const count = (fails?.count ?? 0) + 1;
      logActivity(null, 'login_failed', `${username.slice(0, 20) || '(empty)'} from ${ip}`);
      loginFailures.set(ip, { count: count >= 5 ? 0 : count, until: count >= 5 ? now + 5 * 60_000 : 0 });
      return reply.code(401).send({ error: 'Wrong username or password.' });
    }
    loginFailures.delete(ip);
    logActivity(staff, 'login', `from ${ip}`);
    const token = createStaffToken(staff.id);
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', maxAge: 30 * 24 * 3600 });
    return { id: staff.id, username: staff.username, role: staff.role };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = request.cookies[COOKIE];
    if (token) revokeStaffToken(token);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    return staff;
  });

  // ---------------- PCs ----------------
  app.get('/api/pcs', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    return hub.snapshot();
  });

  // For a brownout warning, an internet outage or closing time.
  app.post('/api/sessions/end-all', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    return { ended: hub.endAllSessions(staff) };
  });

  app.post<{ Params: { name: string } }>('/api/pcs/:name/end', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    if (!hub.endSessionByStaff(request.params.name, staff)) return reply.code(400).send({ error: 'No session on that PC.' });
    return { ok: true };
  });

  app.post<{ Params: { name: string } }>('/api/pcs/:name/message', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    const text = String(((request.body ?? {}) as Body).text ?? '').trim().slice(0, 300);
    if (!text) return reply.code(400).send({ error: 'Type a message.' });
    if (!hub.messagePc(request.params.name, text)) return reply.code(400).send({ error: 'That PC is offline.' });
    return { ok: true };
  });

  app.post<{ Params: { name: string } }>('/api/pcs/:name/command', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const action = String(((request.body ?? {}) as Body).action ?? '');
    if (!['restart', 'shutdown', 'unlock', 'lock'].includes(action)) return reply.code(400).send({ error: 'Unknown action.' });
    const error = hub.commandPc(request.params.name, action as hub.PcAction, staff);
    if (error) return reply.code(400).send({ error });
    return { ok: true };
  });

  // Sites opened in the current session only. Kept in memory and gone when the session ends.
  app.get<{ Params: { name: string } }>('/api/pcs/:name/sites', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    return hub.sitesFor(request.params.name);
  });

  app.delete<{ Params: { name: string } }>('/api/pcs/:name', async (request, reply) => {
    if (!requireStaff(request, reply, 'owner')) return;
    const error = hub.forgetPc(request.params.name);
    if (error) return reply.code(400).send({ error });
    return { ok: true };
  });

  // ---------------- Customers ----------------
  app.get<{ Querystring: { q?: string } }>('/api/customers', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    const q = (request.query.q ?? '').trim();
    const rows = (
      q
        ? db.prepare(`SELECT * FROM customers WHERE username LIKE ?1 OR full_name LIKE ?1 ORDER BY MAX(COALESCE(last_seen_at, 0), created_at) DESC LIMIT 100`).all(`%${q}%`)
        : db.prepare(`SELECT * FROM customers ORDER BY MAX(COALESCE(last_seen_at, 0), created_at) DESC LIMIT 100`).all()
    ) as unknown as CustomerRow[];
    return rows.map(publicCustomer);
  });

  app.post('/api/customers', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const body = (request.body ?? {}) as Body;
    const details = body.fullName === undefined ? null : checkDetails(body.fullName, body.birthDate);
    if (typeof details === 'string') return reply.code(400).send({ error: details });
    const result = registerCustomer(String(body.username ?? '').trim(), String(body.pin ?? ''), details);
    if (!result.ok) return reply.code(400).send({ error: result.error });
    logActivity(staff, 'create_customer', result.customer.username);
    return publicCustomer(result.customer);
  });

  app.get<{ Params: { id: string } }>('/api/customers/:id', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(Number(request.params.id)) as CustomerRow | undefined;
    if (!customer) return reply.code(404).send({ error: 'Customer not found.' });
    const sessions = db
      .prepare(
        `SELECT id, pc_name AS pcName, started_at AS startedAt, ended_at AS endedAt, used_ms / 1000 AS usedSec, end_reason AS endReason
         FROM sessions WHERE customer_id = ? ORDER BY started_at DESC LIMIT 30`,
      )
      .all(customer.id);
    const topups = db
      .prepare(
        `SELECT t.id, t.pesos, t.added_ms / 1000 AS addedSec, t.note, t.created_at AS createdAt, t.staff_name AS staff
         FROM topups t WHERE t.customer_id = ? ORDER BY t.created_at DESC LIMIT 30`,
      )
      .all(customer.id);
    return {
      ...publicCustomer(customer),
      birthDate: customer.birth_date,
      age: customer.birth_date ? ageOn(customer.birth_date) : null,
      sessions,
      topups,
    };
  });

  app.post<{ Params: { id: string } }>('/api/customers/:id/details', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const body = (request.body ?? {}) as Body;
    const details = checkDetails(body.fullName, body.birthDate);
    if (typeof details === 'string') return reply.code(400).send({ error: details });
    const id = Number(request.params.id);
    const result = db.prepare(`UPDATE customers SET full_name = ?, birth_date = ? WHERE id = ?`).run(details.fullName, details.birthDate, id);
    if (result.changes === 0) return reply.code(404).send({ error: 'Customer not found.' });
    logActivity(staff, 'edit_details', customerName(id));
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/customers/:id/topup', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const customerId = Number(request.params.id);
    const body = (request.body ?? {}) as Body;
    const pesos = body.pesos === undefined || body.pesos === '' ? 0 : Number(body.pesos);
    const minutes = body.minutes === undefined || body.minutes === '' ? null : Number(body.minutes);
    const note = String(body.note ?? '').trim().slice(0, 200) || null;
    if (!Number.isFinite(pesos) || pesos < 0 || pesos > 10_000) return reply.code(400).send({ error: 'Enter a peso amount from 0 to 10,000.' });
    if (minutes !== null && (!Number.isInteger(minutes) || Math.abs(minutes) > 24 * 60)) {
      return reply.code(400).send({ error: 'Minutes must be a whole number within 24 hours.' });
    }
    if (pesos === 0 && (minutes === null || minutes === 0)) return reply.code(400).send({ error: 'Enter pesos or minutes.' });
    if (pesos > 0 && minutes !== null) return reply.code(400).send({ error: 'Enter pesos or minutes, not both.' });
    if (minutes !== null && !note) return reply.code(400).send({ error: 'Type the reason for changing minutes without a payment.' });

    const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(customerId) as CustomerRow | undefined;
    if (!customer) return reply.code(404).send({ error: 'Customer not found.' });

    if (staff.role !== 'owner' && minutes !== null && minutes > 0) {
      const limit = getSettings().freeMinutesPerDay;
      const left = Math.max(0, limit - freeMinutesToday(staff.id));
      if (minutes > left) {
        logActivity(staff, 'free_minutes_refused', `${minutes} min for ${customer.username}: ${note}`);
        return reply.code(403).send({ error: `You can give ${left} more free min today (limit ${limit}). Ask the super admin.` });
      }
    }

    const addedMinutes = minutes ?? quote(pesos, getSettings()).totalMinutes;
    let addedMs = addedMinutes * 60_000;
    if (addedMs < 0) addedMs = -Math.min(-addedMs, customer.balance_ms);

    transaction(() => {
      db.prepare(`UPDATE customers SET balance_ms = balance_ms + ? WHERE id = ?`).run(addedMs, customerId);
      db.prepare(`INSERT INTO topups (customer_id, staff_id, staff_name, pesos, added_ms, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        customerId,
        staff.id,
        staff.username,
        pesos,
        addedMs,
        note,
        Date.now(),
      );
      if (pesos === 0) {
        const given = Math.round(addedMs / 60_000);
        logActivity(staff, given < 0 ? 'remove_minutes' : 'free_minutes', `${Math.abs(given)} min, ${customer.username}: ${note}`);
      }
    });
    hub.onBalanceChanged(customerId);
    if (pesos > 0 && getSettings().topSpenders) hub.pushClientSettings();
    return publicCustomer(db.prepare(`SELECT * FROM customers WHERE id = ?`).get(customerId) as unknown as CustomerRow);
  });

  app.post<{ Params: { id: string } }>('/api/customers/:id/pin', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const pin = String(((request.body ?? {}) as Body).pin ?? '');
    if (!PIN_RE.test(pin)) return reply.code(400).send({ error: 'PIN: 4 to 6 digits' });
    const result = db
      .prepare(`UPDATE customers SET pin_hash = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?`)
      .run(hashSecret(pin), Number(request.params.id));
    if (result.changes === 0) return reply.code(404).send({ error: 'Customer not found.' });
    logActivity(staff, 'reset_pin', customerName(Number(request.params.id)));
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/customers/:id/ban', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const banned = Boolean(((request.body ?? {}) as Body).banned);
    const id = Number(request.params.id);
    const result = db.prepare(`UPDATE customers SET banned = ? WHERE id = ?`).run(banned ? 1 : 0, id);
    if (result.changes === 0) return reply.code(404).send({ error: 'Customer not found.' });
    logActivity(staff, banned ? 'ban' : 'unban', customerName(id));
    if (banned) hub.onCustomerBanned(id);
    return { ok: true };
  });

  // ---------------- Sales ----------------
  app.get('/api/reports/summary', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    const now = Date.now();
    const since = now - 31 * 86_400_000;
    const offset = config.tzOffsetHours * 3600;
    const days = db
      .prepare(
        `SELECT date(created_at / 1000 + ?, 'unixepoch') AS day, SUM(pesos) AS pesos, COUNT(*) AS topups
         FROM topups WHERE created_at >= ? AND pesos > 0 GROUP BY day ORDER BY day DESC`,
      )
      .all(offset, since) as { day: string; pesos: number; topups: number }[];
    const usage = db
      .prepare(
        `SELECT date(started_at / 1000 + ?, 'unixepoch') AS day, COUNT(*) AS sessions, SUM(used_ms) / 3600000.0 AS hours
         FROM sessions WHERE started_at >= ? GROUP BY day`,
      )
      .all(offset, since) as { day: string; sessions: number; hours: number }[];
    const usageByDay = new Map(usage.map((u) => [u.day, u]));
    const today = dayKey(now);
    const todayRow = days.find((d) => d.day === today);
    const recent = db
      .prepare(
        `SELECT t.id, t.pesos, t.added_ms / 1000 AS addedSec, t.note, t.created_at AS createdAt, c.username AS customer, t.staff_name AS staff
         FROM topups t JOIN customers c ON c.id = t.customer_id
         ORDER BY t.created_at DESC LIMIT 100`,
      )
      .all();
    return {
      today: {
        day: today,
        pesos: todayRow?.pesos ?? 0,
        topups: todayRow?.topups ?? 0,
        sessions: usageByDay.get(today)?.sessions ?? 0,
        hours: usageByDay.get(today)?.hours ?? 0,
      },
      days: days.map((d) => ({ ...d, sessions: usageByDay.get(d.day)?.sessions ?? 0, hours: usageByDay.get(d.day)?.hours ?? 0 })),
      recent,
    };
  });

  // ---------------- Cash count ----------------
  const cashState = () => {
    const last = db.prepare(`SELECT created_at FROM cash_counts ORDER BY id DESC LIMIT 1`).get() as { created_at: number } | undefined;
    const since = last?.created_at ?? startOfToday();
    const row = db.prepare(`SELECT COALESCE(SUM(pesos), 0) AS total FROM topups WHERE created_at > ?`).get(since) as { total: number };
    return { since, expected: Math.round(row.total * 100) / 100 };
  };

  app.get('/api/cash', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    const counts = db
      .prepare(
        `SELECT id, staff_name AS staff, since, created_at AS createdAt, expected, counted, note FROM cash_counts ORDER BY id DESC LIMIT 60`,
      )
      .all();
    return { since: cashState().since, counts };
  });

  app.post('/api/cash', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const body = (request.body ?? {}) as Body;
    const counted = body.counted === undefined || body.counted === '' ? NaN : Number(body.counted);
    const note = String(body.note ?? '').trim().slice(0, 200) || null;
    if (!Number.isFinite(counted) || counted < 0 || counted > 1_000_000) return reply.code(400).send({ error: 'Enter the cash you counted.' });
    return transaction(() => {
      const { since, expected } = cashState();
      db.prepare(`INSERT INTO cash_counts (staff_name, since, created_at, expected, counted, note) VALUES (?, ?, ?, ?, ?, ?)`).run(
        staff.username,
        since,
        Date.now(),
        expected,
        counted,
        note,
      );
      const difference = Math.round((counted - expected) * 100) / 100;
      logActivity(staff, 'cash_count', `counted ₱${counted}, sales ₱${expected}, difference ₱${difference}`);
      return { expected, counted, difference };
    });
  });

  // ---------------- Activity log (super admin only, read only) ----------------
  app.get<{ Querystring: { before?: string } }>('/api/activity', async (request, reply) => {
    if (!requireStaff(request, reply, 'owner')) return;
    const before = Number(request.query.before) || Number.MAX_SAFE_INTEGER;
    const events = db
      .prepare(`SELECT id, at, staff_name AS staff, role, action, detail FROM activity WHERE id < ? ORDER BY id DESC LIMIT 100`)
      .all(before);
    const freeToday = db
      .prepare(
        `SELECT staff_name AS staff, SUM(added_ms) / 60000 AS minutes FROM topups
         WHERE created_at >= ? AND pesos = 0 AND added_ms > 0 GROUP BY staff_name ORDER BY minutes DESC`,
      )
      .all(startOfToday());
    return { events, freeToday };
  });

  // ---------------- Settings ----------------
  app.get('/api/settings', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    return getSettings();
  });

  app.put('/api/settings', async (request, reply) => {
    const staff = requireStaff(request, reply, 'owner');
    if (!staff) return;
    const body = (request.body ?? {}) as Partial<Settings>;
    const current = getSettings();
    const shopName = String(body.shopName ?? current.shopName).trim().slice(0, 40) || current.shopName;
    const ratePerHour = Number(body.ratePerHour ?? current.ratePerHour);
    if (!Number.isFinite(ratePerHour) || ratePerHour <= 0 || ratePerHour > 1000) {
      return reply.code(400).send({ error: 'Rate must be between 1 and 1,000 pesos per hour.' });
    }
    const promosIn = Array.isArray(body.promos) ? body.promos : current.promos;
    const promos = promosIn.map((p) => ({ minPesos: Number(p.minPesos), bonusMinutes: Number(p.bonusMinutes) }));
    if (promos.some((p) => !Number.isFinite(p.minPesos) || p.minPesos <= 0 || !Number.isInteger(p.bonusMinutes) || p.bonusMinutes <= 0)) {
      return reply.code(400).send({ error: 'Each promo needs a peso amount and whole bonus minutes above 0.' });
    }
    const theme = body.theme ?? current.theme;
    if (!THEMES.includes(theme)) return reply.code(400).send({ error: 'Unknown theme.' });
    const accent = String(body.accent ?? current.accent).toLowerCase();
    if (accent !== '' && !/^#[0-9a-f]{6}$/.test(accent)) return reply.code(400).send({ error: 'Pick a color like #0a84ff.' });
    const freeMinutesPerDay = Number(body.freeMinutesPerDay ?? current.freeMinutesPerDay);
    if (!Number.isInteger(freeMinutesPerDay) || freeMinutesPerDay < 0 || freeMinutesPerDay > 1440) {
      return reply.code(400).send({ error: 'Free minutes per day must be a whole number from 0 to 1,440.' });
    }
    const printEmail = String(body.printEmail ?? current.printEmail).trim();
    if (printEmail !== '' && (printEmail.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(printEmail))) {
      return reply.code(400).send({ error: 'Check the email address for printing.' });
    }
    const storeName = String(body.storeName ?? current.storeName).trim().slice(0, 30) || 'Merienda';
    const flag = (key: 'topSpenders' | 'store' | 'forgotPin' | 'printing' | 'rebootOnEnd' | 'allowRegistration' | 'webActivity' | 'liveView') =>
      body[key] === undefined ? current[key] : Boolean(body[key]);
    const settings: Settings = {
      shopName,
      ratePerHour,
      promos: promos.sort((a, b) => a.minPesos - b.minPesos),
      rebootOnEnd: flag('rebootOnEnd'),
      theme,
      accent,
      allowRegistration: flag('allowRegistration'),
      webActivity: flag('webActivity'),
      liveView: flag('liveView'),
      freeMinutesPerDay,
      printing: flag('printing'),
      printEmail,
      forgotPin: flag('forgotPin'),
      store: flag('store'),
      storeName,
      topSpenders: flag('topSpenders'),
    };
    saveSettings(settings);
    const changes = (Object.keys(settings) as (keyof Settings)[])
      .filter((key) => JSON.stringify(settings[key]) !== JSON.stringify(current[key]))
      .map((key) => `${key}: ${JSON.stringify(current[key])} → ${JSON.stringify(settings[key])}`);
    if (changes.length) logActivity(staff, 'settings', changes.join('; '));
    hub.onSettingsChanged();
    return settings;
  });

  app.get('/api/screen-views', async (request, reply) => {
    if (!requireStaff(request, reply, 'owner')) return;
    return db
      .prepare(
        `SELECT id, staff_name AS staff, pc_name AS pcName, customer_name AS customer, started_at AS startedAt, ended_at AS endedAt
         FROM screen_views ORDER BY id DESC LIMIT 50`,
      )
      .all();
  });

  // ---------------- Staff (owner only) ----------------
  app.get('/api/staff', async (request, reply) => {
    if (!requireStaff(request, reply, 'owner')) return;
    return db.prepare(`SELECT id, username, role, created_at AS createdAt FROM staff ORDER BY id`).all();
  });

  app.post('/api/staff', async (request, reply) => {
    const me = requireStaff(request, reply, 'owner');
    if (!me) return;
    const body = (request.body ?? {}) as Body;
    const username = String(body.username ?? '').trim();
    const password = String(body.password ?? '');
    const role = body.role === 'owner' ? 'owner' : 'staff';
    if (!USERNAME_RE.test(username)) return reply.code(400).send({ error: 'Username: 3 to 20 letters, numbers or _' });
    if (password.length < 8) return reply.code(400).send({ error: 'Password: at least 8 characters.' });
    if (findStaffByUsername(username)) return reply.code(400).send({ error: 'That username is taken.' });
    db.prepare(`INSERT INTO staff (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)`).run(
      username,
      hashSecret(password),
      role,
      Date.now(),
    );
    logActivity(me, 'add_account', `${username} (${role === 'owner' ? 'super admin' : 'admin'})`);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/staff/:id/password', async (request, reply) => {
    const me = requireStaff(request, reply);
    if (!me) return;
    const id = Number(request.params.id);
    if (me.role !== 'owner' && me.id !== id) return reply.code(403).send({ error: 'Only the super admin can do this.' });
    const password = String(((request.body ?? {}) as Body).password ?? '');
    if (password.length < 8) return reply.code(400).send({ error: 'Password: at least 8 characters.' });
    const target = db.prepare(`SELECT username FROM staff WHERE id = ?`).get(id) as { username: string } | undefined;
    if (!target) return reply.code(404).send({ error: 'Account not found.' });
    db.prepare(`UPDATE staff SET password_hash = ? WHERE id = ?`).run(hashSecret(password), id);
    logActivity(me, 'change_password', target.username);
    db.prepare(`DELETE FROM staff_tokens WHERE staff_id = ?`).run(id);
    hub.closeStaffSockets(id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/staff/:id', async (request, reply) => {
    const me = requireStaff(request, reply, 'owner');
    if (!me) return;
    const id = Number(request.params.id);
    if (id === me.id) return reply.code(400).send({ error: 'You cannot remove your own account.' });
    const target = db.prepare(`SELECT username FROM staff WHERE id = ?`).get(id) as { username: string } | undefined;
    if (!target) return reply.code(404).send({ error: 'Account not found.' });
    db.prepare(`DELETE FROM staff WHERE id = ?`).run(id);
    logActivity(me, 'remove_account', target.username);
    hub.closeStaffSockets(id);
    return { ok: true };
  });
}
