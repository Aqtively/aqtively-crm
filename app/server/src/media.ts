import crypto from 'node:crypto';
import { db, type Db } from './db.js';
import { DomainError } from './errors.js';
import type {
  MediaAvatarInput,
  MediaPhotoAvatarInput,
  MediaProjectInput,
  MediaProjectUpdateInput,
  MediaSpeechInput,
  MediaVoiceCloneInput,
  MediaVoiceImportInput,
  MediaVoiceSettings,
} from './schemas.js';

/**
 * Media Studio: job queue and provider router for voice clone, speech and avatar video.
 *
 * Providers:
 *   self_hosted  voice worker on your own machine (app/worker/voice_worker.py)
 *   elevenlabs   cloud voice clone and text-to-speech (ELEVENLABS_API_KEY)
 *   heygen       cloud avatar video and photo avatars (HEYGEN_API_KEY)
 *
 * Self-hosted jobs wait in media_jobs for the worker. Cloud jobs run in the CRM
 * server: ElevenLabs clone and speech finish in the request; HeyGen video jobs
 * submit and are polled by processCloudMediaJobs (timer and list/status calls).
 */

export type MediaKind = 'voice_clone' | 'speech' | 'avatar_video';

export type MediaProviderTier = 'free' | 'paid';

export interface MediaProviderDef {
  key: string;
  label: string;
  kinds: MediaKind[];
  tier: MediaProviderTier;
  open_source: boolean;
  configured: () => boolean;
}

const ELEVEN_BASE = 'https://api.elevenlabs.io';
const HEYGEN_BASE = 'https://api.heygen.com';
const DEFAULT_ELEVEN_MODEL = 'eleven_multilingual_v2';

function env(name: string): string {
  return (process.env[name] ?? '').trim();
}

export function workerToken(): string {
  return env('MEDIA_WORKER_TOKEN');
}

export function elevenKey(): string {
  return env('ELEVENLABS_API_KEY');
}

function heygenKey(): string {
  return env('HEYGEN_API_KEY');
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
    label: 'Open-source voice and avatar worker',
    kinds: ['voice_clone', 'speech', 'avatar_video'],
    tier: 'free',
    open_source: true,
    configured: () => Boolean(workerToken()),
  },
  {
    key: 'elevenlabs',
    label: 'ElevenLabs cloud voices (paid)',
    kinds: ['voice_clone', 'speech'],
    tier: 'paid',
    open_source: false,
    configured: () => Boolean(elevenKey()),
  },
  {
    key: 'heygen',
    label: 'HeyGen cloud avatars (paid)',
    kinds: ['avatar_video'],
    tier: 'paid',
    open_source: false,
    configured: () => Boolean(heygenKey()),
  },
];

export interface MediaEngineDef {
  key: string;
  provider: 'self_hosted' | 'elevenlabs' | 'heygen';
  kind: 'voice' | 'avatar';
  tier: MediaProviderTier;
  open_source: boolean;
  clone: boolean;
  configured: () => boolean;
}

/** Voice engines, highest quality open source first, paid cloud last. */
export const VOICE_ENGINES: MediaEngineDef[] = [
  { key: 'qwen3-tts', provider: 'self_hosted', kind: 'voice', tier: 'free', open_source: true, clone: true, configured: () => Boolean(workerToken()) },
  { key: 'chatterbox-multilingual', provider: 'self_hosted', kind: 'voice', tier: 'free', open_source: true, clone: true, configured: () => Boolean(workerToken()) },
  { key: 'chatterbox', provider: 'self_hosted', kind: 'voice', tier: 'free', open_source: true, clone: true, configured: () => Boolean(workerToken()) },
  { key: 'kokoro', provider: 'self_hosted', kind: 'voice', tier: 'free', open_source: true, clone: false, configured: () => Boolean(workerToken()) },
  { key: 'piper', provider: 'self_hosted', kind: 'voice', tier: 'free', open_source: true, clone: false, configured: () => Boolean(workerToken()) },
  { key: 'elevenlabs', provider: 'elevenlabs', kind: 'voice', tier: 'paid', open_source: false, clone: true, configured: () => Boolean(elevenKey()) },
];

/** Avatar (lip sync) engines, highest quality open source first, paid cloud last. */
export const AVATAR_ENGINES: MediaEngineDef[] = [
  { key: 'echomimic-v3', provider: 'self_hosted', kind: 'avatar', tier: 'free', open_source: true, clone: false, configured: () => Boolean(workerToken()) },
  { key: 'infinitetalk', provider: 'self_hosted', kind: 'avatar', tier: 'free', open_source: true, clone: false, configured: () => Boolean(workerToken()) },
  { key: 'musetalk', provider: 'self_hosted', kind: 'avatar', tier: 'free', open_source: true, clone: false, configured: () => Boolean(workerToken()) },
  { key: 'sadtalker', provider: 'self_hosted', kind: 'avatar', tier: 'free', open_source: true, clone: false, configured: () => Boolean(workerToken()) },
  { key: 'heygen', provider: 'heygen', kind: 'avatar', tier: 'paid', open_source: false, clone: false, configured: () => Boolean(heygenKey()) },
];

function findEngine(key: string | null | undefined): MediaEngineDef | null {
  const k = (key ?? '').trim();
  if (!k) return null;
  return [...VOICE_ENGINES, ...AVATAR_ENGINES].find((e) => e.key === k) ?? null;
}

/** Turn a chosen engine into the provider the job router uses. */
function resolveEngine(
  kind: 'voice' | 'avatar',
  requestedProvider: string | null | undefined,
  engineKey: string | null | undefined,
): { provider: string | null | undefined; engine: string | null } {
  if (!(engineKey ?? '').trim()) return { provider: requestedProvider, engine: null };
  const def = findEngine(engineKey);
  if (!def || def.kind !== kind) {
    throw new DomainError('media_provider_unknown', 422, 'Unknown media engine for this job.');
  }
  return { provider: def.provider, engine: def.key };
}

export const PLANNED_PROVIDERS: { key: string; label: string; kinds: MediaKind[] }[] = [];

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
const MAX_CLOUD_AUDIO_BYTES = 24 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_OUTPUT_BYTES = 40 * 1024 * 1024;
const STALE_RUNNING_MS = 20 * 60 * 1000;
const MAX_ATTEMPTS = 3;

function chooseProvider(kind: MediaKind, requested?: string | null, preferred?: string | null): string {
  const candidates = PROVIDERS.filter((p) => p.kinds.includes(kind));
  const want = (requested ?? '').trim();
  if (want) {
    const found = candidates.find((p) => p.key === want);
    if (!found) throw new DomainError('media_provider_unknown', 422, 'Unknown media provider for this job.');
    if (!found.configured()) throw new DomainError('media_provider_unavailable', 503, 'This media provider is not configured.');
    return found.key;
  }
  const pref = (preferred ?? '').trim();
  if (pref) {
    const found = candidates.find((p) => p.key === pref);
    if (found?.configured()) return found.key;
  }
  const ready = candidates.find((p) => p.configured());
  if (!ready) {
    throw new DomainError(
      'media_not_configured',
      503,
      'Connect a media provider in Render. Free open source: MEDIA_WORKER_TOKEN for your own worker. Paid cloud: ELEVENLABS_API_KEY for voices, HEYGEN_API_KEY for avatars.',
    );
  }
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

function blobFromBuffer(bytes: Buffer, mime: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: mime });
}

function fileNameForMime(mime: string, base: string): string {
  const map: Record<string, string> = {
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
    'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
    'audio/flac': 'flac', 'audio/aac': 'aac', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  };
  return `${base}.${map[mime] ?? 'bin'}`;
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
    title: row.title ?? null,
    voice_id: row.voice_id ?? null,
    voice_name: row.voice_name ?? null,
    input_text: row.input_text ?? null,
    error: row.error ?? null,
    attempts: Number(row.attempts ?? 0),
    created_at: row.created_at,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    output_thumb_url: row.output_thumb_url ?? null,
    has_output: Boolean(row.has_output),
  };
}

const VOICE_COLS = 'id, name, provider, status, model_voice_id, error, created_at, updated_at';
const JOB_COLS = `j.id, j.kind, j.status, j.provider, j.title, j.voice_id, v.name as voice_name, j.input_text, j.error,
  j.attempts, j.created_at, j.started_at, j.finished_at, j.output_thumb_url,
  case when j.output_audio is not null then 1 else 0 end as has_output`;

// ---------- provider HTTP helpers ----------

async function readProviderError(res: Response): Promise<string> {
  try {
    const text = (await res.text()).slice(0, 2000);
    try {
      const data = JSON.parse(text) as Record<string, any>;
      const detail = data.detail;
      const msg =
        (typeof detail === 'string' ? detail : detail?.message) ??
        data.message ??
        data.error?.message ??
        (typeof data.error === 'string' ? data.error : null);
      if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 260);
    } catch {
      // not JSON
    }
    return text.replace(/\s+/g, ' ').trim().slice(0, 260) || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function jsonRequest<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(await readProviderError(res));
  return (await res.json()) as T;
}

function str(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function rec(v: unknown): Record<string, any> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : null;
}

// ---------- ElevenLabs ----------

async function elevenCloneVoice(name: string, description: string | null | undefined, mime: string, base64: string): Promise<string> {
  const key = elevenKey();
  if (!key) throw new DomainError('media_provider_unavailable', 503, 'ELEVENLABS_API_KEY is not set.');
  const form = new FormData();
  form.append('name', name);
  if (description?.trim()) form.append('description', description.trim().slice(0, 300));
  form.append('remove_background_noise', 'true');
  const bytes = Buffer.from(base64, 'base64');
  form.append('files', blobFromBuffer(bytes, mime), fileNameForMime(mime, 'sample'));
  const data = await jsonRequest<Record<string, any>>(`${ELEVEN_BASE}/v1/voices/add`, {
    method: 'POST',
    headers: { 'xi-api-key': key },
    body: form,
  });
  const voiceId = str(data.voice_id);
  if (!voiceId) throw new Error('ElevenLabs did not return a voice id.');
  return voiceId;
}

function cleanVoiceSettings(settings?: MediaVoiceSettings | null) {
  const s = settings ?? {};
  return {
    stability: typeof s.stability === 'number' ? Math.min(1, Math.max(0, s.stability)) : 0.5,
    similarity_boost: typeof s.similarity_boost === 'number' ? Math.min(1, Math.max(0, s.similarity_boost)) : 0.75,
    style: typeof s.style === 'number' ? Math.min(1, Math.max(0, s.style)) : 0,
    speed: typeof s.speed === 'number' ? Math.min(1.2, Math.max(0.7, s.speed)) : 1,
    use_speaker_boost: s.use_speaker_boost !== false,
  };
}

export async function elevenSpeech(
  voiceId: string,
  text: string,
  opts: { model?: string | null; voice_settings?: MediaVoiceSettings | null } = {},
): Promise<{ buffer: Buffer; mime: string }> {
  const key = elevenKey();
  if (!key) throw new DomainError('media_provider_unavailable', 503, 'ELEVENLABS_API_KEY is not set.');
  const model = (opts.model ?? '').trim() || env('ELEVENLABS_MODEL') || DEFAULT_ELEVEN_MODEL;
  const url = `${ELEVEN_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: model, voice_settings: cleanVoiceSettings(opts.voice_settings) }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(await readProviderError(res));
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0) throw new Error('ElevenLabs returned empty audio.');
  if (buffer.length > MAX_CLOUD_AUDIO_BYTES) throw new Error('The generated audio is too large (24 MB max).');
  return { buffer, mime: 'audio/mpeg' };
}

export async function fetchElevenVoices(): Promise<{ id: string; name: string; language: string | null; gender: string | null; preview_url: string | null }[]> {
  const key = elevenKey();
  if (!key) return [];
  const data = await jsonRequest<{ voices?: Record<string, any>[] }>(`${ELEVEN_BASE}/v2/voices?page_size=100`, {
    headers: { 'xi-api-key': key },
  });
  return (data.voices ?? []).map((v) => {
    const labels = rec(v.labels) ?? {};
    return {
      id: str(v.voice_id ?? v.id),
      name: str(v.name) || str(v.voice_id ?? v.id),
      language: str(labels.language ?? v.language) || null,
      gender: str(labels.gender ?? v.gender) || null,
      preview_url: str(v.preview_url) || null,
    };
  }).filter((v) => v.id);
}

// ---------- HeyGen ----------

const HEYGEN_HEADERS = () => ({ 'x-api-key': heygenKey(), 'Content-Type': 'application/json' });

async function heygenUploadAsset(buffer: Buffer, mime: string, filename: string): Promise<string> {
  const key = heygenKey();
  if (!key) throw new DomainError('media_provider_unavailable', 503, 'HEYGEN_API_KEY is not set.');
  const form = new FormData();
  form.append('file', blobFromBuffer(buffer, mime), filename);
  const data = await jsonRequest<Record<string, any>>(`${HEYGEN_BASE}/v3/assets`, {
    method: 'POST',
    headers: { 'x-api-key': key },
    body: form,
  });
  const d = rec(data.data) ?? data;
  const assetId = str(d.asset_id ?? d.id ?? data.asset_id ?? data.id);
  if (!assetId) throw new Error('HeyGen did not return an asset id.');
  return assetId;
}

async function heygenCreateVideo(body: Record<string, unknown>): Promise<{ videoId: string; status: string }> {
  const data = await jsonRequest<Record<string, any>>(`${HEYGEN_BASE}/v3/videos`, {
    method: 'POST',
    headers: HEYGEN_HEADERS(),
    body: JSON.stringify(body),
  });
  const d = rec(data.data) ?? data;
  const videoId = str(d.video_id ?? d.id);
  if (!videoId) throw new Error('HeyGen did not return a video id.');
  return { videoId, status: str(d.status) || 'waiting' };
}

async function heygenVideoStatus(videoId: string): Promise<Record<string, any>> {
  const data = await jsonRequest<Record<string, any>>(`${HEYGEN_BASE}/v3/videos/${encodeURIComponent(videoId)}`, {
    headers: HEYGEN_HEADERS(),
  });
  return rec(data.data) ?? data;
}

function collectAvatarNodes(node: unknown, out: { id: string; name: string; preview_url: string | null; gender: string | null }[], depth = 0): void {
  if (depth > 5 || node == null) return;
  if (Array.isArray(node)) {
    for (const item of node) collectAvatarNodes(item, out, depth + 1);
    return;
  }
  const obj = rec(node);
  if (!obj) return;
  const childKeys = ['avatars', 'looks', 'items', 'data', 'avatar_groups', 'groups', 'results'];
  const hasChildren = childKeys.some((k) => Array.isArray(obj[k]) && (obj[k] as unknown[]).length > 0);
  if (hasChildren) {
    for (const k of childKeys) if (Array.isArray(obj[k])) collectAvatarNodes(obj[k], out, depth + 1);
  }
  const id = str(obj.avatar_id ?? obj.look_id ?? obj.id);
  if (!id || out.some((a) => a.id === id)) return;
  const name = str(obj.name ?? obj.avatar_name ?? obj.look_name) || id;
  out.push({
    id,
    name,
    preview_url: str(obj.preview_image_url ?? obj.preview_url ?? obj.thumbnail_url) || null,
    gender: str(obj.gender) || null,
  });
}

async function fetchHeygenAvatars(): Promise<{ id: string; name: string; preview_url: string | null; gender: string | null }[]> {
  if (!heygenKey()) return [];
  const data = await jsonRequest<Record<string, any>>(`${HEYGEN_BASE}/v3/avatars?limit=50`, { headers: HEYGEN_HEADERS() });
  const out: { id: string; name: string; preview_url: string | null; gender: string | null }[] = [];
  collectAvatarNodes(data.data ?? data, out);
  return out.slice(0, 100);
}

async function fetchHeygenVoices(): Promise<{ id: string; name: string; language: string | null; gender: string | null; preview_url: string | null }[]> {
  if (!heygenKey()) return [];
  const data = await jsonRequest<Record<string, any>>(`${HEYGEN_BASE}/v3/models/audio/voices?type=public&limit=50`, { headers: HEYGEN_HEADERS() });
  const root = data.data ?? data;
  const list: unknown[] = Array.isArray(root) ? root : (rec(root)?.voices ?? rec(root)?.items ?? rec(root)?.data ?? []);
  const out: { id: string; name: string; language: string | null; gender: string | null; preview_url: string | null }[] = [];
  for (const item of Array.isArray(list) ? list : []) {
    const v = rec(item);
    if (!v) continue;
    const id = str(v.voice_id ?? v.id);
    if (!id || out.some((x) => x.id === id)) continue;
    out.push({
      id,
      name: str(v.name ?? v.voice_name) || id,
      language: str(v.language ?? v.locale) || null,
      gender: str(v.gender) || null,
      preview_url: str(v.preview_url ?? v.preview_audio ?? v.sample_url) || null,
    });
  }
  return out.slice(0, 100);
}

// ---------- status, catalogs ----------

export async function processHeyGenJobs(client: Db, tenantId: string): Promise<void> {
  const res = await client.query(
    `select id, provider_job_id from media_jobs
      where tenant_id = $1 and provider = 'heygen' and kind = 'avatar_video' and status = 'running' and provider_job_id is not null
      order by created_at asc limit 5`,
    [tenantId],
  );
  for (const row of res.rows) {
    const jobId = String(row.id);
    const videoId = String(row.provider_job_id);
    try {
      const data = await heygenVideoStatus(videoId);
      const status = (str(data.status) || '').toLowerCase();
      const now = new Date().toISOString();
      if (status === 'completed' || status === 'done' || status === 'success') {
        const videoUrl = str(data.video_url ?? data.url ?? data.download_url, 1500);
        if (!videoUrl) throw new Error('HeyGen finished without a video URL.');
        const videoRes = await fetch(videoUrl, { signal: AbortSignal.timeout(120_000) });
        if (!videoRes.ok) throw new Error(`Could not download the HeyGen video (HTTP ${videoRes.status}).`);
        const buffer = Buffer.from(await videoRes.arrayBuffer());
        if (buffer.length === 0) throw new Error('HeyGen returned an empty video.');
        if (buffer.length > MAX_VIDEO_OUTPUT_BYTES) throw new Error('The HeyGen video is too large (40 MB max).');
        const thumb = str(data.thumbnail_url, 1000) || null;
        await client.query(
          `update media_jobs set status = 'done', output_mime = 'video/mp4', output_audio = $1,
                  output_thumb_url = $2, error = null, finished_at = $3, updated_at = $3
            where id = $4 and tenant_id = $5`,
          [buffer.toString('base64'), thumb, now, jobId, tenantId],
        );
      } else if (status === 'failed' || status === 'error') {
        const err = str(rec(data.error)?.message ?? data.error ?? data.message) || 'HeyGen could not make this video.';
        await client.query(
          `update media_jobs set status = 'failed', error = $1, finished_at = $2, updated_at = $2 where id = $3 and tenant_id = $4`,
          [err.slice(0, 400), now, jobId, tenantId],
        );
      }
    } catch (e) {
      // Keep polling on network errors; a job still running after 3 attempts gets a clear failure on next submit.
      const message = e instanceof Error ? e.message : 'HeyGen status check failed.';
      if (/without a video URL|empty video|too large|Could not download/i.test(message)) {
        const now = new Date().toISOString();
        await client.query(
          `update media_jobs set status = 'failed', error = $1, finished_at = $2, updated_at = $2 where id = $3 and tenant_id = $4`,
          [message.slice(0, 400), now, jobId, tenantId],
        );
      }
    }
  }
}

/** Poll running HeyGen jobs for every tenant. Called by the server timer. */
export async function processCloudMediaJobs(): Promise<void> {
  const res = await db.query(
    `select distinct tenant_id from media_jobs where provider = 'heygen' and status = 'running' and provider_job_id is not null limit 20`,
  );
  for (const row of res.rows) {
    const tenantId = String(row.tenant_id);
    const jobs = await db.query(
      `select id, tenant_id, provider_job_id from media_jobs
        where tenant_id = $1 and provider = 'heygen' and status = 'running' and provider_job_id is not null limit 5`,
      [tenantId],
    );
    for (const job of jobs.rows) {
      const jobId = String(job.id);
      const videoId = String(job.provider_job_id);
      try {
        const data = await heygenVideoStatus(videoId);
        const status = (str(data.status) || '').toLowerCase();
        const now = new Date().toISOString();
        if (status === 'completed' || status === 'done' || status === 'success') {
          const videoUrl = str(data.video_url ?? data.url ?? data.download_url, 1500);
          if (!videoUrl) throw new Error('HeyGen finished without a video URL.');
          const videoRes = await fetch(videoUrl, { signal: AbortSignal.timeout(120_000) });
          if (!videoRes.ok) throw new Error(`Could not download the HeyGen video (HTTP ${videoRes.status}).`);
          const buffer = Buffer.from(await videoRes.arrayBuffer());
          if (buffer.length > MAX_VIDEO_OUTPUT_BYTES) throw new Error('The HeyGen video is too large (40 MB max).');
          await db.query(
            `update media_jobs set status = 'done', output_mime = 'video/mp4', output_audio = $1,
                    output_thumb_url = $2, error = null, finished_at = $3, updated_at = $3
              where id = $4 and tenant_id = $5`,
            [buffer.toString('base64'), str(data.thumbnail_url, 1000) || null, now, jobId, tenantId],
          );
        } else if (status === 'failed' || status === 'error') {
          const err = str(rec(data.error)?.message ?? data.error ?? data.message) || 'HeyGen could not make this video.';
          await db.query(
            `update media_jobs set status = 'failed', error = $1, finished_at = $2, updated_at = $2 where id = $3 and tenant_id = $4`,
            [err.slice(0, 400), now, jobId, tenantId],
          );
        }
      } catch {
        // transient errors are retried on the next poll
      }
    }
  }
}

export async function mediaStatus(client: Db, tenantId: string) {
  await processHeyGenJobs(client, tenantId);
  const providers = PROVIDERS.map((p) => ({
    key: p.key,
    label: p.label,
    kinds: p.kinds,
    tier: p.tier,
    open_source: p.open_source,
    configured: p.configured(),
  }));
  const engines = [...VOICE_ENGINES, ...AVATAR_ENGINES].map((e) => ({
    key: e.key,
    provider: e.provider,
    kind: e.kind,
    tier: e.tier,
    open_source: e.open_source,
    clone: e.clone,
    configured: e.configured(),
  }));
  const jobsRes = await client.query('select status, count(*) as n from media_jobs where tenant_id = $1 group by status', [tenantId]);
  const jobCounts: Record<string, number> = { queued: 0, running: 0, done: 0, failed: 0, canceled: 0 };
  for (const r of jobsRes.rows) jobCounts[String(r.status)] = Number(r.n);
  const voicesRes = await client.query('select status, count(*) as n from media_voices where tenant_id = $1 group by status', [tenantId]);
  const voiceCounts: Record<string, number> = { pending: 0, ready: 0, failed: 0 };
  for (const r of voicesRes.rows) voiceCounts[String(r.status)] = Number(r.n);
  return {
    providers,
    engines,
    planned: PLANNED_PROVIDERS,
    jobs: jobCounts,
    voices: voiceCounts,
    eleven_models: ['eleven_multilingual_v2', 'eleven_turbo_v2_5', 'eleven_v3'],
  };
}

export async function getMediaCatalog(client: Db, tenantId: string): Promise<{
  elevenlabs: { configured: boolean; voices: { id: string; name: string; language: string | null; gender: string | null; preview_url: string | null }[]; error: string | null };
  heygen: { configured: boolean; avatars: { id: string; name: string; preview_url: string | null; gender: string | null }[]; voices: { id: string; name: string; language: string | null; gender: string | null; preview_url: string | null }[]; error: string | null };
  saved_avatars: { id: string; name: string; avatar_id: string; preview_url: string | null; status: string; created_at: string }[];
}> {
  let elevenVoices: Awaited<ReturnType<typeof fetchElevenVoices>> = [];
  let elevenError: string | null = null;
  if (elevenKey()) {
    try {
      elevenVoices = await fetchElevenVoices();
    } catch (e) {
      elevenError = e instanceof Error ? e.message : 'Could not load ElevenLabs voices.';
    }
  }
  let heygenAvatars: Awaited<ReturnType<typeof fetchHeygenAvatars>> = [];
  let heygenVoices: Awaited<ReturnType<typeof fetchHeygenVoices>> = [];
  let heygenError: string | null = null;
  if (heygenKey()) {
    try {
      heygenAvatars = await fetchHeygenAvatars();
    } catch (e) {
      heygenError = e instanceof Error ? e.message : 'Could not load HeyGen avatars.';
    }
    try {
      heygenVoices = await fetchHeygenVoices();
    } catch (e) {
      heygenError = heygenError ?? (e instanceof Error ? e.message : 'Could not load HeyGen voices.');
    }
  }
  const saved = await client.query(
    'select id, name, avatar_id, preview_url, status, created_at from media_avatars where tenant_id = $1 order by created_at desc limit 100',
    [tenantId],
  );
  return {
    elevenlabs: { configured: Boolean(elevenKey()), voices: elevenVoices, error: elevenError },
    heygen: { configured: Boolean(heygenKey()), avatars: heygenAvatars, voices: heygenVoices, error: heygenError },
    saved_avatars: saved.rows.map((r) => ({
      id: String(r.id), name: String(r.name), avatar_id: String(r.avatar_id), preview_url: r.preview_url ?? null,
      status: String(r.status), created_at: String(r.created_at),
    })),
  };
}

// ---------- voices ----------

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
  const resolved = resolveEngine('voice', input.provider ?? null, input.engine ?? null);
  if (resolved.engine && !findEngine(resolved.engine)?.clone) {
    throw new DomainError('media_engine_no_clone', 422, 'This engine uses preset voices and cannot clone a voice. Pick a cloning engine.');
  }
  const provider = chooseProvider('voice_clone', resolved.provider ?? null);
  const now = new Date().toISOString();
  const voiceId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  await client.query(
    `insert into media_voices (id, tenant_id, name, provider, status, consent_confirmed, sample_mime, sample_audio, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, 'pending', 1, $5, $6, $7, $8, $8)`,
    [voiceId, tenantId, input.name, provider, mime, sample, userId, now],
  );
  await client.query(
    `insert into media_jobs (id, tenant_id, kind, status, provider, title, voice_id, input_json, created_by, created_at, updated_at)
     values ($1, $2, 'voice_clone', 'queued', $3, $4, $5, $6, $7, $8, $8)`,
    [jobId, tenantId, provider, input.name, voiceId, resolved.engine ? JSON.stringify({ engine: resolved.engine }) : null, userId, now],
  );

  if (provider === 'elevenlabs') {
    let modelVoiceId = '';
    try {
      modelVoiceId = await elevenCloneVoice(input.name, input.description ?? null, mime, sample);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'ElevenLabs could not clone this voice.';
      throw new DomainError('media_provider_error', 502, `ElevenLabs: ${message.slice(0, 260)}`);
    }
    const doneAt = new Date().toISOString();
    await client.query(
      `update media_voices set status = 'ready', model_voice_id = $1, error = null, updated_at = $2 where id = $3 and tenant_id = $4`,
      [modelVoiceId, doneAt, voiceId, tenantId],
    );
    await client.query(
      `update media_jobs set status = 'done', started_at = $1, finished_at = $1, updated_at = $1 where id = $2 and tenant_id = $3`,
      [doneAt, jobId, tenantId],
    );
  }

  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.voice_created', 'media_voice', $3, $4, $5)`,
    [tenantId, userId, voiceId, JSON.stringify({ provider, name: input.name }), ip ?? null],
  );
  const voice = await client.query(`select ${VOICE_COLS} from media_voices where id = $1 and tenant_id = $2 limit 1`, [voiceId, tenantId]);
  const job = await client.query(`select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id where j.id = $1 and j.tenant_id = $2 limit 1`, [jobId, tenantId]);
  return { voice: publicVoice(voice.rows[0]), job: publicJob(job.rows[0]) };
}

export async function importVoice(
  client: Db,
  tenantId: string,
  input: MediaVoiceImportInput,
  userId: string | null,
  ip?: string | null,
) {
  const provider = input.provider;
  if (provider === 'elevenlabs' && !elevenKey()) throw new DomainError('media_provider_unavailable', 503, 'ELEVENLABS_API_KEY is not set.');
  if (provider === 'heygen' && !heygenKey()) throw new DomainError('media_provider_unavailable', 503, 'HEYGEN_API_KEY is not set.');
  const existing = await client.query(
    `select ${VOICE_COLS} from media_voices where tenant_id = $1 and provider = $2 and model_voice_id = $3 limit 1`,
    [tenantId, provider, input.model_voice_id],
  );
  if (existing.rows[0]) return { voice: publicVoice(existing.rows[0]) };
  const now = new Date().toISOString();
  const voiceId = crypto.randomUUID();
  await client.query(
    `insert into media_voices (id, tenant_id, name, provider, status, consent_confirmed, model_voice_id, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, 'ready', 0, $5, $6, $7, $7)`,
    [voiceId, tenantId, input.name, provider, input.model_voice_id, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.voice_imported', 'media_voice', $3, $4, $5)`,
    [tenantId, userId, voiceId, JSON.stringify({ provider, model_voice_id: input.model_voice_id, name: input.name }), ip ?? null],
  );
  const voice = await client.query(`select ${VOICE_COLS} from media_voices where id = $1 and tenant_id = $2 limit 1`, [voiceId, tenantId]);
  return { voice: publicVoice(voice.rows[0]) };
}

// ---------- jobs ----------

export async function createSpeechJob(
  client: Db,
  tenantId: string,
  input: MediaSpeechInput,
  userId: string | null,
  ip?: string | null,
) {
  const voiceRes = await client.query('select id, name, status, provider, model_voice_id from media_voices where id = $1 and tenant_id = $2 limit 1', [input.voice_id, tenantId]);
  const voice = voiceRes.rows[0];
  if (!voice) throw new DomainError('not_found', 404, 'Voice not found.');
  if (voice.status !== 'ready') throw new DomainError('voice_not_ready', 422, 'This voice is not ready yet.');
  const resolved = resolveEngine('voice', input.provider ?? null, input.engine ?? null);
  const provider = chooseProvider('speech', resolved.provider ?? null, voice.provider === 'elevenlabs' ? 'elevenlabs' : null);
  const options = {
    engine: resolved.engine,
    model: input.model ?? null,
    tone: input.tone ?? null,
    language: input.language ?? null,
    voice_settings: input.voice_settings ?? null,
  };
  const now = new Date().toISOString();
  const jobId = crypto.randomUUID();
  await client.query(
    `insert into media_jobs (id, tenant_id, kind, status, provider, title, voice_id, input_text, input_json, created_by, created_at, updated_at)
     values ($1, $2, 'speech', 'queued', $3, $4, $5, $6, $7, $8, $9, $9)`,
    [jobId, tenantId, provider, input.title ?? null, input.voice_id, input.text, JSON.stringify(options), userId, now],
  );

  if (provider === 'elevenlabs') {
    const modelVoiceId = str(voice.model_voice_id);
    if (!modelVoiceId) throw new DomainError('voice_not_ready', 422, 'This voice is not linked to ElevenLabs.');
    let result: { buffer: Buffer; mime: string };
    try {
      result = await elevenSpeech(modelVoiceId, input.text, { model: input.model, voice_settings: input.voice_settings });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'ElevenLabs could not make this audio.';
      throw new DomainError('media_provider_error', 502, `ElevenLabs: ${message.slice(0, 260)}`);
    }
    const doneAt = new Date().toISOString();
    await client.query(
      `update media_jobs set status = 'done', output_mime = $1, output_audio = $2, started_at = $3, finished_at = $3, updated_at = $3
        where id = $4 and tenant_id = $5`,
      [result.mime, result.buffer.toString('base64'), doneAt, jobId, tenantId],
    );
  }

  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.speech_requested', 'media_job', $3, $4, $5)`,
    [tenantId, userId, jobId, JSON.stringify({ provider, voice_id: input.voice_id, chars: input.text.length, model: input.model ?? null }), ip ?? null],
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
  const voiceRes = await client.query(
    'select id, name, status, provider, model_voice_id from media_voices where id = $1 and tenant_id = $2 limit 1',
    [input.voice_id, tenantId],
  );
  const voice = voiceRes.rows[0];
  if (!voice) throw new DomainError('not_found', 404, 'Voice not found.');
  if (voice.status !== 'ready') throw new DomainError('voice_not_ready', 422, 'This voice is not ready yet.');

  const hasPhoto = Boolean(input.avatar_image);
  const preferred =
    input.avatar_id && heygenKey() ? 'heygen' : hasPhoto && workerToken() ? 'self_hosted' : heygenKey() ? 'heygen' : null;
  const resolved = resolveEngine('avatar', input.provider ?? null, input.engine ?? null);
  const provider = chooseProvider('avatar_video', resolved.provider ?? null, preferred);
  const options = {
    engine: resolved.engine,
    tone: input.tone ?? null,
    language: input.language ?? null,
    model: input.model ?? null,
    voice_settings: input.voice_settings ?? null,
    avatar_id: input.avatar_id ?? null,
  };

  if (provider === 'heygen') {
    const avatarId = str(input.avatar_id);
    if (!avatarId) {
      throw new DomainError('avatar_required', 422, 'Pick a HeyGen avatar from the catalog or create a photo avatar first.');
    }
    const voiceProvider = String(voice.provider ?? '');
    const modelVoiceId = str(voice.model_voice_id);
    if (!modelVoiceId) throw new DomainError('avatar_voice_unsupported', 422, 'This voice is not linked to a cloud voice. Pick a HeyGen or ElevenLabs voice.');
    const now = new Date().toISOString();
    const jobId = crypto.randomUUID();
    await client.query(
      `insert into media_jobs (id, tenant_id, kind, status, provider, title, voice_id, input_text, input_json, created_by, created_at, updated_at)
       values ($1, $2, 'avatar_video', 'queued', 'heygen', $3, $4, $5, $6, $7, $8, $8)`,
      [jobId, tenantId, input.title ?? null, input.voice_id, input.text, JSON.stringify(options), userId, now],
    );

    try {
      let body: Record<string, unknown>;
      if (voiceProvider === 'heygen') {
        body = { type: 'avatar', avatar_id: avatarId, script: input.text, voice_id: modelVoiceId };
      } else if (voiceProvider === 'elevenlabs') {
        if (!elevenKey()) throw new Error('ELEVENLABS_API_KEY is not set, so the cloned voice cannot make audio for HeyGen.');
        const speech = await elevenSpeech(modelVoiceId, input.text, { model: input.model, voice_settings: input.voice_settings });
        const assetId = await heygenUploadAsset(speech.buffer, speech.mime, 'narration.mp3');
        body = { type: 'avatar', avatar_id: avatarId, audio_asset_id: assetId };
      } else {
        throw new Error('HeyGen avatars need a HeyGen or ElevenLabs voice. Pick a cloud voice, or use the self-hosted worker.');
      }
      const submitted = await heygenCreateVideo(body);
      const startedAt = new Date().toISOString();
      await client.query(
        `update media_jobs set status = 'running', provider_job_id = $1, started_at = $2, updated_at = $2 where id = $3 and tenant_id = $4`,
        [submitted.videoId, startedAt, jobId, tenantId],
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : 'HeyGen could not start this video.';
      throw new DomainError('media_provider_error', 502, `HeyGen: ${message.slice(0, 260)}`);
    }

    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'user', $2, 'media.avatar_video_requested', 'media_job', $3, $4, $5)`,
      [tenantId, userId, jobId, JSON.stringify({ provider, voice_id: input.voice_id, avatar_id: avatarId, chars: input.text.length }), ip ?? null],
    );
    const job = await client.query(`select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id where j.id = $1 and j.tenant_id = $2 limit 1`, [jobId, tenantId]);
    return { job: publicJob(job.rows[0]) };
  }

  // Self-hosted lip sync job: needs a photo.
  const mime = (input.avatar_mime ?? '').trim().toLowerCase();
  if (!MEDIA_IMAGE_MIMES.includes(mime)) {
    throw new DomainError('image_invalid', 422, 'Use a JPG, PNG or WEBP image with one clear front-facing face.');
  }
  if (!input.avatar_image) {
    throw new DomainError('image_invalid', 422, 'Upload an avatar photo for the self-hosted worker.');
  }
  const image = decodeAudio(input.avatar_image, MAX_IMAGE_BYTES, 'image_too_large', 'image_invalid');
  const now = new Date().toISOString();
  const jobId = crypto.randomUUID();
  await client.query(
    `insert into media_jobs (id, tenant_id, kind, status, provider, title, voice_id, input_text, input_json, input_image_mime, input_image, created_by, created_at, updated_at)
     values ($1, $2, 'avatar_video', 'queued', $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
    [jobId, tenantId, provider, input.title ?? null, input.voice_id, input.text, JSON.stringify(options), mime, image, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.avatar_video_requested', 'media_job', $3, $4, $5)`,
    [tenantId, userId, jobId, JSON.stringify({ provider, voice_id: input.voice_id, chars: input.text.length }), ip ?? null],
  );
  const job = await client.query(`select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id where j.id = $1 and j.tenant_id = $2 limit 1`, [jobId, tenantId]);
  return { job: publicJob(job.rows[0]) };
}

export async function createPhotoAvatar(
  client: Db,
  tenantId: string,
  input: MediaPhotoAvatarInput,
  userId: string | null,
  ip?: string | null,
) {
  if (!heygenKey()) throw new DomainError('media_provider_unavailable', 503, 'HEYGEN_API_KEY is not set.');
  const mime = input.image_mime.trim().toLowerCase();
  if (!MEDIA_IMAGE_MIMES.includes(mime)) throw new DomainError('image_invalid', 422, 'Use a JPG, PNG or WEBP image.');
  const image = decodeAudio(input.image_base64, MAX_IMAGE_BYTES, 'image_too_large', 'image_invalid');
  let avatarId = '';
  let previewUrl: string | null = null;
  try {
    const assetId = await heygenUploadAsset(Buffer.from(image, 'base64'), mime, fileNameForMime(mime, 'avatar'));
    const data = await jsonRequest<Record<string, any>>(`${HEYGEN_BASE}/v3/avatars`, {
      method: 'POST',
      headers: HEYGEN_HEADERS(),
      body: JSON.stringify({ type: 'photo', name: input.name, file: { type: 'asset_id', asset_id: assetId } }),
    });
    const d = rec(data.data) ?? data;
    const item = rec(d.avatar_item) ?? d;
    avatarId = str(item.id ?? item.avatar_id ?? d.avatar_id);
    previewUrl = str(item.preview_image_url ?? item.preview_url) || null;
    if (!avatarId) throw new Error('HeyGen did not return an avatar id.');
  } catch (e) {
    const message = e instanceof Error ? e.message : 'HeyGen could not create this photo avatar.';
    throw new DomainError('media_provider_error', 502, `HeyGen: ${message.slice(0, 260)}`);
  }
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  await client.query(
    `insert into media_avatars (id, tenant_id, provider, name, avatar_id, preview_url, status, created_by, created_at, updated_at)
     values ($1, $2, 'heygen', $3, $4, $5, 'ready', $6, $7, $7)`,
    [id, tenantId, input.name, avatarId, previewUrl, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.photo_avatar_created', 'media_avatar', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ provider: 'heygen', avatar_id: avatarId, name: input.name }), ip ?? null],
  );
  return { avatar: { id, name: input.name, avatar_id: avatarId, preview_url: previewUrl, status: 'ready', created_at: now } };
}

export async function listJobs(client: Db, tenantId: string) {
  await processHeyGenJobs(client, tenantId);
  const res = await client.query(
    `select ${JOB_COLS} from media_jobs j left join media_voices v on v.id = j.voice_id
      where j.tenant_id = $1 and (j.input_json is null or j.input_json not like '%"purpose":"quick_speech"%')
      order by j.created_at desc limit 50`,
    [tenantId],
  );
  return res.rows.map(publicJob);
}

export async function getJob(client: Db, tenantId: string, id: string) {
  await processHeyGenJobs(client, tenantId);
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

// ---------- studio drafts ----------

function publicProject(row: Record<string, any>) {
  let options: unknown = row.options_json ?? null;
  if (typeof options === 'string') {
    try { options = JSON.parse(options); } catch { options = null; }
  }
  return {
    id: row.id,
    title: row.title,
    format: row.format,
    script: row.script ?? '',
    voice_id: row.voice_id ?? null,
    avatar_id: row.avatar_id ?? null,
    language: row.language ?? 'en',
    tone: row.tone ?? null,
    options: options ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const PROJECT_COLS = 'id, title, format, script, voice_id, avatar_id, language, tone, options_json, created_at, updated_at';

export async function listProjects(client: Db, tenantId: string) {
  const res = await client.query(`select ${PROJECT_COLS} from media_projects where tenant_id = $1 order by updated_at desc limit 50`, [tenantId]);
  return res.rows.map(publicProject);
}

export async function createProject(
  client: Db,
  tenantId: string,
  input: MediaProjectInput,
  userId: string | null,
  ip?: string | null,
) {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  await client.query(
    `insert into media_projects (id, tenant_id, title, format, script, voice_id, avatar_id, language, tone, options_json, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
    [id, tenantId, input.title, input.format, input.script, input.voice_id ?? null, input.avatar_id ?? null, input.language, input.tone ?? null, input.options ? JSON.stringify(input.options) : null, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.project_saved', 'media_project', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ title: input.title, format: input.format }), ip ?? null],
  );
  const res = await client.query(`select ${PROJECT_COLS} from media_projects where id = $1 and tenant_id = $2 limit 1`, [id, tenantId]);
  return { project: publicProject(res.rows[0]) };
}

export async function updateProject(
  client: Db,
  tenantId: string,
  id: string,
  input: MediaProjectUpdateInput,
  userId: string | null,
  ip?: string | null,
) {
  const existingRes = await client.query(`select ${PROJECT_COLS} from media_projects where id = $1 and tenant_id = $2 limit 1`, [id, tenantId]);
  const existing = existingRes.rows[0];
  if (!existing) throw new DomainError('not_found', 404, 'Project not found.');
  const current = publicProject(existing);
  const now = new Date().toISOString();
  const next = {
    title: input.title ?? current.title,
    format: input.format ?? current.format,
    script: input.script ?? current.script,
    voice_id: input.voice_id === undefined ? current.voice_id : input.voice_id,
    avatar_id: input.avatar_id === undefined ? current.avatar_id : input.avatar_id,
    language: input.language ?? current.language,
    tone: input.tone === undefined ? current.tone : input.tone,
    options: input.options === undefined ? current.options : input.options,
  };
  await client.query(
    `update media_projects set title = $1, format = $2, script = $3, voice_id = $4, avatar_id = $5, language = $6, tone = $7, options_json = $8, updated_at = $9
      where id = $10 and tenant_id = $11`,
    [next.title, next.format, next.script, next.voice_id, next.avatar_id, next.language, next.tone, next.options ? JSON.stringify(next.options) : null, now, id, tenantId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.project_updated', 'media_project', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ title: next.title, format: next.format }), ip ?? null],
  );
  const res = await client.query(`select ${PROJECT_COLS} from media_projects where id = $1 and tenant_id = $2 limit 1`, [id, tenantId]);
  return { project: publicProject(res.rows[0]) };
}

export async function deleteProject(client: Db, tenantId: string, id: string, userId: string | null, ip?: string | null) {
  const existing = await client.query('select id from media_projects where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!existing.rows[0]) throw new DomainError('not_found', 404, 'Project not found.');
  await client.query('delete from media_projects where id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'media.project_deleted', 'media_project', $3, $4, $5)`,
    [tenantId, userId, id, null, ip ?? null],
  );
  return { ok: true };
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
