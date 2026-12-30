import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';
const RANGE_FROM = '2027-03-01T00:00:00.000Z';
const RANGE_TO = '2027-04-01T00:00:00.000Z';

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
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value).split(';')[0];
}

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
}

async function listEvents(from = RANGE_FROM, to = RANGE_TO) {
  const res = await app.inject({
    method: 'GET', url: `/api/calendar/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, headers: { cookie: ownerCookie },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  return res.json().events as {
    id: string; source: string; event_type: string; title: string; starts_at: string;
    duration_minutes: number; notes: string | null; lead_id: string; lead_name: string;
  }[];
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

describe('calendar events for leads', () => {
  it('schedules an appointment, moves the stage, and sets the lead next step', async () => {
    const leadId = await createLead({ first_name: 'Ana', last_name: 'Lopez', phone: '+18135550501' });
    const startsAt = '2027-03-10T15:00:00.000Z';
    const res = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: leadId, event_type: 'appointment', title: 'Life insurance review', starts_at: startsAt, duration_minutes: 45, notes: 'Bring illustrations' },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
    const event = res.json().event;
    expect(event).toMatchObject({
      source: 'crm', event_type: 'appointment', title: 'Life insurance review', starts_at: startsAt,
      duration_minutes: 45, notes: 'Bring illustrations', lead_id: leadId, lead_name: 'Ana Lopez',
    });

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(detail.json().lead).toMatchObject({
      status: 'appointment_scheduled', next_step_label: 'Life insurance review', next_step_at: startsAt, language: 'en',
    });

    const events = await listEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: event.id, source: 'crm', event_type: 'appointment', lead_name: 'Ana Lopez' });

    // Outside the range: not listed.
    expect(await listEvents('2027-04-01T00:00:00.000Z', '2027-05-01T00:00:00.000Z')).toHaveLength(0);

    const act = await db.query("select type, body from lead_activities where lead_id = $1 order by rowid asc", [leadId]);
    expect(act.rows.map((r) => r.type)).toContain('stage_change');
    expect(act.rows.map((r) => r.type)).toContain('appointment');
    const audit = await db.query("select action, actor_type from audit_events where entity_id = $1 and action = 'lead.calendar_event_created'", [leadId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].actor_type).toBe('user');

    // Not logged in is refused.
    expect((await app.inject({ method: 'GET', url: `/api/calendar/events?from=${RANGE_FROM}&to=${RANGE_TO}` })).statusCode).toBe(401);
  });

  it('lets an agent schedule a follow up or call back and validates input', async () => {
    const leadId = await createLead({ first_name: 'Ben', last_name: 'Carter', phone: '+18135550502' });
    const startsAt = '2027-03-11T18:30:00.000Z';
    const res = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: agentCookie },
      payload: { lead_id: leadId, event_type: 'follow_up', starts_at: startsAt },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
    expect(res.json().event).toMatchObject({ event_type: 'follow_up', title: 'Follow up', duration_minutes: 30, notes: null });

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(detail.json().lead).toMatchObject({ status: 'new', next_step_label: 'Follow up', next_step_at: startsAt });

    const callBack = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: agentCookie },
      payload: { lead_id: leadId, event_type: 'call_back', title: 'Call back after 5 PM', starts_at: '2027-03-12T22:00:00.000Z' },
    });
    expect(callBack.statusCode).toBe(201);
    expect(callBack.json().event.event_type).toBe('call_back');

    // Validation and unknown lead.
    const badType = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: leadId, event_type: 'meeting', starts_at: startsAt },
    });
    expect(badType.statusCode).toBe(422);
    const badDate = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: leadId, event_type: 'follow_up', starts_at: 'not-a-date' },
    });
    expect(badDate.statusCode).toBe(422);
    const badDuration = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: leadId, event_type: 'follow_up', starts_at: startsAt, duration_minutes: 1000 },
    });
    expect(badDuration.statusCode).toBe(422);
    const unknown = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: uuid(), event_type: 'follow_up', starts_at: startsAt },
    });
    expect(unknown.statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/calendar/events', payload: { lead_id: leadId, event_type: 'follow_up', starts_at: startsAt } })).statusCode).toBe(401);
  });

  it('reschedules, edits and deletes a calendar event and keeps the lead next step in sync', async () => {
    const leadId = await createLead({ first_name: 'Cara', last_name: 'Diaz', phone: '+18135550503' });
    const created = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: leadId, event_type: 'schedule', title: 'Review options', starts_at: '2027-03-15T14:00:00.000Z' },
    });
    const eventId = created.json().event.id as string;
    expect(created.json().event.event_type).toBe('schedule');

    const movedAt = '2027-03-16T16:00:00.000Z';
    const patch = await app.inject({
      method: 'PATCH', url: `/api/calendar/events/${eventId}`, headers: { cookie: agentCookie },
      payload: { starts_at: movedAt, title: 'Review options (moved)', duration_minutes: 60, notes: 'Call first' },
    });
    expect(patch.statusCode, JSON.stringify(patch.json())).toBe(200);
    expect(patch.json().event).toMatchObject({
      id: eventId, event_type: 'schedule', title: 'Review options (moved)', starts_at: movedAt, duration_minutes: 60, notes: 'Call first',
    });
    const afterPatch = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(afterPatch.json().lead).toMatchObject({ next_step_label: 'Review options (moved)', next_step_at: movedAt, status: 'appointment_scheduled' });

    const auditUpdated = await db.query("select action from audit_events where entity_id = $1 and action = 'lead.calendar_event_updated'", [leadId]);
    expect(auditUpdated.rows).toHaveLength(1);

    const del = await app.inject({ method: 'DELETE', url: `/api/calendar/events/${eventId}`, headers: { cookie: agentCookie } });
    expect(del.statusCode, JSON.stringify(del.json())).toBe(200);
    expect(del.json()).toEqual({ deleted: eventId });
    const afterDel = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie } });
    expect(afterDel.json().lead).toMatchObject({ next_step_label: null, next_step_at: null });
    expect(await listEvents()).toHaveLength(0);

    expect((await app.inject({ method: 'DELETE', url: `/api/calendar/events/${eventId}`, headers: { cookie: ownerCookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/calendar/events/${eventId}`, headers: { cookie: ownerCookie }, payload: { title: 'x' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: '/api/calendar/events/nope', headers: { cookie: ownerCookie }, payload: { title: 'x' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/calendar/events/${eventId}`, headers: { cookie: ownerCookie }, payload: { starts_at: 'bad' } })).statusCode).toBe(422);
    expect((await db.query("select action from audit_events where entity_id = $1 and action = 'lead.calendar_event_deleted'", [leadId])).rows).toHaveLength(1);
  });

  it('shows CRM events, external calendar bookings and lead next steps together, and hides cancelled and deleted leads', async () => {
    const leadA = await createLead({ first_name: 'Dana', last_name: 'Ellis', phone: '+18135550504' });
    const leadB = await createLead({ first_name: 'Evan', last_name: 'Ford', phone: '+18135550505' });
    const leadC = await createLead({ first_name: 'Faye', last_name: 'Gray', phone: '+18135550506' });

    // CRM event for A.
    await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: leadA, event_type: 'appointment', title: 'Policy delivery', starts_at: '2027-03-10T15:00:00.000Z' },
    });
    // Lead next step for B set directly on the lead (no calendar event yet).
    const nextRes = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadB}`, headers: { cookie: ownerCookie },
      payload: { next_step_label: 'Call back Friday', next_step_at: '2027-03-05T17:00:00.000Z' },
    });
    expect(nextRes.statusCode).toBe(200);
    // External booking for C, plus a cancelled one.
    const personC = (await db.query('select person_id from leads where id = $1', [leadC])).rows[0].person_id as string;
    await db.query(
      `INSERT INTO calendar_bookings (id, tenant_id, lead_id, person_id, provider, external_id, status, event_title, start_time, location)
       VALUES ($1, $2, $3, $4, 'calendly', 'ext-1', 'booked', 'Zoom review', '2027-03-20T13:00:00.000Z', 'Zoom')`,
      [uuid(), TENANT_A, leadC, personC],
    );
    await db.query(
      `INSERT INTO calendar_bookings (id, tenant_id, lead_id, person_id, provider, external_id, status, event_title, start_time)
       VALUES ($1, $2, $3, $4, 'calendly', 'ext-2', 'cancelled', 'Cancelled call', '2027-03-21T13:00:00.000Z')`,
      [uuid(), TENANT_A, leadC, personC],
    );

    const events = await listEvents();
    expect(events.map((e) => e.source)).toEqual(['next_step', 'crm', 'booking']);
    expect(events[0]).toMatchObject({ source: 'next_step', title: 'Call back Friday', lead_id: leadB, lead_name: 'Evan Ford' });
    expect(events[1]).toMatchObject({ source: 'crm', title: 'Policy delivery', lead_id: leadA });
    expect(events[2]).toMatchObject({ source: 'booking', event_type: 'booking', title: 'Zoom review', lead_id: leadC });
    expect(events.some((e) => e.title === 'Cancelled call')).toBe(false);

    // When a CRM event is scheduled at the same time as the next step, the extra next_step row disappears.
    const sameTime = await app.inject({
      method: 'POST', url: '/api/calendar/events', headers: { cookie: ownerCookie },
      payload: { lead_id: leadB, event_type: 'follow_up', title: 'Call back Friday', starts_at: '2027-03-05T17:00:00.000Z' },
    });
    expect(sameTime.statusCode).toBe(201);
    const afterEvent = await listEvents();
    expect(afterEvent.some((e) => e.source === 'next_step' && e.lead_id === leadB)).toBe(false);
    expect(afterEvent.filter((e) => e.lead_id === leadB)).toHaveLength(1);

    // Soft-deleted leads are hidden from the calendar.
    const delLead = await app.inject({ method: 'DELETE', url: `/api/leads/${leadA}`, headers: { cookie: ownerCookie } });
    expect(delLead.statusCode).toBe(200);
    const afterDelete = await listEvents();
    expect(afterDelete.some((e) => e.lead_id === leadA)).toBe(false);

    // Bad range is rejected.
    const badRange = await app.inject({
      method: 'GET', url: '/api/calendar/events?from=2027-04-01T00:00:00.000Z&to=2027-03-01T00:00:00.000Z', headers: { cookie: ownerCookie },
    });
    expect(badRange.statusCode).toBe(422);
  });
});
