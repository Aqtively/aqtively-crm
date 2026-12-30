import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { bmiFor, matchCarriers, type Carrier } from '../src/carrierMatch.js';
import type { QualifyAnswersInput } from '../src/schemas.js';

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

function carrier(over: Partial<Carrier>): Carrier {
  return {
    id: uuid(), name: 'Test Carrier', plan: 'Plan', underwriting: 'simplified', products: ['final_expense'],
    min_age: 45, max_age: 85, min_coverage: 2000, max_coverage: 50000, senior_age: null, senior_max_coverage: null,
    tobacco: 'accepted', excluded_states: [], max_bmi: null, rules: {}, notes: null,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', ...over,
  };
}

const BASE_ANSWERS: QualifyAnswersInput = {
  age: 60, gender: null, state: 'FL', product: 'final_expense', tobacco: 'no', coverage: 15000,
  height_ft: 5, height_in: 10, weight: 180, conditions: [], notes: null,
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

describe('carrier match logic', () => {
  it('sorts strong, then possible, then guaranteed carriers, and lists blocking reasons', () => {
    const level = carrier({ name: 'Level Co', rules: { diabetes: 'decline' } });
    const possible = carrier({ name: 'Review Co', rules: { diabetes: 'review' } });
    const guaranteed = carrier({ name: 'Guaranteed Co', underwriting: 'guaranteed' });
    const tooOld = carrier({ name: 'Young Co', max_age: 50 });
    const noTobacco = carrier({ name: 'Clean Co', tobacco: 'declined' });
    const noState = carrier({ name: 'Florida Only?', excluded_states: ['FL'] });
    const productOnly = carrier({ name: 'Term Co', products: ['term_life'] });
    const result = matchCarriers([guaranteed, possible, level, tooOld, noTobacco, noState, productOnly], {
      ...BASE_ANSWERS, tobacco: 'yes', conditions: ['diabetes'],
    });
    expect(result.matches.map((m) => m.name)).toEqual(['Review Co', 'Guaranteed Co']);
    expect(result.matches[0]).toMatchObject({ fit: 'possible' });
    expect(result.matches[0].watch_outs).toEqual([{ code: 'condition', condition: 'diabetes' }]);
    expect(result.matches[1]).toMatchObject({ fit: 'strong', underwriting: 'guaranteed' });
    expect(result.skipped).toBe(1);
    const declinedByName = Object.fromEntries(result.declined.map((d) => [d.name, d.reasons]));
    expect(declinedByName['Level Co']).toEqual([{ code: 'condition', condition: 'diabetes' }]);
    expect(declinedByName['Guaranteed Co']).toBeUndefined();
    expect(declinedByName['Young Co']).toEqual([{ code: 'age', min: 45, max: 50 }]);
    expect(declinedByName['Clean Co']).toEqual([{ code: 'tobacco' }]);
    expect(declinedByName['Florida Only?']).toEqual([{ code: 'state', state: 'FL' }]);
    expect(result.total).toBe(7);
  });

  it('checks coverage limits (including the senior limit), build and guaranteed carriers that ignore health', () => {
    const senior = carrier({ name: 'Senior Co', max_coverage: 50000, senior_age: 76, senior_max_coverage: 25000 });
    const low = carrier({ name: 'High Min Co', min_coverage: 10000, max_coverage: 50000 });
    const build = carrier({ name: 'Build Co', max_bmi: 40 });
    const guaranteed = carrier({ name: 'GI Co', underwriting: 'guaranteed', rules: { cancer: 'decline' } });

    // Age 80 with $30,000: over the senior limit of Senior Co.
    const r1 = matchCarriers([senior, guaranteed], {
      ...BASE_ANSWERS, age: 80, coverage: 30000, conditions: ['hospice'],
    });
    expect(r1.matches.map((m) => m.name)).toEqual(['GI Co']);
    expect(r1.declined[0]).toMatchObject({ name: 'Senior Co', reasons: [{ code: 'coverage_max', max: 25000 }] });

    // $5,000 is under the minimum of High Min Co.
    const r2 = matchCarriers([low], { ...BASE_ANSWERS, coverage: 5000 });
    expect(r2.declined[0].reasons).toEqual([{ code: 'coverage_min', min: 10000 }]);

    // BMI over the limit is a watch-out, not a decline.
    const bmi = bmiFor(5, 6, 320)!;
    expect(bmi).toBeGreaterThan(50);
    const r3 = matchCarriers([build], { ...BASE_ANSWERS, height_ft: 5, height_in: 6, weight: 320 });
    expect(r3.matches[0]).toMatchObject({ fit: 'possible', watch_outs: [{ code: 'build', value: bmi, max: 40 }] });
  });
});

describe('carrier guide API and saved qualification', () => {
  it('adds starter carriers on first read and lets the owner edit them; agents cannot edit', async () => {
    const first = await app.inject({ method: 'GET', url: '/api/carriers', headers: { cookie: agentCookie } });
    expect(first.statusCode, JSON.stringify(first.json())).toBe(200);
    const carriers = first.json().carriers as { id: string; name: string; underwriting: string; rules: Record<string, string> }[];
    expect(carriers.length).toBe(6);
    expect(carriers.map((c) => c.name)).toContain('Mutual of Omaha');
    expect(carriers.filter((c) => c.underwriting === 'guaranteed')).toHaveLength(2);

    // A second read does not add the starter set again.
    const second = await app.inject({ method: 'GET', url: '/api/carriers', headers: { cookie: ownerCookie } });
    expect(second.json().carriers).toHaveLength(6);

    const payload = {
      name: 'My Term Carrier', plan: 'Term 20', underwriting: 'simplified', products: ['term_life'],
      min_age: 18, max_age: 60, min_coverage: 50000, max_coverage: 500000, tobacco: 'accepted',
      excluded_states: ['ny'], max_bmi: 40, rules: { cancer: 'decline', diabetes: 'review' }, notes: 'Test plan',
    };
    // Agent cannot add, edit or delete.
    expect((await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: agentCookie }, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload })).statusCode).toBe(201);

    const added = (await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: { ...payload, name: 'Second Carrier' } }));
    expect(added.statusCode).toBe(201);
    const id = added.json().carrier.id as string;
    expect(added.json().carrier).toMatchObject({ name: 'Second Carrier', excluded_states: ['NY'], products: ['term_life'], rules: { cancer: 'decline', diabetes: 'review' } });

    const patch = { ...payload, name: 'Renamed Carrier', max_age: 55, rules: {} };
    expect((await app.inject({ method: 'PATCH', url: `/api/carriers/${id}`, headers: { cookie: agentCookie }, payload: patch })).statusCode).toBe(403);
    const updated = await app.inject({ method: 'PATCH', url: `/api/carriers/${id}`, headers: { cookie: adminCookie }, payload: patch });
    expect(updated.statusCode, JSON.stringify(updated.json())).toBe(200);
    expect(updated.json().carrier).toMatchObject({ name: 'Renamed Carrier', max_age: 55, rules: {} });

    // Guaranteed carriers never keep health rules.
    const gi = await app.inject({
      method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie },
      payload: { ...payload, name: 'GI Test', underwriting: 'guaranteed', rules: { cancer: 'decline' } },
    });
    expect(gi.json().carrier.rules).toEqual({});

    // Validation: bad age range and empty product list.
    expect((await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: { ...payload, min_age: 70, max_age: 60 } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: { ...payload, products: [] } })).statusCode).toBe(422);

    expect((await app.inject({ method: 'DELETE', url: `/api/carriers/${id}`, headers: { cookie: agentCookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/carriers/${id}`, headers: { cookie: ownerCookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/carriers/${id}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
  });

  it('matches starter carriers and saves the answers on the lead', async () => {
    const leadId = await createLead({ first_name: 'Ann', last_name: 'One', phone: '+18135550401', state: 'FL', product_interest: 'final_expense' });

    // Healthy 60-year-old in Florida, $15,000: simplified level plans come before guaranteed plans.
    const answers = { ...BASE_ANSWERS };
    const match = await app.inject({ method: 'POST', url: '/api/carriers/match', headers: { cookie: agentCookie }, payload: answers });
    expect(match.statusCode, JSON.stringify(match.json())).toBe(200);
    const result = match.json().result;
    expect(result.matches.length).toBe(6);
    expect(result.matches[0].underwriting).toBe('simplified');
    expect(result.matches[0].fit).toBe('strong');
    expect(result.matches.filter((m: { underwriting: string }) => m.underwriting === 'guaranteed')).toHaveLength(2);

    // Hospice answer: simplified carriers decline, guaranteed carriers still match.
    const sick = await app.inject({
      method: 'POST', url: '/api/carriers/match', headers: { cookie: agentCookie },
      payload: { ...answers, age: 72, conditions: ['hospice', 'diabetes'] },
    });
    expect(sick.statusCode).toBe(200);
    const sickResult = sick.json().result;
    expect(sickResult.matches.map((m: { name: string }) => m.name).sort()).toEqual(['Corebridge Financial (AIG)', 'Gerber Life']);
    expect(sickResult.declined.length).toBe(4);

    // Too old for every starter carrier: no matches, all declined with age reason.
    const old = await app.inject({ method: 'POST', url: '/api/carriers/match', headers: { cookie: agentCookie }, payload: { ...answers, age: 90 } });
    expect(old.json().result.matches).toHaveLength(0);
    expect(old.json().result.declined.every((d: { reasons: { code: string }[] }) => d.reasons.some((r) => r.code === 'age'))).toBe(true);

    // Invalid age is rejected; no login is 401.
    expect((await app.inject({ method: 'POST', url: '/api/carriers/match', headers: { cookie: agentCookie }, payload: { ...answers, age: 12 } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/api/carriers/match', payload: answers })).statusCode).toBe(401);

    // Save the qualification on the lead and read it back from the lead detail.
    const save = await app.inject({
      method: 'PUT', url: `/api/leads/${leadId}/qualification`, headers: { cookie: agentCookie },
      payload: { ...answers, conditions: ['diabetes'], notes: 'Metformin only.' },
    });
    expect(save.statusCode, JSON.stringify(save.json())).toBe(200);
    expect(save.json().qualification.answers).toMatchObject({ age: 60, state: 'FL', conditions: ['diabetes'], notes: 'Metformin only.' });
    expect(save.json().qualification.result.matches.length).toBe(6);

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(detail.json().qualification.answers.age).toBe(60);
    expect(detail.json().qualification.result.matches.length).toBe(6);

    // Saving again replaces the same record (one per lead) and writes an audit row.
    const again = await app.inject({
      method: 'PUT', url: `/api/leads/${leadId}/qualification`, headers: { cookie: agentCookie },
      payload: { ...answers, age: 61 },
    });
    expect(again.statusCode).toBe(200);
    const rows = await db.query('select count(*) as n from lead_qualifications where lead_id = $1', [leadId]);
    expect(Number(rows.rows[0].n)).toBe(1);
    const audit = await db.query("select count(*) as n from audit_events where entity_id = $1 and action = 'lead.qualification_saved'", [leadId]);
    expect(Number(audit.rows[0].n)).toBe(2);

    // Unknown lead and deleted lead return 404.
    expect((await app.inject({ method: 'PUT', url: `/api/leads/${uuid()}/qualification`, headers: { cookie: agentCookie }, payload: answers })).statusCode).toBe(404);
    await app.inject({ method: 'DELETE', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect((await app.inject({ method: 'PUT', url: `/api/leads/${leadId}/qualification`, headers: { cookie: agentCookie }, payload: answers })).statusCode).toBe(404);
  });
});
