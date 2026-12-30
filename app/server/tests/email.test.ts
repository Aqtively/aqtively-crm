import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';
const EMAIL_TOKEN = 'email_worker_token_123456';
const ADDRESS = '100 Main Street, Tampa, FL 33602';

let app: FastifyInstance;
let cookie = '';
let phoneCounter = 0;
const uuid = () => crypto.randomUUID();

function setEnv() {
  process.env.EMAIL_WORKER_TOKEN = EMAIL_TOKEN;
  process.env.EMAIL_UNSUBSCRIBE_BASE_URL = 'https://crm.example.com';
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
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
  phoneCounter = 0;
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function addMailbox(payload: Record<string, unknown>) {
  const res = await app.inject({ method: 'POST', url: '/api/email/mailboxes', headers: { cookie }, payload });
  expect(res.statusCode).toBe(201);
  return res.json().mailbox as { id: string; email_address: string; role: string };
}

async function addLead(payload: { email?: string | null; first_name?: string; last_name?: string; dnc?: boolean } = {}): Promise<string> {
  phoneCounter += 1;
  const res = await app.inject({
    method: 'POST', url: '/api/leads', headers: { cookie },
    payload: {
      first_name: payload.first_name ?? 'Maria', last_name: payload.last_name ?? 'Lopez',
      phone: `+1813555${String(phoneCounter).padStart(4, '0')}`,
      email: payload.email === undefined ? `lead${phoneCounter}@example.com` : payload.email,
      dnc: payload.dnc,
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json().lead_id as string;
}

async function setSettings(payload: Record<string, unknown>) {
  return app.inject({ method: 'PATCH', url: '/api/email/settings', headers: { cookie }, payload });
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
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  setEnv();
  await resetDb();
  cookie = await login();
});

describe('email setup and mailboxes', () => {
  it('protects owner and worker routes and reports setup status without keys', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/email/overview' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/email/worker/claim', payload: {} })).statusCode).toBe(401);
    const wrong = await app.inject({ method: 'POST', url: '/api/email/worker/claim', headers: { 'x-email-token': 'nope' }, payload: {} });
    expect(wrong.statusCode).toBe(401);

    delete process.env.EMAIL_WORKER_TOKEN;
    try {
      const off = await app.inject({ method: 'POST', url: '/api/email/worker/claim', headers: { 'x-email-token': EMAIL_TOKEN }, payload: {} });
      expect(off.statusCode).toBe(503);
      expect(off.json().error).toBe('email_not_configured');
    } finally {
      setEnv();
    }

    const overview = (await app.inject({ method: 'GET', url: '/api/email/overview', headers: { cookie } })).json();
    expect(overview.configured).toBe(true);
    expect(JSON.stringify(overview)).not.toContain(EMAIL_TOKEN);
    expect(overview.settings.physical_address).toBeNull();
  });

  it('adds, updates, pauses and deletes mailboxes with validation', async () => {
    const sender = await addMailbox({ label: 'Walter', email_address: 'Walter@Aqtively.com', role: 'sender', ramp_start: 10, ramp_step: 2, ramp_max: 30 });
    expect(sender.email_address).toBe('walter@aqtively.com');
    const seed = await addMailbox({ label: 'Gmail seed', email_address: 'seed@gmail.com', role: 'seed' });

    const dup = await app.inject({ method: 'POST', url: '/api/email/mailboxes', headers: { cookie }, payload: { email_address: 'walter@aqtively.com', role: 'seed' } });
    expect(dup.statusCode).toBe(409);
    const bad = await app.inject({ method: 'POST', url: '/api/email/mailboxes', headers: { cookie }, payload: { email_address: 'not-an-email', role: 'seed' } });
    expect(bad.statusCode).toBe(422);

    const paused = await app.inject({ method: 'PATCH', url: `/api/email/mailboxes/${seed.id}`, headers: { cookie }, payload: { paused: true } });
    expect(paused.statusCode).toBe(200);
    expect(paused.json().mailbox.paused).toBe(true);

    const badRamp = await app.inject({ method: 'PATCH', url: `/api/email/mailboxes/${sender.id}`, headers: { cookie }, payload: { ramp_start: 50, ramp_max: 20 } });
    expect(badRamp.statusCode).toBe(422);

    const del = await app.inject({ method: 'DELETE', url: `/api/email/mailboxes/${seed.id}`, headers: { cookie } });
    expect(del.statusCode).toBe(200);
    const list = (await app.inject({ method: 'GET', url: '/api/email/mailboxes', headers: { cookie } })).json().mailboxes;
    expect(list).toHaveLength(1);
  });
});

describe('email warm-up', () => {
  it('ramps daily warm-up mail between your sender and seed inboxes and stops when paused', async () => {
    const sender = await addMailbox({ label: 'Walter', email_address: 'walter@aqtively.com', role: 'sender', ramp_start: 2, ramp_step: 1, ramp_max: 4 });
    const seed = await addMailbox({ label: 'Gmail seed', email_address: 'seed@gmail.com', role: 'seed' });
    await addLead(); // a lead must not receive warm-up mail

    // Warm-up is off until turned on.
    const off = await claim();
    expect(off.json().job).toBeNull();
    expect(off.json().reason).toBe('empty');

    const on = await setSettings({ warmup_enabled: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().warmup_enabled).toBe(true);

    // Day 1 target is 2 emails. Claim both and complete them.
    const first = (await claim()).json().job;
    expect(first).toMatchObject({ kind: 'warmup', from: 'walter@aqtively.com', to: seed.email_address });
    expect(first.headers).toEqual({});
    expect(first.body).not.toContain('http');
    const second = (await claim()).json().job;
    expect(second.id).not.toBe(first.id);
    expect((await claim()).json().job).toBeNull(); // target reached for today

    expect((await complete(first.id, true)).json().status).toBe('sent');
    expect((await complete(second.id, true)).json().status).toBe('sent');
    expect((await complete(first.id, true)).json().duplicate).toBe(true);

    const overview = (await app.inject({ method: 'GET', url: '/api/email/overview', headers: { cookie } })).json();
    const row = overview.progress.find((p: { mailbox_id: string }) => p.mailbox_id === sender.id);
    expect(row).toMatchObject({ day: 1, target_today: 2, sent_today: 2, queued_today: 0 });
    expect(overview.counts.warmup).toMatchObject({ sent: 2 });

    // Move day 1 back 1 day: target becomes 3, so one more warm-up mail is generated.
    await db.query("update email_mailboxes set warmup_started_at = $2 where id = $1", [sender.id, new Date(Date.now() - 86_400_000).toISOString()]);
    const third = (await claim()).json().job;
    expect(third.kind).toBe('warmup');
    expect((await claim()).json().job).toBeNull();

    // Paused mailbox gets no more warm-up mail.
    await db.query('update email_mailboxes set paused = 1 where id = $1', [sender.id]);
    await db.query("update email_mailboxes set warmup_started_at = $2 where id = $1", [sender.id, new Date(Date.now() - 3 * 86_400_000).toISOString()]);
    expect((await claim()).json().job).toBeNull();
  });

  it('does not generate warm-up mail without a seed mailbox', async () => {
    await addMailbox({ label: 'Walter', email_address: 'walter@aqtively.com', role: 'sender', ramp_start: 2 });
    await setSettings({ warmup_enabled: true });
    expect((await claim()).json().job).toBeNull();
  });
});

describe('email blasts', () => {
  async function setupSender() {
    const sender = await addMailbox({ label: 'Walter', email_address: 'walter@aqtively.com', role: 'sender' });
    await setSettings({ from_name: 'Walter from Aqtively', physical_address: ADDRESS, footer_text: 'Aqtively Life Agency', warmup_enabled: false });
    return sender;
  }

  it('needs a physical address before queueing a blast, then queues leads without a consent gate', async () => {
    const sender = await addMailbox({ label: 'Walter', email_address: 'walter@aqtively.com', role: 'sender' });
    await addLead({ email: 'maria@example.com' });
    const blocked = await app.inject({
      method: 'POST', url: '/api/email/campaigns', headers: { cookie },
      payload: { mailbox_id: sender.id, subject: 'Coverage check-in', body: 'Hello {{first_name}}, do you want a free coverage review?' },
    });
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().error).toBe('settings_required');

    await setSettings({ from_name: 'Walter from Aqtively', physical_address: ADDRESS, footer_text: 'Aqtively Life Agency' });
    const res = await app.inject({
      method: 'POST', url: '/api/email/campaigns', headers: { cookie },
      payload: { mailbox_id: sender.id, subject: '{{first_name}}, a quick coverage question', body: 'Hi {{first_name}},\n\nDo you want a free coverage review?' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().recipients).toBe(1);
  });

  it('sends a blast with footer, unsubscribe headers and one-click unsubscribe that suppresses the address', async () => {
    const sender = await setupSender();
    await addLead({ email: 'maria@example.com', first_name: 'Maria', last_name: 'Lopez' });
    const dncLead = await addLead({ email: 'dnc@example.com', dnc: true });
    void dncLead;
    const created = await app.inject({
      method: 'POST', url: '/api/email/campaigns', headers: { cookie },
      payload: { mailbox_id: sender.id, subject: '{{first_name}}, your coverage review', body: 'Hi {{first_name}},\n\nLet me know if you want a free review.' },
    });
    expect(created.statusCode).toBe(201);
    const campaignId = created.json().campaign_id;

    const job = (await claim()).json().job;
    expect(job).toMatchObject({ kind: 'blast', from: 'walter@aqtively.com', to: 'maria@example.com', subject: 'Maria, your coverage review' });
    expect(job.body).toContain('Aqtively Life Agency');
    expect(job.body).toContain(ADDRESS);
    expect(job.body).toContain('https://crm.example.com/api/email/unsubscribe/');
    expect(job.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const unsubUrl = String(job.headers['List-Unsubscribe']).slice(1, -1);
    expect(unsubUrl).toContain('https://crm.example.com/api/email/unsubscribe/');

    const sent = await complete(job.id, true);
    expect(sent.json().status).toBe('sent');

    // Clicking the link (GET) must not unsubscribe; the POST does.
    const token = unsubUrl.split('/').pop()!;
    const page = await app.inject({ method: 'GET', url: `/api/email/unsubscribe/${token}` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Unsubscribe');
    const still = await db.query("select 1 from suppression_list where tenant_id = $1 and value_normalized = 'maria@example.com'", [TENANT_A]);
    expect(still.rows).toHaveLength(0);

    const oneClick = await app.inject({
      method: 'POST', url: `/api/email/unsubscribe/${token}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    });
    expect(oneClick.statusCode).toBe(200);
    expect(oneClick.json()).toMatchObject({ ok: true, unsubscribed: true });
    const sup = await db.query("select reason from suppression_list where tenant_id = $1 and kind = 'email' and value_normalized = 'maria@example.com'", [TENANT_A]);
    expect(sup.rows[0].reason).toBe('unsubscribe');

    // A new blast skips the unsubscribed address, and the old campaign shows its sent count.
    const overview = (await app.inject({ method: 'GET', url: '/api/email/overview', headers: { cookie } })).json();
    const camp = overview.campaigns.find((c: { id: string }) => c.id === campaignId);
    expect(camp).toMatchObject({ status: 'sending', total: 2, sent: 1 });
    // dnc@example.com was queued too (DNC is a call rule, not an email rule); make sure it stays a separate address.
    const next = await claim();
    expect(next.json().job?.to).toBe('dnc@example.com');
    await complete(next.json().job.id, true);

    // Suppress the other address too (complaint), then no recipient is left.
    await db.query(
      `insert into suppression_list (id, tenant_id, kind, value_normalized, reason) values ($1, $2, 'email', 'dnc@example.com', 'complaint')`,
      [uuid(), TENANT_A],
    );
    const again = await app.inject({
      method: 'POST', url: '/api/email/campaigns', headers: { cookie },
      payload: { mailbox_id: sender.id, subject: 'Second note', body: 'Hello again, just checking in on your coverage.' },
    });
    expect(again.statusCode).toBe(422);
    expect(again.json().error).toBe('no_recipients');
  });

  it('cancels queued mail on bounce or complaint events and when a campaign is canceled', async () => {
    const sender = await setupSender();
    await addLead({ email: 'a@example.com' });
    await addLead({ email: 'b@example.com' });
    const campaignId = (
      await app.inject({
        method: 'POST', url: '/api/email/campaigns', headers: { cookie },
        payload: { mailbox_id: sender.id, subject: 'Hello', body: 'A short message about your coverage options.' },
      })
    ).json().campaign_id;

    const bounce = await app.inject({
      method: 'POST', url: '/api/email/events', headers: { 'x-email-token': EMAIL_TOKEN },
      payload: { email: 'a@example.com', type: 'bounce', detail: '550 mailbox not found' },
    });
    expect(bounce.statusCode).toBe(200);
    expect(bounce.json()).toMatchObject({ reason: 'bounce' });

    const canceledJob = await db.query("select status, error from email_jobs where campaign_id = $1 and recipient_email = 'a@example.com'", [campaignId]);
    expect(canceledJob.rows[0]).toMatchObject({ status: 'canceled' });
    expect(canceledJob.rows[0].error).toContain('Suppressed');

    // The next claim skips the bounced address and returns the other lead.
    const job = (await claim()).json().job;
    expect(job.to).toBe('b@example.com');

    const cancel = await app.inject({ method: 'POST', url: `/api/email/campaigns/${campaignId}/cancel`, headers: { cookie } });
    expect(cancel.statusCode).toBe(200);
    expect((await claim()).json().job).toBeNull();
    const overview = (await app.inject({ method: 'GET', url: '/api/email/overview', headers: { cookie } })).json();
    expect(overview.campaigns.find((c: { id: string }) => c.id === campaignId).status).toBe('canceled');
  });

  it('sends an email to one lead and records it in the contact email history', async () => {
    const sender = await setupSender();
    const leadId = await addLead({ email: 'single@example.com', first_name: 'Ana', last_name: 'Ruiz' });
    const extra = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/contact`, headers: { cookie },
      payload: { additional_emails: [{ label: 'work', value: 'ana.work@example.com' }] },
    });
    expect(extra.statusCode).toBe(200);

    const sent = await app.inject({
      method: 'POST', url: `/api/leads/${leadId}/emails`, headers: { cookie },
      payload: { mailbox_id: sender.id, subject: 'Your coverage review', body: 'Hi {{first_name}}, this is a note about your coverage.' },
    });
    expect(sent.statusCode, JSON.stringify(sent.json())).toBe(201);
    expect(sent.json()).toMatchObject({ status: 'queued', recipient_email: 'single@example.com' });

    const detail = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(detail.email_history).toHaveLength(1);
    expect(detail.email_history[0]).toMatchObject({
      subject: 'Your coverage review', status: 'queued', recipient_email: 'single@example.com', from_email: 'walter@aqtively.com',
    });
    expect(detail.email_history[0].body).toBe('Hi Ana, this is a note about your coverage.');
    expect(detail.emails.map((m: { value: string }) => m.value)).toEqual(['single@example.com', 'ana.work@example.com']);

    // The worker claims it and marks it sent; the history shows the new status.
    const job = (await claim()).json().job;
    expect(job).toMatchObject({ to: 'single@example.com', subject: 'Your coverage review' });
    await complete(job.id, true);
    const afterSent = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(afterSent.email_history[0]).toMatchObject({ status: 'sent' });
    expect(afterSent.email_history[0].sent_at).toBeTruthy();

    // Send to the extra work email too.
    const alt = await app.inject({
      method: 'POST', url: `/api/leads/${leadId}/emails`, headers: { cookie },
      payload: { mailbox_id: sender.id, to: 'ana.work@example.com', subject: 'Second note', body: 'A second message to your work email.' },
    });
    expect(alt.statusCode).toBe(201);
    expect(alt.json().recipient_email).toBe('ana.work@example.com');
    const all = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(all.email_history.map((h: { subject: string }) => h.subject).sort()).toEqual(['Second note', 'Your coverage review']);

    // Only emails that belong to this contact are allowed.
    const wrong = await app.inject({
      method: 'POST', url: `/api/leads/${leadId}/emails`, headers: { cookie },
      payload: { mailbox_id: sender.id, to: 'stranger@example.com', subject: 'Hello', body: 'A message that should not go out.' },
    });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error).toBe('email_not_on_lead');

    // A contact without an email cannot be emailed until one is added.
    const noEmailLead = await addLead({ email: null });
    const noEmail = await app.inject({
      method: 'POST', url: `/api/leads/${noEmailLead}/emails`, headers: { cookie },
      payload: { mailbox_id: sender.id, subject: 'Hello', body: 'A message to a contact with no email.' },
    });
    expect(noEmail.statusCode).toBe(422);
    expect(noEmail.json().error).toBe('no_email');
  });

  it('fails a job when the worker reports an error', async () => {
    const sender = await setupSender();
    await addLead({ email: 'fail@example.com' });
    const res = await app.inject({
      method: 'POST', url: '/api/email/campaigns', headers: { cookie },
      payload: { mailbox_id: sender.id, subject: 'Hello', body: 'A short message about your coverage options.' },
    });
    expect(res.statusCode).toBe(201);
    const job = (await claim()).json().job;
    const failure = await complete(job.id, false, 'SMTP 550 rejected');
    expect(failure.json().status).toBe('failed');
    const row = await db.query('select status, error from email_jobs where id = $1', [job.id]);
    expect(row.rows[0]).toMatchObject({ status: 'failed', error: 'SMTP 550 rejected' });
  });
});
