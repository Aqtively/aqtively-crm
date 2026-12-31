import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const ADMIN_EMAIL = 'admin@test.local';
const AGENT_EMAIL = 'agent@test.local';
const AGENT2_EMAIL = 'agent2@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let ownerCookie = '';
let adminCookie = '';
let agentCookie = '';
let agent2Cookie = '';
let ownerId = '';
let adminId = '';
let agentId = '';
let agent2Id = '';
const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  const hash = await hashPassword(PASSWORD);
  ownerId = uuid();
  adminId = uuid();
  agentId = uuid();
  agent2Id = uuid();
  for (const [id, email, name, role] of [
    [ownerId, OWNER_EMAIL, 'Test Owner', 'owner'],
    [adminId, ADMIN_EMAIL, 'Test Admin', 'admin'],
    [agentId, AGENT_EMAIL, 'Test Agent', 'agent'],
    [agent2Id, AGENT2_EMAIL, 'Second Agent', 'agent'],
  ] as const) {
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, $5, $6)`,
      [id, TENANT_A, email, hash, name, role],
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
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value).split(';')[0];
}

async function addLead(product: string | null): Promise<string> {
  const source = await db.query("select id from lead_sources where tenant_id = $1 and source_key = 'manual'", [TENANT_A]);
  const personId = uuid();
  const leadId = uuid();
  await db.query(
    `INSERT INTO persons (id, tenant_id, first_name, last_name, phone_e164, city, state, email)
     VALUES ($1, $2, 'Maria', 'Lopez', $3, 'Tampa', 'FL', $4)`,
    [personId, TENANT_A, `+1813${Math.floor(1000000 + Math.random() * 8999999)}`, `${personId}@example.com`],
  );
  await db.query(
    `INSERT INTO leads (id, tenant_id, person_id, lead_source_id, score, status, product_interest)
     VALUES ($1, $2, $3, $4, 70, 'new', $5)`,
    [leadId, TENANT_A, personId, source.rows[0].id, product],
  );
  return leadId;
}

async function addCert(userId: string, skill: string) {
  await db.query(
    `INSERT INTO coach_certifications (id, tenant_id, user_id, skill, session_id, score, overall, created_at)
     VALUES ($1, $2, $3, $4, $5, 9, 85, $6)`,
    [uuid(), TENANT_A, userId, skill, uuid(), new Date().toISOString()],
  );
}

async function addSession(userId: string, score: number, source: string, daysAgo: number, flags: unknown[] = []) {
  await db.query(
    `INSERT INTO coach_sessions (id, tenant_id, user_id, source, scenario, difficulty, score, compliance_flags, created_at)
     VALUES ($1, $2, $3, $4, 'final_expense', 'normal', $5, $6, $7)`,
    [uuid(), TENANT_A, userId, source, score, JSON.stringify(flags), new Date(Date.now() - daysAgo * 86400000).toISOString()],
  );
}

async function assignTask(payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: '/api/coach/tasks',
    headers: { cookie: adminCookie },
    payload: { assigned_to: agentId, title: 'Practice the price objection', ...payload },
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
  await resetDb();
  ownerCookie = await login(OWNER_EMAIL);
  adminCookie = await login(ADMIN_EMAIL);
  agentCookie = await login(AGENT_EMAIL);
  agent2Cookie = await login(AGENT2_EMAIL);
});

describe('coaching tasks', () => {
  it('lets a manager assign a task, lets the agent close it, and blocks other edits', async () => {
    // Agents cannot assign tasks or list the whole team.
    expect((await app.inject({ method: 'POST', url: '/api/coach/tasks', headers: { cookie: agentCookie }, payload: { assigned_to: agent2Id, title: 'Nope' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/coach/tasks?all=1', headers: { cookie: agentCookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/coach/tasks' })).statusCode).toBe(401);

    const due = new Date(Date.now() + 2 * 86400000).toISOString();
    const created = await assignTask({
      title: 'Role-play the price objection',
      notes: 'Focus on the budget question.',
      skill: 'objections',
      scenario: 'objection_price',
      due_at: due,
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
    const task = created.json().task;
    expect(task).toMatchObject({
      assigned_to: agentId,
      assignee_name: 'Test Agent',
      title: 'Role-play the price objection',
      skill: 'objections',
      scenario: 'objection_price',
      status: 'open',
      overdue: false,
    });

    // Bad input and unknown members are rejected.
    expect((await assignTask({ assigned_to: uuid() })).statusCode).toBe(404);
    expect((await assignTask({ title: 'x' })).statusCode).toBe(422);
    expect((await assignTask({ skill: 'telepathy' })).statusCode).toBe(422);

    // The agent sees their own task. The other agent does not.
    const mine = await app.inject({ method: 'GET', url: '/api/coach/tasks', headers: { cookie: agentCookie } });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().tasks).toHaveLength(1);
    const other = await app.inject({ method: 'GET', url: '/api/coach/tasks', headers: { cookie: agent2Cookie } });
    expect(other.json().tasks).toHaveLength(0);

    // Another agent cannot update or complete it.
    expect((await app.inject({ method: 'PATCH', url: `/api/coach/tasks/${task.id}`, headers: { cookie: agent2Cookie }, payload: { status: 'done' } })).statusCode).toBe(403);

    // The assignee cannot change the details, only the status.
    expect((await app.inject({ method: 'PATCH', url: `/api/coach/tasks/${task.id}`, headers: { cookie: agentCookie }, payload: { title: 'Changed' } })).statusCode).toBe(403);

    // The assignee closes the task.
    const done = await app.inject({ method: 'PATCH', url: `/api/coach/tasks/${task.id}`, headers: { cookie: agentCookie }, payload: { status: 'done' } });
    expect(done.statusCode, JSON.stringify(done.json())).toBe(200);
    expect(done.json().task.status).toBe('done');
    expect(done.json().task.completed_at).toBeTruthy();

    // Reopening clears the completion time.
    const reopened = await app.inject({ method: 'PATCH', url: `/api/coach/tasks/${task.id}`, headers: { cookie: agentCookie }, payload: { status: 'open' } });
    expect(reopened.json().task.status).toBe('open');
    expect(reopened.json().task.completed_at).toBeNull();

    // A manager sees all tasks and can edit and delete.
    const all = await app.inject({ method: 'GET', url: '/api/coach/tasks?all=1', headers: { cookie: adminCookie } });
    expect(all.json().tasks).toHaveLength(1);
    const edited = await app.inject({
      method: 'PATCH', url: `/api/coach/tasks/${task.id}`, headers: { cookie: adminCookie },
      payload: { title: 'Role-play price and spouse objections', due_at: new Date(Date.now() - 3600000).toISOString() },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().task.title).toBe('Role-play price and spouse objections');
    expect(edited.json().task.overdue).toBe(true);
    const removed = await app.inject({ method: 'DELETE', url: `/api/coach/tasks/${task.id}`, headers: { cookie: adminCookie } });
    expect(removed.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/coach/tasks', headers: { cookie: agentCookie } })).json().tasks).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/coach/tasks/${task.id}`, headers: { cookie: adminCookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/coach/tasks/${uuid()}`, headers: { cookie: agentCookie } })).statusCode).toBe(403);

    const audits = await db.query("select action from audit_events where action like 'coach.task_%' order by rowid asc");
    expect(audits.rows.map((r) => r.action)).toEqual(['coach.task_assigned', 'coach.task_updated', 'coach.task_updated', 'coach.task_updated', 'coach.task_deleted']);
  });
});

describe('weekly scorecards', () => {
  it('builds a 7-day scorecard per member with practice, certificate and task numbers', async () => {
    await addSession(agentId, 80, 'roleplay', 1);
    await addSession(agentId, 60, 'roleplay', 10);
    await addSession(agentId, 90, 'transcript', 20);
    await addCert(agentId, 'opening');
    await addCert(agentId, 'discovery');
    await db.query(
      `UPDATE coach_certifications SET created_at = $2 WHERE tenant_id = $1 AND skill = 'opening'`,
      [TENANT_A, new Date(Date.now() - 10 * 86400000).toISOString()],
    );
    const created = await assignTask({ title: 'Close the loop', due_at: new Date(Date.now() - 3600000).toISOString() });
    const openId = created.json().task.id;
    const done = await assignTask({ title: 'Review the call' });
    await app.inject({ method: 'PATCH', url: `/api/coach/tasks/${done.json().task.id}`, headers: { cookie: agentCookie }, payload: { status: 'done' } });

    expect((await app.inject({ method: 'GET', url: '/api/coach/scorecards', headers: { cookie: agentCookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/coach/scorecards' })).statusCode).toBe(401);

    const res = await app.inject({ method: 'GET', url: '/api/coach/scorecards', headers: { cookie: ownerCookie } });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const body = res.json();
    expect(body.period.from < body.period.to).toBe(true);
    const agentRow = body.members.find((m: { user_id: string }) => m.user_id === agentId);
    expect(agentRow).toMatchObject({
      full_name: 'Test Agent',
      role: 'agent',
      certifications_total: 2,
    });
    expect(agentRow.week).toMatchObject({
      sessions: 1,
      avg_score: 80,
      roleplay_sessions: 1,
      high_flags: 0,
      prev_sessions: 1,
      prev_avg_score: 60,
      avg_delta: 20,
      certifications_earned: 1,
      tasks_done: 1,
      tasks_open: 1,
      tasks_overdue: 1,
    });
    const ownerRow = body.members.find((m: { user_id: string }) => m.user_id === ownerId);
    expect(ownerRow.week).toMatchObject({ sessions: 0, avg_score: null, tasks_open: 0 });
    expect(body.team).toMatchObject({
      members: 4,
      sessions: 1,
      avg_score: 80,
      prev_avg_score: 60,
      avg_delta: 20,
      certifications_earned: 1,
      tasks_open: 1,
      tasks_overdue: 1,
      tasks_done: 1,
    });
    // The agent sees the same week numbers in their own progress.
    const progress = await app.inject({ method: 'GET', url: '/api/coach/progress', headers: { cookie: agentCookie } });
    expect(progress.json().week).toMatchObject({ sessions: 1, avg_score: 80, tasks_done: 1, tasks_open: 1 });
    // The open task is still there for the agent.
    const tasks = await app.inject({ method: 'GET', url: '/api/coach/tasks', headers: { cookie: agentCookie } });
    expect(tasks.json().tasks.map((t: { id: string }) => t.id)).toContain(openId);
  });
});

describe('certificate gate', () => {
  it('is off by default and lets managers configure the lead types and skills', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/coach/gate', headers: { cookie: agentCookie } });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({
      active: false,
      applies_to_me: false,
      settings: { enabled: false, products: [], skills: [] },
    });

    expect((await app.inject({ method: 'PUT', url: '/api/coach/gate', headers: { cookie: agentCookie }, payload: { enabled: true, products: ['final_expense'], skills: ['compliance'] } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/coach/gate', headers: { cookie: adminCookie }, payload: { enabled: true, products: ['crypto'], skills: ['compliance'] } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'PUT', url: '/api/coach/gate', headers: { cookie: adminCookie }, payload: { enabled: true, products: ['final_expense'], skills: ['mind_reading'] } })).statusCode).toBe(422);

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/coach/gate',
      headers: { cookie: adminCookie },
      payload: { enabled: true, products: ['final_expense', 'final_expense'], skills: ['compliance', 'discovery'] },
    });
    expect(saved.statusCode, JSON.stringify(saved.json())).toBe(200);
    expect(saved.json().settings).toMatchObject({ enabled: true, products: ['final_expense'], skills: ['compliance', 'discovery'] });

    const agentView = await app.inject({ method: 'GET', url: '/api/coach/gate', headers: { cookie: agentCookie } });
    expect(agentView.json()).toMatchObject({
      active: true,
      applies_to_me: true,
      missing: ['compliance', 'discovery'],
      certified: [],
    });
    const audit = await db.query("select 1 from audit_events where action = 'coach.gate_updated'");
    expect(audit.rows).toHaveLength(1);
  });

  it('blocks an agent from moving a gated lead until the certificates are earned, with no block when off', async () => {
    const gated = await addLead('final_expense');
    const other = await addLead('term_life');

    // Gate off: the agent moves the gated lead freely.
    const free = await app.inject({ method: 'PATCH', url: `/api/leads/${gated}`, headers: { cookie: agentCookie }, payload: { status: 'contacted' } });
    expect(free.statusCode).toBe(200);

    await app.inject({
      method: 'PUT',
      url: '/api/coach/gate',
      headers: { cookie: adminCookie },
      payload: { enabled: true, products: ['final_expense'], skills: ['compliance', 'discovery'] },
    });

    // The lead record tells the agent what is missing.
    const detail = await app.inject({ method: 'GET', url: `/api/leads/${gated}`, headers: { cookie: agentCookie } });
    expect(detail.json().certificate_gate).toEqual({ applies: true, missing: ['compliance', 'discovery'] });
    const ownerDetail = await app.inject({ method: 'GET', url: `/api/leads/${gated}`, headers: { cookie: ownerCookie } });
    expect(ownerDetail.json().certificate_gate).toEqual({ applies: false, missing: [] });

    // Blocked stage change on the gated product.
    const blocked = await app.inject({ method: 'PATCH', url: `/api/leads/${gated}`, headers: { cookie: agentCookie }, payload: { status: 'appointment_scheduled' } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe('certification_required');
    expect(blocked.json().message).toContain('compliance');

    // Next-step edits still work; closing the lead is allowed.
    const nextStep = await app.inject({ method: 'PATCH', url: `/api/leads/${gated}`, headers: { cookie: agentCookie }, payload: { next_step_label: 'Call back Friday' } });
    expect(nextStep.statusCode).toBe(200);
    const lost = await app.inject({ method: 'PATCH', url: `/api/leads/${other}`, headers: { cookie: agentCookie }, payload: { status: 'lost' } });
    expect(lost.statusCode).toBe(200);

    // A lead with another product is not gated.
    const otherMove = await app.inject({ method: 'PATCH', url: `/api/leads/${other}`, headers: { cookie: agentCookie }, payload: { status: 'contacted' } });
    expect(otherMove.statusCode).toBe(200);

    // Managers are not blocked.
    const ownerMove = await app.inject({ method: 'PATCH', url: `/api/leads/${gated}`, headers: { cookie: ownerCookie }, payload: { status: 'contacted' } });
    expect(ownerMove.statusCode).toBe(200);

    // One certificate is not enough.
    await addCert(agentId, 'compliance');
    const stillBlocked = await app.inject({ method: 'PATCH', url: `/api/leads/${gated}`, headers: { cookie: agentCookie }, payload: { status: 'appointment_scheduled' } });
    expect(stillBlocked.statusCode).toBe(403);
    expect(stillBlocked.json().message).toContain('discovery');

    // With both certificates the agent moves the lead.
    await addCert(agentId, 'discovery');
    const allowed = await app.inject({ method: 'PATCH', url: `/api/leads/${gated}`, headers: { cookie: agentCookie }, payload: { status: 'appointment_scheduled' } });
    expect(allowed.statusCode, JSON.stringify(allowed.json())).toBe(200);
    expect(allowed.json().status).toBe('appointment_scheduled');

    // Turning the gate off removes the block for another uncertified agent.
    const gated2 = await addLead('final_expense');
    expect((await app.inject({ method: 'PATCH', url: `/api/leads/${gated2}`, headers: { cookie: agent2Cookie }, payload: { status: 'contacted' } })).statusCode).toBe(403);
    await app.inject({
      method: 'PUT',
      url: '/api/coach/gate',
      headers: { cookie: adminCookie },
      payload: { enabled: false, products: ['final_expense'], skills: ['compliance', 'discovery'] },
    });
    expect((await app.inject({ method: 'PATCH', url: `/api/leads/${gated2}`, headers: { cookie: agent2Cookie }, payload: { status: 'contacted' } })).statusCode).toBe(200);
  });
});
