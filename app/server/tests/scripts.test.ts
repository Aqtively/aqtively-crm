import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { nextScriptName } from '../src/scripts.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let ownerCookie = '';
let agentCookie = '';
const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  const hash = await hashPassword(PASSWORD);
  for (const [email, name, role] of [
    [OWNER_EMAIL, 'Test Owner', 'owner'],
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

async function addScript(leadId: string, payload: Record<string, unknown>, cookie = ownerCookie) {
  return app.inject({ method: 'POST', url: `/api/leads/${leadId}/scripts`, headers: { cookie }, payload });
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
  agentCookie = await login(AGENT_EMAIL);
});

describe('lead scripts', () => {
  it('gives default names Script 1, Script 2, ... and lets a user rename them', async () => {
    const leadId = await createLead({ first_name: 'Ann', last_name: 'One', phone: '+18135550301' });

    const first = await addScript(leadId, { text: 'Hi, this is Walter with Aqtively.' });
    expect(first.statusCode, JSON.stringify(first.json())).toBe(201);
    expect(first.json().script.name).toBe('Script 1');

    const second = await addScript(leadId, { text: 'Second script text.' });
    expect(second.json().script.name).toBe('Script 2');

    // Rename Script 1 to a custom name.
    const renamed = await app.inject({
      method: 'PATCH',
      url: `/api/leads/${leadId}/scripts/${first.json().script.id}`,
      headers: { cookie: ownerCookie },
      payload: { name: 'Opening' },
    });
    expect(renamed.statusCode, JSON.stringify(renamed.json())).toBe(200);
    expect(renamed.json().script.name).toBe('Opening');

    // The next default name still follows the highest Script N, so it is Script 3.
    const third = await addScript(leadId, { text: 'Third script text.', source_filename: 'callback.txt' });
    expect(third.statusCode, JSON.stringify(third.json())).toBe(201);
    expect(third.json().script).toMatchObject({ name: 'Script 3', source_filename: 'callback.txt' });

    // A provided name is kept as given.
    const named = await addScript(leadId, { name: 'Voicemail', text: 'Leave a short message.' });
    expect(named.json().script.name).toBe('Voicemail');

    // The lead record shows all scripts in the order they were added.
    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().scripts.map((s: { name: string }) => s.name)).toEqual(['Opening', 'Script 2', 'Script 3', 'Voicemail']);
    expect(detail.json().scripts[0].text).toBe('Hi, this is Walter with Aqtively.');
  });

  it('lets an agent add and rename a script, and validates input', async () => {
    const leadId = await createLead({ first_name: 'Bob', last_name: 'Two', phone: '+18135550302' });
    const added = await addScript(leadId, { text: 'Agent script.' }, agentCookie);
    expect(added.statusCode, JSON.stringify(added.json())).toBe(201);
    const scriptId = added.json().script.id as string;

    const renamed = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/scripts/${scriptId}`,
      headers: { cookie: agentCookie }, payload: { name: 'Follow up' },
    });
    expect(renamed.statusCode, JSON.stringify(renamed.json())).toBe(200);
    expect(renamed.json().script.name).toBe('Follow up');

    // Empty text, empty name, bad ids and unknown scripts are rejected.
    expect((await addScript(leadId, { text: '   ' })).statusCode).toBe(422);
    expect((await addScript(leadId, { name: '', text: 'x' })).statusCode).toBe(201); // empty name falls back to Script N
    const emptyRename = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/scripts/${scriptId}`,
      headers: { cookie: agentCookie }, payload: { name: '   ' },
    });
    expect(emptyRename.statusCode).toBe(422);
    expect((await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/scripts/nope`,
      headers: { cookie: agentCookie }, payload: { name: 'X' },
    })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'DELETE', url: `/api/leads/${leadId}/scripts/${uuid()}`,
      headers: { cookie: ownerCookie },
    })).statusCode).toBe(404);
    expect((await addScript(leadId, { text: 'No login' }, '')).statusCode).toBe(401);
  });

  it('deletes a script and keeps scripts away from deleted leads', async () => {
    const leadId = await createLead({ first_name: 'Cara', last_name: 'Three', phone: '+18135550303' });
    const a = (await addScript(leadId, { name: 'Keep', text: 'Keep this one.' })).json().script;
    const b = (await addScript(leadId, { name: 'Drop', text: 'Drop this one.' })).json().script;

    const del = await app.inject({
      method: 'DELETE', url: `/api/leads/${leadId}/scripts/${b.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode, JSON.stringify(del.json())).toBe(200);
    expect(del.json()).toEqual({ ok: true });

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(detail.json().scripts.map((s: { id: string }) => s.id)).toEqual([a.id]);

    const audit = await db.query(
      "select action from audit_events where entity_type = 'lead_script' and entity_id = $1 order by occurred_at asc, id asc",
      [b.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['lead.script_added', 'lead.script_deleted']);

    // After the lead is soft deleted, new scripts cannot be added.
    const gone = await app.inject({ method: 'DELETE', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(gone.statusCode).toBe(200);
    expect((await addScript(leadId, { text: 'Too late.' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
  });

  it('picks the next default name', () => {
    expect(nextScriptName([])).toBe('Script 1');
    expect(nextScriptName(['Script 1', 'Script 2'])).toBe('Script 3');
    expect(nextScriptName(['Script 1', 'Script 4'])).toBe('Script 5');
    expect(nextScriptName(['Opening', 'Voicemail'])).toBe('Script 3');
  });
});
