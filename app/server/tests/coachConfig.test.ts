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

function getItem(kind: string, key: string, c = cookie) {
  return app.inject({ method: 'GET', url: `/api/coach/control/items/${kind}/${key}`, headers: { cookie: c } });
}

function saveDraft(kind: string, key: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'PUT', url: `/api/coach/control/items/${kind}/${key}`, headers: { cookie }, payload });
}

function publish(kind: string, key: string) {
  return app.inject({ method: 'POST', url: `/api/coach/control/items/${kind}/${key}/publish`, headers: { cookie } });
}

const okScoreJson = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    score: 80,
    summary: 'Good call.',
    strengths: ['Clear opening'],
    improvements: ['Ask about budget'],
    rubric: [],
    compliance_flags: [],
    missed_opportunities: [],
    better_response: 'Can I ask what monthly amount feels comfortable?',
    ...extra,
  });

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
  cookie = await login(OWNER_EMAIL);
  agentCookie = await login(AGENT_EMAIL);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AI_API_KEY;
});

describe('coach control center access and defaults', () => {
  it('is admin only and seeds editable defaults on first use', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/coach/control/items' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/coach/control/items', headers: { cookie: agentCookie } })).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'PUT', url: '/api/coach/control/items/prompt/master', headers: { cookie: agentCookie }, payload: { body: 'x'.repeat(30) } })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'POST', url: '/api/coach/control/test', headers: { cookie: agentCookie }, payload: { kind: 'prompt', item_key: 'master' } })).statusCode,
    ).toBe(403);

    const list = await app.inject({ method: 'GET', url: '/api/coach/control/items', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    const items = list.json().items as { kind: string; item_key: string; published_version: number }[];
    expect(items.filter((i) => i.kind === 'prompt')).toHaveLength(9);
    expect(items.filter((i) => i.kind === 'scenario')).toHaveLength(28);
    expect(items.filter((i) => i.kind === 'script')).toHaveLength(3);
    expect(items.filter((i) => i.kind === 'compliance_rule')).toHaveLength(8);
    expect(items.some((i) => i.kind === 'rubric' && i.item_key === 'default')).toBe(true);
    expect(items.some((i) => i.kind === 'setting' && i.item_key === 'ai')).toBe(true);
    expect(items.every((i) => i.published_version === 1)).toBe(true);

    // Second call does not seed again.
    const again = await app.inject({ method: 'GET', url: '/api/coach/control/items', headers: { cookie } });
    expect(again.json().items).toHaveLength(items.length);
  });
});

describe('editable prompts with draft, publish and rollback', () => {
  it('edits the master prompt, tests it without saving, publishes it, and rolls back', async () => {
    process.env.AI_API_KEY = 'test-key';
    const original = (await getItem('prompt', 'master')).json();
    expect(original.published.version).toBe(1);
    expect(original.published.body).toContain('Aqtively CRM');

    const ALPHA = 'MASTER-ALPHA: You are the Aqtively coach. Stay accurate and kind in every answer.';
    const BETA = 'MASTER-BETA: You are the Aqtively coach. Stay accurate, kind and brief in every answer.';

    // 1. Sandbox test with an unsaved draft body: the AI sees the draft, nothing is saved.
    const bodies = stubAi('Hello?');
    const tested = await app.inject({
      method: 'POST',
      url: '/api/coach/control/test',
      headers: { cookie },
      payload: { kind: 'prompt', item_key: 'master', body: ALPHA },
    });
    expect(tested.statusCode, JSON.stringify(tested.json())).toBe(200);
    expect(tested.json().result.prospect_reply).toBe('Hello?');
    expect(bodies[0].messages[0].content).toContain('MASTER-ALPHA');
    const afterTest = (await getItem('prompt', 'master')).json();
    expect(afterTest.draft).toBeNull();
    expect(afterTest.published.version).toBe(1);

    // 2. Save as draft: live config still uses the old prompt.
    const saved = await saveDraft('prompt', 'master', { body: ALPHA, note: 'First edit' });
    expect(saved.statusCode, JSON.stringify(saved.json())).toBe(200);
    expect(saved.json().draft.version).toBe(2);
    expect(saved.json().published.version).toBe(1);
    expect(saved.json().published.body).not.toContain('MASTER-ALPHA');

    // 3. Publish: agents now get the new prompt.
    const published = await publish('prompt', 'master');
    expect(published.statusCode).toBe(200);
    expect(published.json().published.version).toBe(2);
    expect(published.json().draft).toBeNull();
    expect(published.json().versions.map((v: { version: number; status: string }) => [v.version, v.status])).toEqual([
      [2, 'published'],
      [1, 'archived'],
    ]);

    const liveBodies = stubAi('Sure, go ahead.');
    const coach = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: { scenario: 'final_expense', message: 'Hello, this is Walter.', history: [] },
    });
    expect(coach.statusCode).toBe(200);
    expect(liveBodies[0].messages[0].content).toContain('MASTER-ALPHA');

    // 4. Second change becomes version 3, then roll back to version 2.
    expect((await saveDraft('prompt', 'master', { body: BETA })).statusCode).toBe(200);
    expect((await publish('prompt', 'master')).json().published.version).toBe(3);

    const rolled = await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/prompt/master/rollback',
      headers: { cookie },
      payload: { version: 2 },
    });
    expect(rolled.statusCode, JSON.stringify(rolled.json())).toBe(200);
    expect(rolled.json().published.version).toBe(4);
    expect(rolled.json().published.body).toContain('MASTER-ALPHA');
    expect(rolled.json().published.body).not.toContain('MASTER-BETA');
    const notes = rolled.json().versions.map((v: { note: string | null }) => v.note);
    expect(notes).toContain('Rolled back to version 2');

    const afterRollback = stubAi('Fine.');
    await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: { scenario: 'final_expense', message: 'Hello again.', history: [] },
    });
    expect(afterRollback[0].messages[0].content).toContain('MASTER-ALPHA');
    expect(afterRollback[0].messages[0].content).not.toContain('MASTER-BETA');

    const audit = await db.query("select action from audit_events where action like 'coach.config_%' order by action");
    const actions = audit.rows.map((r) => String(r.action));
    expect(actions).toContain('coach.config_draft_saved');
    expect(actions).toContain('coach.config_published');
    expect(actions).toContain('coach.config_rolled_back');

    // 5. Discard removes an unsaved draft.
    expect((await saveDraft('prompt', 'master', { body: `${BETA} More text here.` })).statusCode).toBe(200);
    const discarded = await app.inject({ method: 'DELETE', url: '/api/coach/control/items/prompt/master/draft', headers: { cookie } });
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json().draft).toBeNull();
    expect(discarded.json().published.body).toContain('MASTER-ALPHA');
  });

  it('rejects a prompt that is too short or a publish with no draft', async () => {
    const short = await saveDraft('prompt', 'roleplay', { body: 'too short' });
    expect(short.statusCode).toBe(422);
    const noDraft = await publish('prompt', 'roleplay');
    expect(noDraft.statusCode).toBe(409);
    expect(noDraft.json().error).toBe('no_draft');
  });
});

describe('editable scenarios and role-play', () => {
  it('creates a new scenario, publishes it, uses it in role-play, duplicates and archives it', async () => {
    process.env.AI_API_KEY = 'test-key';
    const SCENARIO_TEXT = 'A 52-year-old owner of a small roofing company with one business partner. Wants to protect the company and his family.';
    const created = await saveDraft('scenario', 'roofing_owner', {
      title: 'Roofing company owner',
      body: SCENARIO_TEXT,
      meta: { category: 'sales', product: 'business_protection' },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(200);
    expect(created.json().published).toBeNull();
    expect(created.json().draft.version).toBe(1);

    // Not live until published.
    stubAi('Who is this?');
    const beforePublish = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: { scenario: 'roofing_owner', message: 'Hello, this is Walter.', history: [] },
    });
    expect(beforePublish.statusCode).toBe(422);

    // Draft-only item shows in the list and can be deleted.
    const list = await app.inject({ method: 'GET', url: '/api/coach/control/items', headers: { cookie } });
    const row = list.json().items.find((i: any) => i.kind === 'scenario' && i.item_key === 'roofing_owner');
    expect(row).toMatchObject({ published_version: 0, has_draft: true, title: 'Roofing company owner' });

    const pub = await publish('scenario', 'roofing_owner');
    expect(pub.statusCode).toBe(200);
    expect(pub.json().published.version).toBe(1);

    const bodies = stubAi('I am the owner, who is calling?');
    const live = await app.inject({
      method: 'POST',
      url: '/api/ai/coach',
      headers: { cookie },
      payload: { scenario: 'roofing_owner', message: 'Hello, this is Walter.', history: [] },
    });
    expect(live.statusCode, JSON.stringify(live.json())).toBe(200);
    expect(bodies[0].messages[0].content).toContain(SCENARIO_TEXT);

    // Agents see it in the role-play picker list.
    const picker = await app.inject({ method: 'GET', url: '/api/coach/scenarios/published', headers: { cookie: agentCookie } });
    expect(picker.statusCode).toBe(200);
    const picked = picker.json().scenarios.find((s: any) => s.key === 'roofing_owner');
    expect(picked).toMatchObject({ key: 'roofing_owner', label: 'Roofing company owner', category: 'sales' });

    // Duplicate copies the content into a new draft.
    const dup = await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/scenario/roofing_owner/duplicate',
      headers: { cookie },
      payload: { new_key: 'roofing_owner_copy' },
    });
    expect(dup.statusCode, JSON.stringify(dup.json())).toBe(201);
    expect(dup.json().draft.body).toBe(SCENARIO_TEXT);
    expect(dup.json().published).toBeNull();
    const dupAgain = await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/scenario/roofing_owner/duplicate',
      headers: { cookie },
      payload: { new_key: 'roofing_owner_copy' },
    });
    expect(dupAgain.statusCode).toBe(409);

    // A draft-only copy can be deleted; a published scenario cannot.
    expect((await app.inject({ method: 'DELETE', url: '/api/coach/control/items/scenario/roofing_owner_copy', headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: '/api/coach/control/items/scenario/roofing_owner', headers: { cookie } })).statusCode).toBe(409);

    // Archive hides it from agents, restore brings it back.
    const archived = await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/scenario/roofing_owner/archive',
      headers: { cookie },
      payload: { archived: true },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json().published.is_active).toBe(false);
    const hidden = await app.inject({ method: 'GET', url: '/api/coach/scenarios/published', headers: { cookie: agentCookie } });
    expect(hidden.json().scenarios.some((s: any) => s.key === 'roofing_owner')).toBe(false);
    await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/scenario/roofing_owner/archive',
      headers: { cookie },
      payload: { archived: false },
    });
    const shown = await app.inject({ method: 'GET', url: '/api/coach/scenarios/published', headers: { cookie: agentCookie } });
    expect(shown.json().scenarios.some((s: any) => s.key === 'roofing_owner')).toBe(true);
  });

  it('rejects a scenario with no text', async () => {
    const bad = await saveDraft('scenario', 'bad_one', { title: 'Bad', body: 'x' });
    expect(bad.statusCode).toBe(422);
    const badKey = await saveDraft('scenario', 'Bad Key!', { title: 'Bad', body: 'A valid scenario text here.' });
    expect(badKey.statusCode).toBe(422);
  });
});

describe('editable scoring rubric', () => {
  it('changes weights and thresholds, adds a category, and uses the draft rubric in score and progress', async () => {
    process.env.AI_API_KEY = 'test-key';
    const rubric = (await getItem('rubric', 'default')).json();
    const baseMeta = rubric.published.meta as any;
    expect(baseMeta.categories).toHaveLength(6);

    const newMeta = {
      ...baseMeta,
      categories: [
        ...baseMeta.categories.map((c: any) => (c.key === 'objections' ? { ...c, weight: 3 } : c)),
        { key: 'rapport', name: 'Rapport', description: 'Warm, calm tone that builds trust', weight: 2 },
      ],
      ready_score: 70,
      developing_score: 50,
      cert_target_overall: 70,
      cert_target_skill: 7,
    };

    // Sandbox test: a draft rubric is used for scoring but no session is saved.
    const rubricAnswer = JSON.stringify({
      rubric: [
        { key: 'opening', score: 8, note: 'Good.' },
        { key: 'discovery', score: 6, note: 'Ask budget.' },
        { key: 'accuracy', score: 8, note: 'Accurate.' },
        { key: 'objections', score: 8, note: 'Good.' },
        { key: 'compliance', score: 10, note: 'Clean.' },
        { key: 'next_step', score: 6, note: 'Vague.' },
        { key: 'rapport', score: 8, note: 'Warm.' },
      ],
      compliance_flags: [],
      summary: 'Test.',
      strengths: ['Warm'],
      improvements: ['Ask budget'],
      missed_opportunities: [],
      better_response: 'What monthly amount works for you?',
    });
    const testBodies = stubAi(rubricAnswer);
    const tested = await app.inject({
      method: 'POST',
      url: '/api/coach/control/test',
      headers: { cookie },
      payload: { kind: 'rubric', item_key: 'default', meta: newMeta },
    });
    expect(tested.statusCode, JSON.stringify(tested.json())).toBe(200);
    expect((tested.json().result.rubric as any[]).map((r) => r.key)).toContain('rapport');
    expect(tested.json().result.score).toBe(78); // weighted fallback: 78 / 10 weights * 10
    expect(testBodies[0].messages[0].content).toContain('Rapport');
    expect(testBodies[0].messages[0].content).toContain('7-point rubric');
    expect((await db.query('select count(*) as n from coach_sessions')).rows[0].n).toBe(0);

    // Save and publish.
    expect((await saveDraft('rubric', 'default', { meta: newMeta })).statusCode).toBe(200);
    const pub = await publish('rubric', 'default');
    expect(pub.statusCode).toBe(200);
    expect(pub.json().published.meta.categories).toHaveLength(7);

    // A real role-play score uses the published rubric, thresholds and new category.
    stubAi(rubricAnswer);
    const scored = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'roleplay', scenario: 'final_expense', transcript: 'Agent: Hi, this is Walter from Aqtively.\nProspect: I need help with funeral costs.' },
    });
    expect(scored.statusCode, JSON.stringify(scored.json())).toBe(200);
    const body = scored.json();
    expect(body.score).toBe(78);
    expect(body.rubric.map((r: any) => r.key)).toContain('rapport');
    expect(body.certifications_earned).toEqual(expect.arrayContaining(['opening', 'objections', 'compliance', 'rapport']));
    expect(body.certifications_earned).not.toContain('discovery');

    const progress = await app.inject({ method: 'GET', url: '/api/coach/progress', headers: { cookie } });
    expect(progress.json().skills.map((s: any) => s.key)).toContain('rapport');
    expect(progress.json().readiness).toBe('ready'); // 78 >= ready_score 70
    expect(progress.json().drills[0]).toMatchObject({ skill: 'discovery' });

    // Invalid rubric: no categories or empty name.
    const empty = await saveDraft('rubric', 'default', { meta: { ...baseMeta, categories: [] } });
    expect(empty.statusCode).toBe(422);
    const noName = await saveDraft('rubric', 'default', { meta: { ...baseMeta, categories: [{ key: 'x', name: '', description: '', weight: 1 }] } });
    expect(noName.statusCode).toBe(422);
  });
});

describe('editable compliance rules', () => {
  it('adds a rule, flags matching agent text, then archives the rule', async () => {
    process.env.AI_API_KEY = 'test-key';
    const created = await saveDraft('compliance_rule', 'no_free_lunch', {
      title: 'Free lunch claim',
      body: 'free\\s+lunch',
      meta: { issue: 'Promises a free lunch benefit.', fix: 'Remove the free lunch claim.', severity: 'medium' },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(200);
    const badPattern = await saveDraft('compliance_rule', 'broken', { body: '([unclosed', meta: { issue: 'Broken rule' } });
    expect(badPattern.statusCode).toBe(422);

    expect((await publish('compliance_rule', 'no_free_lunch')).statusCode).toBe(200);

    stubAi(okScoreJson({ score: 80, rubric: [] }));
    const flagged = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'transcript', transcript: 'Agent: This is a free lunch for you.' },
    });
    expect(flagged.statusCode).toBe(200);
    const flags = flagged.json().compliance_flags as { severity: string; issue: string }[];
    expect(flags.some((f) => f.issue === 'Promises a free lunch benefit.' && f.severity === 'medium')).toBe(true);

    // Default rules still run too.
    stubAi(okScoreJson());
    const still = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'transcript', transcript: 'Agent: You are guaranteed approval today.' },
    });
    const issues = (still.json().compliance_flags as { issue: string }[]).map((f) => f.issue).join(' ');
    expect(issues).toContain('approved');

    // Archive the custom rule: text is no longer flagged by it.
    await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/compliance_rule/no_free_lunch/archive',
      headers: { cookie },
      payload: { archived: true },
    });
    stubAi(okScoreJson());
    const after = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie },
      payload: { source: 'transcript', transcript: 'Agent: This is a free lunch for you.' },
    });
    const afterFlags = (after.json().compliance_flags as { issue: string }[]).map((f) => f.issue);
    expect(afterFlags).not.toContain('Promises a free lunch benefit.');
  });
});

describe('editable scripts and AI defaults', () => {
  it('creates and publishes a script that agents can read, and persists AI defaults', async () => {
    const created = await saveDraft('script', 'voicemail_follow_up', {
      title: 'Voicemail follow-up',
      body: 'Hi {{first_name}}, this is [your name] with [agency name]. I am following up on your quote request. Please call me back at your best time.',
      meta: { category: 'voicemail', product: null, language: 'en' },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(200);

    // Draft is not visible to agents yet.
    const before = await app.inject({ method: 'GET', url: '/api/coach/scripts', headers: { cookie: agentCookie } });
    expect(before.statusCode).toBe(200);
    expect(before.json().scripts.some((s: any) => s.key === 'voicemail_follow_up')).toBe(false);

    expect((await publish('script', 'voicemail_follow_up')).statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/coach/scripts', headers: { cookie: agentCookie } });
    const script = after.json().scripts.find((s: any) => s.key === 'voicemail_follow_up');
    expect(script).toMatchObject({ title: 'Voicemail follow-up', category: 'voicemail', language: 'en' });
    expect(script.body).toContain('{{first_name}}');

    // AI default model setting saves and persists after publish.
    const setting = await saveDraft('setting', 'ai', { meta: { default_model: 'custom:gpt-4o-mini' } });
    expect(setting.statusCode, JSON.stringify(setting.json())).toBe(200);
    expect((await publish('setting', 'ai')).statusCode).toBe(200);
    const reread = await getItem('setting', 'ai');
    expect(reread.json().published.meta).toEqual({ default_model: 'custom:gpt-4o-mini' });

    // Invalid kind and missing item are handled.
    expect((await app.inject({ method: 'GET', url: '/api/coach/control/items/bogus/x', headers: { cookie } })).statusCode).toBe(404);
    expect((await getItem('script', 'does_not_exist')).statusCode).toBe(404);
    // Prompts and rubric cannot be archived.
    const noArchive = await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/prompt/master/archive',
      headers: { cookie },
      payload: { archived: true },
    });
    expect(noArchive.statusCode).toBe(422);
  });
});
