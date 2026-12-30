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

let app: FastifyInstance;
let cookie = '';

const uuid = () => crypto.randomUUID();

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const DOC_TEXT =
  'Final expense insurance is a small whole life policy. It covers funeral costs and final bills. ' +
  'The death benefit usually stays level for life, and premiums do not go up. ' +
  'Underwriting often uses a short health questionnaire instead of a medical exam.';

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [uuid(), TENANT_A, OWNER_EMAIL, await hashPassword(OWNER_PASSWORD)],
  );
  const source = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [source, TENANT_A],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

async function addLead(): Promise<string> {
  const source = await db.query("select id from lead_sources where tenant_id = $1 and source_key = 'website_main'", [TENANT_A]);
  const personId = uuid();
  const leadId = uuid();
  await db.query(
    `INSERT INTO persons (id, tenant_id, first_name, last_name, phone_e164, city, state, email)
     VALUES ($1, $2, 'Maria', 'Lopez', '+18135550142', 'Tampa', 'FL', $3)`,
    [personId, TENANT_A, `${personId}@example.com`],
  );
  await db.query(
    `INSERT INTO leads (id, tenant_id, person_id, lead_source_id, score, status, product_interest)
     VALUES ($1, $2, $3, $4, 70, 'new', 'final_expense')`,
    [leadId, TENANT_A, personId, source.rows[0].id],
  );
  return leadId;
}

async function addDoc(payload: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/kb/documents',
    headers: { cookie },
    payload: { title: 'Final Expense Guide', source: 'Carrier PDF', text: DOC_TEXT, ...payload },
  });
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

describe('knowledge base', () => {
  it('adds, lists and deletes documents with validation and audit rows', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/kb/documents' })).statusCode).toBe(401);

    const bad = await addDoc({ text: 'too short' });
    expect(bad.statusCode).toBe(422);

    const added = await addDoc();
    expect(added.statusCode).toBe(201);
    const doc = added.json().document;
    expect(doc.title).toBe('Final Expense Guide');
    expect(doc.chunk_count).toBeGreaterThanOrEqual(1);

    const list = await app.inject({ method: 'GET', url: '/api/kb/documents', headers: { cookie } });
    expect(list.json().documents).toHaveLength(1);
    expect(list.json().chunks).toBe(doc.chunk_count);

    const del = await app.inject({ method: 'DELETE', url: `/api/kb/documents/${doc.id}`, headers: { cookie } });
    expect(del.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/kb/documents', headers: { cookie } });
    expect(after.json().documents).toHaveLength(0);
    expect(after.json().chunks).toBe(0);

    const audit = await db.query("select action from audit_events where action like 'kb.%' order by action");
    expect(audit.rows.map((r) => r.action)).toEqual(['kb.document_added', 'kb.document_deleted']);
  });
});

describe('study coach, custom role-play and grounded feedback', () => {
  it('answers study questions only from the library, with sources and a model name', async () => {
    process.env.AI_API_KEY = 'test-key';
    await addDoc();
    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({ choices: [{ message: { content: 'Final expense is a small whole life policy [1].' } }] });
      }),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/study',
      headers: { cookie },
      payload: { question: 'What is final expense insurance?' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().answer).toContain('small whole life policy');
    expect(res.json().sources).toEqual([{ document_id: expect.any(String), title: 'Final Expense Guide' }]);
    expect(res.json().model).toBe('gpt-4o-mini');
    expect(sentBody).not.toBeNull();
    const system = sentBody!.messages[0].content;
    expect(system).toContain('REFERENCE LIBRARY');
    expect(system).toContain('funeral costs');
    expect(system).toContain('ONLY from the reference library');

    const audit = await db.query("select 1 from audit_events where action = 'ai.study_asked'");
    expect(audit.rowCount).toBe(1);
  });

  it('says the library has no answer when nothing matches, without calling the AI', async () => {
    process.env.AI_API_KEY = 'test-key';
    const fetchMock = vi.fn(async () => jsonResponse({ choices: [{ message: { content: 'Should not be called' } }] }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/study',
      headers: { cookie },
      payload: { question: 'What is the commission split for annuities?' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().sources).toEqual([]);
    expect(res.json().answer).toContain('could not find this in the knowledge library');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires AI to be configured', async () => {
    await addDoc();
    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/study',
      headers: { cookie },
      payload: { question: 'What is final expense insurance?' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('ai_not_configured');
  });

  it('runs a role-play with a custom scenario and checks feedback against the library', async () => {
    process.env.AI_API_KEY = 'test-key';
    await addDoc();
    const bodies: { model: string; messages: { role: string; content: string }[] }[] = [];
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_url: string, init?: { body?: string }) => {
        bodies.push(JSON.parse(String(init?.body)));
        return jsonResponse({ choices: [{ message: { content: 'I am 70 and live on Social Security. What does it cost?' } }] });
      })
      .mockImplementationOnce(async (_url: string, init?: { body?: string }) => {
        bodies.push(JSON.parse(String(init?.body)));
        return jsonResponse({
          choices: [{ message: { content: '{"score": 80, "summary": "Good call.", "strengths": ["Clear"], "improvements": ["Ask budget"]}' } }],
        });
      });
    vi.stubGlobal('fetch', fetchMock);

    const coach = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: {
        custom_scenario: 'A 70-year-old widow on Social Security who wants to cover funeral costs.',
        message: 'Hi, this is Walter from Aqtively.',
        history: [],
      },
    });
    expect(coach.statusCode).toBe(200);
    expect(coach.json().reply).toContain('70 and live on Social Security');
    expect(bodies[0].messages[0].content).toContain('70-year-old widow');

    const score = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: {
        custom_scenario: 'A 70-year-old widow on Social Security.',
        transcript: 'Agent: Do you have final expense coverage? Prospect: No, I want to cover funeral costs for my kids.',
      },
    });
    expect(score.statusCode).toBe(200);
    expect(score.json().score).toBe(80);
    const scoreSystem = bodies[1].messages[0].content;
    expect(scoreSystem).toContain('Reference library');
    expect(scoreSystem).toContain('funeral costs');
  });
});

describe('live call copilot', () => {
  it('suggests the next line from the transcript, lead and library, and writes an audit row', async () => {
    process.env.AI_API_KEY = 'test-key';
    const leadId = await addLead();
    await addDoc();
    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content:
                  '{"suggest":"Maria, final expense is a small whole life policy, and premiums stay level.","objection":"Price","next_question":"What monthly amount feels comfortable?","why":"She asked what it costs."}',
              },
            },
          ],
        });
      }),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/live-suggest',
      headers: { cookie },
      payload: {
        lead_id: leadId,
        transcript: [
          { text: 'Hi Maria, this is Walter from Aqtively.' },
          { text: 'How much is final expense? I am worried about funeral costs.' },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      suggest: 'Maria, final expense is a small whole life policy, and premiums stay level.',
      objection: 'Price',
      next_question: 'What monthly amount feels comfortable?',
      why: 'She asked what it costs.',
      model: 'gpt-4o-mini',
    });
    expect(res.json().sources).toEqual([{ document_id: expect.any(String), title: 'Final Expense Guide' }]);
    expect(sentBody).not.toBeNull();
    const system = sentBody!.messages[0].content;
    expect(system).toContain('LIVE call');
    expect(system).toContain('REFERENCE LIBRARY');
    const user = sentBody!.messages[1].content;
    expect(user).toContain('Maria Lopez');
    expect(user).toContain('final expense');

    const audit = await db.query("select 1 from audit_events where action = 'ai.live_suggested'");
    expect(audit.rowCount).toBe(1);

    // Plain text from a model is still usable as a suggestion.
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ choices: [{ message: { content: 'Ask about her monthly budget.' } }] })));
    const plain = await app.inject({
      method: 'POST',
      url: '/api/ai/live-suggest',
      headers: { cookie },
      payload: { transcript: [{ text: 'It is too expensive.' }] },
    });
    expect(plain.statusCode).toBe(200);
    expect(plain.json().suggest).toBe('Ask about her monthly budget.');
    expect(plain.json().objection).toBe('');
  });

  it('validates input, lead ownership and login', async () => {
    process.env.AI_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ choices: [{ message: { content: '{"suggest":"OK"}' } }] })));

    expect(
      (await app.inject({ method: 'POST', url: '/api/ai/live-suggest', payload: { transcript: [{ text: 'Hello' }] } })).statusCode,
    ).toBe(401);

    const empty = await app.inject({ method: 'POST', url: '/api/ai/live-suggest', headers: { cookie }, payload: { transcript: [] } });
    expect(empty.statusCode).toBe(422);

    const missingLead = await app.inject({
      method: 'POST',
      url: '/api/ai/live-suggest',
      headers: { cookie },
      payload: { lead_id: uuid(), transcript: [{ text: 'Hello there' }] },
    });
    expect(missingLead.statusCode).toBe(404);
  });
});
