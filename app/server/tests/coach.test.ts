import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { COACH_SCENARIOS } from '../src/schemas.js';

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
                  '{"cue":"Ask about her monthly budget","suggest":"Maria, final expense is a small whole life policy, and premiums stay level.","objection":"Price","next_question":"What monthly amount feels comfortable?","why":"She asked what it costs."}',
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
      cue: 'Ask about her monthly budget',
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
    expect(plain.json().cue).toBe('');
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

describe('elite coach: scenarios, rubric scoring and progress', () => {
  it('runs new scenarios with a difficulty level and grounds the prospect on the library', async () => {
    process.env.AI_API_KEY = 'test-key';
    await addDoc();
    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({ choices: [{ message: { content: 'Who is this? I am at work.' } }] });
      }),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: {
        scenario: 'cold_call',
        difficulty: 'hard',
        message: 'Hi, this is Walter with Aqtively about life insurance. Do you have a minute?',
        history: [],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(sentBody).not.toBeNull();
    const system = sentBody!.messages[0].content;
    expect(system).toContain('You are the CUSTOMER');
    expect(system).toContain('You are NOT the agent');
    expect(system).toContain('Your first reply must be your own greeting as the customer');
    expect(sentBody!.messages[1].content).toMatch(/^AGENT \(the insurance agent\): Hi, this is Walter/);
    expect(system).toContain('did not expect your call');
    expect(system).toContain('Difficulty: hard');
    expect(system).toContain('skeptical and busy');
    expect(system).toContain('Reference facts');
    expect(system).toContain('funeral costs');

    const bad = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: { scenario: 'cold_call', difficulty: 'extreme', message: 'Hello there', history: [] },
    });
    expect(bad.statusCode).toBe(422);
  });

  it('scores with a rubric, compliance flags and a stronger line, then saves progress per agent', async () => {
    process.env.AI_API_KEY = 'test-key';
    await addDoc();
    let scoreBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        scoreBody = JSON.parse(String(init?.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  score: 84,
                  summary: 'Solid call with weak discovery.',
                  strengths: ['Clear opening'],
                  improvements: ['Ask about budget earlier'],
                  rubric: [
                    { key: 'opening', score: 8, note: 'Clear intro.' },
                    { key: 'discovery', score: 5, note: 'Skipped budget questions.' },
                    { key: 'accuracy', score: 8, note: 'Accurate.' },
                    { key: 'objections', score: 7, note: 'Good pause.' },
                    { key: 'compliance', score: 9, note: 'No promises.' },
                    { key: 'next_step', score: 6, note: 'Vague time.' },
                  ],
                  compliance_flags: [
                    { severity: 'medium', issue: 'Did not state the agency name.', fix: 'State your name and agency at the start.' },
                  ],
                  missed_opportunities: ['Did not ask about other policies'],
                  better_response: 'Before we talk price, can I ask what monthly amount feels comfortable?',
                }),
              },
            },
          ],
        });
      }),
    );

    const scored = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: {
        scenario: 'final_expense',
        difficulty: 'normal',
        source: 'roleplay',
        transcript: 'Agent: Hi, this is Walter. Prospect: I need help with funeral costs for my family.',
      },
    });
    expect(scored.statusCode).toBe(200);
    const body = scored.json();
    expect(body.score).toBe(84);
    expect(body.rubric).toHaveLength(6);
    expect(body.rubric[1]).toEqual({ key: 'discovery', score: 5, note: 'Skipped budget questions.' });
    expect(body.compliance_flags).toEqual([
      { severity: 'medium', issue: 'Did not state the agency name.', fix: 'State your name and agency at the start.' },
    ]);
    expect(body.missed_opportunities).toEqual(['Did not ask about other policies']);
    expect(body.better_response).toContain('monthly amount');
    expect(body.next_scenario).toBe('policy_review');
    expect(body.next_drill).toBe('Skipped budget questions.');
    expect(body.sources).toEqual([{ document_id: expect.any(String), title: 'Final Expense Guide' }]);
    expect(body.session_id).toEqual(expect.any(String));
    expect(scoreBody).not.toBeNull();
    const system = scoreBody!.messages[0].content;
    expect(system).toContain('6-point rubric');
    expect(system).toContain('compliance_flags');
    expect(system).toContain('Reference library');

    expect((await app.inject({ method: 'GET', url: '/api/coach/progress' })).statusCode).toBe(401);
    const progress = await app.inject({ method: 'GET', url: '/api/coach/progress', headers: { cookie } });
    expect(progress.statusCode).toBe(200);
    const p = progress.json();
    expect(p.totals).toMatchObject({ sessions: 1, avg_score: 84, best_score: 84, last_score: 84, streak_days: 1, high_flags_recent: 0 });
    expect(p.readiness).toBe('ready');
    expect(p.skills).toHaveLength(6);
    expect(p.skills.find((s: { key: string }) => s.key === 'discovery')).toMatchObject({ avg: 5, count: 1 });
    expect(p.drills[0]).toEqual({ scenario: 'policy_review', skill: 'discovery', score: 5 });
    expect(p.trend).toHaveLength(1);
    expect(p.recent[0]).toMatchObject({ score: 84, scenario: 'final_expense', source: 'roleplay' });

    // A second agent sees only their own progress.
    const otherEmail = 'agent2@test.local';
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, 'Agent Two', 'agent')`,
      [uuid(), TENANT_A, otherEmail, await hashPassword(OWNER_PASSWORD)],
    );
    const otherLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: otherEmail, password: OWNER_PASSWORD } });
    const raw = otherLogin.headers['set-cookie'];
    const otherCookie = (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
    const other = await app.inject({ method: 'GET', url: '/api/coach/progress', headers: { cookie: otherCookie } });
    expect(other.statusCode).toBe(200);
    expect(other.json().totals.sessions).toBe(0);
    expect(other.json().readiness).toBe('not_ready');
    expect(other.json().drills[0]).toEqual({ scenario: 'cold_call', skill: 'opening', score: null });
  });

  it('accepts every coach scenario', async () => {
    process.env.AI_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ choices: [{ message: { content: 'Tell me more.' } }] })));
    expect(COACH_SCENARIOS).toHaveLength(28);
    for (const scenario of COACH_SCENARIOS) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/ai/coach',
        headers: { cookie },
        payload: { scenario, message: 'Hello, this is Walter from Aqtively.', history: [] },
      });
      expect(res.statusCode, scenario).toBe(200);
    }
  });
});

describe('case assistant', () => {
  it('reviews a client case against the library and reports carrier options only from it', async () => {
    process.env.AI_API_KEY = 'test-key';
    await addDoc({
      title: 'Carrier Underwriting Guide: Acme Life',
      source: 'Carrier guide 2026',
      text:
        'Acme Life offers final expense whole life coverage for ages 50 to 85 in Florida. ' +
        'High blood pressure controlled with medicine is usually accepted. ' +
        'Final expense policies use a short health questionnaire and no medical exam.',
    });
    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: '62-year-old in Florida with controlled blood pressure.',
                  product_fit: 'Final expense whole life fits the funeral cost goal.',
                  carrier_options: [
                    { carrier: 'Acme Life', fit: 'strong', why: 'Guide accepts controlled blood pressure at ages 50 to 85.', watch_out: 'Confirm state availability.' },
                  ],
                  health_notes: ['Ask about all medications and recent hospital visits.'],
                  missing_info: ['Height and weight'],
                  next_steps: ['Confirm height and weight', 'Run a carrier check', 'Book the application call'],
                  compliance_notes: ['Do not promise approval.'],
                }),
              },
            },
          ],
        });
      }),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/case',
      headers: { cookie },
      payload: {
        age: 62,
        state: 'fl',
        tobacco: 'no',
        health_conditions: 'high blood pressure controlled with medicine',
        product_type: 'final_expense',
        coverage_amount: '$15,000',
        budget: '$70',
        goal: 'cover funeral costs',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.summary).toContain('62-year-old');
    expect(body.product_fit).toContain('Final expense');
    // Carrier options now come from the shared Carrier Match guide (starter carriers), not from the AI text.
    expect(body.carrier_options.map((c: { carrier: string }) => c.carrier)).toEqual([
      'Foresters Financial', 'Mutual of Omaha', 'Royal Neighbors of America', 'Transamerica',
    ]);
    expect(body.carrier_options[0]).toMatchObject({ fit: 'strong', underwriting: 'simplified', monthly_premium: null });
    expect(body.carrier_options.map((c: { carrier: string }) => c.carrier)).not.toContain('Acme Life');
    expect(body.guide_total).toBe(6);
    expect(body.guide_conditions).toEqual(['High blood pressure']);
    expect(body.guide_declined).toEqual([]);
    expect(body.health_notes).toEqual(['Ask about all medications and recent hospital visits.']);
    expect(body.missing_info).toEqual(['Height and weight']);
    expect(body.next_steps).toHaveLength(3);
    expect(body.compliance_notes).toEqual(['Do not promise approval.']);
    expect(body.sources).toEqual([{ document_id: expect.any(String), title: 'Carrier Underwriting Guide: Acme Life' }]);
    expect(body.model).toBe('gpt-4o-mini');
    expect(sentBody).not.toBeNull();
    const system = sentBody!.messages[0].content;
    expect(system).toContain('REFERENCE LIBRARY');
    expect(system).toContain('CARRIER GUIDE MATCH');
    expect(system).toContain('ONLY from the guide matches');
    expect(system).toContain('Mutual of Omaha');
    expect(system).toContain('carrier_options');
    const user = sentBody!.messages[1].content;
    expect(user).toContain('Age: 62');
    expect(user).toContain('State: FL');
    expect(user).toContain('high blood pressure');

    const audit = await db.query("select after from audit_events where action = 'ai.case_reviewed'");
    expect(audit.rowCount).toBe(1);
    expect(String(audit.rows[0].after)).not.toContain('blood pressure');
  });

  it('validates input, login and lead ownership', async () => {
    process.env.AI_API_KEY = 'test-key';
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ choices: [{ message: { content: '{"summary":"OK"}' } }] })));

    expect((await app.inject({ method: 'POST', url: '/api/ai/case', payload: { age: 40 } })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url: '/api/ai/case', headers: { cookie }, payload: { age: 17 } })).statusCode,
    ).toBe(422);
    expect(
      (await app.inject({ method: 'POST', url: '/api/ai/case', headers: { cookie }, payload: { age: 40, tobacco: 'maybe' } })).statusCode,
    ).toBe(422);
    const missingLead = await app.inject({
      method: 'POST',
      url: '/api/ai/case',
      headers: { cookie },
      payload: { lead_id: uuid(), age: 40 },
    });
    expect(missingLead.statusCode).toBe(404);
  });
});

describe('coach studio: scenario builder, saved scenarios, line coach and plan', () => {
  it('builds a prospect with AI, saves, lists and deletes saved scenarios per agent', async () => {
    process.env.AI_API_KEY = 'test-key';
    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  name: 'Ray Carter',
                  age: 58,
                  occupation: 'Truck driver',
                  location: 'Tampa, FL',
                  family: 'Married, two adult children',
                  situation: 'Ray wants to cover funeral costs so his children do not pay.',
                  goal: 'Cover funeral costs',
                  main_objection: 'Says every policy costs too much',
                  opening_line: 'Who is this? I am on the road right now.',
                }),
              },
            },
          ],
        });
      }),
    );

    const generated = await app.inject({
      method: 'POST',
      url: '/api/coach/scenarios/generate',
      headers: { cookie },
      payload: { idea: 'Truck driver, 58, wants funeral cover but says it costs too much', difficulty: 'hard', product: 'final_expense' },
    });
    expect(generated.statusCode).toBe(200);
    const gen = generated.json();
    expect(gen.persona).toMatchObject({ name: 'Ray Carter', age: 58, occupation: 'Truck driver', main_objection: 'Says every policy costs too much' });
    expect(gen.summary).toContain('Ray Carter, 58, Truck driver');
    expect(gen.summary.length).toBeLessThanOrEqual(500);
    expect(gen.difficulty).toBe('hard');
    expect(gen.model).toBe('gpt-4o-mini');
    expect(sentBody).not.toBeNull();
    expect(sentBody!.messages[1].content).toContain('Truck driver, 58');
    expect(sentBody!.messages[0].content).toContain('Write in English');

    const saved = await app.inject({
      method: 'POST',
      url: '/api/coach/scenarios',
      headers: { cookie },
      payload: {
        name: 'Truck driver price objection',
        scenario: gen.summary,
        difficulty: 'hard',
        persona: gen.persona,
      },
    });
    expect(saved.statusCode).toBe(201);
    const preset = saved.json().scenario;
    expect(preset).toMatchObject({ name: 'Truck driver price objection', difficulty: 'hard' });
    expect(preset.persona.name).toBe('Ray Carter');

    const list = await app.inject({ method: 'GET', url: '/api/coach/scenarios', headers: { cookie } });
    expect(list.json().scenarios).toHaveLength(1);
    expect(list.json().scenarios[0].id).toBe(preset.id);

    // Another agent sees no saved scenarios and cannot delete this one.
    const otherEmail = 'agent3@test.local';
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, 'Agent Three', 'agent')`,
      [uuid(), TENANT_A, otherEmail, await hashPassword(OWNER_PASSWORD)],
    );
    const otherLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: otherEmail, password: OWNER_PASSWORD } });
    const raw = otherLogin.headers['set-cookie'];
    const otherCookie = (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
    const otherList = await app.inject({ method: 'GET', url: '/api/coach/scenarios', headers: { cookie: otherCookie } });
    expect(otherList.json().scenarios).toHaveLength(0);
    const otherDel = await app.inject({ method: 'DELETE', url: `/api/coach/scenarios/${preset.id}`, headers: { cookie: otherCookie } });
    expect(otherDel.statusCode).toBe(404);

    const del = await app.inject({ method: 'DELETE', url: `/api/coach/scenarios/${preset.id}`, headers: { cookie } });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true });
    const after = await app.inject({ method: 'GET', url: '/api/coach/scenarios', headers: { cookie } });
    expect(after.json().scenarios).toHaveLength(0);

    const audit = await db.query("select action from audit_events where action like 'coach.scenario_%' order by action");
    expect(audit.rows.map((r) => r.action)).toEqual(['coach.scenario_deleted', 'coach.scenario_saved']);

    expect((await app.inject({ method: 'GET', url: '/api/coach/scenarios' })).statusCode).toBe(401);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/coach/scenarios',
      headers: { cookie },
      payload: { name: '', scenario: 'short' },
    });
    expect(bad.statusCode).toBe(422);
  });

  it('coaches one line with compliance-aware stronger options', async () => {
    process.env.AI_API_KEY = 'test-key';
    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  score: 4,
                  verdict: 'Clear ask, but the urgency is not true and it may pressure the client.',
                  strengths: ['Names the product'],
                  fixes: ['Remove the false deadline'],
                  stronger_lines: [
                    'Before we talk price, can I ask what monthly amount feels comfortable?',
                    'I can send you two options today so you can compare them with your wife.',
                  ],
                  why: 'It replaces pressure with a question and a clear next step.',
                }),
              },
            },
          ],
        });
      }),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/coach/line',
      headers: { cookie },
      payload: {
        line: 'You need to buy this policy today or the price goes up.',
        context: 'I need to talk to my wife first.',
        language: 'es',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ score: 4, model: 'gpt-4o-mini' });
    expect(res.json().stronger_lines).toHaveLength(2);
    expect(res.json().fixes).toEqual(['Remove the false deadline']);
    expect(sentBody).not.toBeNull();
    expect(sentBody!.messages[0].content).toContain('compliance risk');
    expect(sentBody!.messages[0].content).toContain('Write in Spanish');
    expect(sentBody!.messages[1].content).toContain('I need to talk to my wife first.');
    expect(sentBody!.messages[1].content).toContain('buy this policy today');

    expect((await app.inject({ method: 'POST', url: '/api/coach/line', payload: { line: 'Hello there' } })).statusCode).toBe(401);
    const short = await app.inject({ method: 'POST', url: '/api/coach/line', headers: { cookie }, payload: { line: 'Hi' } });
    expect(short.statusCode).toBe(422);
  });

  it('builds a personal coaching plan from saved sessions and audits it', async () => {
    process.env.AI_API_KEY = 'test-key';
    const userRes = await db.query('select id from users where tenant_id = $1 and email_normalized = $2', [TENANT_A, OWNER_EMAIL]);
    const userId = userRes.rows[0].id as string;
    await db.query(
      `INSERT INTO coach_sessions (id, tenant_id, user_id, source, scenario, difficulty, score, summary, rubric, compliance_flags, created_at)
       VALUES ($1, $2, $3, 'roleplay', 'final_expense', 'normal', 78, 'Good call, weak discovery.', $4, '[]', $5)`,
      [
        uuid(),
        TENANT_A,
        userId,
        JSON.stringify([
          { key: 'opening', score: 8, note: 'Clear intro.' },
          { key: 'discovery', score: 5, note: 'Skipped budget questions.' },
        ]),
        new Date().toISOString(),
      ],
    );

    let sentBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  headline: 'Sharpen discovery in three calls',
                  summary: 'You open well. Ask about budget before you present.',
                  focus: [
                    { skill: 'discovery', why: 'Average 5/10.', drill: 'policy_review', action: 'Ask the monthly budget question in the first two minutes.' },
                  ],
                  week: [
                    { day: 'Day 1', task: 'Run one policy review drill.' },
                    { day: 'Day 3', task: 'Score a real call.' },
                  ],
                  metrics: ['Discovery average above 7', 'Last 5 calls average above 80'],
                  note: 'Small daily reps win.',
                }),
              },
            },
          ],
        });
      }),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/coach/plan',
      headers: { cookie },
      payload: { focus: 'Ask better discovery questions' },
    });
    expect(res.statusCode).toBe(200);
    const plan = res.json();
    expect(plan).toMatchObject({ headline: 'Sharpen discovery in three calls', model: 'gpt-4o-mini' });
    expect(plan.focus[0]).toMatchObject({ skill: 'discovery', drill: 'policy_review' });
    expect(plan.week).toHaveLength(2);
    expect(plan.metrics).toHaveLength(2);
    expect(sentBody).not.toBeNull();
    const userContent = sentBody!.messages[1].content;
    expect(userContent).toContain('"sessions":1');
    expect(userContent).toContain('discovery');
    expect(userContent).toContain('Ask better discovery questions');

    const audit = await db.query("select 1 from audit_events where action = 'ai.coach_plan'");
    expect(audit.rowCount).toBe(1);

    // The plan is saved, so it survives a reload or tab switch.
    const savedPlan = await app.inject({ method: 'GET', url: '/api/coach/plan', headers: { cookie } });
    expect(savedPlan.statusCode).toBe(200);
    expect(savedPlan.json().plan).toMatchObject({ headline: 'Sharpen discovery in three calls' });
    expect(savedPlan.json().plan.created_at).toEqual(expect.any(String));
    expect((await app.inject({ method: 'GET', url: '/api/coach/plan' })).statusCode).toBe(401);

    expect((await app.inject({ method: 'POST', url: '/api/coach/plan', payload: {} })).statusCode).toBe(401);
  });

  it('flags banned promises with a fixed phrase check, saves the transcript and keeps sessions private', async () => {
    process.env.AI_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  score: 92,
                  summary: 'Strong call.',
                  strengths: ['Good tone'],
                  improvements: [],
                  rubric: [{ key: 'compliance', score: 10, note: 'Clean.' }],
                  compliance_flags: [],
                  missed_opportunities: [],
                  better_response: '',
                }),
              },
            },
          ],
        }),
      ),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: {
        source: 'roleplay',
        scenario: 'final_expense',
        transcript: 'Agent: You are guaranteed approval today and the payout is tax-free.\nProspect: That sounds great.',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // The model returned no flags, but the fixed phrase check still adds them.
    expect(body.compliance_flags.length).toBeGreaterThanOrEqual(2);
    expect(body.compliance_flags[0].severity).toBe('high');
    const issues = body.compliance_flags.map((f: { issue: string }) => f.issue).join(' ');
    expect(issues).toContain('approved');
    expect(issues).toContain('tax');
    expect(body.session_id).toEqual(expect.any(String));

    const detail = await app.inject({ method: 'GET', url: `/api/coach/sessions/${body.session_id}`, headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().session.transcript).toContain('guaranteed approval');
    expect(detail.json().session.compliance_flags.length).toBeGreaterThanOrEqual(2);
    expect(detail.json().session.summary).toBe('Strong call.');

    const progress = await app.inject({ method: 'GET', url: '/api/coach/progress', headers: { cookie } });
    expect(progress.json().recent[0].has_transcript).toBe(true);

    const audit = await db.query("select 1 from audit_events where action = 'ai.coach_scored'");
    expect(audit.rowCount).toBe(1);

    // Another agent cannot open this session, and bad ids are 404.
    const otherEmail = 'agent4@test.local';
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, 'Agent Four', 'agent')`,
      [uuid(), TENANT_A, otherEmail, await hashPassword(OWNER_PASSWORD)],
    );
    const otherLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: otherEmail, password: OWNER_PASSWORD } });
    const raw = otherLogin.headers['set-cookie'];
    const otherCookie = (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
    const otherDetail = await app.inject({ method: 'GET', url: `/api/coach/sessions/${body.session_id}`, headers: { cookie: otherCookie } });
    expect(otherDetail.statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/coach/sessions/${body.session_id}` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/coach/sessions/not-a-uuid', headers: { cookie } })).statusCode).toBe(404);
  });

  it('repairs a bad JSON answer and keeps a generated opening line out of the chat history', async () => {
    process.env.AI_API_KEY = 'test-key';
    const bodies: { messages: { role: string; content: string }[] }[] = [];
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_url: string, init?: { body?: string }) => {
        bodies.push(JSON.parse(String(init?.body)));
        return jsonResponse({ choices: [{ message: { content: 'Sure! Here is the feedback: score 7' } }] });
      })
      .mockImplementationOnce(async (_url: string, init?: { body?: string }) => {
        bodies.push(JSON.parse(String(init?.body)));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  score: 7,
                  verdict: 'Clear and warm.',
                  strengths: ['Friendly opener'],
                  fixes: [],
                  stronger_lines: ['Can I ask a quick question about your family?'],
                  why: 'It invites a reply.',
                }),
              },
            },
          ],
        });
      });
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.inject({
      method: 'POST',
      url: '/api/coach/line',
      headers: { cookie },
      payload: { line: 'Hi, do you have a minute?' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ score: 7, verdict: 'Clear and warm.' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodies[1].messages[bodies[1].messages.length - 1].content).toContain('not valid JSON');

    // A generated prospect opens the call; that opening line must not be an assistant-first chat turn.
    let coachBody: { messages: { role: string; content: string }[] } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        coachBody = JSON.parse(String(init?.body));
        return jsonResponse({ choices: [{ message: { content: 'Who is this? I am driving.' } }] });
      }),
    );
    const coach = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: {
        scenario: 'cold_call',
        message: 'Hi, this is Walter with Aqtively.',
        history: [{ role: 'assistant', content: 'Who is this? I am driving.' }],
      },
    });
    expect(coach.statusCode).toBe(200);
    expect(coachBody).not.toBeNull();
    expect(coachBody!.messages[0].content).toContain('Who is this? I am driving.');
    expect(coachBody!.messages.some((m, i) => i > 0 && m.role === 'assistant')).toBe(false);
  });

  it('awards a skill certification only for a clean passing role-play, once per skill', async () => {
    process.env.AI_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  score: 82,
                  summary: 'Strong call.',
                  strengths: ['Clear opening'],
                  improvements: ['Ask more budget questions'],
                  rubric: [
                    { key: 'opening', score: 9, note: 'Clear intro.' },
                    { key: 'discovery', score: 8, note: 'Good questions.' },
                    { key: 'accuracy', score: 6, note: 'Okay.' },
                    { key: 'objections', score: 7, note: 'Okay.' },
                    { key: 'compliance', score: 7, note: 'Okay.' },
                    { key: 'next_step', score: 6, note: 'Vague time.' },
                  ],
                  compliance_flags: [],
                  missed_opportunities: [],
                  better_response: '',
                }),
              },
            },
          ],
        }),
      ),
    );
    const clean = 'Agent: Hi, this is Walter with Aqtively. Can I ask about your family budget?\nProspect: Sure.';

    const first = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'roleplay', scenario: 'final_expense', transcript: clean },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().certifications_earned).toEqual(['opening', 'discovery']);

    // A second passing call does not award the same skill twice.
    const second = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'roleplay', scenario: 'final_expense', transcript: clean },
    });
    expect(second.json().certifications_earned).toEqual([]);

    // A pasted transcript never certifies.
    const pasted = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'transcript', transcript: clean },
    });
    expect(pasted.json().certifications_earned).toEqual([]);

    // A high compliance flag blocks the badge, even with high skill scores.
    const flagged = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'roleplay', transcript: `${clean}\nAgent: And you are guaranteed approval today.` },
    });
    expect(flagged.json().certifications_earned).toEqual([]);

    const list = await app.inject({ method: 'GET', url: '/api/coach/certifications', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    const certs = list.json().certifications as { skill: string; certified: boolean; score: number | null; scenario: string; target_skill: number; target_overall: number; best_skill_score: number | null }[];
    expect(certs).toHaveLength(6);
    const discovery = certs.find((c) => c.skill === 'discovery')!;
    expect(discovery).toMatchObject({ certified: true, score: 8, scenario: 'policy_review', target_skill: 8, target_overall: 75, best_skill_score: 8 });
    expect(certs.find((c) => c.skill === 'accuracy')!.certified).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/coach/certifications' })).statusCode).toBe(401);

    const audit = await db.query("select 1 from audit_events where action = 'coach.certified'");
    expect(audit.rowCount).toBe(2);
  });

  it('shows a manager dashboard for owners and admins only, with team stats and member detail', async () => {
    const userRes = await db.query('select id from users where tenant_id = $1 and email_normalized = $2', [TENANT_A, OWNER_EMAIL]);
    const ownerId = userRes.rows[0].id as string;
    const agentEmail = 'agent5@test.local';
    const agentId = uuid();
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, 'Agent Five', 'agent')`,
      [agentId, TENANT_A, agentEmail, await hashPassword(OWNER_PASSWORD)],
    );
    await db.query(
      `INSERT INTO coach_sessions (id, tenant_id, user_id, source, scenario, difficulty, score, summary, rubric, compliance_flags, created_at)
       VALUES ($1, $2, $3, 'roleplay', 'cold_call', 'hard', 80, 'Good opening.', $4, '[]', $5)`,
      [
        uuid(),
        TENANT_A,
        agentId,
        JSON.stringify([
          { key: 'opening', score: 9, note: 'Strong intro.' },
          { key: 'discovery', score: 5, note: 'Too few questions.' },
        ]),
        new Date().toISOString(),
      ],
    );
    await db.query(
      `INSERT INTO coach_certifications (id, tenant_id, user_id, skill, session_id, score, overall, created_at)
       VALUES ($1, $2, $3, 'opening', $4, 9, 80, $5)`,
      [uuid(), TENANT_A, agentId, uuid(), new Date().toISOString()],
    );

    const teamRes = await app.inject({ method: 'GET', url: '/api/coach/team', headers: { cookie } });
    expect(teamRes.statusCode).toBe(200);
    const team = teamRes.json().team as { user_id: string; full_name: string; sessions: number; avg_score: number | null; readiness: string; weakest_skill: string | null; certifications: number }[];
    expect(team).toHaveLength(2);
    const agentRow = team.find((m) => m.user_id === agentId)!;
    expect(agentRow).toMatchObject({ full_name: 'Agent Five', sessions: 1, avg_score: 80, readiness: 'ready', weakest_skill: 'discovery', certifications: 1 });
    const ownerRow = team.find((m) => m.user_id === ownerId)!;
    expect(ownerRow).toMatchObject({ sessions: 0, certifications: 0 });

    // An agent cannot see the manager dashboard.
    const agentLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: agentEmail, password: OWNER_PASSWORD } });
    const raw = agentLogin.headers['set-cookie'];
    const agentCookie = (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
    expect((await app.inject({ method: 'GET', url: '/api/coach/team', headers: { cookie: agentCookie } })).statusCode).toBe(403);

    const detail = await app.inject({ method: 'GET', url: `/api/coach/team/${agentId}`, headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().member).toMatchObject({ user_id: agentId, full_name: 'Agent Five', role: 'agent' });
    expect(detail.json().progress.recent[0]).toMatchObject({ score: 80, scenario: 'cold_call' });
    expect(detail.json().certifications).toHaveLength(6);
    expect(detail.json().certifications.find((c: { skill: string }) => c.skill === 'opening').certified).toBe(true);
    expect((await app.inject({ method: 'GET', url: `/api/coach/team/${uuid()}`, headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/coach/team/not-a-uuid', headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/coach/team' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/coach/team', headers: { cookie: agentCookie } })).statusCode).toBe(403);
  });
});
