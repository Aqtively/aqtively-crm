#!/usr/bin/env node
/**
 * Aqtively CRM — message worker (texts and voice drops).
 *
 * Runs on your own machine or VPS. It polls the CRM for the next text or voice drop
 * and sends it through Twilio. Provider keys stay here, not in the CRM database.
 *
 * Environment:
 *   CRM_URL                     e.g. https://crm.aqtively.com
 *   CRM_MESSAGE_WORKER_TOKEN    same value as MESSAGE_WORKER_TOKEN on the CRM
 *   TWILIO_ACCOUNT_SID          Twilio account SID (AC...)
 *   TWILIO_AUTH_TOKEN           Twilio auth token
 *   TWILIO_FROM_NUMBER          your Twilio phone number in E.164, e.g. +18135550100
 *   MESSAGE_POLL_MS             optional, default 15000
 *   VOICE_NAME                  optional Twilio voice, default Polly.Joanna
 *   VOICE_LANG                  optional language, default en-US (use es-US for Spanish)
 *
 * Needs Node 20 or later (uses fetch). No npm packages.
 */

const CRM_URL = (process.env.CRM_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const TOKEN = (process.env.CRM_MESSAGE_WORKER_TOKEN || process.env.MESSAGE_WORKER_TOKEN || '').trim();
const POLL_MS = Math.max(3000, Number(process.env.MESSAGE_POLL_MS || 15000));
const WORKER_ID = process.env.MESSAGE_WORKER_ID || `message-worker-${process.pid}`;
const SID = (process.env.TWILIO_ACCOUNT_SID || '').trim();
const AUTH = (process.env.TWILIO_AUTH_TOKEN || '').trim();
const FROM = (process.env.TWILIO_FROM_NUMBER || process.env.MESSAGE_FROM_NUMBER || '').trim();
const VOICE_NAME = (process.env.VOICE_NAME || 'Polly.Joanna').trim();
const VOICE_LANG = (process.env.VOICE_LANG || 'en-US').trim();

if (!TOKEN) {
  console.error('Missing CRM_MESSAGE_WORKER_TOKEN (same value as MESSAGE_WORKER_TOKEN on the CRM).');
  process.exit(1);
}
if (!SID || !AUTH || !FROM) {
  console.error('Missing Twilio settings: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER.');
  process.exit(1);
}

const authHeader = 'Basic ' + Buffer.from(`${SID}:${AUTH}`).toString('base64');

function xmlEscape(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(path, body) {
  return fetch(`${CRM_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-message-token': TOKEN },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(30000),
  });
}

async function sendSms(job) {
  const form = new URLSearchParams({ To: job.to_phone, From: FROM, Body: job.body });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(SID)}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Twilio SMS failed with HTTP ${res.status}`);
  return data.sid || null;
}

async function sendVoiceDrop(job) {
  const twiml = `<Response><Say voice="${xmlEscape(VOICE_NAME)}" language="${xmlEscape(VOICE_LANG)}">${xmlEscape(job.body)}</Say></Response>`;
  const form = new URLSearchParams({ To: job.to_phone, From: FROM, Twiml: twiml });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(SID)}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Twilio call failed with HTTP ${res.status}`);
  return data.sid || null;
}

async function tick() {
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
    const providerId = job.channel === 'sms' ? await sendSms(job) : await sendVoiceDrop(job);
    const done = await api(`/api/messages/worker/jobs/${job.id}/complete`, { ok: true, provider_id: providerId || undefined });
    if (!done.ok) console.error('Complete failed', job.id, done.status);
    console.log(`Sent ${job.channel} to ${job.to_phone} (${job.lead_name})`);
  } catch (err) {
    console.error('Send failed', job.id, err.message);
    await api(`/api/messages/worker/jobs/${job.id}/complete`, { ok: false, error: String(err.message || 'Send failed').slice(0, 280) }).catch(() => {});
  }
  return true;
}

async function loop() {
  console.log(`Message worker ${WORKER_ID} started for ${CRM_URL} (from ${FROM}).`);
  for (;;) {
    try {
      const worked = await tick();
      if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
    } catch (err) {
      console.error('Worker loop error:', err.message);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
}

void loop();
