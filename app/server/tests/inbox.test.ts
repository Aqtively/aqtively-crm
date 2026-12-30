import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
let otherTenantConversationId = '';

const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);

  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A'), ($2, 'Test Agency B')`, [TENANT_A, TENANT_B]);
  const ownerId = uuid();
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [ownerId, TENANT_A, OWNER_EMAIL, await hashPassword(OWNER_PASSWORD)],
  );
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [uuid(), TENANT_A],
  );

  // Tenant B data for isolation checks.
  const bSource = uuid();
  const bPerson = uuid();
  const bLead = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [bSource, TENANT_B],
  );
  await db.query(`INSERT INTO persons (id, tenant_id, first_name, last_name) VALUES ($1, $2, 'Other', 'Tenant')`, [bPerson, TENANT_B]);
  await db.query(`INSERT INTO leads (id, tenant_id, person_id, lead_source_id) VALUES ($1, $2, $3, $4)`, [bLead, TENANT_B, bPerson, bSource]);
  otherTenantConversationId = uuid();
  await db.query(
    `INSERT INTO conversations (id, tenant_id, person_id, lead_id, channel, subject) VALUES ($1, $2, $3, $4, 'web_chat', 'Other tenant chat')`,
    [otherTenantConversationId, TENANT_B, bPerson, bLead],
  );
  await db.query(
    `INSERT INTO messages (id, tenant_id, conversation_id, direction, body) VALUES ($1, $2, $3, 'inbound', 'Secret message')`,
    [uuid(), TENANT_B, otherTenantConversationId],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

function startChat(payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/api/v1/chat/start', payload });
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
  cookie = await login();
});

describe('website chat widget', () => {
  it('starts a chat, creates a lead, and returns a visitor token', async () => {
    const res = await startChat({
      name: 'Maria Lopez',
      email: 'maria.chat@example.com',
      phone: '(813) 555-0188',
      message: 'I want a quote for final expense.',
      page_url: 'https://example.com/life',
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const body = res.json();
    expect(body.conversation_id).toBeTruthy();
    expect(body.token.length).toBeGreaterThan(30);

    const leads = await db.query('select id, status, person_id from leads where tenant_id = $1', [TENANT_A]);
    expect(leads.rowCount).toBe(1);
    expect(leads.rows[0].status).toBe('contacted');

    const conv = await db.query('select channel, person_id, lead_id, visitor_token_hash from conversations where id = $1', [body.conversation_id]);
    expect(conv.rows[0].channel).toBe('web_chat');
    expect(conv.rows[0].visitor_token_hash).not.toBe(body.token);

    const msgs = await db.query('select direction, body from messages where conversation_id = $1', [body.conversation_id]);
    expect(msgs.rowCount).toBe(1);
    expect(msgs.rows[0].direction).toBe('inbound');

    const acts = await db.query("select type, body from lead_activities where lead_id = $1 and type = 'web_chat'", [leads.rows[0].id]);
    expect(acts.rowCount).toBe(1);
  });

  it('requires a name, message and at least one contact method', async () => {
    expect((await startChat({ name: '', email: 'a@b.co', message: 'Hi' })).statusCode).toBe(422);
    expect((await startChat({ name: 'Ana', email: 'a@b.co', message: '' })).statusCode).toBe(422);
    const noContact = await startChat({ name: 'Ana', message: 'Hi' });
    expect(noContact.statusCode).toBe(422);
    expect(noContact.json().error).toBe('contact_required');
  });

  it('reuses the person and lead when the same visitor starts another chat', async () => {
    const first = await startChat({ name: 'Maria Lopez', email: 'maria.repeat@example.com', message: 'Hello there' });
    expect(first.statusCode).toBe(201);
    const second = await startChat({ name: 'Maria L.', email: 'maria.repeat@example.com', message: 'Second question' });
    expect(second.statusCode).toBe(201);
    expect(second.json().conversation_id).not.toBe(first.json().conversation_id);

    const persons = await db.query('select count(*) as n from persons where tenant_id = $1', [TENANT_A]);
    expect(persons.rows[0].n).toBe(1);
    const leads = await db.query('select count(*) as n from leads where tenant_id = $1', [TENANT_A]);
    expect(leads.rows[0].n).toBe(1);
  });

  it('lets the visitor read and send messages with the token only', async () => {
    const start = await startChat({ name: 'Carlos Diaz', phone: '(813) 555-0177', message: 'Is term life cheaper?' });
    const token = start.json().token as string;

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/chat/messages' });
    expect(unauth.statusCode).toBe(401);
    const badToken = await app.inject({ method: 'GET', url: '/api/v1/chat/messages', headers: { 'x-chat-token': 'nope' } });
    expect(badToken.statusCode).toBe(404);

    const sent = await app.inject({
      method: 'POST',
      url: '/api/v1/chat/messages',
      headers: { 'x-chat-token': token },
      payload: { body: 'I am 52 years old.' },
    });
    expect(sent.statusCode).toBe(201);

    const list = await app.inject({ method: 'GET', url: '/api/v1/chat/messages', headers: { 'x-chat-token': token } });
    expect(list.statusCode).toBe(200);
    expect(list.json().messages.map((m: { body: string }) => m.body)).toEqual(['Is term life cheaper?', 'I am 52 years old.']);
  });

  it('shows the chat in the CRM inbox, sends a reply and logs it on the lead timeline', async () => {
    const start = await startChat({ name: 'Maria Lopez', email: 'maria.inbox@example.com', message: 'Please call me.' });
    const conversationId = start.json().conversation_id as string;
    const token = start.json().token as string;

    const unauth = await app.inject({ method: 'GET', url: '/api/inbox/conversations' });
    expect(unauth.statusCode).toBe(401);

    const list = await app.inject({ method: 'GET', url: '/api/inbox/conversations', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().conversations).toHaveLength(1);
    expect(list.json().conversations[0].unread).toBe(1);

    const detail = await app.inject({ method: 'GET', url: `/api/inbox/conversations/${conversationId}`, headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().messages).toHaveLength(1);

    const afterOpen = await app.inject({ method: 'GET', url: '/api/inbox/conversations', headers: { cookie } });
    expect(Number(afterOpen.json().conversations[0].unread)).toBe(0);

    const reply = await app.inject({
      method: 'POST',
      url: `/api/inbox/conversations/${conversationId}/messages`,
      headers: { cookie },
      payload: { body: 'Thanks Maria, I will call you at 3pm.' },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json().message.direction).toBe('outbound');

    const visitorView = await app.inject({ method: 'GET', url: '/api/v1/chat/messages', headers: { 'x-chat-token': token } });
    const bodies = visitorView.json().messages.map((m: { direction: string; body: string }) => `${m.direction}:${m.body}`);
    expect(bodies).toEqual(['inbound:Please call me.', 'outbound:Thanks Maria, I will call you at 3pm.']);

    const lead = await db.query('select id from leads where tenant_id = $1 and person_id = $2', [
      TENANT_A,
      detail.json().conversation.person_id,
    ]);
    const acts = await db.query("select body from lead_activities where lead_id = $1 and type = 'web_chat' order by occurred_at asc, created_at asc", [
      lead.rows[0].id,
    ]);
    expect(acts.rows.map((r) => r.body)).toEqual(['Please call me.', 'You: Thanks Maria, I will call you at 3pm.']);

    const audit = await db.query("select 1 from audit_events where action = 'inbox.message_sent' and entity_id = $1", [conversationId]);
    expect(audit.rowCount).toBe(1);
  });

  it('keeps tenants separate in the inbox', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/inbox/conversations', headers: { cookie } });
    expect(list.json().conversations).toHaveLength(0);
    const detail = await app.inject({ method: 'GET', url: `/api/inbox/conversations/${otherTenantConversationId}`, headers: { cookie } });
    expect(detail.statusCode).toBe(404);
    const reply = await app.inject({
      method: 'POST',
      url: `/api/inbox/conversations/${otherTenantConversationId}/messages`,
      headers: { cookie },
      payload: { body: 'Should not send' },
    });
    expect(reply.statusCode).toBe(404);
  });

  it('serves public widget config with branding', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/chat/config' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.json().brand_name).toBeTruthy();
    expect(res.json().color_primary).toMatch(/^#[0-9a-fA-F]{6}$/);
  });
});
