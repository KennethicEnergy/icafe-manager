import { config } from './config.js';
import { db, type CustomerRow } from './db.js';
import { hashSecret, PIN_RE, USERNAME_RE } from './security.js';

export type RegisterResult = { ok: true; customer: CustomerRow } | { ok: false; error: string };

/** Asked at sign-up, so staff can check who is asking when a PIN is forgotten. Only staff see it. */
export interface Details {
  fullName: string;
  birthDate: string;
}

const NAME_RE = /^[\p{L}\p{M}.'’ -]{3,60}$/u;

/** Returns the cleaned-up details, or what is wrong with them. */
export function checkDetails(fullNameIn: unknown, birthDateIn: unknown): Details | string {
  const fullName = String(fullNameIn ?? '').trim().replace(/\s+/g, ' ');
  const birthDate = String(birthDateIn ?? '').trim();
  if (!NAME_RE.test(fullName) || !fullName.includes(' ')) return 'Type your first and last name.';
  const at = /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? new Date(`${birthDate}T00:00:00Z`) : null;
  if (!at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== birthDate) return 'Birth date: month/day/year, like 01/31/2010.';
  const age = ageOn(birthDate);
  if (age < 3 || age > 110) return 'Check the year of the birth date.';
  return { fullName, birthDate };
}

export function ageOn(birthDate: string, now = Date.now()): number {
  const today = new Date(now + config.tzOffsetHours * 3_600_000).toISOString().slice(0, 10);
  return Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (today.slice(5) < birthDate.slice(5) ? 1 : 0);
}

/** "Ma. Niña  dela Cruz" and "ma nina dela cruz" are the same person. */
const plainName = (name: string) =>
  name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();

export function detailsMatch(customer: CustomerRow, given: Details): boolean {
  if (!customer.full_name || !customer.birth_date) return false;
  return plainName(customer.full_name) === plainName(given.fullName) && customer.birth_date === given.birthDate;
}

/** The one place accounts are made: the lock screen and the dashboard both use it. */
export function registerCustomer(username: string, pin: string, details: Details | null): RegisterResult {
  if (!USERNAME_RE.test(username)) return { ok: false, error: 'Username: 3 to 20 letters, numbers or _' };
  if (!PIN_RE.test(pin)) return { ok: false, error: 'PIN: 4 to 6 digits' };
  if (db.prepare(`SELECT 1 FROM customers WHERE username = ?`).get(username)) {
    return { ok: false, error: 'That username is taken.' };
  }
  const id = db
    .prepare(`INSERT INTO customers (username, pin_hash, full_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(username, hashSecret(pin), details?.fullName ?? null, details?.birthDate ?? null, Date.now()).lastInsertRowid;
  return { ok: true, customer: db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id) as unknown as CustomerRow };
}
