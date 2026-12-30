import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';
const VOICE_TOKEN = 'voice_test_token_123456';

let app: FastifyInstance;
let cookie = '';
let phoneCounter = 0;

const uuid = () => crypto.randomUUID();

function setEnv() {
  process.env.VOICE_WEBHOOK_TOKEN = VOICE_TOKEN;
  process.env.VOICE_MAX_CONCURRENT = '2';
  process.env.VOICE_MAX_ATTEMPTS = '3';
  process.env.VOICE_CALLING_HOURS = '00:00-23:59';
  process.env.VOICE_TIMEZONE = 'America/New_York';
  process.env.VOICE_CLAIM_TIMEOUT_MINUTES = '10';
}

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [uuid(), TENANT_A, OWNER_EMAIL, await hashPassword(OWNER_PASSWORD)],
  );
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [uuid(), TENANT_A],
  );
  phoneCounter = 0;
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

async function addLead(
  opts: { consent?: boolean; dnc?: boolean; status?: string; suppressed?: boolean; phone?: string | null; score?: number; name?: [string, string] } = {},
): Promise<{ leadId: string; personId: string; phone: string | null }> {
  const source = await db.query("select id from lead_sources where tenant_id = $1 and source_key = 'website_main'", [TENANT_A]);
  const personId = uuid();
  const leadId = uuid();
  phoneCounter += 1;
  const phone = opts.phone === undefined ? `+1813555${String(phoneCounter).padStart(4, '0')}` : opts.phone;
  const [first, last] = opts.name ?? ['Maria', 'Lopez'];
  await db.query(
    `INSERT INTO persons (id, tenant_id, first_name, last_name, phone_e164, phone_normalized, email, email_normalized)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $6)`,
    [personId, TENANT_A, first, last, phone, `${personId}@example.com`],
  );
  if (phone) {
    await db.query(
      `INSERT INTO person_identities (id, tenant_id, person_id, kind, value_normalized, source)
       VALUES ($1, $2, $3, 'phone', $4, 'manual')`,
      [uuid(), TENANT_A, personId, phone],
    );
  }
  await db.query(
    `INSERT INTO leads (id, tenant_id, person_id, lead_source_id, score, status, do_not_contact, product_interest)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'final_expense')`,
    [leadId, TENANT_A, personId, source.rows[0].id, opts.score ?? 70, opts.status ?? 'new', opts.dnc ? 1 : 0],
  );
  if (opts.consent !== false) {
    await db.query(
      `INSERT INTO consent_records (id, tenant_id, person_id, lead_id, channel, purpose, status, consent_text)
       VALUES ($1, $2, $3, $4, 'call', 'marketing', 'granted', 'I agree to receive calls about life insurance.')`,
      [uuid(), TENANT_A, personId, leadId],
    );
  }
  if (opts.suppressed && phone) {
    await db.query(
      `INSERT INTO suppression_list (id, tenant_id, kind, value_normalized, reason) VALUES ($1, $2, 'phone', $3, 'opt_out')`,
      [uuid(), TENANT_A, phone],
    );
  }
  return { leadId, personId, phone };
}

async function queue(leadIds: string[]) {
  return app.inject({ method: 'POST', url: '/api/dialer/queue', headers: { cookie }, payload: { lead_ids: leadIds } });
}

async function claim(worker = 'test-agent') {
  return app.inject({ method: 'POST', url: '/api/dialer/claim', headers: { 'x-voice-token': VOICE_TOKEN }, payload: { worker_id: worker } });
}

async function resume() {
  const res = await app.inject({ method: 'POST', url: '/api/dialer/pause', headers: { cookie }, payload: { paused: false } });
  expect(res.statusCode).toBe(200);
}

beforeAll(async () => {
  setEnv();
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  vi.unstubAllGlobals();
  setEnv();
  await resetDb();
  cookie = await login();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('dialer queue', () => {
  it('needs login for the owner routes and the voice token for the agent routes', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/dialer/status' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/dialer/queue', payload: { auto: true } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/dialer/claim', payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/dialer/jobs/${uuid()}/complete`, payload: { result: 'done' } })).statusCode).toBe(401);

    delete process.env.VOICE_WEBHOOK_TOKEN;
    try {
      const off = await app.inject({ method: 'POST', url: '/api/dialer/claim', headers: { 'x-voice-token': VOICE_TOKEN }, payload: {} });
      expect(off.statusCode).toBe(503);
      expect(off.json().error).toBe('voice_not_configured');
    } finally {
      setEnv();
    }
  });

  it('queues eligible leads and skips ineligible ones with a reason', async () => {
    const good = await addLead({ consent: true });
    const noConsent = await addLead({ consent: false });
    const dnc = await addLead({ dnc: true });
    const suppressed = await addLead({ suppressed: true });
    const noPhone = await addLead({ phone: null });
    const closed = await addLead({ status: 'issued' });

    const res = await queue([good.leadId, noConsent.leadId, dnc.leadId, suppressed.leadId, noPhone.leadId, closed.leadId]);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.queued).toHaveLength(1);
    expect(body.queued[0].lead_id).toBe(good.leadId);
    const reasons = Object.fromEntries(body.skipped.map((s: { lead_id: string; reason: string }) => [s.lead_id, s.reason]));
    expect(reasons).toEqual({
      [noConsent.leadId]: 'no_consent',
      [dnc.leadId]: 'do_not_contact',
      [suppressed.leadId]: 'suppressed',
      [noPhone.leadId]: 'no_phone',
      [closed.leadId]: 'closed',
    });

    // The same lead is not queued twice while a job is active.
    const again = await queue([good.leadId]);
    expect(again.statusCode).toBe(201);
    expect(again.json().queued).toHaveLength(0);
    expect(again.json().skipped[0].reason).toBe('already_queued');
  });

  it('auto-queues the best eligible leads up to the limit', async () => {
    const low = await addLead({ score: 30 });
    const high = await addLead({ score: 95 });
    const mid = await addLead({ score: 60 });
    await addLead({ consent: false, score: 99 });
    const res = await app.inject({ method: 'POST', url: '/api/dialer/queue', headers: { cookie }, payload: { auto: true, limit: 2 } });
    expect(res.statusCode).toBe(201);
    expect(res.json().queued.map((q: { lead_id: string }) => q.lead_id)).toEqual([high.leadId, mid.leadId]);
    expect(res.json().queued.some((q: { lead_id: string }) => q.lead_id === low.leadId)).toBe(false);
  });

  it('cancels a queued job, but not a claimed one', async () => {
    const lead = await addLead();
    const queued = (await queue([lead.leadId])).json().queued[0];
    const cancel = await app.inject({ method: 'POST', url: `/api/dialer/jobs/${queued.job_id}/cancel`, headers: { cookie } });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().status).toBe('canceled');

    const lead2 = await addLead();
    const queued2 = (await queue([lead2.leadId])).json().queued[0];
    await resume();
    await claim();
    const cancelClaimed = await app.inject({ method: 'POST', url: `/api/dialer/jobs/${queued2.job_id}/cancel`, headers: { cookie } });
    expect(cancelClaimed.statusCode).toBe(409);
    expect(cancelClaimed.json().error).toBe('not_cancelable');
  });
});

describe('dialer claim and concurrency', () => {
  it('starts paused, then hands out at most max_concurrent jobs and frees a line when one completes', async () => {
    const leads = [await addLead(), await addLead(), await addLead()];
    await queue(leads.map((l) => l.leadId));

    const status0 = (await app.inject({ method: 'GET', url: '/api/dialer/status', headers: { cookie } })).json();
    expect(status0).toMatchObject({ configured: true, paused: true, max_concurrent: 2, queued: 3, active: 0 });
    expect(status0.calling_hours.open_now).toBe(true);

    const pausedClaim = await claim();
    expect(pausedClaim.statusCode).toBe(200);
    expect(pausedClaim.json()).toMatchObject({ job: null, reason: 'paused' });

    await resume();
    const first = await claim('worker-1');
    expect(first.json().job).toMatchObject({ lead_id: leads[0].leadId, phone_e164: leads[0].phone, name: 'Maria Lopez', attempt: 1, max_attempts: 3 });
    expect(first.json()).toMatchObject({ active: 1, max_concurrent: 2 });

    const second = await claim('worker-2');
    expect(second.json().job.lead_id).toBe(leads[1].leadId);
    expect(second.json().active).toBe(2);

    const third = await claim('worker-3');
    expect(third.json()).toMatchObject({ job: null, reason: 'max_concurrent', active: 2, max_concurrent: 2 });

    const jobId = first.json().job.id;
    const done = await app.inject({
      method: 'POST', url: `/api/dialer/jobs/${jobId}/complete`, headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { result: 'done', outcome: 'callback_requested' },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'done', outcome: 'callback_requested', duplicate: false });

    // Repeating the result is safe.
    const repeat = await app.inject({
      method: 'POST', url: `/api/dialer/jobs/${jobId}/complete`, headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { result: 'done', outcome: 'callback_requested' },
    });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json().duplicate).toBe(true);

    // A line is free again, so the third lead is claimed now.
    const fourth = await claim('worker-1');
    expect(fourth.json().job.lead_id).toBe(leads[2].leadId);
    expect(fourth.json().job.attempt).toBe(1);

    const status1 = (await app.inject({ method: 'GET', url: '/api/dialer/status', headers: { cookie } })).json();
    expect(status1).toMatchObject({ active: 2, queued: 0 });
    expect(status1.counts).toMatchObject({ queued: 0, claimed: 2, done: 1 });
    expect(status1.active_claims).toHaveLength(2);

    const jobs = (await app.inject({ method: 'GET', url: '/api/dialer/jobs', headers: { cookie } })).json().jobs;
    expect(jobs).toHaveLength(3);
    expect(jobs.find((j: { id: string }) => j.id === jobId)).toMatchObject({ status: 'done', outcome: 'callback_requested', first_name: 'Maria' });
  });

  it('re-checks consent when the agent claims and cancels a job whose consent was revoked', async () => {
    const lead = await addLead();
    const good = await addLead();
    await queue([lead.leadId, good.leadId]);
    await db.query(
      `INSERT INTO consent_records (id, tenant_id, person_id, lead_id, channel, purpose, status, consent_text, revoked_at)
       VALUES ($1, $2, $3, $4, 'call', 'marketing', 'revoked', 'Revoked by client.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      [uuid(), TENANT_A, lead.personId, lead.leadId],
    );
    await resume();
    const res = await claim();
    expect(res.json().job.lead_id).toBe(good.leadId);
    const canceled = await db.query("select status, error from dialer_jobs where lead_id = $1 order by created_at desc limit 1", [lead.leadId]);
    expect(canceled.rows[0].status).toBe('canceled');
    expect(canceled.rows[0].error).toContain('no_consent');
  });

  it('returns no job outside calling hours and returns a timed-out claim to the queue', async () => {
    const lead = await addLead();
    await queue([lead.leadId]);
    await resume();
    const first = await claim();
    expect(first.json().job).toBeTruthy();
    const jobId = first.json().job.id;

    // A claimed job with no result after the timeout goes back to the queue.
    await db.query("update dialer_jobs set claimed_at = '2020-01-01T00:00:00.000Z' where id = $1", [jobId]);
    const again = await claim();
    expect(again.json().job.id).toBe(jobId);
    expect(again.json().job.attempt).toBe(2);

    // Find a one-hour window that cannot contain the current New York hour.
    const hour = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date()),
    );
    const startHour = (hour + 6) % 22;
    process.env.VOICE_CALLING_HOURS = `${String(startHour).padStart(2, '0')}:00-${String(startHour + 1).padStart(2, '0')}:00`;
    try {
      const closed = await claim();
      expect(closed.json()).toMatchObject({ job: null, reason: 'outside_calling_hours' });
      expect(closed.json().calling_hours.timezone).toBe('America/New_York');
    } finally {
      setEnv();
    }
  });
});

describe('dialer retries', () => {
  it('requeues a no-answer job until max_attempts, then marks it done', async () => {
    const lead = await addLead();
    await queue([lead.leadId]);
    await resume();
    const jobId = (await claim()).json().job.id;

    const first = await app.inject({
      method: 'POST', url: `/api/dialer/jobs/${jobId}/complete`, headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { result: 'no_answer' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ status: 'queued', retrying: true, outcome: 'no_answer', call_status: 'no_answer' });

    const secondClaim = await claim();
    expect(secondClaim.json().job.id).toBe(jobId);
    expect(secondClaim.json().job.attempt).toBe(2);
    const second = await app.inject({
      method: 'POST', url: `/api/dialer/jobs/${jobId}/complete`, headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { result: 'no_answer' },
    });
    expect(second.json()).toMatchObject({ status: 'queued', retrying: true });

    const thirdClaim = await claim();
    expect(thirdClaim.json().job.attempt).toBe(3);
    const third = await app.inject({
      method: 'POST', url: `/api/dialer/jobs/${jobId}/complete`, headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { result: 'no_answer' },
    });
    expect(third.json()).toMatchObject({ status: 'done', retrying: false, outcome: 'no_answer' });

    const status = (await app.inject({ method: 'GET', url: '/api/dialer/status', headers: { cookie } })).json();
    expect(status).toMatchObject({ active: 0, queued: 0 });
    expect(status.counts.done).toBe(1);
  });
});

describe('dialer and voice events', () => {
  it('closes the dialer job and links the call when the agent sends the voice event with job_id', async () => {
    const lead = await addLead();
    await queue([lead.leadId]);
    await resume();
    const jobId = (await claim()).json().job.id;

    const res = await app.inject({
      method: 'POST', url: '/api/voice/events', headers: { 'x-voice-token': VOICE_TOKEN },
      payload: {
        external_id: 'dialer-call-1',
        job_id: jobId,
        direction: 'outbound',
        to_number: lead.phone,
        status: 'completed',
        outcome: 'appointment_set',
        started_at: '2026-12-30T16:00:00.000Z',
        ended_at: '2026-12-30T16:03:00.000Z',
        duration_seconds: 180,
        summary: 'Lead wants a final expense quote and booked Thursday.',
        transcript: [{ speaker: 'agent', text: 'Hello, this is an AI assistant from Aqtively.' }, { speaker: 'caller', text: 'Yes, please.' }],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().lead_id).toBe(lead.leadId);

    const job = await db.query('select status, outcome, call_status, voice_call_id, finished_at from dialer_jobs where id = $1', [jobId]);
    expect(job.rows[0]).toMatchObject({ status: 'done', outcome: 'appointment_set', call_status: 'completed', voice_call_id: res.json().call_id });
    expect(job.rows[0].finished_at).toBeTruthy();

    const voiceCall = await db.query('select lead_id, outcome from voice_calls where id = $1', [res.json().call_id]);
    expect(voiceCall.rows[0]).toMatchObject({ lead_id: lead.leadId, outcome: 'appointment_set' });

    const leadRow = await db.query('select status from leads where id = $1', [lead.leadId]);
    expect(leadRow.rows[0].status).toBe('appointment_scheduled');

    const status = (await app.inject({ method: 'GET', url: '/api/dialer/status', headers: { cookie } })).json();
    expect(status).toMatchObject({ active: 0, queued: 0 });
    expect(status.counts.done).toBe(1);
  });
});
