import { api, ApiError } from './api';

// State for "My iPhone" calls started from the CRM. DialButton calls
// startBridgeCall; BridgeCallBar listens for the event and shows the result.

export interface BridgeState {
  kind: 'calling' | 'ok' | 'error';
  leadName: string;
  errorKey?: string;
  at: number;
}

const EVENT = 'aqtively:bridge-call';
let state: BridgeState | null = null;

export function getBridgeState(): BridgeState | null {
  return state;
}

function emit(): void {
  try {
    window.dispatchEvent(new Event(EVENT));
  } catch {
    // ignore (no window)
  }
}

export function dismissBridgeState(): void {
  state = null;
  emit();
}

export async function startBridgeCall(leadId: string, leadName: string): Promise<boolean> {
  // Ignore a second click while the first call is still starting.
  if (state?.kind === 'calling' && Date.now() - state.at < 20000) return false;
  state = { kind: 'calling', leadName, at: Date.now() };
  emit();
  try {
    await api.startBridgeCall(leadId);
    state = { kind: 'ok', leadName, at: Date.now() };
    emit();
    return true;
  } catch (err) {
    const code = err instanceof ApiError ? err.code : '';
    const map: Record<string, string> = {
      outside_calling_hours: 'dial.iphoneHours',
      dnc_blocked: 'dial.iphoneDnc',
      iphone_missing: 'dial.iphoneMissing',
      calling_not_configured: 'dial.iphoneSetup',
      twilio_not_configured: 'dial.iphoneSetup',
      no_phone: 'dial.iphoneNoPhone',
    };
    state = { kind: 'error', leadName, errorKey: map[code] ?? 'dial.iphoneError', at: Date.now() };
    emit();
    return false;
  }
}
