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
const VOICE_TOKEN = 'voice_test_token_123456';
const PHONE = '+18135550142';
const LEAD_EMAIL = 'maria@example.com';

let app: FastifyInstance;
let cookie = '';

const uuid = () => crypto.randomUUID();

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function futureSlot(hoursAhead: number): Date {
  const d = new Date(Date.now() + hoursAhead * 3_600_000);
  d.setUTCMinutes(0, 0, 0);
  return d;
}

serverEnv();

function serverEnv() {
  process.env.VOICE_WEBHOOK_TOKEN = VOICE_TOKEN;
  process.env.CALCOM_API_KEY = 'cal_test_key';
  process.env.CALCOM_EVENT_TYPE_ID = '4242';
  process.env.CALCOM_TIMEZONE = 'America/New_York';
  process.env.VOICE_PROVIDER = 'dograh';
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
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [uuid(), TENANT_A],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

async function addLead(): Promise<{ leadId: string; personId: string }> {
  const source = await db.query("select id from lead_sources where tenant_id = $1 and source_key = 'website_main'", [TENANT_A]);
  const personId = uuid();
  const leadId = uuid();
  await db.query(
    `INSERT INTO persons (id, tenant_id, first_name, last_name, phone_e164, phone_normalized, email, email_normalized, city, state)
     VALUES ($1, $2, 'Maria', 'Lopez', $3, $3, $4, $4, 'Tampa', 'FL')`,
    [personId, TENANT_A, PHONE, LEAD_EMAIL],
  );
  await db.query(
    `INSERT INTO person_identities (id, tenant_id, person_id, kind, value_normalized, source)
     VALUES ($1, $2, $3, 'phone', $4, 'manual'), ($5, $2, $3, 'email', $6, 'manual')`,
    [uuid(), TENANT_A, personId, PHONE, uuid(), LEAD_EMAIL],
  );
  await db.query(
    `INSERT INTO leads (id, tenant_id, person_id, lead_source_id, score, status, product_interest)
     VALUES ($1, $2, $3, $4, 70, 'new', 'final_expense')`,
    [leadId, TENANT_A, personId, source.rows[0].id],
  );
  return { leadId, personId };
}

async function addBooking(leadId: string, personId: string, start: Date, minutes = 30): Promise<string> {
  const id = uuid();
  await db.query(
    `INSERT INTO calendar_bookings (id, tenant_id, lead_id, person_id, provider, external_id, status, event_title, start_time, end_time, raw_payload)
     VALUES ($1, $2, $3, $4, 'calcom', $5, 'booked', 'Existing call', $6, $7, '{}')`,
    [id, TENANT_A, leadId, personId, 'seed-' + id, start.toISOString(), new Date(start.getTime() + minutes * 60_000).toISOString()],
  );
  return id;
}

function stubCalcom(slots: string[], bookingStart?: string) {
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/slots')) {
      return jsonResponse({ status: 'success', data: { day: slots.map((start) => ({ start })) } });
    }
    if (u.includes('/bookings') && init?.method === 'POST') {
      return jsonResponse({
        status: 'success',
        data: {
          id: 555,
          uid: 'cal-uid-555',
          start: bookingStart ?? slots[0],
          end: new Date(new Date(bookingStart ?? slots[0]).getTime() + 30 * 60_000).toISOString(),
          location: 'https://meet.example.com/abc',
        },
      });
    }
    throw new Error('unexpected fetch ' + u);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  vi.unstubAllGlobals();
  serverEnv();
  await resetDb();
  cookie = await login();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('voice webhook', () => {
  it('rejects calls without the shared token, and when the token is not set', async () => {
    const noToken = await app.inject({ method: 'POST', url: '/api/voice/events', payload: { external_id: 'call-1' } });
    expect(noToken.statusCode).toBe(401);
    expect(noToken.json().error).toBe('voice_unauthorized');

    const wrong = await app.inject({
      method: 'POST', url: '/api/voice/events', headers: { 'x-voice-token': 'nope' }, payload: { external_id: 'call-1' },
    });
    expect(wrong.statusCode).toBe(401);

    const avail = await app.inject({ method: 'POST', url: '/api/voice/tools/availability', payload: {} });
    expect(avail.statusCode).toBe(401);

    delete process.env.VOICE_WEBHOOK_TOKEN;
    try {
      const off = await app.inject({
        method: 'POST', url: '/api/voice/events', headers: { 'x-voice-token': VOICE_TOKEN }, payload: { external_id: 'call-1' },
      });
      expect(off.statusCode).toBe(503);
      expect(off.json().error).toBe('voice_not_configured');
    } finally {
      serverEnv();
    }
  });

  it('stores an inbound call, links the lead by phone, updates the stage and is idempotent', async () => {
    const { leadId } = await addLead();
    const payload = {
      external_id: 'call-abc-1',
      direction: 'inbound',
      from_number: '(813) 555-0142',
      to_number: '+18135550199',
      status: 'completed',
      outcome: 'appointment_set',
      started_at: '2026-12-30T15:00:00.000Z',
      ended_at: '2026-12-30T15:02:00.000Z',
      duration_seconds: 120,
      summary: 'Caller asked about final expense and booked a call.',
      transcript: [
        { speaker: 'agent', text: 'Thank you for calling. I am an AI assistant.' },
        { speaker: 'caller', text: 'I want final expense coverage.' },
      ],
      recording_url: 'https://records.example.com/call-abc-1.mp3',
    };

    const first = await app.inject({ method: 'POST', url: '/api/voice/events', headers: { 'x-voice-token': VOICE_TOKEN }, payload });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ lead_id: leadId, duplicate: false, status: 'completed', outcome: 'appointment_set', provider: 'dograh' });

    const lead = await db.query('select status, last_contacted_at from leads where id = $1', [leadId]);
    expect(lead.rows[0].status).toBe('appointment_scheduled');
    expect(lead.rows[0].last_contacted_at).toBeTruthy();
    const acts = await db.query("select type, body, metadata from lead_activities where lead_id = $1 and type = 'call'", [leadId]);
    expect(acts.rows).toHaveLength(1);
    expect(acts.rows[0].body).toContain('AI call: appointment_set');
    expect(acts.rows[0].metadata.voice_call_id).toBe(first.json().call_id);

    // A retry of the same event updates the same row and does not add another activity.
    const second = await app.inject({ method: 'POST', url: '/api/voice/events', headers: { 'x-voice-token': VOICE_TOKEN }, payload });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ call_id: first.json().call_id, duplicate: true });
    const count = await db.query('select count(*) as n from voice_calls where tenant_id = $1', [TENANT_A]);
    expect(Number(count.rows[0].n)).toBe(1);
    const actsAgain = await db.query("select count(*) as n from lead_activities where lead_id = $1 and type = 'call'", [leadId]);
    expect(Number(actsAgain.rows[0].n)).toBe(1);
  });

  it('accepts a later outcome event for the same call and links a booking', async () => {
    const { leadId, personId } = await addLead();
    const bookingId = await addBooking(leadId, personId, futureSlot(48));
    const base = { external_id: 'call-later-1', direction: 'outbound', to_number: '+18135550142', provider: 'dograh' };
    const inProgress = await app.inject({
      method: 'POST', url: '/api/voice/events', headers: { 'Authorization': `Bearer ${VOICE_TOKEN}` },
      payload: { ...base, status: 'in_progress', transcript: 'Agent: Hello\nCaller: Hi' },
    });
    expect(inProgress.statusCode).toBe(201);
    expect(inProgress.json().outcome).toBeNull();

    const done = await app.inject({
      method: 'POST', url: '/api/voice/events', headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { ...base, status: 'completed', outcome: 'appointment_set', booking_id: bookingId, summary: 'Booked.' },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ call_id: inProgress.json().call_id, lead_id: leadId, outcome: 'appointment_set' });

    const list = await app.inject({ method: 'GET', url: '/api/voice/calls', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    const calls = list.json().calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      direction: 'outbound', outcome: 'appointment_set', lead_id: leadId, booking_id: bookingId,
      first_name: 'Maria', summary: 'Booked.',
    });
    expect(calls[0].booking_start).toBeTruthy();
    expect(calls[0].transcript).toHaveLength(2);

    expect((await app.inject({ method: 'GET', url: '/api/voice/calls' })).statusCode).toBe(401);
  });

  it('shows setup status without exposing keys', async () => {
    const on = await app.inject({ method: 'GET', url: '/api/voice/status', headers: { cookie } });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ webhook_configured: true, calendar_configured: true, provider: 'dograh', timezone: 'America/New_York' });
    expect(JSON.stringify(on.json())).not.toContain('cal_test_key');
    expect(JSON.stringify(on.json())).not.toContain(VOICE_TOKEN);

    delete process.env.CALCOM_API_KEY;
    try {
      const partial = await app.inject({ method: 'GET', url: '/api/voice/status', headers: { cookie } });
      expect(partial.json()).toMatchObject({ webhook_configured: true, calendar_configured: false });
    } finally {
      serverEnv();
    }
    expect((await app.inject({ method: 'GET', url: '/api/voice/status' })).statusCode).toBe(401);
  });
});

describe('voice booking tools', () => {
  it('returns Cal.com slots and removes times blocked by CRM bookings', async () => {
    const { leadId, personId } = await addLead();
    const busySlot = futureSlot(48);
    const freeSlot = futureSlot(72);
    await addBooking(leadId, personId, busySlot);
    const fetchMock = stubCalcom([busySlot.toISOString(), freeSlot.toISOString()]);

    const res = await app.inject({
      method: 'POST', url: '/api/voice/tools/availability', headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { days: 7 },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.timezone).toBe('America/New_York');
    expect(body.slot_minutes).toBe(30);
    expect(body.slots).toHaveLength(1);
    expect(body.slots[0].start).toBe(freeSlot.toISOString());
    expect(body.slots[0].end).toBe(new Date(freeSlot.getTime() + 30 * 60_000).toISOString());

    const callUrl = String(fetchMock.mock.calls[0][0]);
    expect(callUrl).toContain('https://api.cal.com/v2/slots');
    expect(callUrl).toContain('eventTypeId=4242');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer cal_test_key');
  });

  it('returns 503 for availability when Cal.com is not set', async () => {
    delete process.env.CALCOM_API_KEY;
    try {
      const res = await app.inject({
        method: 'POST', url: '/api/voice/tools/availability', headers: { 'x-voice-token': VOICE_TOKEN }, payload: {},
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe('calendar_not_configured');
    } finally {
      serverEnv();
    }
  });

  it('books through Cal.com, stores the booking on the lead and returns the booking id', async () => {
    const { leadId } = await addLead();
    const slot = futureSlot(72);
    const fetchMock = stubCalcom([slot.toISOString()]);

    const res = await app.inject({
      method: 'POST', url: '/api/voice/tools/book', headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { start: slot.toISOString(), lead_id: leadId, notes: 'Wants final expense quote' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      booked: true, lead_id: leadId, provider: 'calcom', status: 'booked',
      start_time: slot.toISOString(), meeting_url: 'https://meet.example.com/abc',
    });
    expect(body.booking_id).toMatch(/^[0-9a-f-]{36}$/);

    const bookCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/bookings'));
    expect(bookCall).toBeTruthy();
    const sent = JSON.parse(String((bookCall![1] as RequestInit).body));
    expect(sent).toMatchObject({
      eventTypeId: 4242,
      start: slot.toISOString(),
      attendee: { name: 'Maria Lopez', email: LEAD_EMAIL, phoneNumber: PHONE, timeZone: 'America/New_York' },
      metadata: { source: 'aqtively_voice', lead_id: leadId },
    });

    const booking = await db.query('select lead_id, provider, status, event_title, meeting_url from calendar_bookings where id = $1', [body.booking_id]);
    expect(booking.rows[0]).toMatchObject({ lead_id: leadId, provider: 'calcom', status: 'booked', event_title: 'AI booked call', meeting_url: 'https://meet.example.com/abc' });
    const lead = await db.query('select status, next_step_label, next_step_at from leads where id = $1', [leadId]);
    expect(lead.rows[0].status).toBe('appointment_scheduled');
    expect(lead.rows[0].next_step_at).toBe(slot.toISOString());
  });

  it('refuses a busy slot and a booking without an email', async () => {
    const { leadId, personId } = await addLead();
    const slot = futureSlot(72);
    await addBooking(leadId, personId, slot);
    stubCalcom([slot.toISOString()]);

    const busy = await app.inject({
      method: 'POST', url: '/api/voice/tools/book', headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { start: slot.toISOString(), lead_id: leadId },
    });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toBe('slot_unavailable');

    const other = futureSlot(96);
    const noEmail = await app.inject({
      method: 'POST', url: '/api/voice/tools/book', headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { start: other.toISOString(), name: 'John Doe', phone: '+18135550111' },
    });
    expect(noEmail.statusCode).toBe(422);
    expect(noEmail.json().error).toBe('email_required');

    const past = await app.inject({
      method: 'POST', url: '/api/voice/tools/book', headers: { 'x-voice-token': VOICE_TOKEN },
      payload: { start: '2020-01-01T15:00:00.000Z', name: 'John Doe', email: 'john@example.com' },
    });
    expect(past.statusCode).toBe(422);
    expect(past.json().error).toBe('invalid_start');
  });
});
