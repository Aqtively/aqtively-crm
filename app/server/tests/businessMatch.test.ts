import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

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
  for (const [email, name, role] of [[OWNER_EMAIL, 'Test Owner', 'owner'], [AGENT_EMAIL, 'Test Agent', 'agent']] as const) {
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, $5, $6)`,
      [uuid(), TENANT_A, email, hash, name, role],
    );
  }
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

const businessPayload = {
  name: 'Sunrise HVAC LLC',
  entity_type: 'llc',
  industry: 'HVAC',
  city: 'Miami',
  state: 'FL',
  years_open: 12,
  employees: 9,
  annual_revenue: 1800000,
  net_profit: 240000,
  total_debt: 300000,
  business_value: 1500000,
  stage: 'assessment',
};

const termCarrierPayload = {
  name: 'Term Test Co',
  plan: 'Term 20',
  underwriting: 'full',
  products: ['term_life', 'key_person'],
  min_age: 18,
  max_age: 70,
  min_coverage: 100000,
  max_coverage: 2000000,
  requirements: ['exam', 'labs', 'aps', 'financial_statement'],
  rules: { cancer: 'review' },
  notes: 'Test carrier. Confirm the current guide.',
  source_checked_at: '2026-01-15',
};

const termAnswers = {
  age: 45,
  gender: 'male',
  state: 'FL',
  tobacco: 'no',
  coverage: 500000,
  conditions: ['cancer'],
};

async function createBusiness(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie: ownerCookie }, payload: businessPayload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().business.id as string;
}

async function addPerson(businessId: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: `/api/businesses/${businessId}/people`,
    headers: { cookie: ownerCookie },
    payload: { name: 'Bob Tech', role: 'Lead technician', is_key_person: true },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return (res.json().business.people[0].id as string);
}

async function createTermCarrier(): Promise<string> {
  // First read adds the six starter final-expense carriers, like the Carrier Guide page does.
  const starters = await app.inject({ method: 'GET', url: '/api/carriers', headers: { cookie: ownerCookie } });
  expect(starters.json().carriers.length).toBe(6);
  const res = await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: termCarrierPayload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().carrier.id as string;
}

async function saveMatch(businessId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/api/businesses/${businessId}/matches`,
    headers: { cookie: agentCookie },
    payload,
  });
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

describe('Business Protection carrier match and checklist API', () => {
  it('matches a business person against the carrier guide and saves the match', async () => {
    // Signed out users cannot run a match.
    expect((await app.inject({
      method: 'POST', url: `/api/businesses/${uuid()}/matches`,
      payload: { product: 'term_life', answers: termAnswers },
    })).statusCode).toBe(401);

    const id = await createBusiness();
    const personId = await addPerson(id);
    const carrierId = await createTermCarrier();

    // An agent runs a match for the key person on term life. Starter carriers are final expense only, so they are skipped.
    const saved = await saveMatch(id, { person_id: personId, product: 'term_life', answers: termAnswers });
    expect(saved.statusCode, JSON.stringify(saved.json())).toBe(201);
    const business = saved.json().business;
    expect(business.matches).toHaveLength(1);
    const match = business.matches[0];
    expect(match).toMatchObject({
      business_id: id, person_id: personId, person_name: 'Bob Tech', product: 'term_life',
      chosen_carrier: null, requirements: [],
    });
    expect(match.answers).toMatchObject({ age: 45, state: 'FL', coverage: 500000, product: 'term_life' });
    expect(match.result.total).toBe(7);
    expect(match.result.skipped).toBe(6);
    expect(match.result.declined).toHaveLength(0);
    expect(match.result.matches).toHaveLength(1);
    expect(match.result.matches[0]).toMatchObject({
      carrier_id: carrierId, name: 'Term Test Co', plan: 'Term 20', underwriting: 'full',
      fit: 'possible', source_checked_at: '2026-01-15', monthly_premium: null,
      requirements: ['exam', 'labs', 'aps', 'financial_statement'],
    });
    expect(match.result.matches[0].watch_outs).toEqual([{ code: 'condition', condition: 'cancer' }]);

    // A product with no carrier in the guide saves an empty match (the UI explains how to add carriers).
    const none = await saveMatch(id, { product: 'iul', answers: { age: 45, state: 'FL' } });
    expect(none.statusCode, JSON.stringify(none.json())).toBe(201);
    const iul = none.json().business.matches.find((m: { product: string }) => m.product === 'iul');
    expect(iul.result.matches).toHaveLength(0);
    expect(iul.result.skipped).toBe(7);
    expect(iul.person_name).toBeNull();

    // Validation: bad product, missing age, unknown person, unknown business.
    expect((await saveMatch(id, { product: 'spaceship', answers: termAnswers })).statusCode).toBe(422);
    expect((await saveMatch(id, { product: 'term_life', answers: { state: 'FL' } })).statusCode).toBe(422);
    expect((await saveMatch(id, { person_id: uuid(), product: 'term_life', answers: termAnswers })).statusCode).toBe(404);
    expect((await saveMatch(uuid(), { product: 'term_life', answers: termAnswers })).statusCode).toBe(404);

    // Delete one match and its checklist rows.
    const del = await app.inject({
      method: 'DELETE', url: `/api/businesses/${id}/matches/${match.id}`, headers: { cookie: agentCookie },
    });
    expect(del.statusCode, JSON.stringify(del.json())).toBe(200);
    expect(del.json().business.matches).toHaveLength(1);
    expect((await app.inject({
      method: 'DELETE', url: `/api/businesses/${id}/matches/${uuid()}`, headers: { cookie: agentCookie },
    })).statusCode).toBe(404);

    const audit = await db.query("select count(*) as n from audit_events where action = 'business.match_saved' and entity_id = $1", [id]);
    expect(Number(audit.rows[0].n)).toBe(2);
  });

  it('builds the requirement checklist from the chosen carrier and keeps statuses on re-choice', async () => {
    const id = await createBusiness();
    const personId = await addPerson(id);
    const carrierId = await createTermCarrier();
    const saved = await saveMatch(id, { person_id: personId, product: 'term_life', answers: termAnswers });
    const matchId = saved.json().business.matches[0].id as string;

    // A final expense carrier cannot be chosen for a term life match.
    const carriersRes = await app.inject({ method: 'GET', url: '/api/carriers', headers: { cookie: ownerCookie } });
    const finalExpense = carriersRes.json().carriers.find((c: { name: string }) => c.name === 'Mutual of Omaha');
    const wrong = await app.inject({
      method: 'PUT', url: `/api/businesses/${id}/matches/${matchId}/chosen-carrier`,
      headers: { cookie: agentCookie }, payload: { carrier_id: finalExpense.id },
    });
    expect(wrong.statusCode).toBe(422);
    expect((await app.inject({
      method: 'PUT', url: `/api/businesses/${id}/matches/${uuid()}/chosen-carrier`,
      headers: { cookie: agentCookie }, payload: { carrier_id: carrierId },
    })).statusCode).toBe(404);

    // Choose the term carrier: snapshot plus one checklist row per carrier requirement.
    const chosen = await app.inject({
      method: 'PUT', url: `/api/businesses/${id}/matches/${matchId}/chosen-carrier`,
      headers: { cookie: agentCookie }, payload: { carrier_id: carrierId },
    });
    expect(chosen.statusCode, JSON.stringify(chosen.json())).toBe(200);
    let match = chosen.json().business.matches[0];
    expect(match.chosen_carrier).toMatchObject({
      id: carrierId, name: 'Term Test Co', plan: 'Term 20', underwriting: 'full',
    });
    expect(typeof match.chosen_carrier.chosen_at).toBe('string');
    expect(match.requirements.map((r: { requirement_key: string }) => r.requirement_key)).toEqual([
      'exam', 'labs', 'aps', 'financial_statement',
    ]);
    expect(match.requirements.every((r: { status: string }) => r.status === 'pending')).toBe(true);

    // Mark one item received with a note; bad status and unknown item are rejected.
    const examId = match.requirements[0].id as string;
    const patched = await app.inject({
      method: 'PATCH', url: `/api/businesses/${id}/matches/${matchId}/requirements/${examId}`,
      headers: { cookie: agentCookie }, payload: { status: 'received', notes: 'Done at clinic' },
    });
    expect(patched.statusCode, JSON.stringify(patched.json())).toBe(200);
    match = patched.json().business.matches[0];
    expect(match.requirements[0]).toMatchObject({ requirement_key: 'exam', status: 'received', notes: 'Done at clinic' });
    expect((await app.inject({
      method: 'PATCH', url: `/api/businesses/${id}/matches/${matchId}/requirements/${examId}`,
      headers: { cookie: agentCookie }, payload: { status: 'lost' },
    })).statusCode).toBe(422);
    expect((await app.inject({
      method: 'PATCH', url: `/api/businesses/${id}/matches/${matchId}/requirements/${uuid()}`,
      headers: { cookie: agentCookie }, payload: { status: 'requested' },
    })).statusCode).toBe(404);

    // Add a custom checklist item.
    const added = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/matches/${matchId}/requirements`,
      headers: { cookie: agentCookie }, payload: { label: 'Driver license copy' },
    });
    expect(added.statusCode, JSON.stringify(added.json())).toBe(201);
    match = added.json().business.matches[0];
    expect(match.requirements).toHaveLength(5);
    expect(match.requirements[4]).toMatchObject({
      requirement_key: null, label: 'Driver license copy', status: 'pending',
    });
    expect((await app.inject({
      method: 'POST', url: `/api/businesses/${id}/matches/${matchId}/requirements`,
      headers: { cookie: agentCookie }, payload: { label: '   ' },
    })).statusCode).toBe(422);

    // The owner edits the carrier guide: requirements become exam and phone interview.
    const ownerCarriers = await app.inject({ method: 'GET', url: '/api/carriers', headers: { cookie: ownerCookie } });
    const current = ownerCarriers.json().carriers.find((c: { id: string }) => c.id === carrierId);
    const update = { ...current, requirements: ['exam', 'phone_interview'] };
    delete (update as Record<string, unknown>).id;
    delete (update as Record<string, unknown>).created_at;
    delete (update as Record<string, unknown>).updated_at;
    const carrierPatched = await app.inject({
      method: 'PATCH', url: `/api/carriers/${carrierId}`, headers: { cookie: ownerCookie }, payload: update,
    });
    expect(carrierPatched.statusCode, JSON.stringify(carrierPatched.json())).toBe(200);

    // Choose the carrier again: kept rows keep status and notes; removed rows go; custom rows stay.
    const reChosen = await app.inject({
      method: 'PUT', url: `/api/businesses/${id}/matches/${matchId}/chosen-carrier`,
      headers: { cookie: ownerCookie }, payload: { carrier_id: carrierId },
    });
    expect(reChosen.statusCode, JSON.stringify(reChosen.json())).toBe(200);
    match = reChosen.json().business.matches[0];
    expect(match.requirements.map((r: { requirement_key: string | null }) => r.requirement_key)).toEqual([
      'exam', 'phone_interview', null,
    ]);
    expect(match.requirements[0]).toMatchObject({ status: 'received', notes: 'Done at clinic' });
    expect(match.requirements[1]).toMatchObject({ status: 'pending' });
    expect(match.requirements[2]).toMatchObject({ label: 'Driver license copy', status: 'pending' });

    // Clear the choice: the snapshot goes and the checklist stays.
    const cleared = await app.inject({
      method: 'PUT', url: `/api/businesses/${id}/matches/${matchId}/chosen-carrier`,
      headers: { cookie: agentCookie }, payload: { carrier_id: null },
    });
    expect(cleared.statusCode, JSON.stringify(cleared.json())).toBe(200);
    match = cleared.json().business.matches[0];
    expect(match.chosen_carrier).toBeNull();
    expect(match.requirements).toHaveLength(3);

    // Deleting the business removes its matches and checklist rows.
    const del = await app.inject({ method: 'DELETE', url: `/api/businesses/${id}`, headers: { cookie: ownerCookie } });
    expect(del.statusCode, JSON.stringify(del.json())).toBe(200);
    expect(Number((await db.query('select count(*) as n from business_matches where business_id = $1', [id])).rows[0].n)).toBe(0);
    expect(Number((await db.query('select count(*) as n from business_match_requirements where business_id = $1', [id])).rows[0].n)).toBe(0);

    const audit = await db.query("select count(*) as n from audit_events where action = 'business.match_carrier_chosen' and entity_id = $1", [id]);
    expect(Number(audit.rows[0].n)).toBe(2);
  });
});
