#!/usr/bin/env node
/**
 * Aqtively CRM — message worker (texts and voice drops).
 *
 * Runs on your own machine or VPS. It polls the CRM for the next text or voice drop
 * and sends it through Telnyx or Twilio. Provider keys stay here, not in the CRM database.
 *
 * Telnyx (used when all four are set):
 *   TELNYX_API_KEY              Telnyx API key
 *   TELNYX_ACCOUNT_SID          Telnyx account UUID
 *   TELNYX_TEXML_APP_ID         TeXML application ID
 *   TELNYX_PHONE_NUMBER         your Telnyx number in E.164, e.g. +18135550100
 *   TELNYX_MESSAGING_PROFILE_ID optional, sent with SMS
 * Twilio (fallback when Telnyx is not complete):
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER (or MESSAGE_FROM_NUMBER)
 * Shared:
 *   CRM_URL                     e.g. https://crm.aqtively.com
 *   CRM_MESSAGE_WORKER_TOKEN    same value as MESSAGE_WORKER_TOKEN on the CRM
 *   MESSAGE_POLL_MS             optional, default 15000
 *   VOICE_NAME                  optional voice, default Polly.Joanna
 *   VOICE_LANG                  optional language, default en-US
 *
 * Needs Node 20 or later (uses fetch). No npm packages.
 */
import { pathToFileURL } from 'node:url';

const env = (name) => (process.env[name] || '').trim();
const CRM_URL = (env('CRM_URL') || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const TOKEN = env('CRM_MESSAGE_WORKER_TOKEN') || env('MESSAGE_WORKER_TOKEN');
const POLL_MS = Math.max(3000, Number(env('MESSAGE_POLL_MS') || 15000));
const WORKER_ID = env('MESSAGE_WORKER_ID') || `message-worker-${process.pid}`;

/** Pick Telnyx when its four settings exist, else Twilio when its three exist. */
export function readConfig() {
  const voiceName = env('VOICE_NAME') || 'Polly.Joanna';
  const voiceLang = env('VOICE_LANG') || 'en-US';

  const telnyxApiKey = env('TELNYX_API_KEY');
  const telnyxAccountSid = env('TELNYX_ACCOUNT_SID');
  const telnyxAppId = env('TELNYX_TEXML_APP_ID');
  const telnyxFrom = env('TELNYX_PHONE_NUMBER');
  if (telnyxApiKey && telnyxAccountSid && telnyxAppId && telnyxFrom) {
    return {
      provider: 'telnyx',
      from: telnyxFrom,
      apiKey: telnyxApiKey,
      accountSid: telnyxAccountSid,
      appId: telnyxAppId,
      messagingProfileId: env('TELNYX_MESSAGING_PROFILE_ID'),
      voiceName,
      voiceLang,
    };
  }

  const sid = env('TWILIO_ACCOUNT_SID');
  const auth = env('TWILIO_AUTH_TOKEN');
  const from = env('TWILIO_FROM_NUMBER') || env('MESSAGE_FROM_NUMBER');
  if (sid && auth && from) {
    return { provider: 'twilio', from, sid, auth, voiceName, voiceLang };
  }
  return null;
}

function xmlEscape(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function telnyxError(data, fallback) {
  const first = data && Array.isArray(data.errors) ? data.errors[0] : null;
  const message =
    (first && typeof first.detail === 'string' && first.detail) ||
    (first && typeof first.title === 'string' && first.title) ||
    (data && typeof data.message === 'string' && data.message) ||
    fallback;
  return String(message).slice(0, 280);
}

async function api(path, body) {
  return fetch(`${CRM_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-message-token': TOKEN },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(30000),
  });
}

/** Send one SMS job with the chosen provider config. Returns the provider message id or null. */
export async function sendSms(job, cfg) {
  if (cfg.provider === 'telnyx') {
    const payload = { from: cfg.from, to: job.to_phone, text: job.body };
    if (cfg.messagingProfileId) payload.messaging_profile_id = cfg.messagingProfileId;
    const res = await fetch('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(telnyxError(data, `Telnyx SMS failed with HTTP ${res.status}`));
    return data?.data?.id || null;
  }

  const form = new URLSearchParams({ To: job.to_phone, From: cfg.from, Body: job.body });
  const authHeader = 'Basic ' + Buffer.from(`${cfg.sid}:${cfg.auth}`).toString('base64');
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sid)}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Twilio SMS failed with HTTP ${res.status}`);
  return data.sid || null;
}

/** Call one lead and read the message with text-to-speech. Returns the provider call id or null. */
export async function sendVoiceDrop(job, cfg) {
  const twiml = `<Response><Say voice="${xmlEscape(cfg.voiceName)}" language="${xmlEscape(cfg.voiceLang)}">${xmlEscape(job.body)}</Say></Response>`;

  if (cfg.provider === 'telnyx') {
    const res = await fetch(`https://api.telnyx.com/v2/texml/Accounts/${encodeURIComponent(cfg.accountSid)}/Calls`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ From: cfg.from, To: job.to_phone, ApplicationSid: cfg.appId, Texml: twiml }),
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(telnyxError(data, `Telnyx call failed with HTTP ${res.status}`));
    return data.sid || data.call_sid || data?.data?.sid || data?.data?.call_control_id || null;
  }

  const authHeader = 'Basic ' + Buffer.from(`${cfg.sid}:${cfg.auth}`).toString('base64');
  const form = new URLSearchParams({ To: job.to_phone, From: cfg.from, Twiml: twiml });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sid)}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Twilio call failed with HTTP ${res.status}`);
  return data.sid || null;
}

async function tick(cfg) {
  const claimRes = await api('/api/messages/worker/claim', { worker_id: WORKER_ID });
  if (claimRes.status === 503) {
    console.error('CRM says messages are not configured (set MESSAGE_WORKER_TOKEN there). Retrying later.');
    return false;
  }
  if (!claimRes.ok) {
    console.error('Claim failed with HTTP', claimRes.status);
    return false;
  }
  const data = await claimRes.json();
  const job = data.job;
  if (!job) return false;
  try {
    const providerId = job.channel === 'sms' ? await sendSms(job, cfg) : await sendVoiceDrop(job, cfg);
    const done = await api(`/api/messages/worker/jobs/${job.id}/complete`, { ok: true, provider_id: providerId || undefined });
    if (!done.ok) console.error('Complete failed', job.id, done.status);
    console.log(`Sent ${job.channel} to ${job.to_phone} (${job.lead_name})`);
  } catch (err) {
    console.error('Send failed', job.id, err.message);
    await api(`/api/messages/worker/jobs/${job.id}/complete`, { ok: false, error: String(err.message || 'Send failed').slice(0, 280) }).catch(() => {});
  }
  return true;
}

export async function main() {
  if (!TOKEN) {
    console.error('Missing CRM_MESSAGE_WORKER_TOKEN (same value as MESSAGE_WORKER_TOKEN on the CRM).');
    process.exitCode = 1;
    return;
  }
  const cfg = readConfig();
  if (!cfg) {
    console.error(
      'Missing phone provider settings. Set the Telnyx keys (TELNYX_API_KEY, TELNYX_ACCOUNT_SID, TELNYX_TEXML_APP_ID, TELNYX_PHONE_NUMBER) ' +
        'or the Twilio keys (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER).',
    );
    process.exitCode = 1;
    return;
  }
  console.log(`Message worker ${WORKER_ID} started for ${CRM_URL} (${cfg.provider}, from ${cfg.from}).`);
  for (;;) {
    try {
      const worked = await tick(cfg);
      if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
    } catch (err) {
      console.error('Worker loop error:', err.message);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
