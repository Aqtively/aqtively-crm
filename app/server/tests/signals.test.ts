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
const SIGNAL_TOKEN = 'test_signal_worker_token';
const DATASET_URL = 'https://www2.myfloridalicense.com/sto/file_download/extracts/CONSTRUCTIONLICENSE_1.csv';

let app: FastifyInstance;
let ownerCookie = '';
let agentCookie = '';
let savedSignalToken: string | undefined;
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
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function addSource(key = 'fl_dbpr_construction') {
  const res = await app.inject({ method: 'POST', url: '/api/signals/sources', headers: { cookie: ownerCookie }, payload: { key } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  return res.json().source;
}

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    type: 'license_new',
    external_id: 'CBC099001',
    business_name: 'TAMPA BAY TEST BUILDERS LLC',
    dba: 'TAMPA BAY TEST BUILDERS LLC',
    person_name: 'DOE, JANE',
    occupation_code: 'CBC',
    address_line1: '1 TEST ST',
    city: 'TAMPA',
    state: 'FL',
    zip: '33601',
    license_number: 'CBC099001',
    original_date: '2026-12-01',
    primary_status: 'C',
    secondary_status: 'A',
    source_url: DATASET_URL,
    evidence_text: 'Florida DBPR construction license CBC099001 is new (original license date 2026-12-01).',
    event_date: '2026-12-01',
    scores: { key_person: 40, buy_sell: 30 },
    ...overrides,
  };
}

const longTenure = candidate({
  type: 'license_long_tenure',
  external_id: 'CBC006231',
  business_name: 'BUILDING CONCEPTS OF TAMPA BAY, LLC',
  dba: 'BUILDING CONCEPTS OF TAMPA BAY, LLC',
  person_name: 'WALTERS, DENNIS D',
  address_line1: '100 OLD MAIN RD',
  zip: '33617',
  license_number: 'CBC006231',
  original_date: '1980-01-04',
  evidence_text: 'Florida DBPR construction business BUILDING CONCEPTS OF TAMPA BAY, LLC is in business since 1980-01-04.',
  event_date: '1980-01-04',
  scores: { buy_sell: 55, key_person: 40 },
});

beforeAll(async () => {
  savedSignalToken = process.env.SIGNAL_WORKER_TOKEN;
  process.env.SIGNAL_WORKER_TOKEN = SIGNAL_TOKEN;
  app = await buildApp();
});

afterAll(async () => {
  if (savedSignalToken === undefined) delete process.env.SIGNAL_WORKER_TOKEN;
  else process.env.SIGNAL_WORKER_TOKEN = savedSignalToken;
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  ownerCookie = await login(OWNER_EMAIL);
  agentCookie = await login(AGENT_EMAIL);
  process.env.SIGNAL_WORKER_TOKEN = SIGNAL_TOKEN;
});

describe('Signals & Outbound (Phase 0) API', () => {
  it('lists the state catalog, adds no state on its own, and blocks signed-out users', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/signals/overview' })).statusCode).toBe(401);

    const res = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: agentCookie } });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const body = res.json();
    expect(body.sources).toEqual([]);
    expect(body.catalog).toHaveLength(10);
    expect(body.catalog.map((c: { key: string }) => c.key).sort()).toEqual([
      'ca_cslb_construction',
      'fl_dbpr_construction',
      'gdelt_business_news',
      'oh_ocilb_construction',
      'or_ccb_construction',
      'public_job_boards',
      'sba_7a_504_loans',
      'tx_tdlr_construction',
      'va_dpor_construction',
      'wa_lni_construction',
    ]);
    expect(body.catalog.find((c: { key: string }) => c.key === 'public_job_boards')).toMatchObject({ kind: 'jobs', cadence: 'weekly' });
    expect(body.catalog.find((c: { key: string }) => c.key === 'gdelt_business_news')).toMatchObject({ kind: 'news', cadence: 'weekly' });
    expect(body.catalog.find((c: { key: string }) => c.key === 'sba_7a_504_loans')).toMatchObject({
      state: 'US',
      state_name: 'United States',
      kind: 'sba',
      cadence: 'quarterly',
      dataset_url: 'https://data.sba.gov/dataset/7a-504-foia',
    });
    expect(body.catalog.find((c: { key: string }) => c.key === 'wa_lni_construction')).toMatchObject({
      state: 'WA',
      state_name: 'Washington',
      dataset_url: 'https://data.wa.gov/api/v3/views/m8qx-ubtq/export.csv?accessType=DOWNLOAD',
    });
    expect(body.catalog.find((c: { key: string }) => c.key === 'or_ccb_construction')).toMatchObject({
      state: 'OR',
      state_name: 'Oregon',
      dataset_url: 'https://data.oregon.gov/api/v3/views/g77e-6bhs/export.csv?accessType=DOWNLOAD',
    });
    expect(body.catalog.find((c: { key: string }) => c.key === 'va_dpor_construction')).toMatchObject({
      state: 'VA',
      state_name: 'Virginia',
      first_seen_only: false,
    });
    expect(body.catalog.find((c: { key: string }) => c.key === 'va_dpor_construction').dataset_urls).toHaveLength(3);
    expect(body.catalog.find((c: { key: string }) => c.key === 'tx_tdlr_construction')).toMatchObject({
      state: 'TX',
      state_name: 'Texas',
      first_seen_only: true,
    });
    expect(body.catalog.find((c: { key: string }) => c.key === 'oh_ocilb_construction')).toMatchObject({
      state: 'OH',
      state_name: 'Ohio',
      first_seen_only: true,
    });
    expect(body.catalog.find((c: { key: string }) => c.key === 'ca_cslb_construction')).toMatchObject({
      state: 'CA',
      state_name: 'California',
      first_seen_only: false,
    });
    expect(body.events).toEqual([]);
    expect(body.runs).toEqual([]);
    expect(body.worker_configured).toBe(true);

    // The owner adds Florida from the picker. It starts off with safe defaults.
    const added = await addSource();
    expect(added).toMatchObject({
      key: 'fl_dbpr_construction',
      state: 'FL',
      state_name: 'Florida',
      enabled: false,
      pending: false,
      dataset_url: DATASET_URL,
      config: {
        cities: [],
        zips: [],
        include_new_license: true,
        new_license_days: 60,
        include_long_tenure: true,
        min_years_open: 15,
        auto_create_business: false,
        max_businesses_per_run: 50,
        loan_min_amount: 0,
        loan_max_amount: 0,
        job_boards: [],
      },
    });
    const after = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: agentCookie } });
    expect(after.json().sources).toHaveLength(1);
    expect(after.json().sources[0].key).toBe('fl_dbpr_construction');
  });

  it('lets only an owner or admin add, change and remove a state source, and needs a city or ZIP before turning it on', async () => {
    const body = { enabled: true, config: { cities: ['TAMPA', 'Lutz'] } };
    // Add and remove are owner/admin only.
    expect((await app.inject({ method: 'POST', url: '/api/signals/sources', payload: { key: 'fl_dbpr_construction' } })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url: '/api/signals/sources', headers: { cookie: agentCookie }, payload: { key: 'fl_dbpr_construction' } })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'POST', url: '/api/signals/sources', headers: { cookie: ownerCookie }, payload: { key: 'unknown_state' } })).statusCode,
    ).toBe(404);
    await addSource();
    expect(
      (await app.inject({ method: 'POST', url: '/api/signals/sources', headers: { cookie: ownerCookie }, payload: { key: 'fl_dbpr_construction' } })).statusCode,
    ).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: '/api/signals/sources/fl_dbpr_construction' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'DELETE', url: '/api/signals/sources/fl_dbpr_construction', headers: { cookie: agentCookie } })).statusCode,
    ).toBe(403);

    expect((await app.inject({ method: 'PATCH', url: '/api/signals/sources/fl_dbpr_construction', payload: body })).statusCode).toBe(401);
    // Agents can read, not change.
    expect(
      (await app.inject({ method: 'PATCH', url: '/api/signals/sources/fl_dbpr_construction', headers: { cookie: agentCookie }, payload: body })).statusCode,
    ).toBe(403);

    // No city or ZIP -> rejected.
    const noArea = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true },
    });
    expect(noArea.statusCode).toBe(422);
    expect(noArea.json().error).toBe('signal_filter_required');

    // Bad ZIP -> rejected.
    const badZip = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { config: { zips: ['3360'] } },
    });
    expect(badZip.statusCode).toBe(422);

    // Unknown key and unknown field -> rejected.
    expect(
      (await app.inject({ method: 'PATCH', url: '/api/signals/sources/unknown', headers: { cookie: ownerCookie }, payload: body })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({
        method: 'PATCH',
        url: '/api/signals/sources/fl_dbpr_construction',
        headers: { cookie: ownerCookie },
        payload: { config: { sneaky: 1 } },
      })).statusCode,
    ).toBe(422);

    // Owner turns it on with cities. Cities are stored uppercase and first run is pending.
    const on = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['TAMPA', 'Lutz'], zips: ['33601'], new_license_days: 30, max_businesses_per_run: 10 } },
    });
    expect(on.statusCode, JSON.stringify(on.json())).toBe(200);
    expect(on.json().source).toMatchObject({
      enabled: true,
      pending: true,
      config: { cities: ['TAMPA', 'LUTZ'], zips: ['33601'], new_license_days: 30, max_businesses_per_run: 10 },
    });

    const audit = await db.query(
      `select action from audit_events where tenant_id = $1 and entity_type = 'signal_source' and entity_id = 'fl_dbpr_construction'`,
      [TENANT_A],
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual(['signal_source.added', 'signal_source.updated']);

    // Turning it off clears the schedule and pending state.
    const off = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().source).toMatchObject({ enabled: false, pending: false, next_run_at: null });

    // Owner removes the state source; it leaves the picker and the overview.
    const removed = await app.inject({ method: 'DELETE', url: '/api/signals/sources/fl_dbpr_construction', headers: { cookie: ownerCookie } });
    expect(removed.statusCode, JSON.stringify(removed.json())).toBe(200);
    expect(removed.json()).toEqual({ key: 'fl_dbpr_construction', removed: true });
    const gone = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: agentCookie } });
    expect(gone.json().sources).toEqual([]);
    expect(
      (await app.inject({ method: 'DELETE', url: '/api/signals/sources/fl_dbpr_construction', headers: { cookie: ownerCookie } })).statusCode,
    ).toBe(404);
    const audit2 = await db.query(
      `select action from audit_events where tenant_id = $1 and entity_type = 'signal_source' and entity_id = 'fl_dbpr_construction'`,
      [TENANT_A],
    );
    expect(audit2.rows.map((r) => r.action)).toContain('signal_source.removed');
  });

  it('runs the worker flow: claim, create signals and records, remove repeats, dismiss', async () => {
    await addSource();
    // No job while the source is off.
    const claimOff = await app.inject({
      method: 'POST',
      url: '/api/signals/worker/claim',
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { worker_id: 'test-worker', tenant_id: TENANT_A },
    });
    expect(claimOff.statusCode).toBe(200);
    expect(claimOff.json().job).toBeNull();

    // Worker routes need the token.
    expect(
      (await app.inject({ method: 'POST', url: '/api/signals/worker/claim', payload: { tenant_id: TENANT_A } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({
        method: 'POST',
        url: '/api/signals/worker/claim',
        headers: { 'x-signal-token': 'wrong' },
        payload: { tenant_id: TENANT_A },
      })).statusCode,
    ).toBe(401);

    // Turn on the source for Tampa ZIP codes.
    const on = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { zips: ['33601', '33617'] } },
    });
    expect(on.statusCode, JSON.stringify(on.json())).toBe(200);

    // Claim one job.
    const claim = await app.inject({
      method: 'POST',
      url: '/api/signals/worker/claim',
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { worker_id: 'test-worker', tenant_id: TENANT_A },
    });
    expect(claim.statusCode, JSON.stringify(claim.json())).toBe(200);
    const job = claim.json().job;
    expect(job).toMatchObject({ source_key: 'fl_dbpr_construction', dataset_url: DATASET_URL, config: { zips: ['33601', '33617'] } });
    expect(job.run_id).toMatch(/^[0-9a-f-]{36}$/);

    // No second job until the run is complete or a new run is requested.
    const claim2 = await app.inject({
      method: 'POST',
      url: '/api/signals/worker/claim',
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { worker_id: 'test-worker', tenant_id: TENANT_A },
    });
    expect(claim2.json().job).toBeNull();

    // Complete the run with two candidates.
    const done = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { status: 'done', rows_scanned: 500, candidates: [candidate(), longTenure], tenant_id: TENANT_A },
    });
    expect(done.statusCode, JSON.stringify(done.json())).toBe(200);
    expect(done.json()).toMatchObject({ signals_new: 2, businesses_created: 0 });
    expect(done.json().run).toMatchObject({ status: 'done', rows_scanned: 500, rows_matched: 2, signals_new: 2, businesses_created: 0 });

    // Completing the same run again is rejected.
    expect(
      (await app.inject({
        method: 'POST',
        url: `/api/signals/worker/runs/${job.run_id}/complete`,
        headers: { 'x-signal-token': SIGNAL_TOKEN },
        payload: { status: 'done', candidates: [], tenant_id: TENANT_A },
      })).statusCode,
    ).toBe(422);

    // Overview shows both signals and the new Business Protection records.
    const overview = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: agentCookie } });
    expect(overview.statusCode).toBe(200);
    const view = overview.json();
    expect(view.counts).toMatchObject({ new: 2, dismissed: 0, total: 2 });
    expect(view.events).toHaveLength(2);
    const newEvent = view.events.find((e: { type: string }) => e.type === 'license_new');
    expect(newEvent).toMatchObject({
      source_key: 'fl_dbpr_construction',
      business_name: 'TAMPA BAY TEST BUILDERS LLC',
      city: 'TAMPA',
      zip: '33601',
      score: 40,
      status: 'new',
      source_url: DATASET_URL,
    });
    expect(newEvent.business_id).toBeNull();
    expect(newEvent.evidence_text).toContain('CBC099001');
    const longEvent = view.events.find((e: { type: string }) => e.type === 'license_long_tenure');
    expect(longEvent.business_id).toBeNull();

    // Auto-create is off by default: no Business Protection records were added.
    const noBiz = await db.query('select count(*) as n from businesses where tenant_id = $1', [TENANT_A]);
    expect(Number(noBiz.rows[0].n)).toBe(0);

    // A signed-out user cannot add a record. A signed-in user can add one signal by hand.
    expect(
      (await app.inject({ method: 'POST', url: `/api/signals/events/${newEvent.id}/add-business`, payload: {} })).statusCode,
    ).toBe(401);
    const add1 = await app.inject({
      method: 'POST',
      url: `/api/signals/events/${newEvent.id}/add-business`,
      headers: { cookie: agentCookie },
      payload: {},
    });
    expect(add1.statusCode, JSON.stringify(add1.json())).toBe(200);
    expect(add1.json().created).toBe(true);
    expect(add1.json().business_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(add1.json().event.business_id).toBe(add1.json().business_id);
    const newBusinessId = add1.json().business_id as string;

    // Clicking again reuses the same record. The second signal gets its own record.
    const addAgain = await app.inject({
      method: 'POST',
      url: `/api/signals/events/${newEvent.id}/add-business`,
      headers: { cookie: agentCookie },
      payload: {},
    });
    expect(addAgain.statusCode).toBe(200);
    expect(addAgain.json()).toMatchObject({ business_id: newBusinessId, created: false });
    const add2 = await app.inject({
      method: 'POST',
      url: `/api/signals/events/${longEvent.id}/add-business`,
      headers: { cookie: agentCookie },
      payload: {},
    });
    expect(add2.statusCode, JSON.stringify(add2.json())).toBe(200);
    expect(add2.json().created).toBe(true);
    expect(add2.json().business_id).not.toBe(newBusinessId);
    expect(
      (await app.inject({ method: 'POST', url: `/api/signals/events/${uuid()}/add-business`, headers: { cookie: agentCookie }, payload: {} })).statusCode,
    ).toBe(404);

    const business = await db.query('select name, stage, city, zip, industry, buy_sell_status, notes from businesses where id = $1', [newBusinessId]);
    expect(business.rows[0]).toMatchObject({ name: 'TAMPA BAY TEST BUILDERS LLC', stage: 'lead', city: 'TAMPA', zip: '33601', buy_sell_status: 'none' });
    expect(business.rows[0].notes).toContain('DBPR construction license CBC099001');
    const people = await db.query('select name, role, is_key_person from business_people where business_id = $1', [newBusinessId]);
    expect(people.rows).toHaveLength(1);
    expect(people.rows[0]).toMatchObject({ name: 'DOE, JANE', is_key_person: 1 });
    const twoBiz = await db.query('select count(*) as n from businesses where tenant_id = $1', [TENANT_A]);
    expect(Number(twoBiz.rows[0].n)).toBe(2);

    // Owner queues another run; the same candidates do not create repeats.
    const runRes = await app.inject({
      method: 'POST',
      url: '/api/signals/sources/fl_dbpr_construction/run',
      headers: { cookie: ownerCookie },
    });
    expect(runRes.statusCode).toBe(200);
    expect(runRes.json().source.pending).toBe(true);

    const claim3 = await app.inject({
      method: 'POST',
      url: '/api/signals/worker/claim',
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { worker_id: 'test-worker', tenant_id: TENANT_A },
    });
    const job3 = claim3.json().job;
    expect(job3).not.toBeNull();
    const extra = candidate({ external_id: 'CBC099002', business_name: 'BAY AREA ROOFING LLC', zip: '33617', license_number: 'CBC099002' });
    const done3 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${job3.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { status: 'done', rows_scanned: 500, candidates: [candidate(), longTenure, extra], tenant_id: TENANT_A },
    });
    expect(done3.statusCode, JSON.stringify(done3.json())).toBe(200);
    expect(done3.json()).toMatchObject({ signals_new: 1, businesses_created: 0 });

    const bizCount = await db.query('select count(*) as n from businesses where tenant_id = $1', [TENANT_A]);
    expect(Number(bizCount.rows[0].n)).toBe(2);
    const signalCount = await db.query('select count(*) as n from signal_events where tenant_id = $1', [TENANT_A]);
    expect(Number(signalCount.rows[0].n)).toBe(3);

    // Matching reuses an existing business with the same name and ZIP.
    await app.inject({
      method: 'PATCH',
      url: '/api/businesses/' + newBusinessId,
      headers: { cookie: ownerCookie },
      payload: {
        name: 'TAMPA BAY TEST BUILDERS LLC', dba: null, entity_type: 'llc', industry: 'Construction', website: null, phone: null, email: null,
        address_line1: '1 TEST ST', city: 'TAMPA', state: 'FL', zip: '33601', years_open: 1, employees: null, annual_revenue: null,
        net_profit: null, total_debt: null, business_value: null, valuation_source: null, buy_sell_status: 'none', stage: 'assessment',
        language: 'en', lead_id: null, notes: null,
      },
    });
    await app.inject({ method: 'POST', url: '/api/signals/sources/fl_dbpr_construction/run', headers: { cookie: ownerCookie } });
    const claim4 = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done4 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim4.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        candidates: [candidate({ external_id: 'CBC099003', business_name: 'TAMPA BAY TEST BUILDERS LLC', license_number: 'CBC099003' })],
        tenant_id: TENANT_A,
      },
    });
    expect(done4.statusCode, JSON.stringify(done4.json())).toBe(200);
    expect(done4.json().businesses_created).toBe(0);
    // A second license row for the same business updates the first signal instead of adding a new one.
    expect(done4.json().signals_new).toBe(0);
    const matched = await db.query(
      "select business_id from signal_events where tenant_id = $1 and dedupe_key = 'fl_dbpr_construction:biz:tampa bay test builders llc:FL'",
      [TENANT_A],
    );
    expect(matched.rows).toHaveLength(1);
    expect(matched.rows[0].business_id).toBe(newBusinessId);

    // Dismiss one signal: it leaves the open feed and the count drops.
    const dismiss = await app.inject({
      method: 'PATCH',
      url: `/api/signals/events/${newEvent.id}`,
      headers: { cookie: agentCookie },
      payload: { status: 'dismissed' },
    });
    expect(dismiss.statusCode, JSON.stringify(dismiss.json())).toBe(200);
    expect(dismiss.json().event.status).toBe('dismissed');
    const after = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: agentCookie } });
    expect(after.json().events.some((e: { id: string }) => e.id === newEvent.id)).toBe(false);
    expect(after.json().counts).toMatchObject({ new: 2, dismissed: 1, total: 3 });
    expect((await app.inject({ method: 'PATCH', url: `/api/signals/events/${uuid()}`, headers: { cookie: agentCookie }, payload: { status: 'dismissed' } })).statusCode).toBe(404);

    // Removing a state deletes its source, runs, raw rows and signals. Business records stay.
    const rm = await app.inject({ method: 'DELETE', url: '/api/signals/sources/fl_dbpr_construction', headers: { cookie: ownerCookie } });
    expect(rm.statusCode, JSON.stringify(rm.json())).toBe(200);
    const cleared = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: agentCookie } });
    expect(cleared.json().sources).toEqual([]);
    expect(cleared.json().events).toEqual([]);
    expect(cleared.json().runs).toEqual([]);
    expect(cleared.json().counts).toMatchObject({ new: 0, dismissed: 0, total: 0 });
    expect(Number((await db.query('select count(*) as n from signal_raw where tenant_id = $1', [TENANT_A])).rows[0].n)).toBe(0);
    expect(Number((await db.query('select count(*) as n from businesses where tenant_id = $1', [TENANT_A])).rows[0].n)).toBe(2);
  });

  it('shows each business once and keeps the best license details when several license rows match', async () => {
    await addSource();
    const on = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['MIRAMAR'] } },
    });
    expect(on.statusCode, JSON.stringify(on.json())).toBe(200);
    const claim = await app.inject({
      method: 'POST',
      url: '/api/signals/worker/claim',
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const row = (over: Record<string, unknown>) =>
      candidate({ city: 'MIRAMAR', zip: '33023', business_name: 'JWE CONTRACTING', dba: 'JWE CONTRACTING', ...over });
    const done = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        rows_scanned: 10,
        candidates: [
          row({ external_id: 'CBC0001', license_number: 'CBC0001', original_date: '2026-12-07', event_date: '2026-12-07' }),
          row({ external_id: 'CBC0002', license_number: 'CBC0002', original_date: '2026-12-07', event_date: '2026-12-07' }),
          row({
            external_id: 'CBC0003',
            license_number: 'CBC0003',
            business_name: 'JWE CONTRACTING',
            dba: 'JWE CONTRACTING',
            person_name: 'JWE, OWNER',
            type: 'license_long_tenure',
            original_date: '1990-01-01',
            event_date: '1990-01-01',
            scores: { buy_sell: 55, key_person: 40 },
            evidence_text: 'Florida DBPR construction business JWE CONTRACTING is in business since 1990-01-01 (36 years). License CBC0003.',
          }),
        ],
        tenant_id: TENANT_A,
      },
    });
    expect(done.statusCode, JSON.stringify(done.json())).toBe(200);
    expect(done.json().signals_new).toBe(1);

    const events = await db.query('select type, business_name, person_name, score, evidence_text, details, dedupe_key from signal_events where tenant_id = $1', [TENANT_A]);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      type: 'license_long_tenure',
      business_name: 'JWE CONTRACTING',
      person_name: 'JWE, OWNER',
      score: 55,
      dedupe_key: 'fl_dbpr_construction:biz:jwe contracting:FL',
    });
    expect(JSON.parse(String(events.rows[0].details))).toMatchObject({ license_number: 'CBC0003', original_date: '1990-01-01' });
    expect(String(events.rows[0].evidence_text)).toContain('CBC0003');

    // A weaker duplicate in a later run does not replace the better license details.
    await app.inject({ method: 'POST', url: '/api/signals/sources/fl_dbpr_construction/run', headers: { cookie: ownerCookie } });
    const claim2 = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done2 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim2.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        candidates: [
          row({ external_id: 'CBC0009', license_number: 'CBC0009', original_date: '2026-12-20', event_date: '2026-12-20' }),
          row({ external_id: 'CBC0010', license_number: 'CBC0010', business_name: 'OTHER MIRAMAR BUILDERS LLC', dba: 'OTHER MIRAMAR BUILDERS LLC' }),
          row({ external_id: 'CBC0011', license_number: 'CBC0011', business_name: 'JWE CONTRACTING', dba: 'JWE CONTRACTING', state: 'GA' }),
        ],
        tenant_id: TENANT_A,
      },
    });
    expect(done2.statusCode, JSON.stringify(done2.json())).toBe(200);
    expect(done2.json().signals_new).toBe(2);
    const all = await db.query('select business_name, state, type, score, details from signal_events where tenant_id = $1 order by business_name', [TENANT_A]);
    expect(all.rows).toHaveLength(3);
    const jwe = all.rows.find((r) => String(r.business_name) === 'JWE CONTRACTING' && String(r.state) === 'FL');
    expect(jwe).toMatchObject({ type: 'license_long_tenure', score: 55 });
    expect(JSON.parse(String(jwe!.details))).toMatchObject({ license_number: 'CBC0003' });
    expect(all.rows.some((r) => String(r.business_name) === 'OTHER MIRAMAR BUILDERS LLC')).toBe(true);
    expect(all.rows.some((r) => String(r.business_name) === 'JWE CONTRACTING' && String(r.state) === 'GA')).toBe(true);
  });

  it('stores a baseline for first-seen sources and signals only new ids after it', async () => {
    await addSource('tx_tdlr_construction');
    const on = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/tx_tdlr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['DALLAS'] } },
    });
    expect(on.statusCode, JSON.stringify(on.json())).toBe(200);
    const base = candidate({
      first_seen: true,
      business_name: 'DALLAS ONE LLC',
      dba: 'DALLAS ONE LLC',
      city: 'DALLAS',
      state: 'TX',
      zip: '75201',
      license_number: '101',
      original_date: null,
      effective_date: null,
      event_date: '2027-01-01',
      evidence_text: 'Texas TDLR Electrical Contractor license 101 was first seen on 2027-01-01.',
    });
    const claim1 = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done1 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim1.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        rows_scanned: 10,
        candidates: [
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:101' },
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:102', business_name: 'DALLAS TWO LLC', license_number: '102', evidence_text: 'Texas TDLR Electrical Contractor license 102 was first seen on 2027-01-01.' },
        ],
        // The worker sends every id in the file, including Houston, before Houston is added.
        seen_ids: ['ELECTRICAL CONTRACTOR:101', 'ELECTRICAL CONTRACTOR:102', 'ELECTRICAL CONTRACTOR:104'],
        tenant_id: TENANT_A,
      },
    });
    expect(done1.statusCode, JSON.stringify(done1.json())).toBe(200);
    expect(done1.json()).toMatchObject({ signals_new: 0, businesses_created: 0 });
    expect(Number((await db.query('select count(*) as n from signal_raw where tenant_id = $1', [TENANT_A])).rows[0].n)).toBe(3);
    expect(Number((await db.query('select count(*) as n from signal_events where tenant_id = $1', [TENANT_A])).rows[0].n)).toBe(0);

    // Second run: old ids are skipped, one new id is signalled.
    await app.inject({ method: 'POST', url: '/api/signals/sources/tx_tdlr_construction/run', headers: { cookie: ownerCookie } });
    const claim2 = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done2 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim2.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        rows_scanned: 10,
        candidates: [
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:101' },
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:102', business_name: 'DALLAS TWO LLC', license_number: '102' },
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:103', business_name: 'DALLAS THREE LLC', license_number: '103', evidence_text: 'Texas TDLR Electrical Contractor license 103 was first seen on 2027-01-08.' },
          // An old Houston license that was in the first baseline. It must not signal,
          // even after Houston is added to the filter.
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:104', business_name: 'HOUSTON OLD LLC', city: 'HOUSTON', zip: '77031', license_number: '104', evidence_text: 'Texas TDLR Electrical Contractor license 104 was first seen on 2027-01-01.' },
        ],
        tenant_id: TENANT_A,
      },
    });
    expect(done2.statusCode, JSON.stringify(done2.json())).toBe(200);
    expect(done2.json()).toMatchObject({ signals_new: 1, businesses_created: 0 });
    const events = await db.query('select business_name, type, event_date, details from signal_events where tenant_id = $1', [TENANT_A]);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({ business_name: 'DALLAS THREE LLC', type: 'license_new', event_date: '2027-01-01' });
    expect(JSON.parse(String(events.rows[0].details))).toMatchObject({ license_number: '103' });

    // Third run: the area filter now covers Houston. The old Houston license stays quiet.
    await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/tx_tdlr_construction',
      headers: { cookie: ownerCookie },
      payload: { config: { cities: ['DALLAS', 'HOUSTON'] } },
    });
    await app.inject({ method: 'POST', url: '/api/signals/sources/tx_tdlr_construction/run', headers: { cookie: ownerCookie } });
    const claim3 = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done3 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim3.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        rows_scanned: 10,
        candidates: [
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:104', business_name: 'HOUSTON OLD LLC', city: 'HOUSTON', zip: '77031', license_number: '104' },
          { ...base, external_id: 'ELECTRICAL CONTRACTOR:105', business_name: 'HOUSTON NEW LLC', city: 'HOUSTON', zip: '77031', license_number: '105' },
        ],
        tenant_id: TENANT_A,
      },
    });
    expect(done3.statusCode, JSON.stringify(done3.json())).toBe(200);
    expect(done3.json()).toMatchObject({ signals_new: 1, businesses_created: 0 });
    const after3 = await db.query('select business_name from signal_events where tenant_id = $1', [TENANT_A]);
    expect(after3.rows.map((r) => String(r.business_name))).toEqual(expect.arrayContaining(['DALLAS THREE LLC', 'HOUSTON NEW LLC']));
    expect(after3.rows).toHaveLength(2);
  });

  it('copies phone and email from the public record into the business and does not overwrite existing values', async () => {
    await addSource('oh_ocilb_construction');
    await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/oh_ocilb_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['HINCKLEY'], auto_create_business: true } },
    });
    const claim = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const job = claim.json().job;
    expect(job).toMatchObject({ source_key: 'oh_ocilb_construction' });
    const ohCandidate = {
      ...candidate({
        first_seen: true,
        external_id: 'EL.10577',
        business_name: 'FABIAN ELECTRIC',
        dba: null,
        person_name: 'KAROLY FABIAN',
        occupation_code: 'EL',
        address_line1: '2140 BELLUS RD',
        city: 'HINCKLEY',
        state: 'OH',
        zip: '44233',
        license_number: 'EL.10577',
        original_date: null,
        effective_date: '2027-01-01',
        event_date: '2027-01-01',
      }),
      phone: '330-225-0207',
      email: 'office@fabianelectric.test',
    };
    // Baseline run stores seen ids only, including the whole state.
    const baseRun = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { status: 'done', rows_scanned: 2, candidates: [ohCandidate], seen_ids: ['EL.10577', 'PL.20001'], tenant_id: TENANT_A },
    });
    expect(baseRun.statusCode, JSON.stringify(baseRun.json())).toBe(200);
    expect(baseRun.json().signals_new).toBe(0);
    expect(Number((await db.query('select count(*) as n from signal_raw where tenant_id = $1', [TENANT_A])).rows[0].n)).toBe(2);

    await app.inject({ method: 'POST', url: '/api/signals/sources/oh_ocilb_construction/run', headers: { cookie: ownerCookie } });
    const claim2 = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done2 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim2.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        rows_scanned: 2,
        candidates: [{ ...ohCandidate, external_id: 'EL.10600', business_name: 'NEW OHIO ELECTRIC LLC', license_number: 'EL.10600' }],
        seen_ids: ['EL.10577', 'PL.20001', 'EL.10600'],
        tenant_id: TENANT_A,
      },
    });
    expect(done2.statusCode, JSON.stringify(done2.json())).toBe(200);
    expect(done2.json()).toMatchObject({ signals_new: 1, businesses_created: 1 });

    const biz = await db.query("select id, phone, email from businesses where tenant_id = $1 and name = 'NEW OHIO ELECTRIC LLC'", [TENANT_A]);
    expect(biz.rows[0]).toMatchObject({ phone: '+13302250207', email: 'office@fabianelectric.test' });
    const person = await db.query(
      'select phone, email from business_people where tenant_id = $1 and business_id = $2 and name = $3',
      [TENANT_A, biz.rows[0].id, 'KAROLY FABIAN'],
    );
    expect(person.rows[0]).toMatchObject({ phone: '+13302250207', email: 'office@fabianelectric.test' });

    // A signal for an existing business fills only empty fields.
    await db.query("update businesses set phone = '+10000000000', email = null where id = $1", [biz.rows[0].id]);
    await app.inject({ method: 'POST', url: '/api/signals/sources/oh_ocilb_construction/run', headers: { cookie: ownerCookie } });
    const claim3 = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done3 = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim3.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        rows_scanned: 2,
        candidates: [{ ...ohCandidate, external_id: 'EL.10601', business_name: 'NEW OHIO ELECTRIC LLC', license_number: 'EL.10601' }],
        seen_ids: ['EL.10577', 'PL.20001', 'EL.10600', 'EL.10601'],
        tenant_id: TENANT_A,
      },
    });
    expect(done3.statusCode, JSON.stringify(done3.json())).toBe(200);
    // Same business, better license row: the stored signal updates and the record is enriched.
    expect(done3.json().signals_new).toBe(0);
    // The pre-existing business record keeps its own phone and only gets the missing email.
    const kept = await db.query("select phone, email from businesses where tenant_id = $1 and name = 'NEW OHIO ELECTRIC LLC'", [TENANT_A]);
    expect(kept.rows[0]).toMatchObject({ phone: '+10000000000', email: 'office@fabianelectric.test' });

    const overview = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: ownerCookie } });
    const ev = overview.json().events.find((e: { business_name: string }) => e.business_name === 'NEW OHIO ELECTRIC LLC');
    expect(ev).toMatchObject({ phone: '+13302250207', email: 'office@fabianelectric.test' });
  });

  it('dismisses many signals at once from the business screen and keeps other tenants separate', async () => {
    await addSource();
    await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['TAMPA'] } },
    });
    const claim = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        candidates: [
          candidate(),
          longTenure,
          candidate({ external_id: 'CBC099002', business_name: 'THIRD TAMPA BUILDERS LLC', license_number: 'CBC099002' }),
        ],
        tenant_id: TENANT_A,
      },
    });
    expect(done.statusCode, JSON.stringify(done.json())).toBe(200);
    const ids = (await db.query("select id, business_name from signal_events where tenant_id = $1 order by business_name", [TENANT_A])).rows;
    expect(ids).toHaveLength(3);
    const id1 = String(ids[0].id);
    const id2 = String(ids[1].id);

    expect(
      (await app.inject({ method: 'POST', url: '/api/signals/events/bulk-dismiss', payload: { event_ids: [id1] } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url: '/api/signals/events/bulk-dismiss', headers: { cookie: ownerCookie }, payload: { event_ids: [] } })).statusCode,
    ).toBe(422);

    const res = await app.inject({
      method: 'POST',
      url: '/api/signals/events/bulk-dismiss',
      headers: { cookie: ownerCookie },
      payload: { event_ids: [id1, id2, 'missing-id'] },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json().updated).toEqual(expect.arrayContaining([id1, id2]));
    expect(res.json().not_found).toEqual(expect.arrayContaining(['missing-id']));
    const rows = await db.query('select id, status from signal_events where tenant_id = $1 and id in ($2, $3)', [TENANT_A, id1, id2]);
    expect(rows.rows.every((r) => String(r.status) === 'dismissed')).toBe(true);
    const other = await db.query('select status from signal_events where tenant_id = $1 and id = $2', [TENANT_A, String(ids[2].id)]);
    expect(String(other.rows[0].status)).toBe('new');

    const again = await app.inject({ method: 'POST', url: '/api/signals/events/bulk-dismiss', headers: { cookie: ownerCookie }, payload: { event_ids: [id1] } });
    expect(again.statusCode).toBe(200);
    expect(again.json().unchanged).toContain(id1);
    const audit = await db.query("select count(*) as n from audit_events where tenant_id = $1 and action = 'signal_event.status'", [TENANT_A]);
    expect(Number(audit.rows[0].n)).toBe(2);
  });

  it('creates records automatically only when the owner turns auto-create on, up to the cap', async () => {
    await addSource();
    const on = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['TAMPA'], auto_create_business: true, max_businesses_per_run: 1 } },
    });
    expect(on.statusCode, JSON.stringify(on.json())).toBe(200);
    expect(on.json().source.config.auto_create_business).toBe(true);
    const claim = await app.inject({
      method: 'POST',
      url: '/api/signals/worker/claim',
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { worker_id: 'w', tenant_id: TENANT_A },
    });
    const done = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${claim.json().job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { status: 'done', candidates: [candidate(), longTenure], tenant_id: TENANT_A },
    });
    expect(done.statusCode, JSON.stringify(done.json())).toBe(200);
    expect(done.json()).toMatchObject({ signals_new: 2, businesses_created: 1 });
    const events = (await db.query('select business_id from signal_events where tenant_id = $1', [TENANT_A])).rows;
    expect(events.filter((r) => r.business_id !== null)).toHaveLength(1);
    expect(events.filter((r) => r.business_id === null)).toHaveLength(1);
  });

  it('records a failed run and keeps the source error', async () => {
    await addSource();
    await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/fl_dbpr_construction',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['TAMPA'] } },
    });
    const claim = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { tenant_id: TENANT_A },
    });
    const job = claim.json().job;
    const fail = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: { status: 'failed', error: 'Download failed with HTTP 503', tenant_id: TENANT_A },
    });
    expect(fail.statusCode, JSON.stringify(fail.json())).toBe(200);
    expect(fail.json().run).toMatchObject({ status: 'failed', error: 'Download failed with HTTP 503' });
    const overview = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: ownerCookie } });
    const src = overview.json().sources[0];
    expect(src.last_status).toBe('failed');
    expect(src.last_error).toBe('Download failed with HTTP 503');
  });

  it('adds the SBA loan source, claims its quarterly job, and stores loan details and scores', async () => {
    const added = await addSource('sba_7a_504_loans');
    expect(added).toMatchObject({
      key: 'sba_7a_504_loans',
      kind: 'sba',
      state: 'US',
      cadence: 'quarterly',
      enabled: false,
      config: { new_license_days: 120, loan_min_amount: 0, loan_max_amount: 0 },
    });
    const on = await app.inject({
      method: 'PATCH',
      url: '/api/signals/sources/sba_7a_504_loans',
      headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['TAMPA'], loan_min_amount: 100000, loan_max_amount: 2000000 } },
    });
    expect(on.statusCode, JSON.stringify(on.json())).toBe(200);
    expect(on.json().source.config).toMatchObject({ loan_min_amount: 100000, loan_max_amount: 2000000 });

    const claim = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { tenant_id: TENANT_A },
    });
    const job = claim.json().job;
    expect(job).toMatchObject({ source_key: 'sba_7a_504_loans', config: { cities: ['TAMPA'], new_license_days: 120 } });
    const done = await app.inject({
      method: 'POST',
      url: `/api/signals/worker/runs/${job.run_id}/complete`,
      headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done',
        rows_scanned: 100,
        tenant_id: TENANT_A,
        candidates: [{
          type: 'sba_loan',
          external_id: 'sba:7(a):0026378:2026-12-15:450000',
          business_name: 'BAY AREA BUILDERS LLC',
          address_line1: '1 MAIN ST',
          city: 'TAMPA',
          state: 'FL',
          zip: '33602',
          event_date: '2026-12-15',
          loan_amount: 450000,
          loan_program: '7(a)',
          lender_name: 'Example Bank',
          naics_code: '236115',
          source_url: 'https://data.sba.gov/7a.csv',
          evidence_text: 'SBA 7(a) loan of $450,000 approved 2026-12-15. Borrower: BAY AREA BUILDERS LLC.',
          scores: { loan_protection: 80, buy_sell: 60 },
        }],
      },
    });
    expect(done.statusCode, JSON.stringify(done.json())).toBe(200);
    expect(done.json()).toMatchObject({ signals_new: 1, businesses_created: 0 });
    const overview = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: ownerCookie } });
    const event = overview.json().events[0];
    expect(event).toMatchObject({
      source_key: 'sba_7a_504_loans',
      type: 'sba_loan',
      business_name: 'BAY AREA BUILDERS LLC',
      score: 80,
      scores: { loan_protection: 80, buy_sell: 60 },
      details: { loan_amount: 450000, loan_program: '7(a)', lender_name: 'Example Bank' },
    });
  });

  it('adds job board and GDELT news sources, requires their filters, and stores job and news signals', async () => {
    const jobSource = await addSource('public_job_boards');
    expect(jobSource).toMatchObject({
      key: 'public_job_boards',
      kind: 'jobs',
      enabled: false,
      config: { new_license_days: 30, include_long_tenure: false, job_boards: [] },
    });
    const jobNoBoards = await app.inject({
      method: 'PATCH', url: '/api/signals/sources/public_job_boards', headers: { cookie: ownerCookie }, payload: { enabled: true },
    });
    expect(jobNoBoards.statusCode).toBe(422);
    expect(jobNoBoards.json().error).toBe('signal_filter_required');
    const jobOn = await app.inject({
      method: 'PATCH', url: '/api/signals/sources/public_job_boards', headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { job_boards: ['greenhouse:acme|Acme Builders'] } },
    });
    expect(jobOn.statusCode, JSON.stringify(jobOn.json())).toBe(200);
    expect(jobOn.json().source.config.job_boards).toEqual(['greenhouse:acme|Acme Builders']);

    const claimJob = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { tenant_id: TENANT_A },
    });
    const job = claimJob.json().job;
    expect(job).toMatchObject({ source_key: 'public_job_boards', config: { job_boards: ['greenhouse:acme|Acme Builders'] } });
    const jobDone = await app.inject({
      method: 'POST', url: `/api/signals/worker/runs/${job.run_id}/complete`, headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done', rows_scanned: 10, tenant_id: TENANT_A,
        candidates: [{
          type: 'job_post', external_id: 'job:abc', business_name: 'Acme Builders',
          city: 'Tampa', state: 'FL', event_date: '2026-12-20', job_title: 'Director of Operations',
          source_url: 'https://example.test/job/1',
          evidence_text: 'Greenhouse public job board lists "Director of Operations" at Acme Builders.',
          scores: { key_person: 75, buy_sell: 35 },
        }],
      },
    });
    expect(jobDone.statusCode, JSON.stringify(jobDone.json())).toBe(200);
    expect(jobDone.json()).toMatchObject({ signals_new: 1 });

    const newsSource = await addSource('gdelt_business_news');
    expect(newsSource).toMatchObject({
      key: 'gdelt_business_news',
      kind: 'news',
      enabled: false,
      config: { new_license_days: 14, include_long_tenure: false },
    });
    const newsNoCity = await app.inject({
      method: 'PATCH', url: '/api/signals/sources/gdelt_business_news', headers: { cookie: ownerCookie }, payload: { enabled: true },
    });
    expect(newsNoCity.statusCode).toBe(422);
    expect(newsNoCity.json().error).toBe('signal_filter_required');
    const newsTooLong = await app.inject({
      method: 'PATCH', url: '/api/signals/sources/gdelt_business_news', headers: { cookie: ownerCookie },
      payload: { config: { cities: ['TAMPA'], new_license_days: 30 } },
    });
    expect(newsTooLong.statusCode).toBe(422);
    expect(newsTooLong.json().error).toBe('validation_error');
    const newsOn = await app.inject({
      method: 'PATCH', url: '/api/signals/sources/gdelt_business_news', headers: { cookie: ownerCookie },
      payload: { enabled: true, config: { cities: ['TAMPA'] } },
    });
    expect(newsOn.statusCode, JSON.stringify(newsOn.json())).toBe(200);

    const claimNews = await app.inject({
      method: 'POST', url: '/api/signals/worker/claim', headers: { 'x-signal-token': SIGNAL_TOKEN }, payload: { tenant_id: TENANT_A },
    });
    const newsJob = claimNews.json().job;
    expect(newsJob.source_key).toBe('gdelt_business_news');
    const newsDone = await app.inject({
      method: 'POST', url: `/api/signals/worker/runs/${newsJob.run_id}/complete`, headers: { 'x-signal-token': SIGNAL_TOKEN },
      payload: {
        status: 'done', rows_scanned: 5, tenant_id: TENANT_A,
        candidates: [{
          type: 'news_event', external_id: 'news:abc', business_name: 'Beta Roofing', city: 'Tampa',
          event_date: '2026-12-29', news_kind: 'merger_acquisition',
          source_url: 'https://news.test/beta-deal',
          evidence_text: 'News headline: "Beta Roofing acquires Gamma Solar" (news.test, 2026-12-29).',
          scores: { buy_sell: 70, key_person: 45 },
        }],
      },
    });
    expect(newsDone.statusCode, JSON.stringify(newsDone.json())).toBe(200);
    expect(newsDone.json()).toMatchObject({ signals_new: 1 });

    const overview = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie: ownerCookie } });
    const events = overview.json().events;
    expect(events.find((e: { type: string }) => e.type === 'job_post')).toMatchObject({
      source_key: 'public_job_boards', business_name: 'Acme Builders', score: 75,
      details: { job_title: 'Director of Operations' },
    });
    expect(events.find((e: { type: string }) => e.type === 'news_event')).toMatchObject({
      source_key: 'gdelt_business_news', business_name: 'Beta Roofing', score: 70,
      details: { news_kind: 'merger_acquisition' },
    });
  });
});
