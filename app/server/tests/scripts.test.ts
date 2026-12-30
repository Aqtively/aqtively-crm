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

async function addScript(payload: Record<string, unknown>, cookie = ownerCookie) {
  return app.inject({ method: 'POST', url: '/api/scripts', headers: { cookie }, payload });
}

async function selectScripts(leadId: string, scriptIds: string[], cookie = ownerCookie) {
  return app.inject({
    method: 'PUT', url: `/api/leads/${leadId}/scripts`, headers: { cookie }, payload: { script_ids: scriptIds },
  });
}

async function listLibrary(cookie = ownerCookie) {
  return app.inject({ method: 'GET', url: '/api/scripts', headers: { cookie } });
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

describe('shared call scripts', () => {
  it('keeps one team library with default names, rename, and lets each lead pick scripts', async () => {
    const leadA = await createLead({ first_name: 'Ann', last_name: 'One', phone: '+18135550301' });
    const leadB = await createLead({ first_name: 'Bob', last_name: 'Two', phone: '+18135550302' });

    const first = await addScript({ text: 'Hi, this is Walter with Aqtively.' });
    expect(first.statusCode, JSON.stringify(first.json())).toBe(201);
    expect(first.json().script.name).toBe('Script 1');

    const second = await addScript({ text: 'Second script text.' });
    expect(second.json().script.name).toBe('Script 2');

    // Rename Script 1 to a custom name.
    const renamed = await app.inject({
      method: 'PATCH',
      url: `/api/scripts/${first.json().script.id}`,
      headers: { cookie: ownerCookie },
      payload: { name: 'Opening' },
    });
    expect(renamed.statusCode, JSON.stringify(renamed.json())).toBe(200);
    expect(renamed.json().script.name).toBe('Opening');

    // The next default name still follows the highest Script N, so it is Script 3.
    const third = await addScript({ text: 'Third script text.', source_filename: 'callback.txt' });
    expect(third.statusCode, JSON.stringify(third.json())).toBe(201);
    expect(third.json().script).toMatchObject({ name: 'Script 3', source_filename: 'callback.txt' });

    // A provided name is kept as given.
    const named = await addScript({ name: 'Voicemail', text: 'Leave a short message.' });
    expect(named.json().script.name).toBe('Voicemail');

    const library = await listLibrary();
    expect(library.statusCode).toBe(200);
    expect(library.json().scripts.map((s: { name: string }) => s.name)).toEqual([
      'Opening', 'Script 2', 'Script 3', 'Voicemail',
    ]);

    // A new lead starts with no scripts, and the library is shared with agents.
    const emptyDetail = await app.inject({ method: 'GET', url: `/api/leads/${leadA}`, headers: { cookie: ownerCookie } });
    expect(emptyDetail.json().scripts).toEqual([]);
    expect((await listLibrary(agentCookie)).json().scripts).toHaveLength(4);

    // Pick two scripts for lead A and one for lead B.
    const pick = await selectScripts(leadA, [named.json().script.id, first.json().script.id]);
    expect(pick.statusCode, JSON.stringify(pick.json())).toBe(200);
    expect(pick.json().scripts.map((s: { name: string }) => s.name)).toEqual(['Voicemail', 'Opening']);
    await selectScripts(leadB, [third.json().script.id]);

    const detailA = await app.inject({ method: 'GET', url: `/api/leads/${leadA}`, headers: { cookie: ownerCookie } });
    expect(detailA.json().scripts.map((s: { name: string }) => s.name)).toEqual(['Voicemail', 'Opening']);
    expect(detailA.json().scripts[1].text).toBe('Hi, this is Walter with Aqtively.');
    const detailB = await app.inject({ method: 'GET', url: `/api/leads/${leadB}`, headers: { cookie: ownerCookie } });
    expect(detailB.json().scripts.map((s: { name: string }) => s.name)).toEqual(['Script 3']);

    // Changing the pick replaces the list (removes Opening, keeps Script 3).
    const pick2 = await selectScripts(leadA, [third.json().script.id]);
    expect(pick2.json().scripts.map((s: { name: string }) => s.name)).toEqual(['Script 3']);
  });

  it('lets agents view and pick scripts, but only owners and admins edit the library', async () => {
    const leadId = await createLead({ first_name: 'Cara', last_name: 'Three', phone: '+18135550303' });
    const added = await addScript({ name: 'Opening', text: 'Owner script.' });
    const scriptId = added.json().script.id as string;

    // Agent can read the library and choose scripts for a lead (any signed-in user can).
    expect((await listLibrary(agentCookie)).json().scripts).toHaveLength(1);
    const agentPick = await selectScripts(leadId, [scriptId], agentCookie);
    expect(agentPick.statusCode, JSON.stringify(agentPick.json())).toBe(200);
    expect(agentPick.json().scripts.map((s: { name: string }) => s.name)).toEqual(['Opening']);

    // Agent cannot add, rename or delete library scripts.
    expect((await addScript({ text: 'Agent script.' }, agentCookie)).statusCode).toBe(403);
    expect((await app.inject({
      method: 'PATCH', url: `/api/scripts/${scriptId}`, headers: { cookie: agentCookie }, payload: { name: 'Mine' },
    })).statusCode).toBe(403);
    expect((await app.inject({
      method: 'DELETE', url: `/api/scripts/${scriptId}`, headers: { cookie: agentCookie },
    })).statusCode).toBe(403);

    // Validation for the owner.
    expect((await addScript({ text: '   ' })).statusCode).toBe(422);
    expect((await addScript({ name: '', text: 'x' })).statusCode).toBe(201); // empty name falls back to Script N
    expect((await app.inject({
      method: 'PATCH', url: `/api/scripts/${scriptId}`, headers: { cookie: ownerCookie }, payload: { name: '   ' },
    })).statusCode).toBe(422);
    expect((await app.inject({
      method: 'PATCH', url: '/api/scripts/nope', headers: { cookie: ownerCookie }, payload: { name: 'X' },
    })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/scripts/${uuid()}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
    expect((await selectScripts(leadId, [uuid()])).statusCode).toBe(404);
    expect((await app.inject({
      method: 'PUT', url: `/api/leads/${leadId}/scripts`, headers: { cookie: ownerCookie }, payload: { script_ids: ['nope'] },
    })).statusCode).toBe(422);

    // Login is required for everything.
    expect((await listLibrary('')).statusCode).toBe(401);
    expect((await selectScripts(leadId, [scriptId], '')).statusCode).toBe(401);
  });

  it('deletes a library script from every lead and keeps selections away from deleted leads', async () => {
    const leadId = await createLead({ first_name: 'Dan', last_name: 'Four', phone: '+18135550304' });
    const a = (await addScript({ name: 'Keep', text: 'Keep this one.' })).json().script;
    const b = (await addScript({ name: 'Drop', text: 'Drop this one.' })).json().script;
    await selectScripts(leadId, [a.id, b.id]);

    const del = await app.inject({
      method: 'DELETE', url: `/api/scripts/${b.id}`, headers: { cookie: ownerCookie },
    });
    expect(del.statusCode, JSON.stringify(del.json())).toBe(200);
    expect(del.json()).toEqual({ ok: true });

    const library = await listLibrary();
    expect(library.json().scripts.map((s: { id: string }) => s.id)).toEqual([a.id]);
    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(detail.json().scripts.map((s: { id: string }) => s.id)).toEqual([a.id]);

    const audit = await db.query(
      "select action from audit_events where entity_type = 'script' and entity_id = $1 order by occurred_at asc, id asc",
      [b.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['script.added', 'script.deleted']);

    // After the lead is soft deleted, scripts cannot be picked for it.
    const gone = await app.inject({ method: 'DELETE', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(gone.statusCode).toBe(200);
    expect((await selectScripts(leadId, [a.id])).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
  });

  it('picks the next default name', () => {
    expect(nextScriptName([])).toBe('Script 1');
    expect(nextScriptName(['Script 1', 'Script 2'])).toBe('Script 3');
    expect(nextScriptName(['Script 1', 'Script 4'])).toBe('Script 5');
    expect(nextScriptName(['Opening', 'Voicemail'])).toBe('Script 3');
  });
});
