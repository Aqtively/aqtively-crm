import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizeEmail, isEmail } from './normalize.js';
import { cancelSignalOutreachForEmail, onSignalOutreachJobDone, processDueSignalOutreach } from './signalOutreach.js';
import type {
  EmailCampaignInput,
  EmailEventInput,
  EmailMailboxInput,
  EmailMailboxUpdateInput,
  EmailSettingsInput,
  EmailWorkerCompleteInput,
  LeadEmailInput,
} from './schemas.js';

/**
 * Phase 7: self-hosted email warm-up and email blasts.
 *
 * The CRM keeps mailboxes, the warm-up ramp, campaigns, the send queue and the
 * suppression list. A small worker on your own machine does the SMTP send
 * (app/worker/email_worker.mjs); it needs EMAIL_WORKER_TOKEN and SMTP details
 * for each mailbox, which never live in the CRM database.
 *
 * Rules:
 * - Warm-up sends plain-text threads from sender mailboxes to your own seed
 *   inboxes on a ramp: day 1 = ramp_start (10), + ramp_step (1) per day, up to
 *   ramp_max (40).
 * - Email blasts do not need prior consent. They do need CAN-SPAM basics:
 *   honest subject, physical postal address, working opt-out, and a suppression
 *   list for unsubscribes, bounces and complaints. Queued mail to a suppressed
 *   address is canceled at claim time.
 *
 * Env:
 *   EMAIL_WORKER_TOKEN            shared secret for /api/email/worker/* and /api/email/events
 *   EMAIL_UNSUBSCRIBE_BASE_URL    public base URL for unsubscribe links (default https://crm.aqtively.com)
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const env = (name: string) => (process.env[name] ?? '').trim();
const uuid = () => crypto.randomUUID();

const DEFAULT_MAX_RECIPIENTS = 2000;
const DEFAULT_FOOTER = 'You receive this email because you shared your contact details with us.';

export function emailWorkerToken(): string {
  return env('EMAIL_WORKER_TOKEN');
}

export function emailWorkerAuthorized(token: unknown): boolean {
  const expected = emailWorkerToken();
  if (!expected || typeof token !== 'string' || token.length === 0) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Short, plain, conversational email pairs for warm-up between your own inboxes.
const WARMUP_TEMPLATES: { subject: string; body: string }[] = [
  { subject: 'Quick check-in', body: 'Hi,\n\nI hope your week is going well. Are you free for a short call later this week?\n\nThanks,\n{name}' },
  { subject: 'Following up', body: 'Hello,\n\nJust checking in on our last note. Let me know what time works for you.\n\nBest,\n{name}' },
  { subject: 'Coffee next week?', body: 'Hi,\n\nIt has been a while. Would you like to grab a coffee next week and catch up?\n\nTalk soon,\n{name}' },
  { subject: 'Documents', body: 'Hi,\n\nDid you get a chance to look at the details I mentioned? Happy to walk through them whenever you have a few minutes.\n\nThanks,\n{name}' },
  { subject: 'Weekend plans', body: 'Hey,\n\nAny plans for the weekend? We are thinking about a short trip if the weather stays nice.\n\nTalk soon,\n{name}' },
  { subject: 'Quick question', body: 'Hi,\n\nI had a quick question about the schedule for next month. Do you have five minutes tomorrow?\n\nThanks,\n{name}' },
  { subject: 'Checking in', body: 'Hello,\n\nWanted to see how things are going on your side. Reply when you have a moment.\n\nBest regards,\n{name}' },
  { subject: 'Lunch next week', body: 'Hi,\n\nAre you around for lunch next week? There is a new place near the office I would like to try.\n\nLet me know,\n{name}' },
];

function displayName(mailbox: PublicMailbox): string {
  return mailbox.label || mailbox.email_address.split('@')[0] || 'Team';
}

function todayStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

function rampTarget(row: Record<string, any>, now: Date): { day: number; target: number } {
  const max = Number(row.ramp_max ?? 40);
  const start = Number(row.ramp_start ?? 10);
  const step = Number(row.ramp_step ?? 1);
  if (!row.ramp_enabled || row.ramp_enabled === 0) {
    return { day: 0, target: Math.min(max, Number(row.daily_limit ?? max)) };
  }
  const started = Date.parse(String(row.warmup_started_at ?? '')) || now.getTime();
  const day = Math.max(1, Math.floor((now.getTime() - started) / 86_400_000) + 1);
  const target = Math.max(1, Math.min(max, start + step * (day - 1)));
  return { day, target };
}

export interface PublicMailbox {
  id: string;
  label: string;
  email_address: string;
  role: 'sender' | 'seed';
  provider: string;
  daily_limit: number;
  ramp_start: number;
  ramp_step: number;
  ramp_max: number;
  ramp_enabled: boolean;
  warmup_started_at: string;
  paused: boolean;
  created_at: string;
  updated_at: string;
}

function publicMailbox(row: Record<string, any>): PublicMailbox {
  return {
    id: row.id,
    label: row.label ?? '',
    email_address: row.email_address,
    role: row.role,
    provider: row.provider ?? 'smtp',
    daily_limit: Number(row.daily_limit ?? 40),
    ramp_start: Number(row.ramp_start ?? 10),
    ramp_step: Number(row.ramp_step ?? 1),
    ramp_max: Number(row.ramp_max ?? 40),
    ramp_enabled: Boolean(row.ramp_enabled),
    warmup_started_at: row.warmup_started_at,
    paused: Boolean(row.paused),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function getSettingsRow(client: Db, tenantId: string): Promise<Record<string, any>> {
  const res = await client.query('select * from email_settings where tenant_id = $1 limit 1', [tenantId]);
  if (res.rows[0]) return res.rows[0];
  await client.query('insert into email_settings (tenant_id) values ($1) on conflict (tenant_id) do nothing', [tenantId]);
  const again = await client.query('select * from email_settings where tenant_id = $1 limit 1', [tenantId]);
  return again.rows[0];
}

export interface PublicSettings {
  from_name: string | null;
  physical_address: string | null;
  reply_to: string | null;
  footer_text: string | null;
  unsubscribe_base_url: string | null;
  warmup_enabled: boolean;
  updated_at: string;
}

function publicSettings(row: Record<string, any>): PublicSettings {
  return {
    from_name: row.from_name ?? null,
    physical_address: row.physical_address ?? null,
    reply_to: row.reply_to ?? null,
    footer_text: row.footer_text ?? null,
    unsubscribe_base_url: row.unsubscribe_base_url ?? null,
    warmup_enabled: Boolean(row.warmup_enabled),
    updated_at: row.updated_at,
  };
}

export async function getEmailSettings(client: Db, tenantId: string): Promise<PublicSettings> {
  return publicSettings(await getSettingsRow(client, tenantId));
}

export async function updateEmailSettings(
  client: Db,
  tenantId: string,
  input: EmailSettingsInput,
  userId: string,
  ip?: string | null,
): Promise<PublicSettings> {
  await getSettingsRow(client, tenantId);
  const replyTo = input.reply_to?.trim() || null;
  if (replyTo && !isEmail(replyTo)) throw new DomainError('invalid_email', 422, 'Reply-to email is not valid.');
  const baseUrl = input.unsubscribe_base_url?.trim() || null;
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new DomainError('invalid_url', 422, 'Unsubscribe base URL must start with http:// or https://.');
  await client.query(
    `update email_settings
        set from_name = $2, physical_address = $3, reply_to = $4, footer_text = $5,
            unsubscribe_base_url = $6, warmup_enabled = coalesce($7, warmup_enabled),
            updated_at = $8
      where tenant_id = $1`,
    [
      tenantId, input.from_name?.trim() || null, input.physical_address?.trim() || null, replyTo,
      input.footer_text?.trim() || null, baseUrl ? baseUrl.replace(/\/+$/, '') : null,
      input.warmup_enabled === undefined ? null : input.warmup_enabled ? 1 : 0,
      new Date().toISOString(),
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'email.settings_updated', 'tenant', $3, $4, $5)`,
    [tenantId, userId, tenantId, JSON.stringify({ warmup_enabled: input.warmup_enabled ?? null, has_address: Boolean(input.physical_address) }), ip ?? null],
  );
  return getEmailSettings(client, tenantId);
}

export async function listEmailMailboxes(client: Db, tenantId: string): Promise<PublicMailbox[]> {
  const res = await client.query('select * from email_mailboxes where tenant_id = $1 order by role asc, created_at asc', [tenantId]);
  return res.rows.map(publicMailbox);
}

export async function addEmailMailbox(
  client: Db,
  tenantId: string,
  input: EmailMailboxInput,
  userId: string,
  ip?: string | null,
): Promise<PublicMailbox> {
  const email = normalizeEmail(input.email_address);
  if (!email || !isEmail(email)) throw new DomainError('invalid_email', 422, 'Email address is not valid.');
  const exists = await client.query('select id from email_mailboxes where tenant_id = $1 and lower(email_address) = $2 limit 1', [tenantId, email]);
  if (exists.rows[0]) throw new DomainError('mailbox_exists', 409, 'This mailbox is already in the list.');
  const id = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into email_mailboxes (id, tenant_id, label, email_address, role, provider, daily_limit, ramp_start, ramp_step, ramp_max, ramp_enabled, warmup_started_at, paused, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, coalesce($7, 40), coalesce($8, 10), coalesce($9, 1), coalesce($10, 40), coalesce($11, 1), $12, coalesce($13, 0), $12, $12)`,
    [
      id, tenantId, input.label?.trim() || '', email, input.role, input.provider?.trim() || 'smtp',
      input.daily_limit ?? null, input.ramp_start ?? null, input.ramp_step ?? null, input.ramp_max ?? null,
      input.ramp_enabled === undefined ? null : input.ramp_enabled ? 1 : 0, now,
      input.paused === undefined ? null : input.paused ? 1 : 0,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'email.mailbox_added', 'email_mailbox', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ email, role: input.role }), ip ?? null],
  );
  const row = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  return publicMailbox(row.rows[0]);
}

export async function updateEmailMailbox(
  client: Db,
  tenantId: string,
  mailboxId: string,
  input: EmailMailboxUpdateInput,
  userId: string,
  ip?: string | null,
): Promise<PublicMailbox> {
  if (!UUID_RE.test(mailboxId)) throw new DomainError('not_found', 404, 'Mailbox not found.');
  const curRes = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [mailboxId, tenantId]);
  const cur = curRes.rows[0];
  if (!cur) throw new DomainError('not_found', 404, 'Mailbox not found.');
  const rampStart = input.ramp_start ?? Number(cur.ramp_start);
  const rampMax = input.ramp_max ?? Number(cur.ramp_max);
  if (rampMax < rampStart) throw new DomainError('invalid_ramp', 422, 'ramp_max must be greater than or equal to ramp_start.');
  const email = input.email_address ? normalizeEmail(input.email_address) : cur.email_address;
  if (!email || !isEmail(email)) throw new DomainError('invalid_email', 422, 'Email address is not valid.');
  await client.query(
    `update email_mailboxes
        set label = coalesce($2, label), email_address = $3, role = coalesce($4, role),
            provider = coalesce($5, provider), daily_limit = coalesce($6, daily_limit),
            ramp_start = $7, ramp_step = coalesce($8, ramp_step), ramp_max = $9,
            ramp_enabled = coalesce($10, ramp_enabled), paused = coalesce($11, paused),
            updated_at = $12
      where id = $1 and tenant_id = $13`,
    [
      mailboxId, input.label?.trim() ?? null, email, input.role ?? null, input.provider?.trim() ?? null,
      input.daily_limit ?? null, rampStart, input.ramp_step ?? null, rampMax,
      input.ramp_enabled === undefined ? null : input.ramp_enabled ? 1 : 0,
      input.paused === undefined ? null : input.paused ? 1 : 0,
      new Date().toISOString(), tenantId,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'email.mailbox_updated', 'email_mailbox', $3, $4, $5)`,
    [tenantId, userId, mailboxId, JSON.stringify({ paused: input.paused ?? null, role: input.role ?? null }), ip ?? null],
  );
  const row = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [mailboxId, tenantId]);
  return publicMailbox(row.rows[0]);
}

export async function deleteEmailMailbox(client: Db, tenantId: string, mailboxId: string, userId: string, ip?: string | null) {
  if (!UUID_RE.test(mailboxId)) throw new DomainError('not_found', 404, 'Mailbox not found.');
  const cur = await client.query('select id from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [mailboxId, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Mailbox not found.');
  const jobs = await client.query("select count(*) as n from email_jobs where mailbox_id = $1 and status in ('queued', 'claimed')", [mailboxId]);
  if (Number(jobs.rows[0]?.n ?? 0) > 0) throw new DomainError('mailbox_busy', 409, 'This mailbox still has queued or active email. Cancel it or wait first.');
  await client.query('delete from email_mailboxes where id = $1 and tenant_id = $2', [mailboxId, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'email.mailbox_deleted', 'email_mailbox', $3, $4, $5)`,
    [tenantId, userId, mailboxId, null, ip ?? null],
  );
  return { ok: true };
}

function unsubscribeBase(settings: Record<string, any>): string {
  return (String(settings.unsubscribe_base_url ?? '').trim() || env('EMAIL_UNSUBSCRIBE_BASE_URL') || 'https://crm.aqtively.com').replace(/\/+$/, '');
}

/** Create warm-up jobs for today up to each sender's ramp target. */
export async function ensureWarmupJobs(client: Db, tenantId: string, now: Date = new Date()): Promise<number> {
  const settings = await getSettingsRow(client, tenantId);
  if (!settings.warmup_enabled) return 0;
  const senders = await client.query("select * from email_mailboxes where tenant_id = $1 and role = 'sender' and paused = 0", [tenantId]);
  const seeds = await client.query("select * from email_mailboxes where tenant_id = $1 and role = 'seed' and paused = 0 order by created_at asc", [tenantId]);
  if (seeds.rows.length === 0) return 0;
  const dayStart = todayStartIso(now);
  let created = 0;
  for (const sender of senders.rows) {
    const { target } = rampTarget(sender, now);
    const countRes = await client.query(
      "select count(*) as n from email_jobs where tenant_id = $1 and mailbox_id = $2 and kind = 'warmup' and status <> 'canceled' and created_at >= $3",
      [tenantId, sender.id, dayStart],
    );
    const already = Number(countRes.rows[0]?.n ?? 0);
    const need = Math.min(100, target - already);
    for (let i = 0; i < need; i += 1) {
      const seed = seeds.rows[(already + i) % seeds.rows.length];
      const tpl = WARMUP_TEMPLATES[(already + i + sender.id.charCodeAt(0)) % WARMUP_TEMPLATES.length];
      const name = displayName(publicMailbox(sender));
      const ts = now.toISOString();
      await client.query(
        `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, seed_mailbox_id, recipient_email, recipient_name, subject, body, created_at, updated_at)
         values ($1, $2, 'warmup', 'queued', $3, $4, $5, $6, $7, $8, $9, $9)`,
        [uuid(), tenantId, sender.id, seed.id, seed.email_address, seed.label || seed.email_address, tpl.subject, tpl.body.replace(/\{name\}/g, name), ts],
      );
      created += 1;
    }
  }
  return created;
}

export interface EmailJobPayload {
  id: string;
  kind: 'warmup' | 'blast' | 'alert';
  from: string;
  from_name: string;
  reply_to: string | null;
  to: string;
  to_name: string | null;
  subject: string;
  body: string;
  headers: Record<string, string>;
  campaign_id: string | null;
  attempt: number;
}

/** Worker asks for the next email to send. Generates warm-up mail for today first. */
export async function claimEmailJob(client: Db, tenantId: string, workerId: string): Promise<{ job: EmailJobPayload | null; reason?: string }> {
  const now = new Date();
  const nowIso = now.toISOString();
  await ensureWarmupJobs(client, tenantId, now);
  await processDueSignalOutreach(client, tenantId, now);
  const settings = await getSettingsRow(client, tenantId);

  for (let i = 0; i < 10; i += 1) {
    const next = await client.query(
      "select * from email_jobs where tenant_id = $1 and status = 'queued' order by created_at asc limit 1",
      [tenantId],
    );
    const job = next.rows[0];
    if (!job) return { job: null, reason: 'empty' };

    if (job.kind === 'blast') {
      const emailNorm = normalizeEmail(job.recipient_email);
      const sup = emailNorm
        ? await client.query("select 1 from suppression_list where tenant_id = $1 and kind = 'email' and value_normalized = $2 limit 1", [tenantId, emailNorm])
        : { rows: [] };
      if (!emailNorm || sup.rows[0]) {
        await client.query(
          "update email_jobs set status = 'canceled', error = 'Recipient is on the suppression list', updated_at = $2 where id = $1",
          [job.id, nowIso],
        );
        await refreshCampaign(client, tenantId, job.campaign_id);
        await onSignalOutreachJobDone(client, tenantId, String(job.id), 'canceled');
        continue;
      }
    }

    const mailboxRes = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [job.mailbox_id, tenantId]);
    const mailbox = mailboxRes.rows[0];
    if (!mailbox) {
      await client.query("update email_jobs set status = 'canceled', error = 'Sender mailbox is missing', updated_at = $2 where id = $1", [job.id, nowIso]);
      if (job.kind === 'blast') await onSignalOutreachJobDone(client, tenantId, String(job.id), 'failed');
      continue;
    }

    const claimed = await client.query(
      `update email_jobs
          set status = 'claimed', attempts = attempts + 1, claimed_by = $2, claimed_at = $3, updated_at = $3
        where id = $1 and tenant_id = $4 and status = 'queued'
        returning id`,
      [job.id, workerId, nowIso, tenantId],
    );
    if (!claimed.rows[0]) continue;

    let body = String(job.body ?? '');
    let subject = String(job.subject ?? '');
    const headers: Record<string, string> = {};
    if (job.kind === 'blast') {
      const base = unsubscribeBase(settings);
      const url = `${base}/api/email/unsubscribe/${encodeURIComponent(String(job.token ?? ''))}`;
      const footer = String(settings.footer_text ?? '').trim() || DEFAULT_FOOTER;
      const address = String(settings.physical_address ?? '').trim();
      body = `${body.trim()}\n\n--\n${footer}\n${address}\nUnsubscribe: ${url}`;
      headers['List-Unsubscribe'] = `<${url}>`;
      headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
      if (settings.reply_to) headers['Reply-To'] = String(settings.reply_to);
    }
    return {
      job: {
        id: job.id,
        kind: job.kind,
        from: mailbox.email_address,
        from_name: String(settings.from_name ?? '').trim() || mailbox.label || mailbox.email_address,
        reply_to: settings.reply_to ?? null,
        to: job.recipient_email,
        to_name: job.recipient_name ?? null,
        subject,
        body,
        headers,
        campaign_id: job.campaign_id ?? null,
        attempt: Number(job.attempts ?? 0) + 1,
      },
    };
  }
  return { job: null, reason: 'empty' };
}

async function refreshCampaign(client: Db, tenantId: string, campaignId: string | null): Promise<void> {
  if (!campaignId || !UUID_RE.test(campaignId)) return;
  const counts = await client.query(
    "select status, count(*) as n from email_jobs where campaign_id = $1 and tenant_id = $2 group by status",
    [campaignId, tenantId],
  );
  const by: Record<string, number> = {};
  for (const r of counts.rows) by[String(r.status)] = Number(r.n);
  const sent = by.sent ?? 0;
  const failed = (by.failed ?? 0) + (by.canceled ?? 0);
  const pending = (by.queued ?? 0) + (by.claimed ?? 0);
  const campRes = await client.query('select status from email_campaigns where id = $1 and tenant_id = $2 limit 1', [campaignId, tenantId]);
  const curStatus = String(campRes.rows[0]?.status ?? 'sending');
  const status = curStatus === 'canceled' ? 'canceled' : pending > 0 ? 'sending' : 'sent';
  await client.query(
    'update email_campaigns set sent = $2, failed = $3, status = $4, updated_at = $5 where id = $1 and tenant_id = $6',
    [campaignId, sent, failed, status, new Date().toISOString(), tenantId],
  );
}

export async function completeEmailJob(client: Db, tenantId: string, jobId: string, input: EmailWorkerCompleteInput) {
  if (!UUID_RE.test(jobId)) throw new DomainError('not_found', 404, 'Email job not found.');
  const res = await client.query('select id, status, campaign_id, kind from email_jobs where id = $1 and tenant_id = $2 limit 1', [jobId, tenantId]);
  const job = res.rows[0];
  if (!job) throw new DomainError('not_found', 404, 'Email job not found.');
  if (job.status === 'sent' || job.status === 'failed' || job.status === 'canceled') {
    return { job_id: jobId, status: job.status, duplicate: true };
  }
  const now = new Date().toISOString();
  const status = input.ok ? 'sent' : 'failed';
  await client.query(
    `update email_jobs
        set status = $2, sent_at = case when $2 = 'sent' then $3 else sent_at end,
            error = $4, updated_at = $3
      where id = $1 and tenant_id = $5`,
    [jobId, status, now, input.ok ? null : input.error?.trim() || 'Send failed', tenantId],
  );
  if (job.kind === 'blast') {
    await refreshCampaign(client, tenantId, job.campaign_id);
    await onSignalOutreachJobDone(client, tenantId, jobId, status === 'sent' ? 'sent' : 'failed');
  }
  return { job_id: jobId, status, duplicate: false };
}

/** Queue a blast to CRM leads with an email that is not suppressed or do-not-contact. */
export async function createEmailCampaign(
  client: Db,
  tenantId: string,
  input: EmailCampaignInput,
  userId: string,
  ip?: string | null,
) {
  const settings = await getSettingsRow(client, tenantId);
  if (!String(settings.physical_address ?? '').trim()) {
    throw new DomainError('settings_required', 422, 'Add the physical postal address in Email settings before you send a blast.');
  }
  if (!UUID_RE.test(input.mailbox_id)) throw new DomainError('mailbox_not_found', 404, 'Sender mailbox not found.');
  const mbRes = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [input.mailbox_id, tenantId]);
  const mailbox = mbRes.rows[0];
  if (!mailbox || mailbox.role !== 'sender') throw new DomainError('mailbox_not_found', 404, 'Sender mailbox not found.');
  if (mailbox.paused) throw new DomainError('mailbox_paused', 409, 'This sender mailbox is paused.');

  const emailNorm = normalizeEmail(settings.reply_to ?? null);
  if (emailNorm && !isEmail(emailNorm)) throw new DomainError('invalid_email', 422, 'Reply-to email is not valid.');

  const limit = Math.min(input.limit ?? DEFAULT_MAX_RECIPIENTS, DEFAULT_MAX_RECIPIENTS);
  const recipients = await client.query(
    `select l.id as lead_id, p.id as person_id, p.first_name, p.last_name, p.email, p.email_normalized
       from leads l join persons p on p.id = l.person_id
      where l.tenant_id = $1
        and l.deleted_at is null
        and l.do_not_contact = 0
        and p.email_normalized is not null and p.email_normalized <> ''
        and not exists (select 1 from suppression_list s
                         where s.tenant_id = l.tenant_id and s.kind = 'email' and s.value_normalized = p.email_normalized)
        and not exists (select 1 from email_jobs j
                         where j.tenant_id = l.tenant_id and j.kind = 'blast' and j.recipient_email = p.email_normalized
                           and j.status in ('queued', 'claimed'))
      order by l.score desc, l.first_seen_at asc
      limit $2`,
    [tenantId, limit],
  );
  const seen = new Set<string>();
  const list = recipients.rows.filter((r) => {
    const e = String(r.email_normalized ?? '');
    if (!e || seen.has(e)) return false;
    seen.add(e);
    return true;
  });
  if (list.length === 0) throw new DomainError('no_recipients', 422, 'No email recipients are available (empty, suppressed, or already queued).');

  const campaignId = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into email_campaigns (id, tenant_id, mailbox_id, subject, body, status, total, sent, failed, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 'sending', $6, 0, 0, $7, $8, $8)`,
    [campaignId, tenantId, input.mailbox_id, input.subject, input.body, list.length, userId, now],
  );
  const fill = (text: string, first: string, last: string, email: string) =>
    text
      .replace(/\{\{\s*first_name\s*\}\}/gi, first)
      .replace(/\{\{\s*last_name\s*\}\}/gi, last)
      .replace(/\{\{\s*email\s*\}\}/gi, email);
  for (const r of list) {
    const email = String(r.email_normalized);
    const first = String(r.first_name ?? '');
    const last = String(r.last_name ?? '');
    const token = crypto.randomBytes(24).toString('hex');
    await client.query(
      `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, campaign_id, recipient_email, recipient_name, subject, body, token, created_at, updated_at, lead_id, person_id)
       values ($1, $2, 'blast', 'queued', $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $12)`,
      [
        uuid(), tenantId, input.mailbox_id, campaignId, email, `${first} ${last}`.trim() || null,
        fill(input.subject, first, last, email), fill(input.body, first, last, email), token, now,
        r.lead_id, r.person_id,
      ],
    );
  }
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'email.campaign_queued', 'email_campaign', $3, $4, $5)`,
    [tenantId, userId, campaignId, JSON.stringify({ recipients: list.length, mailbox_id: input.mailbox_id }), ip ?? null],
  );
  return { campaign_id: campaignId, recipients: list.length, status: 'sending' };
}

/** Queue one email to one lead from the lead record. Uses the same worker queue as a blast. */
export async function sendLeadEmail(
  client: Db,
  tenantId: string,
  leadId: string,
  input: LeadEmailInput,
  userId: string,
  ip?: string | null,
) {
  if (!UUID_RE.test(leadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const settings = await getSettingsRow(client, tenantId);
  if (!String(settings.physical_address ?? '').trim()) {
    throw new DomainError('settings_required', 422, 'Add the physical postal address in Email settings before you send an email.');
  }
  if (!UUID_RE.test(input.mailbox_id)) throw new DomainError('mailbox_not_found', 404, 'Sender mailbox not found.');
  const mbRes = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [input.mailbox_id, tenantId]);
  const mailbox = mbRes.rows[0];
  if (!mailbox || mailbox.role !== 'sender') throw new DomainError('mailbox_not_found', 404, 'Sender mailbox not found.');
  if (mailbox.paused) throw new DomainError('mailbox_paused', 409, 'This sender mailbox is paused.');
  const replyNorm = normalizeEmail(settings.reply_to ?? null);
  if (replyNorm && !isEmail(replyNorm)) throw new DomainError('invalid_email', 422, 'Reply-to email is not valid.');

  const leadRes = await client.query(
    `select l.id, l.person_id, p.first_name, p.last_name, p.email, p.email_normalized
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId],
  );
  const lead = leadRes.rows[0];
  if (!lead) throw new DomainError('not_found', 404, 'Lead not found.');

  const identRes = await client.query(
    "select value_normalized from person_identities where person_id = $1 and tenant_id = $2 and kind = 'email'",
    [lead.person_id, tenantId],
  );
  const allowed = new Set<string>();
  if (lead.email_normalized) allowed.add(String(lead.email_normalized).toLowerCase());
  for (const r of identRes.rows) allowed.add(String(r.value_normalized).toLowerCase());

  let email: string | null;
  if (input.to !== undefined && input.to !== null && String(input.to).trim()) {
    const norm = normalizeEmail(input.to);
    if (!norm || !isEmail(input.to)) throw new DomainError('invalid_email', 422, 'Email is not valid.');
    if (!allowed.has(norm)) throw new DomainError('email_not_on_lead', 422, 'Choose an email that belongs to this contact.');
    email = norm;
  } else {
    email = lead.email_normalized ? String(lead.email_normalized) : null;
  }
  if (!email) throw new DomainError('no_email', 422, 'This contact has no email address.');

  const sup = await client.query(
    "select 1 from suppression_list where tenant_id = $1 and kind = 'email' and value_normalized = $2 limit 1",
    [tenantId, email],
  );
  if (sup.rows[0]) throw new DomainError('suppressed', 422, 'This email is on the suppression list.');
  const active = await client.query(
    "select id from email_jobs where tenant_id = $1 and kind = 'blast' and recipient_email = $2 and status in ('queued', 'claimed') limit 1",
    [tenantId, email],
  );
  if (active.rows[0]) throw new DomainError('already_queued', 409, 'An email to this address is already queued.');

  const first = String(lead.first_name ?? '');
  const last = String(lead.last_name ?? '');
  const fill = (text: string) =>
    text
      .replace(/\{\{\s*first_name\s*\}\}/gi, first)
      .replace(/\{\{\s*last_name\s*\}\}/gi, last)
      .replace(/\{\{\s*email\s*\}\}/gi, email ?? '');
  const campaignId = uuid();
  const jobId = uuid();
  const token = crypto.randomBytes(24).toString('hex');
  const now = new Date().toISOString();
  await client.query(
    `insert into email_campaigns (id, tenant_id, mailbox_id, subject, body, status, total, sent, failed, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 'sending', 1, 0, 0, $6, $7, $7)`,
    [campaignId, tenantId, input.mailbox_id, input.subject, input.body, userId, now],
  );
  await client.query(
    `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, campaign_id, recipient_email, recipient_name, subject, body, token, created_at, updated_at, lead_id, person_id)
     values ($1, $2, 'blast', 'queued', $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $12)`,
    [
      jobId, tenantId, input.mailbox_id, campaignId, email, `${first} ${last}`.trim() || null,
      fill(input.subject), fill(input.body), token, now, leadId, lead.person_id,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'email.lead_queued', 'lead', $3, $4, $5)`,
    [tenantId, userId, leadId, JSON.stringify({ job_id: jobId, campaign_id: campaignId, mailbox_id: input.mailbox_id }), ip ?? null],
  );
  return { job_id: jobId, campaign_id: campaignId, status: 'queued', recipient_email: email };
}

export async function listEmailCampaigns(client: Db, tenantId: string) {
  const res = await client.query(
    `select c.id, c.subject, c.status, c.total, c.sent, c.failed, c.created_at,
            m.email_address as from_email, u.full_name as created_by_name
       from email_campaigns c
       left join email_mailboxes m on m.id = c.mailbox_id
       left join users u on u.id = c.created_by
      where c.tenant_id = $1
      order by c.created_at desc
      limit 50`,
    [tenantId],
  );
  return res.rows;
}

export async function cancelEmailCampaign(client: Db, tenantId: string, campaignId: string, userId: string, ip?: string | null) {
  if (!UUID_RE.test(campaignId)) throw new DomainError('not_found', 404, 'Campaign not found.');
  const cur = await client.query('select id, status from email_campaigns where id = $1 and tenant_id = $2 limit 1', [campaignId, tenantId]);
  const camp = cur.rows[0];
  if (!camp) throw new DomainError('not_found', 404, 'Campaign not found.');
  const now = new Date().toISOString();
  await client.query(
    "update email_jobs set status = 'canceled', error = 'Campaign canceled', updated_at = $2 where campaign_id = $1 and tenant_id = $3 and status = 'queued'",
    [campaignId, now, tenantId],
  );
  await client.query("update email_campaigns set status = 'canceled', updated_at = $2 where id = $1 and tenant_id = $3", [campaignId, now, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'email.campaign_canceled', 'email_campaign', $3, $4, $5)`,
    [tenantId, userId, campaignId, null, ip ?? null],
  );
  return { campaign_id: campaignId, status: 'canceled' };
}

export async function getEmailOverview(client: Db, tenantId: string, now: Date = new Date()) {
  const settings = await getSettingsRow(client, tenantId);
  const mailboxes = await listEmailMailboxes(client, tenantId);
  const dayStart = todayStartIso(now);
  const progress = [];
  for (const mb of mailboxes) {
    const rowRes = await client.query('select * from email_mailboxes where id = $1 and tenant_id = $2 limit 1', [mb.id, tenantId]);
    const plan = rampTarget(rowRes.rows[0] ?? {}, now);
    const sentToday = await client.query(
      "select count(*) as n from email_jobs where tenant_id = $1 and mailbox_id = $2 and kind = 'warmup' and status = 'sent' and created_at >= $3",
      [tenantId, mb.id, dayStart],
    );
    const queuedToday = await client.query(
      "select count(*) as n from email_jobs where tenant_id = $1 and mailbox_id = $2 and kind = 'warmup' and status in ('queued', 'claimed') and created_at >= $3",
      [tenantId, mb.id, dayStart],
    );
    progress.push({
      mailbox_id: mb.id,
      email_address: mb.email_address,
      label: mb.label,
      role: mb.role,
      paused: mb.paused,
      day: plan.day,
      target_today: plan.target,
      sent_today: Number(sentToday.rows[0]?.n ?? 0),
      queued_today: Number(queuedToday.rows[0]?.n ?? 0),
    });
  }
  const countsRes = await client.query("select kind, status, count(*) as n from email_jobs where tenant_id = $1 group by kind, status", [tenantId]);
  const counts: Record<string, Record<string, number>> = { warmup: {}, blast: {} };
  for (const r of countsRes.rows) {
    counts[String(r.kind)] = counts[String(r.kind)] ?? {};
    counts[String(r.kind)][String(r.status)] = Number(r.n);
  }
  const recent = await client.query(
    `select j.id, j.kind, j.status, j.recipient_email, j.subject, j.created_at, j.sent_at, j.error, m.email_address as from_email
       from email_jobs j left join email_mailboxes m on m.id = j.mailbox_id
      where j.tenant_id = $1 order by j.created_at desc limit 30`,
    [tenantId],
  );
  const suppressedRes = await client.query("select count(*) as n from suppression_list where tenant_id = $1 and kind = 'email'", [tenantId]);
  return {
    configured: Boolean(emailWorkerToken()),
    settings: publicSettings(settings),
    mailboxes,
    progress,
    counts,
    recent: recent.rows,
    email_suppressed: Number(suppressedRes.rows[0]?.n ?? 0),
    campaigns: await listEmailCampaigns(client, tenantId),
    worker: { claim_path: '/api/email/worker/claim', complete_path: '/api/email/worker/jobs/:id/complete' },
    env: { worker: 'EMAIL_WORKER_TOKEN' },
  };
}

/** Unsubscribe (link click or List-Unsubscribe one-click POST). Returns the email or null. */
export async function unsubscribeByToken(client: Db, tenantId: string, token: string): Promise<string | null> {
  const clean = (token ?? '').trim();
  if (!/^[0-9a-f]{48}$/i.test(clean)) return null;
  const found = await client.query(
    "select id, recipient_email from email_jobs where token = $1 and tenant_id = $2 and kind = 'blast' limit 1",
    [clean, tenantId],
  );
  const job = found.rows[0];
  if (!job) return null;
  const emailNorm = normalizeEmail(job.recipient_email);
  if (!emailNorm) return null;
  const now = new Date().toISOString();
  await client.query(
    `insert into suppression_list (id, tenant_id, kind, value_normalized, reason)
     values ($1, $2, 'email', $3, 'unsubscribe')
     on conflict (tenant_id, kind, value_normalized) do nothing`,
    [uuid(), tenantId, emailNorm],
  );
  await client.query(
    "update email_jobs set status = 'canceled', error = 'Recipient unsubscribed', updated_at = $2 where tenant_id = $1 and kind = 'blast' and recipient_email = $3 and status = 'queued'",
    [tenantId, now, emailNorm],
  );
  await cancelSignalOutreachForEmail(client, tenantId, emailNorm, 'Recipient unsubscribed', now);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
     values ($1, 'system', 'email.unsubscribed', 'email', $2, $3, null)`,
    [tenantId, job.id, JSON.stringify({ email: emailNorm, token: clean.slice(0, 8) + '…' })],
  );
  return emailNorm;
}

/** Bounce, complaint or manual unsubscribe event from the worker or an ESP webhook. */
export async function recordEmailEvent(client: Db, tenantId: string, input: EmailEventInput) {
  const emailNorm = normalizeEmail(input.email);
  if (!emailNorm || !isEmail(emailNorm)) throw new DomainError('invalid_email', 422, 'Email is not valid.');
  const now = new Date().toISOString();
  if (input.type === 'reply') {
    // A reply stops active sequences and queued email, but it is not an opt-out.
    const canceled = await client.query(
      "update email_jobs set status = 'canceled', error = 'Recipient replied', updated_at = $3 where tenant_id = $1 and kind = 'blast' and recipient_email = $2 and status = 'queued'",
      [tenantId, emailNorm, now],
    );
    const stopped = await cancelSignalOutreachForEmail(client, tenantId, emailNorm, 'Recipient replied', now);
    await client.query(
      `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
       values ($1, 'system', 'email.reply', 'email', $2, $3, null)`,
      [tenantId, emailNorm, JSON.stringify({ detail: input.detail ?? null, canceled: canceled.rowCount ?? 0, sequences_stopped: stopped })],
    );
    return { ok: true, email: emailNorm, reason: 'reply' };
  }
  const reason = input.type === 'bounce' ? 'bounce' : input.type === 'complaint' ? 'complaint' : 'unsubscribe';
  await client.query(
    `insert into suppression_list (id, tenant_id, kind, value_normalized, reason)
     values ($1, $2, 'email', $3, $4)
     on conflict (tenant_id, kind, value_normalized) do nothing`,
    [uuid(), tenantId, emailNorm, reason],
  );
  const canceled = await client.query(
    "update email_jobs set status = 'canceled', error = $3, updated_at = $4 where tenant_id = $1 and kind = 'blast' and recipient_email = $2 and status = 'queued'",
    [tenantId, emailNorm, `Suppressed: ${reason}`, now],
  );
  await cancelSignalOutreachForEmail(client, tenantId, emailNorm, `Suppressed: ${reason}`, now);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
     values ($1, 'system', $2, 'email', $3, $4, null)`,
    [tenantId, `email.${reason}`, emailNorm, JSON.stringify({ type: input.type, detail: input.detail ?? null, canceled: canceled.rowCount ?? 0 })],
  );
  return { ok: true, email: emailNorm, reason };
}
