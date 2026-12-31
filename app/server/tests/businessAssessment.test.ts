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
const INGEST_KEY = 'test_ingest_key_123456';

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
  const websiteSource = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel)
     VALUES ($1, $2, 'prospectier_website', 'Prospectier website', 'website'), ($3, $2, 'manual', 'Manual', 'manual')`,
    [websiteSource, TENANT_A, uuid()],
  );
  const keyHash = crypto.createHash('sha256').update(INGEST_KEY).digest('hex');
  await db.query(
    `INSERT INTO api_keys (id, tenant_id, lead_source_id, label, key_prefix, key_hash)
     VALUES ($1, $2, $3, 'Website key', 'test_inges', $4)`,
    [uuid(), TENANT_A, websiteSource, keyHash],
  );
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
  buy_sell_status: 'none',
  stage: 'assessment',
};

const bestAnswers = {
  owner_dependence: 'low',
  key_person_impact: 'minimal',
  absence_runway: 'over_3m',
  buy_sell_status: 'funded',
  reserve_funding: 'full',
  key_person_coverage: 'adequate',
  debt_coverage: 'full',
  customer_concentration: 'under_25',
  owner_age_band: 'under_55',
  tenure: 'over_10',
  advisors: 'both',
  succession: 'written',
} as const;

const midAnswers = {
  owner_dependence: 'some',
  key_person_impact: 'moderate',
  absence_runway: '1_3m',
  buy_sell_status: 'review',
  reserve_funding: 'some',
  key_person_coverage: 'partial',
  debt_coverage: 'some',
  customer_concentration: '25_50',
  owner_age_band: '55_64',
  tenure: '3_10',
  advisors: 'one',
  succession: 'informal',
  owners_count: 2,
  main_owner_share_pct: 60,
  key_person_name: 'Bob Tech',
  key_person_role: 'Lead technician',
  key_person_salary: 120000,
  key_person_revenue_pct: 20,
  recovery_months: 6,
  buy_sell_funding: 200000,
  exec_bonus_pct: 10,
  split_dollar_premium: 24000,
  split_dollar_employer_pct: 50,
} as const;

async function createBusiness(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie: ownerCookie }, payload: businessPayload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().business.id as string;
}

async function addBusinessCoverage(businessId: string, amount: number) {
  const res = await app.inject({
    method: 'POST', url: `/api/businesses/${businessId}/coverage`, headers: { cookie: ownerCookie },
    payload: { subject_type: 'business', carrier: 'Existing carrier', product: 'business_protection', coverage_amount: amount },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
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

describe('Business Protection assessment API', () => {
  it('scores answers, shows estimates, recommends strategies and saves one current assessment', async () => {
    // Signed out users cannot save an assessment.
    expect((await app.inject({ method: 'POST', url: `/api/businesses/${uuid()}/assessment`, payload: bestAnswers })).statusCode).toBe(401);

    const id = await createBusiness();
    await addBusinessCoverage(id, 100000);

    // An agent can save the assessment. Mid answers score 53 (exposed).
    const saved = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/assessment`, headers: { cookie: agentCookie }, payload: midAnswers,
    });
    expect(saved.statusCode, JSON.stringify(saved.json())).toBe(200);
    const business = saved.json().business;
    const assessment = business.assessment;
    expect(assessment).toMatchObject({
      business_id: id, readiness_score: 53, readiness_band: 'exposed', source: 'crm',
    });
    expect(assessment.results.score).toBe(53);
    expect(assessment.results.breakdown).toHaveLength(12);
    expect(assessment.results.breakdown.every((b: { max: number }) => b.max > 0)).toBe(true);
    expect(assessment.results.breakdown.reduce((s: number, b: { max: number }) => s + b.max, 0)).toBe(100);
    expect(assessment.answers).toMatchObject({ key_person_salary: 120000, owners_count: 2 });

    const est = Object.fromEntries(assessment.results.estimates.map((e: { id: string }) => [e.id, e]));
    // Key person: revenue method 1,800,000 x 20% x 3 = 1,080,000; salary method 120,000 x 5 = 600,000; average = 840,000.
    expect(est.key_person.amount).toBe(840000);
    expect(est.key_person.methods).toEqual({ revenue_method: 1080000, salary_method: 600000 });
    expect(est.key_person.missing).toEqual([]);
    // Buy-sell gap: 1,500,000 x 60% - 200,000 = 700,000.
    expect(est.buy_sell.amount).toBe(700000);
    // Loan gap: 300,000 debt - 100,000 business coverage = 200,000.
    expect(est.loan.amount).toBe(200000);
    // Lost profit: 240,000 / 12 x 6 = 120,000.
    expect(est.lost_profit.amount).toBe(120000);
    // Executive bonus: 120,000 x 10% = 12,000. Split dollar: 24,000 x 50% = 12,000.
    expect(est.exec_bonus.amount).toBe(12000);
    expect(est.split_dollar.amount).toBe(12000);

    const recKeys = assessment.results.recommendations.map((r: { key: string }) => r.key);
    expect(recKeys).toContain('key_person');
    expect(recKeys).toContain('buy_sell_wait_see');
    expect(recKeys).toContain('buy_sell_entity');
    expect(recKeys).toContain('buy_sell_cross');
    expect(recKeys).toContain('loan_protection');
    expect(recKeys).toContain('business_overhead');
    expect(recKeys).toContain('executive_bonus');
    expect(recKeys).toContain('split_dollar');
    expect(recKeys).toContain('succession_legacy');
    expect(assessment.results.recommendations[0].priority).toBe('medium');

    // Saving again updates the same current assessment and recomputes the score (best answers = 100).
    const best = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/assessment`, headers: { cookie: ownerCookie }, payload: bestAnswers,
    });
    expect(best.statusCode, JSON.stringify(best.json())).toBe(200);
    expect(best.json().business.assessment).toMatchObject({ readiness_score: 100, readiness_band: 'strong' });
    // With no extra inputs the estimates report the missing fields and show no invented values.
    const bestEst = Object.fromEntries(best.json().business.assessment.results.estimates.map((e: { id: string }) => [e.id, e]));
    expect(bestEst.key_person.amount).toBeNull();
    expect(bestEst.key_person.missing).toEqual(['key_person_revenue_pct', 'key_person_salary']);
    expect(bestEst.buy_sell.amount).toBeNull();
    expect(bestEst.buy_sell.missing).toEqual(['main_owner_share_pct']);
    expect(bestEst.lost_profit.amount).toBeNull();

    const rows = await db.query('select count(*) as n from business_assessments where business_id = $1', [id]);
    expect(Number(rows.rows[0].n)).toBe(1);
    const audit = await db.query("select count(*) as n from audit_events where action = 'business.assessment_saved' and entity_id = $1", [id]);
    expect(Number(audit.rows[0].n)).toBe(2);

    // Validation: bad answer option and unknown business.
    const bad = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/assessment`, headers: { cookie: ownerCookie }, payload: { ...bestAnswers, buy_sell_status: 'maybe' },
    });
    expect(bad.statusCode).toBe(422);
    const missing = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/assessment`, headers: { cookie: ownerCookie }, payload: { ...bestAnswers, succession: undefined },
    });
    expect(missing.statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: `/api/businesses/${uuid()}/assessment`, headers: { cookie: ownerCookie }, payload: bestAnswers })).statusCode).toBe(404);
  });

  it('creates the lead, business record and assessment from a website post, with idempotent retries', async () => {
    const payload = {
      first_name: 'Maria',
      last_name: 'Lopez',
      email: 'maria@sunrise.example',
      phone: '+13055550111',
      city: 'Miami',
      state: 'FL',
      language: 'es',
      consent: [
        { channel: 'call', purpose: 'marketing', status: 'granted', text: 'Acepto que me contacten sobre seguros de vida.', source: 'prospectier_es' },
      ],
      attribution: { utm_source: 'prospectier', landing_page_url: 'https://prospectier.com/es' },
      business: { name: 'Sunrise HVAC LLC', industry: 'HVAC', annual_revenue: 1800000, net_profit: 240000, total_debt: 300000, business_value: 1500000 },
      answers: {
        ...bestAnswers,
        owners_count: 1,
        main_owner_share_pct: 100,
        key_person_salary: 90000,
        key_person_revenue_pct: 10,
        recovery_months: 0,
        buy_sell_funding: 0,
      },
    };

    // CORS preflight for a website on another domain.
    const pre = await app.inject({ method: 'OPTIONS', url: '/api/v1/ingest/business-assessment' });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    expect(String(pre.headers['access-control-allow-headers'])).toContain('x-api-key');

    // Bad key is refused.
    const noKey = await app.inject({ method: 'POST', url: '/api/v1/ingest/business-assessment', payload });
    expect(noKey.statusCode).toBe(401);
    const badKey = await app.inject({ method: 'POST', url: '/api/v1/ingest/business-assessment', headers: { 'x-api-key': 'wrong_key_123456' }, payload });
    expect(badKey.statusCode).toBe(401);

    const idem = uuid();
    const first = await app.inject({
      method: 'POST', url: '/api/v1/ingest/business-assessment',
      headers: { 'x-api-key': INGEST_KEY, 'idempotency-key': idem }, payload,
    });
    expect(first.statusCode, JSON.stringify(first.json())).toBe(201);
    const body = first.json();
    expect(body).toMatchObject({
      lead_created: true, business_created: true, idempotent: false, readiness_score: 100, readiness_band: 'strong',
    });
    expect(body.lead_id).toBeTruthy();
    expect(body.business_id).toBeTruthy();

    // The business record exists in the CRM, linked to the lead, with the website assessment.
    const detail = await app.inject({ method: 'GET', url: `/api/businesses/${body.business_id}`, headers: { cookie: ownerCookie } });
    expect(detail.statusCode).toBe(200);
    const business = detail.json().business;
    expect(business).toMatchObject({
      name: 'Sunrise HVAC LLC', industry: 'HVAC', annual_revenue: 1800000, net_profit: 240000,
      total_debt: 300000, business_value: 1500000, stage: 'assessment', lead_id: body.lead_id,
    });
    expect(business.assessment).toMatchObject({ source: 'website', readiness_score: 100 });
    expect(business.assessment.answers.key_person_salary).toBe(90000);
    const keyEst = business.assessment.results.estimates.find((e: { id: string }) => e.id === 'key_person');
    // Revenue method 1,800,000 x 10% x 3 = 540,000; salary method 90,000 x 5 = 450,000; average = 495,000.
    expect(keyEst.amount).toBe(495000);

    // The lead has the contact data, Spanish language, source and a timeline note with the score.
    const lead = await app.inject({ method: 'GET', url: `/api/leads/${body.lead_id}`, headers: { cookie: ownerCookie } });
    expect(lead.statusCode).toBe(200);
    expect(lead.json().lead).toMatchObject({
      first_name: 'Maria', last_name: 'Lopez', language: 'es', product_interest: 'business_protection',
      source_key: 'prospectier_website',
    });
    expect(lead.json().activities.some((a: { type: string; body: string }) => a.type === 'system' && /readiness score 100\/100/.test(a.body))).toBe(true);

    // Same idempotency key: no second lead, no second business. A different lead still finds the same business.
    const retry = await app.inject({
      method: 'POST', url: '/api/v1/ingest/business-assessment',
      headers: { 'x-api-key': INGEST_KEY, 'idempotency-key': idem }, payload,
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ lead_id: body.lead_id, business_id: body.business_id, idempotent: true, lead_created: false, business_created: false });
    const counts = await db.query('select (select count(*) from businesses) as b, (select count(*) from business_assessments) as a, (select count(*) from leads) as l');
    expect(counts.rows[0]).toMatchObject({ b: 1, a: 1, l: 1 });

    // Missing answers are rejected with 422.
    const bad = await app.inject({
      method: 'POST', url: '/api/v1/ingest/business-assessment', headers: { 'x-api-key': INGEST_KEY },
      payload: { ...payload, answers: { ...payload.answers, succession: undefined } },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error).toBe('validation_error');
  });
});
