import { db } from './db.js';

/** The sari-sari / merienda stock the shop sells, and the orders customers send from a PC. */
export interface StoreItem {
  id: number;
  name: string;
  price: number;
  in_stock: number;
  sort: number;
}

export interface OrderRow {
  id: number;
  customer_id: number;
  username: string;
  pc_name: string;
  total: number;
  note: string | null;
  status: 'waiting' | 'delivered' | 'cancelled';
  created_at: number;
  handled_at: number | null;
  handled_by: string | null;
}

const NAME_RE = /^.{1,40}$/;
const MAX_ITEMS = 100;
const MAX_LINES_PER_ORDER = 20;
const MAX_QTY = 20;

export function menu(onlyInStock = false): StoreItem[] {
  return db
    .prepare(`SELECT id, name, price, in_stock, sort FROM store_items ${onlyInStock ? 'WHERE in_stock = 1' : ''} ORDER BY sort, id`)
    .all() as unknown as StoreItem[];
}

/** What a rental PC gets: just what is in stock, cheapest fields. */
export function menuForClient(): { id: number; name: string; price: number }[] {
  return menu(true).map((i) => ({ id: i.id, name: i.name, price: i.price }));
}

export function addItem(name: string, price: number): string | StoreItem {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!NAME_RE.test(clean)) return 'Type the item name.';
  if (!Number.isFinite(price) || price < 0 || price > 100_000) return 'Price: 0 to 100,000.';
  if ((db.prepare(`SELECT COUNT(*) AS n FROM store_items`).get() as { n: number }).n >= MAX_ITEMS) return 'The list is full. Remove something first.';
  const sort = ((db.prepare(`SELECT MAX(sort) AS m FROM store_items`).get() as { m: number | null }).m ?? 0) + 1;
  const id = Number(db.prepare(`INSERT INTO store_items (name, price, in_stock, sort) VALUES (?, ?, 1, ?)`).run(clean, round(price), sort).lastInsertRowid);
  return db.prepare(`SELECT id, name, price, in_stock, sort FROM store_items WHERE id = ?`).get(id) as unknown as StoreItem;
}

export function editItem(id: number, fields: { name?: unknown; price?: unknown; inStock?: unknown }): string | null {
  const item = db.prepare(`SELECT * FROM store_items WHERE id = ?`).get(id) as StoreItem | undefined;
  if (!item) return 'That item is gone.';
  let { name, price, in_stock } = item;
  if (fields.name !== undefined) {
    name = String(fields.name).trim().replace(/\s+/g, ' ');
    if (!NAME_RE.test(name)) return 'Type the item name.';
  }
  if (fields.price !== undefined) {
    const p = Number(fields.price);
    if (!Number.isFinite(p) || p < 0 || p > 100_000) return 'Price: 0 to 100,000.';
    price = round(p);
  }
  if (fields.inStock !== undefined) in_stock = fields.inStock ? 1 : 0;
  db.prepare(`UPDATE store_items SET name = ?, price = ?, in_stock = ? WHERE id = ?`).run(name, price, in_stock, id);
  return null;
}

export function removeItem(id: number): void {
  db.prepare(`DELETE FROM store_items WHERE id = ?`).run(id);
}

export interface PlacedOrder {
  id: number;
  total: number;
  lines: { name: string; price: number; qty: number }[];
}

/** Builds an order from what the customer picked, using the shop's own prices. Returns the order or a message. */
export function placeOrder(
  customerId: number,
  username: string,
  pcName: string,
  picks: unknown,
  noteIn: unknown,
): string | PlacedOrder {
  if (!Array.isArray(picks) || picks.length === 0) return 'Pick at least one item.';
  if (picks.length > MAX_LINES_PER_ORDER) return 'That is too many items for one order.';
  const stock = new Map(menu(true).map((i) => [i.id, i]));
  const lines: { name: string; price: number; qty: number }[] = [];
  for (const pick of picks) {
    const item = stock.get(Number((pick as { id: unknown }).id));
    const qty = Number((pick as { qty: unknown }).qty);
    if (!item || !Number.isInteger(qty) || qty < 1) continue;
    lines.push({ name: item.name, price: item.price, qty: Math.min(qty, MAX_QTY) });
  }
  if (lines.length === 0) return 'Those items are no longer in stock. Please look again.';
  const total = round(lines.reduce((sum, l) => sum + l.price * l.qty, 0));
  const note = String(noteIn ?? '').trim().slice(0, 200) || null;
  const id = Number(
    db.prepare(`INSERT INTO orders (customer_id, username, pc_name, total, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(customerId, username, pcName, total, note, Date.now())
      .lastInsertRowid,
  );
  const insertLine = db.prepare(`INSERT INTO order_lines (order_id, name, price, qty) VALUES (?, ?, ?, ?)`);
  for (const line of lines) insertLine.run(id, line.name, line.price, line.qty);
  return { id, total, lines };
}

export function publicOrder(row: OrderRow) {
  const lines = db.prepare(`SELECT name, price, qty FROM order_lines WHERE order_id = ? ORDER BY id`).all(row.id) as { name: string; price: number; qty: number }[];
  return {
    id: row.id,
    customerId: row.customer_id,
    username: row.username,
    pcName: row.pc_name,
    total: row.total,
    note: row.note,
    status: row.status,
    createdAt: row.created_at,
    handledAt: row.handled_at,
    handledBy: row.handled_by,
    lines,
  };
}

export function listOrders(): OrderRow[] {
  return db
    .prepare(`SELECT * FROM orders WHERE status = 'waiting' OR created_at > ? ORDER BY status = 'waiting' DESC, id DESC LIMIT 100`)
    .all(Date.now() - 24 * 3_600_000) as unknown as OrderRow[];
}

export function getOrder(id: number): OrderRow | undefined {
  return db.prepare(`SELECT * FROM orders WHERE id = ?`).get(id) as OrderRow | undefined;
}

export function handleOrder(id: number, status: OrderRow['status'], staff: string): void {
  db.prepare(`UPDATE orders SET status = ?, handled_at = ?, handled_by = ? WHERE id = ?`).run(status, Date.now(), staff, id);
}

export const waitingOrders = (): number => (db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status = 'waiting'`).get() as { n: number }).n;

/** What the shop sold in snacks today, for the Requests header. */
export function soldToday(since: number): { count: number; pesos: number } {
  const row = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS pesos FROM orders WHERE status = 'delivered' AND handled_at >= ?`).get(since) as {
    count: number;
    pesos: number;
  };
  return { count: row.count, pesos: round(row.pesos) };
}

const round = (n: number) => Math.round(n * 100) / 100;
