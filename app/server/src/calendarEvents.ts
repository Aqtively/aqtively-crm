import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { CalendarEventCreateInput, CalendarEventUpdateInput } from './schemas.js';
import { cancelAppointmentAlerts, isAppointmentEventType, scheduleAppointmentAlerts } from './appointments.js';
import { triggerJdiAppointment } from './jdi.js';

const uuid = () => crypto.randomUUID();

const DEFAULT_TITLES: Record<string, string> = {
  appointment: 'Appointment',
  schedule: 'Schedule',
  follow_up: 'Follow up',
  call_back: 'Call back',
  other: 'Other',
};

export interface CalendarEvent {
  id: string;
  source: 'crm' | 'booking' | 'next_step';
  event_type: string;
  title: string;
  starts_at: string;
  duration_minutes: number;
  notes: string | null;
  lead_id: string;
  lead_name: string;
  lead_phone?: string | null;
  lead_status?: string | null;
  provider?: string;
  booking_status?: string;
  meeting_url?: string | null;
  location?: string | null;
}

function str(v: string | null | undefined): string | null {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t.length ? t : null;
}

/**
 * Events for the month calendar, sorted by start time:
 * - CRM-created lead events (lead_events)
 * - calendar bookings from connected calendar tools (not cancelled)
 * - lead next steps that do not have a matching lead event yet
 * Deleted leads are hidden.
 */
export async function listCalendarEvents(
  client: Db,
  tenantId: string,
  fromIso: string,
  toIso: string,
): Promise<CalendarEvent[]> {
  const crm = await client.query(
    `select e.id, e.event_type, e.title, e.starts_at, e.duration_minutes, e.notes, e.lead_id,
            trim(p.first_name || ' ' || p.last_name) as lead_name, p.phone_e164 as lead_phone,
            l.status as lead_status
       from lead_events e
       join leads l on l.id = e.lead_id and l.tenant_id = e.tenant_id
       join persons p on p.id = l.person_id
      where e.tenant_id = $1 and l.deleted_at is null
        and e.starts_at >= $2 and e.starts_at < $3`,
    [tenantId, fromIso, toIso],
  );
  const bookings = await client.query(
    `select b.id, b.provider, b.status as booking_status, coalesce(b.event_title, 'Booking') as title,
            b.start_time as starts_at, b.meeting_url, b.location, b.lead_id,
            trim(p.first_name || ' ' || p.last_name) as lead_name, p.phone_e164 as lead_phone,
            l.status as lead_status
       from calendar_bookings b
       join leads l on l.id = b.lead_id and l.tenant_id = b.tenant_id
       join persons p on p.id = b.person_id
      where b.tenant_id = $1 and l.deleted_at is null and b.status != 'cancelled'
        and b.start_time >= $2 and b.start_time < $3`,
    [tenantId, fromIso, toIso],
  );
  const nextSteps = await client.query(
    `select l.id as lead_id, coalesce(nullif(trim(l.next_step_label), ''), 'Follow up') as title,
            l.next_step_at as starts_at, trim(p.first_name || ' ' || p.last_name) as lead_name,
            p.phone_e164 as lead_phone, l.status as lead_status
       from leads l
       join persons p on p.id = l.person_id
      where l.tenant_id = $1 and l.deleted_at is null
        and l.next_step_at is not null and l.next_step_at >= $2 and l.next_step_at < $3
        and not exists (
          select 1 from lead_events e
           where e.tenant_id = l.tenant_id and e.lead_id = l.id and e.starts_at = l.next_step_at
        )`,
    [tenantId, fromIso, toIso],
  );

  const events: CalendarEvent[] = [
    ...crm.rows.map((r: Record<string, any>) => ({
      id: r.id as string,
      source: 'crm' as const,
      event_type: r.event_type as string,
      title: r.title as string,
      starts_at: r.starts_at as string,
      duration_minutes: Number(r.duration_minutes ?? 30),
      notes: (r.notes as string | null) ?? null,
      lead_id: r.lead_id as string,
      lead_name: r.lead_name as string,
      lead_phone: (r.lead_phone as string | null) ?? null,
      lead_status: (r.lead_status as string | null) ?? null,
    })),
    ...bookings.rows.map((r: Record<string, any>) => ({
      id: r.id as string,
      source: 'booking' as const,
      event_type: 'booking',
      title: r.title as string,
      starts_at: r.starts_at as string,
      duration_minutes: 30,
      notes: (r.location as string | null) ?? null,
      lead_id: r.lead_id as string,
      lead_name: r.lead_name as string,
      lead_phone: (r.lead_phone as string | null) ?? null,
      lead_status: (r.lead_status as string | null) ?? null,
      provider: r.provider as string,
      booking_status: r.booking_status as string,
      meeting_url: (r.meeting_url as string | null) ?? null,
      location: (r.location as string | null) ?? null,
    })),
    ...nextSteps.rows.map((r: Record<string, any>) => ({
      id: `next:${r.lead_id as string}`,
      source: 'next_step' as const,
      event_type: 'follow_up',
      title: r.title as string,
      starts_at: r.starts_at as string,
      duration_minutes: 30,
      notes: null,
      lead_id: r.lead_id as string,
      lead_name: r.lead_name as string,
      lead_phone: (r.lead_phone as string | null) ?? null,
      lead_status: (r.lead_status as string | null) ?? null,
    })),
  ];
  events.sort((a, b) => (a.starts_at < b.starts_at ? -1 : a.starts_at > b.starts_at ? 1 : a.title.localeCompare(b.title)));
  return events;
}

async function eventWithLead(client: Db, tenantId: string, eventId: string): Promise<CalendarEvent | null> {
  const { rows } = await client.query(
    `select e.id, e.event_type, e.title, e.starts_at, e.duration_minutes, e.notes, e.lead_id,
            trim(p.first_name || ' ' || p.last_name) as lead_name, p.phone_e164 as lead_phone,
            l.status as lead_status
       from lead_events e
       join leads l on l.id = e.lead_id and l.tenant_id = e.tenant_id
       join persons p on p.id = l.person_id
      where e.id = $1 and e.tenant_id = $2 and l.deleted_at is null limit 1`,
    [eventId, tenantId],
  );
  const r = rows[0] as Record<string, any> | undefined;
  if (!r) return null;
  return {
    id: r.id,
    source: 'crm',
    event_type: r.event_type,
    title: r.title,
    starts_at: r.starts_at,
    duration_minutes: Number(r.duration_minutes ?? 30),
    notes: (r.notes as string | null) ?? null,
    lead_id: r.lead_id,
    lead_name: r.lead_name,
    lead_phone: (r.lead_phone as string | null) ?? null,
    lead_status: (r.lead_status as string | null) ?? null,
  };
}

/** Create a calendar event for a lead and set it as the lead next step. */
export async function createLeadEvent(
  client: Db,
  tenantId: string,
  input: CalendarEventCreateInput,
  userId: string,
  ip?: string | null,
): Promise<CalendarEvent> {
  const leadRes = await client.query(
    `select l.id, l.person_id, l.status, l.next_step_label, l.next_step_at
       from leads l where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [input.lead_id, tenantId],
  );
  const lead = leadRes.rows[0] as
    | { id: string; person_id: string; status: string; next_step_label: string | null; next_step_at: string | null }
    | undefined;
  if (!lead) throw new DomainError('not_found', 404, 'Lead not found.');

  const title = str(input.title) ?? DEFAULT_TITLES[input.event_type] ?? 'Follow up';
  const duration = input.duration_minutes ?? 30;
  const notes = str(input.notes);
  const id = uuid();
  const now = new Date().toISOString();

  await client.query(
    `insert into lead_events (id, tenant_id, lead_id, event_type, title, starts_at, duration_minutes, notes, created_by_user_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
    [id, tenantId, lead.id, input.event_type, title, input.starts_at, duration, notes, userId, now],
  );

  // Appointment and schedule types move the lead stage to Appointment scheduled.
  let nextStatus = lead.status;
  if (
    (input.event_type === 'appointment' || input.event_type === 'schedule') &&
    lead.status !== 'appointment_scheduled' &&
    lead.status !== 'appointment_completed'
  ) {
    nextStatus = 'appointment_scheduled';
    await client.query(
      `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, actor_user_id)
       values ($1, $2, $3, $4, 'stage_change', $5, $6, $7)`,
      [uuid(), tenantId, lead.id, lead.person_id, `Stage: ${lead.status} → ${nextStatus}`, JSON.stringify({ from: lead.status, to: nextStatus }), userId],
    );
  }
  await client.query(
    `update leads
        set status = $2, next_step_label = $3, next_step_at = $4, updated_at = $5
      where id = $1 and tenant_id = $6`,
    [lead.id, nextStatus, title, input.starts_at, now, tenantId],
  );

  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at, actor_user_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      uuid(), tenantId, lead.id, lead.person_id,
      input.event_type === 'appointment' || input.event_type === 'schedule' ? 'appointment' : 'system',
      `${title} · ${input.starts_at}`,
      JSON.stringify({ event_id: id, event_type: input.event_type, starts_at: input.starts_at, duration_minutes: duration }),
      input.starts_at,
      userId,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'lead.calendar_event_created', 'lead', $3, $4, $5, $6)`,
    [
      tenantId, userId, lead.id,
      JSON.stringify({ next_step_label: lead.next_step_label, next_step_at: lead.next_step_at, status: lead.status }),
      JSON.stringify({ event_id: id, event_type: input.event_type, title, starts_at: input.starts_at, duration_minutes: duration, notes }),
      ip ?? null,
    ],
  );
  if (isAppointmentEventType(input.event_type)) {
    await scheduleAppointmentAlerts(client, tenantId, {
      leadId: lead.id, eventId: id, title, startsAt: input.starts_at, userId,
    });
    try {
      await triggerJdiAppointment(client, tenantId, lead.id, id, input.starts_at);
    } catch {
      // JDI automation is best effort; saving the event must still work.
    }
  }
  const event = await eventWithLead(client, tenantId, id);
  if (!event) throw new DomainError('not_found', 404, 'Event not found.');
  return event;
}

/** Edit or reschedule a CRM calendar event. It stays the lead next step. */
export async function updateLeadEvent(
  client: Db,
  tenantId: string,
  eventId: string,
  input: CalendarEventUpdateInput,
  userId: string,
  ip?: string | null,
): Promise<CalendarEvent> {
  const cur = await client.query(
    `select e.id, e.lead_id, e.event_type, e.title, e.starts_at, e.duration_minutes, e.notes, l.person_id
       from lead_events e
       join leads l on l.id = e.lead_id and l.tenant_id = e.tenant_id
      where e.id = $1 and e.tenant_id = $2 and l.deleted_at is null limit 1`,
    [eventId, tenantId],
  );
  const row = cur.rows[0] as
    | { id: string; lead_id: string; event_type: string; title: string; starts_at: string; duration_minutes: number; notes: string | null; person_id: string }
    | undefined;
  if (!row) throw new DomainError('not_found', 404, 'Event not found.');

  const nextType = input.event_type ?? row.event_type;
  const nextTitle = input.title !== undefined ? (str(input.title) ?? DEFAULT_TITLES[nextType] ?? row.title) : row.title;
  const nextStart = input.starts_at ?? row.starts_at;
  const nextDuration = input.duration_minutes ?? Number(row.duration_minutes ?? 30);
  const nextNotes = input.notes !== undefined ? str(input.notes) : row.notes;
  const now = new Date().toISOString();

  await client.query(
    `update lead_events
        set event_type = $2, title = $3, starts_at = $4, duration_minutes = $5, notes = $6, updated_at = $7
      where id = $1 and tenant_id = $8`,
    [eventId, nextType, nextTitle, nextStart, nextDuration, nextNotes, now, tenantId],
  );
  await client.query(
    `update leads set next_step_label = $2, next_step_at = $3, updated_at = $4
      where id = $1 and tenant_id = $5`,
    [row.lead_id, nextTitle, nextStart, now, tenantId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'lead.calendar_event_updated', 'lead', $3, $4, $5, $6)`,
    [
      tenantId, userId, row.lead_id,
      JSON.stringify({ event_id: eventId, event_type: row.event_type, title: row.title, starts_at: row.starts_at, duration_minutes: row.duration_minutes, notes: row.notes }),
      JSON.stringify({ event_id: eventId, event_type: nextType, title: nextTitle, starts_at: nextStart, duration_minutes: nextDuration, notes: nextNotes }),
      ip ?? null,
    ],
  );
  const timingChanged = nextType !== row.event_type || nextStart !== row.starts_at;
  if (isAppointmentEventType(nextType)) {
    if (timingChanged) {
      await scheduleAppointmentAlerts(client, tenantId, {
        leadId: row.lead_id, eventId, title: nextTitle, startsAt: nextStart, userId,
      });
      try {
        await triggerJdiAppointment(client, tenantId, row.lead_id, eventId, nextStart);
      } catch {
        // JDI automation is best effort.
      }
    }
  } else {
    await cancelAppointmentAlerts(client, tenantId, { eventId, reason: 'Event is no longer an appointment' });
  }
  const event = await eventWithLead(client, tenantId, eventId);
  if (!event) throw new DomainError('not_found', 404, 'Event not found.');
  return event;
}

/** Delete a CRM calendar event. If it is still the lead next step, clear the next step. */
export async function deleteLeadEvent(
  client: Db,
  tenantId: string,
  eventId: string,
  userId: string,
  ip?: string | null,
): Promise<{ deleted: string }> {
  const cur = await client.query(
    `select e.id, e.lead_id, e.title, e.starts_at
       from lead_events e
       join leads l on l.id = e.lead_id and l.tenant_id = e.tenant_id
      where e.id = $1 and e.tenant_id = $2 and l.deleted_at is null limit 1`,
    [eventId, tenantId],
  );
  const row = cur.rows[0] as { id: string; lead_id: string; title: string; starts_at: string } | undefined;
  if (!row) throw new DomainError('not_found', 404, 'Event not found.');
  await client.query('delete from lead_events where id = $1 and tenant_id = $2', [eventId, tenantId]);
  await cancelAppointmentAlerts(client, tenantId, { eventId, reason: 'Appointment deleted' });
  await client.query(
    `update leads
        set next_step_label = null, next_step_at = null, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      where id = $1 and tenant_id = $2 and next_step_at = $3 and next_step_label = $4`,
    [row.lead_id, tenantId, row.starts_at, row.title],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'lead.calendar_event_deleted', 'lead', $3, $4, $5, $6)`,
    [
      tenantId, userId, row.lead_id,
      JSON.stringify({ event_id: row.id, title: row.title, starts_at: row.starts_at }),
      JSON.stringify({ deleted: true }),
      ip ?? null,
    ],
  );
  return { deleted: eventId };
}
