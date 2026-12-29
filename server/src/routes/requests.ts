import type { FastifyInstance } from 'fastify';
import type { Readable } from 'node:stream';
import { config } from '../config.js';
import { db, getSettings, type CustomerRow } from '../db.js';
import { ageOn } from '../customers.js';
import { requireStaff } from '../auth.js';
import { safeEqual } from '../security.js';
import { logActivity } from '../activity.js';
import * as hub from '../hub.js';
import { getPrint, handlePrint, listPrints, MAX_FILE_BYTES, openPrint, publicPrint, savePrint } from '../prints.js';
import { addItem, editItem, getOrder, handleOrder, listOrders, menu, publicOrder, removeItem, soldToday } from '../store.js';
import { startOfToday } from '../reports.js';

type Body = Record<string, unknown>;

/** Things customers ask for from a rental PC: a new PIN, or something printed. */
export async function requestRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/requests', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    const pins = (
      db
        .prepare(
          `SELECT r.id, r.pc_name AS pcName, r.created_at AS createdAt, c.id AS customerId, c.username, c.full_name AS fullName, c.birth_date AS birthDate
           FROM pin_requests r JOIN customers c ON c.id = r.customer_id ORDER BY r.id DESC`,
        )
        .all() as { birthDate: string | null }[]
    ).map((r) => ({ ...r, age: r.birthDate ? ageOn(r.birthDate) : null }));
    return { pins, prints: listPrints().map(publicPrint), orders: listOrders().map(publicOrder), menu: menu(), soldToday: soldToday(startOfToday()) };
  });

  app.post<{ Params: { id: string } }>('/api/pin-requests/:id', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const approve = ((request.body ?? {}) as Body).approve === true;
    const row = db.prepare(`SELECT * FROM pin_requests WHERE id = ?`).get(Number(request.params.id)) as
      | { id: number; customer_id: number; pc_name: string; pin_hash: string }
      | undefined;
    if (!row) return reply.code(404).send({ error: 'Someone already handled this request.' });
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(row.customer_id) as unknown as CustomerRow;
    if (approve) {
      db.prepare(`UPDATE customers SET pin_hash = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?`).run(row.pin_hash, row.customer_id);
    }
    db.prepare(`DELETE FROM pin_requests WHERE id = ?`).run(row.id);
    logActivity(staff, approve ? 'approve_pin' : 'refuse_pin', `${customer.username}, asked on ${row.pc_name}`);
    // Only if nobody else has started playing there since.
    if (!hub.sessionOn(row.pc_name)) {
      hub.messagePc(row.pc_name, approve ? `${customer.username}: your new PIN works now. You can log in.` : `${customer.username}: your new PIN was not approved. Please go to the counter.`);
    }
    hub.broadcastSnapshot();
    return { ok: true };
  });

  // ---------------- Merienda / store ----------------
  app.post('/api/store/items', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const body = (request.body ?? {}) as Body;
    const result = addItem(String(body.name ?? ''), Number(body.price));
    if (typeof result === 'string') return reply.code(400).send({ error: result });
    logActivity(staff, 'store_add', `${result.name} (₱${result.price})`);
    hub.pushMenuChange();
    return result;
  });

  app.post<{ Params: { id: string } }>('/api/store/items/:id', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const error = editItem(Number(request.params.id), (request.body ?? {}) as Body);
    if (error) return reply.code(400).send({ error });
    hub.pushMenuChange();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/store/items/:id', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    removeItem(Number(request.params.id));
    hub.pushMenuChange();
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/orders/:id', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const status = ((request.body ?? {}) as Body).status;
    if (status !== 'delivered' && status !== 'cancelled') return reply.code(400).send({ error: 'Unknown status.' });
    const order = getOrder(Number(request.params.id));
    if (!order) return reply.code(404).send({ error: 'Order not found.' });
    if (order.status === 'waiting') {
      handleOrder(order.id, status, staff.username);
      logActivity(staff, status === 'delivered' ? 'order_delivered' : 'order_cancelled', `${order.username}, ₱${order.total}`);
      hub.messageCustomer(order.customer_id, status === 'delivered' ? 'Your merienda is on the way. Pay at the counter.' : 'Sorry, your merienda order could not be filled. Ask at the counter.');
    }
    hub.broadcastSnapshot();
    return { ok: true };
  });

  // ---------------- Printing ----------------
  // The rental PC sends the file as it is. It must be the PC it says it is, with someone logged in.
  app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
    scope.post('/api/pc/print', { bodyLimit: MAX_FILE_BYTES + 1024 }, async (request, reply) => {
      const header = (name: string) => {
        try {
          return decodeURIComponent(String(request.headers[name] ?? ''));
        } catch {
          return '';
        }
      };
      const refuse = (code: number, error: string) => {
        request.raw.resume();
        return reply.code(code).send({ error });
      };
      const pcName = header('x-pc-name');
      if (!safeEqual(header('x-client-key'), config.clientKey) || !hub.isPcAt(pcName, request.ip)) return refuse(403, 'This PC is not connected. Call the staff.');
      if (!getSettings().printing) return refuse(403, 'Printing is turned off.');
      const session = hub.sessionOn(pcName);
      if (!session) return refuse(403, 'Log in first.');
      const result = await savePrint(
        {
          customerId: session.customerId,
          username: session.username,
          pcName,
          fileName: header('x-file-name'),
          copies: Number(header('x-copies') || 1),
          color: header('x-color') === '1',
          note: header('x-note'),
        },
        request.body as Readable,
      );
      if (typeof result === 'string') return refuse(400, result);
      hub.alertStaff('print', pcName, session.username);
      hub.broadcastSnapshot();
      return { ok: true, id: result.id };
    });
  });

  app.get<{ Params: { id: string } }>('/api/prints/:id/file', async (request, reply) => {
    if (!requireStaff(request, reply)) return;
    const row = getPrint(Number(request.params.id));
    const file = row && openPrint(row);
    if (!file) return reply.code(404).send({ error: 'That file was already deleted.' });
    return reply
      .header('content-type', file.mime)
      .header('content-disposition', file.disposition)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .send(file.stream);
  });

  app.post<{ Params: { id: string } }>('/api/prints/:id', async (request, reply) => {
    const staff = requireStaff(request, reply);
    if (!staff) return;
    const status = ((request.body ?? {}) as Body).status;
    if (status !== 'printed' && status !== 'cancelled' && status !== 'waiting') return reply.code(400).send({ error: 'Unknown status.' });
    const row = getPrint(Number(request.params.id));
    if (!row) return reply.code(404).send({ error: 'Print request not found.' });
    if (status === 'waiting' && row.file_gone) return reply.code(400).send({ error: 'That file was already deleted.' });
    handlePrint(row.id, status, staff.username);
    logActivity(staff, status === 'printed' ? 'printed' : status === 'cancelled' ? 'cancel_print' : 'reopen_print', `${row.username}: ${row.file_name}, ${row.copies} ${row.color ? 'color' : 'black and white'}`);
    if (status !== 'waiting' && status !== row.status) {
      hub.messageCustomer(row.customer_id, status === 'printed' ? `"${row.file_name}" is printed. Get it at the counter.` : `"${row.file_name}" was not printed. Please ask at the counter.`);
    }
    hub.broadcastSnapshot();
    return { ok: true };
  });
}
