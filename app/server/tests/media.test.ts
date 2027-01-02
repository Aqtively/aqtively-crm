import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const OWNER_PASSWORD = 'TestPass!123';
const WORKER_TOKEN = 'test-worker-token-123';

let app: FastifyInstance;
let cookie = '';

const uuid = () => crypto.randomUUID();
const SAMPLE_BYTES = Buffer.alloc(2048, 7);
const SAMPLE_B64 = SAMPLE_BYTES.toString('base64');
const OUTPUT_BYTES = Buffer.alloc(1024, 9);
const OUTPUT_B64 = OUTPUT_BYTES.toString('base64');

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [uuid(), TENANT_A, OWNER_EMAIL, await hashPassword(OWNER_PASSWORD)],
  );
}

async function login(): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

const claim = (token = WORKER_TOKEN) =>
  app.inject({ method: 'POST', url: '/api/media/worker/claim', headers: { 'x-worker-token': token }, payload: { worker_id: 'test-worker' } });

async function createVoice(payload: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/media/voices',
    headers: { cookie },
    payload: { name: 'Walter warm', consent: true, sample_mime: 'audio/wav', sample_audio: SAMPLE_B64, ...payload },
  });
}

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

beforeEach(async () => {
  delete process.env.MEDIA_WORKER_TOKEN;
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.HEYGEN_API_KEY;
  await resetDb();
  cookie = await login();
});

afterEach(() => {
  delete process.env.MEDIA_WORKER_TOKEN;
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.HEYGEN_API_KEY;
  vi.restoreAllMocks();
});

describe('Media Studio: job queue, provider router and self-hosted voice worker', () => {
  it('protects media routes and shows the worker as not configured without a token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/media/status' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/media/jobs' })).statusCode).toBe(401);
    expect((await claim('anything')).statusCode).toBe(401);

    const status = await app.inject({ method: 'GET', url: '/api/media/status', headers: { cookie } });
    expect(status.statusCode).toBe(200);
    expect(status.json().providers[0]).toMatchObject({ key: 'self_hosted', configured: false });
    expect(status.json().planned).toEqual([]);
    expect(status.json().providers.map((p: { key: string }) => p.key)).toEqual(['self_hosted', 'elevenlabs', 'heygen']);

    const post = await createVoice();
    expect(post.statusCode).toBe(503);
    expect(post.json().error).toBe('media_not_configured');
  });

  it('runs a voice clone job and a speech job through the worker and returns the audio', async () => {
    process.env.MEDIA_WORKER_TOKEN = WORKER_TOKEN;

    const status = await app.inject({ method: 'GET', url: '/api/media/status', headers: { cookie } });
    expect(status.json().providers[0].configured).toBe(true);

    // 1. Create a voice clone job in the CRM.
    const created = await createVoice();
    expect(created.statusCode).toBe(201);
    const voiceId = created.json().voice.id as string;
    const cloneJobId = created.json().job.id as string;
    expect(created.json().voice.status).toBe('pending');
    expect(created.json().job).toMatchObject({ kind: 'voice_clone', status: 'queued', provider: 'self_hosted' });

    // A wrong token cannot claim the job.
    expect((await claim('wrong-token')).statusCode).toBe(401);

    // 2. The worker claims it and gets the sample audio.
    const claimed = await claim();
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json().job).toMatchObject({ id: cloneJobId, kind: 'voice_clone', voice_id: voiceId });
    expect(claimed.json().job.voice.sample_audio).toBe(SAMPLE_B64);
    expect(claimed.json().job.voice.sample_mime).toBe('audio/wav');
    expect((await claim()).json().job).toBeNull();

    // 3. The worker completes the clone.
    const doneClone = await app.inject({
      method: 'POST',
      url: `/api/media/worker/jobs/${cloneJobId}/complete`,
      headers: { 'x-worker-token': WORKER_TOKEN },
      payload: { model_voice_id: `worker-${voiceId}` },
    });
    expect(doneClone.statusCode).toBe(200);

    const voices = await app.inject({ method: 'GET', url: '/api/media/voices', headers: { cookie } });
    expect(voices.json().voices).toHaveLength(1);
    expect(voices.json().voices[0]).toMatchObject({ id: voiceId, status: 'ready', model_voice_id: `worker-${voiceId}` });
    // Raw sample audio is never sent to the browser list.
    expect(voices.json().voices[0].sample_audio).toBeUndefined();

    // 4. Create a speech job.
    const speech = await app.inject({
      method: 'POST',
      url: '/api/media/jobs',
      headers: { cookie },
      payload: { voice_id: voiceId, text: 'Hello Maria, this is Walter from Aqtively.' },
    });
    expect(speech.statusCode).toBe(201);
    const speechJobId = speech.json().job.id as string;
    expect(speech.json().job).toMatchObject({ kind: 'speech', status: 'queued' });
    expect(speech.json().job.voice_name).toBe('Walter warm');

    // 5. The worker claims the speech job (with the reference sample) and returns audio.
    const claimedSpeech = await claim();
    expect(claimedSpeech.json().job).toMatchObject({ id: speechJobId, kind: 'speech', text: 'Hello Maria, this is Walter from Aqtively.' });
    expect(claimedSpeech.json().job.voice.sample_audio).toBe(SAMPLE_B64);

    const doneSpeech = await app.inject({
      method: 'POST',
      url: `/api/media/worker/jobs/${speechJobId}/complete`,
      headers: { 'x-worker-token': WORKER_TOKEN },
      payload: { output_mime: 'audio/wav', output_audio: OUTPUT_B64 },
    });
    expect(doneSpeech.statusCode).toBe(200);

    const jobs = await app.inject({ method: 'GET', url: '/api/media/jobs', headers: { cookie } });
    const speechRow = (jobs.json().jobs as { id: string; status: string; has_output: boolean; output_audio?: string }[]).find((j) => j.id === speechJobId);
    expect(speechRow).toMatchObject({ status: 'done', has_output: true });
    expect(speechRow!.output_audio).toBeUndefined();

    // 6. The browser downloads the audio with the login cookie.
    expect((await app.inject({ method: 'GET', url: `/api/media/jobs/${speechJobId}/audio` })).statusCode).toBe(401);
    const audio = await app.inject({ method: 'GET', url: `/api/media/jobs/${speechJobId}/audio`, headers: { cookie } });
    expect(audio.statusCode).toBe(200);
    expect(audio.headers['content-type']).toContain('audio/wav');
    expect(audio.rawPayload.equals(OUTPUT_BYTES)).toBe(true);

    // Audit rows exist for both requests.
    const audit = await db.query("select action from audit_events where action in ('media.voice_created', 'media.speech_requested')");
    expect(audit.rows).toHaveLength(2);
  });

  it('validates consent, audio type, voice readiness and worker failures', async () => {
    process.env.MEDIA_WORKER_TOKEN = WORKER_TOKEN;

    const noConsent = await createVoice({ consent: false });
    expect(noConsent.statusCode).toBe(422);

    const badMime = await createVoice({ sample_mime: 'application/pdf' });
    expect(badMime.statusCode).toBe(422);
    expect(badMime.json().error).toBe('sample_invalid');

    // Speech before the voice is ready is refused.
    const created = await createVoice();
    const voiceId = created.json().voice.id as string;
    const early = await app.inject({
      method: 'POST',
      url: '/api/media/jobs',
      headers: { cookie },
      payload: { voice_id: voiceId, text: 'Hi there.' },
    });
    expect(early.statusCode).toBe(422);
    expect(early.json().error).toBe('voice_not_ready');

    // Worker claims the clone job and reports a failure: voice and job become failed.
    const claimed = await claim();
    const jobId = claimed.json().job.id as string;
    const failed = await app.inject({
      method: 'POST',
      url: `/api/media/worker/jobs/${jobId}/fail`,
      headers: { 'x-worker-token': WORKER_TOKEN },
      payload: { error: 'CUDA out of memory' },
    });
    expect(failed.statusCode).toBe(200);
    const voices = await app.inject({ method: 'GET', url: '/api/media/voices', headers: { cookie } });
    expect(voices.json().voices[0]).toMatchObject({ status: 'failed', error: 'CUDA out of memory' });
    const jobs = await app.inject({ method: 'GET', url: '/api/media/jobs', headers: { cookie } });
    expect(jobs.json().jobs[0]).toMatchObject({ status: 'failed', error: 'CUDA out of memory' });

    // Unknown voice id is 404.
    const missing = await app.inject({
      method: 'POST',
      url: '/api/media/jobs',
      headers: { cookie },
      payload: { voice_id: uuid(), text: 'Hi there.' },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('runs an avatar video (lip sync) job through the router and serves the MP4', async () => {
    process.env.MEDIA_WORKER_TOKEN = WORKER_TOKEN;

    // Make a ready voice first.
    const created = await createVoice();
    const voiceId = created.json().voice.id as string;
    const cloneJobId = created.json().job.id as string;
    expect((await claim()).json().job.id).toBe(cloneJobId);
    await app.inject({
      method: 'POST',
      url: `/api/media/worker/jobs/${cloneJobId}/complete`,
      headers: { 'x-worker-token': WORKER_TOKEN },
      payload: { model_voice_id: `worker-${voiceId}` },
    });

    // The provider router lists avatar_video for the self-hosted worker.
    const status = await app.inject({ method: 'GET', url: '/api/media/status', headers: { cookie } });
    expect(status.json().providers[0].kinds).toContain('avatar_video');
    expect(status.json().providers[0].kinds).toContain('speech');

    const IMAGE_BYTES = Buffer.alloc(512, 3);
    const IMAGE_B64 = IMAGE_BYTES.toString('base64');
    const VIDEO_BYTES = Buffer.alloc(4096, 5);
    const VIDEO_B64 = VIDEO_BYTES.toString('base64');

    const badImage = await app.inject({
      method: 'POST',
      url: '/api/media/jobs/avatar',
      headers: { cookie },
      payload: { voice_id: voiceId, text: 'Hello Maria.', avatar_mime: 'image/gif', avatar_image: IMAGE_B64 },
    });
    expect(badImage.statusCode).toBe(422);

    const jobRes = await app.inject({
      method: 'POST',
      url: '/api/media/jobs/avatar',
      headers: { cookie },
      payload: { voice_id: voiceId, text: 'Hello Maria, this is Walter.', avatar_mime: 'image/png', avatar_image: IMAGE_B64 },
    });
    expect(jobRes.statusCode).toBe(201);
    expect(jobRes.json().job).toMatchObject({ kind: 'avatar_video', status: 'queued', provider: 'self_hosted' });
    const avatarJobId = jobRes.json().job.id as string;

    // The worker claims it and gets the photo, the text and the voice sample.
    const claimed = await claim();
    expect(claimed.json().job).toMatchObject({ id: avatarJobId, kind: 'avatar_video', text: 'Hello Maria, this is Walter.' });
    expect(claimed.json().job.image).toBe(IMAGE_B64);
    expect(claimed.json().job.image_mime).toBe('image/png');
    expect(claimed.json().job.voice.sample_audio).toBe(SAMPLE_B64);

    // Audio output is refused for an avatar job; video output is accepted.
    const wrongMime = await app.inject({
      method: 'POST',
      url: `/api/media/worker/jobs/${avatarJobId}/complete`,
      headers: { 'x-worker-token': WORKER_TOKEN },
      payload: { output_mime: 'audio/wav', output_audio: OUTPUT_B64 },
    });
    expect(wrongMime.statusCode).toBe(422);
    expect(wrongMime.json().error).toBe('output_invalid');

    const done = await app.inject({
      method: 'POST',
      url: `/api/media/worker/jobs/${avatarJobId}/complete`,
      headers: { 'x-worker-token': WORKER_TOKEN },
      payload: { output_mime: 'video/mp4', output_audio: VIDEO_B64 },
    });
    expect(done.statusCode).toBe(200);

    const jobs = await app.inject({ method: 'GET', url: '/api/media/jobs', headers: { cookie } });
    const row = (jobs.json().jobs as { id: string; status: string; has_output: boolean }[]).find((j) => j.id === avatarJobId);
    expect(row).toMatchObject({ status: 'done', has_output: true });

    const video = await app.inject({ method: 'GET', url: `/api/media/jobs/${avatarJobId}/media`, headers: { cookie } });
    expect(video.statusCode).toBe(200);
    expect(video.headers['content-type']).toContain('video/mp4');
    expect(video.rawPayload.equals(VIDEO_BYTES)).toBe(true);

    const audit = await db.query("select 1 from audit_events where action = 'media.avatar_video_requested'");
    expect(audit.rowCount).toBe(1);
  });

  it('clones a voice and makes speech through ElevenLabs, lists the cloud catalog and imports a voice', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-eleven-key';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === 'https://api.elevenlabs.io/v1/voices/add' && method === 'POST') {
        expect((init?.headers as Record<string, string>)['xi-api-key']).toBe('test-eleven-key');
        expect(init?.body).toBeInstanceOf(FormData);
        return new Response(JSON.stringify({ voice_id: 'el-voice-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/v1/text-to-speech/el-voice-1') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { model_id: string; voice_settings: { stability: number; speed: number } };
        expect(body.model_id).toBe('eleven_v3');
        expect(body.voice_settings.stability).toBe(0.3);
        expect(body.voice_settings.speed).toBe(1.05);
        return new Response(OUTPUT_BYTES, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      }
      if (url.startsWith('https://api.elevenlabs.io/v2/voices')) {
        return new Response(JSON.stringify({ voices: [{ voice_id: 'lib-1', name: 'Library voice', labels: { language: 'en', gender: 'female' }, preview_url: 'https://cdn.test/lib.mp3' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch ${method} ${url}`);
    });

    const created = await createVoice({ name: 'Cloud voice', provider: 'elevenlabs' });
    expect(created.statusCode).toBe(201);
    expect(created.json().voice).toMatchObject({ status: 'ready', provider: 'elevenlabs', model_voice_id: 'el-voice-1' });
    expect(created.json().job).toMatchObject({ status: 'done', provider: 'elevenlabs' });

    const speech = await app.inject({
      method: 'POST',
      url: '/api/media/jobs',
      headers: { cookie },
      payload: {
        voice_id: created.json().voice.id,
        text: 'Hello Maria, this is Walter from Aqtively.',
        title: 'Maria follow-up',
        model: 'eleven_v3',
        voice_settings: { stability: 0.3, similarity_boost: 0.9, style: 0.2, speed: 1.05 },
      },
    });
    expect(speech.statusCode).toBe(201);
    expect(speech.json().job).toMatchObject({ status: 'done', provider: 'elevenlabs', title: 'Maria follow-up', has_output: true });
    const audio = await app.inject({ method: 'GET', url: `/api/media/jobs/${speech.json().job.id}/media`, headers: { cookie } });
    expect(audio.statusCode).toBe(200);
    expect(audio.headers['content-type']).toContain('audio/mpeg');
    expect(audio.rawPayload.equals(OUTPUT_BYTES)).toBe(true);

    const catalog = await app.inject({ method: 'GET', url: '/api/media/catalog', headers: { cookie } });
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().elevenlabs.configured).toBe(true);
    expect(catalog.json().elevenlabs.voices).toEqual([{ id: 'lib-1', name: 'Library voice', language: 'en', gender: 'female', preview_url: 'https://cdn.test/lib.mp3' }]);
    expect(catalog.json().heygen.configured).toBe(false);

    const imported = await app.inject({
      method: 'POST',
      url: '/api/media/voices/import',
      headers: { cookie },
      payload: { provider: 'elevenlabs', model_voice_id: 'lib-1', name: 'Library voice' },
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.json().voice).toMatchObject({ provider: 'elevenlabs', status: 'ready', model_voice_id: 'lib-1' });
    const importedAgain = await app.inject({
      method: 'POST',
      url: '/api/media/voices/import',
      headers: { cookie },
      payload: { provider: 'elevenlabs', model_voice_id: 'lib-1', name: 'Library voice' },
    });
    expect(importedAgain.json().voice.id).toBe(imported.json().voice.id);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('makes a HeyGen avatar video from an ElevenLabs voice, polls status, serves the video and saves drafts', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-eleven-key';
    process.env.HEYGEN_API_KEY = 'test-heygen-key';
    const VIDEO_BYTES = Buffer.alloc(4096, 6);
    let videoBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === 'https://api.elevenlabs.io/v1/voices/add') {
        return new Response(JSON.stringify({ voice_id: 'el-voice-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/v1/text-to-speech/el-voice-1')) {
        return new Response(OUTPUT_BYTES, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      }
      if (url === 'https://api.heygen.com/v3/assets' && method === 'POST') {
        expect((init?.headers as Record<string, string>)['x-api-key']).toBe('test-heygen-key');
        expect(init?.body).toBeInstanceOf(FormData);
        return new Response(JSON.stringify({ data: { asset_id: 'asset-1' } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://api.heygen.com/v3/videos' && method === 'POST') {
        videoBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ data: { video_id: 'vid-1', status: 'waiting' } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://api.heygen.com/v3/videos/vid-1') {
        return new Response(JSON.stringify({ data: { status: 'completed', video_url: 'https://cdn.heygen.test/vid-1.mp4', thumbnail_url: 'https://cdn.heygen.test/vid-1.jpg' } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://cdn.heygen.test/vid-1.mp4') {
        return new Response(VIDEO_BYTES, { status: 200, headers: { 'content-type': 'video/mp4' } });
      }
      if (url.startsWith('https://api.heygen.com/v3/avatars')) {
        return new Response(JSON.stringify({ data: { avatar_groups: [{ name: 'My group', looks: [{ id: 'av-1', name: 'Walter Avatar', preview_image_url: 'https://cdn.heygen.test/av1.jpg' }] }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.startsWith('https://api.heygen.com/v3/models/audio/voices')) {
        return new Response(JSON.stringify({ data: { voices: [{ voice_id: 'hv-1', name: 'HeyGen voice', language: 'English', gender: 'male' }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch ${method} ${url}`);
    });

    const created = await createVoice({ name: 'Cloud voice', provider: 'elevenlabs' });
    const voiceId = created.json().voice.id as string;

    const jobRes = await app.inject({
      method: 'POST',
      url: '/api/media/jobs/avatar',
      headers: { cookie },
      payload: { voice_id: voiceId, text: 'Hello Maria, this is Walter.', avatar_id: 'av-1', title: 'Avatar test' },
    });
    expect(jobRes.statusCode).toBe(201);
    expect(jobRes.json().job).toMatchObject({ kind: 'avatar_video', status: 'running', provider: 'heygen', title: 'Avatar test' });
    expect(videoBody).toMatchObject({ type: 'avatar', avatar_id: 'av-1', audio_asset_id: 'asset-1' });
    expect(videoBody).not.toHaveProperty('script');

    // Listing jobs polls HeyGen, downloads the finished MP4 and stores the thumbnail.
    const jobs = await app.inject({ method: 'GET', url: '/api/media/jobs', headers: { cookie } });
    const row = (jobs.json().jobs as { id: string; status: string; has_output: boolean; output_thumb_url: string | null }[]).find((j) => j.id === jobRes.json().job.id);
    expect(row).toMatchObject({ status: 'done', has_output: true, output_thumb_url: 'https://cdn.heygen.test/vid-1.jpg' });
    const video = await app.inject({ method: 'GET', url: `/api/media/jobs/${jobRes.json().job.id}/media`, headers: { cookie } });
    expect(video.statusCode).toBe(200);
    expect(video.headers['content-type']).toContain('video/mp4');
    expect(video.rawPayload.equals(VIDEO_BYTES)).toBe(true);

    const catalog = await app.inject({ method: 'GET', url: '/api/media/catalog', headers: { cookie } });
    expect(catalog.json().heygen.avatars).toEqual([{ id: 'av-1', name: 'Walter Avatar', preview_url: 'https://cdn.heygen.test/av1.jpg', gender: null }]);
    expect(catalog.json().heygen.voices[0]).toMatchObject({ id: 'hv-1', name: 'HeyGen voice' });

    // A self-hosted voice cannot drive a HeyGen avatar.
    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/media/projects',
      headers: { cookie },
      payload: { title: 'My draft', format: 'avatar_video', script: 'Hello there', voice_id: voiceId, avatar_id: 'av-1', language: 'en', tone: 'warm', options: { model: 'eleven_v3' } },
    });
    expect(projectRes.statusCode).toBe(201);
    const projectId = projectRes.json().project.id as string;
    const list = await app.inject({ method: 'GET', url: '/api/media/projects', headers: { cookie } });
    expect(list.json().projects).toHaveLength(1);
    const patched = await app.inject({ method: 'PATCH', url: `/api/media/projects/${projectId}`, headers: { cookie }, payload: { title: 'Renamed draft', script: 'New script' } });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().project).toMatchObject({ title: 'Renamed draft', script: 'New script', avatar_id: 'av-1' });
    const deleted = await app.inject({ method: 'DELETE', url: `/api/media/projects/${projectId}`, headers: { cookie } });
    expect(deleted.statusCode).toBe(200);
    const empty = await app.inject({ method: 'GET', url: '/api/media/projects', headers: { cookie } });
    expect(empty.json().projects).toHaveLength(0);
  });
});

describe('quick speech for AI Coach (open-source worker and paid switch)', () => {
  it('uses Kokoro voices through the local worker and ElevenLabs when paid is on', async () => {
    // Nothing set: both sources are off and speech requests are rejected.
    expect((await app.inject({ method: 'GET', url: '/api/speech/status' })).statusCode).toBe(401);
    const off = await app.inject({ method: 'GET', url: '/api/speech/status', headers: { cookie } });
    expect(off.statusCode).toBe(200);
    expect(off.json().open_source.available).toBe(false);
    expect(off.json().paid.available).toBe(false);
    expect(off.json().voices.some((v: { id: string }) => v.id === 'kokoro:af_heart')).toBe(true);
    const none = await app.inject({
      method: 'POST',
      url: '/api/speech',
      headers: { cookie },
      payload: { text: 'Hello there', provider: 'open_source' },
    });
    expect(none.statusCode).toBe(503);

    // Open-source worker: queue the text, the worker claims it and returns WAV audio.
    process.env.MEDIA_WORKER_TOKEN = WORKER_TOKEN;
    const on = await app.inject({ method: 'GET', url: '/api/speech/status', headers: { cookie } });
    expect(on.json().open_source.available).toBe(true);
    const queued = await app.inject({
      method: 'POST',
      url: '/api/speech',
      headers: { cookie },
      payload: { text: 'Hello Maria, this is Walter.', provider: 'open_source', voice: 'kokoro:af_heart', language: 'en' },
    });
    expect(queued.statusCode).toBe(200);
    expect(queued.json().status).toBe('queued');
    const jobId = queued.json().job_id as string;

    const claimed = await claim();
    expect(claimed.json().job).toMatchObject({ id: jobId, kind: 'speech', voice: null, text: 'Hello Maria, this is Walter.' });
    expect(claimed.json().job.input).toMatchObject({ purpose: 'quick_speech', engine: 'kokoro', voice: 'af_heart', language: 'en' });
    // Quick speech jobs stay out of the Media Studio job list.
    const studio = await app.inject({ method: 'GET', url: '/api/media/jobs', headers: { cookie } });
    expect(studio.json().jobs.some((j: { id: string }) => j.id === jobId)).toBe(false);

    await app.inject({
      method: 'POST',
      url: `/api/media/worker/jobs/${jobId}/complete`,
      headers: { 'x-worker-token': WORKER_TOKEN },
      payload: { output_mime: 'audio/wav', output_audio: OUTPUT_B64 },
    });
    const done = await app.inject({ method: 'GET', url: `/api/speech/${jobId}`, headers: { cookie } });
    expect(done.json()).toMatchObject({ status: 'done', audio_mime: 'audio/wav', audio_base64: OUTPUT_B64 });

    // Paid switch: ElevenLabs answers at once.
    process.env.ELEVENLABS_API_KEY = 'test-eleven-key';
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(String(url));
        return new Response(new Uint8Array(OUTPUT_BYTES), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      }),
    );
    const paid = await app.inject({
      method: 'POST',
      url: '/api/speech',
      headers: { cookie },
      payload: { text: 'Hello from paid.', provider: 'paid', voice: 'elevenlabs:voice-123', language: 'en' },
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.json()).toMatchObject({ status: 'done', audio_mime: 'audio/mpeg', audio_base64: OUTPUT_B64 });
    expect(calls[0]).toContain('/v1/text-to-speech/voice-123');
    vi.unstubAllGlobals();
  });
});
