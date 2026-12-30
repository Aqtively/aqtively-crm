import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { STATE_CODES } from './constants.js';

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  return v.length > 0 ? v : null;
}

/** Returns E.164 (for example +18135550142) or null when the number is not valid. Default region: US. */
export function normalizePhone(raw: string | null | undefined, defaultCountry: 'US' = 'US'): string | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const parsed = parsePhoneNumberFromString(cleaned, defaultCountry);
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number; // E.164
}

export function normalizeState(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim().toUpperCase();
  return STATE_CODES.has(v) ? v : null;
}

export function isEmail(raw: string): boolean {
  // Simple, practical check. Real verification happens by sending mail later.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
}

export function normalizeName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}
