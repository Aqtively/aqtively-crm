import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { bridgeTwiml, signBridgeToken, verifyBridgeToken } from '../src/bridgeDial.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';
const SID = 'ACtest0000000000000000000000000001';
const TOKEN = 'test-auth-token-secret';
const FROM = '+15005550006';
const TELNYX_KEY = 'KEYtest0000000000000000000000000001';
const TELNYX_ACCOUNT = 'f5586561-8ff0-4291-a51b-c7dfe4139ff9';
const TELNYX_APP = '1293384261075731499';
const TELNYX_FROM = '+18135550111';

let app: FastifyInstance;
let ownerCookie = '';
let agentCookie = '';
const uuid = () => crypto.randomUUID();
const envKeys = [
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER',
  'TELNYX_API_KEY', 'TELNYX_ACCOUNT_SID', 'TELNYX_TEXML_APP_ID', 'TELNYX_PHONE_NUMBER',
  'PUBLIC_BASE_URL', 'RENDER_EXTERNAL_URL', 'VOICE_CALLING_HOURS', 'VOICE_TIMEZONE',
] as const;
const savedEnv: Record<string, string | undefined> = {};

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  const hash = await hashPassword(PASSWORD);
  for (const [email, name, role] of [
    [OWNER_EMAIL, 'Test Owner', 'owner'],
    [AGENT_EMAIL, 'Test Agent', 'agent'],
  ] as const) {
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

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
}

async function setPhone(phone: string | null, cookie = ownerCookie) {
  return app.inject({ method: 'PUT', url: '/api/dial/settings', headers: { cookie }, payload: { phone } });
}

async function startCall(leadId: string, cookie = ownerCookie) {
  return app.inject({ method: 'POST', url: '/api/dial/call', headers: { cookie }, payload: { lead_id: leadId } });
}

function enableTwilio() {
  process.env.TWILIO_ACCOUNT_SID = SID;
  process.env.TWILIO_AUTH_TOKEN = TOKEN;
  process.env.TWILIO_PHONE_NUMBER = FROM;
  process.env.PUBLIC_BASE_URL = 'https://crm.example.test';
}

function disableTwilio() {
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_PHONE_NUMBER;
}

function enableTelnyx() {
  process.env.TELNYX_API_KEY = TELNYX_KEY;
  process.env.TELNYX_ACCOUNT_SID = TELNYX_ACCOUNT;
  process.env.TELNYX_TEXML_APP_ID = TELNYX_APP;
  process.env.TELNYX_PHONE_NUMBER = TELNYX_FROM;
  process.env.PUBLIC_BASE_URL = 'https://crm.example.test';
}

function disableTelnyx() {
  delete process.env.TELNYX_API_KEY;
  delete process.env.TELNYX_ACCOUNT_SID;
  delete process.env.TELNYX_TEXML_APP_ID;
  delete process.env.TELNYX_PHONE_NUMBER;
}

beforeAll(async () => {
  for (const k of envKeys) savedEnv[k] = process.env[k];
  app = await buildApp();
});

afterAll(async () => {
  for (const k of envKeys) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  ownerCookie = await login(OWNER_EMAIL);
  agentCookie = await login(AGENT_EMAIL);
  process.env.VOICE_CALLING_HOURS = '00:00-23:59';
  process.env.VOICE_TIMEZONE = 'America/New_York';
  delete process.env.RENDER_EXTERNAL_URL;
  disableTwilio();
  disableTelnyx();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('iPhone bridge dial settings', () => {
  it('saves and clears the signed-in user iPhone number and validates it', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/dial/settings', headers: { cookie: ownerCookie } });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ configured: false, phone: null, caller_id: null });

    // Invalid phone is rejected; valid US formats are saved as E.164.
    expect((await setPhone('not a phone')).statusCode).toBe(422);
    const saved = await setPhone('(941) 555-0100');
    expect(saved.statusCode, JSON.stringify(saved.json())).toBe(200);
    expect(saved.json()).toMatchObject({ configured: false, phone: '+19415550100', caller_id: null });

    // Setting Twilio env vars turns configured on and exposes the caller ID.
    enableTwilio();
    const configured = await app.inject({ method: 'GET', url: '/api/dial/settings', headers: { cookie: ownerCookie } });
    expect(configured.json()).toEqual({ configured: true, phone: '+19415550100', caller_id: FROM });

    // An agent has their own iPhone number and does not change the owner's.
    const agentSet = await setPhone('+13055550199', agentCookie);
    expect(agentSet.statusCode).toBe(200);
    expect(agentSet.json().phone).toBe('+13055550199');
    const ownerStill = await app.inject({ method: 'GET', url: '/api/dial/settings', headers: { cookie: ownerCookie } });
    expect(ownerStill.json().phone).toBe('+19415550100');

    const audit = await db.query("select action from audit_events where action = 'user.dial_phone_updated'");
    expect(audit.rows.length).toBe(2);
    // The audit stores only the last 4 digits, not the full number.
    const after = await db.query("select after from audit_events where action = 'user.dial_phone_updated' limit 1");
    const afterObj = typeof after.rows[0].after === 'string' ? JSON.parse(after.rows[0].after) : after.rows[0].after;
    expect(afterObj.dial_phone).toBe('***0100');

    // Empty value clears the number.
    const cleared = await setPhone('');
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().phone).toBeNull();

    // Login is required.
    expect((await app.inject({ method: 'GET', url: '/api/dial/settings' })).statusCode).toBe(401);
    expect((await setPhone('+19415550100', '')).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: '/api/dial/settings', payload: { phone: null } })).statusCode).toBe(401);
  });
});

describe('start a bridge call from the CRM', () => {
  it('blocks calls without setup, without an iPhone, for DNC leads and outside lead-local hours', async () => {
    const leadId = await createLead({
      first_name: 'Ann', last_name: 'One', phone: '+18135550301', city: 'Tampa', state: 'FL',
    });

    // No iPhone number and no Twilio setup: iPhone message comes first.
    const noPhone = await startCall(leadId);
    expect(noPhone.statusCode).toBe(409);
    expect(noPhone.json().error).toBe('iphone_missing');

    await setPhone('(941) 555-0100');
    const notConfigured = await startCall(leadId);
    expect(notConfigured.statusCode).toBe(503);
    expect(notConfigured.json().error).toBe('calling_not_configured');

    enableTwilio();

    // DNC leads are always blocked.
    await db.query('update leads set do_not_contact = 1 where id = $1', [leadId]);
    const dnc = await startCall(leadId);
    expect(dnc.statusCode).toBe(409);
    expect(dnc.json().error).toBe('dnc_blocked');
    await db.query('update leads set do_not_contact = 0 where id = $1', [leadId]);

    // Outside lead-local calling hours: build a one-hour window that excludes the current NY hour.
    const now = new Date();
    const hr = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(now),
    );
    const startHr = (hr + 2) % 24;
    const endPart = startHr === 23 ? '23:59' : `${String(startHr + 1).padStart(2, '0')}:00`;
    process.env.VOICE_CALLING_HOURS = `${String(startHr).padStart(2, '0')}:00-${endPart}`;
    const closed = await startCall(leadId);
    expect(closed.statusCode, JSON.stringify(closed.json())).toBe(409);
    expect(closed.json().error).toBe('outside_calling_hours');
    process.env.VOICE_CALLING_HOURS = '00:00-23:59';

    // Unknown lead and deleted lead.
    expect((await startCall(uuid())).statusCode).toBe(404);
    await db.query("update leads set deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = $1", [leadId]);
    expect((await startCall(leadId)).statusCode).toBe(404);

    // Login is required.
    expect((await startCall(leadId, '')).statusCode).toBe(401);
  });

  it('rings the user iPhone through Twilio and returns bridge TwiML that dials the lead', async () => {
    const leadId = await createLead({
      first_name: 'Bob', last_name: 'Two', phone: '+18135550302', city: 'Austin', state: 'TX',
    });
    await setPhone('(941) 555-0100');
    enableTwilio();

    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ sid: 'CA1234567890', status: 'queued' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await startCall(leadId);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json()).toEqual({ ok: true, lead_name: 'Bob Two', status: 'queued', call_sid: 'CA1234567890' });

    // Twilio REST call: form POST to the account Calls resource with Basic auth.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls[0].url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls.json`);
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`);
    const body = new URLSearchParams(String(calls[0].init.body));
    expect(body.get('To')).toBe('+19415550100');
    expect(body.get('From')).toBe(FROM);
    expect(body.get('MachineDetection')).toBe('Enable');
    expect(body.get('Timeout')).toBe('30');
    const bridgeUrl = new URL(body.get('Url')!);
    expect(bridgeUrl.origin + bridgeUrl.pathname).toBe('https://crm.example.test/api/voice/bridge/twiml');
    const token = bridgeUrl.searchParams.get('token')!;

    // TwiML endpoint is public but needs the signed token; it dials the lead with the Twilio caller ID.
    const twiml = await app.inject({
      method: 'GET',
      url: `/api/voice/bridge/twiml?token=${encodeURIComponent(token)}`,
    });
    expect(twiml.statusCode).toBe(200);
    expect(twiml.headers['content-type']).toContain('text/xml');
    expect(twiml.body).toContain(`<Dial callerId="${FROM}"><Number>+18135550302</Number></Dial>`);

    // Voicemail answer on the iPhone leg hangs up instead of dialing the lead.
    const machine = await app.inject({
      method: 'GET',
      url: `/api/voice/bridge/twiml?token=${encodeURIComponent(token)}&AnsweredBy=machine_start`,
    });
    expect(machine.statusCode).toBe(200);
    expect(machine.body).toContain('<Hangup/>');
    expect(machine.body).not.toContain('<Number>');

    // Tampered, missing and expired tokens are rejected.
    const bad = await app.inject({ method: 'GET', url: '/api/voice/bridge/twiml?token=abc.def' });
    expect(bad.statusCode).toBe(403);
    expect(bad.body).toContain('<Reject/>');
    expect((await app.inject({ method: 'GET', url: '/api/voice/bridge/twiml' })).statusCode).toBe(403);
    expect(verifyBridgeToken(token, TOKEN)).toMatchObject({ p: '+18135550302', c: FROM });
    expect(verifyBridgeToken(token, 'wrong-secret')).toBeNull();
    expect(verifyBridgeToken(token, TOKEN, Date.now() + 11 * 60 * 1000)).toBeNull();
    const expired = signBridgeToken({ p: '+18135550302', c: FROM, e: Date.now() - 1000 }, TOKEN);
    expect(bridgeTwiml(expired).status).toBe(403);

    // Audit row is written with the call SID and only the last 4 digits of the agent phone.
    const audit = await db.query("select after from audit_events where action = 'lead.bridge_call_started'");
    expect(audit.rows.length).toBe(1);
    const auditAfter = typeof audit.rows[0].after === 'string' ? JSON.parse(audit.rows[0].after) : audit.rows[0].after;
    expect(auditAfter).toMatchObject({ call_sid: 'CA1234567890', agent_phone_last4: '0100' });
  });

  it('rings the user iPhone through Telnyx and returns bridge XML that dials the lead', async () => {
    const leadId = await createLead({
      first_name: 'Dana', last_name: 'Four', phone: '+18135550304', city: 'Tampa', state: 'FL',
    });
    await setPhone('(941) 555-0100');
    enableTelnyx();

    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ sid: 'call_tx_123', status: 'queued' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await startCall(leadId);
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json()).toEqual({ ok: true, lead_name: 'Dana Four', status: 'queued', call_sid: 'call_tx_123' });

    // Telnyx TeXML call: JSON POST to the account Calls resource with the API key.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls[0].url).toBe(`https://api.telnyx.com/v2/texml/Accounts/${TELNYX_ACCOUNT}/Calls`);
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TELNYX_KEY}`);
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({
      From: TELNYX_FROM,
      To: '+19415550100',
      ApplicationSid: TELNYX_APP,
      Timeout: 30,
      MachineDetection: 'Enable',
      DetectionMode: 'Premium',
      AsyncAmd: false,
      UrlMethod: 'GET',
      StatusCallbackMethod: 'GET',
    });
    const bridgeUrl = new URL(body.Url);
    expect(bridgeUrl.origin + bridgeUrl.pathname).toBe('https://crm.example.test/api/voice/bridge/twiml');
    expect(body.StatusCallback).toBe(body.Url);
    const token = bridgeUrl.searchParams.get('token')!;

    // Telnyx sends AnsweredBy to the status callback (same URL). Human dials the lead.
    const twiml = await app.inject({
      method: 'GET',
      url: `/api/voice/bridge/twiml?token=${encodeURIComponent(token)}&AnsweredBy=human`,
    });
    expect(twiml.statusCode).toBe(200);
    expect(twiml.headers['content-type']).toContain('text/xml');
    expect(twiml.body).toContain(`<Dial callerId="${TELNYX_FROM}"><Number>+18135550304</Number></Dial>`);

    // Voicemail or fax on the iPhone leg hangs up instead of dialing the lead.
    const machine = await app.inject({
      method: 'GET',
      url: `/api/voice/bridge/twiml?token=${encodeURIComponent(token)}&AnsweredBy=machine_start`,
    });
    expect(machine.statusCode).toBe(200);
    expect(machine.body).toContain('<Hangup/>');
    expect(machine.body).not.toContain('<Number>');
    const fax = await app.inject({
      method: 'GET',
      url: `/api/voice/bridge/twiml?token=${encodeURIComponent(token)}&AnsweredBy=fax`,
    });
    expect(fax.body).toContain('<Hangup/>');

    // The bridge token is signed with the Telnyx API key, not the Twilio auth token.
    expect(verifyBridgeToken(token, TELNYX_KEY)).toMatchObject({ p: '+18135550304', c: TELNYX_FROM });
    expect(verifyBridgeToken(token, TOKEN)).toBeNull();

    // Telnyx wins when both providers are configured; settings show the Telnyx caller ID.
    enableTwilio();
    const settings = await app.inject({ method: 'GET', url: '/api/dial/settings', headers: { cookie: ownerCookie } });
    expect(settings.json()).toMatchObject({ configured: true, caller_id: TELNYX_FROM });

    // Audit row records the provider and call id, and only the last 4 digits of the agent phone.
    const audit = await db.query("select after from audit_events where action = 'lead.bridge_call_started' order by rowid desc limit 1");
    const auditAfter = typeof audit.rows[0].after === 'string' ? JSON.parse(audit.rows[0].after) : audit.rows[0].after;
    expect(auditAfter).toMatchObject({ provider: 'telnyx', call_sid: 'call_tx_123', agent_phone_last4: '0100' });
  });

  it('accepts Twilio-style POST callbacks with form, JSON and query fields', async () => {
    enableTwilio();
    const token = signBridgeToken({ p: '+18135550306', c: FROM, e: Date.now() + 60_000 }, TOKEN);

    // Form callback: AnsweredBy in the form body, token in the query string.
    const form = await app.inject({
      method: 'POST',
      url: `/api/voice/bridge/twiml?token=${encodeURIComponent(token)}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'AnsweredBy=human&CallSid=CA123',
    });
    expect(form.statusCode, form.body).toBe(200);
    expect(form.headers['content-type']).toContain('text/xml');
    expect(form.body).toContain(`<Dial callerId="${FROM}"><Number>+18135550306</Number></Dial>`);

    // Form callback with charset and token in the form body: voicemail hangs up.
    const formCharset = await app.inject({
      method: 'POST',
      url: '/api/voice/bridge/twiml',
      headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
      payload: `token=${encodeURIComponent(token)}&AnsweredBy=machine_start`,
    });
    expect(formCharset.statusCode, formCharset.body).toBe(200);
    expect(formCharset.body).toContain('<Hangup/>');
    expect(formCharset.body).not.toContain('<Number>');

    // JSON callback still works.
    const json = await app.inject({
      method: 'POST',
      url: `/api/voice/bridge/twiml?token=${encodeURIComponent(token)}`,
      payload: { AnsweredBy: 'human' },
    });
    expect(json.statusCode, json.body).toBe(200);
    expect(json.body).toContain('<Dial');

    // A bad form token is rejected with XML, not a parser error.
    const bad = await app.inject({
      method: 'POST',
      url: '/api/voice/bridge/twiml',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'token=bogus&AnsweredBy=human',
    });
    expect(bad.statusCode).toBe(403);
    expect(bad.body).toContain('<Reject/>');
  });

  it('reports a Telnyx error without leaking the API key', async () => {
    const leadId = await createLead({
      first_name: 'Eve', last_name: 'Five', phone: '+18135550305', city: 'Austin', state: 'TX',
    });
    await setPhone('(941) 555-0100');
    enableTelnyx();

    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ errors: [{ title: 'Unprocessable', detail: "Can't be blank: To" }] }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      }),
    ));
    const bad = await startCall(leadId);
    expect(bad.statusCode).toBe(502);
    expect(bad.json()).toEqual({ error: 'telnyx_error', message: "Can't be blank: To" });
    expect(JSON.stringify(bad.json())).not.toContain(TELNYX_KEY);

    // Network failure gives a clear 502.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    const down = await startCall(leadId);
    expect(down.statusCode).toBe(502);
    expect(down.json().error).toBe('telnyx_error');
  });

  it('reports a Twilio error without leaking credentials and an agent can use their own phone', async () => {
    const leadId = await createLead({
      first_name: 'Cara', last_name: 'Three', phone: '+18135550303', city: 'New York', state: 'NY',
    });
    await setPhone('(305) 555-0199', agentCookie);
    enableTwilio();

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ code: 21211, message: 'The To number is invalid.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const bad = await startCall(leadId, agentCookie);
    expect(bad.statusCode).toBe(502);
    expect(bad.json()).toEqual({ error: 'twilio_error', message: 'The To number is invalid.' });
    expect(JSON.stringify(bad.json())).not.toContain(TOKEN);
    const body = new URLSearchParams(String((fetchMock.mock.calls[0] as any[])[1].body));
    expect(body.get('To')).toBe('+13055550199');

    // Network failure gives a clear 502.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    const down = await startCall(leadId, agentCookie);
    expect(down.statusCode).toBe(502);
    expect(down.json().error).toBe('twilio_error');
  });
});
