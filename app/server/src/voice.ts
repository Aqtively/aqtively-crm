import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { ingestBooking } from './bookings.js';
import { nextStageForCall } from './calls.js';
import { isEmail, normalizePhone } from './normalize.js';
import type { VoiceAvailabilityInput, VoiceBookInput, VoiceEventInput, VoiceTurn } from './schemas.js';
import { dialerJobLead, linkEventToDialerJob } from './dialer.js';

/**
 * Phase 5: AI voice agents.
 *
 * Configuration (all optional; the pages stay empty until these are set):
 *   VOICE_WEBHOOK_TOKEN   shared secret for POST /api/voice/events and /api/voice/tools/*
 *   VOICE_PROVIDER        label shown in the UI (default "dograh")
 *   CALCOM_API_KEY        Cal.com API key (v2)
 *   CALCOM_EVENT_TYPE_ID  Cal.com event type used for AI-booked calls
 *   CALCOM_TIMEZONE       timezone for slots (default "America/New_York")
 *   CALCOM_SLOT_MINUTES   length of one slot in minutes (default 30)
 *   CALCOM_API_BASE       optional override (default "https://api.cal.com/v2")
 *   CALCOM_API_VERSION    optional override (default "2024-08-13")
 *
 * The webhook stores the call in voice_calls, links it to a lead by lead_id or phone,
 * records an activity on the lead and moves the stage when the outcome allows it.
 * The booking tools use Cal.com for slots and bookings, and the CRM calendar_bookings
 * table as the source of busy times and as the local record of each booking.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EARLY_STAGES = new Set(['new', 'contact_attempted', 'contacted', 'nurture']);
const DEFAULT_SLOT_MINUTES = 30;
const FETCH_TIMEOUT_MS = 8_000;

const uuid = () => crypto.randomUUID();
const env = (name: string) => (process.env[name] ?? '').trim();

export function voiceToken(): string {
  return env('VOICE_WEBHOOK_TOKEN');
}

export function voiceAuthorized(token: unknown): boolean {
  const expected = voiceToken();
  if (!expected || typeof token !== 'string' || token.length === 0) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface CalcomConfig {
  apiKey: string;
  eventTypeId: string;
  timezone: string;
  baseUrl: string;
  apiVersion: string;
  slotMinutes: number;
  ready: boolean;
}

function calcomConfig(overrideTimezone?: string | null): CalcomConfig {
  const apiKey = env('CALCOM_API_KEY');
  const eventTypeId = env('CALCOM_EVENT_TYPE_ID');
  const timezone = (overrideTimezone ?? '').trim() || env('CALCOM_TIMEZONE') || 'America/New_York';
  const baseUrl = (env('CALCOM_API_BASE') || 'https://api.cal.com/v2').replace(/\/+$/, '');
  const apiVersion = env('CALCOM_API_VERSION') || '2024-08-13';
  const parsedMinutes = Number(env('CALCOM_SLOT_MINUTES') || DEFAULT_SLOT_MINUTES);
  const slotMinutes = Number.isFinite(parsedMinutes) && parsedMinutes >= 5 && parsedMinutes <= 240 ? Math.round(parsedMinutes) : DEFAULT_SLOT_MINUTES;
  return { apiKey, eventTypeId, timezone, baseUrl, apiVersion, slotMinutes, ready: Boolean(apiKey && eventTypeId) };
}

/** Safe status for the UI. Never returns keys. */
export function voiceStatus() {
  const c = calcomConfig();
  return {
    webhook_configured: Boolean(voiceToken()),
    calendar_configured: c.ready,
    provider: env('VOICE_PROVIDER') || 'dograh',
    timezone: c.timezone,
    slot_minutes: c.slotMinutes,
    webhook_path: '/api/voice/events',
    tools: {
      availability_path: '/api/voice/tools/availability',
      book_path: '/api/voice/tools/book',
    },
    env: {
      webhook: 'VOICE_WEBHOOK_TOKEN',
      calendar: ['CALCOM_API_KEY', 'CALCOM_EVENT_TYPE_ID'],
    },
  };
}

function normalizeTranscript(raw: VoiceEventInput['transcript']): { turns: VoiceTurn[]; text: string | null } {
  if (raw === undefined || raw === null) return { turns: [], text: null };
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return { turns: [], text: null };
    const turns: VoiceTurn[] = text
      .slice(0, 100000)
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 400)
      .map((line) => ({ speaker: 'unknown', text: line.slice(0, 2000), at: null }));
    return { turns, text: turns.length ? JSON.stringify(turns) : null };
  }
  const turns: VoiceTurn[] = raw
    .map((t) => ({ speaker: t.speaker ?? 'unknown', text: t.text, at: t.at ?? null }))
    .slice(0, 400);
  return { turns, text: turns.length ? JSON.stringify(turns) : null };
}

function parseTranscript(raw: unknown): VoiceTurn[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error('not_array');
    return parsed
      .filter((t): t is Record<string, unknown> => typeof t === 'object' && t !== null)
      .map((t) => ({
        speaker: (['agent', 'caller', 'system', 'unknown'].includes(String(t.speaker)) ? String(t.speaker) : 'unknown') as VoiceTurn['speaker'],
        text: typeof t.text === 'string' ? t.text : '',
        at: typeof t.at === 'string' ? t.at : null,
      }))
      .filter((t) => t.text.length > 0);
  } catch {
    // Plain text transcript (older rows): one turn per line.
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 400)
      .map((line) => ({ speaker: 'unknown' as const, text: line.slice(0, 2000), at: null }));
  }
}

interface ResolvedLead {
  id: string;
  personId: string;
  status: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
}

async function resolveLead(client: Db, tenantId: string, leadId: string | null | undefined, phone: string | null): Promise<ResolvedLead | null> {
  if (leadId && UUID_RE.test(leadId)) {
    const res = await client.query(
      `select l.id, l.person_id, l.status, p.first_name, p.last_name, p.email, p.phone_e164
         from leads l join persons p on p.id = l.person_id
        where l.id = $1 and l.tenant_id = $2 limit 1`,
      [leadId, tenantId],
    );
    const row = res.rows[0];
    if (row) {
      return {
        id: row.id, personId: row.person_id, status: row.status,
        firstName: row.first_name, lastName: row.last_name, email: row.email ?? null, phone: row.phone_e164 ?? null,
      };
    }
  }
  if (!phone) return null;
  const res = await client.query(
    `select l.id, l.person_id, l.status, p.first_name, p.last_name, p.email, p.phone_e164
       from person_identities pi
       join persons p on p.id = pi.person_id
       join leads l on l.person_id = p.id
      where pi.tenant_id = $1 and pi.kind = 'phone' and pi.value_normalized = $2
        and l.tenant_id = $1 and p.tenant_id = $1
      order by l.first_seen_at desc limit 1`,
    [tenantId, phone],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id, personId: row.person_id, status: row.status,
    firstName: row.first_name, lastName: row.last_name, email: row.email ?? null, phone: row.phone_e164 ?? null,
  };
}

async function addCallActivity(
  client: Db,
  tenantId: string,
  lead: ResolvedLead,
  callId: string,
  data: { direction: string; provider: string; status: string; outcome: string | null; summary: string | null; durationSeconds: number | null; recordingUrl: string | null; bookingId: string | null },
): Promise<void> {
  const label = data.outcome ? `AI call: ${data.outcome}` : `AI call: ${data.status}`;
  const body = data.summary ? `${label} — ${data.summary.slice(0, 400)}` : label;
  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata)
     values ($1, $2, $3, $4, 'call', $5, $6)`,
    [
      uuid(), tenantId, lead.id, lead.personId, body.slice(0, 500),
      JSON.stringify({
        voice_call_id: callId,
        provider: data.provider,
        direction: data.direction,
        status: data.status,
        outcome: data.outcome,
        duration_seconds: data.durationSeconds,
        recording_url: data.recordingUrl,
        booking_id: data.bookingId,
      }),
    ],
  );
  const nextStatus = data.outcome ? nextStageForCall(lead.status, data.outcome as Parameters<typeof nextStageForCall>[1]) : lead.status;
  if (nextStatus !== lead.status) {
    await client.query(
      `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at)
       values ($1, $2, $3, $4, 'stage_change', $5, $6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      [
        uuid(), tenantId, lead.id, lead.personId,
        `${lead.status} → ${nextStatus}`,
        JSON.stringify({ from: lead.status, to: nextStatus, reason: 'ai_call' }),
      ],
    );
  }
  await client.query(
    `update leads
        set last_contacted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            status = $2,
            updated_at = updated_at
      where id = $1 and tenant_id = $3`,
    [lead.id, nextStatus, tenantId],
  );
}

export interface VoiceEventResult {
  call_id: string;
  lead_id: string | null;
  duplicate: boolean;
  provider: string;
  status: string;
  outcome: string | null;
}

/** Store one call event from the voice agent. Safe to call again with the same external_id. */
export async function ingestVoiceEvent(
  client: Db,
  tenantId: string,
  input: VoiceEventInput,
  meta: { ip?: string | null } = {},
): Promise<VoiceEventResult> {
  const provider = (input.provider ?? '').trim() || env('VOICE_PROVIDER') || 'dograh';
  const direction = input.direction ?? 'inbound';
  const callerNumberRaw = direction === 'outbound' ? input.to_number ?? input.from_number : input.from_number ?? input.to_number;
  const callerPhone = normalizePhone(callerNumberRaw);
  const jobInfo = input.job_id ? await dialerJobLead(client, tenantId, input.job_id) : null;
  const lead = await resolveLead(client, tenantId, input.lead_id ?? jobInfo?.leadId ?? null, callerPhone);

  let bookingId: string | null = null;
  if (input.booking_id && UUID_RE.test(input.booking_id)) {
    const b = await client.query('select id from calendar_bookings where id = $1 and tenant_id = $2 limit 1', [input.booking_id, tenantId]);
    bookingId = b.rows[0]?.id ?? null;
  }

  const existingRes = await client.query(
    'select * from voice_calls where tenant_id = $1 and provider = $2 and external_id = $3 limit 1',
    [tenantId, provider, input.external_id],
  );
  const existing = existingRes.rows[0] ?? null;

  const now = new Date().toISOString();
  const status = input.status ?? existing?.status ?? 'completed';
  const outcome = input.outcome ?? existing?.outcome ?? null;
  const startedAt = input.started_at ?? existing?.started_at ?? now;
  const endedAt = input.ended_at ?? existing?.ended_at ?? null;
  const duration = input.duration_seconds ?? existing?.duration_seconds ?? null;
  const transcript = normalizeTranscript(input.transcript);
  const transcriptText = transcript.text ?? existing?.transcript ?? null;
  const summary = input.summary?.trim() || existing?.summary || null;
  const recordingUrl = input.recording_url?.trim() || existing?.recording_url || null;
  const fromNumber = input.from_number ?? existing?.from_number ?? null;
  const toNumber = input.to_number ?? existing?.to_number ?? null;
  const leadId = lead?.id ?? existing?.lead_id ?? null;
  const personId = lead?.personId ?? existing?.person_id ?? null;
  const finalBookingId = bookingId ?? existing?.booking_id ?? null;

  let callId: string;
  if (existing) {
    callId = existing.id;
    await client.query(
      `update voice_calls
          set direction = $2, status = $3, outcome = $4, lead_id = $5, person_id = $6,
              from_number = $7, to_number = $8, started_at = $9, ended_at = $10,
              duration_seconds = $11, transcript = $12, summary = $13, recording_url = $14,
              booking_id = $15, updated_at = $16
        where id = $1 and tenant_id = $17`,
      [
        callId, direction, status, outcome, leadId, personId, fromNumber, toNumber,
        startedAt, endedAt, duration, transcriptText, summary, recordingUrl, finalBookingId, now, tenantId,
      ],
    );
  } else {
    callId = uuid();
    await client.query(
      `insert into voice_calls (id, tenant_id, provider, external_id, direction, status, outcome, lead_id, person_id,
                                from_number, to_number, started_at, ended_at, duration_seconds, transcript, summary,
                                recording_url, booking_id, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $19)`,
      [
        callId, tenantId, provider, input.external_id, direction, status, outcome, leadId, personId,
        fromNumber, toNumber, startedAt, endedAt, duration, transcriptText, summary,
        recordingUrl, finalBookingId, now,
      ],
    );
  }

  // Apply to the lead only on first save, or when a new outcome arrives later.
  const outcomeChanged = Boolean(outcome && outcome !== (existing?.outcome ?? null));
  if (lead && (!existing || outcomeChanged)) {
    await addCallActivity(client, tenantId, lead, callId, {
      direction, provider, status, outcome, summary, durationSeconds: duration, recordingUrl, bookingId: finalBookingId,
    });
  }

  if (input.job_id) {
    await linkEventToDialerJob(client, tenantId, input.job_id, {
      callId, callStatus: status, outcome, finishedAt: endedAt,
    });
  }

  if (!existing) {
    await client.query(
      `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
       values ($1, 'system', 'voice.call_received', 'voice_call', $2, $3, $4)`,
      [tenantId, callId, JSON.stringify({ provider, external_id: input.external_id, direction, status, outcome, lead_id: leadId }), meta.ip ?? null],
    );
  }

  return { call_id: callId, lead_id: leadId, duplicate: Boolean(existing), provider, status, outcome };
}

interface BusyRange {
  start: number;
  end: number;
}

async function busyRanges(client: Db, tenantId: string, fromIso: string, toIso: string, slotMinutes: number): Promise<BusyRange[]> {
  const res = await client.query(
    `select start_time, end_time, status from calendar_bookings
      where tenant_id = $1 and status in ('booked', 'rescheduled')
        and start_time < $2 and coalesce(end_time, start_time) >= $3`,
    [tenantId, toIso, fromIso],
  );
  const out: BusyRange[] = [];
  for (const row of res.rows) {
    const start = new Date(row.start_time).getTime();
    if (!Number.isFinite(start)) continue;
    const rawEnd = row.end_time ? new Date(row.end_time).getTime() : NaN;
    const end = Number.isFinite(rawEnd) && rawEnd > start ? rawEnd : start + slotMinutes * 60_000;
    out.push({ start, end });
  }
  return out;
}

function isBusy(startMs: number, endMs: number, busy: BusyRange[]): boolean {
  return busy.some((b) => startMs < b.end && endMs > b.start);
}

function collectSlotStarts(data: unknown): string[] {
  const out: string[] = [];
  if (!data) return out;
  const pushItem = (item: unknown) => {
    if (typeof item === 'string') out.push(item);
    else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const v = obj.start ?? obj.time ?? obj.dateTime;
      if (typeof v === 'string') out.push(v);
    }
  };
  if (Array.isArray(data)) {
    for (const item of data) pushItem(item);
  } else if (typeof data === 'object') {
    for (const value of Object.values(data as Record<string, unknown>)) {
      if (Array.isArray(value)) for (const item of value) pushItem(item);
      else pushItem(value);
    }
  }
  return out;
}

/** Free call slots for the next days. Cal.com gives the slots; CRM bookings block busy times. */
export async function voiceAvailability(
  client: Db,
  tenantId: string,
  input: VoiceAvailabilityInput,
): Promise<{ timezone: string; from: string; to: string; slot_minutes: number; slots: { start: string; end: string }[] }> {
  const cfg = calcomConfig(input.timezone ?? null);
  if (!cfg.ready) {
    throw new DomainError('calendar_not_configured', 503, 'Add CALCOM_API_KEY and CALCOM_EVENT_TYPE_ID to turn on booking.');
  }
  const now = new Date();
  const from = input.from ? new Date(input.from) : now;
  let to = input.to ? new Date(input.to) : new Date(from.getTime() + (input.days ?? 7) * 86_400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    throw new DomainError('invalid_time_range', 422, 'from and to must be valid ISO dates.');
  }
  if (input.from && !input.to && !input.days) {
    to = new Date(from.getTime() + 7 * 86_400_000);
  }
  if (to.getTime() <= from.getTime()) {
    throw new DomainError('invalid_time_range', 422, 'to must be after from.');
  }
  if (to.getTime() - from.getTime() > 31 * 86_400_000) {
    throw new DomainError('invalid_time_range', 422, 'The range cannot be longer than 31 days.');
  }
  // Do not offer times that already passed.
  const startFrom = from.getTime() < now.getTime() ? now : from;

  const query = new URLSearchParams({
    eventTypeId: cfg.eventTypeId,
    start: from.toISOString(),
    end: to.toISOString(),
    timeZone: cfg.timezone,
  });
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/slots?${query.toString()}`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'cal-api-version': cfg.apiVersion, Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new DomainError('calendar_unavailable', 502, 'Cal.com did not answer. Try again.');
  }
  if (!res.ok) {
    throw new DomainError('calendar_unavailable', 502, `Cal.com returned HTTP ${res.status}.`);
  }
  const json = (await res.json()) as { status?: string; data?: unknown };
  const starts = collectSlotStarts(json.data);
  const busy = await busyRanges(client, tenantId, from.toISOString(), to.toISOString(), cfg.slotMinutes);
  const unique = Array.from(new Set(starts)).sort();
  const slots: { start: string; end: string }[] = [];
  for (const raw of unique) {
    const startMs = new Date(raw).getTime();
    if (!Number.isFinite(startMs)) continue;
    const endMs = startMs + cfg.slotMinutes * 60_000;
    if (startMs < startFrom.getTime()) continue;
    if (isBusy(startMs, endMs, busy)) continue;
    slots.push({ start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() });
    if (slots.length >= 40) break;
  }
  return { timezone: cfg.timezone, from: from.toISOString(), to: to.toISOString(), slot_minutes: cfg.slotMinutes, slots };
}

export interface VoiceBookResult {
  booked: true;
  booking_id: string;
  lead_id: string;
  lead_created: boolean;
  provider: 'calcom';
  status: string;
  start_time: string;
  end_time: string;
  meeting_url: string | null;
}

/** Create a Cal.com booking and store it in the CRM bookings table (linked to the lead). */
export async function voiceBook(
  client: Db,
  tenantId: string,
  input: VoiceBookInput,
  meta: { ip?: string | null; userAgent?: string | null } = {},
): Promise<VoiceBookResult> {
  const cfg = calcomConfig(input.timezone ?? null);
  if (!cfg.ready) {
    throw new DomainError('calendar_not_configured', 503, 'Add CALCOM_API_KEY and CALCOM_EVENT_TYPE_ID to turn on booking.');
  }
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) throw new DomainError('invalid_start', 422, 'start must be a valid ISO date.');
  if (start.getTime() < Date.now() - 60_000) throw new DomainError('invalid_start', 422, 'start must be in the future.');

  const lead = await resolveLead(client, tenantId, input.lead_id ?? null, normalizePhone(input.phone ?? null));
  const name = (input.name ?? '').trim() || (lead ? `${lead.firstName} ${lead.lastName}`.trim() : '');
  const email = (input.email ?? '').trim().toLowerCase() || lead?.email || '';
  const phone = normalizePhone(input.phone ?? null) ?? lead?.phone ?? null;
  if (!name) throw new DomainError('name_required', 422, 'An attendee name is required.');
  if (!email || !isEmail(email)) throw new DomainError('email_required', 422, 'Cal.com needs an attendee email.');

  const endMs = start.getTime() + cfg.slotMinutes * 60_000;
  const busy = await busyRanges(client, tenantId, new Date(start.getTime() - cfg.slotMinutes * 60_000).toISOString(), new Date(endMs + cfg.slotMinutes * 60_000).toISOString(), cfg.slotMinutes);
  if (isBusy(start.getTime(), endMs, busy)) {
    throw new DomainError('slot_unavailable', 409, 'That time is already booked. Pick another slot.');
  }

  const eventTypeId = /^\d+$/.test(cfg.eventTypeId) ? Number(cfg.eventTypeId) : cfg.eventTypeId;
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/bookings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'cal-api-version': cfg.apiVersion,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        eventTypeId,
        start: start.toISOString(),
        attendee: {
          name: name.slice(0, 120),
          email,
          ...(phone ? { phoneNumber: phone } : {}),
          timeZone: cfg.timezone,
          language: 'en',
        },
        metadata: {
          source: 'aqtively_voice',
          ...(lead ? { lead_id: lead.id } : {}),
          ...(input.notes ? { notes: input.notes.slice(0, 500) } : {}),
        },
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new DomainError('calendar_unavailable', 502, 'Cal.com did not answer. Try again.');
  }
  const json = (await res.json().catch(() => ({}))) as {
    status?: string;
    data?: { id?: number | string; uid?: string; start?: string; end?: string; location?: unknown; meetingUrl?: string; meeting_url?: string };
    error?: { message?: string };
  };
  if (!res.ok || json.status === 'error' || !json.data) {
    const msg = json.error?.message ? `: ${json.error.message.slice(0, 160)}` : '';
    throw new DomainError('booking_failed', 502, `Cal.com did not create the booking (HTTP ${res.status})${msg}.`);
  }
  const data = json.data;
  const calId = data.id !== undefined && data.id !== null ? String(data.id) : (data.uid ?? '');
  const calUid = data.uid ?? calId;
  const bookingStart = data.start ?? start.toISOString();
  const bookingEnd = data.end ?? new Date(endMs).toISOString();
  const externalRef = (calUid || calId || `${email}|${bookingStart}`).slice(0, 200);

  const rawPayload = {
    triggerEvent: 'BOOKING_CREATED',
    createdAt: new Date().toISOString(),
    payload: {
      type: 'booking',
      title: (input.event_title ?? 'AI booked call').slice(0, 200),
      startTime: bookingStart,
      endTime: bookingEnd,
      uid: calUid || undefined,
      bookingId: externalRef,
      attendees: [{ name, email, phoneNumber: phone ?? undefined, timeZone: cfg.timezone }],
      organizer: { name: 'Aqtively CRM', email },
      location: data.location ?? data.meetingUrl ?? data.meeting_url ?? undefined,
      meetingUrl: data.meetingUrl ?? data.meeting_url ?? undefined,
      metadata: { lead_id: lead?.id ?? null, source: 'aqtively_voice' },
    },
  };

  const result = await ingestBooking(client, tenantId, rawPayload, {
    providerHint: 'calcom',
    actorType: 'api',
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });

  // If the agent gave a lead_id, the booking must always belong to that lead.
  let finalLeadId = result.leadId;
  if (lead && result.leadId !== lead.id) {
    finalLeadId = lead.id;
    await client.query(
      'update calendar_bookings set lead_id = $2, person_id = $3 where id = $1 and tenant_id = $4',
      [result.bookingId, lead.id, lead.personId, tenantId],
    );
    await client.query(
      `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata)
       values ($1, $2, $3, $4, 'appointment', $5, $6)`,
      [
        uuid(), tenantId, lead.id, lead.personId,
        `Booking received: AI booked call · calcom · ${bookingStart}`,
        JSON.stringify({ booking_id: result.bookingId, provider: 'calcom', source: 'aqtively_voice', start_time: bookingStart }),
      ],
    );
    if (EARLY_STAGES.has(lead.status) || lead.status === 'appointment_scheduled') {
      await client.query(
        `update leads set status = 'appointment_scheduled', next_step_label = $2, next_step_at = $3
          where id = $1 and tenant_id = $4`,
        [lead.id, 'Appointment: AI booked call', bookingStart, tenantId],
      );
    }
  }

  const row = await client.query(
    'select start_time, end_time, meeting_url, status from calendar_bookings where id = $1 and tenant_id = $2 limit 1',
    [result.bookingId, tenantId],
  );
  const saved = row.rows[0];
  return {
    booked: true,
    booking_id: result.bookingId,
    lead_id: finalLeadId,
    lead_created: result.leadCreated && finalLeadId !== lead?.id,
    provider: 'calcom',
    status: String(saved?.status ?? result.status),
    start_time: saved?.start_time ?? bookingStart,
    end_time: saved?.end_time ?? bookingEnd,
    meeting_url: saved?.meeting_url ?? data.meetingUrl ?? data.meeting_url ?? null,
  };
}

export interface VoiceCallItem {
  id: string;
  provider: string;
  external_id: string;
  direction: 'inbound' | 'outbound';
  status: string;
  outcome: string | null;
  lead_id: string | null;
  person_id: string | null;
  from_number: string | null;
  to_number: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  transcript: VoiceTurn[];
  summary: string | null;
  recording_url: string | null;
  booking_id: string | null;
  created_at: string;
  updated_at: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone_e164: string | null;
  booking_start: string | null;
  booking_end: string | null;
  booking_status: string | null;
  booking_title: string | null;
  booking_meeting_url: string | null;
}

export async function listVoiceCalls(client: Db, tenantId: string): Promise<VoiceCallItem[]> {
  const { rows } = await client.query(
    `select v.id, v.provider, v.external_id, v.direction, v.status, v.outcome, v.lead_id, v.person_id,
            v.from_number, v.to_number, v.started_at, v.ended_at, v.duration_seconds, v.transcript, v.summary,
            v.recording_url, v.booking_id, v.created_at, v.updated_at,
            p.first_name, p.last_name, p.email, p.phone_e164,
            b.start_time as booking_start, b.end_time as booking_end, b.status as booking_status,
            b.event_title as booking_title, b.meeting_url as booking_meeting_url
       from voice_calls v
       left join persons p on p.id = v.person_id
       left join calendar_bookings b on b.id = v.booking_id
      where v.tenant_id = $1
      order by coalesce(v.started_at, v.created_at) desc
      limit 100`,
    [tenantId],
  );
  return rows.map((row) => ({
    ...(row as Omit<VoiceCallItem, 'transcript'>),
    transcript: parseTranscript(row.transcript),
  }));
}
