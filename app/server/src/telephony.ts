import { normalizePhone } from './normalize.js';

/**
 * Phone provider settings for texts and CRM calling.
 *
 * Telnyx is used first when all four variables are set:
 *   TELNYX_API_KEY, TELNYX_ACCOUNT_SID, TELNYX_TEXML_APP_ID, TELNYX_PHONE_NUMBER
 *   TELNYX_MESSAGING_PROFILE_ID  optional, sent with SMS
 * Twilio is the fallback when Telnyx is not complete:
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER
 * PUBLIC_BASE_URL is the public CRM URL (defaults to RENDER_EXTERNAL_URL, then
 * https://crm.aqtively.com).
 */

const env = (name: string) => (process.env[name] ?? '').trim();

function publicBase(): string {
  return (env('PUBLIC_BASE_URL') || env('RENDER_EXTERNAL_URL') || 'https://crm.aqtively.com').replace(/\/+$/, '');
}

export interface TwilioConfig {
  sid: string;
  token: string;
  from: string;
  base: string;
  configured: boolean;
}

export function twilioConfig(): TwilioConfig {
  const sid = env('TWILIO_ACCOUNT_SID');
  const token = env('TWILIO_AUTH_TOKEN');
  const from = normalizePhone(env('TWILIO_PHONE_NUMBER')) ?? '';
  return { sid, token, from, base: publicBase(), configured: Boolean(sid && token && from) };
}

export interface TelnyxConfig {
  apiKey: string;
  accountSid: string;
  appId: string;
  messagingProfileId: string;
  from: string;
  base: string;
  configured: boolean;
}

export function telnyxConfig(): TelnyxConfig {
  const apiKey = env('TELNYX_API_KEY');
  const accountSid = env('TELNYX_ACCOUNT_SID');
  const appId = env('TELNYX_TEXML_APP_ID');
  const messagingProfileId = env('TELNYX_MESSAGING_PROFILE_ID');
  const from = normalizePhone(env('TELNYX_PHONE_NUMBER')) ?? '';
  return {
    apiKey,
    accountSid,
    appId,
    messagingProfileId,
    from,
    base: publicBase(),
    configured: Boolean(apiKey && accountSid && appId && from),
  };
}

export type ActivePhoneProvider =
  | {
      name: 'telnyx';
      from: string;
      base: string;
      apiKey: string;
      accountSid: string;
      appId: string;
      messagingProfileId: string;
    }
  | { name: 'twilio'; from: string; base: string; sid: string; token: string }
  | { name: null; from: ''; base: string };

/** The provider that sends texts and starts bridge calls. Telnyx wins when ready. */
export function activePhoneProvider(): ActivePhoneProvider {
  const tx = telnyxConfig();
  if (tx.configured) {
    return {
      name: 'telnyx',
      from: tx.from,
      base: tx.base,
      apiKey: tx.apiKey,
      accountSid: tx.accountSid,
      appId: tx.appId,
      messagingProfileId: tx.messagingProfileId,
    };
  }
  const tw = twilioConfig();
  if (tw.configured) {
    return { name: 'twilio', from: tw.from, base: tw.base, sid: tw.sid, token: tw.token };
  }
  return { name: null, from: '', base: publicBase() };
}

/** Secret that signs the short-lived bridge token. */
export function bridgeTokenSecret(): string {
  const provider = activePhoneProvider();
  if (provider.name === 'telnyx') return provider.apiKey;
  if (provider.name === 'twilio') return provider.token;
  return '';
}

/** Read a Telnyx error message without leaking credentials. */
export function telnyxErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const obj = data as { errors?: unknown; message?: unknown };
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      const first = obj.errors[0] as { detail?: unknown; title?: unknown };
      const msg =
        typeof first?.detail === 'string' && first.detail
          ? first.detail
          : typeof first?.title === 'string'
            ? first.title
            : '';
      if (msg) return msg.slice(0, 200);
    }
    if (typeof obj.message === 'string' && obj.message) return obj.message.slice(0, 200);
  }
  return fallback;
}

/** Send one text through Telnyx or Twilio. Throws a readable error on failure. */
export async function sendProviderSms(to: string, body: string): Promise<void> {
  const provider = activePhoneProvider();

  if (provider.name === 'telnyx') {
    const payload: Record<string, string> = { from: provider.from, to, text: body };
    if (provider.messagingProfileId) payload.messaging_profile_id = provider.messagingProfileId;
    let res: Response;
    try {
      res = await fetch('https://api.telnyx.com/v2/messages', {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new Error('Could not reach Telnyx.');
    }
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new Error(telnyxErrorMessage(data, `Telnyx SMS failed with HTTP ${res.status}`));
    return;
  }

  if (provider.name === 'twilio') {
    const form = new URLSearchParams({ To: to, From: provider.from, Body: body });
    let res: Response;
    try {
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(provider.sid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${provider.sid}:${provider.token}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new Error('Could not reach Twilio.');
    }
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) throw new Error(data.message || `Twilio SMS failed with HTTP ${res.status}`);
    return;
  }

  throw new Error('A phone provider is not set up on the server. Add Telnyx keys or Twilio keys.');
}
