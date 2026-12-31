import { ALL_NAV_ITEMS, type View } from './nav';

export interface Route {
  view: View;
  params: URLSearchParams;
}

const KNOWN_VIEWS: string[] = Array.from(new Set(ALL_NAV_ITEMS.map((i) => i.view)));
const LATER_IDS = ['applications', 'policies', 'commissions'];

/** Reads `#/leads?lead=123` style hashes into a view and its query params. */
export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  let path = '';
  try {
    path = decodeURIComponent(pathPart.split('/')[0] ?? '');
  } catch {
    path = '';
  }
  const params = new URLSearchParams(queryPart);
  if (LATER_IDS.includes(path)) {
    params.set('feature', path);
    return { view: 'soon', params };
  }
  const view = (KNOWN_VIEWS.includes(path) ? path : 'leads') as View;
  return { view, params };
}

export function hashFor(view: View, params?: Record<string, string | null | undefined>): string {
  if (view === 'soon') {
    const feature = params?.feature;
    if (feature) return `#/${feature}`;
  }
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value) sp.set(key, value);
  }
  const q = sp.toString();
  return `#/${view}${q ? `?${q}` : ''}`;
}

/** Moves to a route and adds one browser history entry. */
export function navigateTo(view: View, params?: Record<string, string | null | undefined>): void {
  const next = hashFor(view, params);
  if (window.location.hash !== next) {
    window.location.hash = next;
  } else {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
}

/** Updates the current route in place (no extra Back step). */
export function replaceTo(view: View, params?: Record<string, string | null | undefined>): void {
  const next = hashFor(view, params);
  if (window.location.hash !== next) {
    window.history.replaceState(null, '', next);
  }
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

export function paramsToRecord(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  params.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}
