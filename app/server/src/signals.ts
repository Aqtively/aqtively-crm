import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizeEmail, normalizePhone, isEmail } from './normalize.js';

/**
 * Signals & Outbound (Business Protection, phase 0).
 *
 * Free public-record sources feed signals into Business Protection. Every source is off
 * until the owner turns it on. A small worker (app/worker/signal_worker.mjs) claims a run,
 * reads the public file, and posts back candidate signals. The CRM removes repeats,
 * matches or creates a Business Protection record, and stores the proof link.
 *
 * Env:
 *   SIGNAL_WORKER_TOKEN   shared secret for /api/signals/worker/*
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const env = (name: string) => (process.env[name] ?? '').trim();

// ---------- Source registry ----------

export interface SignalSourceDef {
  key: string;
  state: string;
  state_name: string;
  kind: 'license' | 'sba' | 'jobs' | 'news';
  label: string;
  description: string;
  cadence: 'weekly' | 'quarterly';
  interval_days: number;
  dataset_url: string;
  /** Extra public files that belong to the same source (for example Virginia Class A, B and C). */
  dataset_urls?: string[];
  /** The source has no original license date. New signals mean first seen after a baseline run. */
  first_seen_only?: boolean;
  /** Initial settings for this source when the owner adds it. */
  default_config?: Partial<SignalSourceConfig>;
}

export const SIGNAL_SOURCE_DEFS: SignalSourceDef[] = [
  {
    key: 'sba_7a_504_loans',
    state: 'US',
    state_name: 'United States',
    kind: 'sba',
    label: 'SBA 7(a) and 504 loans',
    description:
      'Quarterly public FOIA files of SBA 7(a) and 504 loan approvals from the U.S. Small Business Administration. Finds new loans in your cities or ZIP codes. Includes borrower, loan amount, approval date, lender and industry. The file has no phone or email.',
    cadence: 'quarterly',
    interval_days: 90,
    dataset_url: 'https://data.sba.gov/dataset/7a-504-foia',
    default_config: { new_license_days: 120 },
  },
  {
    key: 'public_job_boards',
    state: 'US',
    state_name: 'United States',
    kind: 'jobs',
    label: 'Public job boards (Greenhouse, Ashby, Lever)',
    description:
      'Weekly public job board JSON from company career pages on Greenhouse, Ashby or Lever. Finds new executive roles (president, CEO, CFO, COO, general manager, director of operations) in the last 30 days. Add board URLs or tokens in the source settings. The file has no phone or email.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://boards-api.greenhouse.io/v1/boards/',
    default_config: { new_license_days: 30, include_long_tenure: false },
  },
  {
    key: 'gdelt_business_news',
    state: 'US',
    state_name: 'United States',
    kind: 'news',
    label: 'GDELT business news',
    description:
      'Weekly public news scan from official GDELT 2.0 GKG archive files on Google Cloud Storage. Finds headlines about new executives, acquisitions, funding and expansion in your cities. Public news only. No key needed; scans up to the last 14 days. The file has no phone or email.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://data.gdeltproject.org/gdeltv2/lastupdate.txt',
    default_config: { new_license_days: 14, include_long_tenure: false },
  },
  {
    key: 'fl_dbpr_construction',
    state: 'FL',
    kind: 'license',
    state_name: 'Florida',
    label: 'Florida DBPR construction licenses',
    description:
      'Weekly public file of Florida construction and trade licensees from the Department of Business and Professional Regulation. Finds new licenses and businesses open 15+ years. The file has no phone or email.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://www2.myfloridalicense.com/sto/file_download/extracts/CONSTRUCTIONLICENSE_1.csv',
  },
  {
    key: 'wa_lni_construction',
    state: 'WA',
    kind: 'license',
    state_name: 'Washington',
    label: 'Washington L&I contractor licenses',
    description:
      'Weekly public file of Washington contractors from the Department of Labor & Industries. Finds new licenses and businesses licensed 15+ years. License type codes include CC (construction), EC (electrical) and PC (plumbing). The file has no email.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://data.wa.gov/api/v3/views/m8qx-ubtq/export.csv?accessType=DOWNLOAD',
  },
  {
    key: 'or_ccb_construction',
    state: 'OR',
    kind: 'license',
    state_name: 'Oregon',
    label: 'Oregon CCB contractor licenses',
    description:
      'Weekly public file of active Oregon contractor licenses from the Construction Contractors Board. Finds new licenses and businesses licensed 15+ years. License type codes include RGC, RSC, CGC1, CGC2, CSC1 and CSC2.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://data.oregon.gov/api/v3/views/g77e-6bhs/export.csv?accessType=DOWNLOAD',
  },
  {
    key: 'va_dpor_construction',
    state: 'VA',
    kind: 'license',
    state_name: 'Virginia',
    label: 'Virginia DPOR contractor licenses',
    description:
      'Weekly public files of Virginia Class A, B and C contractor licenses from the Department of Professional and Occupational Regulation. Finds new licenses and businesses licensed 15+ years. Active means the expiration date has not passed. License ranks are A, B and C; specialty codes include HIC, RBC, CBC and EMC.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://www.dpor.virginia.gov/sites/default/files/Records%20and%20Documents/Regulant%20List/2705a__crnt.txt',
    dataset_urls: [
      'https://www.dpor.virginia.gov/sites/default/files/Records%20and%20Documents/Regulant%20List/2705a__crnt.txt',
      'https://www.dpor.virginia.gov/sites/default/files/Records%20and%20Documents/Regulant%20List/2705b__crnt.txt',
      'https://www.dpor.virginia.gov/sites/default/files/Records%20and%20Documents/Regulant%20List/2705c__crnt.txt',
    ],
  },
  {
    key: 'tx_tdlr_construction',
    state: 'TX',
    kind: 'license',
    state_name: 'Texas',
    label: 'Texas TDLR contractor licenses',
    description:
      'Weekly public files of Texas electrical, electrical sign and elevator contractors from the Texas Department of Licensing and Regulation. TDLR files have an expiration date but no original issue date or status. Texas signals show licenses first seen after the first baseline run. Codes: EC (electrical), ESC (electrical sign), ELV (elevator).',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://www.tdlr.texas.gov/dbproduction2/Lteecele.csv',
    dataset_urls: [
      'https://www.tdlr.texas.gov/dbproduction2/Lteecele.csv',
      'https://www.tdlr.texas.gov/dbproduction2/Ltescele.csv',
      'https://www.tdlr.texas.gov/dbproduction2/ltelectr.csv',
    ],
    first_seen_only: true,
  },
  {
    key: 'oh_ocilb_construction',
    state: 'OH',
    kind: 'license',
    state_name: 'Ohio',
    label: 'Ohio OCILB contractor licenses',
    description:
      'Weekly roster of active Ohio electrical, HVAC, hydronics, plumbing and refrigeration contractors from the Ohio Construction Industry Licensing Board. The roster lists the license term start, not the original issue date. Ohio signals show licenses first seen after the first baseline run. Codes: EL, HV, HY, PL, RE.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://elicense4.com.ohio.gov/Lookup/GenerateRoster.aspx',
    first_seen_only: true,
  },
  {
    key: 'ca_cslb_construction',
    state: 'CA',
    kind: 'license',
    state_name: 'California',
    label: 'California CSLB contractor licenses',
    description:
      'Weekly public master file of California contractor licenses from the Contractors State License Board. Finds new licenses and businesses licensed 15+ years. Active means a CLEAR status and an unexpired license. Classifications include B, C-2, C-6 and C-36.',
    cadence: 'weekly',
    interval_days: 7,
    dataset_url: 'https://cslb.ca.gov/OnlineServices/DataPortal/DownLoadFile.ashx?fName=MasterLicenseData&type=C',
  },
];

export interface SignalSourceCatalogItem {
  key: string;
  state: string;
  state_name: string;
  kind: 'license' | 'sba' | 'jobs' | 'news';
  label: string;
  description: string;
  cadence: string;
  interval_days: number;
  dataset_url: string;
  dataset_urls: string[];
  first_seen_only: boolean;
}

function catalogItem(def: SignalSourceDef): SignalSourceCatalogItem {
  return {
    key: def.key,
    state: def.state,
    state_name: def.state_name,
    kind: def.kind,
    label: def.label,
    description: def.description,
    cadence: def.cadence,
    interval_days: def.interval_days,
    dataset_url: def.dataset_url,
    dataset_urls: def.dataset_urls ?? [def.dataset_url],
    first_seen_only: Boolean(def.first_seen_only),
  };
}

export interface SignalSourceConfig {
  cities: string[];
  zips: string[];
  occupation_codes: string[];
  include_new_license: boolean;
  new_license_days: number;
  include_long_tenure: boolean;
  min_years_open: number;
  active_only: boolean;
  auto_create_business: boolean;
  max_businesses_per_run: number;
  loan_min_amount: number;
  loan_max_amount: number;
  job_boards: string[];
}

export const DEFAULT_SIGNAL_CONFIG: SignalSourceConfig = {
  cities: [],
  zips: [],
  occupation_codes: [],
  include_new_license: true,
  new_license_days: 60,
  include_long_tenure: true,
  min_years_open: 15,
  active_only: true,
  auto_create_business: false,
  max_businesses_per_run: 50,
  loan_min_amount: 0,
  loan_max_amount: 0,
  job_boards: [],
};

function stringList(value: unknown, max: number, upper: boolean): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const s = (upper ? item.toUpperCase() : item.trim()).trim();
    if (!s) continue;
    seen.add(s.slice(0, max));
    if (seen.size >= 200) break;
  }
  return Array.from(seen);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** Clean and limit a source config. Missing fields use defaults. */
export function sanitizeSignalConfig(raw: unknown): SignalSourceConfig {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const zipsRaw = input.zips === undefined ? DEFAULT_SIGNAL_CONFIG.zips : stringList(input.zips, 10, false);
  for (const z of zipsRaw) {
    if (!/^\d{5}$/.test(z)) throw new DomainError('validation_error', 422, 'Zip codes must be 5 digits.');
  }
  const bool = (key: keyof SignalSourceConfig) =>
    input[key] === undefined ? Boolean(DEFAULT_SIGNAL_CONFIG[key]) : Boolean(input[key]);
  return {
    cities: input.cities === undefined ? [...DEFAULT_SIGNAL_CONFIG.cities] : stringList(input.cities, 80, true),
    zips: zipsRaw,
    occupation_codes:
      input.occupation_codes === undefined
        ? [...DEFAULT_SIGNAL_CONFIG.occupation_codes]
        : stringList(input.occupation_codes, 12, true),
    include_new_license: bool('include_new_license'),
    new_license_days: clampInt(input.new_license_days, DEFAULT_SIGNAL_CONFIG.new_license_days, 1, 365),
    include_long_tenure: bool('include_long_tenure'),
    min_years_open: clampInt(input.min_years_open, DEFAULT_SIGNAL_CONFIG.min_years_open, 1, 80),
    active_only: bool('active_only'),
    auto_create_business: bool('auto_create_business'),
    max_businesses_per_run: clampInt(input.max_businesses_per_run, DEFAULT_SIGNAL_CONFIG.max_businesses_per_run, 1, 200),
    loan_min_amount: clampInt(input.loan_min_amount, DEFAULT_SIGNAL_CONFIG.loan_min_amount, 0, 100_000_000),
    loan_max_amount: clampInt(input.loan_max_amount, DEFAULT_SIGNAL_CONFIG.loan_max_amount, 0, 100_000_000),
    job_boards:
      input.job_boards === undefined
        ? [...DEFAULT_SIGNAL_CONFIG.job_boards]
        : stringList(input.job_boards, 300, false),
  };
}

function safeParse(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ---------- Worker auth ----------

export function signalWorkerAuthorized(token: unknown): boolean {
  const expected = env('SIGNAL_WORKER_TOKEN');
  if (!expected || typeof token !== 'string' || token.length === 0) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- Public shapes ----------

export interface SignalSource {
  key: string;
  state: string;
  state_name: string;
  kind: 'license' | 'sba' | 'jobs' | 'news';
  label: string;
  description: string;
  cadence: string;
  interval_days: number;
  dataset_url: string;
  enabled: boolean;
  config: SignalSourceConfig;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  run_requested_at: string | null;
  next_run_at: string | null;
  pending: boolean;
  updated_at: string;
}

export interface SignalEvent {
  id: string;
  source_key: string;
  type: string;
  business_id: string | null;
  business_name: string;
  dba: string | null;
  person_name: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  email: string | null;
  event_date: string | null;
  found_at: string;
  source_url: string;
  evidence_text: string;
  details: Record<string, unknown>;
  scores: Record<string, number>;
  score: number;
  status: string;
  outreach: SignalOutreachSummary | null;
  created_at: string;
}

export interface SignalOutreachSummary {
  id: string;
  status: string;
  current_step: number;
  total_steps: number;
  recipient_email: string;
  next_run_at: string | null;
}

export interface SignalRun {
  id: string;
  source_key: string;
  status: string;
  worker_id: string | null;
  started_at: string;
  finished_at: string | null;
  rows_scanned: number;
  rows_matched: number;
  signals_new: number;
  businesses_created: number;
  error: string | null;
}

function defOf(key: string): SignalSourceDef | null {
  return SIGNAL_SOURCE_DEFS.find((d) => d.key === key) ?? null;
}

function publicSource(def: SignalSourceDef, row: Record<string, any>, now = Date.now()): SignalSource {
  const enabled = Boolean(row.enabled);
  let config: SignalSourceConfig;
  try {
    config = sanitizeSignalConfig(safeParse(row.config));
  } catch {
    config = { ...DEFAULT_SIGNAL_CONFIG };
  }
  const requested = row.run_requested_at ? String(row.run_requested_at) : null;
  const nextRun = row.next_run_at ? String(row.next_run_at) : null;
  const due = !nextRun || Date.parse(nextRun) <= now;
  return {
    key: def.key,
    state: def.state,
    state_name: def.state_name,
    kind: def.kind,
    label: def.label,
    description: def.description,
    cadence: def.cadence,
    interval_days: def.interval_days,
    dataset_url: def.dataset_url,
    enabled,
    config,
    last_run_at: row.last_run_at ? String(row.last_run_at) : null,
    last_status: row.last_status ? String(row.last_status) : null,
    last_error: row.last_error ? String(row.last_error) : null,
    run_requested_at: requested,
    next_run_at: nextRun,
    pending: enabled && Boolean(requested || due),
    updated_at: String(row.updated_at ?? ''),
  };
}

function publicRun(row: Record<string, any>): SignalRun {
  return {
    id: String(row.id),
    source_key: String(row.source_key),
    status: String(row.status),
    worker_id: row.worker_id ? String(row.worker_id) : null,
    started_at: String(row.started_at),
    finished_at: row.finished_at ? String(row.finished_at) : null,
    rows_scanned: Number(row.rows_scanned ?? 0),
    rows_matched: Number(row.rows_matched ?? 0),
    signals_new: Number(row.signals_new ?? 0),
    businesses_created: Number(row.businesses_created ?? 0),
    error: row.error ? String(row.error) : null,
  };
}

function publicOutreach(row: Record<string, any> | undefined): SignalOutreachSummary | null {
  if (!row) return null;
  return {
    id: String(row.id),
    status: String(row.status),
    current_step: Number(row.current_step ?? 0),
    total_steps: Number(row.total_steps ?? 0),
    recipient_email: String(row.recipient_email),
    next_run_at: row.next_run_at ? String(row.next_run_at) : null,
  };
}

function publicEvent(row: Record<string, any>, outreach?: Record<string, any>): SignalEvent {
  const scoresRaw = safeParse(row.scores);
  const details = safeParse(row.details);
  const scores: Record<string, number> = {};
  for (const [k, v] of Object.entries(scoresRaw)) {
    const n = Number(v);
    if (Number.isFinite(n)) scores[k] = Math.round(n);
  }
  return {
    id: String(row.id),
    source_key: String(row.source_key),
    type: String(row.type),
    business_id: row.business_id ? String(row.business_id) : null,
    business_name: String(row.business_name),
    dba: row.dba ? String(row.dba) : null,
    person_name: row.person_name ? String(row.person_name) : null,
    address_line1: row.address_line1 ? String(row.address_line1) : null,
    city: row.city ? String(row.city) : null,
    state: row.state ? String(row.state) : null,
    zip: row.zip ? String(row.zip) : null,
    phone: cleanText(details.phone, 40),
    email: cleanText(details.email, 200),
    event_date: row.event_date ? String(row.event_date) : null,
    found_at: String(row.found_at),
    source_url: String(row.source_url),
    evidence_text: String(row.evidence_text ?? ''),
    details,
    scores,
    score: Number(row.score ?? 0),
    status: String(row.status),
    outreach: publicOutreach(outreach),
    created_at: String(row.created_at ?? row.found_at),
  };
}

// ---------- Source settings ----------

// States are added by the owner from the state picker. Nothing is added on its own.
export async function listSignalSources(client: Db, tenantId: string): Promise<SignalSource[]> {
  const res = await client.query('select * from signal_sources where tenant_id = $1', [tenantId]);
  const byKey = new Map(res.rows.map((r) => [String(r.key), r]));
  const now = Date.now();
  return SIGNAL_SOURCE_DEFS.filter((def) => byKey.has(def.key)).map((def) => publicSource(def, byKey.get(def.key)!, now));
}

export async function addSignalSource(
  client: Db,
  tenantId: string,
  key: string,
  userId: string | null,
  ip?: string | null,
): Promise<SignalSource> {
  const def = defOf(key);
  if (!def) throw new DomainError('not_found', 404, 'Signal source not found.');
  const existing = await client.query('select key from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, key]);
  if (existing.rows[0]) throw new DomainError('source_exists', 409, 'This state source is already added.');
  const now = nowIso();
  await client.query(
    `insert into signal_sources (tenant_id, key, enabled, config, updated_by, updated_at)
     values ($1, $2, 0, $3, $4, $5)`,
    [tenantId, key, JSON.stringify({ ...DEFAULT_SIGNAL_CONFIG, ...(def.default_config ?? {}) }), userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_source.added', 'signal_source', $3, $4, $5)`,
    [tenantId, userId, key, JSON.stringify({ state: def.state }), ip ?? null],
  );
  const row = await client.query('select * from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, key]);
  return publicSource(def, row.rows[0], Date.parse(now));
}

export async function removeSignalSource(
  client: Db,
  tenantId: string,
  key: string,
  userId: string | null,
  ip?: string | null,
): Promise<{ key: string; removed: boolean }> {
  const def = defOf(key);
  if (!def) throw new DomainError('not_found', 404, 'Signal source not found.');
  const cur = await client.query('select key from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, key]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Signal source not found.');
  const events = await client.query('delete from signal_events where tenant_id = $1 and source_key = $2', [tenantId, key]);
  const runs = await client.query('delete from signal_runs where tenant_id = $1 and source_key = $2', [tenantId, key]);
  const raw = await client.query('delete from signal_raw where tenant_id = $1 and source_key = $2', [tenantId, key]);
  await client.query('delete from signal_sources where tenant_id = $1 and key = $2', [tenantId, key]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_source.removed', 'signal_source', $3, $4, $5)`,
    [
      tenantId, userId, key,
      JSON.stringify({ state: def.state, events: events.rowCount ?? 0, runs: runs.rowCount ?? 0, raw: raw.rowCount ?? 0 }),
      ip ?? null,
    ],
  );
  return { key, removed: true };
}

export async function updateSignalSource(
  client: Db,
  tenantId: string,
  key: string,
  input: { enabled?: boolean; config?: Record<string, unknown> },
  userId: string | null,
  ip?: string | null,
): Promise<SignalSource> {
  const def = defOf(key);
  if (!def) throw new DomainError('not_found', 404, 'Signal source not found.');
  const curRes = await client.query('select * from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, key]);
  const cur = curRes.rows[0];
  if (!cur) throw new DomainError('not_found', 404, 'Signal source not found.');
  const curConfig = sanitizeSignalConfig(safeParse(cur.config));
  const hasInputConfig = input.config && typeof input.config === 'object';
  const mergedConfig = hasInputConfig ? sanitizeSignalConfig({ ...curConfig, ...input.config }) : curConfig;
  const curEnabled = Boolean(cur.enabled);
  const enabled = input.enabled === undefined ? curEnabled : Boolean(input.enabled);
  if (def.kind === 'news' && mergedConfig.new_license_days > 14) {
    throw new DomainError('validation_error', 422, 'Keep the news window at 14 days or less.');
  }
  if (enabled) {
    if (def.kind === 'jobs' && mergedConfig.job_boards.length === 0) {
      throw new DomainError('signal_filter_required', 422, 'Add at least one public job board first.');
    }
    if (def.kind === 'news' && mergedConfig.cities.length === 0) {
      throw new DomainError('signal_filter_required', 422, 'Add at least one city for news first.');
    }
    if (def.kind !== 'jobs' && def.kind !== 'news' && mergedConfig.cities.length === 0 && mergedConfig.zips.length === 0) {
      throw new DomainError('signal_filter_required', 422, 'Add at least one city or ZIP code first.');
    }
  }
  const now = nowIso();
  let nextRunAt = cur.next_run_at ? String(cur.next_run_at) : null;
  let runRequestedAt = cur.run_requested_at ? String(cur.run_requested_at) : null;
  if (enabled && !curEnabled && !runRequestedAt) nextRunAt = now;
  if (!enabled) {
    nextRunAt = null;
    runRequestedAt = null;
  }
  await client.query(
    `update signal_sources
        set enabled = $3, config = $4, next_run_at = $5, run_requested_at = $6,
            updated_by = $7, updated_at = $8
      where tenant_id = $1 and key = $2`,
    [tenantId, key, enabled ? 1 : 0, JSON.stringify(mergedConfig), nextRunAt, runRequestedAt, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_source.updated', 'signal_source', $3, $4, $5)`,
    [tenantId, userId, key, JSON.stringify({ enabled, config: mergedConfig }), ip ?? null],
  );
  const row = await client.query('select * from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, key]);
  return publicSource(def, row.rows[0] ?? {}, Date.parse(now));
}

export async function requestSignalRun(
  client: Db,
  tenantId: string,
  key: string,
  userId: string | null,
  ip?: string | null,
): Promise<SignalSource> {
  const def = defOf(key);
  if (!def) throw new DomainError('not_found', 404, 'Signal source not found.');
  const curRes = await client.query('select * from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, key]);
  const cur = curRes.rows[0];
  if (!cur || !cur.enabled) throw new DomainError('source_disabled', 422, 'Turn on the source first.');
  const now = nowIso();
  await client.query(
    `update signal_sources set run_requested_at = $3, updated_at = $4 where tenant_id = $1 and key = $2`,
    [tenantId, key, now, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_source.run_requested', 'signal_source', $3, $4, $5)`,
    [tenantId, userId, key, now, ip ?? null],
  );
  const row = await client.query('select * from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, key]);
  return publicSource(def, row.rows[0], Date.parse(now));
}

// ---------- Worker: claim and complete ----------

export interface SignalJob {
  run_id: string;
  source_key: string;
  source_label: string;
  dataset_url: string;
  dataset_urls: string[];
  config: SignalSourceConfig;
}

export async function claimSignalRun(client: Db, tenantId: string, workerId: string): Promise<{ job: SignalJob | null }> {
  const now = new Date();
  const nowText = now.toISOString();
  const res = await client.query(
    `select * from signal_sources
      where tenant_id = $1 and enabled = 1
        and (run_requested_at is not null or next_run_at is null or next_run_at <= $2)
      order by coalesce(run_requested_at, next_run_at, '') asc
      limit 5`,
    [tenantId, nowText],
  );
  for (const row of res.rows) {
    const def = defOf(String(row.key));
    if (!def) continue;
    let config: SignalSourceConfig;
    try {
      config = sanitizeSignalConfig(safeParse(row.config));
    } catch {
      continue;
    }
    if (def.kind === 'jobs') {
      if (config.job_boards.length === 0) continue;
    } else if (def.kind === 'news') {
      if (config.cities.length === 0) continue;
    } else if (config.cities.length === 0 && config.zips.length === 0) continue;
    const nextRunAt = new Date(now.getTime() + def.interval_days * 86_400_000).toISOString();
    const upd = await client.query(
      `update signal_sources
          set run_requested_at = null, next_run_at = $3, last_status = 'running', updated_at = $4
        where tenant_id = $1 and key = $2 and enabled = 1
          and (run_requested_at is not null or next_run_at is null or next_run_at <= $5)`,
      [tenantId, def.key, nextRunAt, nowText, nowText],
    );
    if (upd.rowCount < 1) continue;
    const runId = uuid();
    await client.query(
      `insert into signal_runs (id, tenant_id, source_key, status, worker_id, started_at)
       values ($1, $2, $3, 'running', $4, $5)`,
      [runId, tenantId, def.key, workerId, nowText],
    );
    return {
      job: {
        run_id: runId,
        source_key: def.key,
        source_label: def.label,
        dataset_url: def.dataset_url,
        dataset_urls: def.dataset_urls ?? [def.dataset_url],
        config,
      },
    };
  }
  return { job: null };
}

export interface SignalCandidateInput {
  type: 'license_new' | 'license_long_tenure' | 'sba_loan' | 'job_post' | 'news_event';
  /** Set by sources with no original license date. The first run stores a baseline and sends no signals. */
  first_seen?: boolean;
  external_id: string;
  business_name: string;
  dba?: string | null;
  person_name?: string | null;
  occupation_code?: string | null;
  class_code?: string | null;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  phone?: string | null;
  email?: string | null;
  county_code?: string | null;
  license_number?: string | null;
  original_date?: string | null;
  effective_date?: string | null;
  expiration_date?: string | null;
  primary_status?: string | null;
  secondary_status?: string | null;
  loan_amount?: number | null;
  loan_program?: string | null;
  lender_name?: string | null;
  naics_code?: string | null;
  job_title?: string | null;
  news_kind?: string | null;
  source_url: string;
  evidence_text: string;
  event_date?: string | null;
  scores?: Record<string, number>;
}

export interface SignalRunCompleteInput {
  status: 'done' | 'failed';
  error?: string | null;
  rows_scanned?: number;
  candidates?: SignalCandidateInput[];
  /** All license ids in the public file for first-seen sources. Stored as the baseline. */
  seen_ids?: string[];
  worker_id?: string | null;
}

function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function cleanText(v: unknown, max: number): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

function maxScore(scores: Record<string, number>): number {
  let best = 0;
  for (const v of Object.values(scores)) if (Number.isFinite(v) && v > best) best = Math.round(v);
  return best;
}

interface SignalPayload {
  external_id: string;
  type: string;
  business_name: string;
  dba: string | null;
  person_name: string | null;
  occupation_code: string | null;
  class_code: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  email: string | null;
  county_code: string | null;
  license_number: string | null;
  original_date: string | null;
  effective_date: string | null;
  expiration_date: string | null;
  primary_status: string | null;
  secondary_status: string | null;
  loan_amount: number | null;
  loan_program: string | null;
  lender_name: string | null;
  naics_code: string | null;
  job_title: string | null;
  news_kind: string | null;
  source_url: string;
}

async function findMatchingBusinessId(client: Db, tenantId: string, businessName: string, zip: string | null): Promise<string | null> {
  const nameRes = await client.query(
    `select id, name, zip from businesses where tenant_id = $1 and lower(trim(name)) = lower($2) order by created_at asc limit 20`,
    [tenantId, businessName],
  );
  const wantZip = zip ? zip.slice(0, 5) : null;
  const found = nameRes.rows.find((r) => {
    const rName = String(r.name);
    if (normName(rName) !== normName(businessName)) return false;
    if (!wantZip || !r.zip) return true;
    return String(r.zip).slice(0, 5) === wantZip;
  });
  if (found) return String(found.id);
  if (nameRes.rows.length > 0 && !wantZip) return String(nameRes.rows[0].id);
  return null;
}

function sourceMeta(sourceKey: string): { short: string; tag: string } {
  if (sourceKey === 'sba_7a_504_loans') return { short: 'SBA 7(a) and 504 loans', tag: 'SBA' };
  if (sourceKey === 'public_job_boards') return { short: 'Public job board', tag: 'JOB' };
  if (sourceKey === 'gdelt_business_news') return { short: 'GDELT business news', tag: 'NEWS' };
  if (sourceKey === 'fl_dbpr_construction') return { short: 'Florida DBPR construction', tag: 'FL DBPR' };
  if (sourceKey === 'wa_lni_construction') return { short: 'Washington L&I contractor', tag: 'WA L&I' };
  if (sourceKey === 'or_ccb_construction') return { short: 'Oregon CCB contractor', tag: 'OR CCB' };
  if (sourceKey === 'va_dpor_construction') return { short: 'Virginia DPOR contractor', tag: 'VA DPOR' };
  if (sourceKey === 'tx_tdlr_construction') return { short: 'Texas TDLR contractor', tag: 'TX TDLR' };
  if (sourceKey === 'oh_ocilb_construction') return { short: 'Ohio OCILB contractor', tag: 'OH OCILB' };
  if (sourceKey === 'ca_cslb_construction') return { short: 'California CSLB contractor', tag: 'CA CSLB' };
  return { short: 'Public record', tag: 'public record' };
}

interface SignalRank {
  type: string;
  score: number;
  original_date: string | null;
  event_date: string | null;
  external_id: string;
}

/** True when a new row for the same business keeps better license details than the stored row. */
function isBetterSignal(next: SignalRank, current: SignalRank): boolean {
  if (next.score !== current.score) return next.score > current.score;
  if (next.type !== current.type) return next.type === 'license_long_tenure';
  const nextDate = next.original_date ?? next.event_date ?? '';
  const curDate = current.original_date ?? current.event_date ?? '';
  if (nextDate && curDate && nextDate !== curDate) {
    return next.type === 'license_long_tenure' ? nextDate < curDate : nextDate > curDate;
  }
  return next.external_id > current.external_id;
}

async function createBusinessFromSignal(client: Db, tenantId: string, sourceKey: string, payload: SignalPayload): Promise<string> {
  const businessId = uuid();
  const businessName = payload.business_name;
  const dbaValue = payload.dba && payload.dba !== businessName ? payload.dba : null;
  const licenseLabel = payload.license_number ?? payload.external_id;
  const meta = sourceMeta(sourceKey);
  const kind = defOf(sourceKey)?.kind ?? 'license';
  const notes = kind === 'license'
    ? `Added from public record: ${meta.short} license ${licenseLabel}. Source: ${payload.source_url}`
    : `Added from public record: ${meta.short}. Source: ${payload.source_url}`;
  const industry = kind === 'sba'
    ? 'SBA loan borrower'
    : kind === 'jobs'
      ? 'Business with an executive job post'
      : kind === 'news'
        ? 'Business in public news'
        : payload.occupation_code ? `Construction / trades (${meta.tag} ${payload.occupation_code})` : `Construction / trades (${meta.tag})`;
  await client.query(
    `insert into businesses (id, tenant_id, name, dba, entity_type, industry, website, phone, email, address_line1, city, state, zip,
       years_open, employees, annual_revenue, net_profit, total_debt, business_value, valuation_source, buy_sell_status, stage, language, lead_id, notes)
     values ($1, $2, $3, $4, null, $5, null, $6, $7, $8, $9, $10, $11, null, null, null, null, null, null, null, 'none', 'lead', 'en', null, $12)`,
    [
      businessId, tenantId, businessName, dbaValue, industry,
      payload.phone, payload.email, payload.address_line1, payload.city, payload.state ?? defOf(sourceKey)?.state ?? 'FL', payload.zip, notes,
    ],
  );
  if (payload.person_name) {
    await client.query(
      `insert into business_people (id, tenant_id, business_id, person_id, name, role, ownership_pct, is_key_person, phone, email, notes)
       values ($1, $2, $3, null, $4, $5, null, 1, $6, $7, $8)`,
      [
        uuid(), tenantId, businessId, payload.person_name,
        payload.dba ? 'Qualifying agent (licensee)' : 'Licensee',
        payload.phone, payload.email,
        `From public license record ${licenseLabel}.`,
      ],
    );
  }
  return businessId;
}

function cleanPhone(v: unknown): string | null {
  return normalizePhone(cleanText(v, 40));
}

function cleanEmail(v: unknown): string | null {
  const e = normalizeEmail(cleanText(v, 200));
  return e && isEmail(e) ? e : null;
}

/**
 * Contact enrichment from the public record. Fills empty phone and email fields on the
 * business record and its licensee person. Existing values are never overwritten.
 */
async function enrichBusinessContact(
  client: Db,
  tenantId: string,
  businessId: string,
  payload: { phone: string | null; email: string | null; person_name: string | null; source_url: string },
): Promise<void> {
  if (!payload.phone && !payload.email) return;
  const bizRes = await client.query('select phone, email from businesses where id = $1 and tenant_id = $2 limit 1', [businessId, tenantId]);
  const biz = bizRes.rows[0];
  if (!biz) return;
  const addPhone = !biz.phone ? payload.phone : null;
  const addEmail = !biz.email ? payload.email : null;
  if (addPhone || addEmail) {
    await client.query(
      `update businesses
          set phone = coalesce(phone, $3), email = coalesce(email, $4),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        where id = $1 and tenant_id = $2`,
      [businessId, tenantId, payload.phone, payload.email],
    );
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'system', null, 'business.signal_contact_enriched', 'business', $2, $3, null)`,
      [tenantId, businessId, JSON.stringify({ phone: addPhone, email: addEmail, source_url: payload.source_url })],
    );
  }
  if (payload.person_name) {
    await client.query(
      `update business_people
          set phone = coalesce(phone, $3), email = coalesce(email, $4),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        where tenant_id = $1 and business_id = $2 and lower(trim(name)) = lower(trim($5))
          and ((phone is null and $3 is not null) or (email is null and $4 is not null))`,
      [tenantId, businessId, payload.phone, payload.email, payload.person_name],
    );
  }
}

export async function completeSignalRun(
  client: Db,
  tenantId: string,
  runId: string,
  input: SignalRunCompleteInput,
): Promise<{ run: SignalRun; signals_new: number; businesses_created: number }> {
  if (!UUID_RE.test(runId)) throw new DomainError('not_found', 404, 'Run not found.');
  const runRes = await client.query('select * from signal_runs where id = $1 and tenant_id = $2 limit 1', [runId, tenantId]);
  const run = runRes.rows[0];
  if (!run) throw new DomainError('not_found', 404, 'Run not found.');
  if (run.status !== 'running') throw new DomainError('run_already_done', 422, 'This run is already finished.');
  const now = nowIso();
  const sourceKey = String(run.source_key);
  const sourceRowRes = await client.query('select * from signal_sources where tenant_id = $1 and key = $2 limit 1', [tenantId, sourceKey]);
  const sourceConfig = sanitizeSignalConfig(safeParse(sourceRowRes.rows[0]?.config));
  const rawCountRes = await client.query('select count(*) as n from signal_raw where tenant_id = $1 and source_key = $2', [tenantId, sourceKey]);
  const rawCountAtStart = Number(rawCountRes.rows[0]?.n ?? 0);

  if (input.status === 'failed') {
    const err = cleanText(input.error, 500) ?? 'Signal worker failed.';
    await client.query(
      `update signal_runs set status = 'failed', finished_at = $3, error = $4 where id = $1 and tenant_id = $2`,
      [runId, tenantId, now, err],
    );
    await client.query(
      `update signal_sources set last_run_at = $3, last_status = 'failed', last_error = $4, updated_at = $3
        where tenant_id = $1 and key = $2`,
      [tenantId, sourceKey, now, err],
    );
    const out = await client.query('select * from signal_runs where id = $1 and tenant_id = $2 limit 1', [runId, tenantId]);
    return { run: publicRun(out.rows[0]), signals_new: 0, businesses_created: 0 };
  }

  const rowsScanned = clampInt(input.rows_scanned ?? 0, 0, 0, 10_000_000);
  const candidates = Array.isArray(input.candidates) ? input.candidates : [];
  let signalsNew = 0;
  let businessesCreated = 0;
  let matched = 0;

  // Snapshot of raw ids before this run. First-seen sources compare against it.
  const seenBefore = new Set<string>();
  {
    const rawRes = await client.query(
      'select external_id from signal_raw where tenant_id = $1 and source_key = $2',
      [tenantId, sourceKey],
    );
    for (const row of rawRes.rows) seenBefore.add(String(row.external_id));
  }
  const seenIds = Array.from(
    new Set(
      (Array.isArray(input.seen_ids) ? input.seen_ids : [])
        .map((v) => cleanText(v, 64))
        .filter((v): v is string => Boolean(v)),
    ),
  ).slice(0, 100000);
  if (seenIds.length > 0) {
    // Store every id in the public file first. A city or ZIP added later will not
    // make old licenses look new, because they are already in the baseline.
    const chunkSize = 100;
    for (let i = 0; i < seenIds.length; i += chunkSize) {
      const chunk = seenIds.slice(i, i + chunkSize);
      const values: unknown[] = [];
      const tuples: string[] = [];
      for (const ext of chunk) {
        const base = values.length;
        values.push(
          uuid(), tenantId, sourceKey, ext, '{}',
          crypto.createHash('sha256').update(ext).digest('hex'), now,
        );
        tuples.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 7})`);
      }
      await client.query(
        `insert into signal_raw (id, tenant_id, source_key, external_id, payload_json, payload_hash, first_seen_at, last_seen_at)
         values ${tuples.join(', ')}
         on conflict (tenant_id, source_key, external_id) do update set last_seen_at = excluded.last_seen_at`,
        values,
      );
    }
  }

  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const externalId = cleanText(c.external_id, 64);
    const businessName = cleanText(c.business_name, 200);
    const sourceUrl = cleanText(c.source_url, 500);
    if (!externalId || !businessName || !sourceUrl) continue;
    const type = c.type === 'license_long_tenure' || c.type === 'sba_loan' || c.type === 'job_post' || c.type === 'news_event' ? c.type : 'license_new';

    const payload = {
      external_id: externalId,
      type,
      business_name: businessName,
      dba: cleanText(c.dba, 200),
      person_name: cleanText(c.person_name, 200),
      occupation_code: cleanText(c.occupation_code, 12),
      class_code: cleanText(c.class_code, 12),
      address_line1: cleanText(c.address_line1, 160),
      city: cleanText(c.city, 80),
      state: cleanText(c.state, 2),
      zip: cleanText(c.zip, 20),
      phone: cleanPhone(c.phone),
      email: cleanEmail(c.email),
      county_code: cleanText(c.county_code, 10),
      license_number: cleanText(c.license_number, 64),
      original_date: cleanText(c.original_date, 20),
      effective_date: cleanText(c.effective_date, 20),
      expiration_date: cleanText(c.expiration_date, 20),
      primary_status: cleanText(c.primary_status, 4),
      secondary_status: cleanText(c.secondary_status, 4),
      loan_amount: Number.isFinite(Number(c.loan_amount)) && Number(c.loan_amount) > 0 ? Math.round(Number(c.loan_amount)) : null,
      loan_program: cleanText(c.loan_program, 20),
      lender_name: cleanText(c.lender_name, 200),
      naics_code: cleanText(c.naics_code, 20),
      job_title: cleanText(c.job_title, 200),
      news_kind: cleanText(c.news_kind, 40),
      source_url: sourceUrl,
    };
    const stateCode = (payload.state ?? defOf(sourceKey)?.state ?? 'FL').toUpperCase();
    payload.state = stateCode;
    // One stored signal per business (name + state). Extra license rows update it only
    // when they carry better details, such as a higher score or an older tenure date.
    const dedupeKey = `${sourceKey}:biz:${normName(businessName)}:${stateCode}`;
    const isFirstSeen = Boolean(c.first_seen);
    const rawExists = isFirstSeen ? seenBefore.has(externalId) : false;
    const payloadJson = JSON.stringify(payload);
    const hash = crypto.createHash('sha256').update(payloadJson).digest('hex');
    await client.query(
      `insert into signal_raw (id, tenant_id, source_key, external_id, payload_json, payload_hash, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, $6, $7, $7)
       on conflict (tenant_id, source_key, external_id) do update set
         payload_json = excluded.payload_json, payload_hash = excluded.payload_hash, last_seen_at = excluded.last_seen_at`,
      [uuid(), tenantId, sourceKey, externalId, payloadJson, hash, now],
    );
    if (isFirstSeen) {
      // Baseline run stores seen ids only. Later runs signal only ids that were not seen before.
      if (rawCountAtStart === 0 || rawExists) continue;
    }

    const scores: Record<string, number> = {};
    if (c.scores && typeof c.scores === 'object') {
      for (const [k, v] of Object.entries(c.scores)) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0 && n <= 100) scores[k.slice(0, 40)] = Math.round(n);
      }
    }
    const eventDate = cleanText(c.event_date, 20);
    const score = maxScore(scores);
    const evidence = cleanText(c.evidence_text, 1000) ?? `Public record ${externalId}.`;
    const details: Record<string, unknown> = { ...payload };
    if (payload.dba) details.dba = payload.dba;

    const existingRes = await client.query(
      'select * from signal_events where tenant_id = $1 and dedupe_key = $2 limit 1',
      [tenantId, dedupeKey],
    );
    const existing = existingRes.rows[0];
    if (existing) {
      const oldDetails = safeParse(existing.details);
      const current: SignalRank = {
        type: String(existing.type),
        score: Number(existing.score ?? 0),
        original_date: cleanText(oldDetails.original_date, 20),
        event_date: cleanText(existing.event_date, 20),
        external_id: cleanText(oldDetails.external_id, 64) ?? String(existing.dedupe_key),
      };
      const next: SignalRank = {
        type,
        score,
        original_date: payload.original_date,
        event_date: eventDate,
        external_id: externalId,
      };
      if (isBetterSignal(next, current)) {
        await client.query(
          `update signal_events
              set type = $3, business_name = $4, dba = $5, person_name = $6, address_line1 = $7, city = $8, state = $9,
                  zip = $10, event_date = $11, source_url = $12, evidence_text = $13, details = $14, scores = $15,
                  score = $16, updated_at = $17
            where id = $1 and tenant_id = $2`,
          [
            existing.id, tenantId, type, businessName, payload.dba, payload.person_name, payload.address_line1,
            payload.city, stateCode, payload.zip, eventDate, sourceUrl, evidence, JSON.stringify(details),
            JSON.stringify(scores), score, now,
          ],
        );
      }
      if (existing.business_id) {
        await enrichBusinessContact(client, tenantId, String(existing.business_id), payload);
      }
      continue;
    }
    matched += 1;

    // Match an existing Business Protection record by name, then add one if allowed.
    let businessId = await findMatchingBusinessId(client, tenantId, businessName, payload.zip);
    if (!businessId && sourceConfig.auto_create_business && businessesCreated < sourceConfig.max_businesses_per_run) {
      businessId = await createBusinessFromSignal(client, tenantId, sourceKey, payload);
      businessesCreated += 1;
    }
    if (businessId) await enrichBusinessContact(client, tenantId, businessId, payload);

    const eventId = uuid();
    await client.query(
      `insert into signal_events (id, tenant_id, source_key, type, business_id, business_name, dba, person_name, address_line1, city, state, zip,
         event_date, found_at, source_url, evidence_text, details, scores, score, status, dedupe_key, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 'new', $20, $14, $14)`,
      [
        eventId, tenantId, sourceKey, type, businessId, businessName, payload.dba, payload.person_name,
        payload.address_line1, payload.city, stateCode, payload.zip, eventDate, now,
        sourceUrl, evidence, JSON.stringify(details), JSON.stringify(scores), score, dedupeKey,
      ],
    );
    signalsNew += 1;
  }

  await client.query(
    `update signal_runs
        set status = 'done', finished_at = $3, rows_scanned = $4, rows_matched = $5,
            signals_new = $6, businesses_created = $7, error = null
      where id = $1 and tenant_id = $2`,
    [runId, tenantId, now, rowsScanned, matched, signalsNew, businessesCreated],
  );
  await client.query(
    `update signal_sources set last_run_at = $3, last_status = 'done', last_error = null, updated_at = $3
      where tenant_id = $1 and key = $2`,
    [tenantId, sourceKey, now],
  );
  const out = await client.query('select * from signal_runs where id = $1 and tenant_id = $2 limit 1', [runId, tenantId]);
  return { run: publicRun(out.rows[0]), signals_new: signalsNew, businesses_created: businessesCreated };
}

// ---------- Portal data ----------

export async function getSignalsOverview(
  client: Db,
  tenantId: string,
): Promise<{
  sources: SignalSource[];
  catalog: SignalSourceCatalogItem[];
  events: SignalEvent[];
  runs: SignalRun[];
  counts: { new: number; dismissed: number; total: number };
  worker_configured: boolean;
}> {
  const sources = await listSignalSources(client, tenantId);
  const catalog = SIGNAL_SOURCE_DEFS.map(catalogItem);
  const eventsRes = await client.query(
    `select * from signal_events where tenant_id = $1 and status != 'dismissed' order by found_at desc, id desc limit 100`,
    [tenantId],
  );
  const outreachRes = await client.query(
    `select o.id, o.signal_event_id, o.status, o.current_step, o.recipient_email, o.next_run_at,
            (select count(*) from signal_outreach_steps s where s.outreach_id = o.id and s.tenant_id = o.tenant_id) as total_steps
       from signal_outreach o
      where o.tenant_id = $1 and o.signal_event_id is not null
      order by o.created_at desc`,
    [tenantId],
  );
  const outreachByEvent = new Map<string, Record<string, any>>();
  for (const row of outreachRes.rows) {
    const id = String(row.signal_event_id);
    if (!outreachByEvent.has(id)) outreachByEvent.set(id, row);
  }
  const runsRes = await client.query(
    'select * from signal_runs where tenant_id = $1 order by started_at desc limit 20',
    [tenantId],
  );
  const countRes = await client.query(
    'select status, count(*) as n from signal_events where tenant_id = $1 group by status',
    [tenantId],
  );
  const counts = { new: 0, dismissed: 0, total: 0 };
  for (const row of countRes.rows) {
    const n = Number(row.n ?? 0);
    counts.total += n;
    if (row.status === 'new') counts.new = n;
    if (row.status === 'dismissed') counts.dismissed = n;
  }
  return {
    sources,
    catalog,
    events: eventsRes.rows.map((row) => publicEvent(row, outreachByEvent.get(String(row.id)))),
    runs: runsRes.rows.map(publicRun),
    counts,
    worker_configured: Boolean(env('SIGNAL_WORKER_TOKEN')),
  };
}

export async function updateSignalEventStatus(
  client: Db,
  tenantId: string,
  eventId: string,
  status: 'new' | 'dismissed',
  userId: string | null,
  ip?: string | null,
): Promise<SignalEvent> {
  if (!UUID_RE.test(eventId)) throw new DomainError('not_found', 404, 'Signal not found.');
  const cur = await client.query('select id, status from signal_events where id = $1 and tenant_id = $2 limit 1', [eventId, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Signal not found.');
  const now = nowIso();
  await client.query(
    `update signal_events set status = $3, dismissed_at = $4, updated_at = $5 where id = $1 and tenant_id = $2`,
    [eventId, tenantId, status, status === 'dismissed' ? now : null, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_event.status', 'signal_event', $3, $4, $5)`,
    [tenantId, userId, eventId, JSON.stringify({ status }), ip ?? null],
  );
  const out = await client.query('select * from signal_events where id = $1 and tenant_id = $2 limit 1', [eventId, tenantId]);
  const outreachRes = await client.query(
    `select o.id, o.status, o.current_step, o.recipient_email, o.next_run_at,
            (select count(*) from signal_outreach_steps s where s.outreach_id = o.id and s.tenant_id = o.tenant_id) as total_steps
       from signal_outreach o where o.tenant_id = $1 and o.signal_event_id = $2 order by o.created_at desc limit 1`,
    [tenantId, eventId],
  );
  return publicEvent(out.rows[0], outreachRes.rows[0]);
}

export async function addSignalEventToBusiness(
  client: Db,
  tenantId: string,
  eventId: string,
  userId: string | null,
  ip?: string | null,
): Promise<{ event: SignalEvent; business_id: string; created: boolean }> {
  if (!UUID_RE.test(eventId)) throw new DomainError('not_found', 404, 'Signal not found.');
  const curRes = await client.query('select * from signal_events where id = $1 and tenant_id = $2 limit 1', [eventId, tenantId]);
  const cur = curRes.rows[0];
  if (!cur) throw new DomainError('not_found', 404, 'Signal not found.');
  const existingBizId = cur.business_id ? String(cur.business_id) : null;
  const d = safeParse(cur.details);
  const curContact = {
    phone: cleanPhone(d.phone),
    email: cleanEmail(d.email),
    person_name: cleanText(d.person_name, 200) ?? (cur.person_name ? String(cur.person_name) : null),
    source_url: String(cur.source_url ?? ''),
  };
  if (existingBizId) {
    const biz = await client.query('select id from businesses where id = $1 and tenant_id = $2 limit 1', [existingBizId, tenantId]);
    if (biz.rows[0]) {
      await enrichBusinessContact(client, tenantId, existingBizId, curContact);
      return { event: publicEvent(cur, await getEventOutreachRow(client, tenantId, eventId)), business_id: existingBizId, created: false };
    }
  }
  const payload: SignalPayload = {
    external_id: cleanText(d.external_id, 64) ?? String(cur.id),
    type: String(cur.type),
    business_name: String(cur.business_name),
    dba: cleanText(d.dba, 200) ?? (cur.dba ? String(cur.dba) : null),
    person_name: cleanText(d.person_name, 200) ?? (cur.person_name ? String(cur.person_name) : null),
    occupation_code: cleanText(d.occupation_code, 12),
    class_code: cleanText(d.class_code, 12),
    address_line1: cleanText(d.address_line1, 160) ?? (cur.address_line1 ? String(cur.address_line1) : null),
    city: cleanText(d.city, 80) ?? (cur.city ? String(cur.city) : null),
    state: cleanText(d.state, 2) ?? (cur.state ? String(cur.state) : null),
    zip: cleanText(d.zip, 20) ?? (cur.zip ? String(cur.zip) : null),
    phone: curContact.phone,
    email: curContact.email,
    county_code: cleanText(d.county_code, 10),
    license_number: cleanText(d.license_number, 64),
    original_date: cleanText(d.original_date, 20),
    effective_date: cleanText(d.effective_date, 20),
    expiration_date: cleanText(d.expiration_date, 20),
    primary_status: cleanText(d.primary_status, 4),
    secondary_status: cleanText(d.secondary_status, 4),
    loan_amount: Number.isFinite(Number(d.loan_amount)) && Number(d.loan_amount) > 0 ? Math.round(Number(d.loan_amount)) : null,
    loan_program: cleanText(d.loan_program, 20),
    lender_name: cleanText(d.lender_name, 200),
    naics_code: cleanText(d.naics_code, 20),
    job_title: cleanText(d.job_title, 200),
    news_kind: cleanText(d.news_kind, 40),
    source_url: String(cur.source_url ?? ''),
  };
  let businessId = await findMatchingBusinessId(client, tenantId, payload.business_name, payload.zip);
  let created = false;
  if (!businessId) {
    businessId = await createBusinessFromSignal(client, tenantId, String(cur.source_key), payload);
    created = true;
  }
  await enrichBusinessContact(client, tenantId, businessId, payload);
  const now = nowIso();
  await client.query(
    'update signal_events set business_id = $3, updated_at = $4 where id = $1 and tenant_id = $2',
    [eventId, tenantId, businessId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'signal_event.added_to_business', 'signal_event', $3, $4, $5)`,
    [tenantId, userId, eventId, JSON.stringify({ business_id: businessId, created }), ip ?? null],
  );
  const out = await client.query('select * from signal_events where id = $1 and tenant_id = $2 limit 1', [eventId, tenantId]);
  return { event: publicEvent(out.rows[0], await getEventOutreachRow(client, tenantId, eventId)), business_id: businessId, created };
}

async function getEventOutreachRow(client: Db, tenantId: string, eventId: string): Promise<Record<string, any> | undefined> {
  const res = await client.query(
    `select o.id, o.status, o.current_step, o.recipient_email, o.next_run_at,
            (select count(*) from signal_outreach_steps s where s.outreach_id = o.id and s.tenant_id = o.tenant_id) as total_steps
       from signal_outreach o where o.tenant_id = $1 and o.signal_event_id = $2 order by o.created_at desc limit 1`,
    [tenantId, eventId],
  );
  return res.rows[0];
}

export interface BulkSignalDismissResult {
  updated: string[];
  unchanged: string[];
  not_found: string[];
}

/** Dismiss many signals at once. Keeps the rows and marks them dismissed. */
export async function bulkDismissSignalEvents(
  client: Db,
  tenantId: string,
  eventIds: string[],
  userId: string | null,
  ip?: string | null,
): Promise<BulkSignalDismissResult> {
  const ids = Array.from(new Set(eventIds));
  const updated: string[] = [];
  const unchanged: string[] = [];
  const not_found: string[] = [];
  if (ids.length === 0) return { updated, unchanged, not_found };
  const valid = ids.filter((id) => UUID_RE.test(id));
  for (const id of ids) if (!UUID_RE.test(id)) not_found.push(id);
  if (valid.length === 0) return { updated, unchanged, not_found };
  const placeholders = valid.map((_, idx) => `$${idx + 2}`).join(', ');
  const res = await client.query(
    `select id, status from signal_events where tenant_id = $1 and id in (${placeholders})`,
    [tenantId, ...valid],
  );
  const found = new Map(res.rows.map((r) => [String(r.id), String(r.status)]));
  const now = nowIso();
  for (const id of valid) {
    if (!found.has(id)) {
      not_found.push(id);
      continue;
    }
    if (found.get(id) === 'dismissed') {
      unchanged.push(id);
      continue;
    }
    await client.query(
      `update signal_events set status = 'dismissed', dismissed_at = $3, updated_at = $3 where id = $1 and tenant_id = $2`,
      [id, tenantId, now],
    );
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
       values ($1, 'user', $2, 'signal_event.status', 'signal_event', $3, $4, $5)`,
      [tenantId, userId, id, JSON.stringify({ status: 'dismissed', bulk: true }), ip ?? null],
    );
    updated.push(id);
  }
  return { updated, unchanged, not_found };
}
