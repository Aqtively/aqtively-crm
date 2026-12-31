import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
let bLeadId = '';

const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A'), ($2, 'Test Agency B')`, [TENANT_A, TENANT_B]);
  const ownerId = uuid();
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [ownerId, TENANT_A, OWNER_EMAIL, await hashPassword(OWNER_PASSWORD)],
  );
  const aSource = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [aSource, TENANT_A],
  );

  // Tenant B data for isolation checks.
  const bSource = uuid();
  const bPerson = uuid();
  bLeadId = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [bSource, TENANT_B],
  );
  await db.query(
    `INSERT INTO persons (id, tenant_id, first_name, last_name, phone_e164) VALUES ($1, $2, 'Other', 'Tenant', '+18135550100')`,
    [bPerson, TENANT_B],
  );
  await db.query(
    `INSERT INTO leads (id, tenant_id, person_id, lead_source_id, score, status) VALUES ($1, $2, $3, $4, 90, 'new')`,
    [bLeadId, TENANT_B, bPerson, bSource],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

async function addLead(overrides: Record<string, unknown> = {}): Promise<{ leadId: string; personId: string }> {
  const source = await db.query("select id from lead_sources where tenant_id = $1 and source_key = 'website_main'", [TENANT_A]);
  const personId = uuid();
  const leadId = uuid();
  const name = (overrides.name as [string, string]) ?? ['Maria', 'Lopez'];
  await db.query(
    `INSERT INTO persons (id, tenant_id, first_name, last_name, phone_e164, city, state, email)
     VALUES ($1, $2, $3, $4, $5, 'Tampa', 'FL', $6)`,
    [personId, TENANT_A, name[0], name[1], (overrides.phone as string) ?? '+18135550142', `${personId}@example.com`],
  );
  await db.query(
    `INSERT INTO leads (id, tenant_id, person_id, lead_source_id, score, status, product_interest, next_step_label, next_step_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      leadId, TENANT_A, personId, source.rows[0].id,
      (overrides.score as number) ?? 70,
      (overrides.status as string) ?? 'new',
      (overrides.product as string) ?? 'term_life',
      (overrides.next_step_label as string) ?? null,
      (overrides.next_step_at as string) ?? null,
    ],
  );
  if (overrides.consent) {
    await db.query(
      `INSERT INTO consent_records (id, tenant_id, person_id, lead_id, channel, purpose, status, consent_text)
       VALUES ($1, $2, $3, $4, 'call', 'marketing', 'granted', 'I agree to be called.')`,
      [uuid(), TENANT_A, personId, leadId],
    );
  }
  return { leadId, personId };
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

const AI_ENV_KEYS = [
  'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL',
  'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY', 'POE_API_KEY', 'GLOBALGPT_API_KEY',
  'OPENROUTER_MODELS', 'GROQ_MODELS', 'GEMINI_MODELS', 'ANTHROPIC_MODELS', 'DEEPSEEK_MODELS', 'GLOBALGPT_MODELS',
];

function clearAiEnv() {
  for (const key of AI_ENV_KEYS) delete process.env[key];
}

beforeEach(async () => {
  clearAiEnv();
  await resetDb();
  cookie = await login();
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearAiEnv();
});

describe('preview call list and call log', () => {
  it('lists callable leads with call consent and hides DNC or other tenants', async () => {
    const a = await addLead({ consent: true });
    await addLead({ name: ['Do', 'Not'], phone: '+18135550199' });
    await db.query("update leads set do_not_contact = 1 where person_id in (select id from persons where last_name = 'Not')");

    const res = await app.inject({ method: 'GET', url: '/api/calls/list', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const list = res.json().leads as { lead_id: string; has_call_consent: unknown }[];
    expect(list).toHaveLength(1);
    expect(list[0].lead_id).toBe(a.leadId);
    expect(Boolean(list[0].has_call_consent)).toBe(true);
  });

  it('requires login for call routes', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/calls/list' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/calls/history' })).statusCode).toBe(401);
    const a = await addLead();
    const post = await app.inject({ method: 'POST', url: `/api/leads/${a.leadId}/calls`, payload: { outcome: 'connected' } });
    expect(post.statusCode).toBe(401);
  });

  it('logs a call, moves the lead forward, and writes the timeline and audit rows', async () => {
    const a = await addLead({ consent: true });

    const res = await app.inject({
      method: 'POST',
      url: `/api/leads/${a.leadId}/calls`,
      headers: { cookie },
      payload: { outcome: 'appointment_set', notes: 'Wants a review Monday at 3.', duration_seconds: 240 },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().call.outcome).toBe('appointment_set');
    expect(res.json().call.stage_changed).toBe(true);

    const lead = await db.query('select status, last_contacted_at from leads where id = $1', [a.leadId]);
    expect(lead.rows[0].status).toBe('appointment_scheduled');
    expect(lead.rows[0].last_contacted_at).toBeTruthy();

    const acts = await db.query(
      "select type, body, metadata from lead_activities where lead_id = $1 order by occurred_at asc, created_at asc",
      [a.leadId],
    );
    const types = acts.rows.map((r) => r.type);
    expect(types).toContain('call');
    expect(types).toContain('stage_change');
    const callAct = acts.rows.find((r) => r.type === 'call');
    expect(callAct?.body).toContain('Wants a review Monday at 3.');
    expect(callAct?.metadata.outcome).toBe('appointment_set');

    const audit = await db.query("select 1 from audit_events where action = 'lead.call_logged' and entity_id = $1", [a.leadId]);
    expect(audit.rowCount).toBe(1);

    const history = await app.inject({ method: 'GET', url: '/api/calls/history', headers: { cookie } });
    expect(history.json().calls).toHaveLength(1);
    expect(history.json().calls[0].first_name).toBe('Maria');
  });

  it('keeps a later stage when a call is logged', async () => {
    const a = await addLead({ status: 'underwriting', consent: true });
    const res = await app.inject({
      method: 'POST',
      url: `/api/leads/${a.leadId}/calls`,
      headers: { cookie },
      payload: { outcome: 'connected' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().call.stage_changed).toBe(false);
    const lead = await db.query('select status from leads where id = $1', [a.leadId]);
    expect(lead.rows[0].status).toBe('underwriting');
  });

  it('validates the outcome and blocks other tenants', async () => {
    const a = await addLead();
    const bad = await app.inject({
      method: 'POST',
      url: `/api/leads/${a.leadId}/calls`,
      headers: { cookie },
      payload: { outcome: 'maybe' },
    });
    expect(bad.statusCode).toBe(422);

    const other = await app.inject({
      method: 'POST',
      url: `/api/leads/${bLeadId}/calls`,
      headers: { cookie },
      payload: { outcome: 'connected' },
    });
    expect(other.statusCode).toBe(404);
    const rows = await db.query('select count(*) as n from call_logs');
    expect(rows.rows[0].n).toBe(0);
  });
});

describe('reports', () => {
  it('aggregates this tenant only and builds the daily report', async () => {
    const a = await addLead({ consent: true, next_step_at: new Date(Date.now() - 3600_000).toISOString(), next_step_label: 'Call back' });
    await addLead({ name: ['Ana', 'Ruiz'], status: 'issued', consent: true });
    await app.inject({
      method: 'POST',
      url: `/api/leads/${a.leadId}/calls`,
      headers: { cookie },
      payload: { outcome: 'callback_requested', notes: 'Call tomorrow' },
    });

    const res = await app.inject({ method: 'GET', url: '/api/reports', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r.daily.new_leads).toBe(2);
    expect(r.daily.calls).toBe(1);
    expect(r.calls.total).toBe(1);
    expect(r.calls.connected).toBe(1);
    expect(r.sources).toHaveLength(1);
    expect(r.sources[0].total).toBe(2);
    expect(r.sources[0].contacted).toBe(1);
    expect(r.tasks).toHaveLength(1);
    expect(r.tasks[0].first_name).toBe('Maria');
    expect(r.trend).toHaveLength(7);
    // Tenant B's lead must not show up.
    expect(r.stages.reduce((s: number, x: { count: number }) => s + x.count, 0)).toBe(2);
    expect((await app.inject({ method: 'GET', url: '/api/reports' })).statusCode).toBe(401);
  });
});

describe('AI assistant, reply draft, coach and call scoring', () => {
  it('reports AI as not configured and returns 503 without a key', async () => {
    const status = await app.inject({ method: 'GET', url: '/api/ai/status', headers: { cookie } });
    expect(status.json()).toEqual({
      configured: false,
      model: null,
      models: [],
      free_count: 0,
      providers: expect.arrayContaining([
        expect.objectContaining({ key: 'openrouter', env: 'OPENROUTER_API_KEY', configured: false }),
        expect.objectContaining({ key: 'custom', env: 'AI_API_KEY', configured: false }),
      ]),
    });

    const ask = await app.inject({
      method: 'POST',
      url: '/api/ai/assistant',
      headers: { cookie },
      payload: { question: 'How many leads do I have?' },
    });
    expect(ask.statusCode).toBe(503);
    expect(ask.json().error).toBe('ai_not_configured');
  });

  it('answers the assistant from CRM data and audits the question', async () => {
    await addLead();
    process.env.AI_API_KEY = 'test-key';
    let sentBody: { model: string; messages: { role: string; content: string }[] } | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: { body?: string }) => {
      sentBody = JSON.parse(String(init?.body));
      return jsonResponse({ choices: [{ message: { content: 'You have 1 lead.' } }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const status = await app.inject({ method: 'GET', url: '/api/ai/status', headers: { cookie } });
    expect(status.json().configured).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/assistant',
      headers: { cookie },
      payload: { question: 'How many leads do I have?' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().answer).toBe('You have 1 lead.');
    expect(res.json().model).toBe('gpt-4o-mini');
    expect(res.json().model_id).toBe('custom:gpt-4o-mini');
    expect(sentBody).not.toBeNull();
    expect(sentBody!.model).toBe('gpt-4o-mini');
    const system = sentBody!.messages[0].content;
    expect(system).toContain('Maria');
    expect(system).not.toContain('Tenant');

    const audit = await db.query("select 1 from audit_events where action = 'ai.assistant_asked'");
    expect(audit.rowCount).toBe(1);

    const unauth = await app.inject({ method: 'POST', url: '/api/ai/assistant', payload: { question: 'Hi there' } });
    expect(unauth.statusCode).toBe(401);
  });

  it('drafts an inbox reply without sending it', async () => {
    process.env.AI_API_KEY = 'test-key';
    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/chat/start',
      payload: { name: 'Maria Lopez', email: 'maria.ai@example.com', message: 'How much is term life?' },
    });
    const conversationId = start.json().conversation_id as string;

    const fetchMock = vi.fn(async () => jsonResponse({ choices: [{ message: { content: 'Thanks Maria, may I call you?' } }] }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.inject({ method: 'POST', url: `/api/inbox/conversations/${conversationId}/suggest`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().draft).toBe('Thanks Maria, may I call you?');

    const msgs = await db.query('select direction from messages where conversation_id = $1', [conversationId]);
    expect(msgs.rows).toHaveLength(1);
  });

  it('runs the coach role-play and reads the score JSON', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: 'Who is this?' } }] }))
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [{ message: { content: '{"score": 82, "summary": "Good call.", "strengths": ["Clear opening"], "improvements": ["Ask about budget"]}' } }],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const coach = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: { scenario: 'final_expense', message: 'Hi, this is Walter from Aqtively.', history: [] },
    });
    expect(coach.statusCode).toBe(200);
    expect(coach.json().reply).toBe('Who is this?');

    const score = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { scenario: 'final_expense', transcript: 'Agent: Hi, this is Walter. Prospect: Who is this?' },
    });
    expect(score.statusCode).toBe(200);
    expect(score.json()).toEqual({
      score: 82, summary: 'Good call.', strengths: ['Clear opening'], improvements: ['Ask about budget'],
      rubric: [], compliance_flags: [], missed_opportunities: [], better_response: '',
      next_drill: 'Ask about budget', next_scenario: null, sources: [],
      model: 'gpt-4o-mini', model_id: 'custom:gpt-4o-mini', session_id: expect.any(String), certifications_earned: [],
    });
  });

  it('uses free models in turn and moves to the next model on a free-limit error', async () => {
    process.env.OPENROUTER_API_KEY = 'or-key';
    process.env.GROQ_API_KEY = 'groq-key';
    let openrouterLimited = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith('/api/v1/models')) {
        // Live OpenRouter model list: only free text models become defaults, paid and image models are skipped.
        return jsonResponse({
          data: [
            { id: 'vendor/one:free', name: 'Vendor One (free)', architecture: { output_modalities: ['text'] } },
            { id: 'vendor/two:free', name: 'Vendor Two (free)', architecture: { output_modalities: ['text'] } },
            { id: 'vendor/paid', name: 'Vendor Paid', architecture: { output_modalities: ['text'] } },
            { id: 'vendor/image:free', name: 'Image only', architecture: { output_modalities: ['image'] } },
          ],
        });
      }
      if (String(url).includes('openrouter.ai')) {
        if (openrouterLimited) return jsonResponse({ error: { message: 'rate limit' } }, 429);
        return jsonResponse({ choices: [{ message: { content: 'From OpenRouter' } }] });
      }
      return jsonResponse({ choices: [{ message: { content: 'From Groq' } }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const status = await app.inject({ method: 'GET', url: '/api/ai/status', headers: { cookie } });
    expect(status.json().configured).toBe(true);
    expect(status.json().free_count).toBe(4);
    const ids = (status.json().models as { id: string; free: boolean }[]).map((m) => m.id);
    expect(ids).toContain('openrouter:vendor/one:free');
    expect(ids).toContain('openrouter:vendor/two:free');
    expect(ids).not.toContain('openrouter:vendor/paid');
    expect(ids).not.toContain('openrouter:vendor/image:free');
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/api/v1/models'))).toBe(true);
    const nextBefore = status.json().model as string;

    const ask = () =>
      app.inject({ method: 'POST', url: '/api/ai/assistant', headers: { cookie }, payload: { question: 'How many leads?' } });

    // Two calls in a row use two different free models.
    const first = await ask();
    const second = await ask();
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    const m1 = first.json().model_id as string;
    const m2 = second.json().model_id as string;
    expect(m1).not.toBe(m2);
    expect(m1.startsWith('openrouter:') || m1.startsWith('groq:')).toBe(true);

    // The status "next model" moves with the rotation.
    const statusAfter = await app.inject({ method: 'GET', url: '/api/ai/status', headers: { cookie } });
    expect(statusAfter.json().model).not.toBe(nextBefore);

    // Pin an OpenRouter model while OpenRouter is rate limited: the router falls back to Groq.
    openrouterLimited = true;
    const pinned = await app.inject({
      method: 'POST',
      url: '/api/ai/assistant',
      headers: { cookie },
      payload: { question: 'How many leads?', model: 'openrouter:vendor/two:free' },
    });
    expect(pinned.statusCode).toBe(200);
    expect(String(pinned.json().model_id)).toMatch(/^groq:/);
    expect(pinned.json().answer).toBe('From Groq');
  });

  it('includes Claude when an Anthropic key is set and lets the user pick it', async () => {
    process.env.ANTHROPIC_API_KEY = 'ant-key';
    const fetchMock = vi.fn(async (url: string, init?: { body?: string; headers?: Record<string, string> }) => {
      expect(String(url)).toContain('api.anthropic.com/v1/messages');
      expect(init?.headers?.['x-api-key']).toBe('ant-key');
      const body = JSON.parse(String(init?.body)) as { model: string; system?: string; messages: { role: string }[] };
      expect(body.model).toBe('claude-sonnet-5');
      expect(body.system ?? '').toContain('Aqtively CRM');
      expect(body.messages[0].role).toBe('user');
      return jsonResponse({ content: [{ type: 'text', text: 'Claude here.' }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const status = await app.inject({ method: 'GET', url: '/api/ai/status', headers: { cookie } });
    const models = status.json().models as { id: string; label: string; free: boolean }[];
    expect(models.some((m) => m.id === 'anthropic:claude-sonnet-5' && !m.free)).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/assistant',
      headers: { cookie },
      payload: { question: 'Hello?', model: 'anthropic:claude-sonnet-5' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ answer: 'Claude here.', model: 'Claude Sonnet 5', model_id: 'anthropic:claude-sonnet-5' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to a paid model when every free model is limited', async () => {
    process.env.OPENROUTER_API_KEY = 'or-key';
    process.env.OPENROUTER_MODELS = 'vendor/fallback:free';
    process.env.ANTHROPIC_API_KEY = 'ant-key';
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('openrouter.ai')) {
        return jsonResponse({ error: { message: 'rate limit' } }, 429);
      }
      return jsonResponse({ content: [{ type: 'text', text: 'Paid fallback answer.' }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: { scenario: 'final_expense', message: 'Hello there.', history: [] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toBe('Paid fallback answer.');
    expect(String(res.json().model_id)).toMatch(/^anthropic:/);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('openrouter.ai'))).toBe(true);
  });

  it('returns a clear error when the AI provider fails', async () => {
    process.env.AI_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'bad' }, 500)));
    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { transcript: 'Agent: Hello there. Prospect: Hi.' },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe('ai_unavailable');
  });
});
