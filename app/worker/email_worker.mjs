#!/usr/bin/env node
/**
 * Aqtively CRM — email worker (warm-up + blasts).
 *
 * Runs on your own machine or VPS. It polls the CRM for the next email and
 * sends it through SMTP with nodemailer. Credentials stay here, not in the CRM.
 *
 * Environment:
 *   CRM_URL                  e.g. https://crm.aqtively.com
 *   CRM_EMAIL_WORKER_TOKEN   same value as EMAIL_WORKER_TOKEN on the CRM
 *   EMAIL_ACCOUNTS           JSON object: { "you@domain.com": { "smtp_host": "...", "smtp_port": 587, "smtp_secure": false, "smtp_user": "...", "smtp_pass": "..." } }
 *   EMAIL_POLL_MS            optional, default 15000
 *   IMAP_ACCOUNTS            optional JSON object for automatic reply detection (see imapReplies.mjs)
 *   IMAP_POLL_MS             optional, default 600000 (10 minutes)
 *
 * Free example: Google Workspace / any SMTP account you own.
 */

import nodemailer from 'nodemailer';
import { parseImapAccounts, pollImapAccount } from './imapReplies.mjs';

const CRM_URL = (process.env.CRM_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const TOKEN = (process.env.CRM_EMAIL_WORKER_TOKEN || process.env.EMAIL_WORKER_TOKEN || '').trim();
const POLL_MS = Math.max(3000, Number(process.env.EMAIL_POLL_MS || 15000));
const IMAP_POLL_MS = Math.max(30000, Number(process.env.IMAP_POLL_MS || 600000));
const WORKER_ID = process.env.EMAIL_WORKER_ID || `email-worker-${process.pid}`;
const imapAccounts = parseImapAccounts(process.env.IMAP_ACCOUNTS || '');

function loadAccounts() {
  try {
    const raw = process.env.EMAIL_ACCOUNTS || '{}';
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.error('EMAIL_ACCOUNTS is not valid JSON:', err.message);
    return {};
  }
}

const accounts = loadAccounts();
if (!TOKEN) {
  console.error('Missing CRM_EMAIL_WORKER_TOKEN (same value as EMAIL_WORKER_TOKEN on the CRM).');
  process.exit(1);
}
if (Object.keys(accounts).length === 0) {
  console.error('EMAIL_ACCOUNTS is empty. Add at least one mailbox with SMTP details.');
  process.exit(1);
}

const transports = new Map();
function transportFor(email) {
  const key = email.toLowerCase();
  if (transports.has(key)) return transports.get(key);
  const acc = accounts[email] || accounts[key];
  if (!acc) return null;
  const t = nodemailer.createTransport({
    host: acc.smtp_host,
    port: Number(acc.smtp_port || 587),
    secure: Boolean(acc.smtp_secure),
    auth: acc.smtp_user ? { user: acc.smtp_user, pass: acc.smtp_pass } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
  transports.set(key, t);
  return t;
}

async function api(path, body) {
  const res = await fetch(`${CRM_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-email-token': TOKEN },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(30000),
  });
  return res;
}

async function sendOne(job) {
  const transport = transportFor(job.from);
  if (!transport) throw new Error(`No SMTP account configured for ${job.from}`);
  await transport.sendMail({
    from: job.from_name ? `"${job.from_name.replace(/"/g, '')}" <${job.from}>` : job.from,
    to: job.to_name ? `"${job.to_name.replace(/"/g, '')}" <${job.to}>` : job.to,
    replyTo: job.reply_to || undefined,
    subject: job.subject,
    text: job.body,
    headers: job.headers || {},
  });
}

async function tick() {
  const claimRes = await api('/api/email/worker/claim', { worker_id: WORKER_ID });
  if (claimRes.status === 503) {
    console.error('CRM says email is not configured (set EMAIL_WORKER_TOKEN there). Retrying later.');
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
    await sendOne(job);
    const done = await api(`/api/email/worker/jobs/${job.id}/complete`, { ok: true });
    if (!done.ok) console.error('Complete failed', job.id, done.status);
    console.log(`Sent ${job.kind} mail to ${job.to} (${job.subject})`);
  } catch (err) {
    console.error('Send failed', job.id, err.message);
    await api(`/api/email/worker/jobs/${job.id}/complete`, { ok: false, error: String(err.message || 'Send failed').slice(0, 280) }).catch(() => {});
  }
  return true;
}

let imapBusy = false;
async function pollRepliesOnce() {
  if (imapBusy || imapAccounts.length === 0) return;
  imapBusy = true;
  try {
    for (const account of imapAccounts) {
      try {
        const result = await pollImapAccount(account, { crmUrl: CRM_URL, token: TOKEN, log: console });
        if (result.replies > 0) {
          console.log(`Reply check ${account.email}: ${result.replies} reply(s) stopped in the CRM.`);
        }
      } catch (err) {
        console.error(`Reply check failed for ${account.email}:`, err.message);
      }
    }
  } finally {
    imapBusy = false;
  }
}

async function loop() {
  console.log(`Email worker ${WORKER_ID} started for ${CRM_URL} (${Object.keys(accounts).length} mailbox account(s)).`);
  if (imapAccounts.length > 0) {
    console.log(`Reply detection started for ${imapAccounts.length} mailbox(es) every ${Math.round(IMAP_POLL_MS / 1000)}s.`);
    void pollRepliesOnce();
    setInterval(() => {
      void pollRepliesOnce();
    }, IMAP_POLL_MS);
  } else if ((process.env.IMAP_ACCOUNTS || '').trim()) {
    console.error('IMAP_ACCOUNTS is set but has no valid mailbox entries.');
  }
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
