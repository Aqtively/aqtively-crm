import { useEffect, useState } from 'react';

// Client side of the lead-local calling window. The server sends the lead's
// time zones (one, or both for split states) and the calling window. Every
// click-to-call link checks the clock again before it opens the dialer.

export type LeadSort = 'score' | 'city' | 'state' | 'timezone';

export interface CallWindowFields {
  call_ok?: boolean;
  call_timezones?: string[];
  call_window?: { start: string; end: string };
  timezone_label?: string | null;
}

function parseHHMM(value: string | undefined, fallback: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value ?? '');
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function minutesInZone(now: Date, timezone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
  } catch {
    // Unknown timezone: fall back to UTC below.
  }
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

/** True only while the calling window is open in every time zone of the lead. */
export function callWindowOpen(lead: CallWindowFields, now: Date = new Date()): boolean {
  const zones = lead.call_timezones ?? [];
  const w = lead.call_window;
  if (zones.length === 0 || !w) return false;
  const start = parseHHMM(w.start, 8 * 60);
  const end = parseHHMM(w.end, 21 * 60);
  return zones.every((zone) => {
    const mins = minutesInZone(now, zone);
    return mins >= start && mins <= end;
  });
}

function fmt12(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "8:00 AM–9:00 PM" from the server window. */
export function callWindowText(lead: CallWindowFields): string {
  const w = lead.call_window;
  if (!w) return '';
  const start = parseHHMM(w.start, 8 * 60);
  const end = parseHHMM(w.end, 21 * 60);
  return `${fmt12(start)}–${fmt12(end)}`;
}

/** Current local time in the lead's main time zone, e.g. "2:15 PM". */
export function localTimeLabel(lead: CallWindowFields, now: Date = new Date()): string {
  const zone = lead.call_timezones?.[0];
  if (!zone) return '';
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(now);
  } catch {
    return '';
  }
}

/** Re-render every 20 seconds so open/closed state and local times stay current. */
export function useNow(intervalMs = 20000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
