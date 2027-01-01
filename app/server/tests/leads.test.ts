import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const INGEST_KEY = 'test_ingest_key_123456';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
let bLeadId = '';

const uuid = () => crypto.randomUUID();

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);

  // Tenant A
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A'), ($2, 'Test Agency B')`, [TENANT_A, TENANT_B]);
  const ownerId = uuid();
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [ownerId, TENANT_A, OWNER_EMAIL, await hashPassword(OWNER_PASSWORD)],
  );
  const websiteSource = uuid();
  const manualSource = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES
      ($1, $3, 'website_main', 'Website', 'website'),
      ($2, $3, 'manual', 'Manual', 'manual')`,
    [websiteSource, manualSource, TENANT_A],
  );
  const keyHash = crypto.createHash('sha256').update(INGEST_KEY).digest('hex');
  await db.query(
    `INSERT INTO api_keys (id, tenant_id, lead_source_id, label, key_prefix, key_hash)
     VALUES ($1, $2, $3, 'Test key', 'test_inges', $4)`,
    [uuid(), TENANT_A, websiteSource, keyHash],
  );
  await db.query(
    `INSERT INTO campaigns (id, tenant_id, lead_source_id, name, utm_campaign) VALUES ($1, $2, $3, 'final-expense-fl', 'final-expense-fl')`,
    [uuid(), TENANT_A, websiteSource],
  );

  // Tenant B data (for isolation tests)
  const bSource = uuid();
  const bPerson = uuid();
  bLeadId = uuid();
  await db.query(
    `INSERT INTO lead_sources (id, tenant_id, source_key, label, channel) VALUES ($1, $2, 'website_main', 'Website', 'website')`,
    [bSource, TENANT_B],
  );
  await db.query(
    `INSERT INTO persons (id, tenant_id, first_name, last_name) VALUES ($1, $2, 'Other', 'Tenant')`,
    [bPerson, TENANT_B],
  );
  await db.query(
    `INSERT INTO leads (id, tenant_id, person_id, lead_source_id) VALUES ($1, $2, $3, $4)`,
    [bLeadId, TENANT_B, bPerson, bSource],
  );
}

function sampleLead(overrides: Record<string, unknown> = {}) {
  return {
    first_name: 'Maria',
    last_name: 'Lopez',
    email: 'maria.lopez@example.com',
    phone: '(813) 555-0142',
    city: 'Tampa',
    state: 'FL',
    zip: '33607',
    product_interest: 'final_expense',
    attribution: {
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'final-expense-fl',
      landing_page_url: 'https://example.com/final-expense',
    },
    consent: [
      {
        channel: 'call',
        purpose: 'marketing',
        status: 'granted',
        text: 'I agree to be contacted by phone about life insurance options. I can opt out at any time.',
      },
    ],
    ...overrides,
  };
}

async function ingest(payload: unknown, key: string | null = INGEST_KEY, idem?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/ingest/leads',
    headers: {
      ...(key !== null ? { 'x-api-key': key } : {}),
      ...(idem ? { 'idempotency-key': idem } : {}),
      'user-agent': 'vitest-form',
    },
    payload: payload as object,
  });
}

async function login(): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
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

describe('ingest API', () => {
  it('creates a lead with score, attribution, consent, activity and audit', async () => {
    const res = await ingest(sampleLead(), INGEST_KEY, 'idem-001');
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.created).toBe(true);
    expect(body.score).toBeGreaterThan(60);

    const leads = await db.query('select * from leads where id = $1', [body.lead_id]);
    expect(leads.rowCount).toBe(1);
    expect(leads.rows[0].tenant_id).toBe(TENANT_A);
    expect(leads.rows[0].status).toBe('new');

    const attr = await db.query('select * from lead_attributions where lead_id = $1', [body.lead_id]);
    expect(attr.rowCount).toBe(1);
    expect(attr.rows[0].source_key).toBe('website_main');
    expect(attr.rows[0].utm_source).toBe('google');
    expect(attr.rows[0].utm_campaign).toBe('final-expense-fl');

    const consent = await db.query('select * from consent_records where lead_id = $1', [body.lead_id]);
    expect(consent.rowCount).toBe(1);
    expect(consent.rows[0].status).toBe('granted');
    expect(consent.rows[0].purpose).toBe('marketing');

    const act = await db.query('select * from lead_activities where lead_id = $1', [body.lead_id]);
    expect(act.rows.some((r) => r.type === 'lead_created')).toBe(true);

    const audit = await db.query("select * from audit_events where action = 'lead.created' and entity_id = $1", [body.lead_id]);
    expect(audit.rowCount).toBe(1);

    const phone = await db.query('select phone_normalized from persons where id = $1', [body.person_id]);
    expect(phone.rows[0].phone_normalized).toBe('+18135550142');
  });

  it('is idempotent with the same Idempotency-Key', async () => {
    const first = await ingest(sampleLead(), INGEST_KEY, 'idem-same');
    expect(first.statusCode).toBe(201);
    const second = await ingest(sampleLead(), INGEST_KEY, 'idem-same');
    expect(second.statusCode).toBe(200);
    expect(second.json().lead_id).toBe(first.json().lead_id);
    expect(second.json().idempotent).toBe(true);
    const leads = await db.query('select count(*) as n from leads where tenant_id = $1', [TENANT_A]);
    expect(leads.rows[0].n).toBe(1);
  });

  it('deduplicates on email and phone and keeps both attributions', async () => {
    const first = await ingest(sampleLead(), INGEST_KEY);
    expect(first.statusCode).toBe(201);
    const second = await ingest(
      sampleLead({
        first_name: 'Maria',
        last_name: 'Lopez-Smith',
        phone: '(813) 555-0199',
        attribution: { utm_source: 'referral', utm_medium: 'share' },
      }),
      INGEST_KEY,
    );
    expect(second.statusCode).toBe(201);
    expect(second.json().person_id).toBe(first.json().person_id);
    expect(second.json().lead_id).not.toBe(first.json().lead_id);

    const persons = await db.query('select count(*) as n from persons where tenant_id = $1', [TENANT_A]);
    expect(persons.rows[0].n).toBe(1);
    const identities = await db.query('select kind, value_normalized from person_identities where person_id = $1 order by kind, value_normalized', [first.json().person_id]);
    expect(identities.rows.map((r) => `${r.kind}:${r.value_normalized}`)).toEqual([
      'email:maria.lopez@example.com',
      'phone:+18135550142',
      'phone:+18135550199',
    ]);
    const attrs = await db.query('select utm_source from lead_attributions where lead_id = $1', [second.json().lead_id]);
    expect(attrs.rows[0].utm_source).toBe('referral');
  });

  it('rejects bad keys and invalid input, and accepts all US states', async () => {
    expect((await ingest(sampleLead(), null)).statusCode).toBe(401);
    expect((await ingest(sampleLead(), 'wrong_key_123456789')).statusCode).toBe(401);
    expect((await ingest(sampleLead({ state: 'XX' }))).statusCode).toBe(422);
    expect((await ingest(sampleLead({ phone: '123', email: null }))).statusCode).toBe(422);
    expect((await ingest(sampleLead({ email: null, phone: null }))).statusCode).toBe(422);
    const ok = await ingest(sampleLead({ first_name: 'Ana', last_name: 'Diaz', email: 'ana@example.com', phone: '(787) 555-0100', state: 'PR' }));
    expect(ok.statusCode).toBe(201);
  });

  it('flags suppressed contacts as do_not_contact', async () => {
    await db.query(
      `INSERT INTO suppression_list (id, tenant_id, kind, value_normalized, reason) VALUES ($1, $2, 'phone', '+18135550142', 'opt_out')`,
      [uuid(), TENANT_A],
    );
    const res = await ingest(sampleLead());
    expect(res.statusCode).toBe(201);
    expect(res.json().do_not_contact).toBe(true);
    const led = await db.query('select do_not_contact from leads where id = $1', [res.json().lead_id]);
    expect(led.rows[0].do_not_contact).toBe(true);
  });

  it('blocks updates and deletes on append-only tables', async () => {
    const res = await ingest(sampleLead());
    const leadId = res.json().lead_id;
    await expect(
      db.query("update lead_attributions set utm_source = 'changed' where lead_id = $1", [leadId]),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.query("delete from consent_records where lead_id = $1", [leadId]),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.query("update audit_events set action = 'changed' where entity_id = $1", [leadId]),
    ).rejects.toThrow(/append-only/);
  });

  it('enforces tenant isolation in app queries', async () => {
    const res = await ingest(sampleLead());
    expect(res.statusCode).toBe(201);

    // Tenant A API lists only tenant A leads (tenant B lead exists in the same database).
    const list = await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().leads.length).toBe(1);
    expect(list.json().leads[0].id).toBe(res.json().lead_id);

    // Tenant B lead is not reachable by id from tenant A.
    const other = await app.inject({ method: 'GET', url: `/api/leads/${bLeadId}`, headers: { cookie } });
    expect(other.statusCode).toBe(404);

    // Direct queries scoped to tenant B see only tenant B data.
    const leadsB = await db.query('select id, tenant_id from leads where tenant_id = $1', [TENANT_B]);
    expect(leadsB.rows.length).toBe(1);
    expect(leadsB.rows[0].id).toBe(bLeadId);
    const bookingsB = await db.query('select count(*) as n from calendar_bookings where tenant_id = $1', [TENANT_B]);
    expect(bookingsB.rows[0].n).toBe(0);
  });
});

describe('authentication and CRM routes', () => {
  it('requires login for CRM data and rejects wrong passwords', async () => {
    const noAuth = await app.inject({ method: 'GET', url: '/api/leads' });
    expect(noAuth.statusCode).toBe(401);

    const wrong = await app.inject({
      method: 'POST', url: '/api/auth/login',
      payload: { email: OWNER_EMAIL, password: 'wrong-password' },
    });
    expect(wrong.statusCode).toBe(401);

    const ok = await ingest(sampleLead());
    expect(ok.statusCode).toBe(201);

    const list = await app.inject({ method: 'GET', url: '/api/leads', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().leads.length).toBe(1);
    expect(list.json().leads[0].first_name).toBe('Maria');
    expect(list.json().leads[0].source_key).toBe('website_main');

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(OWNER_EMAIL);

    const locale = await app.inject({
      method: 'PATCH', url: '/api/auth/locale', headers: { cookie }, payload: { locale: 'es' },
    });
    expect(locale.statusCode).toBe(200);
    const me2 = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me2.json().user.locale).toBe('es');
  });

  it('creates a manual lead, returns detail, adds a note, and hides other tenants', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/leads', headers: { cookie },
      payload: {
        first_name: 'Ana', last_name: 'Diaz', phone: '(305) 555-0111',
        state: 'FL', city: 'Miami', zip: '33101', product_interest: 'term_life',
      },
    });
    expect(created.statusCode).toBe(201);
    const leadId = created.json().lead_id;

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().lead.source_key).toBe('manual');
    expect(detail.json().lead.owner_name).toBe('Test Owner');
    expect(detail.json().attributions.length).toBe(1);
    expect(detail.json().attributions[0].source_key).toBe('manual');
    expect(detail.json().activities[0].type).toBe('lead_created');

    const note = await app.inject({
      method: 'POST', url: `/api/leads/${leadId}/activities`, headers: { cookie },
      payload: { body: 'Called, asked to call back tomorrow.' },
    });
    expect(note.statusCode).toBe(201);
    const detail2 = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } });
    expect(detail2.json().activities[0].body).toBe('Called, asked to call back tomorrow.');
    expect(detail2.json().activities[0].type).toBe('note');

    // Tenant B lead is not visible from tenant A.
    const other = await app.inject({ method: 'GET', url: `/api/leads/${bLeadId}`, headers: { cookie } });
    expect(other.statusCode).toBe(404);
  });

  it('returns dashboard counts from real data', async () => {
    await ingest(sampleLead());
    await ingest(sampleLead({ first_name: 'James', last_name: 'Carter', email: 'james@example.com', phone: '(727) 555-0198' }));
    const res = await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const dash = res.json();
    expect(dash.cards.total).toBe(2);
    expect(dash.cards.new_today).toBe(2);
    expect(dash.cards.not_contacted).toBe(2);
    expect(dash.stages.length).toBe(14);
    expect(dash.stages.find((s: { status: string }) => s.status === 'new').count).toBe(2);
    expect(dash.sources[0].key).toBe('website_main');
    expect(dash.sources[0].count).toBe(2);
  });
});

async function postBooking(payload: unknown, key: string | null = INGEST_KEY, query = '') {
  return app.inject({
    method: 'POST',
    url: `/api/v1/calendar/bookings${query}`,
    headers: {
      ...(key !== null ? { 'x-api-key': key } : {}),
      'user-agent': 'vitest-booking',
    },
    payload: payload as object,
  });
}

describe('white-label branding', () => {
  it('serves public branding, guards updates, saves brand and colors, and writes an audit row', async () => {
    const before = await app.inject({ method: 'GET', url: '/api/branding' });
    expect(before.statusCode).toBe(200);
    expect(before.json().brand_name).toBe('Aqtively CRM');
    expect(before.json().color_primary).toBe('#0f1e3d');

    const payload = {
      brand_name: 'Acme Insurance CRM',
      brand_tagline: 'Protect every family',
      logo_url: 'data:image/png;base64,iVBORw0KGgo=',
      color_primary: '#123d2b',
      color_accent: '#e0a526',
      color_bg: '#f3f7f3',
    };

    const noAuth = await app.inject({ method: 'PATCH', url: '/api/settings/branding', payload });
    expect(noAuth.statusCode).toBe(401);

    const bad = await app.inject({
      method: 'PATCH', url: '/api/settings/branding', headers: { cookie },
      payload: { ...payload, color_primary: 'green' },
    });
    expect(bad.statusCode).toBe(422);

    const badLogo = await app.inject({
      method: 'PATCH', url: '/api/settings/branding', headers: { cookie },
      payload: { ...payload, logo_url: 'javascript:alert(1)' },
    });
    expect(badLogo.statusCode).toBe(422);

    const patch = await app.inject({ method: 'PATCH', url: '/api/settings/branding', headers: { cookie }, payload });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().branding.brand_name).toBe('Acme Insurance CRM');

    const after = await app.inject({ method: 'GET', url: '/api/branding' });
    expect(after.json()).toMatchObject(payload);

    const settings = await app.inject({ method: 'GET', url: '/api/settings/branding', headers: { cookie } });
    expect(settings.statusCode).toBe(200);
    expect(settings.json().branding.color_accent).toBe('#e0a526');

    // Another tenant keeps the default brand.
    const other = await db.query('select brand_name, color_primary from tenants where id = $1', [TENANT_B]);
    expect(other.rows[0].brand_name).toBe('Aqtively CRM');
    expect(other.rows[0].color_primary).toBe('#0f1e3d');

    const audit = await db.query("select * from audit_events where action = 'tenant.branding_updated'");
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0].after.brand_name).toBe('Acme Insurance CRM');
  });
});

describe('calendar booking intake', () => {
  it('imports a Calendly booking, links the lead, sets the appointment stage, and is idempotent', async () => {
    const payload = {
      event: 'invitee.created',
      payload: {
        uri: 'https://api.calendly.com/scheduled_events/abc/invitees/def',
        name: 'Laura Mendez',
        email: 'laura.mendez@example.com',
        timezone: 'America/New_York',
        event: {
          name: 'Life insurance review',
          start_time: '2027-01-05T15:00:00.000Z',
          end_time: '2027-01-05T15:30:00.000Z',
          location: { join_url: 'https://zoom.us/j/123' },
        },
        questions_and_answers: [{ question: 'Phone number', answer: '(813) 555-0123' }],
      },
    };

    const res = await postBooking(payload);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.provider).toBe('calendly');
    expect(body.lead_created).toBe(true);
    expect(body.status).toBe('booked');

    const lead = await db.query(
      `select l.status, l.next_step_label, p.first_name, p.last_name, p.email, p.phone_e164
         from leads l join persons p on p.id = l.person_id where l.id = $1`,
      [body.lead_id],
    );
    expect(lead.rows[0].status).toBe('appointment_scheduled');
    expect(lead.rows[0].first_name).toBe('Laura');
    expect(lead.rows[0].last_name).toBe('Mendez');
    expect(lead.rows[0].phone_e164).toBe('+18135550123');
    expect(lead.rows[0].next_step_label).toContain('Life insurance review');

    const booking = await db.query('select * from calendar_bookings where id = $1', [body.booking_id]);
    expect(booking.rowCount).toBe(1);
    expect(booking.rows[0].provider).toBe('calendly');
    expect(booking.rows[0].event_title).toBe('Life insurance review');
    expect(booking.rows[0].meeting_url).toBe('https://zoom.us/j/123');

    const source = await db.query('select source_key from lead_sources where id = (select lead_source_id from leads where id = $1)', [body.lead_id]);
    expect(source.rows[0].source_key).toBe('calendar_booking');

    const acts = await db.query("select * from lead_activities where lead_id = $1 and type = 'appointment'", [body.lead_id]);
    expect(acts.rowCount).toBe(1);

    const again = await postBooking(payload);
    expect(again.statusCode).toBe(200);
    expect(again.json().idempotent).toBe(true);
    expect(again.json().lead_id).toBe(body.lead_id);
    expect(again.json().booking_id).toBe(body.booking_id);
    const leads = await db.query('select count(*) as n from leads where tenant_id = $1', [TENANT_A]);
    expect(leads.rows[0].n).toBe(1);
    const acts2 = await db.query("select count(*) as n from lead_activities where lead_id = $1 and type = 'appointment'", [body.lead_id]);
    expect(acts2.rows[0].n).toBe(1);

    // Bookings for tenant B stay invisible to tenant A.
    const visibleB = await db.query('select count(*) as n from calendar_bookings where tenant_id = $1', [TENANT_B]);
    expect(visibleB.rows[0].n).toBe(0);
    const visibleA = await db.query('select count(*) as n from calendar_bookings where tenant_id = $1', [TENANT_A]);
    expect(visibleA.rows[0].n).toBe(1);
  });

  it('attaches a Cal.com booking to an existing lead and records a cancellation', async () => {
    const lead = await ingest(sampleLead());
    expect(lead.statusCode).toBe(201);
    const leadId = lead.json().lead_id;

    const base = {
      triggerEvent: 'BOOKING_CREATED',
      payload: {
        uid: 'cal-booking-1',
        title: 'Policy review',
        startTime: '2027-02-01T17:00:00.000Z',
        endTime: '2027-02-01T17:45:00.000Z',
        attendees: [{ name: 'Maria Lopez', email: 'maria.lopez@example.com', phoneNumber: '+18135550142' }],
        organizer: { name: 'Agent Calendar' },
        metadata: { videoCallUrl: 'https://meet.example.com/cal-1' },
      },
    };

    const res = await postBooking(base);
    expect(res.statusCode).toBe(201);
    expect(res.json().provider).toBe('calcom');
    expect(res.json().lead_created).toBe(false);
    expect(res.json().lead_id).toBe(leadId);

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${leadId}`, headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().lead.status).toBe('appointment_scheduled');
    expect(detail.json().bookings.length).toBe(1);
    expect(detail.json().bookings[0].calendar_name).toBe('Agent Calendar');
    expect(detail.json().bookings[0].meeting_url).toBe('https://meet.example.com/cal-1');
    const totalLeads = await db.query('select count(*) as n from leads where tenant_id = $1', [TENANT_A]);
    expect(totalLeads.rows[0].n).toBe(1);

    const cancel = await postBooking({ ...base, triggerEvent: 'BOOKING_CANCELLED' });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().idempotent).toBe(true);
    expect(cancel.json().status).toBe('cancelled');
    const b = await db.query('select status from calendar_bookings where provider = $1 and external_id = $2', ['calcom', 'cal-booking-1']);
    expect(b.rows[0].status).toBe('cancelled');
    const acts = await db.query("select count(*) as n from lead_activities where lead_id = $1 and type = 'appointment'", [leadId]);
    expect(acts.rows[0].n).toBe(2);
  });

  it('accepts a flat Acuity style booking, rejects bad requests, and lists bookings for the CRM', async () => {
    const flat = {
      id: 778899,
      firstName: 'Carlos',
      lastName: 'Ruiz',
      email: 'carlos.ruiz@example.com',
      phone: '(305) 555-0144',
      datetime: '2027-03-10T14:00:00-05:00',
      type: 'Final expense consultation',
      calendar: 'Main Calendar',
    };
    const res = await postBooking(flat, INGEST_KEY, '?provider=acuity');
    expect(res.statusCode).toBe(201);
    expect(res.json().provider).toBe('acuity');

    const noKey = await postBooking(flat, null);
    expect(noKey.statusCode).toBe(401);
    const wrongKey = await postBooking(flat, 'wrong_key_123456789');
    expect(wrongKey.statusCode).toBe(401);
    const noStart = await postBooking({ firstName: 'No', lastName: 'Date', email: 'nodate@example.com' });
    expect(noStart.statusCode).toBe(422);
    const noContact = await postBooking({ startTime: '2027-03-10T14:00:00Z' });
    expect(noContact.statusCode).toBe(422);

    const list = await app.inject({ method: 'GET', url: '/api/bookings', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().bookings.length).toBe(1);
    expect(list.json().bookings[0].first_name).toBe('Carlos');
    expect(list.json().bookings[0].provider).toBe('acuity');
    expect(list.json().bookings[0].event_title).toBe('Final expense consultation');

    const unauth = await app.inject({ method: 'GET', url: '/api/bookings' });
    expect(unauth.statusCode).toBe(401);

    const intake = await app.inject({ method: 'GET', url: '/api/settings/integrations', headers: { cookie } });
    expect(intake.statusCode).toBe(200);
    expect(intake.json().ingest_key).toBe(INGEST_KEY);
    expect(intake.json().calendar_booking_path).toBe('/api/v1/calendar/bookings');
  });

  it('dismisses many leads at once and keeps other tenants separate', async () => {
    const one = await ingest(sampleLead({ email: 'one@example.com', phone: '(813) 555-0101' }));
    const two = await ingest(sampleLead({ email: 'two@example.com', phone: '(813) 555-0102' }));
    expect(one.statusCode).toBe(201);
    expect(two.statusCode).toBe(201);
    const id1 = one.json().lead_id as string;
    const id2 = two.json().lead_id as string;

    expect(
      (await app.inject({ method: 'POST', url: '/api/leads/bulk-dismiss', payload: { lead_ids: [id1] } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url: '/api/leads/bulk-dismiss', headers: { cookie }, payload: { lead_ids: [] } })).statusCode,
    ).toBe(422);

    const res = await app.inject({
      method: 'POST',
      url: '/api/leads/bulk-dismiss',
      headers: { cookie },
      payload: { lead_ids: [id1, id2, bLeadId, 'missing-id'] },
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json().updated).toEqual(expect.arrayContaining([id1, id2]));
    expect(res.json().not_found).toEqual(expect.arrayContaining([bLeadId, 'missing-id']));

    const rows = await db.query('select id, not_interested from leads where tenant_id = $1 and id in ($2, $3)', [TENANT_A, id1, id2]);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every((r) => Number(r.not_interested) === 1)).toBe(true);
    const other = await db.query('select not_interested from leads where id = $1', [bLeadId]);
    expect(Number(other.rows[0].not_interested)).toBe(0);

    const again = await app.inject({ method: 'POST', url: '/api/leads/bulk-dismiss', headers: { cookie }, payload: { lead_ids: [id1] } });
    expect(again.statusCode).toBe(200);
    expect(again.json().unchanged).toContain(id1);
    const audit = await db.query("select count(*) as n from audit_events where tenant_id = $1 and action = 'lead.not_interested_updated'", [TENANT_A]);
    expect(Number(audit.rows[0].n)).toBe(2);
  });
});
