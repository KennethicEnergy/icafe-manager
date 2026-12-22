import type { FastifyInstance } from 'fastify';
import { getSettings } from '../db.js';

/** The staff login page needs the shop's look before anyone is logged in. Nothing else is public. */
export async function publicRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/public/shop', async () => {
    const { shopName, theme, accent } = getSettings();
    return { shopName, theme, accent };
  });
}
