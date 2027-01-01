import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The worker is plain ESM (.mjs), so load it by URL. Importing it must not start
// the polling loop (main only runs when the file is executed directly).
interface WorkerConfig {
  provider: 'telnyx' | 'twilio';
  from: string;
  apiKey?: string;
  accountSid?: string;
  appId?: string;
  messagingProfileId?: string;
  sid?: string;
  auth?: string;
  voiceName: string;
  voiceLang: string;
}
interface WorkerModule {
  readConfig: () => WorkerConfig | null;
  sendSms: (job: { to_phone: string; body: string }, cfg: WorkerConfig) => Promise<string | null>;
  sendVoiceDrop: (job: { to_phone: string; body: string }, cfg: WorkerConfig) => Promise<string | null>;
}

let worker: WorkerModule;

const ENV_KEYS = [
  'TELNYX_API_KEY',
  'TELNYX_ACCOUNT_SID',
  'TELNYX_TEXML_APP_ID',
  'TELNYX_PHONE_NUMBER',
  'TELNYX_MESSAGING_PROFILE_ID',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_FROM_NUMBER',
  'MESSAGE_FROM_NUMBER',
  'VOICE_NAME',
  'VOICE_LANG',
] as const;
const savedEnv: Record<string, string | undefined> = {};

function clearProviderEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

function useTelnyx() {
  process.env.TELNYX_API_KEY = 'KEY_telnyx_test';
  process.env.TELNYX_ACCOUNT_SID = 'f5586561-8ff0-4291-a51b-c7dfe4139ff9';
  process.env.TELNYX_TEXML_APP_ID = '1293384261075731499';
  process.env.TELNYX_PHONE_NUMBER = '+18135550100';
  process.env.TELNYX_MESSAGING_PROFILE_ID = 'msg_profile_1';
}

function useTwilio() {
  process.env.TWILIO_ACCOUNT_SID = 'ACtwilio_test_0001';
  process.env.TWILIO_AUTH_TOKEN = 'twilio_auth_secret';
  process.env.TWILIO_FROM_NUMBER = '+18135550199';
}

function stubFetch(responseBody: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchMock = vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(responseBody), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

beforeAll(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  clearProviderEnv();
  const workerUrl = new URL('../../worker/message_worker.mjs', import.meta.url).href;
  worker = (await import(workerUrl)) as WorkerModule;
});

beforeEach(() => {
  clearProviderEnv();
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearProviderEnv();
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('message worker provider config', () => {
  it('returns null when no provider is complete', () => {
    expect(worker.readConfig()).toBeNull();
    // Incomplete Telnyx and Twilio sets are ignored.
    process.env.TELNYX_API_KEY = 'KEY_only';
    process.env.TWILIO_ACCOUNT_SID = 'AC_only';
    process.env.TWILIO_AUTH_TOKEN = 'token_only';
    expect(worker.readConfig()).toBeNull();
  });

  it('picks Telnyx first when both providers are set', () => {
    useTelnyx();
    useTwilio();
    const cfg = worker.readConfig();
    expect(cfg).toMatchObject({
      provider: 'telnyx',
      from: '+18135550100',
      accountSid: 'f5586561-8ff0-4291-a51b-c7dfe4139ff9',
      appId: '1293384261075731499',
      messagingProfileId: 'msg_profile_1',
    });
  });

  it('falls back to Twilio when Telnyx is incomplete', () => {
    process.env.TELNYX_API_KEY = 'KEY_only';
    useTwilio();
    const cfg = worker.readConfig();
    expect(cfg).toMatchObject({
      provider: 'twilio',
      from: '+18135550199',
      sid: 'ACtwilio_test_0001',
      auth: 'twilio_auth_secret',
    });
  });
});

describe('message worker Telnyx sends', () => {
  it('sends one SMS with the Telnyx messages API and returns the message id', async () => {
    useTelnyx();
    const cfg = worker.readConfig()!;
    const { calls } = stubFetch({ data: { id: 'tx_msg_1' } });

    const id = await worker.sendSms({ to_phone: '+18135550001', body: 'Hello from the CRM' }, cfg);

    expect(id).toBe('tx_msg_1');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.telnyx.com/v2/messages');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer KEY_telnyx_test');
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      from: '+18135550100',
      to: '+18135550001',
      text: 'Hello from the CRM',
      messaging_profile_id: 'msg_profile_1',
    });
  });

  it('omits the messaging profile when it is not set', async () => {
    useTelnyx();
    delete process.env.TELNYX_MESSAGING_PROFILE_ID;
    const cfg = worker.readConfig()!;
    const { calls } = stubFetch({ data: { id: 'tx_msg_2' } });

    await worker.sendSms({ to_phone: '+18135550001', body: 'Hi' }, cfg);

    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toEqual({ from: '+18135550100', to: '+18135550001', text: 'Hi' });
  });

  it('throws the Telnyx error detail when SMS is rejected', async () => {
    useTelnyx();
    const cfg = worker.readConfig()!;
    stubFetch({ errors: [{ title: 'Unprocessable', detail: 'Invalid from number' }] }, 422);

    await expect(worker.sendSms({ to_phone: '+18135550001', body: 'Hi' }, cfg)).rejects.toThrow('Invalid from number');
  });

  it('sends one voice drop with TeXML and escapes the message text', async () => {
    useTelnyx();
    const cfg = worker.readConfig()!;
    const { calls } = stubFetch({ call_sid: 'v3:tx_call_1' });

    const id = await worker.sendVoiceDrop({ to_phone: '+18135550001', body: 'Quote <test> & "more"' }, cfg);

    expect(id).toBe('v3:tx_call_1');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.telnyx.com/v2/texml/Accounts/f5586561-8ff0-4291-a51b-c7dfe4139ff9/Calls');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer KEY_telnyx_test');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({
      From: '+18135550100',
      To: '+18135550001',
      ApplicationSid: '1293384261075731499',
    });
    expect(body.Texml).toBe(
      '<Response><Say voice="Polly.Joanna" language="en-US">Quote &lt;test&gt; &amp; &quot;more&quot;</Say></Response>',
    );
  });

  it('throws the Telnyx error detail when a voice drop is rejected', async () => {
    useTelnyx();
    const cfg = worker.readConfig()!;
    stubFetch({ errors: [{ title: 'Forbidden', detail: 'Outbound voice profile missing' }] }, 403);

    await expect(worker.sendVoiceDrop({ to_phone: '+18135550001', body: 'Hi' }, cfg)).rejects.toThrow(
      'Outbound voice profile missing',
    );
  });
});

describe('message worker Twilio sends', () => {
  it('sends one SMS with the Twilio messages API and returns the sid', async () => {
    useTwilio();
    const cfg = worker.readConfig()!;
    const { calls } = stubFetch({ sid: 'SM123' }, 201);

    const id = await worker.sendSms({ to_phone: '+18135550002', body: 'Hello from Twilio' }, cfg);

    expect(id).toBe('SM123');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtwilio_test_0001/Messages.json');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    const expectedAuth = 'Basic ' + Buffer.from('ACtwilio_test_0001:twilio_auth_secret').toString('base64');
    expect(headers.Authorization).toBe(expectedAuth);
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get('To')).toBe('+18135550002');
    expect(form.get('From')).toBe('+18135550199');
    expect(form.get('Body')).toBe('Hello from Twilio');
  });

  it('throws the Twilio error message when SMS is rejected', async () => {
    useTwilio();
    const cfg = worker.readConfig()!;
    stubFetch({ message: 'The number +18135550199 is not SMS capable' }, 400);

    await expect(worker.sendSms({ to_phone: '+18135550002', body: 'Hi' }, cfg)).rejects.toThrow(
      'The number +18135550199 is not SMS capable',
    );
  });

  it('sends one voice drop with Twilio TwiML and returns the sid', async () => {
    useTwilio();
    process.env.VOICE_NAME = 'Polly.Lupe';
    process.env.VOICE_LANG = 'es-US';
    const cfg = worker.readConfig()!;
    const { calls } = stubFetch({ sid: 'CA123' }, 201);

    const id = await worker.sendVoiceDrop({ to_phone: '+18135550002', body: 'Hola & adiós' }, cfg);

    expect(id).toBe('CA123');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtwilio_test_0001/Calls.json');
    const headers = calls[0].init.headers as Record<string, string>;
    const expectedAuth = 'Basic ' + Buffer.from('ACtwilio_test_0001:twilio_auth_secret').toString('base64');
    expect(headers.Authorization).toBe(expectedAuth);
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get('To')).toBe('+18135550002');
    expect(form.get('From')).toBe('+18135550199');
    expect(form.get('Twiml')).toBe(
      '<Response><Say voice="Polly.Lupe" language="es-US">Hola &amp; adiós</Say></Response>',
    );
  });

  it('throws the Twilio error message when a voice drop is rejected', async () => {
    useTwilio();
    const cfg = worker.readConfig()!;
    stubFetch({ message: 'Call not permitted' }, 403);

    await expect(worker.sendVoiceDrop({ to_phone: '+18135550002', body: 'Hi' }, cfg)).rejects.toThrow(
      'Call not permitted',
    );
  });
});
