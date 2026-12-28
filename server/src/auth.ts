import type { FastifyReply, FastifyRequest } from 'fastify';
import { db, type Role, type StaffRow } from './db.js';
import { randomToken, sha256 } from './security.js';

export const COOKIE = 'ct_session';
const TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;

export interface StaffUser {
  id: number;
  username: string;
  role: Role;
}

export function createStaffToken(staffId: number): string {
  const token = randomToken();
  db.prepare(`DELETE FROM staff_tokens WHERE expires_at < ?`).run(Date.now());
  db.prepare(`INSERT INTO staff_tokens (token_hash, staff_id, expires_at) VALUES (?, ?, ?)`).run(
    sha256(token),
    staffId,
    Date.now() + TOKEN_TTL_MS,
  );
  return token;
}

export function revokeStaffToken(token: string): void {
  db.prepare(`DELETE FROM staff_tokens WHERE token_hash = ?`).run(sha256(token));
}

export function staffFromToken(token: string | undefined): StaffUser | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT s.id, s.username, s.role FROM staff_tokens t JOIN staff s ON s.id = t.staff_id WHERE t.token_hash = ? AND t.expires_at > ?`,
    )
    .get(sha256(token), Date.now()) as StaffUser | undefined;
  return row ?? null;
}

export function getStaff(request: FastifyRequest): StaffUser | null {
  return staffFromToken(request.cookies[COOKIE]);
}

/** Returns the signed-in staff member, or sends 401/403 and returns null. */
export function requireStaff(request: FastifyRequest, reply: FastifyReply, role?: Role): StaffUser | null {
  const staff = getStaff(request);
  if (!staff) {
    reply.code(401).send({ error: 'Please log in again.' });
    return null;
  }
  if (role === 'owner' && staff.role !== 'owner') {
    reply.code(403).send({ error: 'Only the super admin can do this.' });
    return null;
  }
  return staff;
}

export function findStaffByUsername(username: string): StaffRow | undefined {
  return db.prepare(`SELECT * FROM staff WHERE username = ?`).get(username) as StaffRow | undefined;
}
