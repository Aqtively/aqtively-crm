import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
let agentCookie = '';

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
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Agent', 'agent')`,
    [uuid(), TENANT_A, AGENT_EMAIL, await hashPassword(PASSWORD)],
  );
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

function stubAi(content: string | ((body: any) => string)): any[] {
  const bodies: any[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const text = typeof content === 'function' ? content(body) : content;
      return jsonResponse({ choices: [{ message: { content: text } }] });
    }),
  );
  return bodies;
}

function putDraft(kind: string, key: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'PUT', url: `/api/coach/control/items/${kind}/${key}`, headers: { cookie }, payload });
}

function publish(kind: string, key: string) {
  return app.inject({ method: 'POST', url: `/api/coach/control/items/${kind}/${key}/publish`, headers: { cookie } });
}

function listScenarios(c = agentCookie) {
  return app.inject({ method: 'GET', url: '/api/coach/scenarios', headers: { cookie: c } });
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

beforeEach(async () => {
  process.env.AI_API_KEY = 'test-key';
  await resetDb();
  cookie = await login(OWNER_EMAIL);
  agentCookie = await login(AGENT_EMAIL);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AI_API_KEY;
});

describe('roleplay v2: persona fields and expert difficulty', () => {
  it('uses the structured persona and expert level in role-play', async () => {
    // Create a scenario with the new persona and evaluation fields.
    const created = await putDraft('scenario', 'owner_review', {
      title: 'Business owner review',
      body: 'A small business owner reviews key person coverage with the agent.',
      meta: {
        category: 'sales',
        product: 'key_person',
        personality: 'Highly analytical and direct',
        communication_style: 'Fast, interrupts often',
        emotional_state: 'Cautious',
        insurance_knowledge: 'Knows the basics',
        buying_signals: 'Asks about coverage amount and price',
        objectives: 'Test clear discovery',
        evaluation_criteria: 'Discovery and accuracy',
      },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().draft.meta.personality).toBe('Highly analytical and direct');
    expect((await publish('scenario', 'owner_review')).statusCode).toBe(200);

    const bodies = stubAi('Who is this?');
    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie: agentCookie },
      payload: { scenario: 'owner_review', difficulty: 'expert', message: 'Hi, this is Walt from Aqtively Life.' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toBe('Who is this?');
    const system = bodies[0].messages[0].content as string;
    expect(system).toContain('Difficulty: expert');
    expect(system).toContain('seasoned, analytical shopper');
    expect(system).toContain('Personality: Highly analytical and direct');
    expect(system).toContain('Buying signals: Asks about coverage amount and price');
    expect(system).toContain('Evaluation criteria: Discovery and accuracy');

    // Unknown difficulty is still rejected.
    const bad = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie: agentCookie },
      payload: { scenario: 'owner_review', difficulty: 'legendary', message: 'Hello there.' },
    });
    expect(bad.statusCode).toBe(422);
  });

  it('rejects a scenario with no text', async () => {
    const res = await putDraft('scenario', 'empty_one', { title: 'Empty', body: 'x', meta: {} });
    expect(res.statusCode).toBe(422);
  });
});

describe('team scenarios', () => {
  it('lets an admin share a saved scenario with agents', async () => {
    const saved = await app.inject({
      method: 'POST',
      url: '/api/coach/scenarios',
      headers: { cookie },
      payload: {
        name: 'Price talk',
        scenario: 'A prospect who pushes back on price.',
        difficulty: 'expert',
        persona: { name: 'Dana', age: 47, occupation: 'Teacher', personality: 'Direct' },
      },
    });
    expect(saved.statusCode).toBe(201);
    const sc = saved.json().scenario;
    expect(sc.is_shared).toBe(false);
    expect(sc.persona.personality).toBe('Direct');

    // Agents cannot share.
    const denied = await app.inject({
      method: 'POST',
      url: `/api/coach/scenarios/${sc.id}/share`,
      headers: { cookie: agentCookie },
      payload: { shared: true },
    });
    expect(denied.statusCode).toBe(403);

    // Owner shares it.
    const shared = await app.inject({
      method: 'POST',
      url: `/api/coach/scenarios/${sc.id}/share`,
      headers: { cookie },
      payload: { shared: true },
    });
    expect(shared.statusCode).toBe(200);
    expect(shared.json().shared).toBe(true);

    const agentList = await listScenarios();
    expect(agentList.statusCode).toBe(200);
    const seen = (agentList.json().scenarios as any[]).find((s) => s.id === sc.id);
    expect(seen).toBeTruthy();
    expect(seen.is_shared).toBe(true);
    expect(seen.owner_name).toBe('Test Owner');

    // An agent cannot delete a scenario owned by someone else.
    const del = await app.inject({ method: 'DELETE', url: `/api/coach/scenarios/${sc.id}`, headers: { cookie: agentCookie } });
    expect(del.statusCode).toBe(404);

    // Owner stops sharing: the agent no longer sees it.
    const unshared = await app.inject({
      method: 'POST',
      url: `/api/coach/scenarios/${sc.id}/share`,
      headers: { cookie },
      payload: { shared: false },
    });
    expect(unshared.statusCode).toBe(200);
    const after = await listScenarios();
    expect((after.json().scenarios as any[]).some((s) => s.id === sc.id)).toBe(false);
  });
});

describe('roleplay report: missed questions, wrong statements and exercises', () => {
  it('saves and returns the full report for a scored call', async () => {
    const bodies = stubAi(
      JSON.stringify({
        score: 76,
        summary: 'Solid call.',
        strengths: ['Clear opening'],
        improvements: ['Ask about budget'],
        rubric: [{ key: 'opening', score: 8, note: 'Clear' }],
        compliance_flags: [],
        missed_opportunities: ['Did not ask about other policies'],
        better_response: 'Can I ask what monthly amount feels right?',
        missed_questions: ['What is your monthly budget?', 'Who else depends on your income?'],
        wrong_statements: ['Said the plan covers everything.'],
        closing_effectiveness: 'Weak close: no date set.',
        exercises: ['Practice a budget question.'],
      }),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie: agentCookie },
      payload: {
        source: 'transcript',
        scenario: 'final_expense',
        transcript: 'Agent: Hi, this is Walt from Aqtively Life. Prospect: I need help with funeral costs.',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.missed_questions).toEqual(['What is your monthly budget?', 'Who else depends on your income?']);
    expect(body.wrong_statements).toEqual(['Said the plan covers everything.']);
    expect(body.closing_effectiveness).toBe('Weak close: no date set.');
    expect(body.exercises).toHaveLength(3);
    expect(body.exercises[0]).toBe('Practice a budget question.');
    // The scoring prompt asks for the new report keys.
    expect(bodies[0].messages[0].content).toContain('"missed_questions"');
    expect(bodies[0].messages[0].content).toContain('"exercises"');

    // The saved session returns the same report fields.
    const detail = await app.inject({ method: 'GET', url: `/api/coach/sessions/${body.session_id}`, headers: { cookie: agentCookie } });
    expect(detail.statusCode).toBe(200);
    const session = detail.json().session;
    expect(session.missed_questions).toHaveLength(2);
    expect(session.wrong_statements).toHaveLength(1);
    expect(session.closing_effectiveness).toBe('Weak close: no date set.');
    expect(session.exercises).toHaveLength(3);
  });
});

describe('objection trainer', () => {
  it('seeds 13 categories and objections with all eight fields', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/coach/objections', headers: { cookie: agentCookie } });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.categories).toHaveLength(13);
    expect(data.objections.length).toBeGreaterThanOrEqual(13);
    expect(data.pass_score).toBe(8);
    expect(data.passed).toEqual([]);
    for (const o of data.objections) {
      for (const f of ['meaning', 'avoid', 'response', 'alternative', 'follow_up', 'principle', 'next_step', 'compliance']) {
        expect(typeof o[f]).toBe('string');
        expect(o[f].length).toBeGreaterThan(0);
      }
      expect(data.categories.some((c: any) => c.key === o.category)).toBe(true);
    }
  });

  it('repeats until the agent reaches the pass mark, then marks proficiency', async () => {
    const key = 'too_expensive';
    stubAi(JSON.stringify({ reply: 'I still think it costs too much.', score: 6, feedback: 'You went straight to price.', tip: 'Ask a question first.' }));
    const first = await app.inject({
      method: 'POST',
      url: '/api/coach/objections/drill',
      headers: { cookie: agentCookie },
      payload: { key, message: 'It is affordable for most families.' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().score).toBe(6);
    expect(first.json().passed).toBe(false);
    expect(first.json().pass_score).toBe(8);
    expect(first.json().reply).toContain('costs too much');

    let progress = await app.inject({ method: 'GET', url: '/api/coach/objections', headers: { cookie: agentCookie } });
    expect(progress.json().passed).toEqual([]);

    stubAi(JSON.stringify({ reply: 'That makes sense. What would the monthly cost be?', score: 8, feedback: 'Good question.', tip: 'Keep it up.' }));
    const second = await app.inject({
      method: 'POST',
      url: '/api/coach/objections/drill',
      headers: { cookie: agentCookie },
      payload: { key, message: 'What monthly amount would feel comfortable for you?' },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().passed).toBe(true);

    progress = await app.inject({ method: 'GET', url: '/api/coach/objections', headers: { cookie: agentCookie } });
    expect(progress.json().passed).toContain(key);

    // Unknown objection key is a 404.
    const missing = await app.inject({
      method: 'POST',
      url: '/api/coach/objections/drill',
      headers: { cookie: agentCookie },
      payload: { key: 'not_a_real_objection', message: 'Hello there.' },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('lets an admin edit an objection and the pass score, then uses the published values', async () => {
    const edit = await putDraft('objection', 'too_expensive', {
      title: 'Price objection',
      body: 'That sounds good, but I think it is too expensive for my budget right now.',
      meta: {
        category: 'price',
        meaning: 'The prospect may not see the value yet.',
        avoid: 'Do not cut the price.',
        response: 'CUSTOM RESPONSE: What monthly amount feels comfortable?',
        alternative: 'Before we talk about cost, what changed today?',
        follow_up: 'What budget did you have in mind?',
        principle: 'Value before price.',
        next_step: 'Set a short review.',
        compliance: 'Do not promise a price.',
      },
    });
    expect(edit.statusCode).toBe(200);
    expect((await publish('objection', 'too_expensive')).statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/coach/objections', headers: { cookie: agentCookie } });
    const obj = (list.json().objections as any[]).find((o) => o.key === 'too_expensive');
    expect(obj.response).toContain('CUSTOM RESPONSE');

    // Raise the pass mark to 9: a score of 8 now fails.
    const set = await putDraft('setting', 'objection', { meta: { pass_score: 9 } });
    expect(set.statusCode).toBe(200);
    expect((await publish('setting', 'objection')).statusCode).toBe(200);

    stubAi(JSON.stringify({ reply: 'Maybe.', score: 8, feedback: 'Almost.', tip: 'Try again.' }));
    const drill = await app.inject({
      method: 'POST',
      url: '/api/coach/objections/drill',
      headers: { cookie: agentCookie },
      payload: { key: 'too_expensive', message: 'What monthly amount feels comfortable?' },
    });
    expect(drill.statusCode).toBe(200);
    expect(drill.json().pass_score).toBe(9);
    expect(drill.json().passed).toBe(false);
  });

  it('validates a new objection and a new category through the control center', async () => {
    const bad = await putDraft('objection', 'no_fields', { title: 'Bad one', body: 'I do not want it.', meta: { category: 'price' } });
    expect(bad.statusCode).toBe(422);

    const cat = await putDraft('objection_category', 'final_expense', { title: 'Final expense worries', body: 'Worries about funeral costs.' });
    expect(cat.statusCode).toBe(200);
    expect((await publish('objection_category', 'final_expense')).statusCode).toBe(200);

    const ok = await putDraft('objection', 'funeral_help', {
      title: 'Funeral cost worry',
      body: 'I do not want my children to pay for my funeral.',
      meta: {
        category: 'final_expense',
        meaning: 'The prospect wants to protect family from costs.',
        response: 'Would it help to look at a small policy made for final costs?',
      },
    });
    expect(ok.statusCode).toBe(200);
    expect((await publish('objection', 'funeral_help')).statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/api/coach/objections', headers: { cookie: agentCookie } });
    expect((list.json().objections as any[]).some((o) => o.key === 'funeral_help' && o.category === 'final_expense')).toBe(true);
  });
});
