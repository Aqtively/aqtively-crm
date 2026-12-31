import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { DialerCompleteInput, DialerPauseInput, DialerQueueInput } from './schemas.js';

/**
 * Phase 5: outbound AI dialer queue.
 *
 * The CRM never places a call. It keeps a queue of leads that are safe to call,
 * hands at most VOICE_MAX_CONCURRENT jobs at a time to the phone agent, and
 * records the result. The agent uses the shared VOICE_WEBHOOK_TOKEN.
 *
 *   VOICE_MAX_CONCURRENT         lines in use at the same time (default 6, max 12)
 *   VOICE_MAX_ATTEMPTS           tries per lead (default 3)
 *   VOICE_CALLING_HOURS          local time window, default "08:00-21:00"
 *   VOICE_TIMEZONE               defaults to CALCOM_TIMEZONE, then America/New_York
 *   VOICE_CLAIM_TIMEOUT_MINUTES  a claimed job with no result returns to the queue (default 10)
 *
 * Consent and Do Not Call: a lead is eligible only when the person has a granted
 * call consent (person_contact_permissions), is not do_not_contact, is not on the
 * suppression_list, has a phone number, and the lead is not in a closed stage.
 * Every claim re-checks these rules, so a consent revoked after queueing stops the call.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const env = (name: string) => (process.env[name] ?? '').trim();
const uuid = () => crypto.randomUUID();

const DEFAULT_MAX_CONCURRENT = 6;
const HARD_MAX_CONCURRENT = 12;
const DEFAULT_MAX_ATTEMPTS = 3;
const HARD_MAX_ATTEMPTS = 10;
const DEFAULT_HOURS = { start: 8 * 60, end: 21 * 60 };
const CLOSED_STAGES = new Set(['lost', 'paid', 'application_submitted', 'underwriting', 'approved', 'issued']);
const CLOSED_STAGES_SQL = "'lost', 'paid', 'application_submitted', 'underwriting', 'approved', 'issued'";

export interface DialerConfig {
  configured: boolean;
  maxConcurrent: number;
  maxAttempts: number;
  hoursStart: number;
  hoursEnd: number;
  timezone: string;
  claimTimeoutMs: number;
}

function parseHours(raw: string): { start: number; end: number } {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(raw);
  if (!m) return DEFAULT_HOURS;
  const sh = Number(m[1]);
  const sm = Number(m[2]);
  const eh = Number(m[3]);
  const em = Number(m[4]);
  if (sh > 23 || eh > 23 || sm > 59 || em > 59) return DEFAULT_HOURS;
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (end <= start) return DEFAULT_HOURS;
  return { start, end };
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function dialerConfig(): DialerConfig {
  const rawConcurrent = Number(env('VOICE_MAX_CONCURRENT') || DEFAULT_MAX_CONCURRENT);
  const maxConcurrent =
    Number.isFinite(rawConcurrent) && rawConcurrent >= 1
      ? Math.min(HARD_MAX_CONCURRENT, Math.round(rawConcurrent))
      : DEFAULT_MAX_CONCURRENT;
  const rawAttempts = Number(env('VOICE_MAX_ATTEMPTS') || DEFAULT_MAX_ATTEMPTS);
  const maxAttempts =
    Number.isFinite(rawAttempts) && rawAttempts >= 1
      ? Math.min(HARD_MAX_ATTEMPTS, Math.round(rawAttempts))
      : DEFAULT_MAX_ATTEMPTS;
  const rawTimeout = Number(env('VOICE_CLAIM_TIMEOUT_MINUTES') || 10);
  const timeoutMinutes = Number.isFinite(rawTimeout) && rawTimeout >= 1 ? Math.min(120, Math.round(rawTimeout)) : 10;
  const hours = parseHours(env('VOICE_CALLING_HOURS') || '08:00-21:00');
  const timezone = env('VOICE_TIMEZONE') || env('CALCOM_TIMEZONE') || 'America/New_York';
  return {
    configured: Boolean(env('VOICE_WEBHOOK_TOKEN')),
    maxConcurrent,
    maxAttempts,
    hoursStart: hours.start,
    hoursEnd: hours.end,
    timezone,
    claimTimeoutMs: timeoutMinutes * 60_000,
  };
}

function localMinutes(now: Date, timezone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
  } catch {
    // Unknown timezone name: fall back to UTC below.
  }
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

export function callingHoursOpen(cfg: DialerConfig, now: Date = new Date()): boolean {
  const mins = localMinutes(now, cfg.timezone);
  return mins >= cfg.hoursStart && mins <= cfg.hoursEnd;
}

interface LeadState {
  ok: boolean;
  reason?: string;
  row?: {
    lead_id: string;
    person_id: string;
    lead_status: string;
    first_name: string;
    last_name: string;
    email: string | null;
    phone_e164: string | null;
  };
}

async function leadState(client: Db, tenantId: string, leadId: string): Promise<LeadState> {
  if (!UUID_RE.test(leadId)) return { ok: false, reason: 'not_found' };
  const res = await client.query(
    `select l.id as lead_id, l.person_id, l.status as lead_status, l.do_not_contact, p.dnc,
            p.first_name, p.last_name, p.email, p.phone_e164,
            exists (select 1 from person_contact_permissions pcp
                     where pcp.tenant_id = l.tenant_id and pcp.person_id = p.id
                       and pcp.channel = 'call' and pcp.status = 'granted') as has_consent,
            exists (select 1 from suppression_list s
                     where s.tenant_id = l.tenant_id and s.kind = 'phone' and s.value_normalized = p.phone_e164) as suppressed
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId],
  );
  const row = res.rows[0];
  if (!row) return { ok: false, reason: 'not_found' };
  const info = {
    lead_id: row.lead_id as string,
    person_id: row.person_id as string,
    lead_status: row.lead_status as string,
    first_name: row.first_name as string,
    last_name: row.last_name as string,
    email: (row.email as string | null) ?? null,
    phone_e164: (row.phone_e164 as string | null) ?? null,
  };
  if (row.do_not_contact) return { ok: false, reason: 'do_not_contact', row: info };
  if (row.dnc) return { ok: false, reason: 'dnc', row: info };
  if (!info.phone_e164) return { ok: false, reason: 'no_phone', row: info };
  if (row.suppressed) return { ok: false, reason: 'suppressed', row: info };
  if (!row.has_consent) return { ok: false, reason: 'no_consent', row: info };
  if (CLOSED_STAGES.has(info.lead_status)) return { ok: false, reason: 'closed', row: info };
  return { ok: true, row: info };
}

async function controlPaused(client: Db, tenantId: string): Promise<boolean> {
  const res = await client.query('select paused from dialer_control where tenant_id = $1 limit 1', [tenantId]);
  if (!res.rows[0]) return true; // Off until the owner turns it on.
  return Boolean(res.rows[0].paused);
}

async function activeCount(client: Db, tenantId: string): Promise<number> {
  const res = await client.query("select count(*) as n from dialer_jobs where tenant_id = $1 and status = 'claimed'", [tenantId]);
  return Number(res.rows[0]?.n ?? 0);
}

export async function dialerStatus(client: Db, tenantId: string) {
  const cfg = dialerConfig();
  const paused = await controlPaused(client, tenantId);
  const countsRes = await client.query('select status, count(*) as n from dialer_jobs where tenant_id = $1 group by status', [tenantId]);
  const counts: Record<string, number> = { queued: 0, claimed: 0, done: 0, failed: 0, canceled: 0 };
  for (const r of countsRes.rows) counts[String(r.status)] = Number(r.n);
  const claims = await client.query(
    `select j.id, j.lead_id, j.claimed_by, j.claimed_at, p.first_name, p.last_name, j.phone_e164
       from dialer_jobs j join persons p on p.id = j.person_id
      where j.tenant_id = $1 and j.status = 'claimed'
      order by j.claimed_at asc limit 20`,
    [tenantId],
  );
  return {
    configured: cfg.configured,
    paused,
    max_concurrent: cfg.maxConcurrent,
    max_attempts: cfg.maxAttempts,
    calling_hours: {
      start: hhmm(cfg.hoursStart),
      end: hhmm(cfg.hoursEnd),
      timezone: cfg.timezone,
      open_now: callingHoursOpen(cfg),
    },
    active: counts.claimed,
    queued: counts.queued,
    counts,
    active_claims: claims.rows,
    claim_path: '/api/dialer/claim',
    complete_path: '/api/dialer/jobs/:id/complete',
    env: { webhook: 'VOICE_WEBHOOK_TOKEN', concurrency: 'VOICE_MAX_CONCURRENT' },
  };
}

export async function listDialerJobs(client: Db, tenantId: string) {
  const { rows } = await client.query(
    `select j.id, j.lead_id, j.phone_e164, j.status, j.attempts, j.max_attempts, j.claimed_by, j.claimed_at,
            j.started_at, j.finished_at, j.outcome, j.call_status, j.error, j.notes, j.source,
            j.voice_call_id, j.created_at, p.first_name, p.last_name, l.status as lead_status
       from dialer_jobs j
       join persons p on p.id = j.person_id
       join leads l on l.id = j.lead_id
      where j.tenant_id = $1
      order by j.created_at desc
      limit 100`,
    [tenantId],
  );
  return rows;
}

export interface DialerQueueResult {
  queued: { job_id: string; lead_id: string }[];
  skipped: { lead_id: string; reason: string }[];
}

export async function queueDialerJobs(
  client: Db,
  tenantId: string,
  input: DialerQueueInput,
  userId: string,
  ip?: string | null,
): Promise<DialerQueueResult> {
  const cfg = dialerConfig();
  const queued: { job_id: string; lead_id: string }[] = [];
  const skipped: { lead_id: string; reason: string }[] = [];
  let targets: string[] = [];

  if (input.lead_ids?.length) {
    targets = Array.from(new Set(input.lead_ids));
  } else if (input.auto) {
    const limit = input.limit ?? 10;
    const res = await client.query(
      `select l.id as lead_id
         from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1
          and l.deleted_at is null
          and l.do_not_contact = 0
          and p.dnc = 0
          and p.phone_e164 is not null and p.phone_e164 <> ''
          and l.status not in (${CLOSED_STAGES_SQL})
          and exists (select 1 from person_contact_permissions pcp
                       where pcp.tenant_id = l.tenant_id and pcp.person_id = p.id
                         and pcp.channel = 'call' and pcp.status = 'granted')
          and not exists (select 1 from suppression_list s
                           where s.tenant_id = l.tenant_id and s.kind = 'phone' and s.value_normalized = p.phone_e164)
          and not exists (select 1 from dialer_jobs j
                           where j.tenant_id = l.tenant_id and j.lead_id = l.id and j.status in ('queued', 'claimed'))
        order by l.priority desc, l.score desc, l.first_seen_at asc
        limit $2`,
      [tenantId, limit],
    );
    targets = res.rows.map((r) => String(r.lead_id));
  }

  const now = new Date().toISOString();
  for (const leadId of targets) {
    const state = await leadState(client, tenantId, leadId);
    if (!state.ok || !state.row) {
      skipped.push({ lead_id: leadId, reason: state.reason ?? 'not_eligible' });
      continue;
    }
    const active = await client.query(
      "select id from dialer_jobs where tenant_id = $1 and lead_id = $2 and status in ('queued', 'claimed') limit 1",
      [tenantId, leadId],
    );
    if (active.rows[0]) {
      skipped.push({ lead_id: leadId, reason: 'already_queued' });
      continue;
    }
    const jobId = uuid();
    await client.query(
      `insert into dialer_jobs (id, tenant_id, lead_id, person_id, phone_e164, status, max_attempts, notes, source, created_by, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'queued', $6, $7, $8, $9, $10, $10)`,
      [jobId, tenantId, state.row.lead_id, state.row.person_id, state.row.phone_e164, cfg.maxAttempts, input.notes?.trim() || null, input.lead_ids?.length ? 'manual' : 'auto', userId, now],
    );
    queued.push({ job_id: jobId, lead_id: leadId });
  }

  if (queued.length > 0) {
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'user', $2, 'dialer.jobs_queued', 'dialer', $3, $4, $5)`,
      [tenantId, userId, queued[0].job_id, JSON.stringify({ count: queued.length, skipped: skipped.length, auto: Boolean(input.auto) }), ip ?? null],
    );
  }
  return { queued, skipped };
}

export async function cancelDialerJob(client: Db, tenantId: string, jobId: string, userId: string, ip?: string | null) {
  if (!UUID_RE.test(jobId)) throw new DomainError('not_found', 404, 'Job not found.');
  const res = await client.query('select id, status from dialer_jobs where id = $1 and tenant_id = $2 limit 1', [jobId, tenantId]);
  const job = res.rows[0];
  if (!job) throw new DomainError('not_found', 404, 'Job not found.');
  if (job.status !== 'queued') throw new DomainError('not_cancelable', 409, 'Only a queued job can be canceled.');
  const now = new Date().toISOString();
  await client.query("update dialer_jobs set status = 'canceled', error = 'Canceled by user', finished_at = $2, updated_at = $2 where id = $1 and tenant_id = $3", [jobId, now, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'dialer.job_canceled', 'dialer_job', $3, $4, $5)`,
    [tenantId, userId, jobId, JSON.stringify({ status: 'canceled' }), ip ?? null],
  );
  return { job_id: jobId, status: 'canceled' };
}

export async function setDialerPaused(client: Db, tenantId: string, input: DialerPauseInput, userId: string, ip?: string | null) {
  const now = new Date().toISOString();
  await client.query(
    `insert into dialer_control (tenant_id, paused, updated_by, updated_at) values ($1, $2, $3, $4)
     on conflict (tenant_id) do update set paused = excluded.paused, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [tenantId, input.paused ? 1 : 0, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, $3, 'dialer', $4, $5, $6)`,
    [tenantId, userId, input.paused ? 'dialer.paused' : 'dialer.resumed', tenantId, JSON.stringify({ paused: input.paused }), ip ?? null],
  );
  return dialerStatus(client, tenantId);
}

export interface DialerClaimResult {
  job: {
    id: string;
    lead_id: string;
    phone_e164: string;
    name: string;
    email: string | null;
    lead_status: string;
    attempt: number;
    max_attempts: number;
    notes: string | null;
  } | null;
  reason?: string;
  active: number;
  max_concurrent: number;
  calling_hours?: { start: string; end: string; timezone: string };
}

/** Agent asks for the next call to place. Enforces pause, calling hours, concurrency and consent. */
export async function claimDialerJob(client: Db, tenantId: string, workerId: string): Promise<DialerClaimResult> {
  const cfg = dialerConfig();
  const now = new Date();
  const nowIso = now.toISOString();
  const active = await activeCount(client, tenantId);
  if (await controlPaused(client, tenantId)) {
    return { job: null, reason: 'paused', active, max_concurrent: cfg.maxConcurrent };
  }
  if (!callingHoursOpen(cfg, now)) {
    return {
      job: null, reason: 'outside_calling_hours', active, max_concurrent: cfg.maxConcurrent,
      calling_hours: { start: hhmm(cfg.hoursStart), end: hhmm(cfg.hoursEnd), timezone: cfg.timezone },
    };
  }

  // A claimed job with no result after the timeout goes back to the queue (or fails after max attempts).
  const cutoff = new Date(now.getTime() - cfg.claimTimeoutMs).toISOString();
  await client.query(
    `update dialer_jobs
        set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
            error = case when attempts >= max_attempts then 'Agent did not report a result' else error end,
            finished_at = case when attempts >= max_attempts then $3 else finished_at end,
            claimed_by = null, claimed_at = null, updated_at = $3
      where tenant_id = $1 and status = 'claimed' and claimed_at is not null and claimed_at < $2`,
    [tenantId, cutoff, nowIso],
  );
  const activeNow = await activeCount(client, tenantId);
  if (activeNow >= cfg.maxConcurrent) {
    return { job: null, reason: 'max_concurrent', active: activeNow, max_concurrent: cfg.maxConcurrent };
  }

  for (let i = 0; i < 10; i += 1) {
    const next = await client.query(
      "select id, lead_id from dialer_jobs where tenant_id = $1 and status = 'queued' order by created_at asc limit 1",
      [tenantId],
    );
    const candidate = next.rows[0];
    if (!candidate) return { job: null, reason: 'empty', active: activeNow, max_concurrent: cfg.maxConcurrent };

    // Re-check consent and suppression at claim time.
    const state = await leadState(client, tenantId, candidate.lead_id);
    if (!state.ok || !state.row) {
      await client.query(
        "update dialer_jobs set status = 'canceled', error = $2, finished_at = $3, updated_at = $3 where id = $1 and tenant_id = $4",
        [candidate.id, `Not eligible: ${state.reason ?? 'not_eligible'}`, nowIso, tenantId],
      );
      continue;
    }

    const updated = await client.query(
      `update dialer_jobs
          set status = 'claimed', attempts = attempts + 1, claimed_by = $2, claimed_at = $3,
              started_at = coalesce(started_at, $3), error = null, updated_at = $3
        where id = $1 and tenant_id = $4 and status = 'queued'
        returning id, lead_id, attempts, max_attempts, notes`,
      [candidate.id, workerId, nowIso, tenantId],
    );
    const row = updated.rows[0];
    if (!row) continue;
    await client.query(
      `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
       values ($1, 'system', 'dialer.job_claimed', 'dialer_job', $2, $3, null)`,
      [tenantId, candidate.id, JSON.stringify({ worker: workerId, attempt: Number(row.attempts), lead_id: candidate.lead_id })],
    );
    return {
      job: {
        id: row.id,
        lead_id: row.lead_id,
        phone_e164: state.row.phone_e164 ?? '',
        name: `${state.row.first_name} ${state.row.last_name}`.trim(),
        email: state.row.email,
        lead_status: state.row.lead_status,
        attempt: Number(row.attempts),
        max_attempts: Number(row.max_attempts),
        notes: row.notes ?? null,
      },
      active: activeNow + 1,
      max_concurrent: cfg.maxConcurrent,
    };
  }
  return { job: null, reason: 'empty', active: activeNow, max_concurrent: cfg.maxConcurrent };
}

/** Agent reports the result of a claimed job. Safe to repeat for the same job. */
export async function completeDialerJob(client: Db, tenantId: string, jobId: string, input: DialerCompleteInput) {
  if (!UUID_RE.test(jobId)) throw new DomainError('not_found', 404, 'Job not found.');
  const res = await client.query(
    'select id, status, outcome, voice_call_id, attempts, max_attempts from dialer_jobs where id = $1 and tenant_id = $2 limit 1',
    [jobId, tenantId],
  );
  const job = res.rows[0];
  if (!job) throw new DomainError('not_found', 404, 'Job not found.');
  if (job.status === 'done' || job.status === 'failed' || job.status === 'canceled') {
    return { job_id: jobId, status: job.status, outcome: job.outcome ?? null, call_status: null, voice_call_id: job.voice_call_id ?? null, duplicate: true, retrying: false };
  }

  let voiceCallId: string | null = job.voice_call_id ?? null;
  if (input.voice_call_id && UUID_RE.test(input.voice_call_id)) {
    const vc = await client.query('select id from voice_calls where id = $1 and tenant_id = $2 limit 1', [input.voice_call_id, tenantId]);
    voiceCallId = vc.rows[0]?.id ?? voiceCallId;
  }
  const callStatus = input.result === 'failed' ? 'failed' : input.result === 'no_answer' ? 'no_answer' : 'completed';
  const outcome = input.outcome ?? (input.result === 'no_answer' ? 'no_answer' : job.outcome ?? null);
  // No answer or failed call: go back to the queue while tries remain.
  const retrying = (input.result === 'no_answer' || input.result === 'failed') && Number(job.attempts) < Number(job.max_attempts);
  const status = retrying ? 'queued' : input.result === 'failed' ? 'failed' : 'done';
  const error = input.error?.trim() || (retrying ? (input.result === 'no_answer' ? 'No answer, will retry' : 'Call failed, will retry') : null);
  const now = new Date().toISOString();
  await client.query(
    `update dialer_jobs
        set status = $2, call_status = $3, outcome = $4, error = $5, voice_call_id = $6,
            notes = coalesce($7, notes), finished_at = $8, updated_at = $10,
            claimed_by = case when $2 = 'queued' then null else claimed_by end,
            claimed_at = case when $2 = 'queued' then null else claimed_at end
      where id = $1 and tenant_id = $9`,
    [jobId, status, callStatus, outcome, error, voiceCallId, input.notes?.trim() || null, retrying ? null : now, tenantId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, action, entity_type, entity_id, after, ip)
     values ($1, 'system', 'dialer.job_completed', 'dialer_job', $2, $3, null)`,
    [tenantId, jobId, JSON.stringify({ status, outcome, call_status: callStatus, voice_call_id: voiceCallId, retrying })],
  );
  return { job_id: jobId, status, outcome, call_status: callStatus, voice_call_id: voiceCallId, duplicate: false, retrying };
}

/** Called by the voice event webhook when an event carries a job_id: close the job and attach the call. */
export async function linkEventToDialerJob(
  client: Db,
  tenantId: string,
  jobId: string,
  data: { callId: string; callStatus: string; outcome: string | null; finishedAt: string | null },
): Promise<{ id: string; status: string } | null> {
  if (!UUID_RE.test(jobId)) return null;
  const res = await client.query('select id, status, attempts, max_attempts from dialer_jobs where id = $1 and tenant_id = $2 limit 1', [jobId, tenantId]);
  const job = res.rows[0];
  if (!job) return null;
  if (job.status !== 'queued' && job.status !== 'claimed') return { id: job.id, status: job.status };
  const terminal = ['completed', 'failed', 'no_answer', 'voicemail'].includes(data.callStatus);
  const failedOutcome = data.callStatus === 'failed' || data.callStatus === 'no_answer';
  const retrying = terminal && failedOutcome && Number(job.attempts) < Number(job.max_attempts);
  const status = !terminal ? 'claimed' : retrying ? 'queued' : data.callStatus === 'failed' ? 'failed' : 'done';
  const error = retrying ? (data.callStatus === 'no_answer' ? 'No answer, will retry' : 'Call failed, will retry') : data.callStatus === 'failed' ? 'Call failed' : null;
  const now = new Date().toISOString();
  await client.query(
    `update dialer_jobs
        set status = $2, call_status = $3, outcome = coalesce($4, outcome), voice_call_id = $5,
            finished_at = case when $2 = 'done' or $2 = 'failed' then coalesce($6, $7) else null end,
            error = coalesce($8, error), updated_at = $7,
            claimed_by = case when $2 = 'queued' then null else claimed_by end,
            claimed_at = case when $2 = 'queued' then null else claimed_at end
      where id = $1 and tenant_id = $9`,
    [job.id, status, data.callStatus, data.outcome, data.callId, data.finishedAt, now, error, tenantId],
  );
  return { id: job.id, status };
}

/** Resolve the lead linked to a dialer job (used by the voice webhook when it only has job_id). */
export async function dialerJobLead(client: Db, tenantId: string, jobId: string | null | undefined): Promise<{ leadId: string; status: string } | null> {
  if (!jobId || !UUID_RE.test(jobId)) return null;
  const res = await client.query('select lead_id, status from dialer_jobs where id = $1 and tenant_id = $2 limit 1', [jobId, tenantId]);
  const row = res.rows[0];
  return row ? { leadId: row.lead_id as string, status: row.status as string } : null;
}
