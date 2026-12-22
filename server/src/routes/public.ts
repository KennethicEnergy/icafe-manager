import type { FastifyInstance } from 'fastify';
import { getSettings } from '../db.js';
import { registerCustomer } from '../customers.js';

const WINDOW_MS = 10 * 60_000;
const PER_ADDRESS = 5;
const PER_SHOP = 60;
let recent: { ip: string; at: number }[] = [];

/** Pages customers open on their own phone. No login, so nothing here reveals who has an account beyond "taken". */
export async function publicRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/public/shop', async () => {
    const s = getSettings();
    return {
      shopName: s.shopName,
      ratePerHour: s.ratePerHour,
      theme: s.theme,
      accent: s.accent,
      allowRegistration: s.allowRegistration,
      webActivity: s.webActivity,
      liveView: s.liveView,
    };
  });

  app.post('/api/public/register', async (request, reply) => {
    if (!getSettings().allowRegistration) return reply.code(403).send({ error: 'Sign-up is closed. Ask the staff to make your account.' });
    const now = Date.now();
    recent = recent.filter((r) => now - r.at < WINDOW_MS);
    if (recent.length >= PER_SHOP || recent.filter((r) => r.ip === request.ip).length >= PER_ADDRESS) {
      return reply.code(429).send({ error: 'Too many new accounts. Try again in 10 minutes or ask the staff.' });
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const result = registerCustomer(String(body.username ?? '').trim(), String(body.pin ?? ''));
    if (!result.ok) return reply.code(400).send({ error: result.error });
    recent.push({ ip: request.ip, at: now });
    return { username: result.customer.username };
  });
}
