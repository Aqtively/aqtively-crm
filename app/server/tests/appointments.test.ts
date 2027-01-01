import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
let phoneCounter = 0;
const uuid = () => crypto.randomUUID();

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
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
  phoneCounter = 0;
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0];
}

async function createLead(firstName = 'Diane'): Promise<string> {
  phoneCounter += 1;
  const res = await app.inject({
    method: 'POST', url: '/api/leads', headers: { cookie },
    payload: { first_name: firstName, last_name: 'Brooks', phone: `+1813555${String(phoneCounter).padStart(4, '0')}` },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
}

async function addMailbox() {
  const res = await app.inject({
    method: 'POST', url: '/api/email/mailboxes', headers: { cookie },
    payload: { label: 'Walter', email_address: 'walter@example.com', role: 'sender', daily_limit: 40 },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
}

async function setAlertPhone() {
  const res = await app.inject({ method: 'PUT', url: '/api/dial/settings', headers: { cookie }, payload: { phone: '+18135550199' } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
}

async function createEvent(leadId: string, startsAt: string, eventType = 'appointment') {
  return app.inject({
    method: 'POST', url: '/api/calendar/events', headers: { cookie },
    payload: { lead_id: leadId, event_type: eventType, title: 'Coverage review', starts_at: startsAt, duration_minutes: 30 },
  });
}

async function getAlerts() {
  const res = await app.inject({ method: 'GET', url: '/api/appointments/alerts', headers: { cookie } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  return res.json() as {
    popups: { id: string; kind: string; message: string }[];
    recent: { id: string; channel: string; kind: string; status: string; error: string | null }[];
  };
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_PHONE_NUMBER;
  delete process.env.TELNYX_API_KEY;
  delete process.env.TELNYX_ACCOUNT_SID;
  delete process.env.TELNYX_TEXML_APP_ID;
  delete process.env.TELNYX_PHONE_NUMBER;
  delete process.env.TELNYX_MESSAGING_PROFILE_ID;
  await resetDb();
  cookie = await login();
  await addMailbox();
  await setAlertPhone();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.TELNYX_API_KEY;
  delete process.env.TELNYX_ACCOUNT_SID;
  delete process.env.TELNYX_TEXML_APP_ID;
  delete process.env.TELNYX_PHONE_NUMBER;
  delete process.env.TELNYX_MESSAGING_PROFILE_ID;
});

describe('appointment alerts', () => {
  it('creates a screen popup, an email reminder and a text reminder when an appointment is scheduled', async () => {
    const leadId = await createLead();
    const startsAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const res = await createEvent(leadId, startsAt);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);

    const data = await getAlerts();
    expect(data.popups).toHaveLength(1);
    expect(data.popups[0].kind).toBe('scheduled');
    expect(data.popups[0].message).toContain('Appointment scheduled: Coverage review with Diane Brooks');

    const email = data.recent.find((a) => a.channel === 'email');
    expect(email).toMatchObject({ kind: 'reminder24h', status: 'queued' });
    const job = await db.query("select kind, recipient_email, recipient_name from email_jobs where kind = 'alert'");
    expect(job.rows).toHaveLength(1);
    expect(job.rows[0]).toMatchObject({ kind: 'alert', recipient_email: OWNER_EMAIL, recipient_name: 'Test Owner' });

    const sms = data.recent.find((a) => a.channel === 'sms');
    expect(sms).toMatchObject({ kind: 'reminder1h', status: 'failed' });
    expect(String(sms?.error ?? '')).toContain('Twilio');

    // Clicking OK closes the popup until the next alert is due.
    const ack = await app.inject({ method: 'POST', url: `/api/appointments/alerts/${data.popups[0].id}/ack`, headers: { cookie } });
    expect(ack.statusCode).toBe(200);
    expect((await getAlerts()).popups).toHaveLength(0);
  });

  it('sends the appointment text reminder through Telnyx when Telnyx is set', async () => {
    process.env.TELNYX_API_KEY = 'KEY_telnyx_test';
    process.env.TELNYX_ACCOUNT_SID = 'f5586561-8ff0-4291-a51b-c7dfe4139ff9';
    process.env.TELNYX_TEXML_APP_ID = '1293384261075731499';
    process.env.TELNYX_PHONE_NUMBER = '+18135550100';
    process.env.TELNYX_MESSAGING_PROFILE_ID = 'msg_profile_1';

    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ data: { id: 'tx_msg_1' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));

    const leadId = await createLead('Elena');
    const startsAt = new Date(Date.now() + 30 * 60_000).toISOString();
    expect((await createEvent(leadId, startsAt)).statusCode).toBe(201);

    const data = await getAlerts();
    const sms = data.recent.find((a) => a.channel === 'sms');
    expect(sms).toMatchObject({ kind: 'reminder1h', status: 'sent', error: null });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.telnyx.com/v2/messages');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer KEY_telnyx_test');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({
      from: '+18135550100',
      to: '+18135550199',
      messaging_profile_id: 'msg_profile_1',
    });
    expect(body.text).toContain('Coverage review');
  });

  it('schedules day-before and hour-before popups and cancels them when the event is deleted', async () => {
    const leadId = await createLead('Ana');
    const startsAt = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
    const res = await createEvent(leadId, startsAt);
    expect(res.statusCode).toBe(201);
    const event = res.json().event;

    const before = await db.query(
      "select channel, kind, status from appointment_alerts where event_id = $1 order by channel, kind, due_at",
      [event.id],
    );
    const keys = before.rows.map((r) => `${r.channel}:${r.kind}:${r.status}`);
    expect(keys).toContain('popup:scheduled:pending');
    expect(keys).toContain('popup:reminder24h:pending');
    expect(keys).toContain('popup:reminder1h:pending');
    expect(keys).toContain('email:reminder24h:pending');
    expect(keys).toContain('sms:reminder1h:pending');
    expect((await getAlerts()).popups.map((p) => p.kind)).toEqual(['scheduled']);

    const del = await app.inject({ method: 'DELETE', url: `/api/calendar/events/${event.id}`, headers: { cookie } });
    expect(del.statusCode).toBe(200);
    const after = await db.query("select status from appointment_alerts where event_id = $1", [event.id]);
    expect(after.rows.every((r) => r.status === 'canceled')).toBe(true);
  });
});

describe('missed appointments and Not interested', () => {
  it('lists a past appointment as missed until the stage changes', async () => {
    const leadId = await createLead('Ben');
    const past = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    const res = await createEvent(leadId, past);
    expect(res.statusCode).toBe(201);

    const missed = await app.inject({ method: 'GET', url: '/api/appointments/missed', headers: { cookie } });
    expect(missed.statusCode).toBe(200);
    expect(missed.json().missed).toHaveLength(1);
    expect(missed.json().missed[0]).toMatchObject({ lead_id: leadId, lead_name: 'Ben Brooks', title: 'Coverage review', source: 'crm' });

    const done = await app.inject({ method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie }, payload: { status: 'appointment_completed' } });
    expect(done.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/appointments/missed', headers: { cookie } });
    expect(after.json().missed).toHaveLength(0);
  });

  it('marks a lead Not interested, shows it in the Not interested tab and removes it from missed appointments', async () => {
    const leadId = await createLead('Cara');
    const past = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    expect((await createEvent(leadId, past)).statusCode).toBe(201);
    expect((await app.inject({ method: 'GET', url: '/api/appointments/missed', headers: { cookie } })).json().missed).toHaveLength(1);

    const mark = await app.inject({ method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie }, payload: { not_interested: true } });
    expect(mark.statusCode).toBe(200);
    expect(mark.json().not_interested).toBe(true);

    expect((await app.inject({ method: 'GET', url: '/api/appointments/missed', headers: { cookie } })).json().missed).toHaveLength(0);

    const tab = await app.inject({ method: 'GET', url: '/api/leads?tab=not_interested', headers: { cookie } });
    expect(tab.statusCode).toBe(200);
    expect(tab.json().leads.map((l: { id: string }) => l.id)).toEqual([leadId]);
    expect(tab.json().leads[0].not_interested).toBe(1);

    const otherTab = await app.inject({ method: 'GET', url: '/api/leads?tab=appointment', headers: { cookie } });
    expect(otherTab.json().leads).toHaveLength(0);

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } });
    expect(detail.json().lead.not_interested).toBe(true);

    // Turning the flag off puts the lead back in the regular tabs.
    const unmark = await app.inject({ method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie }, payload: { not_interested: false } });
    expect(unmark.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/leads?tab=not_interested', headers: { cookie } })).json().leads).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/api/leads?tab=appointment', headers: { cookie } })).json().leads).toHaveLength(1);
  });
});
