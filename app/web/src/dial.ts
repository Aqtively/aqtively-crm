// Click-to-dial links and providers. The agent picks where calls open:
// Google Voice (link opens Voice), My iPhone (CRM starts a Telnyx or Twilio bridge call
// to the agent's iPhone, then connects the lead), or Phone app (tel: link).
export type DialProvider = 'google_voice' | 'my_iphone' | 'tel';

export const DIAL_PROVIDERS: { id: DialProvider; label: string }[] = [
  { id: 'google_voice', label: 'Google Voice' },
  { id: 'my_iphone', label: 'My iPhone (CRM call)' },
  { id: 'tel', label: 'Phone app' },
];

const KEY = 'aqtively.dial_provider';
const PENDING_KEY = 'aqtively.pending_dial';
const PENDING_EVENT = 'aqtively:dial-pending';
const PENDING_TTL_MS = 20 * 60 * 1000;

export function getDialProvider(): DialProvider {
  try {
    const raw = localStorage.getItem(KEY);
    return raw === 'tel' || raw === 'my_iphone' ? raw : 'google_voice';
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
  notifyPending();
}

/**
 * Google Voice call link. The plain Google Voice link loses the number when the
 * user is signed out: Google sends them to the sign-in page or the marketing
 * page and the call is forgotten. So we go to Google sign-in first with the
 * call link as the "continue" address. After sign-in Google goes back to the
 * call page with the number ready to call. When the user is already signed in,
 * Google skips the sign-in form and goes straight to the call page.
 */
export function googleVoiceDialUrl(phoneE164: string): string {
  const dial = `https://voice.google.com/u/0/calls?a=nc,${encodeURIComponent(phoneE164)}`;
  return `https://accounts.google.com/ServiceLogin?service=grandcentral&continue=${encodeURIComponent(dial)}`;
}

// Link that starts a call to the E.164 number with the given provider.
// My iPhone calls go through the CRM API, not a link (see DialButton).
export function dialHref(phoneE164: string, provider: DialProvider): string {
  if (provider === 'tel') return `tel:${phoneE164}`;
  return googleVoiceDialUrl(phoneE164);
}

export interface PendingDial {
  phone: string;
  at: number;
}

function notifyPending(): void {
  try {
    window.dispatchEvent(new Event(PENDING_EVENT));
  } catch {
    // ignore (no window in tests)
  }
}

/** Remember the number the user just tried to call so it can be retried after sign-in. */
export function rememberPendingDial(phoneE164: string): void {
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ phone: phoneE164, at: Date.now() }));
  } catch {
    // ignore storage errors (private mode)
  }
  notifyPending();
}

export function getPendingDial(): PendingDial | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as PendingDial;
    if (!v || typeof v.phone !== 'string' || typeof v.at !== 'number') return null;
    if (Date.now() - v.at > PENDING_TTL_MS) return null;
    return v;
  } catch {
    return null;
  }
}

export function clearPendingDial(): void {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // ignore storage errors (private mode)
  }
  notifyPending();
}

// (415) 555-0100 for US numbers; other numbers stay as E.164.
export function prettyPhone(phoneE164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phoneE164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : phoneE164;
}

// Fired on window each time a call is started from a lead phone button.
// LeadsPage listens for it to move the dial queue to the next record.
export const LEAD_DIALED_EVENT = 'aqtively:lead-dialed';
