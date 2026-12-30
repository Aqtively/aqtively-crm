import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let ownerCookie = '';
const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  const hash = await hashPassword(PASSWORD);
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [uuid(), TENANT_A, OWNER_EMAIL, hash],
  );
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'manual', 'Manual', 'manual')`,
    [uuid(), TENANT_A],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: PASSWORD } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  const raw = res.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value).split(';')[0];
}

async function importCsv(csv: string, language?: 'en' | 'es') {
  return app.inject({
    method: 'POST',
    url: '/api/leads/import',
    headers: { cookie: ownerCookie },
    payload: language ? { csv, language } : { csv },
  });
}

async function listLeads(query = ''): Promise<{ id: string; first_name: string; language: string }[]> {
  const res = await app.inject({ method: 'GET', url: `/api/leads${query}`, headers: { cookie: ownerCookie } });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
  return res.json().leads;
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  ownerCookie = await login();
});

describe('lead callback language', () => {
  it('assigns the upload language to every imported lead when the CSV has no language column', async () => {
    const csv = 'First Name,Last Name,Phone\nMaria,Uno,+18135550401\nJose,Dos,+18135550402';
    const es = await importCsv(csv, 'es');
    expect(es.statusCode, JSON.stringify(es.json())).toBe(201);
    expect(es.json().imported).toBe(2);
    const rows = await db.query(
      "select l.language, p.first_name from leads l join persons p on p.id = l.person_id where l.deleted_at is null order by p.first_name",
    );
    expect(rows.rows).toEqual([
      { language: 'es', first_name: 'Jose' },
      { language: 'es', first_name: 'Maria' },
    ]);

    // No language on the upload defaults to English.
    const en = await importCsv('First Name,Last Name,Phone\nJohn,Smith,+18135550403');
    expect(en.statusCode).toBe(201);
    const john = await db.query(
      "select l.language from leads l join persons p on p.id = l.person_id where p.first_name = 'John' and l.deleted_at is null",
    );
    expect(john.rows[0].language).toBe('en');

    // Bad upload language is rejected.
    const bad = await app.inject({
      method: 'POST', url: '/api/leads/import', headers: { cookie: ownerCookie },
      payload: { csv, language: 'fr' },
    });
    expect(bad.statusCode).toBe(422);
  });

  it('uses the CSV Language column per row and falls back to the upload language', async () => {
    const csv = [
      'First Name,Last Name,Phone,Language',
      'Ana,Spanish,+18135550411,Spanish',
      'Bob,English,+18135550412,English',
      'Cara,Blank,+18135550413,',
      'Dan,Other,+18135550414,French',
    ].join('\n');
    const res = await importCsv(csv, 'es');
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
    expect(res.json().imported).toBe(4);
    const rows = await db.query(
      "select p.first_name, l.language from leads l join persons p on p.id = l.person_id where l.deleted_at is null order by p.first_name",
    );
    expect(rows.rows).toEqual([
      { first_name: 'Ana', language: 'es' },
      { first_name: 'Bob', language: 'en' },
      { first_name: 'Cara', language: 'es' },
      { first_name: 'Dan', language: 'es' },
    ]);

    // Spanish header alias "Idioma" and values en/es in lowercase.
    const alias = await importCsv('Nombre,Apellido,Teléfono,Idioma\nEva,Alias,+18135550415,ingles\nFran,AliasDos,+18135550416,espanol');
    expect(alias.statusCode, JSON.stringify(alias.json())).toBe(201);
    const aliasRows = await db.query(
      "select p.first_name, l.language from leads l join persons p on p.id = l.person_id where p.first_name in ('Eva', 'Fran') order by p.first_name",
    );
    expect(aliasRows.rows).toEqual([
      { first_name: 'Eva', language: 'en' },
      { first_name: 'Fran', language: 'es' },
    ]);
  });

  it('filters leads by Spanish or English and returns the language on list and detail', async () => {
    await importCsv('First Name,Last Name,Phone\nMaria,Es,+18135550421\nJohn,En,+18135550422', 'en');
    await importCsv('First Name,Last Name,Phone\nRosa,Es,+18135550423', 'es');

    const all = await listLeads();
    expect(all).toHaveLength(3);
    expect(all.map((l) => l.language).sort()).toEqual(['en', 'en', 'es']);

    const es = await listLeads('?language=es');
    expect(es.map((l) => l.first_name)).toEqual(['Rosa']);
    expect(es[0].language).toBe('es');

    const en = await listLeads('?language=en');
    expect(en.map((l) => l.first_name).sort()).toEqual(['John', 'Maria']);
    expect(en.every((l) => l.language === 'en')).toBe(true);

    // Unknown filter value is ignored and returns all leads.
    expect(await listLeads('?language=fr')).toHaveLength(3);

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${es[0].id}`, headers: { cookie: ownerCookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().lead.language).toBe('es');
  });

  it('lets an agent change the call language on one lead, records it, and accepts a manual lead language', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie },
      payload: { first_name: 'Manual', last_name: 'Lead', phone: '+18135550431', language: 'es' },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
    const leadId = created.json().lead_id as string;
    expect((await listLeads('?language=es')).map((l) => l.id)).toEqual([leadId]);

    const patch = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie }, payload: { language: 'en' },
    });
    expect(patch.statusCode, JSON.stringify(patch.json())).toBe(200);
    expect(patch.json().language).toBe('en');
    expect((await listLeads('?language=es')).length).toBe(0);
    expect((await listLeads('?language=en')).map((l) => l.id)).toEqual([leadId]);

    const audit = await db.query("select action from audit_events where entity_id = $1 and action = 'lead.language_updated'", [leadId]);
    expect(audit.rows).toHaveLength(1);

    const bad = await app.inject({
      method: 'PATCH', url: `/api/leads/${leadId}`, headers: { cookie: ownerCookie }, payload: { language: 'fr' },
    });
    expect(bad.statusCode).toBe(422);

    // Manual lead with no language defaults to English.
    const plain = await app.inject({
      method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie },
      payload: { first_name: 'Plain', last_name: 'Lead', phone: '+18135550432' },
    });
    expect(plain.statusCode).toBe(201);
    const detail = await app.inject({ method: 'GET', url: `/api/leads/${plain.json().lead_id}`, headers: { cookie: ownerCookie } });
    expect(detail.json().lead.language).toBe('en');
  });

  it('changes the call language for selected leads in bulk, in both directions', async () => {
    await importCsv('First Name,Last Name,Phone\nMaria,En,+18135550441\nJohn,En,+18135550442', 'en');
    await importCsv('First Name,Last Name,Phone\nRosa,Es,+18135550443', 'es');
    const all = await listLeads();
    const byName = Object.fromEntries(all.map((l) => [l.first_name, l.id]));
    const maria = byName.Maria;
    const john = byName.John;
    const rosa = byName.Rosa;
    const missing = uuid();

    const toEs = await app.inject({
      method: 'POST', url: '/api/leads/bulk-language', headers: { cookie: ownerCookie },
      payload: { lead_ids: [maria, john, rosa], language: 'es' },
    });
    expect(toEs.statusCode, JSON.stringify(toEs.json())).toBe(200);
    expect(toEs.json().updated.sort()).toEqual([maria, john].sort());
    expect(toEs.json().unchanged).toEqual([rosa]);
    expect(toEs.json().not_found).toEqual([]);
    expect((await listLeads('?language=es')).map((l) => l.first_name).sort()).toEqual(['John', 'Maria', 'Rosa']);

    const toEn = await app.inject({
      method: 'POST', url: '/api/leads/bulk-language', headers: { cookie: ownerCookie },
      payload: { lead_ids: [maria, john, missing], language: 'en' },
    });
    expect(toEn.statusCode, JSON.stringify(toEn.json())).toBe(200);
    expect(toEn.json().updated.sort()).toEqual([maria, john].sort());
    expect(toEn.json().not_found).toEqual([missing]);
    expect((await listLeads('?language=en')).map((l) => l.first_name).sort()).toEqual(['John', 'Maria']);
    expect((await listLeads('?language=es')).map((l) => l.first_name)).toEqual(['Rosa']);

    const audit = await db.query("select count(*) as n from audit_events where action = 'lead.language_updated' and entity_id in ($1, $2)", [maria, john]);
    expect(Number(audit.rows[0].n)).toBe(4);

    const bad = await app.inject({
      method: 'POST', url: '/api/leads/bulk-language', headers: { cookie: ownerCookie },
      payload: { lead_ids: [maria], language: 'fr' },
    });
    expect(bad.statusCode).toBe(422);
    const noAuth = await app.inject({
      method: 'POST', url: '/api/leads/bulk-language',
      payload: { lead_ids: [maria], language: 'es' },
    });
    expect(noAuth.statusCode).toBe(401);
  });
});
