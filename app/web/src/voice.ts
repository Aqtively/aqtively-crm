// Shared voice choice for the CRM. Read-aloud and the live voice call in AI Coach
// use the same saved voice. The list hides robotic legacy voices when natural or
// good voices exist, so the default is the most human voice the browser offers.
const KEY = 'aqtively_voice_choice_v1';

export type VoiceQuality = 'natural' | 'good' | 'basic';
export type VoiceLang = 'en' | 'es';

export interface VoiceInfo {
  voice: SpeechSynthesisVoice;
  name: string;
  lang: string;
  quality: VoiceQuality;
  label: string;
}

// Legacy and screen-reader style voices that sound robotic.
const ROBOTIC_RE =
  /espeak|compact|microsoft (david|zira|mark|hazel|george|susan|richard|sean|eva|bart|linda|heera|ravi|james|eric|christopher|jane)|albert|fred|junior|ralph|kathy|victoria|agnes|princess/i;
const NATURAL_RE = /natural|neural|premium|enhanced/i;
const GOOD_RE = /google|siri/i;

const LANG_NAMES: Record<string, string> = {
  'en-us': 'English (US)',
  'en-gb': 'English (UK)',
  'en-au': 'English (Australia)',
  'en-ca': 'English (Canada)',
  'en-in': 'English (India)',
  'es-us': 'Spanish (US)',
  'es-es': 'Spanish (Spain)',
  'es-mx': 'Spanish (Mexico)',
  'es-419': 'Spanish (Latin America)',
};

function voiceLangCode(v: { lang?: string }): VoiceLang | null {
  const l = String(v.lang ?? '').toLowerCase();
  if (l.startsWith('en')) return 'en';
  if (l.startsWith('es')) return 'es';
  return null;
}

/** Classify a browser voice by how human it sounds. */
export function voiceQuality(v: { name?: string }): VoiceQuality {
  const name = String(v.name ?? '');
  if (NATURAL_RE.test(name)) return 'natural';
  if (ROBOTIC_RE.test(name)) return 'basic';
  if (GOOD_RE.test(name)) return 'good';
  return 'good';
}

/** Short readable name: "Microsoft Aria Online (Natural) - English (United States)" -> "Aria". */
export function shortVoiceName(name: string): string {
  return String(name || '')
    .replace(/^microsoft\s+/i, '')
    .replace(/\s+online\b.*$/i, '')
    .replace(/\s*\(natural\)\s*/i, ' ')
    .replace(/\s*\(enhanced\)\s*/i, ' ')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function langLabel(lang: string): string {
  const key = String(lang ?? '').toLowerCase().replace('_', '-');
  return LANG_NAMES[key] ?? String(lang ?? '').toUpperCase();
}

export function voiceLabel(v: SpeechSynthesisVoice): string {
  const base = shortVoiceName(v.name) || v.name;
  const tag = langLabel(v.lang);
  return voiceQuality(v) === 'natural' ? `${base} · Natural · ${tag}` : `${base} · ${tag}`;
}

/** Voices for one language, most human first. Hides basic voices unless asked. */
export function listVoices(voices: SpeechSynthesisVoice[], lang: VoiceLang, includeBasic = false): VoiceInfo[] {
  const same = voices.filter((v) => voiceLangCode(v) === lang);
  const all = (same.length > 0 ? same : voices).slice();
  all.sort((a, b) => rank(b, lang) - rank(a, lang) || a.name.localeCompare(b.name));
  const infos = all.map((v) => ({
    voice: v,
    name: v.name,
    lang: v.lang,
    quality: voiceQuality(v),
    label: voiceLabel(v),
  }));
  const human = infos.filter((i) => i.quality !== 'basic');
  return includeBasic || human.length === 0 ? infos : human;
}

function rank(v: SpeechSynthesisVoice, lang: VoiceLang): number {
  const q = voiceQuality(v);
  let n = q === 'natural' ? 30 : q === 'good' ? 20 : 10;
  const l = String(v.lang ?? '').toLowerCase();
  if (l.startsWith(lang)) n += 4;
  if (l === `${lang}-us`) n += 2;
  if (l === 'es-us' || l === 'es-mx') n += 1;
  if (!v.localService) n += 1;
  return n;
}

export type VoiceSource = 'auto' | 'open_source' | 'paid' | 'browser';
export interface VoiceSourcePref {
  source: VoiceSource;
  open_source?: string;
  paid?: string;
}

const SOURCE_KEY = 'aqtively_voice_source_v1';

/** Saved voice source for read-aloud and live calls: auto, open-source worker, paid or browser. */
export function getVoiceSourcePref(): VoiceSourcePref {
  try {
    const raw = localStorage.getItem(SOURCE_KEY);
    if (!raw) return { source: 'auto' };
    const obj = JSON.parse(raw) as VoiceSourcePref;
    const source = obj?.source;
    if (source === 'open_source' || source === 'paid' || source === 'browser' || source === 'auto') {
      return { ...obj, source };
    }
  } catch {
    // ignore storage errors
  }
  return { source: 'auto' };
}

export function storeVoiceSourcePref(pref: VoiceSourcePref): void {
  try {
    localStorage.setItem(SOURCE_KEY, JSON.stringify(pref));
  } catch {
    // ignore storage errors
  }
}

export function getStoredVoice(lang: VoiceLang): string {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return '';
    const obj = JSON.parse(raw) as Record<string, string>;
    return typeof obj?.[lang] === 'string' ? obj[lang] : '';
  } catch {
    return '';
  }
}

export function storeVoice(lang: VoiceLang, name: string): void {
  try {
    const raw = localStorage.getItem(KEY);
    const obj = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    if (name) obj[lang] = name;
    else delete obj[lang];
    localStorage.setItem(KEY, JSON.stringify(obj));
  } catch {
    // ignore storage errors
  }
}

/** Best voice for the language: saved choice, then the most human voice available. */
export function pickVoice(
  voices: SpeechSynthesisVoice[],
  lang: VoiceLang,
  preferredName = '',
): SpeechSynthesisVoice | undefined {
  const same = voices.filter((v) => voiceLangCode(v) === lang);
  const pool = same.length > 0 ? same : voices.slice();
  if (pool.length === 0) return undefined;
  const wanted = preferredName || getStoredVoice(lang);
  if (wanted) {
    const hit = pool.find((v) => v.name === wanted);
    if (hit) return hit;
  }
  pool.sort((a, b) => rank(b, lang) - rank(a, lang) || a.name.localeCompare(b.name));
  return pool[0];
}
