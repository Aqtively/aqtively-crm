import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
const uuid = () => crypto.randomUUID();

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
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  cookie = await login();
});

describe('residential and business contacts', () => {
  it('stores a residential address on the household and the phone type on the person', async () => {
    const leadId = await createLead({
      first_name: 'Maria', last_name: 'Lopez', phone: '+18135550142', email: 'maria@example.com',
      contact_type: 'residential', phone_type: 'home', address_line1: '120 Oak Street', city: 'Tampa', state: 'FL', zip: '33602',
    });
    const detail = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(detail.lead).toMatchObject({ contact_type: 'residential', phone_type: 'home', dnc: false });
    expect(detail.company).toBeNull();
    expect(detail.household).toMatchObject({ address_line1: '120 Oak Street', city: 'Tampa', state: 'FL', zip: '33602' });
    expect(detail.lead.household_id).toBe(detail.household.id);
  });

  it('stores a business name and address on the company and links the contact with a job title', async () => {
    const leadId = await createLead({
      first_name: 'Carlos', last_name: 'Diaz', phone: '+18135550150', email: 'carlos@acme.example',
      contact_type: 'business', company_name: 'Acme Roofing LLC', job_title: 'Owner', phone_type: 'work',
      address_line1: '500 Main St', city: 'Orlando', state: 'FL', zip: '32801',
      product_interest: 'business_protection',
    });
    const detail = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(detail.lead).toMatchObject({ contact_type: 'business', job_title: 'Owner', phone_type: 'work' });
    expect(detail.company).toMatchObject({ name: 'Acme Roofing LLC', address_line1: '500 Main St', city: 'Orlando', state: 'FL', zip: '32801' });
    expect(detail.lead.company_id).toBe(detail.company.id);

    // A second contact at the same company links to the same company record.
    const secondLead = await createLead({
      first_name: 'Ana', last_name: 'Diaz', phone: '+18135550151', contact_type: 'business', company_name: 'acme roofing llc', job_title: 'Office Manager',
    });
    const secondDetail = (await app.inject({ method: 'GET', url: `/api/leads/${secondLead}`, headers: { cookie } })).json();
    expect(secondDetail.company.id).toBe(detail.company.id);
  });

  it('edits the contact profile from the lead and validates business fields', async () => {
    const leadId = await createLead({ first_name: 'John', last_name: 'Smith', phone: '+18135550160' });
    const before = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(before.lead.contact_type).toBe('residential');

    const noCompany = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/contact`, headers: { cookie }, payload: { contact_type: 'business' },
    });
    expect(noCompany.statusCode).toBe(422);
    expect(noCompany.json().error).toBe('company_required');

    const badState = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/contact`, headers: { cookie }, payload: { state: 'ZZ' },
    });
    expect(badState.statusCode).toBe(422);

    const toBusiness = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/contact`, headers: { cookie },
      payload: {
        first_name: 'Jonathan', last_name: 'Smith-Jones',
        contact_type: 'business', company_name: 'Smith & Sons HVAC', job_title: 'Partner', phone_type: 'work',
        address_line1: '88 Industrial Way', city: 'Miami', state: 'FL', zip: '33101', dnc: true,
      },
    });
    expect(toBusiness.statusCode).toBe(200);
    const detail = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(detail.lead).toMatchObject({ first_name: 'Jonathan', last_name: 'Smith-Jones', contact_type: 'business', job_title: 'Partner', phone_type: 'work', dnc: true });
    expect(detail.company).toMatchObject({ name: 'Smith & Sons HVAC', address_line1: '88 Industrial Way' });

    // Back to residential with a home address; the company link stays on record.
    const toResidential = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/contact`, headers: { cookie },
      payload: { contact_type: 'residential', address_line1: '12 Palm Ave', city: 'Miami', state: 'FL', zip: '33102', dnc: false },
    });
    expect(toResidential.statusCode).toBe(200);
    const after = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(after.lead).toMatchObject({ contact_type: 'residential', dnc: false });
    expect(after.household).toMatchObject({ address_line1: '12 Palm Ave', city: 'Miami' });
    expect(after.company).toMatchObject({ name: 'Smith & Sons HVAC' });

    // Names can be edited too, and an empty name is rejected.
    const rename = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/contact`, headers: { cookie },
      payload: { first_name: 'Jane', last_name: 'Doe', address_line1: '12 Palm Ave', city: 'Miami', state: 'FL', zip: '33102' },
    });
    expect(rename.statusCode).toBe(200);
    const renamed = (await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } })).json();
    expect(renamed.lead).toMatchObject({ first_name: 'Jane', last_name: 'Doe' });
    const blank = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}/contact`, headers: { cookie },
      payload: { first_name: '   ', last_name: 'Doe' },
    });
    expect(blank.statusCode).toBe(422);
    expect(blank.json().error).toBe('name_required');
  });

  it('keeps a DNC lead out of the call list and the dialer queue', async () => {
    process.env.VOICE_WEBHOOK_TOKEN = 'voice_test_token_123456';
    const okLead = await createLead({ first_name: 'Call', last_name: 'Me', phone: '+18135550170', contact_type: 'residential', phone_type: 'mobile' });
    const dncLead = await createLead({ first_name: 'Do', last_name: 'NotCall', phone: '+18135550171', dnc: true });
    const okPerson = (await db.query('select person_id from leads where id = $1', [okLead])).rows[0].person_id as string;
    const dncPerson = (await db.query('select person_id from leads where id = $1', [dncLead])).rows[0].person_id as string;
    for (const personId of [okPerson, dncPerson]) {
      await db.query(
        `INSERT INTO consent_records (id, tenant_id, person_id, channel, purpose, status, consent_text)
         VALUES ($1, $2, $3, 'call', 'marketing', 'granted', 'Call me about coverage.')`,
        [uuid(), TENANT_A, personId],
      );
    }
    // Turn the dialer control on so the queue is not idle (queue still works regardless).
    await db.query("insert into dialer_control (tenant_id, paused) values ($1, 1) on conflict (tenant_id) do nothing", [TENANT_A]);

    const list = (await app.inject({ method: 'GET', url: '/api/calls/list', headers: { cookie } })).json().leads as { lead_id: string }[];
    const ids = list.map((l) => l.lead_id);
    expect(ids).toContain(okLead);
    expect(ids).not.toContain(dncLead);

    const queue = await app.inject({
      method: 'POST', url: '/api/dialer/queue', headers: { cookie }, payload: { lead_ids: [okLead, dncLead] },
    });
    expect(queue.statusCode).toBe(201);
    expect(queue.json().queued.map((q: { lead_id: string }) => q.lead_id)).toEqual([okLead]);
    expect(queue.json().skipped[0]).toMatchObject({ lead_id: dncLead, reason: 'dnc' });
    delete process.env.VOICE_WEBHOOK_TOKEN;
  });
});
