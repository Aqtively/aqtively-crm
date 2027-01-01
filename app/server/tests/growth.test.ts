import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb, withTenant } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { processDueReviewRequests, runDueWorkflowEnrollments } from '../src/growth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';
const BASE_URL = 'https://crm.example.test';

let app: FastifyInstance;
let ownerCookie = '';
let ownerCsrf = '';
let agentCookie = '';
let agentCsrf = '';
let phoneCounter = 0;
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
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
  await db.query(`INSERT INTO tenant_subscriptions (tenant_id, plan, status) VALUES ($1, 'agency', 'active')`, [TENANT_A]);
  phoneCounter = 0;
}

async function login(email: string): Promise<{ cookie: string; csrf: string }> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  return {
    cookie: (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0],
    csrf: String(res.json().csrf_token ?? ''),
  };
}

async function createLead(payload: { email?: string | null; status?: string } = {}): Promise<string> {
  phoneCounter += 1;
  const res = await app.inject({
    method: 'POST',
    url: '/api/leads',
    headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: {
      first_name: 'Maria', last_name: 'Lopez',
      phone: `+1813555${String(phoneCounter).padStart(4, '0')}`,
      email: payload.email === undefined ? `growth${phoneCounter}@example.com` : payload.email,
      state: 'FL', product_interest: 'term_life',
    },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  const leadId = res.json().lead_id as string;
  if (payload.status) await db.query('UPDATE leads SET status = $1 WHERE id = $2', [payload.status, leadId]);
  return leadId;
}

async function createWorkflow(steps: Record<string, unknown>[], trigger = 'policy_issued'): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/growth/workflows',
    headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: { name: 'Test workflow', trigger_type: trigger, steps, enabled: false },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().workflow.id as string;
}

async function setGrowthSettings(payload: Record<string, unknown>) {
  const res = await app.inject({ method: 'PATCH', url: '/api/growth/settings', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
}

async function addMailbox() {
  const res = await app.inject({
    method: 'POST', url: '/api/email/mailboxes', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: { label: 'Reviews', email_address: 'reviews@agency.test', role: 'sender' },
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
  ({ cookie: ownerCookie, csrf: ownerCsrf } = await login(OWNER_EMAIL));
  ({ cookie: agentCookie, csrf: agentCsrf } = await login(AGENT_EMAIL));
});

describe('Growth workflows: waits and every step', () => {
  it('waits for a wait step, then runs every task, email and review step in order', async () => {
    const leadId = await createLead({ email: 'policy@example.com', status: 'issued' });
    const workflowId = await createWorkflow([
      { type: 'wait', delay_days: 30 },
      { type: 'task', title: 'Call {{first_name}}' },
      { type: 'task', title: 'Send policy folder' },
      { type: 'email', subject: 'Checking in', body: 'Hi {{first_name}}, how is your family?' },
      { type: 'review_request' },
    ]);
    const run = await app.inject({ method: 'POST', url: `/api/growth/workflows/${workflowId}/run`, headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf } });
    expect(run.statusCode, JSON.stringify(run.json())).toBe(200);
    expect(run.json().enrolled).toBe(1);
    expect(run.json().waiting).toBe(1);
    expect(run.json().tasks).toBe(0);
    expect(run.json().reviews).toBe(0);

    // Nothing runs early during the 30 day wait.
    expect((await db.query('SELECT id FROM lead_tasks WHERE lead_id = $1', [leadId])).rows).toHaveLength(0);
    expect((await db.query('SELECT id FROM review_requests WHERE lead_id = $1', [leadId])).rows).toHaveLength(0);
    const enrollment = (await db.query('SELECT * FROM workflow_enrollments WHERE workflow_id = $1 AND lead_id = $2', [workflowId, leadId])).rows[0];
    expect(enrollment.status).toBe('active');
    expect(Number(enrollment.next_step_index)).toBe(1);
    const waitMs = new Date(String(enrollment.next_run_at)).getTime() - Date.now();
    expect(waitMs).toBeGreaterThan(29 * 86_400_000);
    expect(waitMs).toBeLessThanOrEqual(31 * 86_400_000);

    // Move the due time to the past and run the timer hook.
    await db.query('UPDATE workflow_enrollments SET next_run_at = $1 WHERE id = $2', [new Date(Date.now() - 1000).toISOString(), enrollment.id]);
    const advanced = await withTenant(TENANT_A, (c) => runDueWorkflowEnrollments(c, TENANT_A));
    expect(advanced).toBe(1);

    const tasks = (await db.query("SELECT title, notes, automation_key FROM lead_tasks WHERE lead_id = $1 AND source = 'workflow' ORDER BY created_at, title", [leadId])).rows;
    expect(tasks).toHaveLength(3);
    const titles = tasks.map((t) => String(t.title));
    expect(titles).toContain('Call Maria');
    expect(titles).toContain('Send policy folder');
    expect(titles).toContain('Send email: Checking in');
    const emailTask = tasks.find((t) => String(t.title).startsWith('Send email:'));
    expect(String(emailTask?.notes)).toBe('Hi Maria, how is your family?');
    expect(new Set(tasks.map((t) => String(t.automation_key))).size).toBe(3);

    const reviews = (await db.query('SELECT * FROM review_requests WHERE lead_id = $1', [leadId])).rows;
    expect(reviews).toHaveLength(1);
    expect(reviews[0].status).toBe('pending');
    const reviewWait = new Date(String(reviews[0].scheduled_for)).getTime() - Date.now();
    expect(reviewWait).toBeGreaterThan(2.9 * 86_400_000);

    const done = (await db.query('SELECT * FROM workflow_enrollments WHERE id = $1', [enrollment.id])).rows[0];
    expect(done.status).toBe('done');

    // A second run does not duplicate tasks or reviews.
    const again = await app.inject({ method: 'POST', url: `/api/growth/workflows/${workflowId}/run`, headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf } });
    expect(again.statusCode).toBe(200);
    expect(again.json().enrolled).toBe(0);
    expect((await db.query('SELECT id FROM lead_tasks WHERE lead_id = $1', [leadId])).rows).toHaveLength(3);
    expect((await db.query('SELECT id FROM review_requests WHERE lead_id = $1', [leadId])).rows).toHaveLength(1);
  });

  it('does not create review requests for triggers other than policy_issued', async () => {
    await createLead({ email: 'newlead@example.com' });
    const workflowId = await createWorkflow([{ type: 'task', title: 'Call new lead' }, { type: 'review_request' }], 'new_lead');
    const run = await app.inject({ method: 'POST', url: `/api/growth/workflows/${workflowId}/run`, headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf } });
    expect(run.statusCode).toBe(200);
    expect(run.json().tasks).toBe(1);
    expect(run.json().reviews).toBe(0);
    expect((await db.query('SELECT id FROM review_requests WHERE tenant_id = $1', [TENANT_A])).rows).toHaveLength(0);
  });
});

describe('Growth review delay', () => {
  it('holds auto email until review_delay_days has passed, then queues it through the CRM mailbox', async () => {
    await setGrowthSettings({ reviews_enabled: true, review_delay_days: 3 });
    await addMailbox();
    const leadId = await createLead({ email: 'review@example.com', status: 'issued' });
    const workflowId = await createWorkflow([{ type: 'review_request' }]);
    const run = await app.inject({ method: 'POST', url: `/api/growth/workflows/${workflowId}/run`, headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf } });
    expect(run.statusCode, JSON.stringify(run.json())).toBe(200);
    expect(run.json().reviews).toBe(1);

    const review = (await db.query('SELECT * FROM review_requests WHERE lead_id = $1', [leadId])).rows[0];
    expect(review.status).toBe('pending');
    expect(new Date(String(review.scheduled_for)).getTime()).toBeGreaterThan(Date.now() + 2.9 * 86_400_000);

    // Before the due date nothing sends.
    const early = await withTenant(TENANT_A, (c) => processDueReviewRequests(c, TENANT_A, BASE_URL));
    expect(early).toBe(0);
    expect((await db.query('SELECT id FROM email_jobs WHERE tenant_id = $1', [TENANT_A])).rows).toHaveLength(0);
    expect((await db.query('SELECT status FROM review_requests WHERE id = $1', [review.id])).rows[0].status).toBe('pending');

    // Move the due date to the past: the email is queued and the request is marked sent.
    await db.query('UPDATE review_requests SET scheduled_for = $1 WHERE id = $2', [new Date(Date.now() - 1000).toISOString(), review.id]);
    const sent = await withTenant(TENANT_A, (c) => processDueReviewRequests(c, TENANT_A, BASE_URL));
    expect(sent).toBe(1);
    expect((await db.query('SELECT status FROM review_requests WHERE id = $1', [review.id])).rows[0].status).toBe('sent');
    const jobs = (await db.query('SELECT recipient_email, body FROM email_jobs WHERE tenant_id = $1', [TENANT_A])).rows;
    expect(jobs).toHaveLength(1);
    expect(String(jobs[0].recipient_email)).toBe('review@example.com');
    expect(String(jobs[0].body)).toContain(`${BASE_URL}/r/${review.token}`);
  });

  it('does not auto send while review requests are off', async () => {
    const leadId = await createLead({ email: 'off@example.com', status: 'issued' });
    const workflowId = await createWorkflow([{ type: 'review_request' }]);
    const run = await app.inject({ method: 'POST', url: `/api/growth/workflows/${workflowId}/run`, headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf } });
    expect(run.statusCode).toBe(200);
    const review = (await db.query('SELECT * FROM review_requests WHERE lead_id = $1', [leadId])).rows[0];
    await db.query('UPDATE review_requests SET scheduled_for = $1 WHERE id = $2', [new Date(Date.now() - 1000).toISOString(), review.id]);
    const sent = await withTenant(TENANT_A, (c) => processDueReviewRequests(c, TENANT_A, BASE_URL));
    expect(sent).toBe(0);
    expect((await db.query('SELECT status FROM review_requests WHERE id = $1', [review.id])).rows[0].status).toBe('pending');
  });
});

describe('Receptionist cross-site access', () => {
  it('only answers CORS for website addresses on the agency allowlist', async () => {
    const blocked = await app.inject({ method: 'OPTIONS', url: '/api/v1/receptionist/chat', headers: { origin: 'https://agency.example' } });
    expect(blocked.statusCode).toBe(204);
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();

    await setGrowthSettings({ receptionist_allowed_origins: 'https://agency.example, https://www.agency.example/' });
    for (const url of ['/api/v1/receptionist/chat', '/api/v1/receptionist/missed-call']) {
      const res = await app.inject({ method: 'OPTIONS', url, headers: { origin: 'https://agency.example' } });
      expect(res.statusCode).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('https://agency.example');
      expect(String(res.headers['access-control-allow-methods'])).toContain('POST');
      expect(String(res.headers['access-control-allow-headers'])).toContain('content-type');
      const other = await app.inject({ method: 'OPTIONS', url, headers: { origin: 'https://not-allowed.example' } });
      expect(other.statusCode).toBe(204);
      expect(other.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('allows a browser on an allowed domain to call chat and missed-call only when the receptionist is on', async () => {
    await setGrowthSettings({ receptionist_allowed_origins: 'https://agency.example' });
    const before = await app.inject({
      method: 'POST', url: '/api/v1/receptionist/missed-call',
      headers: { origin: 'https://agency.example' }, payload: { phone: '+13055550123' },
    });
    expect(before.statusCode).toBe(409);
    expect(before.json().error).toBe('receptionist_disabled');
    expect(before.headers['access-control-allow-origin']).toBe('https://agency.example');
    expect((await db.query('SELECT id FROM receptionist_inquiries WHERE tenant_id = $1', [TENANT_A])).rows).toHaveLength(0);

    await setGrowthSettings({ receptionist_enabled: true, receptionist_ai_enabled: false });
    const chat = await app.inject({
      method: 'POST', url: '/api/v1/receptionist/chat',
      headers: { origin: 'https://agency.example' }, payload: { question: 'What are your hours?' },
    });
    expect(chat.statusCode, JSON.stringify(chat.json())).toBe(200);
    expect(chat.headers['access-control-allow-origin']).toBe('https://agency.example');
    expect(typeof chat.json().answer).toBe('string');

    const missed = await app.inject({
      method: 'POST', url: '/api/v1/receptionist/missed-call',
      headers: { origin: 'https://agency.example' }, payload: { phone: '+13055550123', name: 'Sam' },
    });
    expect(missed.statusCode).toBe(200);
    expect(missed.headers['access-control-allow-origin']).toBe('https://agency.example');
    expect(typeof missed.json().reply).toBe('string');

    const blockedOrigin = await app.inject({
      method: 'POST', url: '/api/v1/receptionist/chat',
      headers: { origin: 'https://not-allowed.example' }, payload: { question: 'Hello?' },
    });
    expect(blockedOrigin.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('serves an embeddable receptionist widget script that calls the public chat route', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/receptionist/widget.js' });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toContain('javascript');
    expect(res.body).toContain('/api/v1/receptionist/chat');
    expect(res.body).toContain('__aqtivelyReceptionistWidget');
    expect(res.body).not.toContain('SECRET');
    expect(res.body).not.toContain('token');
  });
});

describe('Admin-only Growth actions', () => {
  it('blocks agents on admin-only routes and lets agents use review tools', async () => {
    const workflowId = await createWorkflow([{ type: 'task', title: 'Call lead' }]);
    const denied: [string, string, Record<string, unknown>][] = [
      ['PATCH', '/api/growth/settings', { reviews_enabled: true }],
      ['POST', '/api/growth/sites', { slug: 'agent-site', title: 'Agent site' }],
      ['POST', '/api/growth/payments', { customer_name: 'Pat', description: 'Fee', amount_cents: 5000 }],
      ['POST', '/api/growth/reports/schedules', { name: 'Weekly', frequency: 'weekly', recipients: 'owner@agency.test' }],
      ['POST', '/api/growth/workflows', { name: 'Agent flow', trigger_type: 'new_lead', steps: [{ type: 'task', title: 'Call' }] }],
      ['PATCH', `/api/growth/workflows/${workflowId}`, { enabled: true }],
      ['DELETE', `/api/growth/workflows/${workflowId}`, {}],
      ['POST', `/api/growth/workflows/${workflowId}/run`, {}],
    ];
    for (const [method, url, payload] of denied) {
      const res = await app.inject({ method: method as 'POST', url, headers: { cookie: agentCookie, 'x-csrf-token': agentCsrf }, payload });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    const review = await app.inject({
      method: 'POST', url: '/api/growth/reviews', headers: { cookie: agentCookie, 'x-csrf-token': agentCsrf },
      payload: { customer_name: 'Pat Customer', customer_email: 'pat@example.com' },
    });
    expect(review.statusCode, JSON.stringify(review.json())).toBe(201);
    const overview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: agentCookie, 'x-csrf-token': agentCsrf } });
    expect(overview.statusCode).toBe(200);
  });
});

describe('Landing page consent and spam trap', () => {
  async function createSite(): Promise<string> {
    const res = await app.inject({
      method: 'POST', url: '/api/growth/sites', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { slug: 'free-quote-test', title: 'Free quote', published: true },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
    return res.json().page.id as string;
  }

  it('renders a required consent box and a hidden spam trap', async () => {
    await createSite();
    const page = await app.inject({ method: 'GET', url: '/s/free-quote-test' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('name="consent" required');
    expect(page.body).toContain('name="website"');
    expect(page.body).toContain('tabindex="-1"');
  });

  it('rejects submits without consent and accepts a real consented lead', async () => {
    await createSite();
    const base = { first_name: 'Ana', last_name: 'Diaz', email: 'ana@example.com', phone: '+13055550199' };

    const missing = await app.inject({ method: 'POST', url: '/api/v1/sites/free-quote-test/submit', payload: base });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error).toBe('consent_required');

    const refused = await app.inject({ method: 'POST', url: '/api/v1/sites/free-quote-test/submit', payload: { ...base, consent: false } });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error).toBe('consent_required');
    expect((await db.query('SELECT id FROM leads WHERE tenant_id = $1', [TENANT_A])).rows).toHaveLength(0);

    const bot = await app.inject({
      method: 'POST', url: '/api/v1/sites/free-quote-test/submit',
      payload: { ...base, consent: true, website: 'https://spam.example' },
    });
    expect(bot.statusCode).toBe(201);
    expect(bot.json().lead_id).toBe('');
    expect((await db.query('SELECT id FROM leads WHERE tenant_id = $1', [TENANT_A])).rows).toHaveLength(0);

    const ok = await app.inject({ method: 'POST', url: '/api/v1/sites/free-quote-test/submit', payload: { ...base, consent: true } });
    expect(ok.statusCode, JSON.stringify(ok.json())).toBe(201);
    expect(typeof ok.json().lead_id).toBe('string');
    const lead = (await db.query('SELECT p.email FROM leads l JOIN persons p ON p.id = l.person_id WHERE l.id = $1', [ok.json().lead_id])).rows[0];
    expect(String(lead.email)).toBe('ana@example.com');

    // Double submit within 2 minutes returns the same lead instead of a second one.
    const again = await app.inject({ method: 'POST', url: '/api/v1/sites/free-quote-test/submit', payload: { ...base, consent: true } });
    expect(again.statusCode).toBe(201);
    expect(again.json().lead_id).toBe(ok.json().lead_id);
    expect((await db.query('SELECT id FROM leads WHERE tenant_id = $1', [TENANT_A])).rows).toHaveLength(1);
  });
});

describe('Growth forms and surveys', () => {
  const formPayload = () => ({
    name: 'Free quote form',
    kind: 'form',
    slug: 'free-quote-form',
    title: 'Get a free quote',
    description: 'Tell us how to reach you.',
    fields: [
      { key: 'first_name', label: 'First name', type: 'text', required: true },
      { key: 'last_name', label: 'Last name', type: 'text', required: true },
      { key: 'email', label: 'Email', type: 'email', required: true },
      { key: 'phone', label: 'Phone', type: 'phone' },
      { key: 'interest', label: 'What do you need?', type: 'select', required: true, options: ['Term Life', 'IUL'] },
      { key: 'message', label: 'Notes', type: 'textarea' },
    ],
    published: true,
  });

  async function createForm(payload: Record<string, unknown> = {}) {
    const res = await app.inject({
      method: 'POST', url: '/api/growth/forms', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { ...formPayload(), ...payload },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
    return res.json().form as { id: string; slug: string };
  }

  it('creates a published form, renders the public page, captures a lead and lists the submission', async () => {
    const form = await createForm();
    const page = await app.inject({ method: 'GET', url: `/f/${form.slug}` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Get a free quote');
    expect(page.body).toContain('name="consent" required');
    expect(page.body).toContain('name="website"');
    expect(page.body).toContain('data-field="email"');

    const base = { answers: { first_name: 'Ana', last_name: 'Diaz', email: 'ana.form@example.com', phone: '+13055550188', interest: 'Term Life', message: 'Call after 5' }, consent: true };
    const missingConsent = await app.inject({ method: 'POST', url: `/api/v1/forms/${form.slug}/submit`, payload: { answers: base.answers } });
    expect(missingConsent.statusCode).toBe(422);
    expect(missingConsent.json().error).toBe('consent_required');

    const badOption = await app.inject({ method: 'POST', url: `/api/v1/forms/${form.slug}/submit`, payload: { answers: { ...base.answers, interest: 'Not an option' }, consent: true } });
    expect(badOption.statusCode).toBe(422);

    const missingField = await app.inject({ method: 'POST', url: `/api/v1/forms/${form.slug}/submit`, payload: { answers: { email: 'ana.form@example.com' }, consent: true } });
    expect(missingField.statusCode).toBe(422);

    const bot = await app.inject({ method: 'POST', url: `/api/v1/forms/${form.slug}/submit`, payload: { ...base, website: 'https://spam.example' } });
    expect(bot.statusCode).toBe(201);
    expect(bot.json().lead_id).toBe(null);
    expect((await db.query('SELECT id FROM leads WHERE tenant_id = $1', [TENANT_A])).rows).toHaveLength(0);

    const ok = await app.inject({ method: 'POST', url: `/api/v1/forms/${form.slug}/submit`, payload: base });
    expect(ok.statusCode, JSON.stringify(ok.json())).toBe(201);
    expect(typeof ok.json().lead_id).toBe('string');
    const lead = (await db.query('SELECT p.first_name, p.email FROM leads l JOIN persons p ON p.id = l.person_id WHERE l.id = $1', [ok.json().lead_id])).rows[0];
    expect(String(lead.first_name)).toBe('Ana');
    expect(String(lead.email)).toBe('ana.form@example.com');

    const overview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf } });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().forms).toHaveLength(1);
    expect(overview.json().forms[0].submissions).toBe(1);
    expect(overview.json().formSubmissions).toHaveLength(1);
    expect(overview.json().formSubmissions[0].lead_id).toBe(ok.json().lead_id);
  });

  it('enrolls form leads in form_submitted workflows, blocks duplicate slugs and keeps forms admin-only', async () => {
    await createForm();
    const duplicate = await app.inject({
      method: 'POST', url: '/api/growth/forms', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { ...formPayload(), slug: 'free-quote-form' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toBe('slug_in_use');

    const agentDenied = await app.inject({
      method: 'POST', url: '/api/growth/forms', headers: { cookie: agentCookie, 'x-csrf-token': agentCsrf },
      payload: { ...formPayload(), slug: 'agent-form' },
    });
    expect(agentDenied.statusCode).toBe(403);

    const workflowId = await createWorkflow([{ type: 'task', title: 'Call {{first_name}} from the form' }], 'form_submitted');
    const enable = await app.inject({
      method: 'PATCH', url: `/api/growth/workflows/${workflowId}`,
      headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf }, payload: { enabled: true },
    });
    expect(enable.statusCode).toBe(200);

    const submit = await app.inject({
      method: 'POST', url: '/api/v1/forms/free-quote-form/submit',
      payload: { answers: { first_name: 'Luis', last_name: 'Gomez', email: 'luis.form@example.com', interest: 'IUL' }, consent: true },
    });
    expect(submit.statusCode, JSON.stringify(submit.json())).toBe(201);
    const leadId = submit.json().lead_id as string;
    const enrollment = await db.query('SELECT id, workflow_id, status FROM workflow_enrollments WHERE tenant_id = $1 AND lead_id = $2', [TENANT_A, leadId]);
    expect(enrollment.rows).toHaveLength(1);
    expect(String(enrollment.rows[0].workflow_id)).toBe(workflowId);
    const task = await db.query("SELECT title FROM lead_tasks WHERE tenant_id = $1 AND lead_id = $2 AND source = 'workflow'", [TENANT_A, leadId]);
    expect(task.rows).toHaveLength(1);
    expect(String(task.rows[0].title)).toBe('Call Luis from the form');
  });
});

describe('Product catalog and payment links', () => {
  it('saves products, creates a payment from one and keeps product changes admin-only', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/growth/products', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { name: 'Annual policy review', description: 'One hour review', amount_cents: 9900 },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
    const productId = created.json().product.id as string;
    expect(created.json().product.currency).toBe('usd');

    const agentDenied = await app.inject({
      method: 'POST', url: '/api/growth/products', headers: { cookie: agentCookie, 'x-csrf-token': agentCsrf },
      payload: { name: 'Agent product', amount_cents: 5000 },
    });
    expect(agentDenied.statusCode).toBe(403);

    const payment = await app.inject({
      method: 'POST', url: '/api/growth/payments', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { product_id: productId, customer_name: 'Pat Buyer' },
    });
    expect(payment.statusCode, JSON.stringify(payment.json())).toBe(201);
    expect(payment.json().payment.amount_cents).toBe(9900);
    expect(payment.json().payment.product_id).toBe(productId);
    expect(String(payment.json().payment.description)).toContain('Annual policy review');

    const hidden = await app.inject({
      method: 'PATCH', url: `/api/growth/products/${productId}`, headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { active: false },
    });
    expect(hidden.statusCode).toBe(200);
    const inactivePayment = await app.inject({
      method: 'POST', url: '/api/growth/payments', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { product_id: productId, customer_name: 'Pat Buyer' },
    });
    expect(inactivePayment.statusCode).toBe(404);

    const overview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf } });
    expect(overview.json().products).toHaveLength(1);
    expect(overview.json().products[0].active).toBe(false);
  });
});

describe('Workflow event triggers and real email send', () => {
  it('queues a real email when a paid payment enrolls a lead in a payment_paid workflow', async () => {
    await addMailbox();
    const leadId = await createLead({ email: 'paid.workflow@example.com' });
    const workflowId = await createWorkflow([
      { type: 'send_email', subject: 'Thanks {{first_name}}', body: 'Hi {{first_name}}, thanks for your payment.' },
    ], 'payment_paid');
    const enable = await app.inject({
      method: 'PATCH', url: `/api/growth/workflows/${workflowId}`,
      headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf }, payload: { enabled: true },
    });
    expect(enable.statusCode).toBe(200);

    const pay = await app.inject({
      method: 'POST', url: '/api/growth/payments', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { lead_id: leadId, description: 'Policy fee', amount_cents: 5000 },
    });
    expect(pay.statusCode, JSON.stringify(pay.json())).toBe(201);
    const paymentId = pay.json().payment.id as string;
    const mark = await app.inject({
      method: 'POST', url: `/api/growth/payments/${paymentId}/mark-paid`,
      headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf }, payload: {},
    });
    expect(mark.statusCode, JSON.stringify(mark.json())).toBe(200);

    const jobs = await db.query('SELECT recipient_email, subject, body, status, lead_id FROM email_jobs WHERE tenant_id = $1 AND lead_id = $2', [TENANT_A, leadId]);
    expect(jobs.rows).toHaveLength(1);
    expect(String(jobs.rows[0].recipient_email)).toBe('paid.workflow@example.com');
    expect(String(jobs.rows[0].subject)).toBe('Thanks Maria');
    expect(String(jobs.rows[0].body)).toContain('Hi Maria');
    expect(String(jobs.rows[0].status)).toBe('queued');

    // Marking the same payment paid again does not enroll or send twice.
    await app.inject({
      method: 'POST', url: `/api/growth/payments/${paymentId}/mark-paid`,
      headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf }, payload: {},
    });
    const enrollments = await db.query('SELECT id FROM workflow_enrollments WHERE tenant_id = $1 AND lead_id = $2', [TENANT_A, leadId]);
    expect(enrollments.rows).toHaveLength(1);
    const jobsAgain = await db.query('SELECT id FROM email_jobs WHERE tenant_id = $1 AND lead_id = $2', [TENANT_A, leadId]);
    expect(jobsAgain.rows).toHaveLength(1);
  });

  it('enrolls review_received workflows when a customer submits a review', async () => {
    const leadId = await createLead({ email: 'review.workflow@example.com' });
    const workflowId = await createWorkflow([{ type: 'task', title: 'Reply to {{first_name}} review' }], 'review_received');
    const enable = await app.inject({
      method: 'PATCH', url: `/api/growth/workflows/${workflowId}`,
      headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf }, payload: { enabled: true },
    });
    expect(enable.statusCode).toBe(200);

    const review = await app.inject({
      method: 'POST', url: '/api/growth/reviews', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
      payload: { lead_id: leadId, customer_name: 'Maria Lopez', customer_email: 'review.workflow@example.com' },
    });
    expect(review.statusCode, JSON.stringify(review.json())).toBe(201);
    const token = String((await db.query('SELECT token FROM review_requests WHERE id = $1', [review.json().review.id])).rows[0].token);
    const submit = await app.inject({ method: 'POST', url: `/api/v1/reviews/${token}`, payload: { rating: 5, feedback: 'Great service' } });
    expect(submit.statusCode, JSON.stringify(submit.json())).toBe(200);
    const enrollment = await db.query('SELECT id FROM workflow_enrollments WHERE tenant_id = $1 AND lead_id = $2', [TENANT_A, leadId]);
    expect(enrollment.rows).toHaveLength(1);
    const task = await db.query("SELECT title FROM lead_tasks WHERE tenant_id = $1 AND lead_id = $2 AND source = 'workflow'", [TENANT_A, leadId]);
    expect(task.rows).toHaveLength(1);
    expect(String(task.rows[0].title)).toBe('Reply to Maria review');
  });
});

describe('Simple social connection with Ayrshare', () => {
  it('saves the Ayrshare key without exposing it and verifies linked social accounts', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toBe('https://api.ayrshare.com/api/user');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer ayr_test_key');
      return new Response(JSON.stringify({
        email: 'owner@agency.test', title: 'Agency',
        activeSocialAccounts: ['facebook', 'instagram', 'gmb', 'twitter'],
        monthlyPostCount: 4, monthlyPostQuota: 100,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      const saved = await app.inject({
        method: 'PATCH', url: '/api/growth/settings', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
        payload: { ayrshare_api_key: 'ayr_test_key' },
      });
      expect(saved.statusCode, JSON.stringify(saved.json())).toBe(200);
      expect(saved.body).not.toContain('ayr_test_key');
      expect(saved.json().settings.ayrshare_key_set).toBe(true);

      const overview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie } });
      expect(overview.json().status.social_ayrshare_configured).toBe(true);

      const conn = await app.inject({ method: 'GET', url: '/api/growth/social/connection', headers: { cookie: ownerCookie } });
      expect(conn.statusCode, JSON.stringify(conn.json())).toBe(200);
      expect(conn.json()).toMatchObject({
        provider: 'ayrshare', connected: true, verified: true,
        email: 'owner@agency.test', title: 'Agency', post_count: 4, post_quota: 100, error: null,
      });
      expect(conn.json().accounts).toEqual(['facebook', 'instagram', 'google_business', 'x']);
      expect(conn.body).not.toContain('ayr_test_key');
    } finally { fetchMock.mockRestore(); }
  });

  it('publishes a post through Ayrshare and stores the external post id', async () => {
    await setGrowthSettings({ ayrshare_api_key: 'ayr_publish_key' });
    const calls: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toBe('https://api.ayrshare.com/api/post');
      calls.push({ headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return new Response(JSON.stringify({
        status: 'success',
        postIds: [{ platform: 'instagram', id: 'ig_123', postUrl: 'https://instagram.com/p/abc' }],
        id: 'ayr_post_1',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      const res = await app.inject({
        method: 'POST', url: '/api/growth/social/posts', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
        payload: {
          channel: 'instagram', body: 'Hello from the agency',
          link_url: 'https://agency.example/quote', media_url: 'https://cdn.example/img.jpg', publish_now: true,
        },
      });
      expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
      expect(res.json().post.status).toBe('published');
      expect(res.json().post.external_id).toBe('ayr_post_1');
      expect(calls).toHaveLength(1);
      expect(calls[0].headers.Authorization).toBe('Bearer ayr_publish_key');
      expect(calls[0].body).toMatchObject({
        post: 'Hello from the agency\n\nhttps://agency.example/quote',
        platforms: ['instagram'],
        mediaUrls: ['https://cdn.example/img.jpg'],
      });
    } finally { fetchMock.mockRestore(); }
  });

  it('shows a clear error when Ayrshare rejects the key and lets the owner disconnect', async () => {
    await setGrowthSettings({ ayrshare_api_key: 'ayr_bad_key' });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ status: 'error', message: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } }),
    );
    try {
      const conn = await app.inject({ method: 'GET', url: '/api/growth/social/connection', headers: { cookie: ownerCookie } });
      expect(conn.statusCode).toBe(200);
      expect(conn.json().provider).toBe('ayrshare');
      expect(conn.json().verified).toBe(false);
      expect(String(conn.json().error)).toContain('did not accept this API key');
      expect(conn.body).not.toContain('ayr_bad_key');

      const cleared = await app.inject({
        method: 'PATCH', url: '/api/growth/settings', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
        payload: { clear_ayrshare_api_key: true },
      });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().settings.ayrshare_key_set).toBe(false);
      const overview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie } });
      expect(overview.json().status.social_ayrshare_configured).toBe(false);
    } finally { fetchMock.mockRestore(); }
  });
});

describe('Free social connection with Postiz', () => {
  it('saves the Postiz address and key without exposing the key and lists linked channels', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toBe('https://postiz.agency.test/api/public/v1/integrations');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('pz_test_key');
      return new Response(JSON.stringify([
        { id: 'fb_1', name: 'Agency Page', identifier: 'facebook', disabled: false },
        { id: 'ig_1', name: 'Agency IG', identifier: 'instagram', disabled: false },
        { id: 'gmb_1', name: 'Google Profile', identifier: 'gmb', disabled: false },
        { id: 'x_1', name: 'Agency X', identifier: 'x', disabled: false },
        { id: 'old_1', name: 'Old Page', identifier: 'linkedin', disabled: true },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      const saved = await app.inject({
        method: 'PATCH', url: '/api/growth/settings', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
        payload: { postiz_url: 'https://postiz.agency.test', postiz_api_key: 'pz_test_key' },
      });
      expect(saved.statusCode, JSON.stringify(saved.json())).toBe(200);
      expect(saved.body).not.toContain('pz_test_key');
      expect(saved.json().settings.postiz_key_set).toBe(true);
      expect(saved.json().settings.postiz_url).toBe('https://postiz.agency.test');

      const overview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie } });
      expect(overview.json().status.social_postiz_configured).toBe(true);

      const conn = await app.inject({ method: 'GET', url: '/api/growth/social/connection', headers: { cookie: ownerCookie } });
      expect(conn.statusCode, JSON.stringify(conn.json())).toBe(200);
      expect(conn.json()).toMatchObject({
        provider: 'postiz', connected: true, verified: true,
        title: 'postiz.agency.test', post_count: null, post_quota: null, error: null,
      });
      expect(conn.json().accounts).toEqual(['facebook', 'instagram', 'google_business', 'x']);
      expect(conn.body).not.toContain('pz_test_key');
    } finally { fetchMock.mockRestore(); }
  });

  it('publishes a post through Postiz with media upload and stores the external post id', async () => {
    await setGrowthSettings({ postiz_url: 'https://postiz.agency.test', postiz_api_key: 'pz_publish_key' });
    const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> | null }[] = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      calls.push({ url, headers, body });
      if (url.endsWith('/integrations')) {
        return new Response(JSON.stringify([
          { id: 'fb_int', identifier: 'facebook', disabled: false },
          { id: 'ig_int', identifier: 'instagram', disabled: false },
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/upload-from-url')) {
        return new Response(JSON.stringify({ id: 'media_1', path: 'https://uploads.postiz.test/img.jpg' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/posts')) {
        return new Response(JSON.stringify([{ postId: 'pz_post_1', integration: 'ig_int' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    try {
      const res = await app.inject({
        method: 'POST', url: '/api/growth/social/posts', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
        payload: {
          channel: 'instagram', body: 'Hello from the agency',
          link_url: 'https://agency.example/quote', media_url: 'https://cdn.example/img.jpg', publish_now: true,
        },
      });
      expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
      expect(res.json().post.status).toBe('published');
      expect(res.json().post.external_id).toBe('pz_post_1');
      expect(calls).toHaveLength(3);
      expect(calls[0].url).toBe('https://postiz.agency.test/api/public/v1/integrations');
      expect(calls[1].url).toBe('https://postiz.agency.test/api/public/v1/upload-from-url');
      expect(calls[1].body).toEqual({ url: 'https://cdn.example/img.jpg' });
      expect(calls[2].url).toBe('https://postiz.agency.test/api/public/v1/posts');
      expect(calls[2].headers.Authorization).toBe('pz_publish_key');
      expect(calls[2].body).toMatchObject({
        type: 'now',
        posts: [{
          integration: { id: 'ig_int' },
          value: [{ content: 'Hello from the agency\n\nhttps://agency.example/quote', image: [{ id: 'media_1', path: 'https://uploads.postiz.test/img.jpg' }] }],
          settings: { __type: 'instagram', post_type: 'post' },
        }],
      });
    } finally { fetchMock.mockRestore(); }
  });

  it('shows a clear error when Postiz rejects the key and lets the owner disconnect', async () => {
    await setGrowthSettings({ postiz_url: 'https://postiz.agency.test', postiz_api_key: 'pz_bad_key' });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } }),
    );
    try {
      const conn = await app.inject({ method: 'GET', url: '/api/growth/social/connection', headers: { cookie: ownerCookie } });
      expect(conn.statusCode).toBe(200);
      expect(conn.json().provider).toBe('postiz');
      expect(conn.json().verified).toBe(false);
      expect(String(conn.json().error)).toContain('did not accept this API key');
      expect(conn.body).not.toContain('pz_bad_key');

      const cleared = await app.inject({
        method: 'PATCH', url: '/api/growth/settings', headers: { cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
        payload: { clear_postiz_api_key: true, postiz_url: '' },
      });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().settings.postiz_key_set).toBe(false);
      expect(cleared.json().settings.postiz_url).toBe('');
      const overview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie } });
      expect(overview.json().status.social_postiz_configured).toBe(false);
    } finally { fetchMock.mockRestore(); }
  });
});
