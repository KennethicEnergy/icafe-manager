import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import { config } from './config.js';
import { backupDatabase, db } from './db.js';
import { logActivity } from './activity.js';
import { COOKIE, staffFromToken } from './auth.js';
import { hashSecret } from './security.js';
import { adminRoutes } from './routes/admin.js';
import { publicRoutes } from './routes/public.js';
import { requestRoutes } from './routes/requests.js';
import { cleanUpPrints } from './prints.js';
import * as hub from './hub.js';

function ensureOwner(): void {
  const count = (db.prepare(`SELECT COUNT(*) AS n FROM staff`).get() as { n: number }).n;
  if (count > 0) return;
  if (!config.ownerUsername || config.ownerPassword.length < 8) {
    throw new Error('No staff accounts yet. Set OWNER_USERNAME and OWNER_PASSWORD (8+ characters) in .env and start again.');
  }
  if (config.ownerPassword === 'change-this-password') {
    throw new Error('OWNER_PASSWORD in .env is still the example value. Set your own (8+ characters) and start again.');
  }
  db.prepare(`INSERT INTO staff (username, password_hash, role, created_at) VALUES (?, ?, 'owner', ?)`).run(
    config.ownerUsername,
    hashSecret(config.ownerPassword),
    Date.now(),
  );
  console.log(`[setup] Created super admin account "${config.ownerUsername}". Change its password from the dashboard.`);
}

async function main(): Promise<void> {
  ensureOwner();
  const open = hub.prepareResume();
  logActivity(null, 'server_start', open ? `${open} session(s) were running when it stopped` : '');

  const app = Fastify({ logger: { level: 'warn' }, trustProxy: 'loopback' });
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.register(async (scope) => {
    scope.get('/ws/client', { websocket: true }, (socket, request) => {
      hub.handleClientSocket(socket, request.ip);
    });
    scope.get('/ws/admin', { websocket: true }, (socket, request) => {
      const staff = staffFromToken(request.cookies[COOKIE]);
      if (!staff) {
        socket.close(4401, 'login required');
        return;
      }
      hub.addAdminSocket(socket, staff);
    });
  });

  await app.register(publicRoutes);
  await app.register(adminRoutes);
  await app.register(requestRoutes);
  app.get('/api/health', async () => ({ ok: true, time: Date.now() }));

  if (fs.existsSync(config.dashboardDir)) {
    await app.register(fastifyStatic, { root: config.dashboardDir });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api') && !request.url.startsWith('/ws')) {
        return reply.sendFile('index.html');
      }
      reply.code(404).send({ error: 'Not found' });
    });
  } else {
    console.warn(`[startup] Dashboard not built yet (${config.dashboardDir} missing). Run "npm run build" in the dashboard folder.`);
  }

  hub.startClock();

  const runBackup = () =>
    backupDatabase()
      .then((file) => console.log(`[backup] Saved ${file}`))
      .catch((err) => console.error('[backup] Failed:', err));
  runBackup();
  setInterval(runBackup, 24 * 3_600_000);

  cleanUpPrints();
  setInterval(() => cleanUpPrints(), 10 * 60_000);

  await app.listen({ host: '0.0.0.0', port: config.port });
  console.log(`CafeTime server running on port ${config.port}`);
  console.log(`  Dashboard:        http://<this-pc-ip>:${config.port}/`);
  console.log(`  Client WebSocket: ws://<this-pc-ip>:${config.port}/ws/client`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
