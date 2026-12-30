import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';
import { callWindowForState, callWindowOpenForZones, minutesInZone, stateTimezoneLabel } from '../src/callWindow.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const PASSWORD = 'TestPass!123';
const uuid = () => crypto.randomUUID();

let app: FastifyInstance;
let ownerCookie = '';
let prevHours: string | undefined;
let prevTz: string | undefined;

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
  return (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
}

async function createLead(payload: Record<string, unknown>): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { cookie: ownerCookie }, payload });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  return res.json().lead_id as string;
}

beforeAll(async () => {
  prevHours = process.env.VOICE_CALLING_HOURS;
  prevTz = process.env.VOICE_TIMEZONE;
  process.env.VOICE_CALLING_HOURS = '08:00-21:00';
  process.env.VOICE_TIMEZONE = 'America/New_York';
  app = await buildApp();
});

afterAll(async () => {
  if (prevHours === undefined) delete process.env.VOICE_CALLING_HOURS;
  else process.env.VOICE_CALLING_HOURS = prevHours;
  if (prevTz === undefined) delete process.env.VOICE_TIMEZONE;
  else process.env.VOICE_TIMEZONE = prevTz;
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  ownerCookie = await login();
});

describe('lead-local calling window', () => {
  it('checks the window in the lead local time and is strict for states with two zones', () => {
    // June 15 2026, 12:30 UTC = 08:30 ET, 07:30 CT, 06:30 MT, 05:30 PT.
    const early = new Date('2026-06-15T12:30:00Z');
    expect(callWindowForState('NY', early)).toMatchObject({
      call_ok: true,
      timezone_label: 'ET',
      call_timezones: ['America/New_York'],
      call_window: { start: '08:00', end: '21:00' },
    });
    // Florida: ET is open (08:30) but the panhandle CT is 07:30, so no call yet.
    expect(callWindowForState('FL', early)).toMatchObject({
      call_ok: false,
      timezone_label: 'ET/CT',
      call_timezones: ['America/New_York', 'America/Chicago'],
    });
    expect(callWindowForState('TX', early).call_ok).toBe(false);
    expect(callWindowForState('CA', early).call_ok).toBe(false);

    // 16:00 UTC = 12:00 ET, 11:00 CT, 10:00 MT, 09:00 PT, 08:00 AK: open (Hawaii is 06:00).
    const midday = new Date('2026-06-15T16:00:00Z');
    for (const st of ['NY', 'FL', 'TX', 'CA', 'AZ', 'AK']) {
      expect(callWindowForState(st, midday).call_ok, st).toBe(true);
    }
    expect(callWindowForState('HI', midday).call_ok).toBe(false);
    // 19:00 UTC = 09:00 HI, 11:00 AK: open.
    const hawaiiMidday = new Date('2026-06-15T19:00:00Z');
    expect(callWindowForState('HI', hawaiiMidday).call_ok).toBe(true);
    expect(callWindowForState('AK', hawaiiMidday).call_ok).toBe(true);

    // 02:30 UTC next day = 22:30 ET (closed), 21:30 CT (closed), 20:30 MT, 19:30 PT.
    const late = new Date('2026-06-16T02:30:00Z');
    expect(callWindowForState('NY', late).call_ok).toBe(false);
    expect(callWindowForState('FL', late).call_ok).toBe(false);
    expect(callWindowForState('TX', late).call_ok).toBe(false); // CT closed, MT open
    expect(callWindowForState('CA', late).call_ok).toBe(true);
    expect(callWindowForState('HI', late).call_ok).toBe(true);
  });

  it('includes the window start and end minutes, and falls back to the business zone for unknown states', () => {
    // 12:00 UTC = 08:00 ET (start, allowed); 11:59 UTC = 07:59 ET (blocked).
    expect(callWindowForState('NY', new Date('2026-06-15T12:00:00Z')).call_ok).toBe(true);
    expect(callWindowForState('NY', new Date('2026-06-15T11:59:00Z')).call_ok).toBe(false);
    // 01:00 UTC = 21:00 ET (end, allowed); 01:01 UTC = 21:01 ET (blocked).
    expect(callWindowForState('NY', new Date('2026-06-16T01:00:00Z')).call_ok).toBe(true);
    expect(callWindowForState('NY', new Date('2026-06-16T01:01:00Z')).call_ok).toBe(false);

    // No state: business time zone (America/New_York here), no zone label.
    const unknown = callWindowForState(null, new Date('2026-06-15T12:30:00Z'));
    expect(unknown).toMatchObject({ call_ok: true, call_timezones: ['America/New_York'], timezone_label: null });
    expect(stateTimezoneLabel('pr')).toBe('AT');

    // Helper behavior: empty zones never open; minutesInZone reads the zone clock.
    expect(callWindowOpenForZones([], 480, 1260, new Date('2026-06-15T16:00:00Z'))).toBe(false);
    expect(minutesInZone(new Date('2026-06-15T16:00:00Z'), 'America/Los_Angeles')).toBe(9 * 60);
    expect(minutesInZone(new Date('2026-06-15T16:00:00Z'), 'Not/AZone')).toBe(16 * 60);
  });
});

describe('lead list sorting and call fields', () => {
  it('sorts leads by city, state and time zone (East to West), and adds call window fields', async () => {
    await createLead({ first_name: 'Zoe', last_name: 'Zed', phone: '+13055550101', city: 'Miami', state: 'FL' });
    await createLead({ first_name: 'Amy', last_name: 'Ames', phone: '+15125550102', city: 'Austin', state: 'TX' });
    await createLead({ first_name: 'Bob', last_name: 'Baker', phone: '+16175550103', city: 'Boston', state: 'MA' });
    await createLead({ first_name: 'Carl', last_name: 'Cole', phone: '+13125550104', city: 'Chicago', state: 'IL' });
    await createLead({ first_name: 'No', last_name: 'State', phone: '+19145550105' });
    await createLead({ first_name: 'Eve', last_name: 'East', phone: '+15185550106', city: 'Albany', state: 'NY' });

    const get = async (sort?: string) => {
      const url = sort ? `/api/leads?sort=${sort}` : '/api/leads';
      const res = await app.inject({ method: 'GET', url, headers: { cookie: ownerCookie } });
      expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
      return res.json().leads as Record<string, any>[];
    };
    const cities = (rows: Record<string, any>[]) => rows.map((r) => r.city ?? '(none)');

    // City A-Z, empty city last.
    expect(cities(await get('city'))).toEqual(['Albany', 'Austin', 'Boston', 'Chicago', 'Miami', '(none)']);
    // State A-Z, empty state last.
    expect((await get('state')).map((r) => r.state ?? '(none)')).toEqual(['FL', 'IL', 'MA', 'NY', 'TX', '(none)']);
    // Time zone East to West: ET (FL, MA, NY), then CT (IL, TX), then unknown.
    expect(cities(await get('timezone'))).toEqual(['Miami', 'Boston', 'Albany', 'Chicago', 'Austin', '(none)']);
    // Unknown or missing sort falls back to the score order without error.
    expect((await get('bogus')).length).toBe(6);
    expect((await get()).length).toBe(6);

    // Every row carries the lead-local calling window data.
    const rows = await get();
    const fl = rows.find((r) => r.state === 'FL')!;
    expect(fl).toMatchObject({
      timezone_label: 'ET/CT',
      call_timezones: ['America/New_York', 'America/Chicago'],
      call_window: { start: '08:00', end: '21:00' },
    });
    expect(typeof fl.call_ok).toBe('boolean');
    const unknown = rows.find((r) => !r.state)!;
    expect(unknown.timezone_label).toBeNull();
    expect(unknown.call_timezones).toEqual(['America/New_York']);

    // Lead detail includes the same call fields.
    const detail = await app.inject({ method: 'GET', url: `/api/leads/${fl.id}`, headers: { cookie: ownerCookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().lead).toMatchObject({
      timezone_label: 'ET/CT',
      call_timezones: ['America/New_York', 'America/Chicago'],
      call_window: { start: '08:00', end: '21:00' },
    });
    expect(typeof detail.json().lead.call_ok).toBe('boolean');
  });
});
