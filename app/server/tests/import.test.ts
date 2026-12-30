import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { IMPORT_BATCH_SIZE, MAX_IMPORT_ROWS, parseCsv } from '../src/leadImport.js';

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
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'referral', 'Referral', 'referral')`,
    [uuid(), TENANT_A],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const raw = res.headers['set-cookie'];
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function importCsv(csv: string, source_key?: string) {
  return app.inject({ method: 'POST', url: '/api/leads/import', headers: { cookie }, payload: { csv, source_key } });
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

describe('CSV lead import', () => {
  it('parses quoted cells, commas and newlines inside quotes', () => {
    const rows = parseCsv('first_name,last_name,notes\r\n"Doe, Jane",Smith,"Line one\nLine two with ""quotes"""\r\n');
    expect(rows).toEqual([
      ['first_name', 'last_name', 'notes'],
      ['Doe, Jane', 'Smith', 'Line one\nLine two with "quotes"'],
    ]);
  });

  it('imports residential and business leads with full address, phone type, DNC and notes', async () => {
    const csv = [
      'first_name,last_name,email,phone,contact_type,company_name,job_title,address_line1,city,state,zip,phone_type,dnc,product_interest,source,notes',
      'Maria,Lopez,maria@example.com,(813) 555-0142,residential,,,120 Oak Street,Tampa,Florida,33602,home,no,final_expense,referral,Call after 5 pm',
      'Carlos,Diaz,carlos@acme.example,813-555-0150,business,Acme Roofing LLC,Owner,500 Main St,Orlando,FL,32801,work,yes,business_protection,,Needs key person cover',
    ].join('\n');

    const res = await importCsv(csv);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ total: 2, imported: 2, skipped: 0, failed: 0 });

    const maria = (await app.inject({ method: 'GET', url: `/api/leads/${body.results[0].lead_id}`, headers: { cookie } })).json();
    expect(maria.lead).toMatchObject({
      contact_type: 'residential', phone_type: 'home', dnc: false, product_interest: 'final_expense',
      source_key: 'referral', email: 'maria@example.com', phone_e164: '+18135550142',
    });
    expect(maria.household).toMatchObject({ address_line1: '120 Oak Street', city: 'Tampa', state: 'FL', zip: '33602' });
    expect(maria.activities.some((a: { type: string; body: string }) => a.type === 'note' && a.body === 'Call after 5 pm')).toBe(true);

    const carlos = (await app.inject({ method: 'GET', url: `/api/leads/${body.results[1].lead_id}`, headers: { cookie } })).json();
    expect(carlos.lead).toMatchObject({
      contact_type: 'business', job_title: 'Owner', phone_type: 'work', dnc: true,
      product_interest: 'business_protection', source_key: 'manual',
    });
    expect(carlos.company).toMatchObject({ name: 'Acme Roofing LLC', address_line1: '500 Main St', city: 'Orlando', state: 'FL', zip: '32801' });
  });

  it('skips rows that match an existing lead, so the same file can be imported twice safely', async () => {
    const csv = 'name,phone\nJane Smith,(813) 555-0142\n';
    const first = await importCsv(csv);
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ total: 1, imported: 1, skipped: 0, failed: 0 });

    const second = await importCsv(csv);
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({ total: 1, imported: 0, skipped: 1, failed: 0 });
    expect(second.json().results[0]).toMatchObject({ status: 'skipped', code: 'duplicate' });

    const leads = (await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } })).json().leads;
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ first_name: 'Jane', last_name: 'Smith', contact_type: 'residential' });
  });

  it('reports bad rows with row numbers and still imports the good rows', async () => {
    const csv = [
      'First Name,Last Name,Email,Phone,Contact Type,Company,State',
      'Good,Lead,good@example.com,,residential,,FL',
      'No,Contact,,,residential,,FL',
      'Bad,Email,not-an-email,,residential,,FL',
      'Bad,State,,813-555-0150,residential,,ZZ',
      'No,Company,,813-555-0151,business,,FL',
      ',NoFirst,no.first@example.com,,residential,,FL',
    ].join('\n');

    const res = await importCsv(csv);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ total: 6, imported: 1, skipped: 0, failed: 5 });
    const failures = body.results.filter((r: { status: string }) => r.status === 'failed');
    expect(failures.map((r: { row: number; code?: string }) => [r.row, r.code])).toEqual([
      [3, 'contact_required'],
      [4, 'invalid_email'],
      [5, 'invalid_state'],
      [6, 'company_required'],
      [7, 'names_required'],
    ]);

    // The bad rows did not create leads.
    const leads = (await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } })).json().leads;
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ first_name: 'Good', last_name: 'Lead' });
  });

  it('rejects a file without the needed columns, an empty file, or too many rows', async () => {
    const noColumns = await importCsv('foo,bar\n1,2\n');
    expect(noColumns.statusCode).toBe(422);
    expect(noColumns.json().error).toBe('missing_columns');

    const empty = await importCsv('first_name,email\n');
    expect(empty.statusCode).toBe(422);
    expect(empty.json().error).toBe('empty_file');

    const many = ['first_name,last_name,email'];
    for (let i = 0; i < MAX_IMPORT_ROWS + 1; i += 1) many.push(`A${i},B${i},a${i}@example.com`);
    const tooMany = await importCsv(many.join('\n'));
    expect(tooMany.statusCode).toBe(422);
    expect(tooMany.json().error).toBe('too_many_rows');
  });

  it('imports across write batches: rows past the batch boundary commit, bad rows fail alone', async () => {
    const lines = ['first_name,last_name,email,phone'];
    for (let i = 0; i < IMPORT_BATCH_SIZE + 5; i += 1) {
      if (i === 3 || i === IMPORT_BATCH_SIZE + 1) lines.push(`Bad${i},Row${i},not-an-email,`);
      else lines.push(`Batch${i},Lead${i},batch${i}@example.com,(813) 555-${String(2000 + i).padStart(4, '0')}`);
    }
    const res = await importCsv(lines.join('\n'));
    expect(res.statusCode, JSON.stringify(res.json()).slice(0, 400)).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ total: IMPORT_BATCH_SIZE + 5, imported: IMPORT_BATCH_SIZE + 3, skipped: 0, failed: 2 });
    expect(body.results.filter((r: { status: string }) => r.status === 'failed').map((r: { row: number }) => r.row)).toEqual([5, IMPORT_BATCH_SIZE + 3]);
    const leads = (await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } })).json().leads;
    expect(leads).toHaveLength(IMPORT_BATCH_SIZE + 3);
    // A lead from each batch is in the database.
    expect(leads.some((l: { first_name: string }) => l.first_name === 'Batch0')).toBe(true);
    expect(leads.some((l: { first_name: string }) => l.first_name === `Batch${IMPORT_BATCH_SIZE + 4}`)).toBe(true);
  });
});
