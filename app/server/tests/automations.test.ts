import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { aiStatus } from '../src/ai.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';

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

async function enable(key: string, config: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: 'PATCH',
    url: `/api/automations/${key}`,
    headers: { cookie: ownerCookie },
    payload: { enabled: true, config },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  return res.json().automation;
}

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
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

describe('Prospecting automations API', () => {
  it('starts with all nine automations off and only lets admins change them', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/automations', headers: { cookie: agentCookie } });
    expect(list.statusCode).toBe(200);
    const automations = list.json().automations as { key: string; enabled: boolean }[];
    expect(automations).toHaveLength(9);
    expect(automations.every((a) => a.enabled === false)).toBe(true);

    const denied = await app.inject({
      method: 'PATCH', url: '/api/automations/hot_lead', headers: { cookie: agentCookie }, payload: { enabled: true },
    });
    expect(denied.statusCode).toBe(403);

    const notEnabledRun = await app.inject({
      method: 'POST', url: '/api/automations/followup_cadence/run', headers: { cookie: ownerCookie },
    });
    expect(notEnabledRun.statusCode).toBe(409);

    const saved = await enable('hot_lead', { threshold: 80 });
    expect(saved.enabled).toBe(true);
    expect(saved.config.threshold).toBe(80);
  });

  it('does not run automations until enabled, then speed-to-lead, routing and hot lead fire on a new lead', async () => {
    const agentId = String((await db.query('select id from users where email = $1', [AGENT_EMAIL])).rows[0].id);

    // Off: lead is created with no task, no priority, no assignment.
    const quietLead = await createLead({ first_name: 'Quiet', last_name: 'Lead', phone: '+13055550111', state: 'FL', product_interest: 'term_life', language: 'es' });
    const quietTasks = await db.query('select id from lead_tasks where lead_id = $1', [quietLead]);
    expect(quietTasks.rows).toHaveLength(0);

    await enable('speed_to_lead');
    await enable('language_routing', { spanish_user_id: agentId });
    await enable('hot_lead', { threshold: 40 });

    const leadId = await createLead({ first_name: 'Maria', last_name: 'Negocio', phone: '+13055550122', state: 'FL', product_interest: 'iul', language: 'es' });
    const lead = (await db.query('select assigned_user_id, priority, score from leads where id = $1', [leadId])).rows[0];
    expect(lead.assigned_user_id).toBe(agentId);
    expect(Number(lead.priority)).toBe(1);
    expect(Number(lead.score)).toBeGreaterThanOrEqual(40);

    const tasks = (await db.query("select title, status, automation_key from lead_tasks where lead_id = $1", [leadId])).rows;
    expect(tasks.some((task) => task.automation_key === 'speed_to_lead' && task.status === 'open')).toBe(true);
    expect(String(tasks[0].title)).toContain('Maria');

    const push = await db.query("select kind from push_outbox where kind = 'hot_lead' order by created_at desc limit 1");
    expect(push.rows).toHaveLength(1);
    const runs = await db.query("select key from automation_runs where entity_id = $1 order by key", [leadId]);
    const keys = runs.rows.map((r) => String(r.key));
    expect(keys).toContain('speed_to_lead');
    expect(keys).toContain('language_routing');
    expect(keys).toContain('hot_lead');

    // Task is visible on the lead and can be closed by an agent.
    const taskList = await app.inject({ method: 'GET', url: `/api/leads/${leadId}/tasks`, headers: { cookie: agentCookie } });
    expect(taskList.statusCode).toBe(200);
    const first = taskList.json().tasks[0] as { id: string };
    const closed = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/tasks/${first.id}`, headers: { cookie: agentCookie }, payload: { status: 'done' },
    });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().task.status).toBe('done');
  });

  it('lists stale leads for the follow-up cadence, creates one task per lead, and does not repeat', async () => {
    await enable('followup_cadence', { days: 2, stages: ['new'], action: 'task' });
    const leadId = await createLead({ first_name: 'Old', last_name: 'Lead', phone: '+13055550133', state: 'FL', product_interest: 'final_expense' });
    const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
    await db.query('update leads set first_seen_at = $2, next_step_at = null where id = $1', [leadId, old]);

    const due = await app.inject({ method: 'GET', url: '/api/automations/followups', headers: { cookie: ownerCookie } });
    expect(due.statusCode).toBe(200);
    expect((due.json().due as { id: string }[]).some((d) => d.id === leadId)).toBe(true);

    const run = await app.inject({ method: 'POST', url: '/api/automations/followup_cadence/run', headers: { cookie: ownerCookie } });
    expect(run.statusCode).toBe(200);
    expect(run.json().result.processed).toBeGreaterThanOrEqual(1);
    const tasks = await db.query("select id from lead_tasks where lead_id = $1 and automation_key = 'followup_cadence'", [leadId]);
    expect(tasks.rows).toHaveLength(1);

    const again = await app.inject({ method: 'POST', url: '/api/automations/followup_cadence/run', headers: { cookie: ownerCookie } });
    expect(again.json().result.processed).toBe(0);
  });

  it('previews old leads for reactivation and only queues after the agent confirms', async () => {
    await enable('reactivation');
    const leadId = await createLead({ first_name: 'Nora', last_name: 'Nurture', phone: '+13055550144', email: 'nora@example.com', state: 'FL', language: 'es' });
    const old = new Date(Date.now() - 90 * 86_400_000).toISOString();
    await db.query("update leads set status = 'nurture', first_seen_at = $2 where id = $1", [leadId, old]);

    const preview = await app.inject({
      method: 'POST', url: '/api/automations/reactivation/preview', headers: { cookie: ownerCookie },
      payload: { stage: 'nurture', language: 'es', days: 30 },
    });
    expect(preview.statusCode).toBe(200);
    const row = (await db.query('select status, language, first_seen_at, last_contacted_at, do_not_contact, not_interested, deleted_at from leads where id = $1', [leadId])).rows[0];
    expect(row.status).toBe('nurture');
    expect(row.language).toBe('es');
    expect(Boolean(row.do_not_contact)).toBe(false);
    expect(row.deleted_at).toBe(null);
    const leads = preview.json().leads as { id: string }[];
    expect(leads.some((l) => l.id === leadId), JSON.stringify({ leads, body: preview.json() })).toBe(true);
    expect(typeof preview.json().script_es).toBe('string');

    // Nothing queued before the agent clicks send.
    const before = await db.query("select id from email_jobs where lead_id = $1", [leadId]);
    expect(before.rows).toHaveLength(0);

    const sent = await app.inject({
      method: 'POST', url: '/api/automations/reactivation/send', headers: { cookie: ownerCookie },
      payload: { lead_ids: [leadId], channel: 'email' },
    });
    expect(sent.statusCode).toBe(200);
    // Without email settings and a sender mailbox the send is skipped and logged, never faked.
    expect(sent.json().queued).toHaveLength(0);
    expect(['no_sender_mailbox', 'no_physical_address']).toContain(sent.json().skipped[0].reason);
    const logged = await db.query("select 1 from automation_runs where key = 'reactivation' limit 1");
    expect(logged.rows).toHaveLength(1);
  });

  it('builds a weekly digest preview from CRM data', async () => {
    await createLead({ first_name: 'Dig', last_name: 'Lead', phone: '+13055550155', email: 'dig@example.com', state: 'FL', language: 'es', product_interest: 'term_life' });
    await enable('weekly_digest');
    const res = await app.inject({ method: 'GET', url: '/api/automations/digest/preview?locale=en', headers: { cookie: ownerCookie } });
    expect(res.statusCode).toBe(200);
    const text = res.json().text as string;
    expect(text).toContain('Weekly prospecting digest');
    expect(text).toContain('New leads (7 days)');
    const runs = await app.inject({ method: 'GET', url: '/api/automations/runs', headers: { cookie: ownerCookie } });
    expect(runs.statusCode).toBe(200);
  });

  it('shows GlobalGPT as a configured AI provider when its key and models are set', async () => {
    const prevKey = process.env.GLOBALGPT_API_KEY;
    const prevModels = process.env.GLOBALGPT_MODELS;
    process.env.GLOBALGPT_API_KEY = 'test_global_key';
    process.env.GLOBALGPT_MODELS = 'test-model-1';
    try {
      const status = await aiStatus();
      const provider = status.providers.find((p) => p.key === 'globalgpt');
      expect(provider?.configured).toBe(true);
      expect(provider?.env).toBe('GLOBALGPT_API_KEY');
      const model = status.models.find((m) => m.provider === 'globalgpt');
      expect(model?.model).toBe('test-model-1');
      expect(model?.free).toBe(false);
    } finally {
      if (prevKey === undefined) delete process.env.GLOBALGPT_API_KEY;
      else process.env.GLOBALGPT_API_KEY = prevKey;
      if (prevModels === undefined) delete process.env.GLOBALGPT_MODELS;
      else process.env.GLOBALGPT_MODELS = prevModels;
    }
  });
});
