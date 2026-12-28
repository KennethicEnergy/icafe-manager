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
  /** How long a maintenance unlock lasts before the PC locks itself again. */
  staffUnlockMs: Number(process.env.STAFF_UNLOCK_MINUTES ?? 15) * 60_000,
  ownerUnlockMs: Number(process.env.OWNER_UNLOCK_MINUTES ?? 60) * 60_000,
  dashboardDir: path.resolve(process.env.DASHBOARD_DIR ?? '../dashboard/dist'),
};

// The example values are public on GitHub, so running with them would let anyone in.
if (config.clientKey === 'change-me-to-a-long-random-string' || config.clientKey.length < 12) {
  throw new Error('CLIENT_KEY in .env is the example value or too short. Set your own, at least 12 characters.');
}
