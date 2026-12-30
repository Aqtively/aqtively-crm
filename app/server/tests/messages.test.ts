import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';
const TOKEN = 'message_test_token_1234567890';

let app: FastifyInstance;
let cookie = '';
const uuid = () => crypto.randomUUID();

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
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'referral', 'Referral', 'referral')`,
    [uuid(), TENANT_A],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
}

async function personOf(leadId: string): Promise<string> {
  const res = await db.query('select person_id from leads where id = $1', [leadId]);
  return res.rows[0].person_id as string;
}

async function grantConsent(personId: string, channel: 'sms' | 'call', status: 'granted' | 'revoked' = 'granted') {
  await db.query(
    `INSERT INTO consent_records (id, tenant_id, person_id, channel, purpose, status, consent_text, granted_at, revoked_at)
     VALUES ($1, $2, $3, $4, 'marketing', $5, 'I agree to be contacted about coverage.', '2099-01-01T00:00:00.000Z', $6)`,
    [uuid(), TENANT_A, personId, channel, status, status === 'revoked' ? '2099-01-02T00:00:00.000Z' : null],
  );
}

async function detail(leadId: string) {
  return (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  cookie = await login();
  process.env.MESSAGE_WORKER_TOKEN = TOKEN;
});

afterEach(() => {
  delete process.env.MESSAGE_WORKER_TOKEN;
});

describe('stage and next step editing', () => {
  it('moves a lead to a new stage, logs the change, and edits or clears the next step', async () => {
    const leadId = await createLead({ first_name: 'Ana', last_name: 'Ruiz', phone: '+18135550181' });

    const moved = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie },
      payload: { status: 'contacted', next_step_label: 'Call back Friday', next_step_at: '2027-01-05T15:00:00.000Z' },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ status: 'contacted', next_step_label: 'Call back Friday', next_step_at: '2027-01-05T15:00:00.000Z' });

    const after = await detail(leadId);
    expect(after.lead).toMatchObject({ status: 'contacted', next_step_label: 'Call back Friday' });
    const stageEvent = after.activities.find((a: { type: string }) => a.type === 'stage_change');
    expect(stageEvent).toBeTruthy();
    expect(stageEvent.body).toContain('new');
    expect(stageEvent.body).toContain('contacted');

    const cleared = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie },
      payload: { next_step_label: null, next_step_at: null },
    });
    expect(cleared.statusCode).toBe(200);
    const clearedDetail = await detail(leadId);
    expect(clearedDetail.lead.status).toBe('contacted');
    expect(clearedDetail.lead.next_step_label).toBeNull();
    expect(clearedDetail.lead.next_step_at).toBeNull();
    // Same stage again does not add a second stage_change row.
    expect(clearedDetail.activities.filter((a: { type: string }) => a.type === 'stage_change')).toHaveLength(1);

    const badStatus = await app.inject({ method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie }, payload: { status: 'not_a_stage' } });
    expect(badStatus.statusCode).toBe(422);
    const badId = await app.inject({ method: 'PATCH', url: '/api/leads/nope', headers: { cookie }, payload: { status: 'contacted' } });
    expect(badId.statusCode).toBe(404);
  });
});

describe('referrals', () => {
  it('adds one referral at a time, links it to the referrer, and shows who referred it', async () => {
    const referrerId = await createLead({ first_name: 'Maria', last_name: 'Lopez', phone: '+18135550182', email: 'maria@example.com' });

    const res = await app.inject({
      method: 'POST', url: `/api/leads/${referrerId}/referrals`, headers: { cookie },
      payload: { first_name: 'Jane', last_name: 'Doe', phone: '+18135550183', notes: 'Neighbor, best after 5 pm', consent: true },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
    const referral = res.json().referral;
    expect(referral).toMatchObject({ name: 'Jane Doe', referred_by_lead_id: referrerId, referred_by_name: 'Maria Lopez' });

    const jane = await detail(referral.lead_id);
    expect(jane.lead).toMatchObject({ first_name: 'Jane', last_name: 'Doe', referred_by_lead_id: referrerId, source_key: 'referral' });
    expect(jane.referred_by).toMatchObject({ lead_id: referrerId, first_name: 'Maria', last_name: 'Lopez' });
    expect(jane.referrals).toEqual([]);
    expect(jane.consents.map((c: { channel: string; status: string }) => `${c.channel}:${c.status}`).sort()).toEqual(['call:granted', 'sms:granted']);
    expect(jane.activities.some((a: { type: string; body: string }) => a.type === 'note' && a.body === 'Referred by Maria Lopez.')).toBe(true);
    expect(jane.activities.some((a: { type: string; body: string }) => a.type === 'note' && a.body === 'Neighbor, best after 5 pm')).toBe(true);

    const maria = await detail(referrerId);
    expect(maria.referred_by).toBeNull();
    expect(maria.referrals).toHaveLength(1);
    expect(maria.referrals[0]).toMatchObject({ lead_id: referral.lead_id, first_name: 'Jane', last_name: 'Doe', phone_e164: '+18135550183' });
    expect(maria.activities.some((a: { type: string; body: string }) => a.type === 'system' && a.body === 'Referral added: Jane Doe')).toBe(true);

    const list = (await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } })).json().leads as { id: string; referred_by_name: string | null }[];
    expect(list.find((l) => l.id === referral.lead_id)?.referred_by_name).toBe('Maria Lopez');

    // The same phone or email cannot become a second lead.
    const dup = await app.inject({
      method: 'POST', url: `/api/leads/${referrerId}/referrals`, headers: { cookie },
      payload: { first_name: 'Jane', last_name: 'Doe', phone: '+18135550183' },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('already_a_lead');

    // A referral without the consent box has no consent record.
    const noConsent = await app.inject({
      method: 'POST', url: `/api/leads/${referrerId}/referrals`, headers: { cookie },
      payload: { first_name: 'Tom', last_name: 'Ray', email: 'tom@example.com' },
    });
    expect(noConsent.statusCode).toBe(201);
    expect((await detail(noConsent.json().referral.lead_id)).consents).toEqual([]);

    const missing = await app.inject({
      method: 'POST', url: `/api/leads/${referrerId}/referrals`, headers: { cookie }, payload: { first_name: 'No', last_name: 'Contact' },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error).toBe('contact_required');
    const badPhone = await app.inject({
      method: 'POST', url: `/api/leads/${referrerId}/referrals`, headers: { cookie },
      payload: { first_name: 'Bad', last_name: 'Phone', phone: '123' },
    });
    expect(badPhone.statusCode).toBe(422);
    expect(badPhone.json().error).toBe('invalid_phone');
  });
});

describe('texts (SMS) and voice drops', () => {
  it('queues a text only for leads with SMS consent and no DNC, then claims and completes it', async () => {
    const okId = await createLead({ first_name: 'Ok', last_name: 'Text', phone: '+18135550184' });
    const noConsentId = await createLead({ first_name: 'No', last_name: 'Consent', phone: '+18135550185' });
    const dncId = await createLead({ first_name: 'On', last_name: 'Dnc', phone: '+18135550186', dnc: true });
    const noPhoneId = await createLead({ first_name: 'No', last_name: 'Phone', email: 'nophone@example.com' });
    await grantConsent(await personOf(okId), 'sms');
    await grantConsent(await personOf(dncId), 'sms');
    // A call consent alone is not enough for a text.
    await grantConsent(await personOf(noConsentId), 'call');

    const queued = await app.inject({
      method: 'POST', url: '/api/messages/campaigns', headers: { cookie },
      payload: { channel: 'sms', body: 'Hi Ok, this is Walter. Are you free to talk today?', lead_ids: [okId, noConsentId, dncId, noPhoneId] },
    });
    expect(queued.statusCode, JSON.stringify(queued.json())).toBe(201);
    const body = queued.json();
    expect(body.queued).toEqual([{ job_id: expect.any(String), lead_id: okId }]);
    const reasons = Object.fromEntries(body.skipped.map((s: { lead_id: string; reason: string }) => [s.lead_id, s.reason]));
    expect(reasons).toEqual({ [noConsentId]: 'no_consent', [dncId]: 'dnc', [noPhoneId]: 'no_phone' });

    // The same lead cannot sit in the text queue twice.
    const again = await app.inject({
      method: 'POST', url: '/api/messages/campaigns', headers: { cookie },
      payload: { channel: 'sms', body: 'Second try', lead_ids: [okId] },
    });
    expect(again.json().queued).toEqual([]);
    expect(again.json().skipped[0]).toMatchObject({ lead_id: okId, reason: 'already_queued' });

    // Worker gate.
    const noToken = await app.inject({ method: 'POST', url: '/api/messages/worker/claim', payload: {} });
    expect(noToken.statusCode).toBe(401);
    const wrongToken = await app.inject({ method: 'POST', url: '/api/messages/worker/claim', headers: { 'x-message-token': 'nope' }, payload: {} });
    expect(wrongToken.statusCode).toBe(401);

    const claim = await app.inject({ method: 'POST', url: '/api/messages/worker/claim', headers: { 'x-message-token': TOKEN }, payload: { worker_id: 'w1' } });
    expect(claim.statusCode).toBe(200);
    const job = claim.json().job;
    expect(job).toMatchObject({ channel: 'sms', to_phone: '+18135550184', lead_name: 'Ok Text' });
    expect(job.body).toContain('Are you free to talk today?');

    const empty = await app.inject({ method: 'POST', url: '/api/messages/worker/claim', headers: { 'x-message-token': TOKEN }, payload: {} });
    expect(empty.json().job).toBeNull();

    const done = await app.inject({
      method: 'POST', url: `/api/messages/worker/jobs/${job.id}/complete`, headers: { 'x-message-token': TOKEN },
      payload: { ok: true, provider_id: 'SM123' },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'sent', duplicate: false });
    const repeat = await app.inject({
      method: 'POST', url: `/api/messages/worker/jobs/${job.id}/complete`, headers: { 'x-message-token': TOKEN }, payload: { ok: true },
    });
    expect(repeat.json()).toMatchObject({ status: 'sent', duplicate: true });

    const okDetail = await detail(okId);
    const smsActivity = okDetail.activities.find((a: { type: string }) => a.type === 'sms');
    expect(smsActivity.body).toContain('Text sent:');
    expect(smsActivity.body).toContain('Are you free to talk today?');

    const status = (await app.inject({ method: 'GET', url: '/api/messages/status', headers: { cookie } })).json();
    expect(status).toMatchObject({ configured: true, counts: { sent: 1 } });
    expect(status.campaigns[0]).toMatchObject({ channel: 'sms', status: 'done', total: 1, pending: 0 });

    // Without MESSAGE_WORKER_TOKEN the worker routes say so.
    delete process.env.MESSAGE_WORKER_TOKEN;
    const off = await app.inject({ method: 'POST', url: '/api/messages/worker/claim', headers: { 'x-message-token': TOKEN }, payload: {} });
    expect(off.statusCode).toBe(503);
    expect(off.json().error).toBe('messages_not_configured');
  });

  it('requires call consent for voice drops, skips closed stages, and re-checks consent at claim time', async () => {
    const okId = await createLead({ first_name: 'Call', last_name: 'Me', phone: '+18135550187' });
    const closedId = await createLead({ first_name: 'Issued', last_name: 'Client', phone: '+18135550188' });
    const dncId = await createLead({ first_name: 'Dnc', last_name: 'Call', phone: '+18135550189', dnc: true });
    for (const id of [okId, closedId, dncId]) await grantConsent(await personOf(id), 'call');
    await app.inject({ method: 'PATCH', url: `/api/leads/${closedId}`, headers: { cookie }, payload: { status: 'issued' } });

    const tooLong = await app.inject({
      method: 'POST', url: '/api/messages/campaigns', headers: { cookie },
      payload: { channel: 'voice_drop', body: 'x'.repeat(1001), lead_ids: [okId] },
    });
    expect(tooLong.statusCode).toBe(422);
    expect(tooLong.json().error).toBe('body_too_long');

    const queued = await app.inject({
      method: 'POST', url: '/api/messages/campaigns', headers: { cookie },
      payload: { channel: 'voice_drop', body: 'Hi, this is Walter with a quick update about your coverage options.', lead_ids: [okId, closedId, dncId] },
    });
    expect(queued.statusCode).toBe(201);
    expect(queued.json().queued.map((q: { lead_id: string }) => q.lead_id)).toEqual([okId]);
    const reasons = Object.fromEntries(queued.json().skipped.map((s: { lead_id: string; reason: string }) => [s.lead_id, s.reason]));
    expect(reasons).toEqual({ [closedId]: 'closed', [dncId]: 'dnc' });

    // Consent is revoked after queueing: the worker must not get the job.
    await grantConsent(await personOf(okId), 'call', 'revoked');
    const claimRevoked = await app.inject({ method: 'POST', url: '/api/messages/worker/claim', headers: { 'x-message-token': TOKEN }, payload: {} });
    expect(claimRevoked.json().job).toBeNull();
    const canceled = await db.query("select status, error from message_jobs where lead_id = $1", [okId]);
    expect(canceled.rows[0].status).toBe('canceled');
    expect(canceled.rows[0].error).toContain('no_consent');

    // A new eligible lead gets claimed, and a provider failure is recorded on the lead.
    const secondId = await createLead({ first_name: 'Second', last_name: 'Try', phone: '+18135550190' });
    await grantConsent(await personOf(secondId), 'call');
    await app.inject({
      method: 'POST', url: '/api/messages/campaigns', headers: { cookie },
      payload: { channel: 'voice_drop', body: 'Quick update about your coverage.', lead_ids: [secondId] },
    });
    const claim = await app.inject({ method: 'POST', url: '/api/messages/worker/claim', headers: { 'x-message-token': TOKEN }, payload: {} });
    const job = claim.json().job;
    expect(job).toMatchObject({ channel: 'voice_drop', to_phone: '+18135550190' });
    const failed = await app.inject({
      method: 'POST', url: `/api/messages/worker/jobs/${job.id}/complete`, headers: { 'x-message-token': TOKEN },
      payload: { ok: false, error: 'Twilio call failed' },
    });
    expect(failed.json()).toMatchObject({ status: 'failed' });
    const secondDetail = await detail(secondId);
    const callActivity = secondDetail.activities.find((a: { type: string; body: string }) => a.type === 'call' && a.body.includes('Voice drop failed'));
    expect(callActivity.body).toContain('Twilio call failed');
  });
});
