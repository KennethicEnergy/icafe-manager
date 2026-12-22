import { db, type CustomerRow } from './db.js';
import { hashSecret, PIN_RE, USERNAME_RE } from './security.js';

export type RegisterResult = { ok: true; customer: CustomerRow } | { ok: false; error: string };

/** The one place accounts are made: lock screen, phone sign-up page and dashboard all use it. */
export function registerCustomer(username: string, pin: string): RegisterResult {
  if (!USERNAME_RE.test(username)) return { ok: false, error: 'Username: 3 to 20 letters, numbers or _' };
  if (!PIN_RE.test(pin)) return { ok: false, error: 'PIN: 4 to 6 digits' };
  if (db.prepare(`SELECT 1 FROM customers WHERE username = ?`).get(username)) {
    return { ok: false, error: 'That username is taken.' };
  }
  const id = db
    .prepare(`INSERT INTO customers (username, pin_hash, created_at) VALUES (?, ?, ?)`)
    .run(username, hashSecret(pin), Date.now()).lastInsertRowid;
  return { ok: true, customer: db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id) as unknown as CustomerRow };
}
