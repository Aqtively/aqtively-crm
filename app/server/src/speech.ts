import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { elevenKey, elevenSpeech, fetchElevenVoices, workerToken } from './media.js';

/**
 * Quick speech for AI Coach read-aloud and the live voice call.
 *
 * Two voice sources:
 *   open_source  Kokoro-82M preset voices (Apache-2.0) run by the local voice worker.
 *                The CRM queues the text in media_jobs and the worker sends audio back.
 *   paid         ElevenLabs cloud voices (ELEVENLABS_API_KEY). Audio comes back at once.
 *
 * The browser voice is the fallback on the page when neither source is configured.
 */

export interface SpeechVoice {
  id: string;
  provider: 'open_source' | 'paid';
  engine: 'kokoro' | 'elevenlabs';
  voice: string;
  name: string;
  lang: 'en' | 'es' | 'multi';
  gender: string | null;
  note: string;
}

// Curated Kokoro-82M preset voices. The worker loads the language from the voice prefix:
// a = American English, b = British English, e = Spanish.
export const KOKORO_VOICES: SpeechVoice[] = [
  { id: 'kokoro:af_heart', provider: 'open_source', engine: 'kokoro', voice: 'af_heart', name: 'Heart', lang: 'en', gender: 'female', note: 'Warm female · US English' },
  { id: 'kokoro:af_bella', provider: 'open_source', engine: 'kokoro', voice: 'af_bella', name: 'Bella', lang: 'en', gender: 'female', note: 'Clear female · US English' },
  { id: 'kokoro:af_nicole', provider: 'open_source', engine: 'kokoro', voice: 'af_nicole', name: 'Nicole', lang: 'en', gender: 'female', note: 'Soft female · US English' },
  { id: 'kokoro:am_michael', provider: 'open_source', engine: 'kokoro', voice: 'am_michael', name: 'Michael', lang: 'en', gender: 'male', note: 'Calm male · US English' },
  { id: 'kokoro:am_puck', provider: 'open_source', engine: 'kokoro', voice: 'am_puck', name: 'Puck', lang: 'en', gender: 'male', note: 'Bright male · US English' },
  { id: 'kokoro:bf_emma', provider: 'open_source', engine: 'kokoro', voice: 'bf_emma', name: 'Emma', lang: 'en', gender: 'female', note: 'Natural female · UK English' },
  { id: 'kokoro:bm_george', provider: 'open_source', engine: 'kokoro', voice: 'bm_george', name: 'George', lang: 'en', gender: 'male', note: 'Natural male · UK English' },
  { id: 'kokoro:ef_dora', provider: 'open_source', engine: 'kokoro', voice: 'ef_dora', name: 'Dora', lang: 'es', gender: 'female', note: 'Mujer · Español' },
  { id: 'kokoro:em_alex', provider: 'open_source', engine: 'kokoro', voice: 'em_alex', name: 'Alex', lang: 'es', gender: 'male', note: 'Hombre · Español' },
  { id: 'kokoro:em_santa', provider: 'open_source', engine: 'kokoro', voice: 'em_santa', name: 'Santa', lang: 'es', gender: 'male', note: 'Hombre · Español' },
];

function paidLang(language: string | null): 'en' | 'es' | 'multi' {
  const l = (language ?? '').toLowerCase();
  if (l.startsWith('es') || l.includes('spanish')) return 'es';
  if (l.startsWith('en') || l.includes('english')) return 'en';
  return 'multi';
}

/** Voice sources and voice list for the voice picker. */
export async function speechStatus(): Promise<{
  open_source: { available: boolean; engine: string; setup: string };
  paid: { available: boolean; engine: string; setup: string };
  voices: SpeechVoice[];
}> {
  const openSource = Boolean(workerToken());
  const paid = Boolean(elevenKey());
  const voices: SpeechVoice[] = KOKORO_VOICES.map((v) => ({ ...v }));
  if (paid) {
    try {
      const list = await fetchElevenVoices();
      for (const v of list) {
        voices.push({
          id: `elevenlabs:${v.id}`,
          provider: 'paid',
          engine: 'elevenlabs',
          voice: v.id,
          name: v.name,
          lang: paidLang(v.language),
          gender: v.gender,
          note: [v.gender, v.language].filter(Boolean).join(' · ') || 'ElevenLabs voice',
        });
      }
    } catch {
      // The voice list could not be loaded now. The key is set, so the source still shows as ready.
    }
  }
  return {
    open_source: {
      available: openSource,
      engine: 'kokoro',
      setup: 'Start voice_worker.py on your computer with VOICE_ENGINE=kokoro, then reload this page.',
    },
    paid: {
      available: paid,
      engine: 'elevenlabs',
      setup: 'Add ELEVENLABS_API_KEY in Render → Environment to turn on paid voices.',
    },
    voices,
  };
}

export interface QuickSpeechInput {
  text: string;
  provider?: 'auto' | 'open_source' | 'paid' | null;
  voice?: string | null;
  language?: 'en' | 'es' | null;
}

export interface QuickSpeechResult {
  status: 'queued' | 'done' | 'failed';
  job_id?: string;
  audio_mime?: string;
  audio_base64?: string;
  error?: string;
}

function pickKokoroVoice(language: 'en' | 'es'): string {
  return language === 'es' ? 'ef_dora' : 'af_heart';
}

export async function createQuickSpeech(
  client: Db,
  tenantId: string,
  input: QuickSpeechInput,
): Promise<QuickSpeechResult> {
  const text = input.text.trim();
  if (!text) throw new DomainError('validation_error', 422, 'Write text to speak.');
  if (text.length > 1500) throw new DomainError('validation_error', 422, 'Text for speech must be under 1500 characters.');
  const language: 'en' | 'es' = input.language === 'es' ? 'es' : 'en';
  const open = Boolean(workerToken());
  const paid = Boolean(elevenKey());
  let provider: 'open_source' | 'paid';
  if (input.provider === 'open_source') {
    if (!open) throw new DomainError('speech_source_unavailable', 503, 'The open-source voice worker is not connected. Start the voice worker on your computer.');
    provider = 'open_source';
  } else if (input.provider === 'paid') {
    if (!paid) throw new DomainError('speech_source_unavailable', 503, 'Paid voices are not set up. Add ELEVENLABS_API_KEY in Render.');
    provider = 'paid';
  } else if (input.provider === 'auto') {
    if (open) provider = 'open_source';
    else if (paid) provider = 'paid';
    else throw new DomainError('speech_not_configured', 503, 'No voice service is set up. Start the voice worker or add ELEVENLABS_API_KEY.');
  } else {
    provider = open ? 'open_source' : paid ? 'paid' : 'open_source';
    if (provider === 'open_source' && !open) throw new DomainError('speech_not_configured', 503, 'No voice service is set up.');
  }

  const requested = (input.voice ?? '').trim();
  if (provider === 'paid') {
    if (!paid) throw new DomainError('speech_source_unavailable', 503, 'Paid voices are not set up.');
    let voiceId = requested.replace(/^elevenlabs:/, '');
    if (!voiceId) {
      try {
        const list = await fetchElevenVoices();
        const same = list.find((v) => paidLang(v.language) === language) ?? list[0];
        voiceId = same?.id ?? '';
      } catch {
        voiceId = '';
      }
    }
    if (!voiceId) throw new DomainError('speech_voice_missing', 422, 'Pick a paid voice first.');
    try {
      const result = await elevenSpeech(voiceId, text);
      return { status: 'done', audio_mime: result.mime, audio_base64: result.buffer.toString('base64') };
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Paid voice could not make this audio.';
      throw new DomainError('speech_provider_error', 502, `ElevenLabs: ${message.slice(0, 240)}`);
    }
  }

  // Open-source voice: the local voice worker claims the job and sends back the WAV audio.
  let voiceName = requested.replace(/^kokoro:/, '');
  if (!KOKORO_VOICES.some((v) => v.voice === voiceName)) voiceName = pickKokoroVoice(language);
  const jobId = crypto.randomUUID();
  const now = new Date().toISOString();
  await client.query(
    `insert into media_jobs (id, tenant_id, kind, status, provider, input_text, input_json, created_at, updated_at)
     values ($1, $2, 'speech', 'queued', 'self_hosted', $3, $4, $5, $5)`,
    [jobId, tenantId, text.slice(0, 1500), JSON.stringify({ purpose: 'quick_speech', engine: 'kokoro', voice: voiceName, language }), now],
  );
  return { status: 'queued', job_id: jobId };
}

export async function getQuickSpeech(client: Db, tenantId: string, jobId: string): Promise<QuickSpeechResult> {
  const res = await client.query(
    `select status, error, output_mime, output_audio from media_jobs
      where id = $1 and tenant_id = $2 and kind = 'speech' and input_json like '%"purpose":"quick_speech"%' limit 1`,
    [jobId, tenantId],
  );
  const row = res.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Speech job not found.');
  const status = String(row.status);
  if (status === 'done' && row.output_audio) {
    return {
      status: 'done',
      audio_mime: String(row.output_mime ?? 'audio/wav'),
      audio_base64: String(row.output_audio),
    };
  }
  if (status === 'failed' || status === 'canceled') {
    return { status: 'failed', error: String(row.error ?? 'The voice worker could not make this audio.') };
  }
  return { status: 'queued', job_id: jobId };
}
