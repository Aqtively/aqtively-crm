import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import {
  decryptPushPayload, encryptPushPayload, flushPushOutbox, getVapidKeys, vapidAuthorization, verifyVapidAuthorization,
} from '../src/push.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const INGEST_KEY = 'test_ingest_key_123456';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';

const uuid = () => crypto.randomUUID();

interface Device {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  publicKey: Buffer;
  privateKey: Buffer;
  auth: string;
}

/** A fake browser: real P-256 keys so the server encrypts exactly as it does for a phone. */
function makeDevice(): Device {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKey = ecdh.getPublicKey();
  const auth = crypto.randomBytes(16);
  return {
    endpoint: `https://push.example.test/send/${crypto.randomBytes(8).toString('hex')}`,
    keys: { p256dh: publicKey.toString('base64url'), auth: auth.toString('base64url') },
    publicKey,
    privateKey: ecdh.getPrivateKey(),
    auth: auth.toString('base64url'),
  };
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
  const websiteSource = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel)
     VALUES ($1, $2, 'website_main', 'Website', 'website'), ($3, $2, 'manual', 'Manual', 'manual')`,
    [websiteSource, TENANT_A, uuid()],
  );
  const keyHash = crypto.createHash('sha256').update(INGEST_KEY).digest('hex');
  await db.query(
    `INSERT INTO api_keys (id, tenant_id, lead_source_id, label, key_prefix, key_hash)
     VALUES ($1, $2, $3, 'Test key', 'test_inges', $4)`,
    [uuid(), TENANT_A, websiteSource, keyHash],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

function authHeaders(extra: Record<string, string> = {}) {
  return { cookie, ...extra };
}

async function subscribe(device: Device) {
  return app.inject({
    method: 'POST',
    url: '/api/push/subscribe',
    headers: authHeaders(),
    payload: { endpoint: device.endpoint, keys: device.keys },
  });
}

async function enable(device: Device) {
  const sub = await subscribe(device);
  expect(sub.statusCode).toBe(201);
  const pref = await app.inject({
    method: 'PATCH',
    url: '/api/push/preferences',
    headers: authHeaders(),
    payload: { enabled: true },
  });
  expect(pref.statusCode).toBe(200);
  return pref.json();
}

interface CapturedPush {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
}

/** Stub fetch and record each push attempt. Returns the captured list. */
function stubPushService(statusFor: (url: string) => number = () => 201): CapturedPush[] {
  const calls: CapturedPush[] = [];
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    calls.push({
      url: String(url),
      headers: Object.fromEntries(
        Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
      ),
      body: Buffer.from(init.body as Uint8Array),
    });
    const status = statusFor(String(url));
    return { ok: status >= 200 && status < 300, status } as Response;
  });
  return calls;
}

function decryptFor(device: Device, push: CapturedPush) {
  return JSON.parse(decryptPushPayload(push.body, device.privateKey, device.publicKey, device.auth).toString('utf8')) as {
    title: string; body: string; url: string; tag?: string;
  };
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('condition not met in time');
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await closeDb();
});

beforeEach(async () => {
  vi.unstubAllGlobals();
  await resetDb();
  cookie = await login();
});

describe('web push encryption and VAPID', () => {
  it('encrypts a payload that the device keys can decrypt', () => {
    const device = makeDevice();
    const message = { title: 'New lead', body: 'Maria Lopez · Website', url: '/#/leads?lead=1' };
    const body = encryptPushPayload(JSON.stringify(message), device.keys.p256dh, device.keys.auth);
    // Header: salt(16) + rs(4) + idlen(1) + keyid(65).
    expect(body[20]).toBe(65);
    const plain = decryptPushPayload(body, device.privateKey, device.publicKey, device.keys.auth).toString('utf8');
    expect(JSON.parse(plain)).toEqual(message);
  });

  it('builds a VAPID header that verifies with the public key', async () => {
    const keys = await getVapidKeys(db);
    expect(keys.publicKey).toBeTruthy();
    const header = vapidAuthorization('https://push.example.test/send/abc', keys);
    expect(header.startsWith('vapid t=')).toBe(true);
    const claims = verifyVapidAuthorization(header, keys);
    expect(claims).not.toBeNull();
    expect(claims!.aud).toBe('https://push.example.test');
    expect(claims!.sub.startsWith('mailto:')).toBe(true);
    expect(claims!.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    // Wrong key must fail.
    expect(verifyVapidAuthorization(header, { ...keys, publicKey: 'x' + keys.publicKey.slice(1) })).toBeNull();
  });
});

describe('push subscription settings', () => {
  it('starts off, validates subscriptions, and requires a device before turning on', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/push/settings', headers: authHeaders() });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().enabled).toBe(false);
    expect(initial.json().subscriptions).toBe(0);
    expect(initial.json().public_key).toBeTruthy();
    expect(initial.json().new_leads).toBe(true);
    expect(initial.json().new_messages).toBe(true);

    // Turning on without a device is refused.
    const early = await app.inject({
      method: 'PATCH', url: '/api/push/preferences', headers: authHeaders(), payload: { enabled: true },
    });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe('no_subscription');

    // Bad endpoint and bad keys are refused.
    const device = makeDevice();
    const badEndpoint = await app.inject({
      method: 'POST', url: '/api/push/subscribe', headers: authHeaders(),
      payload: { endpoint: 'http://push.example.test/x', keys: device.keys },
    });
    expect(badEndpoint.statusCode).toBe(422);
    expect(badEndpoint.json().error).toBe('invalid_subscription');
    const badKeys = await app.inject({
      method: 'POST', url: '/api/push/subscribe', headers: authHeaders(),
      payload: { endpoint: device.endpoint, keys: { p256dh: 'abc', auth: device.keys.auth } },
    });
    expect(badKeys.statusCode).toBe(422);
    const badAuth = await app.inject({
      method: 'POST', url: '/api/push/subscribe', headers: authHeaders(),
      payload: { endpoint: device.endpoint, keys: { p256dh: device.keys.p256dh, auth: 'abcd' } },
    });
    expect(badAuth.statusCode).toBe(422);

    // Good device: saved, but alerts stay off until the user enables them.
    const sub = await subscribe(device);
    expect(sub.statusCode).toBe(201);
    expect(sub.json().subscriptions).toBe(1);
    expect(sub.json().enabled).toBe(false);

    const on = await app.inject({
      method: 'PATCH', url: '/api/push/preferences', headers: authHeaders(),
      payload: { enabled: true, new_leads: true, new_messages: false },
    });
    expect(on.statusCode).toBe(200);
    expect(on.json().enabled).toBe(true);
    expect(on.json().new_messages).toBe(false);

    // Unsubscribe removes the device and turns alerts off.
    const off = await app.inject({
      method: 'POST', url: '/api/push/unsubscribe', headers: authHeaders(), payload: { endpoint: device.endpoint },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().subscriptions).toBe(0);
    expect(off.json().enabled).toBe(false);
  });

  it('does not send alerts while notifications are off', async () => {
    const device = makeDevice();
    expect((await subscribe(device)).statusCode).toBe(201);
    const calls = stubPushService();

    const lead = await app.inject({
      method: 'POST', url: '/api/v1/ingest/leads', headers: { 'x-api-key': INGEST_KEY },
      payload: { first_name: 'Maria', last_name: 'Lopez', email: 'maria.off@example.com', phone: '(813) 555-0142' },
    });
    expect(lead.statusCode).toBe(201);
    await flushPushOutbox();
    await waitFor(async () => {
      const rows = await db.query("select count(*) as n from push_outbox where status = 'pending'");
      return Number(rows.rows[0].n) === 0;
    });
    expect(calls).toHaveLength(0);
    const outbox = await db.query('select status, sent_count from push_outbox');
    expect(outbox.rows.every((r) => r.status === 'skipped')).toBe(true);
  });
});

describe('push alerts', () => {
  it('sends a new-lead alert with encrypted payload and valid VAPID header', async () => {
    const device = makeDevice();
    await enable(device);
    const calls = stubPushService();

    const lead = await app.inject({
      method: 'POST', url: '/api/v1/ingest/leads', headers: { 'x-api-key': INGEST_KEY },
      payload: { first_name: 'Maria', last_name: 'Lopez', email: 'maria.push@example.com', phone: '(813) 555-0142' },
    });
    expect(lead.statusCode).toBe(201);
    const leadId = lead.json().lead_id as string;

    await waitFor(async () => {
      const rows = await db.query("select status from push_outbox order by created_at desc limit 1");
      return rows.rows[0] && rows.rows[0].status !== 'pending';
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(device.endpoint);
    expect(calls[0].headers['content-encoding']).toBe('aes128gcm');
    expect(calls[0].headers.ttl).toBe('86400');
    const keys = await getVapidKeys(db);
    expect(verifyVapidAuthorization(calls[0].headers.authorization, keys)).not.toBeNull();

    const alert = decryptFor(device, calls[0]);
    expect(alert.title).toBe('New lead');
    expect(alert.body).toBe('Maria Lopez · Website');
    expect(alert.url).toBe(`/#/leads?lead=${leadId}`);

    const outbox = await db.query('select status, sent_count from push_outbox');
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0].status).toBe('sent');
    expect(outbox.rows[0].sent_count).toBe(1);
    const sub = await db.query('select last_used_at from push_subscriptions');
    expect(sub.rows[0].last_used_at).toBeTruthy();
  });

  it('sends new-message alerts only when the message switch is on', async () => {
    const device = makeDevice();
    await enable(device);
    await app.inject({
      method: 'PATCH', url: '/api/push/preferences', headers: authHeaders(), payload: { new_messages: false },
    });
    const calls = stubPushService();

    const start = await app.inject({
      method: 'POST', url: '/api/v1/chat/start',
      payload: { name: 'Maria Lopez', email: 'maria.chat@example.com', message: 'I want a quote.' },
    });
    expect(start.statusCode).toBe(201);
    const token = start.json().token as string;

    await waitFor(async () => {
      const rows = await db.query("select count(*) as n from push_outbox where status = 'pending'");
      return Number(rows.rows[0].n) === 0;
    });
    // Only the new lead alert went out; the message alert was skipped.
    expect(calls).toHaveLength(1);
    expect(decryptFor(device, calls[0]).title).toBe('New lead');
    const kinds = await db.query('select kind, status from push_outbox order by kind');
    expect(kinds.rows).toEqual([
      { kind: 'new_lead', status: 'sent' },
      { kind: 'new_message', status: 'skipped' },
    ]);

    // Turn message alerts on: the next visitor message sends an alert.
    await app.inject({
      method: 'PATCH', url: '/api/push/preferences', headers: authHeaders(), payload: { new_messages: true },
    });
    const msg = await app.inject({
      method: 'POST', url: '/api/v1/chat/messages', headers: { 'x-chat-token': token },
      payload: { body: 'Please call me at 3pm.' },
    });
    expect(msg.statusCode).toBe(201);
    await waitFor(async () => {
      const rows = await db.query("select status from push_outbox where kind = 'new_message' order by created_at desc limit 1");
      return rows.rows[0] && rows.rows[0].status !== 'pending';
    });
    expect(calls).toHaveLength(2);
    const alert = decryptFor(device, calls[1]);
    expect(alert.title).toBe('New message');
    expect(alert.body).toContain('Maria Lopez: Please call me at 3pm.');
    expect(alert.url).toBe('/#/inbox');
  });

  it('removes a device whose push subscription is gone (HTTP 410)', async () => {
    const device = makeDevice();
    await enable(device);
    stubPushService(() => 410);

    const lead = await app.inject({
      method: 'POST', url: '/api/v1/ingest/leads', headers: { 'x-api-key': INGEST_KEY },
      payload: { first_name: 'Ana', last_name: 'Diaz', email: 'ana.gone@example.com', phone: '(813) 555-0143' },
    });
    expect(lead.statusCode).toBe(201);
    await waitFor(async () => {
      const rows = await db.query("select status from push_outbox order by created_at desc limit 1");
      return rows.rows[0] && rows.rows[0].status !== 'pending';
    });
    const subs = await db.query('select count(*) as n from push_subscriptions');
    expect(Number(subs.rows[0].n)).toBe(0);
    const outbox = await db.query('select status, sent_count, error from push_outbox');
    expect(outbox.rows[0].status).toBe('failed');
    expect(outbox.rows[0].sent_count).toBe(0);
    expect(String(outbox.rows[0].error)).toContain('subscription_expired');
  });

  it('sends a test notification to the signed-in user only', async () => {
    const device = makeDevice();
    const noDevice = await app.inject({ method: 'POST', url: '/api/push/test', headers: authHeaders() });
    expect(noDevice.statusCode).toBe(409);
    expect(noDevice.json().error).toBe('no_subscription');

    await subscribe(device);
    const calls = stubPushService();
    const res = await app.inject({ method: 'POST', url: '/api/push/test', headers: authHeaders() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sent: 1, failed: 0 });
    expect(calls).toHaveLength(1);
    const alert = decryptFor(device, calls[0]);
    expect(alert.title).toBe('Test notification');
    expect(alert.url).toBe('/#/settings');
  });
});
