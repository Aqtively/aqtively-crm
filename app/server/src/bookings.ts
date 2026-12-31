import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizeEmail, normalizePhone, normalizeState, isEmail } from './normalize.js';
import { PRODUCTS } from './constants.js';
import { createLead } from './leads.js';
import { cancelAppointmentAlerts, scheduleAppointmentAlerts } from './appointments.js';
import { consentItemSchema, leadInputSchema, type LeadInput } from './schemas.js';

const uuid = () => crypto.randomUUID();

type JsonObj = Record<string, unknown>;
const isObj = (v: unknown): v is JsonObj => typeof v === 'object' && v !== null && !Array.isArray(v);

function pick(obj: JsonObj | null | undefined, keys: string[]): unknown {
  if (!obj) return undefined;
  for (const key of keys) {
    const v = obj[key];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function text(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t ? t : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function parseDate(v: unknown): Date | null {
  const s = text(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseDateTimeValue(v: unknown): Date | null {
  if (isObj(v)) return parseDate(pick(v, ['dateTime', 'date_time', 'start', 'end', 'time', 'utc']));
  return parseDate(v);
}

function detectProvider(body: JsonObj, hint: string | null): string {
  const hintVal = (hint ?? text(pick(body, ['provider', 'calendar_provider', 'source_system'])) ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (hintVal) {
    if (hintVal.includes('calendly')) return 'calendly';
    if (hintVal.includes('calcom')) return 'calcom';
    if (hintVal.includes('acuity')) return 'acuity';
    if (hintVal.includes('hubspot')) return 'hubspot';
    if (hintVal.includes('microsoft') || hintVal === 'msbookings') return 'microsoft_bookings';
    if (hintVal.includes('google')) return 'google_calendar';
    return hintVal.slice(0, 30);
  }
  const outer = (text(body.event) ?? '').toLowerCase();
  const trigger = (text(body.triggerEvent) ?? '').toLowerCase();
  if (outer.startsWith('invitee.') || outer.startsWith('event_type.')) return 'calendly';
  if (trigger.startsWith('booking_') || trigger.startsWith('meeting_')) return 'calcom';
  return 'generic';
}

export type BookingStatus = 'booked' | 'cancelled' | 'completed' | 'rescheduled';

export interface NormalizedBooking {
  provider: string;
  externalId: string;
  status: BookingStatus;
  title: string | null;
  calendarName: string | null;
  startTime: Date;
  endTime: Date | null;
  timezone: string | null;
  meetingUrl: string | null;
  location: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  productInterest: string | null;
  attribution: LeadInput['attribution'];
  consent: LeadInput['consent'];
}

/**
 * Read one booking from any calendar tool.
 * Recognized shapes: Calendly webhook v2, Cal.com webhook, Acuity flat payload,
 * and a generic flat payload (Zapier, Make, Google Calendar, HubSpot, custom forms).
 */
export function extractBooking(rawBody: unknown, providerHint: string | null = null): NormalizedBooking {
  if (!isObj(rawBody)) throw new DomainError('invalid_body', 422, 'Booking payload must be a JSON object.');
  const body = rawBody;
  const provider = detectProvider(body, providerHint);
  const container: JsonObj = isObj(body.booking) ? body.booking : isObj(body.payload) ? body.payload : body;
  const eventObj: JsonObj | null = isObj(container.event) ? container.event : null;
  const attendees: JsonObj[] = Array.isArray(container.attendees) ? container.attendees.filter(isObj) : [];
  const attendee: JsonObj | null = attendees[0] ?? (isObj(container.invitee) ? container.invitee : null);
  const personObj: JsonObj | null = isObj(body.person) ? body.person : isObj(body.lead) ? body.lead : null;
  const tracking: JsonObj | null = isObj(container.tracking) ? container.tracking : null;
  const metaObj: JsonObj | null = isObj(container.metadata) ? container.metadata : isObj(body.metadata) ? body.metadata : null;

  const get = (keys: string[]): unknown =>
    pick(container, keys) ?? pick(attendee, keys) ?? pick(eventObj, keys) ?? pick(personObj, keys) ?? pick(body, keys);

  // Name
  const fullName = text(get(['name', 'full_name', 'fullName', 'invitee_name', 'customer_name']));
  let firstName = text(get(['first_name', 'firstName', 'given_name', 'givenName']));
  let lastName = text(get(['last_name', 'lastName', 'family_name', 'surname']));
  if (!firstName && fullName) {
    const parts = fullName.replace(/\s+/g, ' ').trim().split(' ');
    firstName = parts[0] ?? null;
    lastName = parts.length > 1 ? parts.slice(1).join(' ') : null;
  }

  // Contact
  const email = text(get(['email', 'invitee_email', 'attendee_email', 'email_address', 'emailAddress']));
  let phone = text(get(['phone', 'phone_number', 'phoneNumber', 'phone_e164', 'telephone', 'mobile', 'cell', 'text_reminder_number']));
  if (!phone) {
    const qa = Array.isArray(container.questions_and_answers) ? container.questions_and_answers.filter(isObj) : [];
    const phoneQa = qa.find((q) => /phone|tel[eé]fono|mobile|cell|llamar|text/i.test(String(q.question ?? '')));
    if (phoneQa) phone = text(phoneQa.answer);
  }

  // Time
  const rawStart = get([
    'start_time', 'startTime', 'starts_at', 'startsAt', 'datetime', 'appointment_time', 'appointmentTime',
    'scheduled_at', 'slot', 'date_time', 'dateTime', 'booking_time', 'begin', 'when',
  ]);
  let startTime = parseDateTimeValue(rawStart);
  if (!startTime) startTime = parseDateTimeValue(container.start ?? eventObj?.start ?? body.start);
  if (!startTime) {
    throw new DomainError('start_time_required', 422, 'Booking needs a valid start time (start_time, startTime or datetime).');
  }

  const rawEnd = get(['end_time', 'endTime', 'ends_at', 'endsAt', 'end', 'finish_time']);
  let endTime = parseDateTimeValue(rawEnd);
  if (!endTime) endTime = parseDateTimeValue(container.end_object ?? eventObj?.end);

  // Provider booking id
  const externalIdRaw = text(get([
    'external_id', 'externalId', 'booking_id', 'bookingId', 'event_id', 'eventId',
    'invitee_id', 'inviteeId', 'uid', 'id', 'uri',
  ]));

  // Status
  const outer = (text(body.event) ?? '').toLowerCase();
  const trigger = (text(body.triggerEvent) ?? '').toLowerCase();
  const explicit = (text(get(['status', 'booking_status', 'appointment_status'])) ?? '').toLowerCase();
  const statusText = [outer, trigger, explicit].filter(Boolean).join(' ');
  let status: BookingStatus = 'booked';
  if (/cancel/.test(statusText)) status = 'cancelled';
  else if (/resched/.test(statusText)) status = 'rescheduled';
  else if (/complet|done|attended/.test(statusText)) status = 'completed';

  // Title, calendar, location
  const rawTitle =
    pick(container, ['event_title', 'eventTitle', 'title', 'appointment_type', 'appointmentType', 'event_type_name', 'eventTypeName', 'service', 'type']) ??
    pick(eventObj, ['name', 'title']) ??
    pick(body, ['event_title', 'eventName', 'event_name', 'title']);
  const title = text(rawTitle);

  const calField = container.calendar ?? eventObj?.calendar;
  let calendarName = text(pick(container, ['calendar_name', 'calendarName'])) ?? text(pick(body, ['calendar_name', 'calendarName']));
  if (!calendarName && isObj(calField)) calendarName = text(pick(calField, ['name', 'title']));
  if (!calendarName) calendarName = text(calField);
  if (!calendarName && isObj(container.organizer)) calendarName = text(container.organizer.name);

  let meetingUrl: string | null = null;
  let location: string | null = null;
  const locRaw = pick(container, ['location']) ?? pick(eventObj, ['location']);
  if (isObj(locRaw)) {
    meetingUrl = text(pick(locRaw, ['join_url', 'joinUrl', 'url', 'link']));
    location = text(pick(locRaw, ['location', 'address', 'name', 'display_location']));
  } else if (typeof locRaw === 'string' && locRaw.trim()) {
    if (/^https?:\/\//i.test(locRaw.trim())) meetingUrl = locRaw.trim();
    else location = locRaw.trim();
  }
  meetingUrl =
    text(get(['meeting_url', 'meetingUrl', 'join_url', 'joinUrl', 'video_call_url', 'videoCallUrl', 'hangoutLink', 'conference_url'])) ??
    meetingUrl ??
    (metaObj ? text(pick(metaObj, ['videoCallUrl', 'meeting_url'])) : null);
  const timezone = text(get(['timezone', 'time_zone', 'timeZone']));

  // Address and product (optional)
  const city = text(get(['city', 'town', 'municipality']));
  const stateRaw = text(pick(container, ['state', 'province', 'region'])) ?? text(pick(personObj, ['state'])) ?? text(pick(body, ['state']));
  const state = normalizeState(stateRaw);
  const zip = text(get(['zip', 'zip_code', 'zipCode', 'postal_code', 'postalCode']));
  const prodRaw = text(get(['product_interest', 'productInterest', 'product']));
  const productInterest = prodRaw && (PRODUCTS as readonly string[]).includes(prodRaw) ? prodRaw : null;

  // Consent (optional)
  const consentRaw = Array.isArray(body.consent) ? body.consent : Array.isArray(container.consent) ? container.consent : null;
  let consent: LeadInput['consent'];
  if (consentRaw) {
    const parsed = consentRaw.flatMap((c) => {
      const r = consentItemSchema.safeParse(c);
      return r.success ? [r.data] : [];
    });
    if (parsed.length) consent = parsed;
  }

  // Attribution: keep any UTM values present, otherwise mark the calendar provider.
  const attrRaw = isObj(body.attribution) ? body.attribution : isObj(container.attribution) ? container.attribution : {};
  const utmBase = { ...attrRaw, ...(tracking ?? {}) };
  const attribution = {
    utm_source: text(pick(utmBase, ['utm_source', 'utmSource'])) ?? provider,
    utm_medium: text(pick(utmBase, ['utm_medium', 'utmMedium'])) ?? 'calendar_booking',
    utm_campaign: text(pick(utmBase, ['utm_campaign', 'utmCampaign'])) ?? undefined,
    utm_term: text(pick(utmBase, ['utm_term', 'utmTerm'])) ?? undefined,
    utm_content: text(pick(utmBase, ['utm_content', 'utmContent'])) ?? undefined,
    referrer: text(pick(utmBase, ['referrer', 'referrer_url'])) ?? undefined,
    landing_page_url: text(pick(utmBase, ['landing_page_url', 'page_url'])) ?? undefined,
    campaign_key: text(pick(utmBase, ['campaign_key'])) ?? 'calendar-booking',
  };

  const emailNorm = email ? normalizeEmail(email) : null;
  const phoneE164 = phone ? normalizePhone(phone) : null;
  const externalId =
    externalIdRaw ??
    'auto-' +
      crypto
        .createHash('sha256')
        .update([provider, emailNorm ?? '', phoneE164 ?? phone ?? '', startTime.toISOString()].join('|'))
        .digest('hex')
        .slice(0, 32);

  return {
    provider,
    externalId: externalId.slice(0, 200),
    status,
    title: title ? title.slice(0, 300) : null,
    calendarName: calendarName ? calendarName.slice(0, 200) : null,
    startTime,
    endTime,
    timezone: timezone ? timezone.slice(0, 80) : null,
    meetingUrl: meetingUrl ? meetingUrl.slice(0, 1000) : null,
    location: location ? location.slice(0, 300) : null,
    firstName,
    lastName,
    email,
    phone,
    city,
    state,
    zip,
    productInterest,
    attribution,
    consent,
  };
}

function bookingLabel(b: NormalizedBooking): string {
  const name = b.title ?? b.provider;
  return `Appointment: ${name}${b.calendarName ? ` (${b.calendarName})` : ''}`.slice(0, 200);
}

const EARLY_STAGES = new Set(['new', 'contact_attempted', 'contacted', 'nurture']);

async function applyBookingToLead(
  client: Db,
  tenantId: string,
  leadId: string,
  bookingId: string,
  b: NormalizedBooking,
  mode: 'created' | 'changed' | 'none',
  actorType: 'api' | 'system' | 'user',
  ip?: string | null,
): Promise<void> {
  if (mode === 'none') return;
  const leadRes = await client.query('select status from leads where id = $1 and tenant_id = $2', [leadId, tenantId]);
  const current = leadRes.rows[0]?.status as string | undefined;
  const label = bookingLabel(b);

  let nextStage: string | null = null;
  if (b.status === 'booked' || b.status === 'rescheduled') {
    if (current && (EARLY_STAGES.has(current) || current === 'appointment_scheduled')) {
      nextStage = 'appointment_scheduled';
    }
  } else if (b.status === 'completed') {
    if (current && (EARLY_STAGES.has(current) || current === 'appointment_scheduled')) nextStage = 'appointment_completed';
  }

  if (nextStage && nextStage !== current) {
    await client.query('update leads set status = $2, next_step_label = $3, next_step_at = $4 where id = $1 and tenant_id = $5', [
      leadId, nextStage, label, b.startTime, tenantId,
    ]);
  } else if (nextStage && nextStage === 'appointment_scheduled') {
    await client.query('update leads set next_step_label = $2, next_step_at = $3 where id = $1 and tenant_id = $4', [
      leadId, label, b.startTime, tenantId,
    ]);
  }
  if (nextStage === 'appointment_completed' && current !== 'appointment_completed') {
    try {
      const { afterAppointmentCompleted } = await import('./automations.js');
      await afterAppointmentCompleted(client, tenantId, leadId);
    } catch {
      // Prospecting automations are best effort; the booking must still save.
    }
  }

  if (b.status === 'booked' || b.status === 'rescheduled') {
    if (nextStage === 'appointment_scheduled' || current === 'appointment_scheduled') {
      await scheduleAppointmentAlerts(client, tenantId, {
        leadId, bookingId, title: b.title ?? b.provider, startsAt: b.startTime.toISOString(), userId: null,
      });
    }
  } else if (b.status === 'cancelled' || b.status === 'completed') {
    await cancelAppointmentAlerts(client, tenantId, { bookingId, reason: 'Booking ' + b.status });
  }

  const action =
    mode === 'changed'
      ? b.status === 'cancelled'
        ? 'Booking cancelled'
        : b.status === 'rescheduled'
          ? 'Booking rescheduled'
          : `Booking updated (${b.status})`
      : b.status === 'cancelled'
        ? 'Booking cancelled'
        : b.status === 'completed'
          ? 'Booking completed'
          : 'Booking received';
  const body = `${action}: ${b.title ?? 'Calendar booking'} · ${b.provider}${b.calendarName ? ` (${b.calendarName})` : ''} · ${b.startTime.toISOString()}`;
  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata)
     values ($1, $2, $3, (select person_id from leads where id = $3 and tenant_id = $2), 'appointment', $4, $5)`,
    [
      uuid(), tenantId, leadId, body,
      JSON.stringify({
        booking_id: bookingId, provider: b.provider, status: b.status,
        start_time: b.startTime.toISOString(), end_time: b.endTime?.toISOString() ?? null,
        meeting_url: b.meetingUrl,
      }),
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
     values ($1, $2, $3, 'calendar_booking', $4, $5, $6)`,
    [
      tenantId, actorType, mode === 'changed' ? 'calendar_booking.updated' : 'calendar_booking.received', bookingId,
      JSON.stringify({
        lead_id: leadId, provider: b.provider, status: b.status,
        start_time: b.startTime.toISOString(), event_title: b.title,
      }),
      ip ?? null,
    ],
  );
}

export interface IngestBookingOptions {
  providerHint?: string | null;
  actorType?: 'api' | 'system' | 'user';
  ip?: string | null;
  userAgent?: string | null;
}

export interface IngestBookingResult {
  bookingId: string;
  leadId: string;
  personId: string;
  leadCreated: boolean;
  idempotent: boolean;
  provider: string;
  status: BookingStatus;
  startTime: Date;
}

/**
 * Import one calendar booking inside a tenant-scoped transaction.
 * - links to the existing lead when the email or phone is already known
 * - otherwise creates the lead with the "calendar_booking" source
 * - idempotent per (provider, external_id): a repeat updates the same booking row
 */
export async function ingestBooking(
  client: Db,
  tenantId: string,
  rawBody: unknown,
  opts: IngestBookingOptions = {},
): Promise<IngestBookingResult> {
  const b = extractBooking(rawBody, opts.providerHint ?? null);
  if (!b.email && !b.phone) {
    throw new DomainError('contact_required', 422, 'Booking needs an invitee email or phone.');
  }
  const emailNorm = b.email ? normalizeEmail(b.email) : null;
  if (b.email && (!emailNorm || !isEmail(b.email)) && !b.phone) {
    throw new DomainError('invalid_email', 422, 'Email is not valid.');
  }
  const phoneE164 = b.phone ? normalizePhone(b.phone) : null;
  if (b.phone && !phoneE164 && !emailNorm) {
    throw new DomainError('invalid_phone', 422, 'Phone is not valid.');
  }

  // Make sure the calendar booking source exists for this tenant.
  await client.query(
    `insert into lead_sources (id, tenant_id, source_key, label, channel)
     values ($1, $2, 'calendar_booking', 'Calendar booking', 'other')
     on conflict (tenant_id, source_key) do nothing`,
    [uuid(), tenantId],
  );

  // Find an existing person by email or phone (same identity rules as createLead).
  const emailMatch = emailNorm
    ? await client.query("select person_id from person_identities where tenant_id = $1 and kind = 'email' and value_normalized = $2", [tenantId, emailNorm])
    : { rows: [] as { person_id: string }[] };
  const phoneMatch = phoneE164
    ? await client.query("select person_id from person_identities where tenant_id = $1 and kind = 'phone' and value_normalized = $2", [tenantId, phoneE164])
    : { rows: [] as { person_id: string }[] };
  const knownPersonId: string | null = emailMatch.rows[0]?.person_id ?? phoneMatch.rows[0]?.person_id ?? null;

  let personId: string | null = knownPersonId;
  let leadId: string | null = null;
  let leadCreated = false;

  if (knownPersonId) {
    const existingLead = await client.query(
      'select id from leads where person_id = $1 and tenant_id = $2 order by first_seen_at desc limit 1',
      [knownPersonId, tenantId],
    );
    leadId = existingLead.rows[0]?.id ?? null;
  }

  if (!leadId) {
    const ownerRes = await client.query(
      "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
      [tenantId],
    );
    const candidate: Record<string, unknown> = {
      first_name: b.firstName ?? 'Guest',
      last_name: b.lastName ?? 'Booking',
      email: emailNorm,
      phone: phoneE164,
      city: b.city,
      state: b.state,
      zip: b.zip,
      product_interest: b.productInterest,
      attribution: b.attribution,
      consent: b.consent,
      next_step_label: bookingLabel(b),
      next_step_at: b.startTime.toISOString(),
      metadata: { calendar_booking: { provider: b.provider, calendar: b.calendarName, title: b.title } },
    };
    const parsed = leadInputSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new DomainError(issue?.message ?? 'validation_error', 422, issue?.message ?? 'Invalid booking payload.');
    }
    const res = await createLead(client, tenantId, parsed.data, {
      sourceKey: 'calendar_booking',
      assignedUserId: ownerRes.rows[0]?.id ?? null,
      actorType: 'api',
      ip: opts.ip ?? null,
      userAgent: opts.userAgent ?? null,
    });
    leadId = res.leadId;
    personId = res.personId;
    leadCreated = true;
  } else if (knownPersonId) {
    // Existing person: fill missing fields only, never overwrite earlier data.
    await client.query(
      `update persons
          set email = coalesce(email, $2), email_normalized = coalesce(email_normalized, $2),
              phone_e164 = coalesce(phone_e164, $3), phone_normalized = coalesce(phone_normalized, $3),
              city = coalesce(city, $4), state = coalesce(state, $5), zip = coalesce(zip, $6),
              version = version + 1
        where id = $1 and tenant_id = $7`,
      [knownPersonId, emailNorm, phoneE164, b.city, b.state, b.zip, tenantId],
    );
    if (emailNorm) {
      await client.query(
        `insert into person_identities (id, tenant_id, person_id, kind, value_normalized, source)
         values ($1, $2, $3, 'email', $4, 'calendar_booking')
         on conflict (tenant_id, kind, value_normalized) do nothing`,
        [uuid(), tenantId, knownPersonId, emailNorm],
      );
    }
    if (phoneE164) {
      await client.query(
        `insert into person_identities (id, tenant_id, person_id, kind, value_normalized, source)
         values ($1, $2, $3, 'phone', $4, 'calendar_booking')
         on conflict (tenant_id, kind, value_normalized) do nothing`,
        [uuid(), tenantId, knownPersonId, phoneE164],
      );
    }
  }

  if (!leadId || !personId) throw new Error('Booking could not resolve a lead.');

  const actorType = opts.actorType ?? 'api';
  const existing = await client.query(
    `select id, status, start_time, event_title
       from calendar_bookings where provider = $1 and external_id = $2 and tenant_id = $3`,
    [b.provider, b.externalId, tenantId],
  );

  if (existing.rows[0]) {
    const prev = existing.rows[0];
    const changed =
      prev.status !== b.status ||
      new Date(prev.start_time).getTime() !== b.startTime.getTime() ||
      (prev.event_title ?? null) !== (b.title ?? null);
    await client.query(
      `update calendar_bookings
          set lead_id = $2, status = $3, event_title = $4, calendar_name = $5,
              start_time = $6, end_time = $7, timezone = $8, meeting_url = $9,
              location = $10, raw_payload = $11
        where id = $1 and tenant_id = $12`,
      [
        prev.id, leadId, b.status, b.title, b.calendarName, b.startTime, b.endTime,
        b.timezone, b.meetingUrl, b.location, JSON.stringify(rawBody), tenantId,
      ],
    );
    await applyBookingToLead(client, tenantId, leadId, prev.id, b, changed ? 'changed' : 'none', actorType, opts.ip ?? null);
    return {
      bookingId: prev.id, leadId, personId, leadCreated, idempotent: true,
      provider: b.provider, status: b.status, startTime: b.startTime,
    };
  }

  const bookingId = uuid();
  await client.query(
    `insert into calendar_bookings (id, tenant_id, lead_id, person_id, provider, external_id, status,
                                    event_title, calendar_name, start_time, end_time, timezone,
                                    meeting_url, location, raw_payload)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      bookingId, tenantId, leadId, personId, b.provider, b.externalId, b.status,
      b.title, b.calendarName, b.startTime, b.endTime, b.timezone,
      b.meetingUrl, b.location, JSON.stringify(rawBody),
    ],
  );
  await applyBookingToLead(client, tenantId, leadId, bookingId, b, 'created', actorType, opts.ip ?? null);

  return {
    bookingId, leadId, personId, leadCreated, idempotent: false,
    provider: b.provider, status: b.status, startTime: b.startTime,
  };
}

// ---------- reads ----------

export async function listBookings(client: Db, tenantId: string): Promise<unknown[]> {
  const { rows } = await client.query(
    `select b.id, b.provider, b.status, b.event_title, b.calendar_name, b.start_time, b.end_time,
            b.timezone, b.meeting_url, b.location, b.lead_id, b.created_at,
            p.first_name, p.last_name, p.email, p.phone_e164,
            l.status as lead_status, ls.source_key as lead_source_key, ls.label as source_label
       from calendar_bookings b
       join leads l on l.id = b.lead_id
       join persons p on p.id = b.person_id
       join lead_sources ls on ls.id = l.lead_source_id
      where b.tenant_id = $1
      order by b.start_time desc
      limit 200`,
    [tenantId],
  );
  return rows;
}

export async function getLeadBookings(client: Db, leadId: string, tenantId: string): Promise<unknown[]> {
  const { rows } = await client.query(
    `select id, provider, status, event_title, calendar_name, start_time, end_time, meeting_url, location
       from calendar_bookings where lead_id = $1 and tenant_id = $2 order by start_time desc`,
    [leadId, tenantId],
  );
  return rows;
}
