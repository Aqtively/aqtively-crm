import crypto from 'node:crypto';
import type { Db } from './db.js';
import { twilioConfig } from './bridgeDial.js';

/**
 * Appointment alerts and missed appointments.
 *
 * When an appointment or schedule event is set for a lead (CRM calendar event or
 * calendar booking), the CRM creates these alerts for the agent:
 * - popup on screen right away when it is scheduled
 * - popup + email reminder 24 hours before (or at once when booked inside 24 hours)
 * - popup + text reminder 1 hour before (or at once when booked inside an hour)
 *
 * Popups wait in appointment_alerts until the agent clicks OK. Email reminders go
 * into the email queue as kind "alert" and need the email worker. Texts use Twilio
 * on the server and the agent phone saved in Settings (Dial settings).
 *
 * A missed appointment is an appointment/schedule event whose end time has passed
 * and whose lead is still in Appointment scheduled and not marked Not interested.
 * It stays in the missed list until the stage changes, the lead is marked Not
 * interested, or the appointment is rescheduled or deleted.
 */

const uuid = () => crypto.randomUUID();
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function isAppointmentEventType(type: string): boolean {
  return type === 'appointment' || type === 'schedule';
}

function formatWhen(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

async function leadLabel(client: Db, tenantId: string, leadId: string): Promise<{ name: string; status: string; notInterested: boolean } | null> {
  const res = await client.query(
    `select l.status, l.not_interested, trim(p.first_name || ' ' || p.last_name) as name
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return { name: String(row.name ?? '').trim() || 'Lead', status: String(row.status), notInterested: Boolean(row.not_interested) };
}

/** Cancel all waiting alerts for one event, one booking or one lead. */
export async function cancelAppointmentAlerts(
  client: Db,
  tenantId: string,
  opts: { eventId?: string | null; bookingId?: string | null; leadId?: string | null; reason?: string },
): Promise<void> {
  const now = new Date().toISOString();
  if (opts.eventId) {
    await client.query(
      `update appointment_alerts
          set status = 'canceled', error = $3, updated_at = $4
        where tenant_id = $1 and event_id = $2 and status = 'pending'`,
      [tenantId, opts.eventId, opts.reason ?? 'Appointment changed', now],
    );
  }
  if (opts.bookingId) {
    await client.query(
      `update appointment_alerts
          set status = 'canceled', error = $3, updated_at = $4
        where tenant_id = $1 and booking_id = $2 and status = 'pending'`,
      [tenantId, opts.bookingId, opts.reason ?? 'Appointment changed', now],
    );
  }
  if (opts.leadId) {
    await client.query(
      `update appointment_alerts
          set status = 'canceled', error = $3, updated_at = $4
        where tenant_id = $1 and lead_id = $2 and status = 'pending'`,
      [tenantId, opts.leadId, opts.reason ?? 'Lead changed', now],
    );
  }
}

/** Make the alert schedule for a scheduled appointment or booking. */
export async function scheduleAppointmentAlerts(
  client: Db,
  tenantId: string,
  opts: {
    leadId: string;
    eventId?: string | null;
    bookingId?: string | null;
    title: string;
    startsAt: string;
    userId?: string | null;
  },
): Promise<void> {
  if (opts.eventId) await cancelAppointmentAlerts(client, tenantId, { eventId: opts.eventId });
  if (opts.bookingId) await cancelAppointmentAlerts(client, tenantId, { bookingId: opts.bookingId });

  const startMs = Date.parse(opts.startsAt);
  const nowMs = Date.now();
  if (!Number.isFinite(startMs) || startMs <= nowMs) return;

  const lead = await leadLabel(client, tenantId, opts.leadId);
  if (!lead || lead.notInterested) return;

  const title = opts.title.trim() || 'Appointment';
  const base = `${title} with ${lead.name} — ${formatWhen(opts.startsAt)}`;
  const nowIso = new Date(nowMs).toISOString();

  const rows: {
    channel: 'popup' | 'email' | 'sms';
    kind: 'scheduled' | 'reminder24h' | 'reminder1h';
    due: string;
    message: string;
  }[] = [];

  rows.push({
    channel: 'popup',
    kind: 'scheduled',
    due: nowIso,
    message: `Appointment scheduled: ${base}.`,
  });

  const dayDue = startMs - DAY_MS;
  if (dayDue > nowMs) {
    rows.push({ channel: 'popup', kind: 'reminder24h', due: new Date(dayDue).toISOString(), message: `Appointment reminder: ${base}.` });
  }
  rows.push({
    channel: 'email',
    kind: 'reminder24h',
    due: new Date(Math.max(nowMs, dayDue)).toISOString(),
    message: `Reminder: ${base}.`,
  });

  const hourDue = startMs - HOUR_MS;
  if (hourDue > nowMs) {
    rows.push({ channel: 'popup', kind: 'reminder1h', due: new Date(hourDue).toISOString(), message: `Appointment reminder: ${base}.` });
  }
  rows.push({
    channel: 'sms',
    kind: 'reminder1h',
    due: new Date(Math.max(nowMs, hourDue)).toISOString(),
    message: `Reminder: ${base}.`,
  });

  for (const row of rows) {
    await client.query(
      `insert into appointment_alerts (id, tenant_id, lead_id, event_id, booking_id, user_id, channel, kind, title, message, due_at, status, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', $12, $12)`,
      [
        uuid(), tenantId, opts.leadId, opts.eventId ?? null, opts.bookingId ?? null, opts.userId ?? null,
        row.channel, row.kind, title, row.message, row.due, nowIso,
      ],
    );
  }
}

async function alertRecipient(client: Db, tenantId: string, userId: string | null): Promise<{ email: string | null; name: string; phone: string | null; role: string } | null> {
  if (userId) {
    const res = await client.query(
      'select email, full_name, dial_phone, role from users where id = $1 and tenant_id = $2 and is_active = 1 limit 1',
      [userId, tenantId],
    );
    const row = res.rows[0];
    if (row) {
      return { email: row.email ?? null, name: String(row.full_name ?? ''), phone: row.dial_phone ?? null, role: String(row.role ?? '') };
    }
  }
  const fallback = await client.query(
    `select email, full_name, dial_phone, role from users
      where tenant_id = $1 and is_active = 1 and role in ('owner', 'admin')
      order by case role when 'owner' then 0 else 1 end, created_at asc limit 1`,
    [tenantId],
  );
  const row = fallback.rows[0];
  if (!row) return null;
  return { email: row.email ?? null, name: String(row.full_name ?? ''), phone: row.dial_phone ?? null, role: String(row.role ?? '') };
}

async function sendAlertSms(phone: string, body: string): Promise<void> {
  const cfg = twilioConfig();
  if (!cfg.configured) throw new Error('Twilio is not set up on the server');
  const form = new URLSearchParams({ To: phone, From: cfg.from, Body: body });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${cfg.sid}:${cfg.token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new Error(data.message || `Twilio SMS failed with HTTP ${res.status}`);
}

/**
 * Send due email and text alerts. Popups are read by the browser; this only
 * handles email (email queue) and SMS (Twilio). Safe to call often.
 */
export async function processDueAppointmentAlerts(client: Db, tenantId: string, nowIso: string = new Date().toISOString()): Promise<void> {
  const due = await client.query(
    `select a.id, a.lead_id, a.channel, a.kind, a.title, a.message, a.user_id, a.due_at,
            l.status as lead_status, l.not_interested, l.deleted_at,
            u.email as user_email, u.full_name as user_name
       from appointment_alerts a
       join leads l on l.id = a.lead_id and l.tenant_id = a.tenant_id
       left join users u on u.id = a.user_id and u.tenant_id = a.tenant_id
      where a.tenant_id = $1 and a.status = 'pending'
        and a.channel in ('email', 'sms') and a.due_at <= $2
      order by a.due_at asc
      limit 20`,
    [tenantId, nowIso],
  );

  for (const alert of due.rows) {
    const stamp = new Date().toISOString();
    if (alert.deleted_at || alert.not_interested || alert.lead_status !== 'appointment_scheduled') {
      await client.query(
        `update appointment_alerts set status = 'canceled', error = 'Appointment changed', updated_at = $3
          where id = $1 and tenant_id = $2 and status = 'pending'`,
        [alert.id, tenantId, stamp],
      );
      continue;
    }

    // Claim the alert first so two requests do not send it twice.
    const claimed = await client.query(
      `update appointment_alerts set status = 'queued', updated_at = $3
        where id = $1 and tenant_id = $2 and status = 'pending' returning id`,
      [alert.id, tenantId, stamp],
    );
    if (!claimed.rows[0]) continue;

    const recipient = await alertRecipient(client, tenantId, alert.user_id ?? null);
    if (!recipient) {
      await client.query(
        "update appointment_alerts set status = 'failed', error = $3, updated_at = $4 where id = $1 and tenant_id = $2",
        [alert.id, tenantId, 'No active CRM user to notify', stamp],
      );
      continue;
    }

    if (alert.channel === 'email') {
      if (!recipient.email) {
        await client.query(
          "update appointment_alerts set status = 'failed', error = $3, updated_at = $4 where id = $1 and tenant_id = $2",
          [alert.id, tenantId, 'Your user has no email address', stamp],
        );
        continue;
      }
      const mailbox = await client.query(
        `select id, email_address from email_mailboxes
          where tenant_id = $1 and role = 'sender' and paused = 0
          order by created_at asc limit 1`,
        [tenantId],
      );
      const box = mailbox.rows[0];
      if (!box) {
        await client.query(
          "update appointment_alerts set status = 'failed', error = $3, updated_at = $4 where id = $1 and tenant_id = $2",
          [alert.id, tenantId, 'Add a sender mailbox in Email settings for email reminders', stamp],
        );
        continue;
      }
      try {
        await client.query(
          `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, recipient_email, recipient_name, subject, body, created_at, updated_at)
           values ($1, $2, 'alert', 'queued', $3, $4, $5, $6, $7, $8, $8)`,
          [
            uuid(), tenantId, box.id, recipient.email, recipient.name || null,
            `Appointment reminder: ${alert.title}`, String(alert.message ?? ''), stamp,
          ],
        );
        await client.query(
          `update appointment_alerts set status = 'queued', recipient = $3, error = null, updated_at = $4
            where id = $1 and tenant_id = $2`,
          [alert.id, tenantId, recipient.email, stamp],
        );
      } catch (err) {
        await client.query(
          "update appointment_alerts set status = 'failed', error = $3, updated_at = $4 where id = $1 and tenant_id = $2",
          [alert.id, tenantId, String((err as Error).message || 'Could not queue email').slice(0, 200), stamp],
        );
      }
      continue;
    }

    // SMS alert
    if (!recipient.phone) {
      await client.query(
        "update appointment_alerts set status = 'failed', error = $3, updated_at = $4 where id = $1 and tenant_id = $2",
        [alert.id, tenantId, 'Add your phone number in Settings (Dial settings) for text alerts', stamp],
      );
      continue;
    }
    try {
      await sendAlertSms(recipient.phone, String(alert.message ?? ''));
      await client.query(
        "update appointment_alerts set status = 'sent', recipient = $3, sent_at = $4, error = null, updated_at = $4 where id = $1 and tenant_id = $2",
        [alert.id, tenantId, recipient.phone, new Date().toISOString()],
      );
    } catch (err) {
      await client.query(
        "update appointment_alerts set status = 'failed', recipient = $3, error = $4, updated_at = $5 where id = $1 and tenant_id = $2",
        [alert.id, tenantId, recipient.phone, String((err as Error).message || 'Text send failed').slice(0, 200), new Date().toISOString()],
      );
    }
  }
}

export interface AppointmentAlertPopup {
  id: string;
  lead_id: string;
  event_id: string | null;
  kind: string;
  title: string;
  message: string;
  due_at: string;
}

/** Popup alerts that are due now and not yet acknowledged. */
export async function listAppointmentAlertPopups(client: Db, tenantId: string, nowIso: string = new Date().toISOString()): Promise<AppointmentAlertPopup[]> {
  const res = await client.query(
    `select a.id, a.lead_id, a.event_id, a.kind, a.title, a.message, a.due_at
       from appointment_alerts a
       join leads l on l.id = a.lead_id and l.tenant_id = a.tenant_id
      where a.tenant_id = $1 and a.channel = 'popup' and a.status = 'pending' and a.due_at <= $2
        and l.deleted_at is null and l.not_interested = 0 and l.status = 'appointment_scheduled'
      order by a.due_at asc, a.created_at asc limit 10`,
    [tenantId, nowIso],
  );
  return res.rows as AppointmentAlertPopup[];
}

export async function acknowledgeAppointmentAlert(client: Db, tenantId: string, alertId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const res = await client.query(
    `update appointment_alerts set status = 'acknowledged', ack_at = $3, updated_at = $3
      where id = $1 and tenant_id = $2 and channel = 'popup' and status = 'pending'`,
    [alertId, tenantId, now],
  );
  return res.rowCount > 0;
}

/** Recent alert rows for the Calendar page status panel. */
export async function listRecentAppointmentAlerts(client: Db, tenantId: string): Promise<Record<string, unknown>[]> {
  const res = await client.query(
    `select a.id, a.lead_id, a.event_id, a.booking_id, a.channel, a.kind, a.status, a.title, a.message,
            a.due_at, a.recipient, a.error, a.sent_at, a.ack_at, a.created_at,
            trim(p.first_name || ' ' || p.last_name) as lead_name
       from appointment_alerts a
       join leads l on l.id = a.lead_id and l.tenant_id = a.tenant_id
       join persons p on p.id = l.person_id
      where a.tenant_id = $1
      order by a.created_at desc, case a.channel when 'sms' then 0 when 'email' then 1 else 2 end
      limit 15`,
    [tenantId],
  );
  return res.rows;
}

export interface MissedAppointment {
  id: string;
  source: 'crm' | 'booking' | 'next_step';
  event_id: string | null;
  lead_id: string;
  lead_name: string;
  lead_phone: string | null;
  title: string;
  starts_at: string;
  duration_minutes: number;
  notes: string | null;
}

/**
 * Appointments whose end time has passed while the lead is still Appointment scheduled.
 * Items leave the list when the lead stage changes, the lead is marked Not interested,
 * or the appointment is rescheduled or deleted.
 */
export async function listMissedAppointments(client: Db, tenantId: string, nowIso: string = new Date().toISOString()): Promise<MissedAppointment[]> {
  const nowMs = Date.parse(nowIso);
  const items: MissedAppointment[] = [];

  const events = await client.query(
    `select e.id, e.lead_id, e.title, e.starts_at, e.duration_minutes, e.notes,
            trim(p.first_name || ' ' || p.last_name) as lead_name, p.phone_e164 as lead_phone
       from lead_events e
       join leads l on l.id = e.lead_id and l.tenant_id = e.tenant_id
       join persons p on p.id = l.person_id
      where e.tenant_id = $1 and e.event_type in ('appointment', 'schedule')
        and l.deleted_at is null and l.not_interested = 0 and l.status = 'appointment_scheduled'
        and e.starts_at < $2`,
    [tenantId, nowIso],
  );
  for (const r of events.rows) {
    const duration = Number(r.duration_minutes ?? 30);
    const endMs = Date.parse(String(r.starts_at)) + duration * 60_000;
    if (Number.isFinite(endMs) && endMs < nowMs) {
      items.push({
        id: `event:${r.id}`, source: 'crm', event_id: r.id, lead_id: r.lead_id,
        lead_name: String(r.lead_name ?? ''), lead_phone: r.lead_phone ?? null,
        title: r.title, starts_at: r.starts_at, duration_minutes: duration, notes: r.notes ?? null,
      });
    }
  }

  const bookings = await client.query(
    `select b.id, b.lead_id, b.start_time as starts_at, b.end_time, coalesce(b.event_title, 'Booking') as title,
            b.location, trim(p.first_name || ' ' || p.last_name) as lead_name, p.phone_e164 as lead_phone
       from calendar_bookings b
       join leads l on l.id = b.lead_id and l.tenant_id = b.tenant_id
       join persons p on p.id = l.person_id
      where b.tenant_id = $1 and b.status in ('booked', 'rescheduled')
        and l.deleted_at is null and l.not_interested = 0 and l.status = 'appointment_scheduled'
        and b.start_time < $2`,
    [tenantId, nowIso],
  );
  for (const r of bookings.rows) {
    const startMs = Date.parse(String(r.starts_at));
    const endMs = r.end_time ? Date.parse(String(r.end_time)) : startMs + 30 * 60_000;
    if (Number.isFinite(endMs) && endMs < nowMs) {
      const minutes = r.end_time ? Math.max(1, Math.round((endMs - startMs) / 60_000)) : 30;
      items.push({
        id: `booking:${r.id}`, source: 'booking', event_id: null, lead_id: r.lead_id,
        lead_name: String(r.lead_name ?? ''), lead_phone: r.lead_phone ?? null,
        title: r.title, starts_at: r.starts_at, duration_minutes: minutes, notes: r.location ?? null,
      });
    }
  }

  const nextSteps = await client.query(
    `select l.id as lead_id, coalesce(nullif(trim(l.next_step_label), ''), 'Appointment') as title,
            l.next_step_at as starts_at, trim(p.first_name || ' ' || p.last_name) as lead_name, p.phone_e164 as lead_phone
       from leads l
       join persons p on p.id = l.person_id
      where l.tenant_id = $1 and l.deleted_at is null and l.not_interested = 0
        and l.status = 'appointment_scheduled'
        and l.next_step_at is not null and l.next_step_at < $2
        and not exists (
          select 1 from lead_events e
           where e.tenant_id = l.tenant_id and e.lead_id = l.id and e.starts_at = l.next_step_at
        )
        and not exists (
          select 1 from calendar_bookings b
           where b.tenant_id = l.tenant_id and b.lead_id = l.id and b.start_time = l.next_step_at
             and b.status in ('booked', 'rescheduled')
        )`,
    [tenantId, nowIso],
  );
  for (const r of nextSteps.rows) {
    const startMs = Date.parse(String(r.starts_at));
    const endMs = startMs + 30 * 60_000;
    if (Number.isFinite(endMs) && endMs < nowMs) {
      items.push({
        id: `next:${r.lead_id}`, source: 'next_step', event_id: null, lead_id: r.lead_id,
        lead_name: String(r.lead_name ?? ''), lead_phone: r.lead_phone ?? null,
        title: r.title, starts_at: r.starts_at, duration_minutes: 30, notes: null,
      });
    }
  }

  items.sort((a, b) => (a.starts_at < b.starts_at ? 1 : a.starts_at > b.starts_at ? -1 : 0));
  return items;
}
