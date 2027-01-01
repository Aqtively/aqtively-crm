import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db.js';

const scrypt = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
) => Promise<Buffer>;

export const SESSION_COOKIE = 'aqtively_session';
const SESSION_DAYS = 30;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = await scrypt(password, salt, expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export interface SessionUser {
  id: string;
  tenant_id: string;
  email: string;
  full_name: string;
  role: string;
  locale: 'en' | 'es';
  can_delete_leads: number | boolean;
  csrf_token?: string;
}

export async function createSession(
  client: Db,
  tenantId: string,
  userId: string,
  meta: { ip?: string | null; userAgent?: string | null },
): Promise<{ token: string; csrfToken: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await client.query(
    `insert into sessions (id, tenant_id, user_id, token_hash, csrf_token, expires_at, ip, user_agent)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [crypto.randomUUID(), tenantId, userId, hashToken(token), csrfToken, expiresAt, meta.ip ?? null, meta.userAgent ?? null],
  );
  return { token, csrfToken, expiresAt };
}

/** Resolve a session token to its user and tenant. Sessions carry their own tenant id. */
export async function getUserBySession(
  client: Db,
  tokenHash: string,
  tenantId?: string,
): Promise<SessionUser | null> {
  const { rows } = await client.query(
    `select u.id, u.tenant_id, u.email, u.full_name, u.role, u.locale, u.can_delete_leads, s.csrf_token
       from sessions s
       join users u on u.id = s.user_id and u.tenant_id = s.tenant_id
      where s.token_hash = $1
        and s.expires_at > $2
        and u.is_active = 1
        and ($3 is null or s.tenant_id = $3)
      limit 1`,
    [tokenHash, new Date().toISOString(), tenantId ?? null],
  );
  return (rows[0] as SessionUser | undefined) ?? null;
}

export async function deleteSession(client: Db, tokenHash: string, tenantId?: string): Promise<void> {
  await client.query('delete from sessions where token_hash = $1 and ($2 is null or tenant_id = $2)', [tokenHash, tenantId ?? null]);
}
