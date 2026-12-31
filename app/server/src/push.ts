import crypto from 'node:crypto';
import { config } from './config.js';
import { db, type Db } from './db.js';
import { DomainError } from './errors.js';

/**
 * Web push (RFC 8030 / 8291 / 8292) with no extra packages:
 * - VAPID keys (P-256) are generated once and stored, or read from env.
 * - Each message is encrypted with AES-128-GCM and the subscription's keys.
 * - Alerts are queued in push_outbox and sent by flushPushOutbox in the background.
 */

export type PushKind = 'new_lead' | 'new_message' | 'hot_lead' | 'assessment';

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface PushTarget {
  id?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export interface OutboxPayload {
  lead_id?: string;
  business_id?: string;
  name?: string | null;
  source?: string | null;
  preview?: string;
  score?: number | null;
}

const b64url = (buf: Buffer | string): string => Buffer.from(buf).toString('base64url');
const fromB64url = (text: string): Buffer => Buffer.from(text, 'base64url');

// ---------- VAPID keys ----------

export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  // SPKI DER for P-256 always ends with the 65-byte uncompressed point.
  const der = publicKey.export({ format: 'der', type: 'spki' });
  const rawPublic = der.subarray(der.length - 65);
  const jwk = privateKey.export({ format: 'jwk' }) as { d: string };
  return { publicKey: b64url(rawPublic), privateKey: jwk.d };
}

export async function getVapidKeys(client: Db): Promise<VapidKeys> {
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) return { publicKey: envPublic, privateKey: envPrivate };

  const existing = await client.query("select public_key, private_key from push_vapid where id = 'global' limit 1");
  if (existing.rows[0]) {
    return { publicKey: String(existing.rows[0].public_key), privateKey: String(existing.rows[0].private_key) };
  }
  const keys = generateVapidKeys();
  await client.query(
    "insert into push_vapid (id, public_key, private_key) values ('global', $1, $2) on conflict (id) do nothing",
    [keys.publicKey, keys.privateKey],
  );
  const again = await client.query("select public_key, private_key from push_vapid where id = 'global' limit 1");
  return { publicKey: String(again.rows[0].public_key), privateKey: String(again.rows[0].private_key) };
}

/** RFC 8292 Authorization header value: `vapid t=<jwt>, k=<public key>`. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject = config.vapidSubject): string {
  const aud = new URL(endpoint).origin;
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: subject }));
  const unsigned = `${header}.${claims}`;

  const pub = fromB64url(keys.publicKey);
  const key = crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64url(pub.subarray(1, 33)),
      y: b64url(pub.subarray(33, 65)),
      d: keys.privateKey,
    },
    format: 'jwk',
  });
  const signature = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64url(signature)}, k=${keys.publicKey}`;
}

/** Verify a VAPID header token (used by tests). Returns the claims, or null when invalid. */
export function verifyVapidAuthorization(header: string, keys: VapidKeys): { aud: string; exp: number; sub: string } | null {
  const match = /^vapid t=([^,]+),\s*k=(.+)$/.exec(header);
  if (!match || match[2].trim() !== keys.publicKey) return null;
  const parts = match[1].split('.');
  if (parts.length !== 3) return null;
  const pub = fromB64url(keys.publicKey);
  const key = crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)) },
    format: 'jwk',
  });
  const ok = crypto.verify(
    'sha256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    { key, dsaEncoding: 'ieee-p1363' },
    fromB64url(parts[2]),
  );
  if (!ok) return null;
  try {
    return JSON.parse(fromB64url(parts[1]).toString('utf8')) as { aud: string; exp: number; sub: string };
  } catch {
    return null;
  }
}

// ---------- payload encryption (RFC 8291, aes128gcm) ----------

const hkdfExpand = (prk: Buffer, info: Buffer, length: number): Buffer => {
  // SHA-256 gives 32 bytes per block; every use here asks for 32 bytes or less.
  const block = crypto.createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest();
  return block.subarray(0, length);
};

export function encryptPushPayload(plaintext: string, p256dh: string, auth: string): Buffer {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('invalid p256dh key');
  if (authSecret.length !== 16) throw new Error('invalid auth secret');

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);

  // IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info" || 0x00 || ua_public || as_public)
  const prkKey = crypto.createHmac('sha256', authSecret).update(shared).digest();
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);

  const salt = crypto.randomBytes(16);
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16);
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const padded = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])]);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, recordSize, Buffer.from([asPublic.length]), asPublic, ciphertext]);
}

/** Decrypt an aes128gcm push body with the receiver's private key (used by tests). */
export function decryptPushPayload(body: Buffer, privateKey: Buffer, publicKey: Buffer, auth: string): Buffer {
  const salt = body.subarray(0, 16);
  const idLength = body[20];
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(privateKey);
  const shared = ecdh.computeSecret(asPublic);

  const prkKey = crypto.createHmac('sha256', fromB64url(auth)).update(shared).digest();
  const ikm = hkdfExpand(prkKey, Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), publicKey, asPublic]), 32);
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16);
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12);

  const tag = ciphertext.subarray(ciphertext.length - 16);
  const data = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(data), decipher.final()]);
  // Strip the 0x02 delimiter and any trailing zero padding.
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  if (end >= 0 && padded[end] === 0x02) return padded.subarray(0, end);
  return padded;
}

// ---------- sending ----------

export interface PushSendResult {
  ok: boolean;
  status?: number;
  gone?: boolean;
  error?: string;
}

export async function sendWebPush(
  target: PushTarget,
  message: PushMessage,
  keys: VapidKeys,
  fetchImpl: typeof fetch = fetch,
): Promise<PushSendResult> {
  try {
    const body = encryptPushPayload(JSON.stringify(message), target.p256dh, target.auth);
    const res = await fetchImpl(target.endpoint, {
      method: 'POST',
      headers: {
        TTL: '86400',
        Urgency: 'normal',
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        Authorization: vapidAuthorization(target.endpoint, keys),
      },
      body: body as unknown as BodyInit,
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true, status: res.status };
    return {
      ok: false,
      status: res.status,
      gone: res.status === 404 || res.status === 410,
      error: `HTTP ${res.status}`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'send_failed' };
  }
}

// ---------- message text ----------

export function buildPushMessage(kind: PushKind, payload: OutboxPayload, locale: string | null | undefined): PushMessage {
  const es = locale === 'es';
  if (kind === 'new_lead') {
    const name = payload.name?.trim() || (es ? 'Nuevo prospecto' : 'New lead');
    return {
      title: es ? 'Nuevo prospecto' : 'New lead',
      body: payload.source ? `${name} · ${payload.source}` : name,
      url: payload.lead_id ? `/#/leads?lead=${payload.lead_id}` : '/#/leads',
      tag: payload.lead_id ? `lead-${payload.lead_id}` : 'new-lead',
    };
  }
  if (kind === 'hot_lead') {
    const name = payload.name?.trim() || (es ? 'Prospecto' : 'Lead');
    const score = payload.score != null ? ` · ${es ? 'puntaje' : 'score'} ${payload.score}` : '';
    return {
      title: es ? 'Prospecto caliente' : 'Hot lead',
      body: `${name}${score}`,
      url: payload.lead_id ? `/#/leads?lead=${payload.lead_id}` : '/#/leads',
      tag: payload.lead_id ? `hot-${payload.lead_id}` : 'hot-lead',
    };
  }
  if (kind === 'assessment') {
    const name = payload.name?.trim() || (es ? 'Negocio' : 'Business');
    const score = payload.score != null ? ` · ${payload.score}/100` : '';
    return {
      title: es ? 'Nueva evaluación de negocio' : 'New business assessment',
      body: `${name}${score}`,
      url: payload.business_id ? `/#/business?business=${payload.business_id}` : '/#/business',
      tag: payload.business_id ? `biz-${payload.business_id}` : 'assessment',
    };
  }
  const name = payload.name?.trim() || (es ? 'Visitante' : 'Visitor');
  return {
    title: es ? 'Nuevo mensaje' : 'New message',
    body: `${name}: ${payload.preview ?? ''}`.slice(0, 180),
    url: '/#/inbox',
    tag: 'inbox',
  };
}

// ---------- outbox ----------

export async function enqueueNewLeadPush(
  client: Db,
  tenantId: string,
  lead: { id: string; name: string; source?: string | null },
): Promise<void> {
  const payload: OutboxPayload = { lead_id: lead.id, name: lead.name, source: lead.source ?? null };
  await client.query(
    'insert into push_outbox (id, tenant_id, kind, payload) values ($1, $2, $3, $4)',
    [crypto.randomUUID(), tenantId, 'new_lead', JSON.stringify(payload)],
  );
}

export async function enqueueAutomationPush(
  client: Db,
  tenantId: string,
  kind: 'hot_lead' | 'assessment',
  payload: OutboxPayload,
): Promise<void> {
  await client.query(
    'insert into push_outbox (id, tenant_id, kind, payload) values ($1, $2, $3, $4)',
    [crypto.randomUUID(), tenantId, kind, JSON.stringify(payload)],
  );
}

export async function enqueueNewMessagePush(
  client: Db,
  tenantId: string,
  message: { name?: string | null; preview: string },
): Promise<void> {
  const payload: OutboxPayload = { name: message.name ?? null, preview: message.preview };
  await client.query(
    'insert into push_outbox (id, tenant_id, kind, payload) values ($1, $2, $3, $4)',
    [crypto.randomUUID(), tenantId, 'new_message', JSON.stringify(payload)],
  );
}

let flushing = false;

export interface FlushResult {
  processed: number;
  sent: number;
}

/**
 * Deliver pending alerts to every user who turned them on. Safe to call often:
 * only one flush runs at a time, and each outbox row is marked after handling.
 */
export async function flushPushOutbox(): Promise<FlushResult> {
  if (flushing) return { processed: 0, sent: 0 };
  flushing = true;
  try {
    // Drop old processed rows so the table stays small.
    await db.query(
      "delete from push_outbox where status <> 'pending' and processed_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')",
    ).catch(() => {});

    const pending = await db.query(
      "select id, tenant_id, kind, payload from push_outbox where status = 'pending' order by created_at asc limit 50",
    );
    let processed = 0;
    let sent = 0;

    for (const row of pending.rows) {
      const id = String(row.id);
      const tenantId = String(row.tenant_id);
      const kind = String(row.kind) as PushKind;
      let payload: OutboxPayload = {};
      try {
        payload = JSON.parse(String(row.payload ?? '{}')) as OutboxPayload;
      } catch {
        payload = {};
      }

      const receivers = await db.query(
        `select s.id as sub_id, s.endpoint, s.p256dh, s.auth, u.locale
           from push_subscriptions s
           join push_preferences p on p.user_id = s.user_id and p.tenant_id = s.tenant_id
           join users u on u.id = s.user_id and u.tenant_id = s.tenant_id
          where s.tenant_id = $1
            and u.is_active = 1
            and p.enabled = 1
            and (($2 in ('new_lead', 'hot_lead', 'assessment') and p.new_leads = 1) or ($2 = 'new_message' and p.new_messages = 1))`,
        [tenantId, kind],
      );

      if (receivers.rows.length === 0) {
        await db.query(
          "update push_outbox set status = 'skipped', processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = $1",
          [id],
        );
        processed += 1;
        continue;
      }

      const keys = await getVapidKeys(db);
      let delivered = 0;
      const errors: string[] = [];
      for (const receiver of receivers.rows) {
        const message = buildPushMessage(kind, payload, receiver.locale as string | null);
        const result = await sendWebPush(
          {
            id: String(receiver.sub_id),
            endpoint: String(receiver.endpoint),
            p256dh: String(receiver.p256dh),
            auth: String(receiver.auth),
          },
          message,
          keys,
        );
        if (result.ok) {
          delivered += 1;
          sent += 1;
          await db.query(
            "update push_subscriptions set last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = $1",
            [receiver.sub_id],
          ).catch(() => {});
        } else if (result.gone) {
          // The browser dropped this subscription. Remove it so it is not tried again.
          await db.query('delete from push_subscriptions where id = $1 and tenant_id = $2', [receiver.sub_id, tenantId]).catch(() => {});
          errors.push('subscription_expired');
        } else {
          errors.push(result.error ?? 'send_failed');
        }
      }
      await db.query(
        `update push_outbox
            set status = $2, sent_count = $3, error = $4, processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          where id = $1`,
        [id, delivered > 0 ? 'sent' : 'failed', delivered, delivered > 0 ? null : errors.slice(0, 3).join('; ') || null],
      );
      processed += 1;
    }
    return { processed, sent };
  } finally {
    flushing = false;
  }
}

// ---------- settings and subscriptions ----------

export interface PushSettings {
  public_key: string;
  enabled: boolean;
  new_leads: boolean;
  new_messages: boolean;
  subscriptions: number;
}

export async function getPushSettings(client: Db, tenantId: string, userId: string): Promise<PushSettings> {
  const vapid = await getVapidKeys(client);
  const pref = await client.query(
    'select enabled, new_leads, new_messages from push_preferences where user_id = $1 and tenant_id = $2 limit 1',
    [userId, tenantId],
  );
  const subs = await client.query(
    'select count(*) as count from push_subscriptions where user_id = $1 and tenant_id = $2',
    [userId, tenantId],
  );
  const p = pref.rows[0];
  return {
    public_key: vapid.publicKey,
    enabled: Boolean(p?.enabled),
    new_leads: p ? Boolean(p.new_leads) : true,
    new_messages: p ? Boolean(p.new_messages) : true,
    subscriptions: Number(subs.rows[0]?.count ?? 0),
  };
}

const SIGNED_ENDPOINT_RE = /^https:\/\/[^\s]+$/i;

export async function savePushSubscription(
  client: Db,
  tenantId: string,
  userId: string,
  input: { endpoint: string; keys: { p256dh: string; auth: string } },
  userAgent?: string | null,
): Promise<PushSettings> {
  if (!SIGNED_ENDPOINT_RE.test(input.endpoint) || input.endpoint.length > 2000) {
    throw new DomainError('invalid_subscription', 422, 'Subscription endpoint is not valid.');
  }
  const p256dh = fromB64url(input.keys.p256dh);
  const auth = fromB64url(input.keys.auth);
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) {
    throw new DomainError('invalid_subscription', 422, 'Subscription keys are not valid.');
  }
  const existing = await client.query(
    'select id from push_subscriptions where user_id = $1 and tenant_id = $2 and endpoint = $3 limit 1',
    [userId, tenantId, input.endpoint],
  );
  if (existing.rows[0]) {
    await client.query(
      'update push_subscriptions set p256dh = $2, auth = $3, user_agent = $4 where id = $1 and tenant_id = $5',
      [existing.rows[0].id, input.keys.p256dh, input.keys.auth, userAgent ?? null, tenantId],
    );
  } else {
    await client.query(
      `insert into push_subscriptions (id, tenant_id, user_id, endpoint, p256dh, auth, user_agent)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [crypto.randomUUID(), tenantId, userId, input.endpoint, input.keys.p256dh, input.keys.auth, userAgent ?? null],
    );
  }
  return getPushSettings(client, tenantId, userId);
}

export async function removePushSubscription(
  client: Db,
  tenantId: string,
  userId: string,
  endpoint: string,
): Promise<PushSettings> {
  await client.query(
    'delete from push_subscriptions where tenant_id = $1 and user_id = $2 and endpoint = $3',
    [tenantId, userId, endpoint],
  );
  // No device left: switch alerts off so the status in Settings stays true.
  const left = await client.query(
    'select count(*) as count from push_subscriptions where tenant_id = $1 and user_id = $2',
    [tenantId, userId],
  );
  if (Number(left.rows[0]?.count ?? 0) === 0) {
    await client.query(
      "update push_preferences set enabled = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where tenant_id = $1 and user_id = $2",
      [tenantId, userId],
    );
  }
  return getPushSettings(client, tenantId, userId);
}

export async function updatePushPreferences(
  client: Db,
  tenantId: string,
  userId: string,
  patch: { enabled?: boolean; new_leads?: boolean; new_messages?: boolean },
): Promise<PushSettings> {
  const cur = await getPushSettings(client, tenantId, userId);
  const enabled = patch.enabled ?? cur.enabled;
  const newLeads = patch.new_leads ?? cur.new_leads;
  const newMessages = patch.new_messages ?? cur.new_messages;
  if (enabled && cur.subscriptions === 0) {
    throw new DomainError('no_subscription', 409, 'Turn on notifications on a device first.');
  }
  await client.query(
    `insert into push_preferences (user_id, tenant_id, enabled, new_leads, new_messages, updated_at)
     values ($1, $2, $3, $4, $5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     on conflict (user_id) do update set
       tenant_id = excluded.tenant_id,
       enabled = excluded.enabled,
       new_leads = excluded.new_leads,
       new_messages = excluded.new_messages,
       updated_at = excluded.updated_at`,
    [userId, tenantId, enabled ? 1 : 0, newLeads ? 1 : 0, newMessages ? 1 : 0],
  );
  return getPushSettings(client, tenantId, userId);
}

/** Send a test alert to the user's own devices. */
export async function sendTestPush(
  client: Db,
  tenantId: string,
  userId: string,
): Promise<{ sent: number; failed: number }> {
  const subs = await client.query(
    'select id, endpoint, p256dh, auth from push_subscriptions where tenant_id = $1 and user_id = $2',
    [tenantId, userId],
  );
  if (subs.rows.length === 0) throw new DomainError('no_subscription', 409, 'Turn on notifications on a device first.');
  const user = await client.query('select locale from users where id = $1 and tenant_id = $2 limit 1', [userId, tenantId]);
  const es = user.rows[0]?.locale === 'es';
  const message: PushMessage = {
    title: es ? 'Notificación de prueba' : 'Test notification',
    body: es ? 'Las notificaciones funcionan en este dispositivo.' : 'Notifications work on this device.',
    url: '/#/settings',
    tag: 'test',
  };
  const keys = await getVapidKeys(client);
  let sent = 0;
  let failed = 0;
  for (const row of subs.rows) {
    const result = await sendWebPush(
      { id: String(row.id), endpoint: String(row.endpoint), p256dh: String(row.p256dh), auth: String(row.auth) },
      message,
      keys,
    );
    if (result.ok) sent += 1;
    else {
      failed += 1;
      if (result.gone) await client.query('delete from push_subscriptions where id = $1 and tenant_id = $2', [row.id, tenantId]);
    }
  }
  return { sent, failed };
}
