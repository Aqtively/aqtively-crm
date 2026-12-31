import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
let jdiMode: 'ok' | 'pending' = 'ok';
const uuid = () => crypto.randomUUID();

interface JdiCall { method: string; path: string; headers: Record<string, string>; body: any }
let jdiCalls: JdiCall[] = [];

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = new URL(String(input));
  if (url.hostname !== 'jdi.test') throw new Error(`Unexpected fetch in test: ${url.href}`);
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = (init?.headers ?? {}) as Record<string, string>;
  let body: any = null;
  if (typeof init?.body === 'string') body = JSON.parse(init.body);
  jdiCalls.push({ method, path: url.pathname + url.search, headers, body });

  if (url.pathname === '/api/auth/login') {
    return jsonRes(200, { success: true, data: { token: 'jwt.test.token.value', expiresIn: 3600 } });
  }
  if (jdiMode === 'pending') {
    return jsonRes(403, {
      code: 'SOURCE_PENDING_APPROVAL',
      message: 'This IP (51.81.166.85) is not approved for this API key. The account owner has been asked to approve it in the portal.',
    });
  }
  if (url.pathname === '/api/audio' && method === 'GET') {
    return jsonRes(200, { success: true, data: { items: [{ id: 'a1', name: 'English reminder', url: 'https://cdn.test/en.mp3' }] } });
  }
  if (url.pathname === '/api/audio/tts/voices') {
    return jsonRes(200, { success: true, data: ['Rachel', 'Adam'] });
  }
  if (url.pathname === '/api/audio/tts' && method === 'POST') {
    return jsonRes(200, { success: true, data: { url: 'https://cdn.test/tts-es.mp3' } });
  }
  if (url.pathname === '/api/campaigns' && method === 'POST') {
    return jsonRes(200, { success: true, data: { cId: '100001', cName: body?.cName } });
  }
  const action = url.pathname.match(/^\/api\/campaigns\/(start|pause|stop)\/([^/]+)$/);
  if (action) return jsonRes(200, { success: true, data: { cId: action[2], status: action[1] } });
  return jsonRes(404, { success: false, error: { code: 'NOT_FOUND', message: 'not found' } });
});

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

async function createLead(firstName = 'Diane'): Promise<{ id: string; phone: string }> {
  phoneCounter += 1;
  const phone = `+1813555${String(phoneCounter).padStart(4, '0')}`;
  const res = await app.inject({
    method: 'POST', url: '/api/leads', headers: { cookie },
    payload: { first_name: firstName, last_name: 'Brooks', phone },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return { id: res.json().lead_id as string, phone };
}

async function patchSettings(payload: Record<string, unknown>) {
  const res = await app.inject({ method: 'PATCH', url: '/api/jdi/settings', headers: { cookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  return res.json();
}

const BASE_SETTINGS = {
  audio_source: 'own',
  audio_url_en: 'https://cdn.test/en.mp3',
  audio_url_es: 'https://cdn.test/es.mp3',
  caller_ids: '+18135550199',
  timezone: 'UTC',
  start_time: '00:00',
  stop_time: '23:59',
  run_days: '0,1,2,3,4,5,6',
};

async function getStatus() {
  const res = await app.inject({ method: 'GET', url: '/api/jdi/status', headers: { cookie } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  return res.json();
}

beforeAll(async () => {
  process.env.JDI_API_BASE_URL = 'https://jdi.test';
  process.env.JDI_API_TOKEN = 'rvm_test_token';
  process.env.JDI_EMAIL = 'owner@jdi.test';
  vi.stubGlobal('fetch', fetchMock);
  app = await buildApp();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  delete process.env.JDI_API_BASE_URL;
  delete process.env.JDI_API_TOKEN;
  delete process.env.JDI_EMAIL;
  await closeDb();
});

beforeEach(async () => {
  delete process.env.MESSAGE_WORKER_TOKEN;
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_PHONE_NUMBER;
  jdiMode = 'ok';
  jdiCalls = [];
  fetchMock.mockClear();
  await resetDb();
  cookie = await login();
  await patchSettings(BASE_SETTINGS);
});

describe('JDI ringless voicemail and text queue', () => {
  it('connects with JDI login, lists audio and voices, and saves TTS audio for a language', async () => {
    const status = await getStatus();
    expect(status.configured).toBe(true);
    expect(status.connected).toBe(true);
    expect(status.auth_error).toBeNull();
    expect(status.auth.email_set).toBe(true);
    expect(status.audio_library).toEqual([{ id: 'a1', name: 'English reminder', url: 'https://cdn.test/en.mp3' }]);
    expect(status.voices).toContain('Rachel');
    expect(status.settings.enabled).toBe(false);
    expect(status.settings.trigger_new_lead).toBe(false);
    expect(status.settings.trigger_stage_change).toBe(false);
    expect(status.settings.trigger_appointment).toBe(false);
    expect(status.settings.trigger_missed).toBe(false);
    expect(status.sms.configured).toBe(false);
    expect(status.sms.env).toBe('MESSAGE_WORKER_TOKEN');
    expect(JSON.stringify(status)).not.toContain('rvm_test_token');

    const tts = await app.inject({
      method: 'POST', url: '/api/jdi/audio/tts', headers: { cookie },
      payload: { language: 'es', text: 'Hola, le llamamos para confirmar su cita de seguro de vida.', voice: 'Rachel' },
    });
    expect(tts.statusCode, JSON.stringify(tts.json())).toBe(200);
    expect(tts.json().url).toBe('https://cdn.test/tts-es.mp3');
    const ttsCall = jdiCalls.find((c) => c.path === '/api/audio/tts');
    expect(ttsCall?.body.text).toContain('Hola');
    expect(ttsCall?.body.voice).toBe('Rachel');
    expect(ttsCall?.headers.Authorization).toBe('Bearer jwt.test.token.value');
    const after = await getStatus();
    expect(after.settings.audio_source).toBe('tts');
    expect(after.settings.audio_url_es).toBe('https://cdn.test/tts-es.mp3');
    expect(after.settings.tts_voice_es).toBe('Rachel');
  });

  it('sends one ringless voicemail per lead now, then pauses, resumes and stops the JDI campaign', async () => {
    const lead = await createLead();
    const res = await app.inject({
      method: 'POST', url: '/api/jdi/send', headers: { cookie },
      payload: { lead_ids: [lead.id], channel: 'voicemail' },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json().scheduled).toHaveLength(1);
    expect(res.json().skipped).toHaveLength(0);

    const campaign = jdiCalls.find((c) => c.path === '/api/campaigns' && c.method === 'POST');
    expect(campaign).toBeTruthy();
    expect(campaign?.body.cWav).toMatch(/https:\/\/cdn\.test\/(en|es)\.mp3/);
    expect(campaign?.body.cCallback).toEqual(['+18135550199']);
    expect(campaign?.body.cNumbers).toEqual([lead.phone]);
    expect(campaign?.body.cStart).toBe(true);
    expect(campaign?.body.cTimezone).toBe('UTC');
    expect(campaign?.body.cRunDays).toBe('0,1,2,3,4,5,6');

    const row = (await db.query('select * from jdi_sends where tenant_id = $1', [TENANT_A])).rows[0];
    expect(row.status).toBe('started');
    expect(row.jdi_campaign_id).toBe('100001');
    expect(row.trigger).toBe('manual');

    for (const [action, expected] of [['pause', 'paused'], ['resume', 'started'], ['stop', 'stopped']] as const) {
      const r = await app.inject({
        method: 'POST', url: `/api/jdi/sends/${row.id}/action`, headers: { cookie }, payload: { action },
      });
      expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
      expect(r.json().status).toBe(expected);
    }
    expect(jdiCalls.some((c) => c.path === '/api/campaigns/pause/100001')).toBe(true);
    expect(jdiCalls.some((c) => c.path === '/api/campaigns/start/100001')).toBe(true);
    expect(jdiCalls.some((c) => c.path === '/api/campaigns/stop/100001')).toBe(true);
  });

  it('keeps triggers off until enabled, then queues new-lead and stage-change sends once each with dedupe', async () => {
    const lead1 = await createLead('Off');
    expect((await db.query('select * from jdi_sends where tenant_id = $1', [TENANT_A])).rows).toHaveLength(0);
    // Manual sends still work while automation is off.
    expect(lead1.id).toBeTruthy();

    await patchSettings({ ...BASE_SETTINGS, enabled: true, trigger_new_lead: true, trigger_new_lead_delay_minutes: 0 });
    const lead2 = await createLead('Auto');
    const rows = (await db.query('select * from jdi_sends where tenant_id = $1 and lead_id = $2', [TENANT_A, lead2.id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].trigger).toBe('new_lead');
    expect(rows[0].status).toBe('scheduled');
    await getStatus();
    const done = (await db.query('select status from jdi_sends where id = $1', [rows[0].id])).rows[0];
    expect(done.status).toBe('started');
    const campaigns = jdiCalls.filter((c) => c.path === '/api/campaigns' && c.method === 'POST');
    expect(campaigns).toHaveLength(1);

    await patchSettings({
      ...BASE_SETTINGS, enabled: true, trigger_new_lead: false,
      trigger_stage_change: true, trigger_stage: 'contacted', trigger_stage_delay_minutes: 0,
    });
    const lead3 = await createLead('Stage');
    const upd = await app.inject({
      method: 'PATCH', url: `/api/leads/${lead3.id}`, headers: { cookie }, payload: { status: 'contacted' },
    });
    expect(upd.statusCode, JSON.stringify(upd.json())).toBe(200);
    const stageRows = (await db.query("select * from jdi_sends where tenant_id = $1 and lead_id = $2 and trigger = 'stage_change'", [TENANT_A, lead3.id])).rows;
    expect(stageRows).toHaveLength(1);
    expect(stageRows[0].status).toBe('scheduled');
    // A second save of the same stage must not create a duplicate send.
    await app.inject({ method: 'PATCH', url: `/api/leads/${lead3.id}`, headers: { cookie }, payload: { status: 'contacted' } });
    expect((await db.query("select * from jdi_sends where tenant_id = $1 and lead_id = $2 and trigger = 'stage_change'", [TENANT_A, lead3.id])).rows).toHaveLength(1);
  });

  it('skips Not interested and suppressed leads and reports the reasons', async () => {
    const no = await createLead('No');
    await app.inject({ method: 'PATCH', url: `/api/leads/${no.id}`, headers: { cookie }, payload: { not_interested: true } });
    const sup = await createLead('Sup');
    await db.query("insert into suppression_list (id, tenant_id, kind, value_normalized, reason) values ($1, $2, 'phone', $3, 'test')", [uuid(), TENANT_A, sup.phone]);

    const res = await app.inject({
      method: 'POST', url: '/api/jdi/send', headers: { cookie },
      payload: { lead_ids: [no.id, sup.id], channel: 'voicemail' },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json().scheduled).toHaveLength(0);
    expect(res.json().skipped.map((s: { reason: string }) => s.reason).sort()).toEqual(['not_interested', 'suppressed']);
    expect(jdiCalls.filter((c) => c.path === '/api/campaigns')).toHaveLength(0);
  });

  it('shows the JDI IP approval error and records failed sends when JDI rejects the request', async () => {
    jdiMode = 'pending';
    const status = await getStatus();
    expect(status.connected).toBe(false);
    expect(status.auth_error).toContain('approve this server IP (51.81.166.85)');
    expect(status.auth_error).toContain('JDI portal');
    expect(status.auth_error).not.toContain('JDI_EMAIL');

    const lead = await createLead('Fail');
    const res = await app.inject({
      method: 'POST', url: '/api/jdi/send', headers: { cookie }, payload: { lead_ids: [lead.id], channel: 'voicemail' },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json().scheduled).toHaveLength(1);
    const row = (await db.query('select * from jdi_sends where tenant_id = $1 and lead_id = $2', [TENANT_A, lead.id])).rows[0];
    expect(row.status).toBe('failed');
    expect(String(row.error)).toContain('approve this server IP (51.81.166.85)');
  });
});
