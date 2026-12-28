import { db } from './db.js';
import type { StaffUser } from './auth.js';

/**
 * Everything staff do that could give away time or hide something. There is no way to edit or delete
 * entries from the dashboard; only someone with access to the server PC's files could.
 */
export function logActivity(actor: Pick<StaffUser, 'username' | 'role'> | null, action: string, detail = ''): void {
  db.prepare(`INSERT INTO activity (at, staff_name, role, action, detail) VALUES (?, ?, ?, ?, ?)`).run(
    Date.now(),
    actor?.username ?? 'CafeTime',
    actor?.role ?? 'system',
    action,
    detail.slice(0, 1500),
  );
}
