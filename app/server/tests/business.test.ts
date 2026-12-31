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

async function createLeadAndPerson(): Promise<{ leadId: string; personId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/leads',
    headers: { cookie: ownerCookie },
    payload: { first_name: 'Alice', last_name: 'Owner', phone: '+18135550401', state: 'FL', product_interest: 'business_protection' },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  const leadId = res.json().lead_id as string;
  const row = await db.query('select person_id from leads where id = $1', [leadId]);
  return { leadId, personId: String(row.rows[0].person_id) };
}

const businessPayload = {
  name: 'Sunrise HVAC LLC',
  dba: 'Sunrise Air',
  entity_type: 'llc',
  industry: 'HVAC',
  website: 'https://sunrise.example',
  phone: '+13055550100',
  email: 'office@sunrise.example',
  address_line1: '1 Main St',
  city: 'Miami',
  state: 'fl',
  zip: '33101',
  years_open: 12,
  employees: 9,
  annual_revenue: 1800000,
  net_profit: 240000,
  total_debt: 300000,
  business_value: 1500000,
  valuation_source: 'CPA estimate',
  buy_sell_status: 'none',
  stage: 'assessment',
  notes: 'Two owners, no buy-sell.',
};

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

describe('Business Protection workspace API', () => {
  it('creates, lists, updates and deletes a business record with owners, advisors and coverage', async () => {
    // Signed out users get no data.
    expect((await app.inject({ method: 'GET', url: '/api/businesses' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/businesses', payload: businessPayload })).statusCode).toBe(401);

    const { leadId, personId } = await createLeadAndPerson();

    // An agent can add a business record.
    const created = await app.inject({
      method: 'POST', url: '/api/businesses', headers: { cookie: agentCookie }, payload: { ...businessPayload, lead_id: leadId },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
    const business = created.json().business;
    const id = business.id as string;
    expect(business).toMatchObject({
      name: 'Sunrise HVAC LLC', dba: 'Sunrise Air', entity_type: 'llc', state: 'FL', stage: 'assessment',
      annual_revenue: 1800000, net_profit: 240000, total_debt: 300000, business_value: 1500000,
      valuation_source: 'CPA estimate', buy_sell_status: 'none', lead_id: leadId,
      people_count: 0, owners_count: 0, key_people_count: 0, coverage_count: 0,
    });
    expect(business.people).toEqual([]);

    const list = await app.inject({ method: 'GET', url: '/api/businesses', headers: { cookie: ownerCookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().businesses).toHaveLength(1);
    expect(list.json().businesses[0].id).toBe(id);

    // Add two people: one owner linked to the CRM person, one key person.
    const ownerRes = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/people`, headers: { cookie: agentCookie },
      payload: { person_id: personId, name: 'Alice Owner', role: 'Managing member', ownership_pct: 60, is_key_person: false, email: 'alice@sunrise.example' },
    });
    expect(ownerRes.statusCode, JSON.stringify(ownerRes.json())).toBe(201);
    expect(ownerRes.json().business.people[0]).toMatchObject({
      name: 'Alice Owner', person_id: personId, person_name: 'Alice Owner', ownership_pct: 60, is_key_person: false,
    });

    const keyRes = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/people`, headers: { cookie: agentCookie },
      payload: { name: 'Bob Tech', role: 'Lead technician', is_key_person: true },
    });
    expect(keyRes.statusCode, JSON.stringify(keyRes.json())).toBe(201);
    expect(keyRes.json().business.people).toHaveLength(2);
    const people = keyRes.json().business.people as { id: string; name: string; ownership_pct: number | null; is_key_person: boolean }[];
    const alice = people.find((p) => p.name === 'Alice Owner')!;
    const bob = people.find((p) => p.name === 'Bob Tech')!;
    expect(bob).toMatchObject({ is_key_person: true, ownership_pct: null });

    // Add an advisor and two coverage rows: one for the business, one for Alice.
    const advisorRes = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/advisors`, headers: { cookie: agentCookie },
      payload: { kind: 'cpa', name: 'Carol CPA', firm: 'Carol & Co', email: 'carol@cpa.example' },
    });
    expect(advisorRes.statusCode, JSON.stringify(advisorRes.json())).toBe(201);
    expect(advisorRes.json().business.advisors[0]).toMatchObject({ kind: 'cpa', name: 'Carol CPA', firm: 'Carol & Co' });

    const covBusiness = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/coverage`, headers: { cookie: agentCookie },
      payload: { subject_type: 'business', carrier: 'Mutual of Omaha', product: 'business_protection', coverage_amount: 500000, monthly_premium: 210.5 },
    });
    expect(covBusiness.statusCode, JSON.stringify(covBusiness.json())).toBe(201);

    const covPerson = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/coverage`, headers: { cookie: agentCookie },
      payload: { subject_type: 'person', subject_person_id: alice.id, carrier: 'Protective', product: 'term_life', coverage_amount: 1000000, monthly_premium: 85 },
    });
    expect(covPerson.statusCode, JSON.stringify(covPerson.json())).toBe(201);
    const detail = covPerson.json().business;
    expect(detail).toMatchObject({ people_count: 2, owners_count: 1, key_people_count: 1, coverage_count: 2 });
    expect(detail.coverage).toHaveLength(2);
    expect(detail.coverage.find((c: { subject_type: string }) => c.subject_type === 'person')).toMatchObject({
      subject_person_id: alice.id, subject_name: 'Alice Owner', product: 'term_life', coverage_amount: 1000000, monthly_premium: 85,
    });

    // Validation: missing person for person coverage, unknown CRM person, bad state, bad share, empty name, unknown lead.
    const badPersonCov = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/coverage`, headers: { cookie: agentCookie },
      payload: { subject_type: 'person', carrier: 'X' },
    });
    expect(badPersonCov.statusCode).toBe(422);
    const badLink = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/people`, headers: { cookie: agentCookie },
      payload: { person_id: uuid(), name: 'Ghost' },
    });
    expect(badLink.statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie: ownerCookie }, payload: { ...businessPayload, state: 'Florida' } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: `/api/businesses/${id}/people`, headers: { cookie: ownerCookie }, payload: { name: 'Too Much', ownership_pct: 120 } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie: ownerCookie }, payload: { ...businessPayload, name: '  ' } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie: ownerCookie }, payload: { ...businessPayload, lead_id: uuid() } })).statusCode).toBe(422);

    // Update the business: move the stage and change one field.
    const patched = await app.inject({
      method: 'PATCH', url: `/api/businesses/${id}`, headers: { cookie: agentCookie },
      payload: { ...businessPayload, stage: 'placed', buy_sell_status: 'funded', business_value: 1600000, lead_id: leadId },
    });
    expect(patched.statusCode, JSON.stringify(patched.json())).toBe(200);
    expect(patched.json().business).toMatchObject({ stage: 'placed', buy_sell_status: 'funded', business_value: 1600000, coverage_count: 2 });

    // Update a person and an advisor.
    const personPatch = await app.inject({
      method: 'PATCH', url: `/api/businesses/${id}/people/${alice.id}`, headers: { cookie: agentCookie },
      payload: { person_id: personId, name: 'Alice Owner', role: 'CEO', ownership_pct: 70, is_key_person: true },
    });
    expect(personPatch.statusCode, JSON.stringify(personPatch.json())).toBe(200);
    expect(personPatch.json().business.people.find((p: { name: string }) => p.name === 'Alice Owner')).toMatchObject({
      role: 'CEO', ownership_pct: 70, is_key_person: true,
    });

    const advisorRows = patched.json().business.advisors as { id: string }[];
    const advisorPatch = await app.inject({
      method: 'PATCH', url: `/api/businesses/${id}/advisors/${advisorRows[0].id}`, headers: { cookie: ownerCookie },
      payload: { kind: 'attorney', name: 'Carol CPA', firm: 'Carol Law' },
    });
    expect(advisorPatch.statusCode).toBe(200);
    expect(advisorPatch.json().business.advisors[0]).toMatchObject({ kind: 'attorney', firm: 'Carol Law' });

    // Removing Alice keeps her coverage row on the business and drops the person link.
    const removeAlice = await app.inject({ method: 'DELETE', url: `/api/businesses/${id}/people/${alice.id}`, headers: { cookie: agentCookie } });
    expect(removeAlice.statusCode).toBe(200);
    const afterRemove = removeAlice.json().business;
    expect(afterRemove.people).toHaveLength(1);
    const orphan = afterRemove.coverage.find((c: { carrier: string }) => c.carrier === 'Protective');
    expect(orphan).toMatchObject({ subject_type: 'business', subject_person_id: null, subject_name: null });

    // Non-UUID and unknown ids give 404.
    expect((await app.inject({ method: 'GET', url: '/api/businesses/not-a-uuid', headers: { cookie: ownerCookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${uuid()}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);

    // Delete one coverage row, then the whole business.
    const covId = afterRemove.coverage[0].id as string;
    const delCov = await app.inject({ method: 'DELETE', url: `/api/businesses/${id}/coverage/${covId}`, headers: { cookie: agentCookie } });
    expect(delCov.statusCode).toBe(200);
    expect(delCov.json().business.coverage).toHaveLength(1);

    const del = await app.inject({ method: 'DELETE', url: `/api/businesses/${id}`, headers: { cookie: agentCookie } });
    expect(del.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${id}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
    const listAfter = await app.inject({ method: 'GET', url: '/api/businesses', headers: { cookie: ownerCookie } });
    expect(listAfter.json().businesses).toHaveLength(0);

    // Child rows were removed with the business.
    for (const table of ['business_people', 'business_advisors', 'business_coverage']) {
      const row = await db.query(`select count(*) as n from ${table} where business_id = $1`, [id]);
      expect(Number(row.rows[0].n), table).toBe(0);
    }
  });

  it('records an audit event for each business change', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie: adminCookie }, payload: businessPayload });
    expect(created.statusCode).toBe(201);
    const id = created.json().business.id as string;
    const rows = await db.query(
      `select action from audit_events where tenant_id = $1 and entity_type = 'business' and entity_id = $2 order by id asc`,
      [TENANT_A, id],
    );
    expect(rows.rows.map((r) => r.action)).toEqual(['business.added']);
  });

  it('sets English or Spanish on a business record and keeps the linked lead in sync', async () => {
    const { leadId } = await createLeadAndPerson();
    const created = await app.inject({
      method: 'POST',
      url: '/api/businesses',
      headers: { cookie: ownerCookie },
      payload: { ...businessPayload, lead_id: leadId, language: 'es' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().business.language).toBe('es');
    const id = created.json().business.id as string;

    // The linked lead gets the same call language.
    const leadRow = await db.query('select language from leads where id = $1', [leadId]);
    expect(leadRow.rows[0].language).toBe('es');

    // Business filter returns the linked lead; English filter does not.
    const biz = await app.inject({ method: 'GET', url: '/api/leads?business=1', headers: { cookie: ownerCookie } });
    expect(biz.statusCode).toBe(200);
    expect(biz.json().leads.map((l: { id: string }) => l.id)).toContain(leadId);
    const en = await app.inject({ method: 'GET', url: '/api/leads?language=en', headers: { cookie: ownerCookie } });
    expect(en.json().leads.map((l: { id: string }) => l.id)).not.toContain(leadId);
    const es = await app.inject({ method: 'GET', url: '/api/leads?language=es', headers: { cookie: ownerCookie } });
    expect(es.json().leads.map((l: { id: string }) => l.id)).toContain(leadId);

    // Switching the business to English also switches the lead.
    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/businesses/${id}`,
      headers: { cookie: ownerCookie },
      payload: { ...businessPayload, lead_id: leadId, language: 'en' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().business.language).toBe('en');
    const leadAfter = await db.query('select language from leads where id = $1', [leadId]);
    expect(leadAfter.rows[0].language).toBe('en');

    // A bad language value is rejected; a new record defaults to English.
    expect((await app.inject({
      method: 'POST', url: '/api/businesses', headers: { cookie: ownerCookie }, payload: { ...businessPayload, language: 'fr' },
    })).statusCode).toBe(422);
    const plain = await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie: ownerCookie }, payload: businessPayload });
    expect(plain.statusCode).toBe(201);
    expect(plain.json().business.language).toBe('en');
  });
});
