import 'dotenv/config';
import path from 'node:path';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env (see .env.example)`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  clientKey: required('CLIENT_KEY'),
  dataDir: path.resolve(process.env.DATA_DIR ?? './data'),
  tzOffsetHours: Number(process.env.TZ_OFFSET_HOURS ?? 8),
  ownerUsername: process.env.OWNER_USERNAME ?? '',
  ownerPassword: process.env.OWNER_PASSWORD ?? '',
  dashboardDir: path.resolve(process.env.DASHBOARD_DIR ?? '../dashboard/dist'),
};

if (config.clientKey === 'change-me-to-a-long-random-string') {
  console.warn('[config] CLIENT_KEY is still the example value. Change it in .env before opening the shop.');
}
