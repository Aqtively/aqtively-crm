import crypto from 'node:crypto';
import { db, type Db } from './db.js';
import { DomainError } from './errors.js';
import type { MediaAvatarInput, MediaSpeechInput, MediaVoiceCloneInput } from './schemas.js';

/**
 * Media Studio: job queue and provider router for voice clone and speech jobs.
 * The first provider is the self-hosted voice worker (see app/worker/voice_worker.py).
 * Cloud providers (ElevenLabs, HeyGen) are listed as planned and can be added
 * to PROVIDERS with their API adapter when keys are available.
 */

export type MediaKind = 'voice_clone' | 'speech' | 'avatar_video';

export interface MediaProviderDef {
  key: string;
  label: string;
  kinds: MediaKind[];
  configured: () => boolean;
}

function workerToken(): string {
  return (process.env.MEDIA_WORKER_TOKEN ?? '').trim();
}

export function workerAuthorized(token: unknown): boolean {
  const expected = workerToken();
  if (!expected || typeof token !== 'string' || token.length === 0) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const PROVIDERS: MediaProviderDef[] = [
  {
    key: 'self_hosted',
    label: 'Self-hosted voice and avatar worker',
    kinds: ['voice_clone', 'speech', 'avatar_video'],
    configured: () => Boolean(workerToken()),
  },
];

export const PLANNED_PROVIDERS = [
  { key: 'elevenlabs', label: 'ElevenLabs (cloud)', kinds: ['voice_clone', 'speech'] },
  { key: 'heygen', label: 'HeyGen (cloud avatar)', kinds: ['avatar_video'] },
];

export const MEDIA_AUDIO_MIMES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/ogg',
  'audio/webm',
  'audio/flac',
  'audio/aac',
];

export const MEDIA_VIDEO_MIMES = ['video/mp4', 'video/webm'];
export const MEDIA_IMAGE_MIMES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

const MAX_SAMPLE_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_OUTPUT_BYTES = 16 * 1024 * 1024;
const STALE_RUNNING_MS = 20 * 60 * 1000;
const MAX_ATTEMPTS = 3;

function chooseProvider(kind: MediaKind, requested?: string | null): string {
  const candidates = PROVIDERS.filter((p) => p.kinds.includes(kind));
  const want = (requested ?? '').trim();
  if (want) {
    const found = candidates.find((p) => p.key === want);
    if (!found) throw new DomainError('media_provider_unknown', 422, 'Unknown media provider for this job.');
    if (!found.configured()) throw new DomainError('media_provider_unavailable', 503, 'This media provider is not configured.');
    return found.key;
  }
  const ready = candidates.find((p) => p.configured());
  if (!ready) throw new DomainError('media_not_configured', 503, 'Add MEDIA_WORKER_TOKEN to turn on the self-hosted voice worker.');
  return ready.key;
}

/** Strip a data URL prefix and whitespace; keep only base64 characters. */
function cleanBase64(raw: string): string {
  const noPrefix = raw.includes(',') && raw.trimStart().startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
  return noPrefix.replace(/\s+/g, '');
}

function isBase64(s: string): boolean {
  return s.length > 0 && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
}

function decodeAudio(raw: string, maxBytes: number, tooBigCode: string, badCode: string): string {
  const clean = cleanBase64(raw);
  if (!isBase64(clean)) throw new DomainError(badCode, 422, 'The audio data is not valid.');
  const bytes = Buffer.byteLength(clean, 'base64');
  if (bytes < 64) throw new DomainError(badCode, 422, 'The audio data is too short.');
  if (bytes > maxBytes) throw new DomainError(tooBigCode, 422, 'The audio file is too large (8 MB max).');
  return clean;
}

function publicVoice(row: Record<string, any>) {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    status: row.status,
    model_voice_id: row.model_voice_id ?? null,
    error: row.error ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function publicJob(row: Record<string, any>) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    provider: row.provider,
    voice_id: row.voice_id ?? null,
    voice_name: row.voice_name ?? null,
    input_text: row.input_text ?? null,
    error: row.error ?? null,
    attempts: Number(row.attempts ?? 0),
    created_at: row.created_at,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    has_output: Boolean(row.has_output),
  };
}

const VOICE_COLS = 'id, name, provider, status, model_voice_id, error, created_at, updated_at';
const JOB_COLS = `j.id, j.kind, j.status, j.provider, j.voice_id, v.name as voice_name, j.input_text, j.error,
  j.attempts, j.created_at, j.started_at, j.finished_at,
  case when j.output_audio is not null then 1 else 0 end as has_output`;

export async function mediaStatus(client: Db, tenantId: string) {
  const providers = PROVIDERS.map((p) => ({ key: p.key, label: p.label, kinds: p.kinds, configured: p.configured() }));
  const jobsRes = await client.query('select status, count(*) as n from media_jobs where tenant_id = $1 group by status', [tenantId]);
  const jobCounts: Record<string, number> = { queued: 0, running: 0, done: 0, failed: 0, canceled: 0 };
  for (const r of jobsRes.rows) jobCounts[String(r.status)] = Number(r.n);
  const voicesRes = await client.query('select status, count(*) as n from media_voices where tenant_id = $1 group by status', [tenantId]);
  const voiceCounts: Record<string, number> = { pending: 0, ready: 0, failed: 0 };
  for (const r of voicesRes.rows) voiceCounts[String(r.status)] = Number(r.n);
  return { providers, planned: PLANNED_PROVIDERS, jobs: jobCounts, voices: voiceCounts };
}

export async function listVoices(client: Db, tenantId: string) {
  const res = await client.query(`select ${VOICE_COLS} from media_voices where tenant_id = $1 order by created_at desc limit 100`, [tenantId]);
  return res.rows.map(publicVoice);
}

export async function createVoiceClone(
  client: Db,
  tenantId: string,
  input: MediaVoiceCloneInput,
  userId: string | null,
  ip?: string | null,
) {
  const mime = input.sample_mime.trim().toLowerCase();
  if (!MEDIA_AUDIO_MIMES.includes(mime)) {
    throw new DomainError('sample_invalid', 422, 'Use an MP3, WAV, M4A, OGG, WEBM or FLAC audio file.');
  }
  const sample = decodeAudio(input.sample_audio, MAX_SAMPLE_BYTES, 'sample_too_large', 'sample_invalid');
  const provider = chooseProvider('voice_clone', input.provider ?? null);
  const now = new Date().toISOString();
  const voiceId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  await client.query(
    `insert into media_voices (id, tenant_id, name, provider, status, consent_confirmed, sample_mime, sample_audio, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, 'pending', 1, $5, $6, $7, $8, $8)`,
    [voiceId, tenantId, input.name, provider, mime, sample, userId, now],
  );
  await client.query(
    `insert into media_jobs (id, tenant_id, kind, status, provider, voice_id, created_by, created_at, updated_at)
     values ($1, $2, 'voice_clone', 'queued', $3, $4, $5, $6, $6)`,
    [jobId, tenantId, provider, voiceId, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.voice_created', 'media_voice', $3, $4, $5)`,
    [tenantId, userId, voiceId, JSON.stringify({ provider, name: input.name }), ip ?? null],
  );
  const voice = await client.query(`select ${VOICE_COLS} from media_voices where id = $1 and tenant_id = $2 limit 1`, [voiceId, tenantId]);
  const job = await client.query(`select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id where j.id = $1 and j.tenant_id = $2 limit 1`, [jobId, tenantId]);
  return { voice: publicVoice(voice.rows[0]), job: publicJob(job.rows[0]) };
}

export async function createSpeechJob(
  client: Db,
  tenantId: string,
  input: MediaSpeechInput,
  userId: string | null,
  ip?: string | null,
) {
  const voiceRes = await client.query('select id, name, status from media_voices where id = $1 and tenant_id = $2 limit 1', [input.voice_id, tenantId]);
  const voice = voiceRes.rows[0];
  if (!voice) throw new DomainError('not_found', 404, 'Voice not found.');
  if (voice.status !== 'ready') throw new DomainError('voice_not_ready', 422, 'This voice is not ready yet.');
  const provider = chooseProvider('speech', input.provider ?? null);
  const now = new Date().toISOString();
  const jobId = crypto.randomUUID();
  await client.query(
    `insert into media_jobs (id, tenant_id, kind, status, provider, voice_id, input_text, created_by, created_at, updated_at)
     values ($1, $2, 'speech', 'queued', $3, $4, $5, $6, $7, $7)`,
    [jobId, tenantId, provider, input.voice_id, input.text, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.speech_requested', 'media_job', $3, $4, $5)`,
    [tenantId, userId, jobId, JSON.stringify({ provider, voice_id: input.voice_id, chars: input.text.length }), ip ?? null],
  );
  const job = await client.query(`select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id where j.id = $1 and j.tenant_id = $2 limit 1`, [jobId, tenantId]);
  return { job: publicJob(job.rows[0]) };
}

export async function createAvatarVideoJob(
  client: Db,
  tenantId: string,
  input: MediaAvatarInput,
  userId: string | null,
  ip?: string | null,
) {
  const voiceRes = await client.query('select id, name, status from media_voices where id = $1 and tenant_id = $2 limit 1', [input.voice_id, tenantId]);
  const voice = voiceRes.rows[0];
  if (!voice) throw new DomainError('not_found', 404, 'Voice not found.');
  if (voice.status !== 'ready') throw new DomainError('voice_not_ready', 422, 'This voice is not ready yet.');
  const mime = input.avatar_mime.trim().toLowerCase();
  if (!MEDIA_IMAGE_MIMES.includes(mime)) {
    throw new DomainError('image_invalid', 422, 'Use a JPG, PNG or WEBP image with one clear front-facing face.');
  }
  const image = decodeAudio(input.avatar_image, MAX_IMAGE_BYTES, 'image_too_large', 'image_invalid');
  const provider = chooseProvider('avatar_video', input.provider ?? null);
  const now = new Date().toISOString();
  const jobId = crypto.randomUUID();
  await client.query(
    `insert into media_jobs (id, tenant_id, kind, status, provider, voice_id, input_text, input_image_mime, input_image, created_by, created_at, updated_at)
     values ($1, $2, 'avatar_video', 'queued', $3, $4, $5, $6, $7, $8, $9, $9)`,
    [jobId, tenantId, provider, input.voice_id, input.text, mime, image, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.avatar_video_requested', 'media_job', $3, $4, $5)`,
    [tenantId, userId, jobId, JSON.stringify({ provider, voice_id: input.voice_id, chars: input.text.length }), ip ?? null],
  );
  const job = await client.query(`select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id where j.id = $1 and j.tenant_id = $2 limit 1`, [jobId, tenantId]);
  return { job: publicJob(job.rows[0]) };
}

export async function listJobs(client: Db, tenantId: string) {
  const res = await client.query(
    `select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id
      where j.tenant_id = $1 order by j.created_at desc limit 50`,
    [tenantId],
  );
  return res.rows.map(publicJob);
}

export async function getJob(client: Db, tenantId: string, id: string) {
  const res = await client.query(
    `select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id
      where j.id = $1 and j.tenant_id = $2 limit 1`,
    [id, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Job not found.');
  return publicJob(res.rows[0]);
}

export async function getJobAudio(client: Db, tenantId: string, id: string): Promise<{ mime: string; buffer: Buffer }> {
  const res = await client.query(
    'select status, output_mime, output_audio from media_jobs where id = $1 and tenant_id = $2 limit 1',
    [id, tenantId],
  );
  const row = res.rows[0];
  if (!row || row.status !== 'done' || !row.output_audio) throw new DomainError('not_found', 404, 'Output not found.');
  return { mime: (row.output_mime as string) || 'audio/wav', buffer: Buffer.from(row.output_audio as string, 'base64') };
}

// ---------- worker queue (token auth, one trusted worker for the deployment) ----------

export async function claimJob(workerId: string) {
  const now = new Date().toISOString();
  const staleCutoff = new Date(Date.now() - STALE_RUNNING_MS).toISOString();
  // Re-queue (or fail after 3 attempts) jobs left in running by a dead worker.
  await db.query(
    `update media_jobs
        set status = case when attempts >= $3 then 'failed' else 'queued' end,
            error = case when attempts >= $3 then 'Worker timed out' else error end,
            finished_at = case when attempts >= $3 then $1 else finished_at end,
            updated_at = $1
      where provider = 'self_hosted' and status = 'running' and started_at < $2`,
    [now, staleCutoff, MAX_ATTEMPTS],
  );
  const res = await db.query(
    `update media_jobs
        set status = 'running', worker_id = $1, attempts = attempts + 1,
            started_at = coalesce(started_at, $2), updated_at = $2
      where id = (
        select id from media_jobs
         where provider = 'self_hosted' and status = 'queued'
         order by created_at asc limit 1
      )
      returning id, tenant_id, kind, voice_id, input_text, input_json, input_image_mime, input_image, attempts`,
    [workerId, now],
  );
  const job = res.rows[0];
  if (!job) return null;
  let voice: Record<string, unknown> | null = null;
  if (job.voice_id) {
    const v = await db.query(
      'select id, name, sample_mime, sample_audio, model_voice_id from media_voices where id = $1 and tenant_id = $2 limit 1',
      [job.voice_id, job.tenant_id],
    );
    const vr = v.rows[0];
    if (vr) {
      voice = {
        id: vr.id,
        name: vr.name,
        sample_mime: vr.sample_mime ?? null,
        sample_audio: vr.sample_audio ?? null,
        model_voice_id: vr.model_voice_id ?? null,
      };
    }
  }
  return {
    id: job.id,
    kind: job.kind,
    voice_id: job.voice_id ?? null,
    text: job.input_text ?? null,
    input: job.input_json ?? null,
    image_mime: job.kind === 'avatar_video' ? (job.input_image_mime ?? null) : null,
    image: job.kind === 'avatar_video' ? (job.input_image ?? null) : null,
    attempt: Number(job.attempts ?? 0),
    voice,
  };
}

export async function completeJob(
  jobId: string,
  body: { output_mime?: string | null; output_audio?: string | null; model_voice_id?: string | null },
) {
  const jobRes = await db.query('select id, tenant_id, kind, status, voice_id from media_jobs where id = $1 limit 1', [jobId]);
  const job = jobRes.rows[0];
  if (!job) throw new DomainError('not_found', 404, 'Job not found.');
  if (job.status !== 'running') throw new DomainError('job_not_running', 409, 'Job is not running.');
  const now = new Date().toISOString();

  if (job.kind === 'voice_clone') {
    const modelVoiceId = (body.model_voice_id ?? '').trim() || String(job.voice_id ?? '');
    if (job.voice_id) {
      await db.query(
        `update media_voices set status = 'ready', model_voice_id = $1, error = null, updated_at = $2
          where id = $3 and tenant_id = $4`,
        [modelVoiceId, now, job.voice_id, job.tenant_id],
      );
    }
    await db.query(`update media_jobs set status = 'done', error = null, finished_at = $1, updated_at = $1 where id = $2`, [now, jobId]);
    return { ok: true };
  }

  const isVideo = job.kind === 'avatar_video';
  const mime = (body.output_mime ?? '').trim().toLowerCase();
  const allowed = isVideo ? MEDIA_VIDEO_MIMES : MEDIA_AUDIO_MIMES;
  if (!allowed.includes(mime)) {
    throw new DomainError('output_invalid', 422, isVideo ? 'The video type is not supported.' : 'The audio type is not supported.');
  }
  const output = decodeAudio(body.output_audio ?? '', isVideo ? MAX_VIDEO_OUTPUT_BYTES : MAX_OUTPUT_BYTES, 'output_too_large', 'output_invalid');
  await db.query(
    `update media_jobs set status = 'done', output_mime = $1, output_audio = $2, error = null, finished_at = $3, updated_at = $3
      where id = $4`,
    [mime, output, now, jobId],
  );
  return { ok: true };
}

export async function failJob(jobId: string, errorText: string) {
  const jobRes = await db.query('select id, tenant_id, kind, status, voice_id from media_jobs where id = $1 limit 1', [jobId]);
  const job = jobRes.rows[0];
  if (!job) throw new DomainError('not_found', 404, 'Job not found.');
  if (job.status !== 'running' && job.status !== 'queued') {
    throw new DomainError('job_not_running', 409, 'Job is not running.');
  }
  const now = new Date().toISOString();
  const message = errorText.trim().slice(0, 500) || 'Worker error';
  await db.query(`update media_jobs set status = 'failed', error = $1, finished_at = $2, updated_at = $2 where id = $3`, [message, now, jobId]);
  if (job.kind === 'voice_clone' && job.voice_id) {
    await db.query(`update media_voices set status = 'failed', error = $1, updated_at = $2 where id = $3 and tenant_id = $4`, [message, now, job.voice_id, job.tenant_id]);
  }
  return { ok: true };
}
