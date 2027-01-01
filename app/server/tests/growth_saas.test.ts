import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb, pool } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { listActiveGrowthTenants } from '../src/billing.js';

const PLATFORM_TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let ownerCookie = '';
let ownerCsrf = '';
let agentCookie = '';
let agentCsrf = '';
let ipCounter = 10;

const uuid = () => crypto.randomUUID();

interface AuthHeaders extends Record<string, string> {
  cookie: string;
  'x-csrf-token': string;
}

function authFor(cookie: string, csrf: string): AuthHeaders {
  return { cookie, 'x-csrf-token': csrf };
}

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [PLATFORM_TENANT]);
  const hash = await hashPassword(PASSWORD);
  for (const [email, name, role] of [[OWNER_EMAIL, 'Test Owner', 'owner'], [AGENT_EMAIL, 'Test Agent', 'agent']] as const) {
    await db.query(
      `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
       VALUES ($1, $2, $3, $3, $4, $5, $6)`,
      [uuid(), PLATFORM_TENANT, email, hash, name, role],
    );
  }
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), PLATFORM_TENANT],
  );
  await db.query(`INSERT INTO tenant_subscriptions (tenant_id, plan, status) VALUES ($1, 'agency', 'active')`, [PLATFORM_TENANT]);
}

async function login(email: string): Promise<AuthHeaders> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  return {
    cookie: (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0],
    'x-csrf-token': String(res.json().csrf_token ?? ''),
  };
}

interface SignupResult {
  headers: AuthHeaders;
  tenantId: string;
  email: string;
  billing: { plan: string; status: string; active: boolean; features: string[] };
}

async function signup(agency: string, email: string, plan: 'starter' | 'growth' | 'agency'): Promise<SignupResult> {
  ipCounter += 1;
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    headers: { 'x-forwarded-for': `198.51.100.${ipCounter}` },
    payload: { agency_name: agency, full_name: 'Beta Owner', email, password: PASSWORD, plan },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  const raw = res.headers['set-cookie'];
  const cookie = (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
  const tenant = await db.query('SELECT id FROM tenants WHERE name = $1 LIMIT 1', [agency]);
  return {
    headers: authFor(cookie, String(res.json().csrf_token ?? '')),
    tenantId: String(tenant.rows[0].id),
    email,
    billing: res.json().billing,
  };
}

async function boot() {
  await resetDb();
  const owner = await login(OWNER_EMAIL);
  ownerCookie = owner.cookie;
  ownerCsrf = owner['x-csrf-token'];
  const agent = await login(AGENT_EMAIL);
  agentCookie = agent.cookie;
  agentCsrf = agent['x-csrf-token'];
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  await boot();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Agency signup and Growth isolation', () => {
  it('creates a new agency owner on a Starter trial and keeps each agency data separate', async () => {
    // Platform agency has one review.
    const platformReview = await app.inject({
      method: 'POST',
      url: '/api/growth/reviews',
      headers: authFor(ownerCookie, ownerCsrf),
      payload: { customer_name: 'Platform Customer', customer_email: 'platform@example.com' },
    });
    expect(platformReview.statusCode, JSON.stringify(platformReview.json())).toBe(201);

    const beta = await signup('Beta Life Agency', 'owner@beta.test', 'starter');
    expect(beta.billing.status).toBe('trialing');
    expect(beta.billing.plan).toBe('starter');
    expect(beta.billing.active).toBe(true);
    expect(beta.billing.features).toEqual(expect.arrayContaining(['reviews', 'sites', 'workflows']));
    expect(beta.billing.features).not.toContain('social');
    expect(beta.billing.features).not.toContain('payments');
    expect(beta.billing.features).not.toContain('receptionist');

    const row = (await db.query('SELECT role, tenant_id FROM users WHERE email_normalized = $1', ['owner@beta.test'])).rows[0];
    expect(row.role).toBe('owner');
    expect(row.tenant_id).toBe(beta.tenantId);
    const trialEnds = new Date(String((await db.query('SELECT trial_ends_at FROM tenant_subscriptions WHERE tenant_id = $1', [beta.tenantId])).rows[0].trial_ends_at)).getTime();
    expect(trialEnds).toBeGreaterThan(Date.now() + 13 * 86_400_000);

    // Beta sees no platform reviews or leads.
    const betaOverview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: beta.headers.cookie } });
    expect(betaOverview.statusCode, JSON.stringify(betaOverview.json())).toBe(200);
    expect(betaOverview.json().reviews).toHaveLength(0);
    expect(betaOverview.json().leads).toHaveLength(0);
    expect(betaOverview.json().billing.plan).toBe('starter');

    // Platform still sees its own review.
    const platformOverview = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie } });
    expect(platformOverview.json().reviews).toHaveLength(1);

    // Starter features work.
    const betaReview = await app.inject({
      method: 'POST',
      url: '/api/growth/reviews',
      headers: beta.headers,
      payload: { customer_name: 'Beta Customer', customer_email: 'customer@beta.test' },
    });
    expect(betaReview.statusCode, JSON.stringify(betaReview.json())).toBe(201);
    const betaSite = await app.inject({
      method: 'POST',
      url: '/api/growth/sites',
      headers: beta.headers,
      payload: { slug: 'beta-quote', title: 'Beta quote' },
    });
    expect(betaSite.statusCode, JSON.stringify(betaSite.json())).toBe(201);
    const betaFlow = await app.inject({
      method: 'POST',
      url: '/api/growth/workflows',
      headers: beta.headers,
      payload: { name: 'Beta follow-up', trigger_type: 'new_lead', steps: [{ type: 'task', title: 'Call the lead' }] },
    });
    expect(betaFlow.statusCode, JSON.stringify(betaFlow.json())).toBe(201);

    // Paid features are blocked with an upgrade error.
    for (const [url, payload] of [
      ['/api/growth/social/posts', { channel: 'facebook', body: 'Hello' }],
      ['/api/growth/payments', { customer_name: 'Pat', description: 'Fee', amount_cents: 5000 }],
      ['/api/growth/reports/schedules', { name: 'Weekly', frequency: 'weekly', recipients: 'owner@beta.test' }],
    ] as const) {
      const res = await app.inject({ method: 'POST', url, headers: beta.headers, payload });
      expect(res.statusCode, `${url}: ${JSON.stringify(res.json())}`).toBe(403);
      expect(res.json().error).toBe('plan_upgrade_required');
    }

    // Duplicate email is refused and weak signup input is rejected.
    const dup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { 'x-forwarded-for': '198.51.100.201' },
      payload: { agency_name: 'Other', full_name: 'Other', email: 'owner@beta.test', password: PASSWORD, plan: 'growth' },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('email_in_use');
    const weak = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      headers: { 'x-forwarded-for': '198.51.100.202' },
      payload: { agency_name: 'Other', full_name: 'Other', email: 'weak@beta.test', password: 'short', plan: 'gold' },
    });
    expect(weak.statusCode).toBe(422);
  });
});

describe('Billing gates', () => {
  it('blocks expired trials, past-due and canceled agencies, and allows active plans', async () => {
    const beta = await signup('Gamma Life Agency', 'owner@gamma.test', 'growth');
    expect(beta.billing.features).toContain('social');

    // Trial expired.
    await db.query('UPDATE tenant_subscriptions SET trial_ends_at = $1 WHERE tenant_id = $2', [new Date(Date.now() - 1000).toISOString(), beta.tenantId]);
    let res = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: beta.headers.cookie } });
    expect(res.statusCode).toBe(402);
    expect(res.json().error).toBe('trial_expired');
    expect(await listActiveGrowthTenants(pool)).not.toContain(beta.tenantId);
    expect(await listActiveGrowthTenants(pool)).toContain(PLATFORM_TENANT);

    // Public landing form also stops while the subscription is inactive.
    await db.query("UPDATE tenant_subscriptions SET status = 'active', trial_ends_at = null WHERE tenant_id = $1", [beta.tenantId]);
    const site = await app.inject({
      method: 'POST',
      url: '/api/growth/sites',
      headers: beta.headers,
      payload: { slug: 'gamma-quote', title: 'Gamma quote', published: true },
    });
    expect(site.statusCode, JSON.stringify(site.json())).toBe(201);
    const publicPayload = { first_name: 'Ana', last_name: 'Diaz', email: 'ana@gamma.test', phone: '+13055550111', consent: true };
    const okSubmit = await app.inject({ method: 'POST', url: '/api/v1/sites/gamma-quote/submit', payload: publicPayload });
    expect(okSubmit.statusCode, JSON.stringify(okSubmit.json())).toBe(201);

    await db.query("UPDATE tenant_subscriptions SET status = 'past_due' WHERE tenant_id = $1", [beta.tenantId]);
    res = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: beta.headers.cookie } });
    expect(res.statusCode).toBe(402);
    expect(res.json().error).toBe('subscription_past_due');
    const blockedSubmit = await app.inject({ method: 'POST', url: '/api/v1/sites/gamma-quote/submit', payload: { ...publicPayload, email: 'second@gamma.test', phone: '+13055550112' } });
    expect(blockedSubmit.statusCode).toBe(402);

    await db.query("UPDATE tenant_subscriptions SET status = 'canceled' WHERE tenant_id = $1", [beta.tenantId]);
    res = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: beta.headers.cookie } });
    expect(res.statusCode).toBe(402);
    expect(res.json().error).toBe('subscription_canceled');

    await db.query("UPDATE tenant_subscriptions SET status = 'active', plan = 'agency' WHERE tenant_id = $1", [beta.tenantId]);
    res = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: beta.headers.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().billing.features).toContain('payments');
    expect(res.json().billing.features).toContain('receptionist');
  });

  it('requires an owner or admin to change the plan and never bypasses CSRF on billing writes', async () => {
    const status = await app.inject({ method: 'GET', url: '/api/billing/status', headers: { cookie: ownerCookie } });
    expect(status.statusCode).toBe(200);
    expect(status.json().billing.plan).toBe('agency');
    expect(status.json().plans.map((p: { key: string }) => p.key)).toEqual(['starter', 'growth', 'agency']);

    const plans = await app.inject({ method: 'GET', url: '/api/billing/plans' });
    expect(plans.statusCode).toBe(200);
    expect(plans.json().plans).toHaveLength(3);

    const noCsrf = await app.inject({ method: 'PATCH', url: '/api/billing/plan', headers: { cookie: ownerCookie }, payload: { plan: 'growth' } });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json().error).toBe('csrf_invalid');

    const agent = await app.inject({ method: 'PATCH', url: '/api/billing/plan', headers: authFor(agentCookie, agentCsrf), payload: { plan: 'growth' } });
    expect(agent.statusCode).toBe(403);
    expect(agent.json().error).toBe('forbidden');

    const badPlan = await app.inject({ method: 'PATCH', url: '/api/billing/plan', headers: authFor(ownerCookie, ownerCsrf), payload: { plan: 'gold' } });
    expect(badPlan.statusCode).toBe(422);

    const changed = await app.inject({ method: 'PATCH', url: '/api/billing/plan', headers: authFor(ownerCookie, ownerCsrf), payload: { plan: 'growth' } });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().billing.plan).toBe('growth');
    const feats: string[] = changed.json().billing.features;
    expect(feats).toContain('social');
    expect(feats).not.toContain('receptionist');

    // Growth plan blocks the receptionist public route.
    await app.inject({
      method: 'PATCH',
      url: '/api/growth/settings',
      headers: authFor(ownerCookie, ownerCsrf),
      payload: { receptionist_enabled: true, receptionist_allowed_origins: 'https://plan.example' },
    });
    const chat = await app.inject({
      method: 'POST',
      url: '/api/v1/receptionist/chat',
      headers: { origin: 'https://plan.example' },
      payload: { question: 'Hello?' },
    });
    expect(chat.statusCode).toBe(403);
    expect(chat.json().error).toBe('plan_upgrade_required');
  });
});

describe('CSRF protection on Growth routes', () => {
  it('requires the session CSRF token on Growth writes and lets Growth reads through', async () => {
    const body = { customer_name: 'Csrf Customer', customer_email: 'csrf@example.com' };
    const missing = await app.inject({ method: 'POST', url: '/api/growth/reviews', headers: { cookie: ownerCookie }, payload: body });
    expect(missing.statusCode).toBe(403);
    expect(missing.json().error).toBe('csrf_invalid');

    const wrong = await app.inject({ method: 'POST', url: '/api/growth/reviews', headers: authFor(ownerCookie, 'wrong-token'), payload: body });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error).toBe('csrf_invalid');

    // Another session's token does not work.
    const other = await app.inject({ method: 'POST', url: '/api/growth/reviews', headers: authFor(ownerCookie, agentCsrf), payload: body });
    expect(other.statusCode).toBe(403);

    const ok = await app.inject({ method: 'POST', url: '/api/growth/reviews', headers: authFor(ownerCookie, ownerCsrf), payload: body });
    expect(ok.statusCode, JSON.stringify(ok.json())).toBe(201);

    const read = await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie } });
    expect(read.statusCode).toBe(200);

    // The CSRF token is returned by /api/auth/me for reloads and matches the login token.
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: ownerCookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().csrf_token).toBe(ownerCsrf);
  });
});

describe('Per-agency provider settings', () => {
  it('stores Stripe, social, AI and receptionist origins per agency and never returns secret values', async () => {
    const beta = await signup('Delta Life Agency', 'owner@delta.test', 'agency');

    // Platform agency sets its own provider settings.
    const platformSettings = await app.inject({
      method: 'PATCH',
      url: '/api/growth/settings',
      headers: authFor(ownerCookie, ownerCsrf),
      payload: {
        stripe_secret_key: 'sk_platform_secret',
        payments_enabled: true,
        social_publish_url: 'https://hooks.platform.example/publish',
        social_publish_token: 'platform_social_token',
        social_worker_token: 'platform_worker_token',
        ai_api_key: 'platform_ai_key',
        ai_model: 'platform-model',
        ai_base_url: 'https://ai.platform.example/v1',
        receptionist_enabled: true,
        receptionist_greeting: 'Platform greeting',
        receptionist_allowed_origins: 'https://platform.example',
      },
    });
    expect(platformSettings.statusCode, JSON.stringify(platformSettings.json())).toBe(200);
    const platformText = platformSettings.body;
    for (const secret of ['sk_platform_secret', 'platform_social_token', 'platform_worker_token', 'platform_ai_key']) {
      expect(platformText).not.toContain(secret);
    }
    const ps = platformSettings.json().settings;
    expect(ps.stripe_key_set).toBe(true);
    expect(ps.social_token_set).toBe(true);
    expect(ps.social_worker_token_set).toBe(true);
    expect(ps.ai_api_key_set).toBe(true);
    expect(ps.social_publish_url).toBe('https://hooks.platform.example/publish');
    expect(ps.ai_model).toBe('platform-model');

    // Beta starts without any provider settings from the platform.
    const betaBefore = (await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: beta.headers.cookie } })).json();
    expect(betaBefore.status.stripe_configured).toBe(false);
    expect(betaBefore.status.social_webhook_configured).toBe(false);
    expect(betaBefore.status.social_worker_configured).toBe(false);
    expect(betaBefore.settings.stripe_key_set).toBe(false);
    expect(betaBefore.settings.ai_api_key_set).toBe(false);

    // Beta saves its own provider settings.
    const betaSettings = await app.inject({
      method: 'PATCH',
      url: '/api/growth/settings',
      headers: beta.headers,
      payload: {
        stripe_secret_key: 'sk_beta_secret',
        payments_enabled: true,
        social_publish_url: 'https://hooks.beta.example/publish',
        social_publish_token: 'beta_social_token',
        social_worker_token: 'beta_worker_token',
        ai_api_key: 'beta_ai_key',
        ai_model: 'beta-model',
        ai_base_url: 'https://ai.beta.example/v1',
        receptionist_enabled: true,
        receptionist_greeting: 'Beta greeting',
        receptionist_allowed_origins: 'https://beta.example',
      },
    });
    expect(betaSettings.statusCode, JSON.stringify(betaSettings.json())).toBe(200);
    for (const secret of ['sk_beta_secret', 'beta_social_token', 'beta_worker_token', 'beta_ai_key']) {
      expect(betaSettings.body).not.toContain(secret);
    }
    const betaAfter = (await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: beta.headers.cookie } })).json();
    expect(betaAfter.status.stripe_configured).toBe(true);
    expect(betaAfter.status.social_webhook_configured).toBe(true);
    expect(betaAfter.status.social_worker_configured).toBe(true);
    expect(betaAfter.status.ai_configured).toBe(true);
    expect(betaAfter.settings.social_publish_url).toBe('https://hooks.beta.example/publish');
    // Platform settings did not change.
    const platformAfter = (await app.inject({ method: 'GET', url: '/api/growth/overview', headers: { cookie: ownerCookie } })).json();
    expect(platformAfter.settings.social_publish_url).toBe('https://hooks.platform.example/publish');
    expect(platformAfter.settings.ai_model).toBe('platform-model');

    // Clearing a secret works and does not show a value.
    const cleared = await app.inject({
      method: 'PATCH',
      url: '/api/growth/settings',
      headers: beta.headers,
      payload: { clear_social_publish_token: true },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().settings.social_token_set).toBe(false);
    expect(cleared.body).not.toContain('beta_social_token');
    // Put it back for worker checks.
    await app.inject({
      method: 'PATCH',
      url: '/api/growth/settings',
      headers: beta.headers,
      payload: { social_publish_token: 'beta_social_token' },
    });

    // Per-agency AI: the beta key and model are sent to the beta endpoint.
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(url).toBe('https://ai.beta.example/v1/chat/completions');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer beta_ai_key');
      const payload = JSON.parse(String(init?.body ?? '{}')) as { model: string };
      expect(payload.model).toBe('beta-model');
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"posts":[{"body":"Beta social draft"}]}' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const draft = await app.inject({
      method: 'POST',
      url: '/api/growth/social/ai-draft',
      headers: beta.headers,
      payload: { topic: 'term life for young families', channel: 'facebook', count: 1 },
    });
    expect(draft.statusCode, JSON.stringify(draft.json())).toBe(200);
    expect(draft.json().posts[0].body).toBe('Beta social draft');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockRestore();

    // Per-agency Stripe: Checkout uses the beta secret key.
    const stripeMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer sk_beta_secret');
      const params = new URLSearchParams(String(init?.body ?? ''));
      expect(params.get('metadata[tenant_id]')).toBe(beta.tenantId);
      return new Response(JSON.stringify({ id: 'cs_beta_1', url: 'https://checkout.stripe.test/cs_beta_1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const payment = await app.inject({
      method: 'POST',
      url: '/api/growth/payments',
      headers: beta.headers,
      payload: { customer_name: 'Pat Buyer', customer_email: 'pat@beta.test', description: 'Policy down payment', amount_cents: 15000, create_checkout: true },
    });
    expect(payment.statusCode, JSON.stringify(payment.json())).toBe(201);
    expect(payment.json().payment.stripe_checkout_url).toBe('https://checkout.stripe.test/cs_beta_1');
    expect(stripeMock).toHaveBeenCalledTimes(1);
    stripeMock.mockRestore();

    // Per-agency social worker token: beta token claims only beta posts.
    const betaPost = await app.inject({
      method: 'POST',
      url: '/api/growth/social/posts',
      headers: beta.headers,
      payload: { channel: 'facebook', body: 'Beta post', scheduled_at: new Date(Date.now() - 1000).toISOString() },
    });
    expect(betaPost.statusCode, JSON.stringify(betaPost.json())).toBe(201);
    const claim = await app.inject({
      method: 'POST',
      url: '/api/social/worker/claim',
      headers: { 'x-social-token': 'beta_worker_token' },
      payload: { worker_id: 'test-worker' },
    });
    expect(claim.statusCode, JSON.stringify(claim.json())).toBe(200);
    expect(claim.json().post.id).toBe(betaPost.json().post.id);
    const wrongWorker = await app.inject({
      method: 'POST',
      url: '/api/social/worker/claim',
      headers: { 'x-social-token': 'not-a-worker-token' },
      payload: {},
    });
    expect(wrongWorker.statusCode).toBe(401);
    expect(wrongWorker.json().error).toBe('social_worker_unauthorized');

    // Per-agency receptionist origins pick the agency by browser origin.
    const betaChat = await app.inject({
      method: 'POST',
      url: '/api/v1/receptionist/chat',
      headers: { origin: 'https://beta.example' },
      payload: { question: 'What are your hours?' },
    });
    expect(betaChat.statusCode, JSON.stringify(betaChat.json())).toBe(200);
    expect(betaChat.json().answer).toBe('Beta greeting');
    expect(betaChat.headers['access-control-allow-origin']).toBe('https://beta.example');

    const platformChat = await app.inject({
      method: 'POST',
      url: '/api/v1/receptionist/chat',
      headers: { origin: 'https://platform.example' },
      payload: { question: 'What are your hours?' },
    });
    expect(platformChat.statusCode, JSON.stringify(platformChat.json())).toBe(200);
    expect(platformChat.json().answer).toBe('Platform greeting');
    expect(platformChat.headers['access-control-allow-origin']).toBe('https://platform.example');

    const blockedChat = await app.inject({
      method: 'POST',
      url: '/api/v1/receptionist/chat',
      headers: { origin: 'https://unknown.example' },
      payload: { question: 'Hello?' },
    });
    expect(blockedChat.statusCode).toBe(403);
    expect(blockedChat.json().error).toBe('origin_not_allowed');
    expect(blockedChat.headers['access-control-allow-origin']).toBeUndefined();

    const options = await app.inject({ method: 'OPTIONS', url: '/api/v1/receptionist/chat', headers: { origin: 'https://beta.example' } });
    expect(options.statusCode).toBe(204);
    expect(options.headers['access-control-allow-origin']).toBe('https://beta.example');

    // A tenant without its own AI key gets a clear error instead of using another agency's key.
    const gamma = await signup('Epsilon Life Agency', 'owner@epsilon.test', 'growth');
    const noAi = await app.inject({
      method: 'POST',
      url: '/api/growth/social/ai-draft',
      headers: gamma.headers,
      payload: { topic: 'term life basics', channel: 'facebook', count: 1 },
    });
    expect(noAi.statusCode).toBe(409);
    expect(noAi.json().error).toBe('ai_not_configured');
  });
});
