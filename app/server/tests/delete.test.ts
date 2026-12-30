import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const ADMIN_EMAIL = 'admin@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let ownerCookie = '';
let adminCookie = '';
let agentCookie = '';
const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  const hash = await hashPassword(PASSWORD);
  for (const [email, name, role] of [
    [OWNER_EMAIL, 'Test Owner', 'owner'],
    [ADMIN_EMAIL, 'Test Admin', 'admin'],
    [AGENT_EMAIL, 'Test Agent', 'agent'],
  ] as const) {
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, $5, $6)`,
      [uuid(), TENANT_A, email, hash, name, role],
    );
  }
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
}

async function listIds(cookie: string): Promise<string[]> {
  const res = await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } });
  return (res.json().leads as { id: string }[]).map((l) => l.id);
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  ownerCookie = await login(OWNER_EMAIL);
  adminCookie = await login(ADMIN_EMAIL);
  agentCookie = await login(AGENT_EMAIL);
});

describe('lead delete', () => {
  it('lets the owner delete one lead, hides it everywhere, and cancels queued texts', async () => {
    const keepId = await createLead({ first_name: 'Keep', last_name: 'Me', phone: '+18135550201' });
    const goneId = await createLead({ first_name: 'Del', last_name: 'Ete', phone: '+18135550202' });
    await db.query(
      `INSERT INTO consent_records (id, tenant_id, person_id, channel, purpose, status, consent_text, granted_at)
       VALUES ($1, $2, (select person_id from leads where id = $3), 'sms', 'marketing', 'granted', 'I agree to texts.', '2099-01-01T00:00:00.000Z')`,
      [uuid(), TENANT_A, goneId],
    );
    const queued = await app.inject({
      method: 'POST', url: '/api/messages/campaigns', headers: { cookie: ownerCookie },
      payload: { channel: 'sms', body: 'Hello there', lead_ids: [goneId] },
    });
    expect(queued.statusCode, JSON.stringify(queued.json())).toBe(201);
    expect(queued.json().queued).toHaveLength(1);

    const del = await app.inject({ method: 'DELETE', url: `/api/leads/${goneId}`, headers: { cookie: ownerCookie } });
    expect(del.statusCode, JSON.stringify(del.json())).toBe(200);
    expect(del.json()).toEqual({ deleted: [goneId], not_found: [] });

    // Gone from the list, the record and the dashboard.
    expect(await listIds(ownerCookie)).toEqual([keepId]);
    expect((await app.inject({ method: 'GET', url: `/api/leads/${goneId}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
    const dash = (await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: ownerCookie } })).json();
    expect(dash.cards.total).toBe(1);
    expect(dash.sources.find((s: { key: string }) => s.key === 'manual').count).toBe(1);

    // Proof rows stay, the row is soft deleted, the audit log notes who deleted it, and the text job is canceled.
    const row = await db.query('select deleted_at, deleted_by_user_id from leads where id = $1', [goneId]);
    expect(row.rows[0].deleted_at).toBeTruthy();
    expect(row.rows[0].deleted_by_user_id).toBeTruthy();
    const audit = await db.query("select actor_type, actor_id, action from audit_events where entity_id = $1 and action = 'lead.deleted'", [goneId]);
    expect(audit.rows[0]).toMatchObject({ actor_type: 'user', action: 'lead.deleted' });
    const jobs = await db.query('select status, error from message_jobs where lead_id = $1', [goneId]);
    expect(jobs.rows[0]).toMatchObject({ status: 'canceled', error: 'Lead deleted' });
    expect((await db.query('select id from lead_attributions where lead_id = $1', [goneId])).rows).toHaveLength(1);

    // A deleted lead cannot be deleted again, opened, edited or used for a referral.
    expect((await app.inject({ method: 'DELETE', url: `/api/leads/${goneId}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/leads/${goneId}`, headers: { cookie: ownerCookie }, payload: { status: 'contacted' } })).statusCode).toBe(404);

    // The contact can come back as a new lead.
    const again = await app.inject({
      method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie },
      payload: { first_name: 'Del', last_name: 'Ete', phone: '+18135550202' },
    });
    expect(again.statusCode).toBe(201);
    expect(await listIds(ownerCookie)).toContain(again.json().lead_id);
  });

  it('blocks agents from deleting one lead or many, and lets an admin bulk delete', async () => {
    const a = await createLead({ first_name: 'Ann', last_name: 'One', phone: '+18135550203' });
    const b = await createLead({ first_name: 'Bob', last_name: 'Two', phone: '+18135550204' });
    const c = await createLead({ first_name: 'Cara', last_name: 'Three', phone: '+18135550205' });

    // Agent: 403 on single and bulk delete; nothing changes.
    const agentOne = await app.inject({ method: 'DELETE', url: `/api/leads/${a}`, headers: { cookie: agentCookie } });
    expect(agentOne.statusCode).toBe(403);
    expect(agentOne.json().error).toBe('forbidden');
    const agentBulk = await app.inject({
      method: 'POST', url: '/api/leads/bulk-delete', headers: { cookie: agentCookie }, payload: { lead_ids: [a, b] },
    });
    expect(agentBulk.statusCode).toBe(403);
    expect(agentBulk.json().error).toBe('forbidden');
    expect((await listIds(ownerCookie)).sort()).toEqual([a, b, c].sort());

    // Not logged in: 401.
    expect((await app.inject({ method: 'DELETE', url: `/api/leads/${a}` })).statusCode).toBe(401);

    // Admin bulk deletes two of three, plus one unknown id.
    const bulk = await app.inject({
      method: 'POST', url: '/api/leads/bulk-delete', headers: { cookie: adminCookie }, payload: { lead_ids: [a, b, 'nope'] },
    });
    expect(bulk.statusCode, JSON.stringify(bulk.json())).toBe(200);
    expect(bulk.json()).toEqual({ deleted: [a, b], not_found: ['nope'] });
    expect(await listIds(ownerCookie)).toEqual([c]);

    const empty = await app.inject({ method: 'POST', url: '/api/leads/bulk-delete', headers: { cookie: adminCookie }, payload: { lead_ids: [] } });
    expect(empty.statusCode).toBe(422);
  });
});
