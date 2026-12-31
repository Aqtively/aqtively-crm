import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { bmiFor, conditionsFromMedications, conditionsFromText, matchCarriers, searchMedications, type Carrier } from '../src/carrierMatch.js';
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
    age_bands: [], build_chart: [], rates: [], source_checked_at: null, eapp_url: null,
    tobacco: 'accepted', excluded_states: [], max_bmi: null, requirements: [], rules: {}, notes: null,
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

  it('matches fully underwritten plans for any product and returns the proof the carrier asks for', () => {
    const term = carrier({
      name: 'Term Co', plan: 'Term 20', underwriting: 'full', products: ['term_life'], max_coverage: 5000000,
      requirements: ['exam', 'labs', 'tax_returns'], rules: { diabetes: 'review' },
    });
    const iul = carrier({ name: 'IUL Co', plan: 'Indexed UL', underwriting: 'full', products: ['iul'], max_coverage: 2000000 });
    const keyPerson = carrier({ name: 'Business Co', plan: 'Key Person Term', underwriting: 'full', products: ['key_person', 'buy_sell'], max_coverage: 3000000 });
    const res = matchCarriers([term, iul, keyPerson], {
      ...BASE_ANSWERS, age: 50, product: 'term_life', coverage: 1000000, conditions: ['diabetes'],
    });
    expect(res.matches.map((m) => m.name)).toEqual(['Term Co']);
    expect(res.matches[0]).toMatchObject({
      underwriting: 'full', fit: 'possible', watch_outs: [{ code: 'condition', condition: 'diabetes' }],
      requirements: ['exam', 'labs', 'tax_returns'],
    });
    expect(res.skipped).toBe(2);
    const biz = matchCarriers([keyPerson], { ...BASE_ANSWERS, age: 50, product: 'buy_sell', coverage: 2000000 });
    expect(biz.matches.map((m) => m.name)).toEqual(['Business Co']);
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

  it('applies age-band coverage limits and the height and weight chart', () => {
    const banded = carrier({
      name: 'Band Co', max_coverage: 50000,
      age_bands: [
        { min_age: 66, max_age: 75, max_coverage: 30000 },
        { min_age: 76, max_age: 85, max_coverage: 25000 },
      ],
    });
    // Age 70: top coverage is $30,000, so $35,000 is declined and $25,000 fits.
    const r1 = matchCarriers([banded], { ...BASE_ANSWERS, age: 70, coverage: 35000 });
    expect(r1.matches).toHaveLength(0);
    expect(r1.declined[0].reasons).toEqual([{ code: 'coverage_max', max: 30000 }]);
    const r2 = matchCarriers([banded], { ...BASE_ANSWERS, age: 70, coverage: 25000 });
    expect(r2.matches.map((m) => m.name)).toEqual(['Band Co']);
    expect(r2.matches[0]).toMatchObject({ fit: 'strong', eapp_url: null, source_checked_at: null });
    // Age 80: the second band lowers the top coverage to $25,000.
    const r3 = matchCarriers([banded], { ...BASE_ANSWERS, age: 80, coverage: 30000 });
    expect(r3.declined[0].reasons).toEqual([{ code: 'coverage_max', max: 25000 }]);

    // Chart: at 5'10" the top weight is 200 lb. 210 lb is a watch-out; 190 lb is a strong match.
    const charted = carrier({ name: 'Chart Co', max_bmi: 60, build_chart: [{ height_in: 70, max_weight: 200 }] });
    const over = matchCarriers([charted], { ...BASE_ANSWERS, height_ft: 5, height_in: 10, weight: 210 });
    expect(over.matches[0]).toMatchObject({
      fit: 'possible',
      watch_outs: [{ code: 'build', value: 210, max: 200, unit: 'lb' }],
    });
    const fits = matchCarriers([charted], { ...BASE_ANSWERS, height_ft: 5, height_in: 10, weight: 190 });
    expect(fits.matches[0]).toMatchObject({ fit: 'strong', watch_outs: [] });

    // A height that is not in the chart falls back to the max BMI rule.
    const chartedWithBmi = carrier({ name: 'Bmi Co', max_bmi: 30, build_chart: [{ height_in: 70, max_weight: 200 }] });
    const tall = matchCarriers([chartedWithBmi], { ...BASE_ANSWERS, height_ft: 6, height_in: 4, weight: 260 });
    const tallBmi = bmiFor(6, 4, 260)!;
    expect(tallBmi).toBeGreaterThan(30);
    expect(tall.matches[0]).toMatchObject({ fit: 'possible', watch_outs: [{ code: 'build', value: tallBmi, max: 30 }] });

    // Guaranteed issue carriers ignore the chart and the BMI rule.
    const gi = carrier({ name: 'GI Chart Co', underwriting: 'guaranteed', max_bmi: 30, build_chart: [{ height_in: 70, max_weight: 100 }] });
    const giResult = matchCarriers([gi], { ...BASE_ANSWERS, height_ft: 5, height_in: 10, weight: 400 });
    expect(giResult.matches[0]).toMatchObject({ fit: 'strong', watch_outs: [] });
  });

  it('quotes the matching rate row and sorts matches by best value', () => {
    const pricey = carrier({
      name: 'Pricey Co',
      rates: [{ product: 'final_expense', age_min: 50, age_max: 70, gender: 'any', tobacco: 'no', face_amount: 15000, monthly_premium: 92.5 }],
    });
    const cheap = carrier({
      name: 'Cheap Co',
      rates: [{ product: 'final_expense', age_min: 50, age_max: 70, gender: 'female', tobacco: 'any', face_amount: 15000, monthly_premium: 61.2 }],
    });
    const noRate = carrier({ name: 'No Rate Co' });
    const guaranteed = carrier({ name: 'GI Co', underwriting: 'guaranteed' });
    const r = matchCarriers([noRate, pricey, guaranteed, cheap], {
      ...BASE_ANSWERS, age: 60, gender: 'female', tobacco: 'no', product: 'final_expense', coverage: 15000,
    });
    expect(r.matches.map((m) => m.name)).toEqual(['Cheap Co', 'Pricey Co', 'No Rate Co', 'GI Co']);
    expect(r.matches[0]).toMatchObject({ monthly_premium: 61.2, best_value: true, fit: 'strong' });
    expect(r.matches[1]).toMatchObject({ monthly_premium: 92.5, best_value: false });
    expect(r.matches[2]).toMatchObject({ monthly_premium: null, best_value: false });

    // A row for men does not quote a woman; a row for another face amount does not quote $15,000.
    const menOnly = carrier({
      name: 'Men Co',
      rates: [{ product: 'final_expense', age_min: 50, age_max: 70, gender: 'male', tobacco: 'any', face_amount: 15000, monthly_premium: 70 }],
    });
    const wrongFace = carrier({
      name: 'Face Co',
      rates: [{ product: 'final_expense', age_min: 50, age_max: 70, gender: 'any', tobacco: 'any', face_amount: 25000, monthly_premium: 70 }],
    });
    const q = matchCarriers([menOnly, wrongFace], { ...BASE_ANSWERS, gender: 'female', coverage: 15000 });
    expect(q.matches.every((m) => m.monthly_premium === null)).toBe(true);

    // Unknown tobacco: a row that names a tobacco class does not quote, an "any" row does.
    const tob = matchCarriers([pricey], { ...BASE_ANSWERS, tobacco: null });
    expect(tob.matches[0].monthly_premium).toBeNull();
  });

  it('links medications to conditions', () => {
    expect(searchMedications('metf')).toEqual([{ name: 'Metformin', brand: 'Glucophage', condition: 'diabetes' }]);
    expect(searchMedications('eliquis')).toEqual([{ name: 'Apixaban', brand: 'Eliquis', condition: 'blood_clot' }]);
    expect(searchMedications('a')).toEqual([]);
    expect(conditionsFromText('Type 2 diabetes and high blood pressure')).toEqual(['high_bp', 'diabetes']);
    expect(conditionsFromMedications('metformin 500mg and lisinopril')).toEqual(['diabetes', 'high_bp']);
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
      age_bands: [{ min_age: 50, max_age: 60, max_coverage: 250000 }, { min_age: 18, max_age: 49, max_coverage: 500000 }],
      build_chart: [{ height_in: 70, max_weight: 210 }, { height_in: 66, max_weight: 180 }],
      source_checked_at: '2026-12-31', eapp_url: 'https://example.com/apply',
    };
    // Agent cannot add, edit or delete.
    expect((await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: agentCookie }, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload })).statusCode).toBe(201);

    const added = (await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: { ...payload, name: 'Second Carrier' } }));
    expect(added.statusCode).toBe(201);
    const id = added.json().carrier.id as string;
    expect(added.json().carrier).toMatchObject({
      name: 'Second Carrier', excluded_states: ['NY'], products: ['term_life'], rules: { cancer: 'decline', diabetes: 'review' },
      source_checked_at: '2026-12-31', eapp_url: 'https://example.com/apply',
      age_bands: [{ min_age: 18, max_age: 49, max_coverage: 500000 }, { min_age: 50, max_age: 60, max_coverage: 250000 }],
      build_chart: [{ height_in: 66, max_weight: 180 }, { height_in: 70, max_weight: 210 }],
    });

    // Step 1 validation: bad e-App link, bad date, age band that ends before it starts.
    for (const bad of [
      { eapp_url: 'javascript:alert(1)' },
      { source_checked_at: '12/31/2026' },
      { age_bands: [{ min_age: 70, max_age: 60, max_coverage: 10000 }] },
      { build_chart: [{ height_in: 20, max_weight: 180 }] },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: { ...payload, ...bad } });
      expect(res.statusCode, JSON.stringify(bad)).toBe(422);
    }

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

  it('chooses a carrier on the lead, keeps the snapshot and clears it', async () => {
    const leadId = await createLead({ first_name: 'Ben', last_name: 'Two', phone: '+18135550402' });
    const list = await app.inject({ method: 'GET', url: '/api/carriers', headers: { cookie: ownerCookie } });
    const carriers = list.json().carriers as { id: string; name: string; plan: string | null }[];
    const target = carriers[0];

    // An agent can choose a carrier for the lead.
    const choose = await app.inject({
      method: 'PUT', url: `/api/leads/${leadId}/chosen-carrier`, headers: { cookie: agentCookie },
      payload: { carrier_id: target.id },
    });
    expect(choose.statusCode, JSON.stringify(choose.json())).toBe(200);
    expect(choose.json().chosen_carrier).toMatchObject({ id: target.id, name: target.name, plan: target.plan });

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: agentCookie } });
    expect(detail.json().chosen_carrier).toMatchObject({ id: target.id, name: target.name });
    expect(detail.json().chosen_carrier.eapp_url).toBeNull();
    expect(detail.json().lead.chosen_carrier_name).toBeUndefined();

    // The timeline and the audit log record the choice.
    const activity = await db.query(
      "select body from lead_activities where lead_id = $1 and type = 'system' and body like 'Chosen carrier:%'",
      [leadId],
    );
    expect(activity.rows).toHaveLength(1);
    const audit = await db.query(
      "select count(*) as n from audit_events where entity_id = $1 and action = 'lead.carrier_chosen'",
      [leadId],
    );
    expect(Number(audit.rows[0].n)).toBe(1);

    // Bad carrier, bad body, no login.
    expect((await app.inject({ method: 'PUT', url: `/api/leads/${leadId}/chosen-carrier`, headers: { cookie: agentCookie }, payload: { carrier_id: uuid() } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: `/api/leads/${leadId}/chosen-carrier`, headers: { cookie: agentCookie }, payload: {} })).statusCode).toBe(422);
    expect((await app.inject({ method: 'PUT', url: `/api/leads/${leadId}/chosen-carrier`, payload: { carrier_id: target.id } })).statusCode).toBe(401);

    // Clearing removes the choice and writes an audit row.
    const clear = await app.inject({
      method: 'PUT', url: `/api/leads/${leadId}/chosen-carrier`, headers: { cookie: agentCookie }, payload: { carrier_id: null },
    });
    expect(clear.statusCode).toBe(200);
    expect(clear.json().chosen_carrier).toBeNull();
    const cleared = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: agentCookie } });
    expect(cleared.json().chosen_carrier).toBeNull();
    const clearedAudit = await db.query(
      "select count(*) as n from audit_events where entity_id = $1 and action = 'lead.carrier_cleared'",
      [leadId],
    );
    expect(Number(clearedAudit.rows[0].n)).toBe(1);

    // Choose again, then delete the carrier: the snapshot stays, the guide link clears.
    await app.inject({
      method: 'PUT', url: `/api/leads/${leadId}/chosen-carrier`, headers: { cookie: agentCookie }, payload: { carrier_id: target.id },
    });
    expect((await app.inject({ method: 'DELETE', url: `/api/carriers/${target.id}`, headers: { cookie: ownerCookie } })).statusCode).toBe(200);
    const afterDelete = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: agentCookie } });
    expect(afterDelete.json().chosen_carrier).toMatchObject({ id: null, name: target.name });

    // Deleted lead returns 404.
    await app.inject({ method: 'DELETE', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect((await app.inject({ method: 'PUT', url: `/api/leads/${leadId}/chosen-carrier`, headers: { cookie: agentCookie }, payload: { carrier_id: null } })).statusCode).toBe(404);
  });

  it('saves and validates rate rows, searches medications, and shares the guide with the Coach Case review', async () => {
    // Medication search linked to conditions.
    const med = await app.inject({ method: 'GET', url: '/api/carriers/medications?q=metf', headers: { cookie: agentCookie } });
    expect(med.statusCode).toBe(200);
    expect(med.json().medications).toEqual([{ name: 'Metformin', brand: 'Glucophage', condition: 'diabetes' }]);
    const bp = await app.inject({ method: 'GET', url: '/api/carriers/medications?q=lisi', headers: { cookie: agentCookie } });
    expect(bp.json().medications[0]).toMatchObject({ name: 'Lisinopril', condition: 'high_bp' });
    expect((await app.inject({ method: 'GET', url: '/api/carriers/medications?q=a', headers: { cookie: agentCookie } })).json().medications).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/carriers/medications?q=metformin' })).statusCode).toBe(401);

    // Seed the starter guide first, then the owner adds a carrier with one rate row.
    expect((await app.inject({ method: 'GET', url: '/api/carriers', headers: { cookie: agentCookie } })).statusCode).toBe(200);
    const ratePayload = {
      name: 'Rate Co', plan: 'FE Level', underwriting: 'simplified', products: ['final_expense'],
      min_age: 45, max_age: 85, min_coverage: 2000, max_coverage: 50000, tobacco: 'accepted',
      excluded_states: [], rules: {}, notes: null, source_checked_at: '2026-12-31', eapp_url: 'https://example.com/apply',
      rates: [{ product: 'final_expense', age_min: 50, age_max: 70, gender: 'any', tobacco: 'no', face_amount: 15000, monthly_premium: 58.25 }],
    };
    expect((await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: agentCookie }, payload: ratePayload })).statusCode).toBe(403);
    const added = await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: ratePayload });
    expect(added.statusCode, JSON.stringify(added.json())).toBe(201);
    expect(added.json().carrier.rates).toEqual([
      { product: 'final_expense', age_min: 50, age_max: 70, gender: 'any', tobacco: 'no', face_amount: 15000, monthly_premium: 58.25 },
    ]);

    // Bad rate rows are rejected.
    for (const bad of [
      { rates: [{ ...ratePayload.rates[0], monthly_premium: 0 }] },
      { rates: [{ ...ratePayload.rates[0], age_min: 70, age_max: 60 }] },
      { rates: [{ ...ratePayload.rates[0], face_amount: -100 }] },
      { rates: [{ ...ratePayload.rates[0], product: 'bogus' }] },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/carriers', headers: { cookie: ownerCookie }, payload: { ...ratePayload, ...bad, name: 'Bad Rate Co' } });
      expect(res.statusCode, JSON.stringify(bad)).toBe(422);
    }

    // The match shows the rate as best value, before the carriers that have no rate.
    const match = await app.inject({ method: 'POST', url: '/api/carriers/match', headers: { cookie: agentCookie }, payload: BASE_ANSWERS });
    expect(match.statusCode).toBe(200);
    const matches = match.json().result.matches as { name: string; monthly_premium: number | null; best_value: boolean; fit: string }[];
    expect(matches[0]).toMatchObject({ name: 'Rate Co', monthly_premium: 58.25, best_value: true, fit: 'strong' });
    expect(matches[1]).toMatchObject({ monthly_premium: null, best_value: false });

    // The Coach Case review reads the same guide: same carriers, fit and premium.
    process.env.AI_API_KEY = 'test-key';
    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  summary: '60-year-old in Florida who takes metformin.',
                  product_fit: 'Final expense fits the funeral cost goal.',
                  carrier_options: [{ carrier: 'Made Up Co', fit: 'strong', why: 'Invented.', watch_out: 'None.' }],
                  health_notes: [], missing_info: [], next_steps: [], compliance_notes: [],
                }),
              },
            }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const caseRes = await app.inject({
      method: 'POST', url: '/api/ai/case', headers: { cookie: agentCookie },
      payload: {
        age: 60, state: 'FL', tobacco: 'no', product_type: 'final_expense', coverage_amount: '$15,000',
        medications: 'metformin 500mg',
      },
    });
    expect(caseRes.statusCode, JSON.stringify(caseRes.json())).toBe(200);
    const body = caseRes.json();
    expect(body.guide_total).toBe(7);
    expect(body.guide_conditions).toEqual(['Diabetes']);
    expect(body.carrier_options).toHaveLength(4);
    expect(body.carrier_options.map((c: { carrier: string }) => c.carrier)).toEqual(matches.slice(0, 4).map((m) => m.name));
    expect(body.carrier_options[0]).toMatchObject({
      carrier: 'Rate Co', fit: 'strong', monthly_premium: 58.25, best_value: true, plan: 'FE Level', eapp_url: 'https://example.com/apply',
    });
    expect(body.carrier_options.map((c: { carrier: string }) => c.carrier)).not.toContain('Made Up Co');
    const system = sentBody!.messages[0].content;
    expect(system).toContain('CARRIER GUIDE MATCH');
    expect(system).toContain('Rate Co');
    expect(system).toContain('monthly premium $58.25');
    vi.unstubAllGlobals();
  });
});
