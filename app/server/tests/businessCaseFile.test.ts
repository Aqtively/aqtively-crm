import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
const uuid = () => crypto.randomUUID();

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [uuid(), TENANT_A, OWNER_EMAIL, await hashPassword(PASSWORD)],
  );
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: PASSWORD } });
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
  notes: 'Two owners, no buy-sell.',
};

const assessmentPayload = {
  owner_dependence: 'high', key_person_impact: 'critical', absence_runway: 'under_1m', buy_sell_status: 'none',
  reserve_funding: 'none', key_person_coverage: 'none', debt_coverage: 'none', customer_concentration: 'over_50',
  owner_age_band: '65_plus', tenure: 'under_3', advisors: 'none', succession: 'none',
  key_person_name: 'Bob Tech', key_person_salary: 90000, recovery_months: 6, main_owner_share_pct: 60,
  buy_sell_funding: 0, exec_bonus_pct: 10,
};

const fileBase64 = Buffer.from('Sunrise HVAC buy-sell draft').toString('base64');

async function createBusiness(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/businesses', headers: { cookie }, payload: businessPayload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().business.id as string;
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

beforeEach(async () => {
  delete process.env.AI_API_KEY;
  await resetDb();
  cookie = await login();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AI_API_KEY;
});

describe('Business Protection step 5: case file, document vault and coach brief', () => {
  it('stores, lists, downloads and deletes business documents with validation and audit rows', async () => {
    const id = await createBusiness();
    expect((await app.inject({ method: 'POST', url: `/api/businesses/${id}/documents`, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${id}/documents/${uuid()}` })).statusCode).toBe(401);

    const upload = await app.inject({
      method: 'POST',
      url: `/api/businesses/${id}/documents`,
      headers: { cookie },
      payload: {
        title: 'Buy-sell draft', category: 'legal', file_name: 'buy-sell.pdf', mime_type: 'application/pdf',
        data_base64: fileBase64, notes: 'Attorney draft v1',
      },
    });
    expect(upload.statusCode, JSON.stringify(upload.json())).toBe(201);
    const business = upload.json().business;
    expect(business.documents).toHaveLength(1);
    const meta = business.documents[0];
    expect(meta).toMatchObject({
      title: 'Buy-sell draft', category: 'legal', file_name: 'buy-sell.pdf', mime_type: 'application/pdf',
      notes: 'Attorney draft v1', uploader_name: 'Test Owner',
    });
    expect(meta.size_bytes).toBe(Buffer.from(fileBase64, 'base64').length);
    expect(meta.data_base64).toBeUndefined();

    const download = await app.inject({ method: 'GET', url: `/api/businesses/${id}/documents/${meta.id}`, headers: { cookie } });
    expect(download.statusCode).toBe(200);
    expect(download.json().document.data_base64).toBe(fileBase64);
    expect(download.json().document.title).toBe('Buy-sell draft');

    // Bad data and missing documents are rejected.
    const bad = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/documents`, headers: { cookie },
      payload: { title: 'Bad file', category: 'other', file_name: 'x.bin', mime_type: 'application/octet-stream', data_base64: 'not base64!!!' },
    });
    expect(bad.statusCode).toBe(422);
    const badCat = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/documents`, headers: { cookie },
      payload: { title: 'Bad cat', category: 'secret', file_name: 'x.pdf', mime_type: 'application/pdf', data_base64: fileBase64 },
    });
    expect(badCat.statusCode).toBe(422);
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${id}/documents/${uuid()}`, headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${uuid()}/documents/${meta.id}`, headers: { cookie } })).statusCode).toBe(404);

    const audit = await db.query(
      `select action from audit_events where tenant_id = $1 and entity_type = 'business' and entity_id = $2 order by occurred_at asc, id asc`,
      [TENANT_A, id],
    );
    const actions = audit.rows.map((r) => r.action);
    expect(actions).toContain('business.document_added');
    expect(actions).toContain('business.document_downloaded');

    const del = await app.inject({ method: 'DELETE', url: `/api/businesses/${id}/documents/${meta.id}`, headers: { cookie } });
    expect(del.statusCode).toBe(200);
    expect(del.json().business.documents).toHaveLength(0);

    // Deleting the business also removes its documents.
    await app.inject({
      method: 'POST', url: `/api/businesses/${id}/documents`, headers: { cookie },
      payload: { title: 'Second', category: 'carrier', file_name: 'quote.pdf', mime_type: 'application/pdf', data_base64: fileBase64 },
    });
    await app.inject({ method: 'DELETE', url: `/api/businesses/${id}`, headers: { cookie } });
    const rows = await db.query('select count(*) as n from business_documents where business_id = $1', [id]);
    expect(Number(rows.rows[0].n)).toBe(0);
  });

  it('builds a case file with completeness, stats, linked lead and timeline', async () => {
    const leadRes = await app.inject({
      method: 'POST', url: '/api/leads', headers: { cookie },
      payload: { first_name: 'Alice', last_name: 'Owner', phone: '+18135550401', state: 'FL', product_interest: 'business_protection' },
    });
    expect(leadRes.statusCode).toBe(201);
    const leadId = leadRes.json().lead_id as string;

    const created = await app.inject({
      method: 'POST', url: '/api/businesses', headers: { cookie }, payload: { ...businessPayload, lead_id: leadId },
    });
    const id = created.json().business.id as string;
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${id}/case-file` })).statusCode).toBe(401);

    const empty = await app.inject({ method: 'GET', url: `/api/businesses/${id}/case-file`, headers: { cookie } });
    expect(empty.statusCode, JSON.stringify(empty.json())).toBe(200);
    const cf0 = empty.json().case_file;
    expect(cf0.business_id).toBe(id);
    expect(cf0.missing).toEqual(expect.arrayContaining(['owners', 'key_people', 'advisors', 'coverage', 'assessment', 'match', 'carrier', 'documents']));
    expect(cf0.percent_complete).toBeLessThan(100);
    expect(cf0.linked_lead).toMatchObject({ id: leadId, first_name: 'Alice', status: 'new' });

    // Add people, advisor, coverage, assessment, document.
    const ownerPerson = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/people`, headers: { cookie },
      payload: { name: 'Alice Owner', role: 'Managing member', ownership_pct: 60 },
    });
    await app.inject({
      method: 'POST', url: `/api/businesses/${id}/people`, headers: { cookie },
      payload: { name: 'Bob Tech', role: 'Lead technician', is_key_person: true },
    });
    await app.inject({
      method: 'POST', url: `/api/businesses/${id}/advisors`, headers: { cookie },
      payload: { kind: 'cpa', name: 'Carol CPA', firm: 'Carol & Co' },
    });
    await app.inject({
      method: 'POST', url: `/api/businesses/${id}/coverage`, headers: { cookie },
      payload: { subject_type: 'business', carrier: 'Mutual of Omaha', product: 'business_protection', coverage_amount: 500000, monthly_premium: 210.5 },
    });
    const assess = await app.inject({
      method: 'POST', url: `/api/businesses/${id}/assessment`, headers: { cookie }, payload: assessmentPayload,
    });
    expect(assess.statusCode, JSON.stringify(assess.json())).toBe(200);
    await app.inject({
      method: 'POST', url: `/api/businesses/${id}/documents`, headers: { cookie },
      payload: { title: 'Buy-sell draft', category: 'legal', file_name: 'buy-sell.pdf', mime_type: 'application/pdf', data_base64: fileBase64 },
    });

    const full = await app.inject({ method: 'GET', url: `/api/businesses/${id}/case-file`, headers: { cookie } });
    const cf = full.json().case_file;
    expect(cf.stats).toMatchObject({
      people: 2, owners: 1, key_people: 1, advisors: 1, coverage: 1, documents: 1, has_assessment: true,
    });
    expect(cf.stats.document_bytes).toBe(Buffer.from(fileBase64, 'base64').length);
    expect(cf.stats.readiness_score).toBe(Number(assess.json().business.assessment.readiness_score));
    expect(cf.missing).toEqual(expect.arrayContaining(['match', 'carrier']));
    expect(cf.missing).not.toContain('assessment');
    expect(cf.completeness.find((c: { key: string }) => c.key === 'assessment')).toEqual({ key: 'assessment', done: true });
    expect(cf.completeness.find((c: { key: string }) => c.key === 'owners')).toEqual({ key: 'owners', done: true });
    const actions = cf.timeline.map((t: { action: string }) => t.action);
    expect(actions).toContain('business.added');
    expect(actions).toContain('business.assessment_saved');
    expect(actions).toContain('business.document_added');
    expect(cf.timeline[0]).toHaveProperty('actor_name');

    // Unknown business gives 404.
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${uuid()}/case-file`, headers: { cookie } })).statusCode).toBe(404);
    expect(ownerPerson.statusCode).toBe(201);
  });

  it('builds an AI Coach business brief from the saved record, saves it and audits it', async () => {
    process.env.AI_API_KEY = 'test-key';
    const id = await createBusiness();
    await app.inject({ method: 'POST', url: `/api/businesses/${id}/assessment`, headers: { cookie }, payload: assessmentPayload });
    await app.inject({
      method: 'POST', url: `/api/businesses/${id}/people`, headers: { cookie },
      payload: { name: 'Alice Owner', role: 'Managing member', ownership_pct: 60, is_key_person: true },
    });

    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  headline: 'Open with the buy-sell gap',
                  summary: 'The business has no funded buy-sell. Estimates are from entered values.',
                  priorities: [
                    { area: 'Buy-sell funding', why: 'No funded agreement on record.', action: 'Ask about partner goals and timeline.' },
                    { area: 'Key person cover', why: 'Bob Tech is a key person with no coverage recorded.', action: 'Review key person options.' },
                  ],
                  missing_info: ['Partner names and ages'],
                  meeting_plan: [
                    { section: 'Opening', points: ['Confirm the reason for the meeting.', 'Agree on time.'] },
                    { section: 'Discovery', points: ['Ask about partner goals.'] },
                  ],
                  talking_points: ['Let us look at what happens if a partner leaves.'],
                  compliance_notes: ['Say clearly that every number is an estimate.'],
                  practice_prompt: 'Alice runs Sunrise HVAC with one partner and has no buy-sell agreement.',
                }),
              },
            },
          ],
        });
      }),
    );

    expect((await app.inject({ method: 'POST', url: '/api/coach/business', payload: { business_id: id } })).statusCode).toBe(401);

    const res = await app.inject({
      method: 'POST', url: '/api/coach/business', headers: { cookie },
      payload: { business_id: id, focus: 'Partner meeting next week' },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const brief = res.json().brief;
    expect(brief).toMatchObject({ business_id: id, headline: 'Open with the buy-sell gap', model: 'gpt-4o-mini' });
    expect(brief.priorities).toHaveLength(2);
    expect(brief.meeting_plan[1]).toMatchObject({ section: 'Discovery' });
    expect(brief.practice_prompt).toContain('Sunrise HVAC');
    expect(sentBody).not.toBeNull();
    const system = sentBody!.messages[0].content;
    expect(system).toContain('ONLY the business record JSON');
    const user = sentBody!.messages[1].content;
    expect(user).toContain('Sunrise HVAC LLC');
    expect(user).toContain('Alice Owner');
    expect(user).toContain('Partner meeting next week');
    expect(user).toContain('readiness_score');

    const audit = await db.query("select 1 from audit_events where action = 'ai.business_brief' and entity_id = $1", [id]);
    expect(audit.rowCount).toBe(1);

    // The latest brief is saved per business.
    const latest = await app.inject({ method: 'GET', url: `/api/businesses/${id}/coach-brief`, headers: { cookie } });
    expect(latest.statusCode).toBe(200);
    expect(latest.json().brief).toMatchObject({ headline: 'Open with the buy-sell gap' });
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${id}/coach-brief` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/businesses/${uuid()}/coach-brief`, headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({
      method: 'POST', url: '/api/coach/business', headers: { cookie }, payload: { business_id: uuid() },
    })).statusCode).toBe(404);

    // Empty body is rejected before any AI call.
    expect((await app.inject({ method: 'POST', url: '/api/coach/business', headers: { cookie }, payload: {} })).statusCode).toBe(422);
  });
});
