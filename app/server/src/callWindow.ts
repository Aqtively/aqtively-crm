import { dialerConfig } from './dialer.js';

/**
 * Lead-local calling window.
 *
 * The outbound dialer already limits calls to VOICE_CALLING_HOURS (default
 * 08:00-21:00) in the business time zone. For manual click-to-call from the
 * leads screen the window applies in the LEAD's local time, because the team
 * calls leads nationwide.
 *
 * Some states span two time zones (for example Florida: Eastern and Central).
 * Without a ZIP lookup we do not know which side a lead is on, so we use the
 * strict rule: a call is allowed only while the window is open in EVERY time
 * zone of that state. This can block a few extra minutes, but it never allows
 * a call before the window opens or after it closes in the lead's real zone.
 * States with no state value fall back to the business time zone (like the dialer).
 */

const TZ = {
  ET: 'America/New_York',
  CT: 'America/Chicago',
  MT: 'America/Denver',
  MST: 'America/Phoenix',
  PT: 'America/Los_Angeles',
  AKT: 'America/Anchorage',
  HIT: 'Pacific/Honolulu',
  AST: 'America/Puerto_Rico',
  ChST: 'Pacific/Guam',
  SST: 'Pacific/Pago_Pago',
} as const;

export const STATE_TIMEZONES: Record<string, string[]> = {
  CT: [TZ.ET], ME: [TZ.ET], MA: [TZ.ET], NH: [TZ.ET], RI: [TZ.ET], VT: [TZ.ET],
  NY: [TZ.ET], NJ: [TZ.ET], PA: [TZ.ET], DE: [TZ.ET], MD: [TZ.ET], DC: [TZ.ET],
  VA: [TZ.ET], WV: [TZ.ET], NC: [TZ.ET], SC: [TZ.ET], GA: [TZ.ET], OH: [TZ.ET],
  // States that span Eastern and Central (strict: both must be inside the window).
  FL: [TZ.ET, TZ.CT], MI: [TZ.ET, TZ.CT], IN: [TZ.ET, TZ.CT], KY: [TZ.ET, TZ.CT], TN: [TZ.ET, TZ.CT],
  AL: [TZ.CT], AR: [TZ.CT], IL: [TZ.CT], IA: [TZ.CT], LA: [TZ.CT], MN: [TZ.CT],
  MS: [TZ.CT], MO: [TZ.CT], OK: [TZ.CT], WI: [TZ.CT],
  // States that span Central and Mountain.
  KS: [TZ.CT, TZ.MT], NE: [TZ.CT, TZ.MT], ND: [TZ.CT, TZ.MT], SD: [TZ.CT, TZ.MT], TX: [TZ.CT, TZ.MT],
  CO: [TZ.MT], MT: [TZ.MT], NM: [TZ.MT], UT: [TZ.MT], WY: [TZ.MT], AZ: [TZ.MT, TZ.MST],
  // States that span Mountain and Pacific.
  ID: [TZ.MT, TZ.PT], OR: [TZ.PT, TZ.MT],
  CA: [TZ.PT], NV: [TZ.PT], WA: [TZ.PT],
  AK: [TZ.AKT], HI: [TZ.HIT],
  PR: [TZ.AST], VI: [TZ.AST], GU: [TZ.ChST], MP: [TZ.ChST], AS: [TZ.SST],
};

const ZONE_LABEL: Record<string, string> = {
  [TZ.ET]: 'ET', [TZ.CT]: 'CT', [TZ.MT]: 'MT', [TZ.MST]: 'MST', [TZ.PT]: 'PT',
  [TZ.AKT]: 'AKT', [TZ.HIT]: 'HIT', [TZ.AST]: 'AT', [TZ.ChST]: 'ChST', [TZ.SST]: 'SST',
};

// Sort rank: East to West. Split states use their main (first) zone.
const ZONE_RANK: Record<string, number> = {
  [TZ.ET]: 1, [TZ.CT]: 2, [TZ.AST]: 2, [TZ.MT]: 3, [TZ.MST]: 3, [TZ.PT]: 4,
  [TZ.AKT]: 5, [TZ.HIT]: 6, [TZ.ChST]: 7, [TZ.SST]: 8,
};

export const STATE_TIMEZONE_RANK: Record<string, number> = Object.fromEntries(
  Object.entries(STATE_TIMEZONES).map(([state, zones]) => [state, ZONE_RANK[zones[0]] ?? 9]),
);

/** Time zone zones for a state; unknown or empty state uses the fallback (business) zone. */
export function stateTimezones(state: string | null | undefined, fallbackTz: string): string[] {
  const key = (state ?? '').trim().toUpperCase();
  return STATE_TIMEZONES[key] ?? [fallbackTz];
}

/** Short label for the state's zone(s), e.g. "ET" or "ET/CT". Null when the state is unknown. */
export function stateTimezoneLabel(state: string | null | undefined): string | null {
  const key = (state ?? '').trim().toUpperCase();
  const zones = STATE_TIMEZONES[key];
  if (!zones) return null;
  return zones.map((z) => ZONE_LABEL[z] ?? z).join('/');
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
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
    // Unknown timezone name: fall back to UTC below.
  }
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

/** True when the window is open in every given zone (inclusive start and end). */
export function callWindowOpenForZones(zones: string[], startMinutes: number, endMinutes: number, now: Date): boolean {
  if (zones.length === 0) return false;
  return zones.every((z) => {
    const mins = minutesInZone(now, z);
    return mins >= startMinutes && mins <= endMinutes;
  });
}

export interface LeadCallWindow {
  /** True when a manual call is allowed now in the lead's local time. */
  call_ok: boolean;
  /** IANA zones checked for the lead (one, or both for split states). */
  call_timezones: string[];
  /** Calling window in 24h "HH:MM" (business setting, default 08:00-21:00). */
  call_window: { start: string; end: string };
  /** Short zone label, e.g. "ET" or "ET/CT". Null when the state is unknown. */
  timezone_label: string | null;
}

export function callWindowForState(state: string | null | undefined, now: Date = new Date()): LeadCallWindow {
  const cfg = dialerConfig();
  const zones = stateTimezones(state, cfg.timezone);
  return {
    call_ok: callWindowOpenForZones(zones, cfg.hoursStart, cfg.hoursEnd, now),
    call_timezones: zones,
    call_window: { start: hhmm(cfg.hoursStart), end: hhmm(cfg.hoursEnd) },
    timezone_label: stateTimezoneLabel(state),
  };
}
