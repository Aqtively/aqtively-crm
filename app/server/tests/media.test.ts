import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
  await resetDb();
  cookie = await login();
});

afterEach(() => {
  delete process.env.MEDIA_WORKER_TOKEN;
});

describe('Media Studio: job queue, provider router and self-hosted voice worker', () => {
  it('protects media routes and shows the worker as not configured without a token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/media/status' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/media/jobs' })).statusCode).toBe(401);
    expect((await claim('anything')).statusCode).toBe(401);

    const status = await app.inject({ method: 'GET', url: '/api/media/status', headers: { cookie } });
    expect(status.statusCode).toBe(200);
    expect(status.json().providers[0]).toMatchObject({ key: 'self_hosted', configured: false });
    expect(status.json().planned.map((p: { key: string }) => p.key)).toEqual(['elevenlabs', 'heygen']);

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
});
