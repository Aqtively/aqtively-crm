import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type Branding } from './api';

export const DEFAULT_BRANDING: Branding = {
  brand_name: 'Aqtively CRM',
  brand_tagline: null,
  logo_url: null,
  color_primary: '#0f1e3d',
  color_accent: '#f0a020',
  color_bg: '#f4f6fb',
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function rgb(hex: string): [number, number, number] {
  const h = HEX.test(hex) ? hex.slice(1) : '000000';
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function toHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

/** Mix color a toward color b. t = 0 keeps a, t = 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const A = rgb(a);
  const B = rgb(b);
  return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function inkFor(hex: string): string {
  return luminance(hex) > 0.42 ? '#0f1e3d' : '#ffffff';
}

const safe = (v: string, fallback: string) => (HEX.test(v) ? v : fallback);

/** Apply brand colors to the CSS variables used by the whole UI. */
export function applyBranding(b: Branding): void {
  const root = document.documentElement;
  const primary = safe(b.color_primary, DEFAULT_BRANDING.color_primary);
  const accent = safe(b.color_accent, DEFAULT_BRANDING.color_accent);
  const bg = safe(b.color_bg, DEFAULT_BRANDING.color_bg);
  const dark = luminance(primary) < 0.45;
  const shift = (t: number) => (dark ? mix(primary, '#ffffff', t) : mix(primary, '#0b1220', t));
  const set = (k: string, v: string) => root.style.setProperty(k, v);

  set('--navy', primary);
  set('--navy2', shift(0.16));
  set('--bg', bg);
  set('--accent', accent);
  set('--accent-dark', mix(accent, '#000000', 0.22));
  set('--accent-ink', inkFor(accent));
  set('--on-primary', inkFor(primary));
  set('--blue', dark ? mix(primary, '#2563eb', 0.25) : mix(primary, '#000000', 0.2));
  set('--bluebg', mix(primary, '#ffffff', 0.9));
  // Light sidebar in every theme, for better vision.
  set('--side-bg', '#ffffff');
  set('--side-brand', '#12203a');
  set('--side-text', '#33415c');
  set('--side-muted', '#66748c');
  set('--side-line', '#e3e8f1');
  set('--side-hover', mix(primary, '#ffffff', 0.93));
  set('--side-on', mix(primary, '#ffffff', 0.86));
  set('--focus', mix(primary, '#ffffff', 0.55));
  document.title = b.brand_name || DEFAULT_BRANDING.brand_name;
}

interface BrandingValue {
  branding: Branding;
  setBranding: (b: Branding) => void;
  refresh: () => Promise<void>;
}

const BrandingContext = createContext<BrandingValue>({
  branding: DEFAULT_BRANDING,
  setBranding: () => {},
  refresh: async () => {},
});

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBrandingState] = useState<Branding>(DEFAULT_BRANDING);

  const setBranding = useCallback((b: Branding) => {
    setBrandingState(b);
    applyBranding(b);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const b = await api.branding();
      setBranding(b);
    } catch {
      // Keep the default Aqtively CRM look when the server is not ready.
    }
  }, [setBranding]);

  useEffect(() => {
    applyBranding(DEFAULT_BRANDING);
    void refresh();
  }, [refresh]);

  const value = useMemo(() => ({ branding, setBranding, refresh }), [branding, setBranding, refresh]);
  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}

export function useBranding(): BrandingValue {
  return useContext(BrandingContext);
}
