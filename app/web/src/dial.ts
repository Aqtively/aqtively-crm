// Click-to-dial links. The agent picks where calls open (Google Voice now;
// more providers can be added here later, such as a CRM softphone or Twilio).
export type DialProvider = 'google_voice' | 'tel';

export const DIAL_PROVIDERS: { id: DialProvider; label: string }[] = [
  { id: 'google_voice', label: 'Google Voice' },
  { id: 'tel', label: 'Phone app' },
];

const KEY = 'aqtively.dial_provider';

export function getDialProvider(): DialProvider {
  try {
    return localStorage.getItem(KEY) === 'tel' ? 'tel' : 'google_voice';
  } catch {
    return 'google_voice';
  }
}

export function setDialProvider(p: DialProvider): void {
  try {
    localStorage.setItem(KEY, p);
  } catch {
    // ignore storage errors (private mode)
  }
}

// Link that starts a call to the E.164 number with the given provider.
export function dialHref(phoneE164: string, provider: DialProvider): string {
  if (provider === 'tel') return `tel:${phoneE164}`;
  return `https://voice.google.com/u/0/calls?a=nc,${encodeURIComponent(phoneE164)}`;
}

// (415) 555-0100 for US numbers; other numbers stay as E.164.
export function prettyPhone(phoneE164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phoneE164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : phoneE164;
}
