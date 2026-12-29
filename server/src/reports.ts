import { config } from './config.js';
import { db } from './db.js';

/** Midnight at the shop, whatever time zone the server PC is set to. */
export function startOfToday(now = Date.now()): number {
  const offset = config.tzOffsetHours * 3_600_000;
  return Math.floor((now + offset) / 86_400_000) * 86_400_000 - offset;
}

/** Midnight on the 1st of this month at the shop. */
export function startOfMonth(now = Date.now()): number {
  const offset = config.tzOffsetHours * 3_600_000;
  const d = new Date(now + offset);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - offset;
}

/** Minutes this account gave without a payment today. Removing minutes does not earn any back. */
export function freeMinutesToday(staffId: number): number {
  const row = db
    .prepare(`SELECT COALESCE(SUM(added_ms), 0) AS ms FROM topups WHERE staff_id = ? AND created_at >= ? AND pesos = 0 AND added_ms > 0`)
    .get(staffId, startOfToday()) as { ms: number };
  return Math.ceil(row.ms / 60_000);
}
