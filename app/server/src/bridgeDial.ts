import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizePhone } from './normalize.js';
import { callWindowForState } from './callWindow.js';
import {
  activePhoneProvider,
  bridgeTokenSecret,
  telnyxErrorMessage,
  type ActivePhoneProvider,
} from './telephony.js';

/**
 * Phase 16: click-to-call from the CRM through Telnyx or Twilio.
 *
 * The CRM asks the phone provider to call the signed-in user's iPhone first. When
 * the user answers, the provider fetches our bridge XML URL, which tells it to
 * dial the lead and connect the two legs. The lead sees our phone number as
 * caller ID. If machine detection says the iPhone answered by voicemail, the
 * bridge hangs up instead of dialing the lead.
 *
 * Telnyx (used first when all four are set):
 *   TELNYX_API_KEY          Telnyx API key (also signs the short-lived bridge token)
 *   TELNYX_ACCOUNT_SID      Telnyx account UUID
 *   TELNYX_TEXML_APP_ID     TeXML application ID (the "ApplicationSid" field)
 *   TELNYX_PHONE_NUMBER     voice-capable Telnyx number in E.164 (+1...)
 * Twilio (used when Telnyx is not complete):
 *   TWILIO_ACCOUNT_SID      Twilio account SID (AC...)
 *   TWILIO_AUTH_TOKEN       Twilio auth token (also signs the short-lived bridge token)
 *   TWILIO_PHONE_NUMBER     voice-capable Twilio number in E.164 (+1...)
 * PUBLIC_BASE_URL          public app URL for the bridge callback (defaults to RENDER_EXTERNAL_URL)
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRIDGE_TTL_MS = 10 * 60 * 1000;

export interface DialSettings {
  configured: boolean;
  phone: string | null;
  caller_id: string | null;
}

export async function getDialSettings(client: Db, tenantId: string, userId: string): Promise<DialSettings> {
  const res = await client.query('select dial_phone from users where id = $1 and tenant_id = $2 limit 1', [userId, tenantId]);
  const provider = activePhoneProvider();
  return {
    configured: provider.name !== null,
    phone: (res.rows[0]?.dial_phone as string | null) ?? null,
    caller_id: provider.name ? provider.from : null,
  };
}

export async function setDialPhone(
  client: Db,
  tenantId: string,
  userId: string,
  inputPhone: string | null | undefined,
  ip?: string | null,
): Promise<DialSettings> {
  const raw = (inputPhone ?? '').trim();
  let phone: string | null = null;
  if (raw) {
    phone = normalizePhone(raw);
    if (!phone) throw new DomainError('invalid_phone', 422, 'Phone number is not valid.');
  }
  const res = await client.query('select dial_phone from users where id = $1 and tenant_id = $2 limit 1', [userId, tenantId]);
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'User not found.');
  const before = (res.rows[0].dial_phone as string | null) ?? null;
  await client.query(
    'update users set dial_phone = $3, updated_at = $4 where id = $1 and tenant_id = $2',
    [userId, tenantId, phone, new Date().toISOString()],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'user.dial_phone_updated', 'user', $3, $4, $5, $6)`,
    [
      tenantId,
      userId,
      userId,
      JSON.stringify({ dial_phone: before ? `***${before.slice(-4)}` : null }),
      JSON.stringify({ dial_phone: phone ? `***${phone.slice(-4)}` : null }),
      ip ?? null,
    ],
  );
  const provider = activePhoneProvider();
  return { configured: provider.name !== null, phone, caller_id: provider.name ? provider.from : null };
}

interface BridgePayload {
  /** Lead phone in E.164. */
  p: string;
  /** Caller ID in E.164. */
  c: string;
  /** Expiry in epoch milliseconds. */
  e: number;
}

export function signBridgeToken(payload: BridgePayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyBridgeToken(token: string | undefined, secret: string, nowMs: number = Date.now()): BridgePayload | null {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<BridgePayload>;
    if (typeof data.p !== 'string' || typeof data.c !== 'string' || typeof data.e !== 'number') return null;
    if (data.e < nowMs) return null;
    return { p: data.p, c: data.c, e: data.e };
  } catch {
    return null;
  }
}

function xmlEscape(s: string): string {
  return s.replace(/[<>&"']/g, (ch) => (
    { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch] ?? ch
  ));
}

/**
 * TeXML/TwiML for the voice bridge. The provider calls this URL when the agent
 * answers the iPhone leg. Invalid or expired token -> reject. Voicemail or fax
 * answer -> hang up. Twilio sends AnsweredBy on this URL; Telnyx sends it to the
 * StatusCallback URL, which uses this same route.
 */
export function bridgeTwiml(
  token: string | undefined,
  answeredBy?: string | null,
): { status: number; xml: string } {
  const data = verifyBridgeToken(token, bridgeTokenSecret());
  if (!data) {
    return { status: 403, xml: '<?xml version="1.0" encoding="UTF-8"?><Response><Reject/></Response>' };
  }
  const by = (answeredBy ?? '').toLowerCase();
  if (by.includes('machine') || by === 'fax') {
    return { status: 200, xml: '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>' };
  }
  return {
    status: 200,
    xml:
      '<?xml version="1.0" encoding="UTF-8"?>' +
      `<Response><Dial callerId="${xmlEscape(data.c)}"><Number>${xmlEscape(data.p)}</Number></Dial></Response>`,
  };
}

export interface BridgeCallResult {
  ok: true;
  lead_name: string;
  status: string;
  call_sid: string;
}

async function startTwilioBridgeCall(
  provider: Extract<ActivePhoneProvider, { name: 'twilio' }>,
  agentPhone: string,
  bridgeUrl: string,
): Promise<{ status: string; callSid: string }> {
  const params = new URLSearchParams();
  params.set('To', agentPhone);
  params.set('From', provider.from);
  params.set('Url', bridgeUrl);
  params.set('Timeout', '30');
  // Ask Twilio to detect voicemail before the bridge URL runs; the bridge hangs up on machine.
  params.set('MachineDetection', 'Enable');

  let res: Response;
  try {
    res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(provider.sid)}/Calls.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${provider.sid}:${provider.token}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
        signal: AbortSignal.timeout(15000),
      },
    );
  } catch {
    throw new DomainError('twilio_error', 502, 'Could not reach the call service.');
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || !data || typeof data.sid !== 'string') {
    const msg = typeof data?.message === 'string' ? data.message.slice(0, 200) : `Call service error (${res.status}).`;
    throw new DomainError('twilio_error', 502, msg);
  }
  return { status: typeof data.status === 'string' ? data.status : 'queued', callSid: data.sid };
}

async function startTelnyxBridgeCall(
  provider: Extract<ActivePhoneProvider, { name: 'telnyx' }>,
  agentPhone: string,
  bridgeUrl: string,
): Promise<{ status: string; callSid: string }> {
  // Telnyx TeXML takes the same bridge URL for instructions and for the status
  // callback. With synchronous machine detection, Telnyx sends AnsweredBy to the
  // StatusCallback and uses the XML in that response as the call instructions.
  const payload = {
    From: provider.from,
    To: agentPhone,
    ApplicationSid: provider.appId,
    Url: bridgeUrl,
    UrlMethod: 'GET',
    StatusCallback: bridgeUrl,
    StatusCallbackMethod: 'GET',
    Timeout: 30,
    MachineDetection: 'Enable',
    DetectionMode: 'Premium',
    AsyncAmd: false,
  };

  let res: Response;
  try {
    res = await fetch(
      `https://api.telnyx.com/v2/texml/Accounts/${encodeURIComponent(provider.accountSid)}/Calls`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${provider.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      },
    );
  } catch {
    throw new DomainError('telnyx_error', 502, 'Could not reach the call service.');
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || !data) {
    throw new DomainError('telnyx_error', 502, telnyxErrorMessage(data, `Call service error (${res.status}).`));
  }
  const callSid = String(data.sid ?? data.call_sid ?? data.data?.call_control_id ?? data.data?.sid ?? '');
  return { status: typeof data.status === 'string' ? data.status : 'queued', callSid };
}

/** Ring the user's iPhone through the phone provider; the bridge dials the lead when they answer. */
export async function startBridgeCall(
  client: Db,
  tenantId: string,
  userId: string,
  leadId: string,
  ip?: string | null,
): Promise<BridgeCallResult> {
  if (!UUID_RE.test(leadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const leadRes = await client.query(
    `select l.id, l.do_not_contact, p.first_name, p.last_name, p.phone_e164, p.state, p.dnc
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId],
  );
  const lead = leadRes.rows[0];
  if (!lead) throw new DomainError('not_found', 404, 'Lead not found.');
  if (lead.do_not_contact || lead.dnc) throw new DomainError('dnc_blocked', 409, 'Calls are blocked for this lead.');
  const leadPhone = lead.phone_e164 ? String(lead.phone_e164) : null;
  if (!leadPhone) throw new DomainError('no_phone', 422, 'This lead has no phone number.');

  // Same lead-local calling window as click-to-call: never place a call outside it.
  const win = callWindowForState(lead.state);
  if (!win.call_ok) throw new DomainError('outside_calling_hours', 409, 'Outside allowed call hours for this lead.');

  const userRes = await client.query('select dial_phone from users where id = $1 and tenant_id = $2 limit 1', [userId, tenantId]);
  const agentPhone = (userRes.rows[0]?.dial_phone as string | null) ?? null;
  if (!agentPhone) throw new DomainError('iphone_missing', 409, 'Add your iPhone number in Settings.');

  const provider = activePhoneProvider();
  if (provider.name === null) {
    throw new DomainError('calling_not_configured', 503, 'CRM calling is not set up.');
  }

  const secret = provider.name === 'telnyx' ? provider.apiKey : provider.token;
  const token = signBridgeToken({ p: leadPhone, c: provider.from, e: Date.now() + BRIDGE_TTL_MS }, secret);
  const bridgeUrl = `${provider.base}/api/voice/bridge/twiml?token=${encodeURIComponent(token)}`;

  const result = provider.name === 'telnyx'
    ? await startTelnyxBridgeCall(provider, agentPhone, bridgeUrl)
    : await startTwilioBridgeCall(provider, agentPhone, bridgeUrl);

  const leadName = `${lead.first_name} ${lead.last_name}`.trim();
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.bridge_call_started', 'lead', $3, $4, $5)`,
    [
      tenantId,
      userId,
      leadId,
      JSON.stringify({
        provider: provider.name,
        call_sid: result.callSid,
        lead: leadName,
        agent_phone_last4: agentPhone.slice(-4),
      }),
      ip ?? null,
    ],
  );
  return { ok: true, lead_name: leadName, status: result.status, call_sid: result.callSid };
}
