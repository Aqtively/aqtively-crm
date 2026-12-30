import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { callWindowForState } from './callWindow.js';
import { createMessageCampaign, messageWorkerToken } from './messages.js';
import { listMissedAppointments } from './appointments.js';
import type { JdiSettingsInput, JdiSendInput } from './schemas.js';

/**
 * Just Deliver It (JDI) ringless voicemail integration.
 *
 * Auth: JDI recommends exchanging the API token + account email for a JWT at
 * POST /api/auth/login. If that fails, the legacy API token is sent as
 * X-API-Token (the token must have the calling server IP approved in JDI).
 *
 * Ringless voicemail uses JDI campaigns. SMS is not in JDI's v2.3 API, so the
 * SMS half of a "both" send goes through the CRM's existing Twilio text queue
 * (message_jobs + message worker). JDI settings never store the token or email.
 */

const env = (name: string) => (process.env[name] ?? '').trim();
const uuid = () => crypto.randomUUID();
const JDI_BASE = () => (env('JDI_API_BASE_URL') || 'https://api.23.rvmpro.com').replace(/\/+$/, '');
const MAX_AUDIO_BYTES = 9 * 1024 * 1024;
const DEFAULT_VOICES = ['Rachel', 'Adam', 'Antoni', 'Bella', 'Elli', 'Josh', 'Arnold', 'Domi'];

export function jdiConfigured(): boolean {
  return Boolean(env('JDI_API_TOKEN'));
}

export function jdiSettingsConfigured(): { configured: boolean; email_set: boolean; base_url: string } {
  return { configured: Boolean(env('JDI_API_TOKEN') && env('JDI_EMAIL')), email_set: Boolean(env('JDI_EMAIL')), base_url: JDI_BASE() };
}

interface JdiResult {
  ok: boolean;
  status: number;
  data: any;
  errorCode?: string;
  errorMessage?: string;
}

let jwtCache: { token: string; expiresAt: number } | null = null;
let loginBlockedUntil = 0;

async function loginJwt(): Promise<string | null> {
  const token = env('JDI_API_TOKEN');
  const email = env('JDI_EMAIL');
  if (!token || !email) return null;
  if (jwtCache && jwtCache.expiresAt > Date.now()) return jwtCache.token;
  if (Date.now() < loginBlockedUntil) return null;
  try {
    const res = await fetch(`${JDI_BASE()}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, email }),
      signal: AbortSignal.timeout(20000),
    });
    const body = (await res.json().catch(() => ({}))) as any;
    const data = body?.data ?? {};
    const jwt = data.token || data.accessToken || data.access_token || data.jwt;
    if (res.ok && typeof jwt === 'string' && jwt.length > 10) {
      const ttlSec = Number(data.expiresIn ?? data.expires_in ?? 3600);
      jwtCache = { token: jwt, expiresAt: Date.now() + Math.max(60, ttlSec - 60) * 1000 };
      return jwt;
    }
    loginBlockedUntil = Date.now() + 60_000;
    return null;
  } catch {
    loginBlockedUntil = Date.now() + 60_000;
    return null;
  }
}

function friendlyJdiError(code: string | undefined, message: string | undefined): string {
  const msg = String(message || '').trim();
  const c = String(code || '');
  if (c === 'SOURCE_PENDING_APPROVAL' || msg.includes('SOURCE_PENDING_APPROVAL')) {
    const ipMatch = msg.match(/IP \(([^)]+)\)/);
    return `JDI needs you to approve this server IP${ipMatch ? ` (${ipMatch[1]})` : ''} in the JDI portal. Or save the email of your JDI account as JDI_EMAIL so the CRM can use JDI login without IP approval.`;
  }
  if (msg.includes('Invalid API token or email')) {
    return 'JDI login failed. Check that JDI_EMAIL is the email on your JDI account, or approve the server IP in the JDI portal for token access.';
  }
  if (c === 'UNAUTHORIZED' || c === 'Unauthorized') return 'JDI did not accept the API token. Check JDI_API_TOKEN and JDI_EMAIL.';
  return msg.slice(0, 300) || `JDI request failed${c ? ` (${c})` : ''}.`;
}

async function jdiCall(method: string, path: string, opts: { json?: unknown; form?: FormData } = {}): Promise<JdiResult> {
  const token = env('JDI_API_TOKEN');
  if (!token) return { ok: false, status: 503, data: null, errorCode: 'jdi_not_configured', errorMessage: 'Add JDI_API_TOKEN on the server to connect JDI.' };
  const jwt = await loginJwt();
  const headers: Record<string, string> = {};
  if (jwt) headers.Authorization = `Bearer ${jwt}`;
  else headers['X-API-Token'] = token;
  let body: any;
  if (opts.form) body = opts.form;
  else if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  try {
    const res = await fetch(`${JDI_BASE()}${path}`, { method, headers, body, signal: AbortSignal.timeout(30000) });
    const envelope = (await res.json().catch(() => ({}))) as any;
    if (res.ok && envelope?.success !== false) {
      return { ok: true, status: res.status, data: envelope?.data ?? envelope };
    }
    const err = envelope?.error ?? {};
    const code = err.code || envelope?.code || (res.ok ? undefined : `HTTP_${res.status}`);
    const message = err.message || envelope?.message || `JDI request failed with HTTP ${res.status}`;
    return {
      ok: false,
      status: res.status,
      data: envelope,
      errorCode: code,
      errorMessage: friendlyJdiError(code, message),
    };
  } catch (err) {
    return { ok: false, status: 502, data: null, errorCode: 'network_error', errorMessage: `Could not reach JDI: ${String((err as Error).message || 'network error').slice(0, 160)}` };
  }
}

function asList(data: any): any[] {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const key of ['items', 'audio', 'files', 'voices', 'campaigns', 'results', 'data']) {
    if (Array.isArray(data[key])) return data[key];
  }
  return [];
}

function findUrl(obj: any): string | null {
  if (!obj) return null;
  if (typeof obj === 'string') return /^https?:\/\//.test(obj) || obj.startsWith('/') || obj.startsWith('audio') ? obj : null;
  if (typeof obj !== 'object') return null;
  for (const key of ['url', 'audioUrl', 'audio_url', 'fileUrl', 'file_url', 'path']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key].trim();
  }
  for (const key of ['audio', 'file', 'data', 'result']) {
    const found = findUrl(obj[key]);
    if (found) return found;
  }
  return null;
}

function normalizeAudio(items: any[]): { id: string; name: string; url: string }[] {
  const out: { id: string; name: string; url: string }[] = [];
  for (const it of items) {
    if (!it) continue;
    if (typeof it === 'string') {
      out.push({ id: it, name: it, url: it });
      continue;
    }
    const url = String(it.url || it.fileUrl || it.audioUrl || it.audio_url || it.path || '').trim();
    if (!url) continue;
    const name = String(it.name || it.audioName || it.description || it.filename || url.split('/').pop() || 'Audio').trim();
    out.push({ id: String(it.id ?? it.audioId ?? url), name, url });
  }
  return out;
}

function normalizeVoices(items: any[]): string[] {
  const names: string[] = [];
  for (const it of items) {
    const name = typeof it === 'string' ? it : String(it?.name || it?.voice || it?.voiceName || it?.id || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

// ---------- settings ----------

export interface JdiSettingsRow {
  tenant_id: string;
  enabled: number;
  audio_source: 'own' | 'library' | 'tts';
  audio_url_en: string | null;
  audio_url_es: string | null;
  tts_text_en: string | null;
  tts_text_es: string | null;
  tts_voice_en: string | null;
  tts_voice_es: string | null;
  caller_ids: string | null;
  also_sms: number;
  sms_text_en: string | null;
  sms_text_es: string | null;
  timezone: string;
  start_time: string;
  stop_time: string;
  run_days: string;
  start_date: string | null;
  stop_date: string | null;
  throttle: number;
  lead_local_window: number;
  skip_dnc: number;
  skip_not_interested: number;
  cooldown_days: number;
  trigger_new_lead: number;
  trigger_new_lead_delay_minutes: number;
  trigger_stage_change: number;
  trigger_stage: string;
  trigger_stage_delay_minutes: number;
  trigger_appointment: number;
  trigger_appointment_minutes_before: number;
  trigger_missed: number;
  trigger_missed_delay_minutes: number;
  updated_at?: string;
}

const DEFAULT_SETTINGS: Omit<JdiSettingsRow, 'tenant_id'> = {
  enabled: 0,
  audio_source: 'own',
  audio_url_en: null,
  audio_url_es: null,
  tts_text_en: null,
  tts_text_es: null,
  tts_voice_en: 'Rachel',
  tts_voice_es: 'Rachel',
  caller_ids: null,
  also_sms: 0,
  sms_text_en: 'Hi {{first_name}}, this is a reminder about your life insurance appointment. Reply or call us back when you can.',
  sms_text_es: 'Hola {{first_name}}, le recordamos su cita de seguro de vida. Responda o llámenos cuando pueda.',
  timezone: 'America/New_York',
  start_time: '09:00',
  stop_time: '20:00',
  run_days: '1,2,3,4,5',
  start_date: null,
  stop_date: null,
  throttle: 600,
  lead_local_window: 0,
  skip_dnc: 1,
  skip_not_interested: 1,
  cooldown_days: 0,
  trigger_new_lead: 0,
  trigger_new_lead_delay_minutes: 0,
  trigger_stage_change: 0,
  trigger_stage: 'contact_attempted',
  trigger_stage_delay_minutes: 0,
  trigger_appointment: 0,
  trigger_appointment_minutes_before: 60,
  trigger_missed: 0,
  trigger_missed_delay_minutes: 0,
};

export function publicJdiSettings(row: JdiSettingsRow) {
  return {
    ...row,
    enabled: Boolean(row.enabled),
    also_sms: Boolean(row.also_sms),
    lead_local_window: Boolean(row.lead_local_window),
    skip_dnc: Boolean(row.skip_dnc),
    skip_not_interested: Boolean(row.skip_not_interested),
    trigger_new_lead: Boolean(row.trigger_new_lead),
    trigger_stage_change: Boolean(row.trigger_stage_change),
    trigger_appointment: Boolean(row.trigger_appointment),
    trigger_missed: Boolean(row.trigger_missed),
  };
}

export async function getJdiSettingsRow(client: Db, tenantId: string): Promise<JdiSettingsRow> {
  const res = await client.query('select * from jdi_settings where tenant_id = $1 limit 1', [tenantId]);
  if (res.rows[0]) return res.rows[0] as JdiSettingsRow;
  return { tenant_id: tenantId, ...DEFAULT_SETTINGS };
}

export async function updateJdiSettings(client: Db, tenantId: string, input: JdiSettingsInput, ip?: string | null): Promise<ReturnType<typeof publicJdiSettings>> {
  const cur = await getJdiSettingsRow(client, tenantId);
  await client.query('insert into jdi_settings (tenant_id) values ($1) on conflict (tenant_id) do nothing', [tenantId]);
  const pick = <K extends keyof JdiSettingsRow>(key: K, def: JdiSettingsRow[K]): JdiSettingsRow[K] =>
    (input as Record<string, unknown>)[key as string] !== undefined ? ((input as Record<string, unknown>)[key as string] as JdiSettingsRow[K]) : def;
  const bool = (v: unknown, def: number) => (v === undefined ? def : v ? 1 : 0);
  const next = {
    enabled: bool(input.enabled, cur.enabled),
    audio_source: pick('audio_source', cur.audio_source),
    audio_url_en: pick('audio_url_en', cur.audio_url_en),
    audio_url_es: pick('audio_url_es', cur.audio_url_es),
    tts_text_en: pick('tts_text_en', cur.tts_text_en),
    tts_text_es: pick('tts_text_es', cur.tts_text_es),
    tts_voice_en: pick('tts_voice_en', cur.tts_voice_en),
    tts_voice_es: pick('tts_voice_es', cur.tts_voice_es),
    caller_ids: pick('caller_ids', cur.caller_ids),
    also_sms: bool(input.also_sms, cur.also_sms),
    sms_text_en: pick('sms_text_en', cur.sms_text_en),
    sms_text_es: pick('sms_text_es', cur.sms_text_es),
    timezone: pick('timezone', cur.timezone),
    start_time: pick('start_time', cur.start_time),
    stop_time: pick('stop_time', cur.stop_time),
    run_days: pick('run_days', cur.run_days),
    start_date: pick('start_date', cur.start_date),
    stop_date: pick('stop_date', cur.stop_date),
    throttle: pick('throttle', cur.throttle),
    lead_local_window: bool(input.lead_local_window, cur.lead_local_window),
    skip_dnc: bool(input.skip_dnc, cur.skip_dnc),
    skip_not_interested: bool(input.skip_not_interested, cur.skip_not_interested),
    cooldown_days: pick('cooldown_days', cur.cooldown_days),
    trigger_new_lead: bool(input.trigger_new_lead, cur.trigger_new_lead),
    trigger_new_lead_delay_minutes: pick('trigger_new_lead_delay_minutes', cur.trigger_new_lead_delay_minutes),
    trigger_stage_change: bool(input.trigger_stage_change, cur.trigger_stage_change),
    trigger_stage: pick('trigger_stage', cur.trigger_stage),
    trigger_stage_delay_minutes: pick('trigger_stage_delay_minutes', cur.trigger_stage_delay_minutes),
    trigger_appointment: bool(input.trigger_appointment, cur.trigger_appointment),
    trigger_appointment_minutes_before: pick('trigger_appointment_minutes_before', cur.trigger_appointment_minutes_before),
    trigger_missed: bool(input.trigger_missed, cur.trigger_missed),
    trigger_missed_delay_minutes: pick('trigger_missed_delay_minutes', cur.trigger_missed_delay_minutes),
  };
  const now = new Date().toISOString();
  await client.query(
    `update jdi_settings set
       enabled = $2, audio_source = $3, audio_url_en = $4, audio_url_es = $5,
       tts_text_en = $6, tts_text_es = $7, tts_voice_en = $8, tts_voice_es = $9,
       caller_ids = $10, also_sms = $11, sms_text_en = $12, sms_text_es = $13,
       timezone = $14, start_time = $15, stop_time = $16, run_days = $17, start_date = $18, stop_date = $19,
       throttle = $20, lead_local_window = $21, skip_dnc = $22, skip_not_interested = $23, cooldown_days = $24,
       trigger_new_lead = $25, trigger_new_lead_delay_minutes = $26,
       trigger_stage_change = $27, trigger_stage = $28, trigger_stage_delay_minutes = $29,
       trigger_appointment = $30, trigger_appointment_minutes_before = $31,
       trigger_missed = $32, trigger_missed_delay_minutes = $33, updated_at = $34
     where tenant_id = $1`,
    [
      tenantId, next.enabled, next.audio_source, next.audio_url_en, next.audio_url_es,
      next.tts_text_en, next.tts_text_es, next.tts_voice_en, next.tts_voice_es,
      next.caller_ids, next.also_sms, next.sms_text_en, next.sms_text_es,
      next.timezone, next.start_time, next.stop_time, next.run_days, next.start_date, next.stop_date,
      next.throttle, next.lead_local_window, next.skip_dnc, next.skip_not_interested, next.cooldown_days,
      next.trigger_new_lead, next.trigger_new_lead_delay_minutes,
      next.trigger_stage_change, next.trigger_stage, next.trigger_stage_delay_minutes,
      next.trigger_appointment, next.trigger_appointment_minutes_before,
      next.trigger_missed, next.trigger_missed_delay_minutes, now,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'system', null, 'jdi.settings_updated', 'jdi_settings', $1, $2, $3)`,
    [tenantId, JSON.stringify({ enabled: Boolean(next.enabled), audio_source: next.audio_source, trigger_new_lead: Boolean(next.trigger_new_lead), trigger_stage_change: Boolean(next.trigger_stage_change), trigger_appointment: Boolean(next.trigger_appointment), trigger_missed: Boolean(next.trigger_missed) }), ip ?? null],
  );
  return publicJdiSettings({ tenant_id: tenantId, ...next, updated_at: now });
}

// ---------- audio ----------

async function storeAudioUrl(client: Db, tenantId: string, language: 'en' | 'es', url: string, source: JdiSettingsRow['audio_source']): Promise<void> {
  await client.query('insert into jdi_settings (tenant_id) values ($1) on conflict (tenant_id) do nothing', [tenantId]);
  const col = language === 'es' ? 'audio_url_es' : 'audio_url_en';
  await client.query(`update jdi_settings set ${col} = $2, audio_source = $3, updated_at = $4 where tenant_id = $1`, [
    tenantId, url, source, new Date().toISOString(),
  ]);
}

export async function uploadJdiAudio(client: Db, tenantId: string, input: { language: 'en' | 'es'; filename: string; data_base64: string }): Promise<{ url: string }> {
  const raw = String(input.data_base64 || '').replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(raw, 'base64');
  if (!buf.length) throw new DomainError('audio_empty', 422, 'The audio file is empty.');
  if (buf.length > MAX_AUDIO_BYTES) throw new DomainError('audio_too_big', 422, 'Audio must be 9 MB or less.');
  const name = String(input.filename || 'audio.mp3').replace(/[^\w.\- ]+/g, '_').slice(0, 80);
  const ext = name.split('.').pop()?.toLowerCase() ?? 'mp3';
  const type = ext === 'wav' ? 'audio/wav' : ext === 'm4a' ? 'audio/mp4' : ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg';
  const form = new FormData();
  form.append('file', new Blob([buf], { type }), name);
  form.append('description', `Aqtively ${input.language === 'es' ? 'Spanish' : 'English'} voicemail`);
  const res = await jdiCall('POST', '/api/audio/upload', { form });
  if (!res.ok) throw new DomainError(res.errorCode || 'jdi_error', 502, res.errorMessage || 'JDI audio upload failed.');
  let url = findUrl(res.data);
  if (!url) {
    const list = await jdiCall('GET', '/api/audio?limit=20');
    const found = normalizeAudio(asList(list.data)).find((a) => a.name.includes(name) || name.includes(a.name));
    url = found?.url ?? null;
  }
  if (!url) throw new DomainError('jdi_audio_url_missing', 502, 'JDI accepted the upload but did not return the audio URL. Open the JDI portal to pick the audio from the library.');
  await storeAudioUrl(client, tenantId, input.language, url, 'own');
  return { url };
}

export async function generateJdiTts(client: Db, tenantId: string, input: { language: 'en' | 'es'; text: string; voice?: string | null }): Promise<{ url: string }> {
  const text = String(input.text || '').trim();
  if (text.length < 10) throw new DomainError('tts_text_required', 422, 'Write at least 10 characters for the JDI voice message.');
  const name = `Aqtively ${input.language === 'es' ? 'ES' : 'EN'} ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
  const res = await jdiCall('POST', '/api/audio/tts', { json: { text, name, voice: input.voice || 'Rachel' } });
  if (!res.ok) throw new DomainError(res.errorCode || 'jdi_error', 502, res.errorMessage || 'JDI text-to-speech failed.');
  let url = findUrl(res.data);
  if (!url) {
    const list = await jdiCall('GET', '/api/audio?limit=20');
    const found = normalizeAudio(asList(list.data)).find((a) => a.name === name || a.name.includes(name));
    url = found?.url ?? null;
  }
  if (!url) throw new DomainError('jdi_audio_url_missing', 502, 'JDI generated the audio but did not return the URL. Pick it from the JDI audio library.');
  await storeAudioUrl(client, tenantId, input.language, url, 'tts');
  const colText = input.language === 'es' ? 'tts_text_es' : 'tts_text_en';
  const colVoice = input.language === 'es' ? 'tts_voice_es' : 'tts_voice_en';
  await client.query(`update jdi_settings set ${colText} = $2, ${colVoice} = $3, updated_at = $4 where tenant_id = $1`, [
    tenantId, text, input.voice || 'Rachel', new Date().toISOString(),
  ]);
  return { url };
}

// ---------- status ----------

export async function getJdiStatus(client: Db, tenantId: string) {
  const settingsRow = await getJdiSettingsRow(client, tenantId);
  const auth = jdiSettingsConfigured();
  let connected = false;
  let authError: string | null = null;
  let audio: { id: string; name: string; url: string }[] = [];
  let voices: string[] = [];
  if (jdiConfigured()) {
    const res = await jdiCall('GET', '/api/audio?limit=100');
    if (res.ok) {
      connected = true;
      audio = normalizeAudio(asList(res.data));
      const v = await jdiCall('GET', '/api/audio/tts/voices');
      if (v.ok) voices = normalizeVoices(asList(v.data));
    } else {
      authError = res.errorMessage || 'JDI connection failed.';
    }
  } else {
    authError = 'JDI is not set up on the server. Add JDI_API_TOKEN (and JDI_EMAIL) to the CRM environment.';
  }
  if (voices.length === 0) voices = DEFAULT_VOICES;
  const sendsRes = await client.query(
    `select s.*, trim(p.first_name || ' ' || p.last_name) as lead_name
       from jdi_sends s
       left join leads l on l.id = s.lead_id and l.tenant_id = s.tenant_id
       left join persons p on p.id = l.person_id
      where s.tenant_id = $1
      order by s.created_at desc limit 60`,
    [tenantId],
  );
  return {
    configured: jdiConfigured(),
    auth,
    connected,
    auth_error: authError,
    settings: publicJdiSettings(settingsRow),
    audio_library: audio,
    voices,
    sends: sendsRes.rows,
    sms: {
      configured: Boolean(messageWorkerToken()),
      env: 'MESSAGE_WORKER_TOKEN',
      note: 'JDI has no outbound SMS endpoint in API 2.3. Texts use the CRM text queue (Twilio + message worker).',
    },
  };
}

// ---------- sending ----------

function renderTemplate(tpl: string, lead: { first_name?: string | null; last_name?: string | null; email?: string | null }): string {
  return tpl
    .replace(/\{\{\s*first_name\s*\}\}/g, String(lead.first_name ?? '').trim())
    .replace(/\{\{\s*last_name\s*\}\}/g, String(lead.last_name ?? '').trim())
    .replace(/\{\{\s*email\s*\}\}/g, String(lead.email ?? '').trim())
    .trim();
}

interface LeadForJdi {
  id: string;
  person_id: string;
  status: string;
  language: string | null;
  not_interested: number;
  do_not_contact: number;
  deleted_at: string | null;
  dnc: number;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone_e164: string | null;
  state: string | null;
}

async function leadForJdi(client: Db, tenantId: string, leadId: string): Promise<LeadForJdi | null> {
  const res = await client.query(
    `select l.id, l.person_id, l.status, l.language, l.not_interested, l.do_not_contact, l.deleted_at,
            p.dnc, p.first_name, p.last_name, p.email, p.phone_e164, p.state
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 limit 1`,
    [leadId, tenantId],
  );
  return (res.rows[0] as LeadForJdi | undefined) ?? null;
}

function parseCallerIds(raw: string | null): string[] {
  return String(raw || '')
    .split(/[,\s;]+/)
    .map((s) => s.replace(/[^\d+]/g, ''))
    .filter((s) => s.length >= 10)
    .slice(0, 20);
}

function audioFor(settings: JdiSettingsRow, language: string): string | null {
  if (language === 'es') return (settings.audio_url_es || settings.audio_url_en || '').trim() || null;
  return (settings.audio_url_en || settings.audio_url_es || '').trim() || null;
}

export interface JdiSendResult {
  scheduled: { id: string; lead_id: string; lead_name: string; channel: string; language: string; scheduled_at: string }[];
  skipped: { lead_id: string; name?: string; reason: string }[];
}

export async function createJdiSends(
  client: Db,
  tenantId: string,
  leadIds: string[],
  opts: { trigger: 'manual' | 'new_lead' | 'stage_change' | 'appointment' | 'missed'; scheduled_at?: string | null; channel?: 'voicemail' | 'sms' | 'both'; dedupe_key?: string | null },
  userId: string | null,
  ip?: string | null,
): Promise<JdiSendResult> {
  const settings = await getJdiSettingsRow(client, tenantId);
  const now = Date.now();
  const ids = Array.from(new Set(leadIds)).slice(0, 500);
  const scheduled: JdiSendResult['scheduled'] = [];
  const skipped: JdiSendResult['skipped'] = [];

  for (const leadId of ids) {
    const lead = await leadForJdi(client, tenantId, leadId);
    if (!lead || lead.deleted_at) {
      skipped.push({ lead_id: leadId, reason: 'not_found' });
      continue;
    }
    const name = `${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim() || 'Lead';
    if (!lead.phone_e164) {
      skipped.push({ lead_id: leadId, name, reason: 'no_phone' });
      continue;
    }
    if (settings.skip_dnc && (lead.do_not_contact || lead.dnc)) {
      skipped.push({ lead_id: leadId, name, reason: 'do_not_contact' });
      continue;
    }
    if (settings.skip_not_interested && lead.not_interested) {
      skipped.push({ lead_id: leadId, name, reason: 'not_interested' });
      continue;
    }
    const sup = await client.query(
      "select 1 from suppression_list where tenant_id = $1 and kind = 'phone' and value_normalized = $2 limit 1",
      [tenantId, lead.phone_e164],
    );
    if (sup.rows[0]) {
      skipped.push({ lead_id: leadId, name, reason: 'suppressed' });
      continue;
    }
    if (opts.dedupe_key) {
      const dup = await client.query('select id from jdi_sends where tenant_id = $1 and dedupe_key = $2 limit 1', [tenantId, opts.dedupe_key]);
      if (dup.rows[0]) {
        skipped.push({ lead_id: leadId, name, reason: 'duplicate' });
        continue;
      }
    }
    const active = await client.query(
      "select id from jdi_sends where tenant_id = $1 and lead_id = $2 and status in ('scheduled', 'queued', 'started', 'paused') limit 1",
      [tenantId, leadId],
    );
    if (active.rows[0]) {
      skipped.push({ lead_id: leadId, name, reason: 'already_active' });
      continue;
    }
    if (settings.cooldown_days > 0) {
      const since = new Date(now - settings.cooldown_days * 86400_000).toISOString();
      const recent = await client.query(
        "select id from jdi_sends where tenant_id = $1 and lead_id = $2 and status in ('started', 'partial', 'queued') and created_at >= $3 limit 1",
        [tenantId, leadId, since],
      );
      if (recent.rows[0]) {
        skipped.push({ lead_id: leadId, name, reason: 'cooldown' });
        continue;
      }
    }

    const language = lead.language === 'es' ? 'es' : 'en';
    const channel = opts.channel ?? (settings.also_sms ? 'both' : 'voicemail');
    let audioUrl: string | null = null;
    let callerIds: string[] = [];
    if (channel === 'voicemail' || channel === 'both') {
      audioUrl = audioFor(settings, language);
      if (!audioUrl) {
        skipped.push({ lead_id: leadId, name, reason: 'no_audio' });
        continue;
      }
      callerIds = parseCallerIds(settings.caller_ids);
      if (callerIds.length === 0) {
        skipped.push({ lead_id: leadId, name, reason: 'no_caller_id' });
        continue;
      }
    }
    let whenMs = opts.scheduled_at ? Date.parse(opts.scheduled_at) : now;
    if (!Number.isFinite(whenMs)) whenMs = now;
    if (opts.trigger === 'manual' && whenMs < now - 60_000) whenMs = now;
    // Automatic triggers wait for the next open send window; manual scheduled sends keep their time and
    // are moved to the next window when they come due outside it.
    const whenIso = new Date(whenMs).toISOString();
    const id = uuid();
    await client.query(
      `insert into jdi_sends (id, tenant_id, lead_id, person_id, trigger, channel, language,
                              lead_name, phone, audio_url, caller_ids, status, scheduled_at, dedupe_key, created_by, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'scheduled', $12, $13, $14, $15, $15)`,
      [
        id, tenantId, lead.id, lead.person_id, opts.trigger, channel, language,
        name, lead.phone_e164, audioUrl, callerIds.join(','), whenIso, opts.dedupe_key ?? null, userId, new Date().toISOString(),
      ],
    );
    scheduled.push({ id, lead_id: lead.id, lead_name: name, channel, language, scheduled_at: whenIso });
    if (userId) {
      await client.query(
        `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at, actor_user_id)
         values ($1, $2, $3, $4, 'system', $5, $6, $7, $8)`,
        [
          uuid(), tenantId, lead.id, lead.person_id,
          `JDI ${channel === 'sms' ? 'text' : channel === 'both' ? 'voicemail + text' : 'voicemail'} ${opts.trigger === 'manual' && whenMs <= now + 60_000 ? 'sent' : 'scheduled'}`,
          JSON.stringify({ jdi_send_id: id, channel, language, scheduled_at: whenIso, trigger: opts.trigger }),
          whenIso, userId,
        ],
      );
    }
  }
  if (scheduled.length > 0 && userId) {
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'user', $2, 'jdi.sends_created', 'jdi_send', $3, $4, $5)`,
      [tenantId, userId, scheduled[0].id, JSON.stringify({ trigger: opts.trigger, count: scheduled.length, skipped: skipped.length }), ip ?? null],
    );
  }
  return { scheduled, skipped };
}

// ---------- send window ----------

const TZ_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function tzLocal(date: Date, timezone: string): { dateStr: string; minutes: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const hour = Number(get('hour')) % 24;
    const minute = Number(get('minute'));
    const day = TZ_WEEKDAYS.indexOf(get('weekday'));
    return { dateStr: `${get('year')}-${get('month')}-${get('day')}`, minutes: hour * 60 + minute, day: day < 0 ? date.getUTCDay() : day };
  } catch {
    return { dateStr: date.toISOString().slice(0, 10), minutes: date.getUTCHours() * 60 + date.getUTCMinutes(), day: date.getUTCDay() };
  }
}

function toMinutes(hhmm: string): number {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function withinWindow(settings: JdiSettingsRow, leadState: string | null, date: Date): boolean {
  const local = tzLocal(date, settings.timezone || 'America/New_York');
  if (settings.start_date && local.dateStr < settings.start_date) return false;
  if (settings.stop_date && local.dateStr > settings.stop_date) return false;
  const days = String(settings.run_days || '0,1,2,3,4,5,6').split(',').map((s) => Number(s.trim()));
  if (!days.includes(local.day)) return false;
  const start = toMinutes(settings.start_time);
  const stop = toMinutes(settings.stop_time);
  if (local.minutes < start || local.minutes >= stop) return false;
  if (settings.lead_local_window && leadState) {
    const win = callWindowForState(leadState, date);
    if (!win.call_ok) return false;
  }
  return true;
}

function nextWindow(settings: JdiSettingsRow, leadState: string | null, from: Date): Date {
  if (withinWindow(settings, leadState, from)) return from;
  const step = 15 * 60_000;
  let ms = Math.ceil(from.getTime() / step) * step;
  for (let i = 0; i < 14 * 96; i += 1) {
    const d = new Date(ms);
    if (withinWindow(settings, leadState, d)) return d;
    ms += step;
  }
  return from;
}

// ---------- processing ----------

function campaignName(leadName: string, id: string): string {
  const clean = leadName.replace(/[^A-Za-z0-9 ]+/g, '').trim();
  const suffix = id.slice(0, 4).toUpperCase();
  return (`Aq ${clean}`.trim().slice(0, 20) + ` ${suffix}`).trim().slice(0, 25);
}

function campaignLocal(settings: JdiSettingsRow, date: Date): { dateStr: string; hhmm: string } {
  const local = tzLocal(date, settings.timezone || 'America/New_York');
  const h = Math.floor(local.minutes / 60);
  const m = local.minutes % 60;
  return { dateStr: local.dateStr, hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
}

export async function processDueJdiSends(client: Db, tenantId: string, nowIso: string = new Date().toISOString()): Promise<void> {
  const settings = await getJdiSettingsRow(client, tenantId);
  const due = await client.query(
    "select * from jdi_sends where tenant_id = $1 and status = 'scheduled' and scheduled_at <= $2 order by scheduled_at asc limit 20",
    [tenantId, nowIso],
  );
  const now = new Date(nowIso);

  for (const row of due.rows) {
    const stamp = new Date().toISOString();
    const lead = row.lead_id ? await leadForJdi(client, tenantId, String(row.lead_id)) : null;
    if (!lead || lead.deleted_at) {
      await client.query("update jdi_sends set status = 'canceled', error = 'Lead not found', updated_at = $3 where id = $1 and tenant_id = $2", [row.id, tenantId, stamp]);
      continue;
    }
    if (!lead.phone_e164 || (settings.skip_dnc && (lead.do_not_contact || lead.dnc)) || (settings.skip_not_interested && lead.not_interested)) {
      await client.query("update jdi_sends set status = 'canceled', error = 'Lead is no longer eligible', updated_at = $3 where id = $1 and tenant_id = $2", [row.id, tenantId, stamp]);
      continue;
    }
    const openAt = nextWindow(settings, lead.state, now);
    if (openAt.getTime() > now.getTime() + 60_000) {
      await client.query('update jdi_sends set scheduled_at = $3, updated_at = $4 where id = $1 and tenant_id = $2 and status = $5', [
        row.id, tenantId, openAt.toISOString(), stamp, 'scheduled',
      ]);
      continue;
    }
    const claimed = await client.query(
      "update jdi_sends set status = 'queued', updated_at = $3 where id = $1 and tenant_id = $2 and status = 'scheduled' returning id",
      [row.id, tenantId, stamp],
    );
    if (!claimed.rows[0]) continue;

    const channel = String(row.channel || 'voicemail');
    const language = row.language === 'es' ? 'es' : 'en';
    const errors: string[] = [];
    let campaignId: string | null = null;
    let campaignTitle: string | null = null;
    let voiceOk = false;
    let smsOk = false;
    let smsJobId: string | null = null;
    let smsStatus: string | null = null;
    let responseJson: any = null;

    if (channel === 'voicemail' || channel === 'both') {
      const callers = parseCallerIds(row.caller_ids || settings.caller_ids);
      const audioUrl = row.audio_url || audioFor(settings, language);
      if (!audioUrl || callers.length === 0) {
        errors.push(!audioUrl ? 'No audio file for this language.' : 'No caller ID number.');
      } else {
        campaignTitle = campaignName(String(row.lead_name || 'Lead'), String(row.id));
        const local = campaignLocal(settings, new Date());
        const payload: Record<string, unknown> = {
          cName: campaignTitle,
          cWav: audioUrl,
          cCallback: callers,
          cNumbers: [lead.phone_e164],
          cStartDate: local.dateStr,
          cStartTime: local.hhmm,
          cStopTime: settings.stop_time || '20:00',
          cRunDays: settings.run_days || '0,1,2,3,4,5,6',
          cThrottle: settings.throttle || 600,
          cTimezone: settings.timezone || 'America/New_York',
          cStart: true,
        };
        if (settings.stop_date) payload.cStopDate = settings.stop_date;
        if (settings.lead_local_window) payload.cStateCheck = true;
        const res = await jdiCall('POST', '/api/campaigns', { json: payload });
        if (res.ok) {
          voiceOk = true;
          responseJson = res.data;
          campaignId = res.data?.cId != null ? String(res.data.cId) : res.data?.id != null ? String(res.data.id) : null;
          campaignTitle = res.data?.cName ? String(res.data.cName) : campaignTitle;
        } else {
          errors.push(`Voicemail: ${res.errorMessage || 'JDI campaign failed.'}`);
        }
      }
    }

    if (channel === 'sms' || channel === 'both') {
      const template = language === 'es'
        ? (settings.sms_text_es || DEFAULT_SETTINGS.sms_text_es || '')
        : (settings.sms_text_en || DEFAULT_SETTINGS.sms_text_en || '');
      const body = renderTemplate(template, lead);
      let uid = row.created_by ? String(row.created_by) : '';
      if (!uid) {
        const u = await client.query("select id from users where tenant_id = $1 and is_active = 1 and role in ('owner','admin') order by created_at asc limit 1", [tenantId]);
        uid = String(u.rows[0]?.id ?? '');
      }
      if (!uid) {
        errors.push('Text: no active CRM user to queue the text.');
      } else {
        try {
          const result = await createMessageCampaign(client, tenantId, { channel: 'sms', body, lead_ids: [lead.id] }, uid, null);
          if (result.queued[0]) {
            smsOk = true;
            smsJobId = result.queued[0].job_id;
            smsStatus = 'queued';
          } else {
            const reason = result.skipped[0]?.reason ?? 'not_eligible';
            smsStatus = reason;
            errors.push(`Text skipped: ${reason}`);
          }
        } catch (err) {
          smsStatus = 'failed';
          errors.push(`Text: ${String((err as Error).message || 'could not queue text').slice(0, 160)}`);
        }
      }
    }

    let status: string;
    if (channel === 'voicemail') status = voiceOk ? 'started' : 'failed';
    else if (channel === 'sms') status = smsOk ? 'queued' : 'failed';
    else status = voiceOk && smsOk ? 'started' : voiceOk || smsOk ? 'partial' : 'failed';
    const doneStamp = new Date().toISOString();
    await client.query(
      `update jdi_sends
          set status = $3, jdi_campaign_id = $4, jdi_campaign_name = $5, sms_job_id = $6, sms_status = $7,
              error = $8, response_json = $9, updated_at = $10
        where id = $1 and tenant_id = $2`,
      [
        row.id, tenantId, status, campaignId, campaignTitle, smsJobId, smsStatus,
        errors.length ? errors.join(' | ').slice(0, 1000) : null,
        responseJson ? JSON.stringify(responseJson) : null, doneStamp,
      ],
    );
    if (row.lead_id) {
      await client.query(
        `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at, actor_user_id)
         values ($1, $2, $3, $4, 'system', $5, $6, $7, $8)`,
        [
          uuid(), tenantId, lead.id, lead.person_id,
          status === 'failed' ? 'JDI send failed' : `JDI send ${status}`,
          JSON.stringify({ jdi_send_id: row.id, channel, status, campaign_id: campaignId, sms_status: smsStatus, error: errors.join(' | ') || null }),
          doneStamp, row.created_by ?? null,
        ],
      );
    }
    if (status === 'started' || status === 'partial') {
      await client.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
         values ($1, 'system', null, 'jdi.send_processed', 'jdi_send', $2, $3, null)`,
        [tenantId, row.id, JSON.stringify({ status, campaign_id: campaignId, sms_status: smsStatus })],
      );
    }
  }
}

export async function actOnJdiSend(client: Db, tenantId: string, sendId: string, action: 'pause' | 'resume' | 'stop'): Promise<{ ok: boolean; status: string; message?: string }> {
  const res = await client.query('select * from jdi_sends where id = $1 and tenant_id = $2 limit 1', [sendId, tenantId]);
  const row = res.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Send not found.');
  if (!row.jdi_campaign_id) throw new DomainError('no_campaign', 422, 'This send has no JDI campaign to change.');
  const pathAction = action === 'resume' ? 'start' : action;
  const r = await jdiCall('POST', `/api/campaigns/${pathAction}/${encodeURIComponent(String(row.jdi_campaign_id))}`);
  if (!r.ok) throw new DomainError(r.errorCode || 'jdi_error', 502, r.errorMessage || 'JDI campaign action failed.');
  const nextStatus = action === 'pause' ? 'paused' : action === 'resume' ? 'started' : 'stopped';
  const now = new Date().toISOString();
  await client.query('update jdi_sends set status = $3, error = null, updated_at = $4 where id = $1 and tenant_id = $2', [sendId, tenantId, nextStatus, now]);
  if (action === 'stop' && row.sms_job_id) {
    await client.query(
      "update message_jobs set status = 'canceled', error = 'JDI send stopped', updated_at = $3 where id = $1 and tenant_id = $2 and status in ('queued', 'claimed')",
      [row.sms_job_id, tenantId, now],
    );
  }
  return { ok: true, status: nextStatus };
}

// ---------- automatic triggers ----------

export async function triggerJdiNewLead(client: Db, tenantId: string, leadId: string): Promise<void> {
  const settings = await getJdiSettingsRow(client, tenantId);
  if (!settings.enabled || !settings.trigger_new_lead) return;
  await createJdiSends(client, tenantId, [leadId], {
    trigger: 'new_lead',
    scheduled_at: new Date(Date.now() + Number(settings.trigger_new_lead_delay_minutes || 0) * 60_000).toISOString(),
    dedupe_key: `new:${leadId}`,
  }, null);
}

export async function triggerJdiStageChange(client: Db, tenantId: string, leadId: string, newStage: string, userId?: string | null): Promise<void> {
  const settings = await getJdiSettingsRow(client, tenantId);
  if (!settings.enabled || !settings.trigger_stage_change || settings.trigger_stage !== newStage) return;
  await createJdiSends(client, tenantId, [leadId], {
    trigger: 'stage_change',
    scheduled_at: new Date(Date.now() + Number(settings.trigger_stage_delay_minutes || 0) * 60_000).toISOString(),
    dedupe_key: `stage:${leadId}:${newStage}`,
  }, userId ?? null);
}

export async function triggerJdiAppointment(client: Db, tenantId: string, leadId: string, eventId: string, startsAt: string): Promise<void> {
  const settings = await getJdiSettingsRow(client, tenantId);
  if (!settings.enabled || !settings.trigger_appointment) return;
  const startMs = Date.parse(startsAt);
  if (!Number.isFinite(startMs) || startMs <= Date.now()) return;
  const dueMs = Math.max(Date.now(), startMs - Number(settings.trigger_appointment_minutes_before || 0) * 60_000);
  await createJdiSends(client, tenantId, [leadId], {
    trigger: 'appointment',
    scheduled_at: new Date(dueMs).toISOString(),
    dedupe_key: `appt:${eventId}:${startsAt}`,
  }, null);
}

export async function syncJdiMissedTriggers(client: Db, tenantId: string): Promise<void> {
  const settings = await getJdiSettingsRow(client, tenantId);
  if (!settings.enabled || !settings.trigger_missed) return;
  const missed = await listMissedAppointments(client, tenantId);
  for (const m of missed) {
    await createJdiSends(client, tenantId, [m.lead_id], {
      trigger: 'missed',
      scheduled_at: new Date(Date.now() + Number(settings.trigger_missed_delay_minutes || 0) * 60_000).toISOString(),
      dedupe_key: `missed:${m.id}`,
    }, null);
  }
}
