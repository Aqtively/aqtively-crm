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
let ownerId = '';
let adminId = '';
let agentId = '';
const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  const hash = await hashPassword(PASSWORD);
  ownerId = uuid();
  adminId = uuid();
  agentId = uuid();
  for (const [id, email, name, role] of [
    [ownerId, OWNER_EMAIL, 'Test Owner', 'owner'],
    [adminId, ADMIN_EMAIL, 'Test Admin', 'admin'],
    [agentId, AGENT_EMAIL, 'Test Agent', 'agent'],
  ] as const) {
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, $5, $6)`,
      [id, TENANT_A, email, hash, name, role],
    );
  }
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
}

async function login(email: string, password = PASSWORD): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value).split(';')[0];
}

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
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

describe('team and lead delete permission', () => {
  it('lists the team for owners and admins only and includes the delete flag', async () => {
    const owner = await app.inject({ method: 'GET', url: '/api/team', headers: { cookie: ownerCookie } });
    expect(owner.statusCode).toBe(200);
    const team = owner.json().team as { id: string; role: string; can_delete_leads: boolean; is_active: boolean }[];
    expect(team.map((m) => m.role)).toEqual(['owner', 'admin', 'agent']);
    expect(team.find((m) => m.role === 'agent')).toMatchObject({ can_delete_leads: false, is_active: true });

    const admin = await app.inject({ method: 'GET', url: '/api/team', headers: { cookie: adminCookie } });
    expect(admin.statusCode).toBe(200);

    const agent = await app.inject({ method: 'GET', url: '/api/team', headers: { cookie: agentCookie } });
    expect(agent.statusCode).toBe(403);
    expect(agent.json().error).toBe('forbidden');
  });

  it('lets an owner or admin add an agent and rejects duplicate emails and bad input', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/team',
      headers: { cookie: adminCookie },
      payload: { full_name: 'New Agent', email: 'New.Agent@test.local', password: 'AgentPass!123', role: 'agent' },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
    expect(created.json().member).toMatchObject({
      email: 'New.Agent@test.local', full_name: 'New Agent', role: 'agent', can_delete_leads: false, is_active: true,
    });

    const newCookie = await login('new.agent@test.local', 'AgentPass!123');
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: newCookie } });
    expect(me.json().user).toMatchObject({ email: 'New.Agent@test.local', role: 'agent', can_delete_leads: false });

    const dup = await app.inject({
      method: 'POST', url: '/api/team', headers: { cookie: ownerCookie },
      payload: { full_name: 'Copy', email: 'agent@test.local', password: 'AgentPass!123', role: 'agent' },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('email_in_use');

    const bad = await app.inject({
      method: 'POST', url: '/api/team', headers: { cookie: ownerCookie },
      payload: { full_name: '', email: 'nope', password: 'short' },
    });
    expect(bad.statusCode).toBe(422);

    const byAgent = await app.inject({
      method: 'POST', url: '/api/team', headers: { cookie: agentCookie },
      payload: { full_name: 'Nope', email: 'nope@test.local', password: 'AgentPass!123' },
    });
    expect(byAgent.statusCode).toBe(403);

    const audit = await db.query("select actor_id, action from audit_events where action = 'user.created'");
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].actor_id).toBe(adminId);
  });

  it('lets an admin grant and revoke single-lead delete for an agent; bulk delete stays owner/admin only', async () => {
    const one = await createLead({ first_name: 'One', last_name: 'Lead', phone: '+18135550301' });
    const two = await createLead({ first_name: 'Two', last_name: 'Lead', phone: '+18135550302' });
    const three = await createLead({ first_name: 'Three', last_name: 'Lead', phone: '+18135550303' });

    // Default: agent cannot delete one or many.
    expect((await app.inject({ method: 'DELETE', url: `/api/leads/${one}`, headers: { cookie: agentCookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/leads/bulk-delete', headers: { cookie: agentCookie }, payload: { lead_ids: [one] } })).statusCode).toBe(403);

    // Admin grants the permission.
    const grant = await app.inject({
      method: 'PATCH', url: `/api/team/${agentId}`, headers: { cookie: adminCookie }, payload: { can_delete_leads: true },
    });
    expect(grant.statusCode, JSON.stringify(grant.json())).toBe(200);
    expect(grant.json().member.can_delete_leads).toBe(true);

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: agentCookie } });
    expect(me.json().user.can_delete_leads).toBe(true);

    // Agent can now delete one lead at a time.
    const delOne = await app.inject({ method: 'DELETE', url: `/api/leads/${one}`, headers: { cookie: agentCookie } });
    expect(delOne.statusCode, JSON.stringify(delOne.json())).toBe(200);
    expect(delOne.json().deleted).toEqual([one]);

    // Still no bulk delete.
    const bulk = await app.inject({
      method: 'POST', url: '/api/leads/bulk-delete', headers: { cookie: agentCookie }, payload: { lead_ids: [two, three] },
    });
    expect(bulk.statusCode).toBe(403);
    expect(bulk.json().error).toBe('forbidden');

    // Admin revokes it. The agent loses the ability without signing in again.
    const revoke = await app.inject({
      method: 'PATCH', url: `/api/team/${agentId}`, headers: { cookie: adminCookie }, payload: { can_delete_leads: false },
    });
    expect(revoke.statusCode).toBe(200);
    expect(revoke.json().member.can_delete_leads).toBe(false);
    const delAgain = await app.inject({ method: 'DELETE', url: `/api/leads/${two}`, headers: { cookie: agentCookie } });
    expect(delAgain.statusCode).toBe(403);

    // Owners and admins still delete one or many.
    expect((await app.inject({ method: 'DELETE', url: `/api/leads/${two}`, headers: { cookie: adminCookie } })).statusCode).toBe(200);
    const ownerBulk = await app.inject({
      method: 'POST', url: '/api/leads/bulk-delete', headers: { cookie: ownerCookie }, payload: { lead_ids: [three] },
    });
    expect(ownerBulk.statusCode).toBe(200);
    expect(ownerBulk.json().deleted).toEqual([three]);

    const updates = await db.query("select actor_id, action from audit_events where action = 'user.updated' and entity_id = $1 order by rowid asc", [agentId]);
    expect(updates.rows).toHaveLength(2);
    expect(updates.rows.every((r) => r.actor_id === adminId)).toBe(true);
  });

  it('protects the owner account, blocks self-deactivation and deactivation stops sign-in', async () => {
    const ownerChange = await app.inject({
      method: 'PATCH', url: `/api/team/${ownerId}`, headers: { cookie: ownerCookie }, payload: { can_delete_leads: false },
    });
    expect(ownerChange.statusCode).toBe(403);

    const selfOff = await app.inject({
      method: 'PATCH', url: `/api/team/${adminId}`, headers: { cookie: adminCookie }, payload: { is_active: false },
    });
    expect(selfOff.statusCode).toBe(422);
    expect(selfOff.json().error).toBe('cannot_disable_self');

    const off = await app.inject({
      method: 'PATCH', url: `/api/team/${agentId}`, headers: { cookie: ownerCookie }, payload: { is_active: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().member.is_active).toBe(false);

    // Existing session stops working and login is rejected.
    expect((await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie: agentCookie } })).statusCode).toBe(401);
    const blocked = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: AGENT_EMAIL, password: PASSWORD } });
    expect(blocked.statusCode).toBe(401);

    const on = await app.inject({
      method: 'PATCH', url: `/api/team/${agentId}`, headers: { cookie: ownerCookie }, payload: { is_active: true },
    });
    expect(on.statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: AGENT_EMAIL, password: PASSWORD } })).statusCode).toBe(200);

    const unknown = await app.inject({
      method: 'PATCH', url: `/api/team/${uuid()}`, headers: { cookie: ownerCookie }, payload: { can_delete_leads: true },
    });
    expect(unknown.statusCode).toBe(404);
    const empty = await app.inject({ method: 'PATCH', url: `/api/team/${agentId}`, headers: { cookie: ownerCookie }, payload: {} });
    expect(empty.statusCode).toBe(422);
  });
});
