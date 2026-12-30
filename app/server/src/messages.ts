import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { MessageCampaignInput, MessageWorkerCompleteInput } from './schemas.js';

/**
 * Phase 8: texts (SMS) and voice drops.
 *
 * The CRM keeps campaigns and the send queue. A small worker on your own machine
 * (app/worker/message_worker.mjs) sends each job through your provider (Twilio by
 * default). Provider keys stay in the worker environment, never in the CRM database.
 *
 * Rules:
 * - A text needs a granted SMS consent on the person, a phone number, and no DNC flag.
 * - A voice drop (an automated call that reads the message) needs a granted call
 *   consent, a phone number, and no DNC flag.
 * - Both skip leads marked do_not_contact, suppressed phone numbers, and (voice drop)
 *   leads in a closed stage. The rules are checked when queued and again at claim time,
 *   so a consent revoked after queueing stops the message.
 *
 * Env:
 *   MESSAGE_WORKER_TOKEN   shared secret for /api/messages/worker/*
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const env = (name: string) => (process.env[name] ?? '').trim();
const uuid = () => crypto.randomUUID();

const MAX_RECIPIENTS = 500;
const MAX_SMS_LENGTH = 1600;
const MAX_VOICE_LENGTH = 1000;
const MAX_ATTEMPTS = 3;
const CLAIM_TIMEOUT_MS = 10 * 60_000;
const CLOSED_STAGES = new Set(['lost', 'paid', 'application_submitted', 'underwriting', 'approved', 'issued']);

export function messageWorkerToken(): string {
  return env('MESSAGE_WORKER_TOKEN');
}

export function messageWorkerAuthorized(token: unknown): boolean {
  const expected = messageWorkerToken();
  if (!expected || typeof token !== 'string' || token.length === 0) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface MessageLead {
  lead_id: string;
  person_id: string;
  name: string;
  phone_e164: string;
}

interface MessageLeadState {
  ok: boolean;
  reason?: string;
  lead?: MessageLead;
}

async function messageLeadState(client: Db, tenantId: string, leadId: string, channel: 'sms' | 'voice_drop'): Promise<MessageLeadState> {
  if (!UUID_RE.test(leadId)) return { ok: false, reason: 'not_found' };
  const consentChannel = channel === 'sms' ? 'sms' : 'call';
  const res = await client.query(
    `select l.id as lead_id, l.person_id, l.status as lead_status, l.do_not_contact, p.dnc,
            p.first_name, p.last_name, p.phone_e164,
            exists (select 1 from person_contact_permissions pcp
                     where pcp.tenant_id = l.tenant_id and pcp.person_id = p.id
                       and pcp.channel = $3 and pcp.status = 'granted') as has_consent,
            exists (select 1 from suppression_list s
                     where s.tenant_id = l.tenant_id and s.kind = 'phone' and s.value_normalized = p.phone_e164) as suppressed
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId, consentChannel],
  );
  const row = res.rows[0];
  if (!row) return { ok: false, reason: 'not_found' };
  const lead: MessageLead = {
    lead_id: row.lead_id as string,
    person_id: row.person_id as string,
    name: `${row.first_name ?? ''} ${row.last_name ?? ''}`.trim(),
    phone_e164: (row.phone_e164 as string | null) ?? '',
  };
  if (row.do_not_contact) return { ok: false, reason: 'do_not_contact', lead };
  if (row.dnc) return { ok: false, reason: 'dnc', lead };
  if (!lead.phone_e164) return { ok: false, reason: 'no_phone', lead };
  if (row.suppressed) return { ok: false, reason: 'suppressed', lead };
  if (!row.has_consent) return { ok: false, reason: 'no_consent', lead };
  if (channel === 'voice_drop' && CLOSED_STAGES.has(String(row.lead_status))) return { ok: false, reason: 'closed', lead };
  return { ok: true, lead };
}

export async function getMessageStatus(client: Db, tenantId: string) {
  const countsRes = await client.query('select status, count(*) as n from message_jobs where tenant_id = $1 group by status', [tenantId]);
  const counts: Record<string, number> = { queued: 0, claimed: 0, sent: 0, failed: 0, canceled: 0 };
  for (const r of countsRes.rows) counts[String(r.status)] = Number(r.n);
  const campaigns = await client.query(
    `select c.id, c.channel, c.body, c.status, c.created_at,
            (select count(*) from message_jobs j where j.campaign_id = c.id) as total,
            (select count(*) from message_jobs j where j.campaign_id = c.id and j.status in ('queued', 'claimed')) as pending
       from message_campaigns c
      where c.tenant_id = $1
      order by c.created_at desc
      limit 10`,
    [tenantId],
  );
  return {
    configured: Boolean(messageWorkerToken()),
    counts,
    campaigns: campaigns.rows.map((r) => ({
      id: r.id,
      channel: r.channel,
      body: r.body,
      status: r.status,
      created_at: r.created_at,
      total: Number(r.total),
      pending: Number(r.pending),
    })),
    worker: { claim_path: '/api/messages/worker/claim', complete_path: '/api/messages/worker/jobs/:id/complete' },
    env: { worker: 'MESSAGE_WORKER_TOKEN' },
  };
}

export interface MessageQueueResult {
  campaign_id: string | null;
  queued: { job_id: string; lead_id: string }[];
  skipped: { lead_id: string; reason: string }[];
}

/** Queue one text or voice drop to one or more leads. Used for a single lead and for bulk. */
export async function createMessageCampaign(
  client: Db,
  tenantId: string,
  input: MessageCampaignInput,
  userId: string,
  ip?: string | null,
): Promise<MessageQueueResult> {
  const body = input.body.trim();
  const maxLength = input.channel === 'sms' ? MAX_SMS_LENGTH : MAX_VOICE_LENGTH;
  if (body.length > maxLength) throw new DomainError('body_too_long', 422, 'The message is too long.');
  const targets = Array.from(new Set(input.lead_ids)).slice(0, MAX_RECIPIENTS);

  const queued: { job_id: string; lead_id: string }[] = [];
  const skipped: { lead_id: string; reason: string }[] = [];
  const now = new Date().toISOString();
  let campaignId: string | null = null;

  for (const leadId of targets) {
    const state = await messageLeadState(client, tenantId, leadId, input.channel);
    if (!state.ok || !state.lead) {
      skipped.push({ lead_id: leadId, reason: state.reason ?? 'not_eligible' });
      continue;
    }
    const active = await client.query(
      "select id from message_jobs where tenant_id = $1 and lead_id = $2 and channel = $3 and status in ('queued', 'claimed') limit 1",
      [tenantId, leadId, input.channel],
    );
    if (active.rows[0]) {
      skipped.push({ lead_id: leadId, reason: 'already_queued' });
      continue;
    }
    if (!campaignId) {
      campaignId = uuid();
      await client.query(
        `insert into message_campaigns (id, tenant_id, channel, body, status, created_by, created_at, updated_at)
         values ($1, $2, $3, $4, 'queued', $5, $6, $6)`,
        [campaignId, tenantId, input.channel, body, userId, now],
      );
    }
    const jobId = uuid();
    await client.query(
      `insert into message_jobs (id, tenant_id, campaign_id, lead_id, person_id, channel, to_phone, body, status, created_by, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'queued', $9, $10, $10)`,
      [jobId, tenantId, campaignId, state.lead.lead_id, state.lead.person_id, input.channel, state.lead.phone_e164, body, userId, now],
    );
    queued.push({ job_id: jobId, lead_id: state.lead.lead_id });
  }

  if (campaignId && queued.length > 0) {
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'user', $2, 'messages.queued', 'message_campaign', $3, $4, $5)`,
      [tenantId, userId, campaignId, JSON.stringify({ channel: input.channel, queued: queued.length, skipped: skipped.length }), ip ?? null],
    );
  }
  return { campaign_id: campaignId, queued, skipped };
}

export interface MessageClaimResult {
  job: {
    id: string;
    campaign_id: string | null;
    lead_id: string;
    channel: 'sms' | 'voice_drop';
    to_phone: string;
    body: string;
    lead_name: string;
    attempt: number;
  } | null;
  reason?: string;
}

/** Worker asks for the next queued text or voice drop. Re-checks consent and DNC at claim time. */
export async function claimMessageJob(client: Db, tenantId: string, workerId: string): Promise<MessageClaimResult> {
  const now = new Date();
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - CLAIM_TIMEOUT_MS).toISOString();
  // A claimed job with no result after the timeout goes back to the queue (or fails after max attempts).
  await client.query(
    `update message_jobs
        set status = case when attempts >= $3 then 'failed' else 'queued' end,
            error = case when attempts >= $3 then 'Worker did not report a result' else error end,
            claimed_by = null, claimed_at = null, updated_at = $4
      where tenant_id = $1 and status = 'claimed' and claimed_at is not null and claimed_at < $2`,
    [tenantId, cutoff, MAX_ATTEMPTS, nowIso],
  );

  for (let i = 0; i < 10; i += 1) {
    const next = await client.query(
      `select id, campaign_id, lead_id, channel, to_phone, body
         from message_jobs
        where tenant_id = $1 and status = 'queued'
        order by created_at asc limit 1`,
      [tenantId],
    );
    const candidate = next.rows[0];
    if (!candidate) return { job: null, reason: 'empty' };
    const channel = candidate.channel as 'sms' | 'voice_drop';

    const state = await messageLeadState(client, tenantId, String(candidate.lead_id), channel);
    if (!state.ok || !state.lead) {
      await client.query(
        "update message_jobs set status = 'canceled', error = $2, updated_at = $3 where id = $1 and tenant_id = $4",
        [candidate.id, `Not eligible: ${state.reason ?? 'not_eligible'}`, nowIso, tenantId],
      );
      continue;
    }

    const updated = await client.query(
      `update message_jobs
          set status = 'claimed', attempts = attempts + 1, claimed_by = $2, claimed_at = $3, error = null, updated_at = $3
        where id = $1 and tenant_id = $4 and status = 'queued'
        returning id, attempts`,
      [candidate.id, workerId, nowIso, tenantId],
    );
    const row = updated.rows[0];
    if (!row) continue;
    await client.query(
      `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
       values ($1, 'system', 'messages.job_claimed', 'message_job', $2, $3, null)`,
      [tenantId, candidate.id, JSON.stringify({ worker: workerId, channel, lead_id: candidate.lead_id, attempt: Number(row.attempts) })],
    );
    return {
      job: {
        id: candidate.id,
        campaign_id: candidate.campaign_id ?? null,
        lead_id: candidate.lead_id,
        channel,
        to_phone: state.lead.phone_e164,
        body: candidate.body,
        lead_name: state.lead.name,
        attempt: Number(row.attempts),
      },
    };
  }
  return { job: null, reason: 'empty' };
}

async function refreshCampaignStatus(client: Db, tenantId: string, campaignId: string | null) {
  if (!campaignId) return;
  const open = await client.query(
    "select count(*) as n from message_jobs where tenant_id = $1 and campaign_id = $2 and status in ('queued', 'claimed')",
    [tenantId, campaignId],
  );
  if (Number(open.rows[0]?.n ?? 0) === 0) {
    await client.query(
      "update message_campaigns set status = 'done', updated_at = $3 where id = $1 and tenant_id = $2 and status <> 'canceled'",
      [campaignId, tenantId, new Date().toISOString()],
    );
  }
}

/** Worker reports the result of a claimed job. Safe to repeat for the same job. */
export async function completeMessageJob(client: Db, tenantId: string, jobId: string, input: MessageWorkerCompleteInput) {
  if (!UUID_RE.test(jobId)) throw new DomainError('not_found', 404, 'Job not found.');
  const res = await client.query(
    'select id, campaign_id, lead_id, person_id, channel, body, status, attempts from message_jobs where id = $1 and tenant_id = $2 limit 1',
    [jobId, tenantId],
  );
  const job = res.rows[0];
  if (!job) throw new DomainError('not_found', 404, 'Job not found.');
  if (job.status === 'sent' || job.status === 'failed' || job.status === 'canceled') {
    return { job_id: jobId, status: job.status as string, duplicate: true };
  }
  const now = new Date().toISOString();
  const status = input.ok ? 'sent' : 'failed';
  const error = input.ok ? null : input.error?.trim() || 'Send failed';
  await client.query(
    `update message_jobs
        set status = $2, error = $3, provider_id = $4, sent_at = case when $2 = 'sent' then $5 else sent_at end, updated_at = $5
      where id = $1 and tenant_id = $6`,
    [jobId, status, error, input.provider_id?.trim() || null, now, tenantId],
  );

  const channel = job.channel as 'sms' | 'voice_drop';
  const activityType = channel === 'sms' ? 'sms' : 'call';
  const label = channel === 'sms' ? 'Text' : 'Voice drop';
  const body = input.ok ? `${label} sent: ${job.body}` : `${label} failed: ${error}`;
  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [uuid(), tenantId, job.lead_id, job.person_id, activityType, body, JSON.stringify({ channel, job_id: jobId, status }), now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
     values ($1, 'system', 'messages.job_completed', 'message_job', $2, $3, null)`,
    [tenantId, jobId, JSON.stringify({ status, channel, lead_id: job.lead_id })],
  );
  await refreshCampaignStatus(client, tenantId, (job.campaign_id as string | null) ?? null);
  return { job_id: jobId, status, duplicate: false };
}
