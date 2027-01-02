#!/usr/bin/env node
/**
 * Aqtively CRM — IMAP reply detection for the email worker.
 *
 * Polls unread mail in each configured mailbox. When a message is a reply
 * (In-Reply-To, References or a "Re:" subject), the worker posts a reply event
 * to the CRM and marks the message as seen. The CRM stops active sequences and
 * cancels queued email for that address. A reply is not an opt-out.
 *
 * Environment (JSON object keyed by mailbox address):
 *   IMAP_ACCOUNTS='{"sender@agency.com":{"imap_host":"imap.example.com","imap_port":993,"imap_secure":true,"imap_user":"sender@agency.com","imap_pass":"app-password"}}'
 *   IMAP_POLL_MS   optional, default 600000 (10 minutes)
 *
 * Uses only Node built-in net/tls. No extra package.
 */

import net from 'node:net';
import tls from 'node:tls';

export function parseImapAccounts(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return [];
    try {
      parsed = JSON.parse(text);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const out = [];
  for (const [email, value] of Object.entries(parsed)) {
    if (!value || typeof value !== 'object') continue;
    const host = String(value.imap_host ?? value.host ?? '').trim();
    const user = String(value.imap_user ?? value.user ?? '').trim();
    const pass = String(value.imap_pass ?? value.pass ?? '');
    if (!email || !host || !user || !pass) continue;
    const port = Number(value.imap_port ?? value.port ?? 993);
    const secure = value.imap_secure === undefined ? port === 993 : Boolean(value.imap_secure);
    const starttls = value.imap_starttls === undefined ? !secure && port === 143 : Boolean(value.imap_starttls);
    out.push({
      email: email.trim().toLowerCase(),
      host,
      port: Number.isFinite(port) && port > 0 ? port : 993,
      secure,
      starttls,
      user,
      pass,
      rejectUnauthorized: value.imap_reject_unauthorized === undefined ? true : Boolean(value.imap_reject_unauthorized),
    });
  }
  return out;
}

/** Parse an RFC 822 header block into lowercase keys. Folded lines are joined. */
export function parseHeaderBlock(text) {
  const headers = {};
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  let current = '';
  for (const line of lines) {
    if (!line.trim()) {
      if (current) break;
      continue;
    }
    if ((line.startsWith(' ') || line.startsWith('\t')) && current) {
      headers[current] = `${headers[current]} ${line.trim()}`;
      continue;
    }
    const idx = line.indexOf(':');
    if (idx <= 0) {
      current = '';
      continue;
    }
    current = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    headers[current] = headers[current] ? `${headers[current]} ${value}` : value;
  }
  return headers;
}

export function extractEmail(value) {
  const text = String(value ?? '');
  const angle = text.match(/<([^<>]+)>/);
  const candidate = (angle ? angle[1] : text).trim();
  const m = candidate.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m ? m[0].toLowerCase() : null;
}

function isAutoReply(headers, subject) {
  const auto = String(headers['auto-submitted'] ?? '').trim().toLowerCase();
  if (auto && auto !== 'no') return true;
  if (headers['x-autoreply'] !== undefined || headers['x-autorespond'] !== undefined || headers['x-auto-reply'] !== undefined) return true;
  const precedence = String(headers.precedence ?? '').toLowerCase();
  if (/(auto_reply|bulk|junk|list)/.test(precedence)) return true;
  if (/^\s*auto[-:]/i.test(subject)) return true;
  return false;
}

/** Decide if a message is a real human reply and return the sender address. */
export function replyTargetFromHeaders(headerText, ownEmail) {
  const headers = parseHeaderBlock(headerText);
  const from = extractEmail(headers.from);
  if (!from) return null;
  if (ownEmail && from === String(ownEmail).trim().toLowerCase()) return null;
  const subject = String(headers.subject ?? '').trim();
  if (isAutoReply(headers, subject)) return null;
  const hasReplyHeader = Boolean(headers['in-reply-to'] || headers.references);
  const looksLikeReply = /^\s*(re|aw|rv):/i.test(subject);
  if (!hasReplyHeader && !looksLikeReply) return null;
  return { email: from, subject: subject.slice(0, 200) };
}

export function parseUidSearch(raw) {
  const m = String(raw ?? '').match(/^\*\s+SEARCH\b(.*)$/im);
  if (!m) return [];
  const uids = [];
  for (const part of m[1].trim().split(/\s+/)) {
    if (/^\d+$/.test(part)) uids.push(Number(part));
  }
  return Array.from(new Set(uids));
}

/** Pull UID and header text from IMAP FETCH responses that contain literals. */
export function extractFetchHeaders(raw) {
  const text = String(raw ?? '');
  const out = [];
  const re = /\*\s+\d+\s+FETCH\s+\(/gi;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index;
    const rest = text.slice(start);
    const lit = rest.match(/\{(\d+)\}\r\n/);
    if (!lit || lit.index === undefined) continue;
    const len = Number(lit[1]);
    const litStart = start + lit.index + lit[0].length;
    const literal = text.slice(litStart, litStart + len);
    const before = text.slice(start, start + lit.index);
    const after = text.slice(litStart + len, litStart + len + 200);
    const uidText = before.match(/\bUID\s+(\d+)/i)?.[1] ?? after.match(/\bUID\s+(\d+)/i)?.[1];
    const headers = Buffer.from(literal, 'latin1').toString('utf8');
    if (uidText) out.push({ uid: Number(uidText), headers });
    re.lastIndex = litStart + len;
  }
  return out;
}

class SocketReader {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.error = null;
    this.ended = false;
    this.notify = null;
    this.onData = (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.wake();
    };
    this.onError = (err) => {
      this.error = err;
      this.wake();
    };
    this.onClose = () => {
      this.ended = true;
      this.wake();
    };
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  wake() {
    if (this.notify) {
      const fn = this.notify;
      this.notify = null;
      fn();
    }
  }

  waitData(ms = 30000) {
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.reject(new Error('IMAP connection closed'));
    return new Promise((resolve, reject) => {
      const wake = () => {
        clearTimeout(timer);
        if (this.error) reject(this.error);
        else resolve();
      };
      const timer = setTimeout(() => {
        if (this.notify === wake) this.notify = null;
        reject(new Error('IMAP timeout'));
      }, ms);
      this.notify = wake;
    });
  }

  async readLine() {
    for (;;) {
      const idx = this.buf.indexOf('\r\n');
      if (idx >= 0) {
        const line = this.buf.slice(0, idx).toString('utf8');
        this.buf = this.buf.slice(idx + 2);
        return line;
      }
      await this.waitData();
    }
  }

  async readBytes(n) {
    while (this.buf.length < n) await this.waitData();
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  detach() {
    this.socket.off('data', this.onData);
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
  }
}

function quoteImap(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function connectTcp({ host, port, secure, rejectUnauthorized }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized })
      : net.connect({ host, port });
    const ready = secure ? 'secureConnect' : 'connect';
    const onError = (err) => {
      socket.off(ready, onReady);
      reject(err);
    };
    const onReady = () => {
      socket.off('error', onError);
      resolve(socket);
    };
    socket.once('error', onError);
    socket.once(ready, onReady);
  });
}

class ImapClient {
  constructor(socket, reader) {
    this.socket = socket;
    this.reader = reader;
    this.seq = 0;
  }

  async command(text) {
    const tag = `a${++this.seq}`;
    this.socket.write(`${tag} ${text}\r\n`);
    let out = '';
    for (;;) {
      const line = await this.reader.readLine();
      out += line + '\r\n';
      const lit = line.match(/\{(\d+)\}$/);
      if (lit) {
        const bytes = await this.reader.readBytes(Number(lit[1]));
        out += bytes.toString('latin1');
        continue;
      }
      if (line.startsWith(`${tag} `)) {
        const status = line.slice(tag.length + 1).split(' ')[0].toUpperCase();
        return { status, text: out };
      }
      if (line.startsWith('* BYE')) throw new Error('IMAP server closed the session.');
    }
  }

  close() {
    try {
      this.socket.destroy();
    } catch {
      // ignore close errors
    }
  }
}

async function openImap(account) {
  let socket = await connectTcp({
    host: account.host,
    port: account.port,
    secure: account.secure,
    rejectUnauthorized: account.rejectUnauthorized,
  });
  let reader = new SocketReader(socket);
  const greeting = await reader.readLine();
  if (!greeting.startsWith('* OK') && !greeting.startsWith('* PREAUTH')) {
    reader.detach();
    socket.destroy();
    throw new Error('IMAP server did not send an OK greeting.');
  }
  let client = new ImapClient(socket, reader);
  if (!account.secure && account.starttls) {
    const res = await client.command('STARTTLS');
    if (res.status !== 'OK') {
      client.close();
      throw new Error('IMAP STARTTLS failed.');
    }
    reader.detach();
    const upgraded = await new Promise((resolve, reject) => {
      const tlsSocket = tls.connect({
        socket,
        servername: account.host,
        rejectUnauthorized: account.rejectUnauthorized,
      });
      tlsSocket.once('secureConnect', () => resolve(tlsSocket));
      tlsSocket.once('error', reject);
    });
    socket = upgraded;
    reader = new SocketReader(socket);
    client = new ImapClient(socket, reader);
  }
  return client;
}

/**
 * Poll one mailbox once. Posts reply events to the CRM and marks handled
 * messages as seen. Returns counts for logs and tests.
 */
export async function pollImapAccount(account, options = {}) {
  const crmUrl = String(options.crmUrl ?? '').replace(/\/+$/, '');
  const token = String(options.token ?? '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console;
  const maxMessages = Math.max(1, Math.min(200, Number(options.maxMessages ?? 50)));
  if (!crmUrl || !token) throw new Error('CRM URL and email token are required for reply detection.');

  const client = await openImap(account);
  let checked = 0;
  let replies = 0;
  try {
    const login = await client.command(`LOGIN ${quoteImap(account.user)} ${quoteImap(account.pass)}`);
    if (login.status !== 'OK') throw new Error('IMAP login failed.');
    const select = await client.command('SELECT "INBOX"');
    if (select.status !== 'OK') throw new Error('IMAP inbox select failed.');
    const search = await client.command('UID SEARCH UNSEEN');
    if (search.status !== 'OK') throw new Error('IMAP unread search failed.');
    const uids = parseUidSearch(search.text).slice(-maxMessages);
    for (const uid of uids) {
      checked += 1;
      const fetched = await client.command(
        `UID FETCH ${uid} (UID BODY.PEEK[HEADER.FIELDS (FROM SUBJECT IN-REPLY-TO REFERENCES AUTO-SUBMITTED X-AUTOREPLY X-AUTORESPOND PRECEDENCE DATE MESSAGE-ID)])`,
      );
      const entries = extractFetchHeaders(fetched.text);
      const entry = entries.find((e) => e.uid === uid) ?? entries[0];
      if (!entry) continue;
      const target = replyTargetFromHeaders(entry.headers, account.email);
      if (!target) continue;
      const res = await fetchImpl(`${crmUrl}/api/email/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-email-token': token },
        body: JSON.stringify({ email: target.email, type: 'reply', detail: target.subject }),
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        log.error?.(`Reply event failed for ${account.email} uid ${uid}: HTTP ${res.status}`);
        continue;
      }
      const store = await client.command(`UID STORE ${uid} +FLAGS (\\Seen)`);
      if (store.status !== 'OK') log.error?.(`Could not mark reply seen for ${account.email} uid ${uid}.`);
      replies += 1;
    }
    await client.command('LOGOUT').catch(() => {});
  } finally {
    client.close();
  }
  return { checked, replies };
}
