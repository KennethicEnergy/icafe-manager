import fs from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { db } from './db.js';

/** Files customers send to be printed. They can hold private papers, so none of them are kept for long. */
const dir = path.join(config.dataDir, 'prints');
fs.mkdirSync(dir, { recursive: true });

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_WAITING_PER_CUSTOMER = 10;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
/** Staff can still open a file this long after it was printed, in case the paper jams. */
const KEEP_AFTER_DONE_MS = 60 * 60_000;
const KEEP_WAITING_MS = 3 * 24 * 60 * 60_000;

const PDF = [0x25, 0x50, 0x44, 0x46];
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0];
/** What can be sent, what the browser is told it is, and the first bytes a real one starts with. No macro files. */
const TYPES: Record<string, { mime: string; magic?: number[] }> = {
  pdf: { mime: 'application/pdf', magic: PDF },
  jpg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  jpeg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  png: { mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  txt: { mime: 'text/plain; charset=utf-8' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: ZIP },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: ZIP },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', magic: ZIP },
  doc: { mime: 'application/msword', magic: OLE },
  xls: { mime: 'application/vnd.ms-excel', magic: OLE },
  ppt: { mime: 'application/vnd.ms-powerpoint', magic: OLE },
};
/** These open in the browser, ready for Ctrl+P. The rest are downloaded and opened in Word or similar. */
const OPENS_IN_BROWSER = new Set(['pdf', 'jpg', 'jpeg', 'png', 'txt']);

export interface PrintRow {
  id: number;
  customer_id: number;
  username: string;
  pc_name: string;
  file_name: string;
  bytes: number;
  copies: number;
  color: number;
  note: string | null;
  status: 'waiting' | 'printed' | 'cancelled';
  created_at: number;
  handled_at: number | null;
  handled_by: string | null;
  file_gone: number;
}

const extension = (name: string) => path.extname(name).slice(1).toLowerCase();
const filePath = (id: number) => path.join(dir, `${id}.bin`);

export function getPrint(id: number): PrintRow | undefined {
  return db.prepare(`SELECT * FROM print_jobs WHERE id = ?`).get(id) as PrintRow | undefined;
}

export function publicPrint(row: PrintRow) {
  return {
    id: row.id,
    customerId: row.customer_id,
    username: row.username,
    pcName: row.pc_name,
    fileName: row.file_name,
    bytes: row.bytes,
    copies: row.copies,
    color: row.color === 1,
    note: row.note,
    status: row.status,
    createdAt: row.created_at,
    handledAt: row.handled_at,
    handledBy: row.handled_by,
    hasFile: row.file_gone === 0,
    opensInBrowser: OPENS_IN_BROWSER.has(extension(row.file_name)),
  };
}

export function listPrints(): PrintRow[] {
  return db
    .prepare(`SELECT * FROM print_jobs WHERE status = 'waiting' OR created_at > ? ORDER BY status = 'waiting' DESC, id DESC LIMIT 100`)
    .all(Date.now() - 24 * 3_600_000) as unknown as PrintRow[];
}

export const waitingPrints = (): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM print_jobs WHERE status = 'waiting'`).get() as { n: number }).n;

export interface PrintRequest {
  customerId: number;
  username: string;
  pcName: string;
  fileName: string;
  copies: number;
  color: boolean;
  note: string;
}

/** Saves the file and the request. Returns the request, or a message for the customer. */
export async function savePrint(request: PrintRequest, file: Readable): Promise<PrintRow | string> {
  const fileName = path.basename(request.fileName.replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().slice(-120);
  const type = TYPES[extension(fileName)];
  if (!type) return 'Send a PDF, Word, Excel, PowerPoint, picture or text file.';
  if (!Number.isInteger(request.copies) || request.copies < 1 || request.copies > 50) return 'Copies: 1 to 50.';
  const mine = db.prepare(`SELECT COUNT(*) AS n FROM print_jobs WHERE customer_id = ? AND status = 'waiting'`).get(request.customerId) as { n: number };
  if (mine.n >= MAX_WAITING_PER_CUSTOMER) return 'You already have many files waiting. Ask the staff first.';
  const kept = db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS n FROM print_jobs WHERE file_gone = 0`).get() as { n: number };
  if (kept.n > MAX_TOTAL_BYTES) return 'The print list is full. Ask the staff.';

  const temp = path.join(dir, `new-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  let bytes = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      done(bytes > MAX_FILE_BYTES ? new Error('too big') : null, chunk);
    },
  });
  try {
    await pipeline(file, limit, fs.createWriteStream(temp));
    if (bytes === 0) throw new Error('empty');
    if (type.magic) {
      const start = Buffer.alloc(type.magic.length);
      const handle = fs.openSync(temp, 'r');
      fs.readSync(handle, start, 0, start.length, 0);
      fs.closeSync(handle);
      if (!start.equals(Buffer.from(type.magic))) throw new Error('not real');
    }
    const id = Number(
      db
        .prepare(
          `INSERT INTO print_jobs (customer_id, username, pc_name, file_name, bytes, copies, color, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          request.customerId,
          request.username,
          request.pcName,
          fileName,
          bytes,
          request.copies,
          request.color ? 1 : 0,
          request.note.trim().slice(0, 200) || null,
          Date.now(),
        ).lastInsertRowid,
    );
    fs.renameSync(temp, filePath(id));
    return getPrint(id)!;
  } catch (error) {
    fs.rmSync(temp, { force: true });
    const reason = (error as Error).message;
    if (reason === 'too big') return 'That file is over 50 MB. Make it smaller or ask the staff.';
    if (reason === 'empty') return 'That file is empty.';
    if (reason === 'not real') return 'That file cannot be opened. Save it again as PDF and try once more.';
    console.error('[print]', error);
    return 'The file did not arrive. Try again.';
  }
}

export function openPrint(row: PrintRow): { stream: fs.ReadStream; mime: string; disposition: string } | null {
  if (row.file_gone || !fs.existsSync(filePath(row.id))) return null;
  const ext = extension(row.file_name);
  const kind = OPENS_IN_BROWSER.has(ext) ? 'inline' : 'attachment';
  return {
    stream: fs.createReadStream(filePath(row.id)),
    mime: TYPES[ext]?.mime ?? 'application/octet-stream',
    disposition: `${kind}; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
  };
}

export function handlePrint(id: number, status: PrintRow['status'], staff: string | null): void {
  const done = status !== 'waiting';
  db.prepare(`UPDATE print_jobs SET status = ?, handled_at = ?, handled_by = ? WHERE id = ?`).run(status, done ? Date.now() : null, done ? staff : null, id);
}

/** Deletes files an hour after they were handled, and requests nobody picked up in three days. */
export function cleanUpPrints(now = Date.now()): void {
  db.prepare(`UPDATE print_jobs SET status = 'cancelled', handled_at = 0, handled_by = 'CafeTime' WHERE status = 'waiting' AND created_at < ?`).run(now - KEEP_WAITING_MS);
  const old = db.prepare(`SELECT id FROM print_jobs WHERE file_gone = 0 AND status != 'waiting' AND handled_at < ?`).all(now - KEEP_AFTER_DONE_MS) as { id: number }[];
  for (const { id } of old) {
    fs.rmSync(filePath(id), { force: true });
    db.prepare(`UPDATE print_jobs SET file_gone = 1 WHERE id = ?`).run(id);
  }
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (name.startsWith('new-') && now - fs.statSync(file).mtimeMs > KEEP_AFTER_DONE_MS) fs.rmSync(file, { force: true });
  }
}
