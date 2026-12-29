// SQLite built into Node (22.16+), so installing on Windows never needs a compiler.
import { backup, DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export type Role = 'owner' | 'staff';

export interface StaffRow {
  id: number;
  username: string;
  password_hash: string;
  role: Role;
  created_at: number;
}

export interface CustomerRow {
  id: number;
  username: string;
  pin_hash: string;
  full_name: string | null;
  /** yyyy-mm-dd */
  birth_date: string | null;
  balance_ms: number;
  banned: number;
  failed_attempts: number;
  locked_until: number;
  created_at: number;
  last_seen_at: number | null;
}

export interface Promo {
  /** Paying at least this many pesos in one top-up... */
  minPesos: number;
  /** ...adds this many free minutes. Only the biggest promo that applies is used. */
  bonusMinutes: number;
}

export const THEMES = ['classic', 'liquid-glass', 'material'] as const;
export type Theme = (typeof THEMES)[number];

export interface Settings {
  shopName: string;
  ratePerHour: number;
  promos: Promo[];
  /** Restart the PC when a session ends, so the diskless image wipes it clean. */
  rebootOnEnd: boolean;
  /** Look of the lock screen, the notch and the dashboard. */
  theme: Theme;
  /** #rrggbb, or empty for the theme's own color. */
  accent: string;
  /** Let customers make their own account on a rental PC's lock screen. */
  allowRegistration: boolean;
  /** Show staff the site name (never the full address) open in the browser. Customers are told. */
  webActivity: boolean;
  /** Let staff view a PC's screen during a session. The customer's notch says so while it happens. */
  liveView: boolean;
  /** Free minutes each admin may give per day. The super admin has no limit. */
  freeMinutesPerDay: number;
  /** Customers can ask for a new PIN on the lock screen. */
  forgotPin: boolean;
  /** Customers can send files to print from the notch. */
  printing: boolean;
  /** Show a board of the top loaders on the lock screen (names masked). */
  topSpenders: boolean;
  /** Customers can order snacks from the notch. */
  store: boolean;
  /** What the order button and page are called, e.g. "Merienda". */
  storeName: string;
  /** Shown to customers as the other way to send a file, or empty. */
  printEmail: string;
}

export const DEFAULT_SETTINGS: Settings = {
  shopName: 'CafeTime',
  ratePerHour: 15,
  promos: [
    { minPesos: 50, bonusMinutes: 10 },
    { minPesos: 100, bonusMinutes: 30 },
  ],
  rebootOnEnd: true,
  theme: 'classic',
  accent: '',
  allowRegistration: true,
  webActivity: false,
  liveView: false,
  freeMinutesPerDay: 30,
  forgotPin: true,
  printing: true,
  printEmail: '',
  topSpenders: false,
  store: false,
  storeName: 'Merienda',
};

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'cafetime.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

/** Run all of fn's writes or none of them. fn must not be async. */
export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS staff_tokens (
  token_hash TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pin_hash TEXT NOT NULL,
  balance_ms INTEGER NOT NULL DEFAULT 0,
  banned INTEGER NOT NULL DEFAULT 0,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE TABLE IF NOT EXISTS pcs (
  name TEXT PRIMARY KEY,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  pc_name TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  used_ms INTEGER NOT NULL DEFAULT 0,
  end_reason TEXT
);
CREATE INDEX IF NOT EXISTS sessions_customer ON sessions(customer_id, started_at);
CREATE TABLE IF NOT EXISTS topups (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  pesos REAL NOT NULL DEFAULT 0,
  added_ms INTEGER NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS topups_created ON topups(created_at);
CREATE TABLE IF NOT EXISTS screen_views (
  id INTEGER PRIMARY KEY,
  staff_name TEXT NOT NULL,
  pc_name TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  staff_name TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cash_counts (
  id INTEGER PRIMARY KEY,
  staff_name TEXT NOT NULL,
  since INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expected REAL NOT NULL,
  counted REAL NOT NULL,
  note TEXT
);
CREATE TABLE IF NOT EXISTS pin_requests (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL UNIQUE REFERENCES customers(id),
  pc_name TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS print_jobs (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  username TEXT NOT NULL,
  pc_name TEXT NOT NULL,
  file_name TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  copies INTEGER NOT NULL,
  color INTEGER NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'printed', 'cancelled')),
  created_at INTEGER NOT NULL,
  handled_at INTEGER,
  handled_by TEXT,
  file_gone INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS store_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  price REAL NOT NULL,
  in_stock INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  username TEXT NOT NULL,
  pc_name TEXT NOT NULL,
  total REAL NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'delivered', 'cancelled')),
  created_at INTEGER NOT NULL,
  handled_at INTEGER,
  handled_by TEXT
);
CREATE TABLE IF NOT EXISTS order_lines (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price REAL NOT NULL,
  qty INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// v1.2: top-ups keep the name of who made them, even after that account is removed.
const topupColumns = db.prepare(`PRAGMA table_info(topups)`).all() as unknown as { name: string }[];
if (!topupColumns.some((c) => c.name === 'staff_name')) {
  db.exec(`
    ALTER TABLE topups ADD COLUMN staff_name TEXT;
    UPDATE topups SET staff_name = (SELECT username FROM staff WHERE staff.id = topups.staff_id);
  `);
}

// v1.4: name and birth date, to check who is asking for a new PIN. Older accounts have none until staff add them.
const customerColumns = db.prepare(`PRAGMA table_info(customers)`).all() as unknown as { name: string }[];
if (!customerColumns.some((c) => c.name === 'full_name')) {
  db.exec(`ALTER TABLE customers ADD COLUMN full_name TEXT; ALTER TABLE customers ADD COLUMN birth_date TEXT;`);
}

export function getSettings(): Settings {
  const row = db.prepare(`SELECT value FROM settings WHERE key = 'main'`).get() as { value: string } | undefined;
  if (!row) return { ...DEFAULT_SETTINGS };
  return { ...DEFAULT_SETTINGS, ...(JSON.parse(row.value) as Partial<Settings>) };
}

export function saveSettings(settings: Settings): void {
  db.prepare(`INSERT INTO settings (key, value) VALUES ('main', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(
    JSON.stringify(settings),
  );
}

export interface OpenSession {
  id: number;
  customer_id: number;
  username: string;
  pc_name: string;
  started_at: number;
}

/** Sessions that were running when the server stopped. Time was already charged up to the last second. */
export function openSessions(): OpenSession[] {
  db.prepare(`UPDATE screen_views SET ended_at = started_at WHERE ended_at IS NULL`).run();
  return db
    .prepare(
      `SELECT s.id, s.customer_id, c.username, s.pc_name, s.started_at FROM sessions s JOIN customers c ON c.id = s.customer_id WHERE s.ended_at IS NULL`,
    )
    .all() as unknown as OpenSession[];
}

const BACKUPS_TO_KEEP = 14;

export async function backupDatabase(): Promise<string> {
  const dir = path.join(config.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const file = path.join(dir, `cafetime-${stamp}.db`);
  await backup(db, file);
  const old = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('cafetime-') && f.endsWith('.db'))
    .sort()
    .reverse()
    .slice(BACKUPS_TO_KEEP);
  for (const f of old) fs.rmSync(path.join(dir, f));
  return file;
}
