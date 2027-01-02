import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { isEmail, normalizeEmail } from './normalize.js';
import type { SignalOutreachInput } from './schemas.js';

/**
 * Signal outreach: approved email sequences for signal businesses.
 *
 * Nothing is sent until a user reviews the steps and approves the sequence.
 * Step 1 is queued at approval. Later steps queue after the prior step is sent
 * and its delay has passed. The email queue worker applies the same CAN-SPAM
 * footer, unsubscribe link, and suppression checks as email blasts.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

export type SignalOutreachStatus = 'active' | 'done' | 'canceled' | 'failed';
export type SignalOutreachStepStatus = 'pending' | 'queued' | 'sent' | 'failed' | 'canceled';

export interface SignalOutreachSummary {
  id: string;
  status: SignalOutreachStatus;
  current_step: number;
  total_steps: number;
  recipient_email: string;
  next_run_at: string | null;
}

export interface SignalOutreachDetail extends SignalOutreachSummary {
  signal_event_id: string | null;
  business_name: string;
  recipient_name: string | null;
  mailbox_id: string;
  approved_at: string;
  steps: {
    id: string;
    step_no: number;
    delay_days: number;
    subject: string;
    body: string;
    status: SignalOutreachStepStatus;
    scheduled_for: string | null;
    sent_at: string | null;
    error: string | null;
  }[];
}

interface OutreachRow {
  id: string;
  tenant_id: string;
  signal_event_id: string | null;
  business_id: string | null;
  business_name: string;
  recipient_name: string | null;
  recipient_email: string;
  city: string | null;
  state: string | null;
  signal_type: string | null;
  mailbox_id: string;
  status: SignalOutreachStatus;
  current_step: number;
  next_run_at: string | null;
  approved_at: string;
}

interface StepRow {
  id: string;
  outreach_id: string;
  step_no: number;
  delay_days: number;
  subject: string;
  body: string;
  status: SignalOutreachStepStatus;
  email_job_id: string | null;
  error: string | null;
}

function fillTokens(text: string, outreach: OutreachRow): string {
  const reason = outreach.signal_type === 'license_long_tenure'
    ? 'The business has a long license history in the state public record'
    : outreach.signal_type === 'sba_loan'
      ? 'The business has a new SBA loan in the public record'
      : outreach.signal_type === 'job_post'
        ? 'The business has a new executive job post in the public record'
        : outreach.signal_type === 'news_event'
          ? 'The business has a recent business news event in the public record'
          : 'The license is new in the state public record';
  return text
    .replace(/\{\s*business_name\s*\}/gi, outreach.business_name)
    .replace(/\{\s*person_name\s*\}/gi, outreach.recipient_name ?? outreach.business_name)
    .replace(/\{\s*city\s*\}/gi, outreach.city ?? '')
    .replace(/\{\s*state\s*\}/gi, outreach.state ?? '')
    .replace(/\{\s*signal_reason\s*\}/gi, reason)
    .replace(/\{\{\s*first_name\s*\}\}/gi, outreach.recipient_name ?? '')
    .replace(/\{\{\s*last_name\s*\}\}/gi, '')
    .replace(/\{\{\s*email\s*\}\}/gi, outreach.recipient_email);
}

function cleanTokens(text: string): string {
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function getOutreachSummaryForEvent(
  client: Db,
  tenantId: string,
  eventId: string,
): Promise<SignalOutreachSummary | null> {
  const res = await client.query(
    `select o.id, o.status, o.current_step, o.recipient_email, o.next_run_at,
            (select count(*) from signal_outreach_steps s where s.outreach_id = o.id and s.tenant_id = o.tenant_id) as total_steps
       from signal_outreach o
      where o.tenant_id = $1 and o.signal_event_id = $2
      order by o.created_at desc limit 1`,
    [tenantId, eventId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    status: String(row.status) as SignalOutreachStatus,
    current_step: Number(row.current_step ?? 0),
    total_steps: Number(row.total_steps ?? 0),
    recipient_email: String(row.recipient_email),
    next_run_at: row.next_run_at ? String(row.next_run_at) : null,
  };
}

async function getOutreachDetail(client: Db, tenantId: string, outreachId: string): Promise<SignalOutreachDetail> {
  const outRes = await client.query('select * from signal_outreach where id = $1 and tenant_id = $2 limit 1', [outreachId, tenantId]);
  const o = outRes.rows[0];
  if (!o) throw new DomainError('not_found', 404, 'Outreach sequence not found.');
  const stepRes = await client.query(
    'select * from signal_outreach_steps where tenant_id = $1 and outreach_id = $2 order by step_no asc',
    [tenantId, outreachId],
  );
  return {
    id: String(o.id),
    signal_event_id: o.signal_event_id ? String(o.signal_event_id) : null,
    business_name: String(o.business_name),
    recipient_name: o.recipient_name ? String(o.recipient_name) : null,
    recipient_email: String(o.recipient_email),
    mailbox_id: String(o.mailbox_id),
    status: String(o.status) as SignalOutreachStatus,
    current_step: Number(o.current_step ?? 0),
    total_steps: stepRes.rows.length,
    next_run_at: o.next_run_at ? String(o.next_run_at) : null,
    approved_at: String(o.approved_at),
    steps: stepRes.rows.map((s) => ({
      id: String(s.id),
      step_no: Number(s.step_no),
      delay_days: Number(s.delay_days ?? 0),
      subject: String(s.subject),
      body: String(s.body),
      status: String(s.status) as SignalOutreachStepStatus,
      scheduled_for: s.scheduled_for ? String(s.scheduled_for) : null,
      sent_at: s.sent_at ? String(s.sent_at) : null,
      error: s.error ? String(s.error) : null,
    })),
  };
}

async function cancelQueuedJobsForOutreach(client: Db, tenantId: string, outreachId: string, reason: string, now: string): Promise<void> {
  const jobs = await client.query(
    `select email_job_id from signal_outreach_steps
      where tenant_id = $1 and outreach_id = $2 and status = 'queued' and email_job_id is not null`,
    [tenantId, outreachId],
  );
  for (const row of jobs.rows) {
    await client.query(
      "update email_jobs set status = 'canceled', error = $3, updated_at = $4 where id = $1 and tenant_id = $2 and status = 'queued'",
      [String(row.email_job_id), tenantId, reason, now],
    );
  }
}

async function queueStep(
  client: Db,
  tenantId: string,
  outreach: OutreachRow,
  step: StepRow,
  settings: Record<string, any>,
  now: Date,
): Promise<void> {
  const nowText = now.toISOString();
  const emailNorm = normalizeEmail(outreach.recipient_email);
  if (!emailNorm || !isEmail(emailNorm)) throw new DomainError('invalid_email', 422, 'Email address is not valid.');
  const sup = await client.query(
    "select 1 from suppression_list where tenant_id = $1 and kind = 'email' and value_normalized = $2 limit 1",
    [tenantId, emailNorm],
  );
  if (sup.rows[0]) throw new DomainError('suppressed', 422, 'This email is on the suppression list.');
  const mbRes = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [outreach.mailbox_id, tenantId]);
  const mailbox = mbRes.rows[0];
  if (!mailbox || mailbox.role !== 'sender') throw new DomainError('mailbox_not_found', 404, 'Sender mailbox not found.');
  if (mailbox.paused) throw new DomainError('mailbox_paused', 409, 'This sender mailbox is paused.');

  const fromName = String(settings.from_name ?? '').trim() || String(mailbox.label ?? '').trim() || String(mailbox.email_address ?? '');
  const filled = { ...outreach };
  const subject = cleanTokens(fillTokens(step.subject, filled)).replace(/\{\s*from_name\s*\}/gi, fromName).slice(0, 200) || outreach.business_name;
  const body = cleanTokens(fillTokens(step.body, filled).replace(/\{\s*from_name\s*\}/gi, fromName));
  const jobId = uuid();
  const token = crypto.randomBytes(24).toString('hex');
  await client.query(
    `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, campaign_id, recipient_email, recipient_name, subject, body, token, created_at, updated_at)
     values ($1, $2, 'blast', 'queued', $3, null, $4, $5, $6, $7, $8, $9, $9)`,
    [jobId, tenantId, outreach.mailbox_id, emailNorm, outreach.recipient_name, subject, body, token, nowText],
  );
  await client.query(
    `update signal_outreach_steps
        set status = 'queued', email_job_id = $3, scheduled_for = $4, error = null, updated_at = $4
      where id = $1 and tenant_id = $2`,
    [step.id, tenantId, jobId, nowText],
  );
  await client.query(
    `update signal_outreach
        set current_step = $3, next_run_at = null, updated_at = $4
      where id = $1 and tenant_id = $2`,
    [outreach.id, tenantId, step.step_no, nowText],
  );
}

/**
 * Approve a sequence for one signal event. Validates CAN-SPAM setup, sender,
 * suppression, and duplicates, stores the steps, then queues step 1.
 */
export async function approveSignalOutreach(
  client: Db,
  tenantId: string,
  eventId: string,
  input: SignalOutreachInput,
  userId: string | null,
  ip?: string | null,
): Promise<SignalOutreachDetail> {
  if (!UUID_RE.test(eventId)) throw new DomainError('not_found', 404, 'Signal not found.');
  const evRes = await client.query('select * from signal_events where id = $1 and tenant_id = $2 limit 1', [eventId, tenantId]);
  const event = evRes.rows[0];
  if (!event) throw new DomainError('not_found', 404, 'Signal not found.');
  if (event.status === 'dismissed') throw new DomainError('signal_dismissed', 422, 'This signal is dismissed.');

  const emailNorm = normalizeEmail(input.recipient_email);
  if (!emailNorm || !isEmail(emailNorm)) throw new DomainError('invalid_email', 422, 'Email address is not valid.');

  const settingsRes = await client.query('select * from email_settings where tenant_id = $1 limit 1', [tenantId]);
  const settings = settingsRes.rows[0] ?? {};
  if (!String(settings.physical_address ?? '').trim()) {
    throw new DomainError('settings_required', 422, 'Add the physical postal address in Email settings before you send an outreach sequence.');
  }
  if (!UUID_RE.test(input.mailbox_id)) throw new DomainError('mailbox_not_found', 404, 'Sender mailbox not found.');
  const mbRes = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [input.mailbox_id, tenantId]);
  const mailbox = mbRes.rows[0];
  if (!mailbox || mailbox.role !== 'sender') throw new DomainError('mailbox_not_found', 404, 'Sender mailbox not found.');
  if (mailbox.paused) throw new DomainError('mailbox_paused', 409, 'This sender mailbox is paused.');

  const sup = await client.query(
    "select 1 from suppression_list where tenant_id = $1 and kind = 'email' and value_normalized = $2 limit 1",
    [tenantId, emailNorm],
  );
  if (sup.rows[0]) throw new DomainError('suppressed', 422, 'This email is on the suppression list.');

  const existing = await client.query('select id, status from signal_outreach where tenant_id = $1 and signal_event_id = $2 limit 1', [tenantId, eventId]);
  if (existing.rows[0] && existing.rows[0].status === 'active') {
    throw new DomainError('outreach_exists', 409, 'This signal already has an active outreach sequence.');
  }
  const activeEmail = await client.query(
    "select id from signal_outreach where tenant_id = $1 and lower(recipient_email) = $2 and status = 'active' limit 1",
    [tenantId, emailNorm],
  );
  if (activeEmail.rows[0]) throw new DomainError('outreach_exists', 409, 'This email already has an active outreach sequence.');
  const activeJob = await client.query(
    "select id from email_jobs where tenant_id = $1 and kind = 'blast' and recipient_email = $2 and status in ('queued', 'claimed') limit 1",
    [tenantId, emailNorm],
  );
  if (activeJob.rows[0]) throw new DomainError('already_queued', 409, 'An email to this address is already queued.');

  const now = new Date();
  const nowText = now.toISOString();
  if (existing.rows[0]) {
    // A finished, canceled, or failed sequence can be replaced with a new approved one.
    await client.query('delete from signal_outreach where id = $1 and tenant_id = $2', [String(existing.rows[0].id), tenantId]);
  }
  const outreachId = uuid();
  const recipientName = input.recipient_name?.trim() || (event.person_name ? String(event.person_name) : null) || String(event.business_name);
  await client.query(
    `insert into signal_outreach (id, tenant_id, signal_event_id, business_id, business_name, recipient_name, recipient_email,
       city, state, signal_type, mailbox_id, status, current_step, next_run_at, created_by, approved_by, approved_at, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', 0, null, $12, $12, $13, $13, $13)`,
    [
      outreachId, tenantId, eventId, event.business_id ?? null, String(event.business_name), recipientName, emailNorm,
      event.city ?? null, event.state ?? null, String(event.type), input.mailbox_id, userId, nowText,
    ],
  );
  for (let i = 0; i < input.steps.length; i += 1) {
    const step = input.steps[i];
    await client.query(
      `insert into signal_outreach_steps (id, tenant_id, outreach_id, step_no, delay_days, subject, body, status, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $8)`,
      [
        uuid(), tenantId, outreachId, i + 1,
        i === 0 ? 0 : step.delay_days,
        step.subject.trim(), step.body.trim(), nowText,
      ],
    );
  }
  const outRes = await client.query('select * from signal_outreach where id = $1 and tenant_id = $2 limit 1', [outreachId, tenantId]);
  const stepRes = await client.query(
    "select * from signal_outreach_steps where tenant_id = $1 and outreach_id = $2 and step_no = 1 limit 1",
    [tenantId, outreachId],
  );
  await queueStep(client, tenantId, outRes.rows[0] as OutreachRow, stepRes.rows[0] as StepRow, settings, now);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_outreach.approved', 'signal_outreach', $3, $4, $5)`,
    [tenantId, userId, outreachId, JSON.stringify({ signal_event_id: eventId, recipient_email: emailNorm, steps: input.steps.length, mailbox_id: input.mailbox_id }), ip ?? null],
  );
  return getOutreachDetail(client, tenantId, outreachId);
}

/** Cancel an active sequence and its queued or pending emails. */
export async function cancelSignalOutreach(
  client: Db,
  tenantId: string,
  outreachId: string,
  userId: string | null,
  ip?: string | null,
): Promise<SignalOutreachDetail> {
  if (!UUID_RE.test(outreachId)) throw new DomainError('not_found', 404, 'Outreach sequence not found.');
  const cur = await client.query('select * from signal_outreach where id = $1 and tenant_id = $2 limit 1', [outreachId, tenantId]);
  const o = cur.rows[0];
  if (!o) throw new DomainError('not_found', 404, 'Outreach sequence not found.');
  if (o.status !== 'active') return getOutreachDetail(client, tenantId, outreachId);
  const now = nowIso();
  await cancelQueuedJobsForOutreach(client, tenantId, outreachId, 'Outreach sequence canceled', now);
  await client.query(
    `update signal_outreach_steps
        set status = 'canceled', error = coalesce(error, 'Outreach sequence canceled'), updated_at = $3
      where tenant_id = $1 and outreach_id = $2 and status in ('pending', 'queued')`,
    [tenantId, outreachId, now],
  );
  await client.query(
    "update signal_outreach set status = 'canceled', next_run_at = null, updated_at = $3 where id = $1 and tenant_id = $2",
    [outreachId, tenantId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_outreach.canceled', 'signal_outreach', $3, $4, $5)`,
    [tenantId, userId, outreachId, null, ip ?? null],
  );
  return getOutreachDetail(client, tenantId, outreachId);
}

/**
 * Queue due follow-up steps. Called by the email worker claim path and safe to
 * call again. Suppressed recipients and paused/missing mailboxes stop the sequence.
 */
export async function processDueSignalOutreach(
  client: Db,
  tenantId: string,
  now: Date = new Date(),
): Promise<{ queued: number; stopped: number }> {
  const nowText = now.toISOString();
  const due = await client.query(
    `select * from signal_outreach
      where tenant_id = $1 and status = 'active' and next_run_at is not null and next_run_at <= $2
      order by next_run_at asc limit 50`,
    [tenantId, nowText],
  );
  const settingsRes = await client.query('select * from email_settings where tenant_id = $1 limit 1', [tenantId]);
  const settings = settingsRes.rows[0] ?? {};
  let queued = 0;
  let stopped = 0;
  for (const row of due.rows) {
    const outreach = row as OutreachRow;
    const nextStepRes = await client.query(
      `select * from signal_outreach_steps
        where tenant_id = $1 and outreach_id = $2 and status = 'pending' and step_no > $3
        order by step_no asc limit 1`,
      [tenantId, outreach.id, Number(outreach.current_step ?? 0)],
    );
    const step = nextStepRes.rows[0] as StepRow | undefined;
    if (!step) {
      await client.query(
        "update signal_outreach set status = 'done', next_run_at = null, updated_at = $3 where id = $1 and tenant_id = $2",
        [outreach.id, tenantId, nowText],
      );
      continue;
    }
    try {
      if (!String(settings.physical_address ?? '').trim()) {
        throw new DomainError('settings_required', 422, 'Add the physical postal address in Email settings.');
      }
      await queueStep(client, tenantId, outreach, step, settings, now);
      queued += 1;
      await client.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
         values ($1, 'system', null, 'signal_outreach.step_queued', 'signal_outreach', $2, $3, null)`,
        [tenantId, outreach.id, JSON.stringify({ step_no: step.step_no })],
      );
    } catch (e) {
      const code = e instanceof DomainError ? e.code : 'error';
      const canceledBySuppression = code === 'suppressed' || code === 'invalid_email';
      const newStatus = canceledBySuppression ? 'canceled' : 'failed';
      const errorText = e instanceof DomainError ? e.message : 'Could not queue the outreach step.';
      await client.query(
        "update signal_outreach set status = $3, next_run_at = null, updated_at = $4 where id = $1 and tenant_id = $2",
        [outreach.id, tenantId, newStatus, nowText],
      );
      await client.query(
        `update signal_outreach_steps
            set status = $3, error = coalesce(error, $4), updated_at = $5
          where tenant_id = $1 and outreach_id = $2 and status in ('pending', 'queued')`,
        [tenantId, outreach.id, canceledBySuppression ? 'canceled' : 'failed', errorText, nowText],
      );
      await client.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
         values ($1, 'system', null, 'signal_outreach.stopped', 'signal_outreach', $2, $3, null)`,
        [tenantId, outreach.id, JSON.stringify({ reason: code })],
      );
      stopped += 1;
    }
  }
  return { queued, stopped };
}

/**
 * Update a sequence when one of its email jobs is sent, failed, or canceled.
 * On "sent", the next step becomes due after its delay.
 */
export async function onSignalOutreachJobDone(
  client: Db,
  tenantId: string,
  jobId: string,
  status: 'sent' | 'failed' | 'canceled',
): Promise<void> {
  if (!UUID_RE.test(jobId)) return;
  const stepRes = await client.query(
    `select s.*, o.recipient_email, o.current_step as outreach_step
       from signal_outreach_steps s
       join signal_outreach o on o.id = s.outreach_id and o.tenant_id = s.tenant_id
      where s.tenant_id = $1 and s.email_job_id = $2 limit 1`,
    [tenantId, jobId],
  );
  const step = stepRes.rows[0];
  if (!step) return;
  if (step.status !== 'queued') return;
  const now = new Date();
  const nowText = now.toISOString();
  if (status === 'sent') {
    await client.query(
      "update signal_outreach_steps set status = 'sent', sent_at = $3, error = null, updated_at = $3 where id = $1 and tenant_id = $2",
      [String(step.id), tenantId, nowText],
    );
    const nextRes = await client.query(
      "select * from signal_outreach_steps where tenant_id = $1 and outreach_id = $2 and status = 'pending' and step_no > $3 order by step_no asc limit 1",
      [tenantId, String(step.outreach_id), Number(step.step_no)],
    );
    const next = nextRes.rows[0];
    if (next) {
      const delayMs = Math.max(0, Number(next.delay_days ?? 0)) * 86_400_000;
      const nextAt = new Date(now.getTime() + delayMs).toISOString();
      await client.query(
        "update signal_outreach set next_run_at = $3, updated_at = $4 where id = $1 and tenant_id = $2 and status = 'active'",
        [String(step.outreach_id), tenantId, nextAt, nowText],
      );
    } else {
      await client.query(
        "update signal_outreach set status = 'done', next_run_at = null, updated_at = $3 where id = $1 and tenant_id = $2 and status = 'active'",
        [String(step.outreach_id), tenantId, nowText],
      );
    }
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'system', null, 'signal_outreach.step_sent', 'signal_outreach', $2, $3, null)`,
      [tenantId, String(step.outreach_id), JSON.stringify({ step_no: Number(step.step_no) })],
    );
  } else {
    const stepStatus = status === 'canceled' ? 'canceled' : 'failed';
    const outStatus = status === 'canceled' ? 'canceled' : 'failed';
    await client.query(
      'update signal_outreach_steps set status = $3, error = coalesce(error, $4), updated_at = $5 where id = $1 and tenant_id = $2',
      [String(step.id), tenantId, stepStatus, status === 'canceled' ? 'Recipient suppressed or unsubscribed' : 'Email send failed', nowText],
    );
    await client.query(
      "update signal_outreach set status = $3, next_run_at = null, updated_at = $4 where id = $1 and tenant_id = $2 and status = 'active'",
      [String(step.outreach_id), tenantId, outStatus, nowText],
    );
    await client.query(
      `update signal_outreach_steps
          set status = $3, updated_at = $4
        where tenant_id = $1 and outreach_id = $2 and status = 'pending'`,
      [tenantId, String(step.outreach_id), stepStatus, nowText],
    );
  }
}

/** Stop active sequences when an address unsubscribes or is suppressed. */
export async function cancelSignalOutreachForEmail(
  client: Db,
  tenantId: string,
  emailNorm: string,
  reason: string,
  nowText: string = nowIso(),
): Promise<number> {
  const res = await client.query(
    "select id from signal_outreach where tenant_id = $1 and lower(recipient_email) = $2 and status = 'active'",
    [tenantId, emailNorm],
  );
  for (const row of res.rows) {
    const id = String(row.id);
    await cancelQueuedJobsForOutreach(client, tenantId, id, reason, nowText);
    await client.query(
      "update signal_outreach_steps set status = 'canceled', error = coalesce(error, $3), updated_at = $4 where tenant_id = $1 and outreach_id = $2 and status in ('pending', 'queued')",
      [tenantId, id, reason, nowText],
    );
    await client.query(
      "update signal_outreach set status = 'canceled', next_run_at = null, updated_at = $3 where id = $1 and tenant_id = $2",
      [id, tenantId, nowText],
    );
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'system', null, 'signal_outreach.canceled', 'signal_outreach', $2, $3, null)`,
      [tenantId, id, JSON.stringify({ reason })],
    );
  }
  return res.rows.length;
}
