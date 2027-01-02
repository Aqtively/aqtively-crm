import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { processDueSignalOutreach } from '../src/signalOutreach.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const PASSWORD = 'TestPass!123';
const EMAIL_TOKEN = 'email_worker_token_123456';
const ADDRESS = '100 Main Street, Tampa, FL 33602';

let app: FastifyInstance;
let cookie = '';
let savedEmailToken: string | undefined;
let seq = 0;
const uuid = () => crypto.randomUUID();

const STEPS = [
  { delay_days: 0, subject: 'Step {business_name}', body: 'Hello {person_name} at {business_name} in {city}, {state}. {from_name}' },
  { delay_days: 3, subject: 'Follow up {business_name}', body: 'Second note for {business_name}. {from_name}' },
  { delay_days: 7, subject: 'Last note {business_name}', body: 'Last note for {business_name}. {from_name}' },
];

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [uuid(), TENANT_A, OWNER_EMAIL, await hashPassword(PASSWORD)],
  );
  seq = 0;
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function createSignal(email: string | null = 'buyer@example.com'): Promise<{ id: string; email: string | null }> {
  seq += 1;
  const id = uuid();
  const details = email ? { email, phone: '+18135550101' } : { phone: '+18135550101' };
  await db.query(
    `INSERT INTO signal_events (id, tenant_id, source_key, type, business_name, person_name, city, state, source_url, details, score, dedupe_key)
     VALUES ($1, $2, 'fl_dbpr_construction', 'license_new', 'TAMPA BUILDERS LLC', 'Jane Doe', 'TAMPA', 'FL', 'https://example.gov/license.csv', $3, 70, $4)`,
    [id, TENANT_A, JSON.stringify(details), `test:${id}`],
  );
  return { id, email };
}

async function setupEmail() {
  const mb = await app.inject({
    method: 'POST', url: '/api/email/mailboxes', headers: { cookie },
    payload: { label: 'Agency Team', email_address: 'sender@agency.test', role: 'sender' },
  });
  expect(mb.statusCode, JSON.stringify(mb.json())).toBe(201);
  const mailboxId = mb.json().mailbox.id as string;
  const settings = await app.inject({
    method: 'PATCH', url: '/api/email/settings', headers: { cookie },
    payload: { physical_address: ADDRESS, from_name: 'Agency Team' },
  });
  expect(settings.statusCode, JSON.stringify(settings.json())).toBe(200);
  return mailboxId;
}

async function approve(eventId: string, mailboxId: string, overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST', url: `/api/signals/events/${eventId}/outreach`, headers: { cookie },
    payload: {
      mailbox_id: mailboxId,
      recipient_email: 'buyer@example.com',
      recipient_name: 'Jane Doe',
      steps: STEPS,
      ...overrides,
    },
  });
}

async function claim(worker = 'worker-1') {
  return app.inject({ method: 'POST', url: '/api/email/worker/claim', headers: { 'x-email-token': EMAIL_TOKEN }, payload: { worker_id: worker } });
}

async function complete(jobId: string, ok = true, error?: string) {
  return app.inject({
    method: 'POST', url: `/api/email/worker/jobs/${jobId}/complete`, headers: { 'x-email-token': EMAIL_TOKEN },
    payload: { ok, error },
  });
}

beforeAll(async () => {
  savedEmailToken = process.env.EMAIL_WORKER_TOKEN;
  process.env.EMAIL_WORKER_TOKEN = EMAIL_TOKEN;
  process.env.EMAIL_UNSUBSCRIBE_BASE_URL = 'https://crm.example.com';
  app = await buildApp();
});

afterAll(async () => {
  if (savedEmailToken === undefined) delete process.env.EMAIL_WORKER_TOKEN;
  else process.env.EMAIL_WORKER_TOKEN = savedEmailToken;
  await closeDb();
});

beforeEach(async () => {
  process.env.EMAIL_WORKER_TOKEN = EMAIL_TOKEN;
  await resetDb();
  cookie = await login();
});

describe('signal outreach sequences', () => {
  it('requires approval-safe email setup, queues step 1, and advances steps after sends', async () => {
    const signal = await createSignal('buyer@example.com');

    expect(
      (await app.inject({ method: 'POST', url: `/api/signals/events/${signal.id}/outreach`, payload: { mailbox_id: uuid(), recipient_email: 'buyer@example.com', steps: STEPS } })).statusCode,
    ).toBe(401);

    const mailboxId = await setupEmail();

    // Missing physical address -> blocked.
    await app.inject({ method: 'PATCH', url: '/api/email/settings', headers: { cookie }, payload: { physical_address: '' } });
    const noAddress = await approve(signal.id, mailboxId);
    expect(noAddress.statusCode).toBe(422);
    expect(noAddress.json().error).toBe('settings_required');
    await app.inject({ method: 'PATCH', url: '/api/email/settings', headers: { cookie }, payload: { physical_address: ADDRESS, from_name: 'Agency Team' } });

    // Invalid email and paused mailbox -> blocked.
    const badEmail = await approve(signal.id, mailboxId, { recipient_email: 'not-an-email' });
    expect(badEmail.statusCode).toBe(422);
    expect(badEmail.json().error).toBe('invalid_email');
    await app.inject({ method: 'PATCH', url: `/api/email/mailboxes/${mailboxId}`, headers: { cookie }, payload: { paused: true } });
    const paused = await approve(signal.id, mailboxId);
    expect(paused.statusCode).toBe(409);
    expect(paused.json().error).toBe('mailbox_paused');
    await app.inject({ method: 'PATCH', url: `/api/email/mailboxes/${mailboxId}`, headers: { cookie }, payload: { paused: false } });

    const ok = await approve(signal.id, mailboxId);
    expect(ok.statusCode, JSON.stringify(ok.json())).toBe(201);
    const outreach = ok.json().outreach;
    expect(outreach).toMatchObject({ status: 'active', current_step: 1, total_steps: 3, recipient_email: 'buyer@example.com' });
    expect(outreach.steps.map((s: { status: string }) => s.status)).toEqual(['queued', 'pending', 'pending']);

    // One active sequence per event and per recipient email.
    const duplicate = await approve(signal.id, mailboxId);
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toBe('outreach_exists');
    const secondSignal = await createSignal('buyer@example.com');
    const sameEmail = await approve(secondSignal.id, mailboxId);
    expect(sameEmail.statusCode).toBe(409);
    expect(sameEmail.json().error).toBe('outreach_exists');

    const jobs = await db.query("select id, subject, body, recipient_email, recipient_name from email_jobs where tenant_id = $1 and kind = 'blast'", [TENANT_A]);
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]).toMatchObject({
      subject: 'Step TAMPA BUILDERS LLC',
      recipient_email: 'buyer@example.com',
      recipient_name: 'Jane Doe',
    });
    expect(jobs.rows[0].body).toContain('Jane Doe at TAMPA BUILDERS LLC in TAMPA, FL.');
    expect(jobs.rows[0].body).toContain('Agency Team');

    const overview = await app.inject({ method: 'GET', url: '/api/signals/overview', headers: { cookie } });
    const ev = overview.json().events.find((e: { id: string }) => e.id === signal.id);
    expect(ev.outreach).toMatchObject({ id: outreach.id, status: 'active', current_step: 1, total_steps: 3, next_run_at: null });

    // Claim and send step 1. The worker sends with CAN-SPAM headers and footer.
    const firstClaim = await claim();
    const firstJob = firstClaim.json().job;
    expect(firstJob).toMatchObject({ kind: 'blast', to: 'buyer@example.com', subject: 'Step TAMPA BUILDERS LLC' });
    expect(firstJob.headers['List-Unsubscribe']).toContain('https://crm.example.com/api/email/unsubscribe/');
    expect(firstJob.body).toContain(ADDRESS);
    expect(firstJob.body).toContain('Unsubscribe:');
    expect((await complete(firstJob.id)).statusCode).toBe(200);

    const afterFirst = await db.query('select status, current_step, next_run_at from signal_outreach where id = $1', [outreach.id]);
    expect(afterFirst.rows[0].status).toBe('active');
    expect(afterFirst.rows[0].current_step).toBe(1);
    expect(Date.parse(String(afterFirst.rows[0].next_run_at))).toBeGreaterThan(Date.now() + 2 * 86_400_000);

    // Not due yet: no step 2 job.
    const early = await processDueSignalOutreach(db, TENANT_A, new Date(Date.now() + 1000));
    expect(early.queued).toBe(0);
    expect((await claim()).json().job).toBeNull();

    // After the 3-day delay, the email worker claim path queues step 2.
    const due1 = await processDueSignalOutreach(db, TENANT_A, new Date(Date.now() + 4 * 86_400_000));
    expect(due1.queued).toBe(1);
    const secondJob = (await claim()).json().job;
    expect(secondJob.subject).toBe('Follow up TAMPA BUILDERS LLC');
    expect((await complete(secondJob.id)).statusCode).toBe(200);

    const due2 = await processDueSignalOutreach(db, TENANT_A, new Date(Date.now() + 9 * 86_400_000));
    expect(due2.queued).toBe(1);
    const thirdJob = (await claim()).json().job;
    expect(thirdJob.subject).toBe('Last note TAMPA BUILDERS LLC');
    expect((await complete(thirdJob.id)).statusCode).toBe(200);

    const done = await db.query('select status, current_step, next_run_at from signal_outreach where id = $1', [outreach.id]);
    expect(done.rows[0]).toMatchObject({ status: 'done', next_run_at: null });
    const stepRows = await db.query('select step_no, status, sent_at from signal_outreach_steps where outreach_id = $1 order by step_no', [outreach.id]);
    expect(stepRows.rows.map((r) => r.status)).toEqual(['sent', 'sent', 'sent']);
    expect(stepRows.rows.every((r) => Boolean(r.sent_at))).toBe(true);
  });

  it('allows a manual recipient email on a signal with no email and cancels cleanly', async () => {
    const mailboxId = await setupEmail();
    const signal = await createSignal(null);
    const ok = await approve(signal.id, mailboxId, { recipient_email: 'manual@example.com', recipient_name: '' });
    expect(ok.statusCode, JSON.stringify(ok.json())).toBe(201);
    expect(ok.json().outreach).toMatchObject({ recipient_email: 'manual@example.com', recipient_name: 'Jane Doe', status: 'active' });

    const outreachId = ok.json().outreach.id as string;
    const canceled = await app.inject({ method: 'POST', url: `/api/signals/outreach/${outreachId}/cancel`, headers: { cookie }, payload: {} });
    expect(canceled.statusCode, JSON.stringify(canceled.json())).toBe(200);
    expect(canceled.json().outreach).toMatchObject({ status: 'canceled', next_run_at: null });
    expect(canceled.json().outreach.steps.map((s: { status: string }) => s.status)).toEqual(['canceled', 'canceled', 'canceled']);
    const jobs = await db.query("select status, error from email_jobs where tenant_id = $1 and kind = 'blast'", [TENANT_A]);
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]).toMatchObject({ status: 'canceled', error: 'Outreach sequence canceled' });

    // Cancel is idempotent and needs login.
    expect((await app.inject({ method: 'POST', url: `/api/signals/outreach/${outreachId}/cancel`, headers: { cookie }, payload: {} })).json().outreach.status).toBe('canceled');
    expect((await app.inject({ method: 'POST', url: `/api/signals/outreach/${outreachId}/cancel`, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/signals/outreach/${uuid()}/cancel`, headers: { cookie }, payload: {} })).statusCode).toBe(404);

    // A canceled sequence can be replaced with a new approved one for the same signal.
    const again = await approve(signal.id, mailboxId, { recipient_email: 'manual@example.com' });
    expect(again.statusCode, JSON.stringify(again.json())).toBe(201);
    expect(again.json().outreach.status).toBe('active');
  });

  it('blocks suppressed recipients and stops announcements sequences on unsubscribe and bounce', async () => {
    const mailboxId = await setupEmail();
    const suppressed = await createSignal('blocked@example.com');
    await db.query(
      "insert into suppression_list (id, tenant_id, kind, value_normalized, reason) values ($1, $2, 'email', 'blocked@example.com', 'unsubscribe')",
      [uuid(), TENANT_A],
    );
    const blocked = await approve(suppressed.id, mailboxId, { recipient_email: 'blocked@example.com' });
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().error).toBe('suppressed');

    // Unsubscribe link cancels the active sequence and its queued job.
    const first = await createSignal('unsub@example.com');
    const firstOk = await approve(first.id, mailboxId, { recipient_email: 'unsub@example.com' });
    expect(firstOk.statusCode).toBe(201);
    const firstOutreach = firstOk.json().outreach.id as string;
    const jobRes = await db.query("select token from email_jobs where tenant_id = $1 and recipient_email = 'unsub@example.com'", [TENANT_A]);
    const unsub = await app.inject({ method: 'POST', url: `/api/email/unsubscribe/${jobRes.rows[0].token}`, payload: {} });
    expect(unsub.statusCode, JSON.stringify(unsub.json())).toBe(200);
    const firstRow = await db.query('select status from signal_outreach where id = $1', [firstOutreach]);
    expect(firstRow.rows[0].status).toBe('canceled');
    const firstSteps = await db.query('select status from signal_outreach_steps where outreach_id = $1', [firstOutreach]);
    expect(firstSteps.rows.every((s) => s.status === 'canceled')).toBe(true);
    const firstJobs = await db.query("select status from email_jobs where tenant_id = $1 and recipient_email = 'unsub@example.com'", [TENANT_A]);
    expect(firstJobs.rows[0].status).toBe('canceled');

    // Bounce event stops the sequence and cancels the queued job.
    const second = await createSignal('bounce@example.com');
    const secondOk = await approve(second.id, mailboxId, { recipient_email: 'bounce@example.com' });
    expect(secondOk.statusCode).toBe(201);
    const secondOutreach = secondOk.json().outreach.id as string;
    const bounce = await app.inject({
      method: 'POST', url: '/api/email/events', headers: { 'x-email-token': EMAIL_TOKEN },
      payload: { email: 'bounce@example.com', type: 'bounce' },
    });
    expect(bounce.statusCode, JSON.stringify(bounce.json())).toBe(200);
    const secondRow = await db.query('select status from signal_outreach where id = $1', [secondOutreach]);
    expect(secondRow.rows[0].status).toBe('canceled');
    const secondJob = await db.query("select status from email_jobs where tenant_id = $1 and recipient_email = 'bounce@example.com'", [TENANT_A]);
    expect(secondJob.rows[0].status).toBe('canceled');
  });

  it('stops an active sequence on reply without suppressing the address', async () => {
    const mailboxId = await setupEmail();
    const signal = await createSignal('reply@example.com');
    const ok = await approve(signal.id, mailboxId, { recipient_email: 'reply@example.com' });
    expect(ok.statusCode, JSON.stringify(ok.json())).toBe(201);
    const outreachId = ok.json().outreach.id as string;

    const reply = await app.inject({
      method: 'POST', url: '/api/email/events', headers: { 'x-email-token': EMAIL_TOKEN },
      payload: { email: 'reply@example.com', type: 'reply', detail: 'Interested, call me' },
    });
    expect(reply.statusCode, JSON.stringify(reply.json())).toBe(200);
    expect(reply.json()).toMatchObject({ ok: true, email: 'reply@example.com', reason: 'reply' });

    const row = await db.query('select status from signal_outreach where id = $1', [outreachId]);
    expect(row.rows[0].status).toBe('canceled');
    const steps = await db.query('select status from signal_outreach_steps where outreach_id = $1', [outreachId]);
    expect(steps.rows.every((s) => s.status === 'canceled')).toBe(true);
    const jobs = await db.query("select status from email_jobs where tenant_id = $1 and recipient_email = 'reply@example.com'", [TENANT_A]);
    expect(jobs.rows[0].status).toBe('canceled');
    const sup = await db.query("select 1 from suppression_list where tenant_id = $1 and kind = 'email' and value_normalized = 'reply@example.com'", [TENANT_A]);
    expect(sup.rows).toHaveLength(0);
  });
});
