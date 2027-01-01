#!/usr/bin/env node
/**
 * Aqtively CRM — signal worker (Business Protection, Signals & Outbound).
 *
 * Phase 0: Florida DBPR construction license file.
 * The worker polls the CRM for the next enabled, due source, downloads the public file,
 * finds new-license and long-tenure rows for the agency's cities or ZIP codes, and posts
 * candidate signals back. The CRM removes repeats, matches or creates business records,
 * and stores the proof link. The worker sends no messages and holds no secrets except
 * the worker token.
 *
 * Environment:
 *   CRM_URL                    e.g. https://crm.aqtively.com
 *   CRM_SIGNAL_WORKER_TOKEN    same value as SIGNAL_WORKER_TOKEN on the CRM
 *   SIGNAL_POLL_MS             optional, default 60000
 *   SIGNAL_ONCE                optional, "1" runs due jobs once and exits (for cron/GitHub Actions)
 *   SIGNAL_TENANT_ID           optional agency tenant id (default: the CRM's TENANT_ID)
 *   SIGNAL_WORKER_ID           optional worker name
 */

import { pathToFileURL } from 'node:url';

const CRM_URL = (process.env.CRM_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const TOKEN = (process.env.CRM_SIGNAL_WORKER_TOKEN || process.env.SIGNAL_WORKER_TOKEN || '').trim();
const POLL_MS = Math.max(5000, Number(process.env.SIGNAL_POLL_MS || 60000));
const ONCE = /^(1|true|yes)$/i.test((process.env.SIGNAL_ONCE || '').trim());
const TENANT_ID = (process.env.SIGNAL_TENANT_ID || '').trim();
const WORKER_ID = process.env.SIGNAL_WORKER_ID || `signal-worker-${process.pid}`;
const MAX_CANDIDATES = 200;

export const DEFAULT_CONFIG = {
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
};

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const list = (v, upper) =>
    Array.isArray(v)
      ? Array.from(new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => (upper ? x.trim().toUpperCase() : x.trim()))))
      : [];
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  return {
    cities: list(input.cities, true),
    zips: list(input.zips, false),
    occupation_codes: list(input.occupation_codes, true),
    include_new_license: input.include_new_license === undefined ? DEFAULT_CONFIG.include_new_license : Boolean(input.include_new_license),
    new_license_days: num(input.new_license_days, DEFAULT_CONFIG.new_license_days),
    include_long_tenure: input.include_long_tenure === undefined ? DEFAULT_CONFIG.include_long_tenure : Boolean(input.include_long_tenure),
    min_years_open: num(input.min_years_open, DEFAULT_CONFIG.min_years_open),
    active_only: input.active_only === undefined ? DEFAULT_CONFIG.active_only : Boolean(input.active_only),
    auto_create_business: input.auto_create_business === undefined ? DEFAULT_CONFIG.auto_create_business : Boolean(input.auto_create_business),
    max_businesses_per_run: num(input.max_businesses_per_run, DEFAULT_CONFIG.max_businesses_per_run),
  };
}

/** Parse CSV text with quotes, commas inside quotes and CRLF line ends. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  return rows;
}

/** Convert MM/DD/YYYY to YYYY-MM-DD. Returns null for blank or bad dates. */
export function parseMdyDate(value) {
  const s = String(value ?? '').trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const year = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const check = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(check.getTime())) return null;
  if (check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return null;
  return iso;
}

/**
 * DBPR construction licensee file, 21 fields (no header row):
 * 0 board, 1 occupation code, 2 licensee name, 3 DBA name, 4 class code,
 * 5 address 1, 6 address 2, 7 address 3, 8 city, 9 state, 10 zip, 11 county code,
 * 12 license sequence, 13 primary status, 14 secondary status, 15 original licensure date,
 * 16 effective date, 17 expiration date, 18 blank, 19 renewal period, 20 alternate/full license #.
 */
export function decodeDbprRow(cols) {
  if (!Array.isArray(cols) || cols.length < 21) return null;
  const cell = (i) => String(cols[i] ?? '').trim();
  const license = cell(20) || cell(12);
  if (!license) return null;
  // DBPR uses "INDIVIDUAL" in the DBA field when the license has no business name.
  const dbaRaw = cell(3);
  const dba = dbaRaw.toUpperCase() === 'INDIVIDUAL' ? '' : dbaRaw;
  return {
    board: cell(0),
    occupation_code: cell(1).toUpperCase(),
    licensee_name: cell(2),
    dba,
    class_code: cell(4),
    address_line1: cell(5) || null,
    address_line2: cell(6) || null,
    address_line3: cell(7) || null,
    city: cell(8),
    state: cell(9).toUpperCase(),
    zip: cell(10),
    county_code: cell(11),
    license_number: license,
    primary_status: cell(13).toUpperCase(),
    secondary_status: cell(14).toUpperCase(),
    original_date: parseMdyDate(cell(15)),
    effective_date: parseMdyDate(cell(16)),
    expiration_date: parseMdyDate(cell(17)),
  };
}

function isoToday(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function daysBetween(iso, now) {
  const then = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(then)) return null;
  const today = Date.parse(`${isoToday(now)}T00:00:00Z`);
  return Math.floor((today - then) / 86_400_000);
}

/**
 * Turn decoded DBPR rows into candidate signals for the agency's target area.
 * Filter order: state FL -> active status -> city/ZIP area -> occupation code ->
 * new license or long tenure.
 */
function parseLooseDate(value) {
  const s = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return parseMdyDate(s);
}

/** Decode one Washington L&I contractor row using the CSV header map. */
export function decodeWaRow(headerIndex, cols) {
  if (!Array.isArray(cols)) return null;
  const get = (name) => {
    const i = headerIndex.get(name);
    return i === undefined ? '' : String(cols[i] ?? '').trim();
  };
  const license = get('contractorlicensenumber');
  const businessName = get('businessname');
  if (!license || !businessName) return null;
  return {
    business_name: businessName,
    licensee_name: get('primaryprincipalname'),
    license_number: license,
    license_type: get('contractorlicensetypecode').toUpperCase(),
    license_type_desc: get('contractorlicensetypecodedesc'),
    specialty_desc: get('specialtycode1desc'),
    address_line1: get('address1') || null,
    city: get('city'),
    state: get('state').toUpperCase(),
    zip: get('zip').slice(0, 10),
    phone: get('phonenumber') || null,
    effective_date: parseLooseDate(get('licenseeffectivedate')),
    expiration_date: parseLooseDate(get('licenseexpirationdate')),
    status: get('contractorlicensestatus').toUpperCase(),
  };
}

/** Washington L&I contractor file: has a header row, active licenses, original effective date. */
function buildWaCandidates(rows, rawConfig, now) {
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const occSet = new Set(config.occupation_codes);
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const list = Array.isArray(rows) ? rows : [];
  const headerRow = list.find(
    (r) => Array.isArray(r) && String(r[0] ?? '').trim().toLowerCase() === 'businessname',
  );
  if (!headerRow) return { scanned: list.length, candidates: [] };
  const headerIndex = new Map(headerRow.map((h, i) => [String(h ?? '').trim().toLowerCase(), i]));
  if (!hasArea) return { scanned: Math.max(0, list.length - 1), candidates: [] };

  const fresh = [];
  const longTenure = [];
  let scanned = 0;
  for (const cols of list) {
    if (cols === headerRow) continue;
    scanned += 1;
    const r = decodeWaRow(headerIndex, cols);
    if (!r) continue;
    if (r.state && r.state !== 'WA') continue;
    if (config.active_only && r.status !== 'ACTIVE') continue;
    const zip5 = r.zip.slice(0, 5);
    const areaHit = citySet.has(r.city.toUpperCase()) || zipPrefixes.some((p) => zip5.startsWith(p));
    if (!areaHit) continue;
    if (occSet.size > 0 && !occSet.has(r.license_type)) continue;
    if (!r.effective_date) continue;
    const ageDays = daysBetween(r.effective_date, now);
    if (ageDays === null || ageDays < 0) continue;
    const years = ageDays / 365.25;
    const typeLabel = r.license_type_desc || r.license_type || 'contractor';

    const base = {
      external_id: r.license_number,
      business_name: r.business_name,
      dba: null,
      person_name: r.licensee_name || null,
      occupation_code: r.license_type || null,
      class_code: null,
      address_line1: r.address_line1,
      city: r.city || null,
      state: 'WA',
      zip: r.zip || null,
      county_code: null,
      license_number: r.license_number,
      original_date: r.effective_date,
      effective_date: r.effective_date,
      expiration_date: r.expiration_date,
      primary_status: null,
      secondary_status: null,
      event_date: r.effective_date,
      source_url: '',
      evidence_text: '',
    };

    if (config.include_new_license && ageDays <= config.new_license_days) {
      fresh.push({
        ...base,
        type: 'license_new',
        scores: { key_person: 40, buy_sell: 30 },
        evidence_text:
          `Washington L&I contractor license ${r.license_number} (${typeLabel}) is new (effective date ${r.effective_date}). ` +
          `Status ${r.status || 'not listed'}. Business: ${r.business_name}. ` +
          `Principal: ${r.licensee_name || 'not listed'}.`,
      });
    }
    if (config.include_long_tenure && years >= config.min_years_open) {
      longTenure.push({
        ...base,
        type: 'license_long_tenure',
        scores: { buy_sell: 55, key_person: 40 },
        evidence_text:
          `Washington L&I contractor business ${r.business_name} is licensed since ${r.effective_date} (${Math.floor(years)} years). ` +
          `Status ${r.status || 'not listed'}. License ${r.license_number}. Type ${typeLabel}. ` +
          `Principal: ${r.licensee_name || 'not listed'}.`,
      });
    }
  }

  fresh.sort((a, b) => (a.original_date < b.original_date ? 1 : a.original_date > b.original_date ? -1 : 0));
  longTenure.sort((a, b) => (a.original_date > b.original_date ? 1 : a.original_date < b.original_date ? -1 : 0));
  return { scanned, candidates: [...fresh, ...longTenure].slice(0, MAX_CANDIDATES) };
}

/** Decode one Oregon CCB contractor row using the CSV header map. */
export function decodeOrRow(headerIndex, cols) {
  if (!Array.isArray(cols)) return null;
  const get = (name) => {
    const i = headerIndex.get(name);
    return i === undefined ? '' : String(cols[i] ?? '').trim();
  };
  const license = get('license_number');
  const businessName = get('full_name');
  if (!license || !businessName) return null;
  return {
    business_name: businessName,
    licensee_name: get('rmi_name'),
    license_number: license,
    license_type: get('license_type').toUpperCase(),
    license_type_desc: get('endorsement_text'),
    address_line1: get('address') || null,
    city: get('city'),
    state: get('state').toUpperCase(),
    zip: get('zip_code').slice(0, 10),
    phone: get('phone_number') || null,
    effective_date: parseLooseDate(get('orig_regis_date')),
    expiration_date: parseLooseDate(get('lic_exp_date')),
  };
}

/** Oregon CCB active licenses file: header row, active licenses only, original registration date. */
function buildOrCandidates(rows, rawConfig, now) {
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const occSet = new Set(config.occupation_codes);
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const list = Array.isArray(rows) ? rows : [];
  const headerRow = list.find((r) => {
    if (!Array.isArray(r)) return false;
    const cells = r.map((v) => String(v ?? '').trim().toLowerCase());
    return cells.includes('license_number') && cells.includes('full_name') && cells.includes('orig_regis_date');
  });
  if (!headerRow) return { scanned: list.length, candidates: [] };
  const headerIndex = new Map(headerRow.map((h, i) => [String(h ?? '').trim().toLowerCase(), i]));
  if (!hasArea) return { scanned: Math.max(0, list.length - 1), candidates: [] };

  const fresh = [];
  const longTenure = [];
  let scanned = 0;
  for (const cols of list) {
    if (cols === headerRow) continue;
    scanned += 1;
    const r = decodeOrRow(headerIndex, cols);
    if (!r) continue;
    if (r.state && r.state !== 'OR') continue;
    const zip5 = r.zip.slice(0, 5);
    const areaHit = citySet.has(r.city.toUpperCase()) || zipPrefixes.some((p) => zip5.startsWith(p));
    if (!areaHit) continue;
    if (occSet.size > 0 && !occSet.has(r.license_type)) continue;
    if (!r.effective_date) continue;
    const ageDays = daysBetween(r.effective_date, now);
    if (ageDays === null || ageDays < 0) continue;
    const years = ageDays / 365.25;
    const typeLabel = r.license_type_desc || r.license_type || 'contractor';

    const base = {
      external_id: r.license_number,
      business_name: r.business_name,
      dba: null,
      person_name: r.licensee_name || null,
      occupation_code: r.license_type || null,
      class_code: null,
      address_line1: r.address_line1,
      city: r.city || null,
      state: 'OR',
      zip: r.zip || null,
      county_code: null,
      license_number: r.license_number,
      original_date: r.effective_date,
      effective_date: r.effective_date,
      expiration_date: r.expiration_date,
      primary_status: null,
      secondary_status: null,
      event_date: r.effective_date,
      source_url: '',
      evidence_text: '',
    };

    if (config.include_new_license && ageDays <= config.new_license_days) {
      fresh.push({
        ...base,
        type: 'license_new',
        scores: { key_person: 40, buy_sell: 30 },
        evidence_text:
          `Oregon CCB contractor license ${r.license_number} (${typeLabel}) is new (original registration date ${r.effective_date}). ` +
          `Business: ${r.business_name}. Principal: ${r.licensee_name || 'not listed'}.`,
      });
    }
    if (config.include_long_tenure && years >= config.min_years_open) {
      longTenure.push({
        ...base,
        type: 'license_long_tenure',
        scores: { buy_sell: 55, key_person: 40 },
        evidence_text:
          `Oregon CCB contractor business ${r.business_name} is licensed since ${r.effective_date} (${Math.floor(years)} years). ` +
          `License ${r.license_number}. Type ${typeLabel}. Principal: ${r.licensee_name || 'not listed'}.`,
      });
    }
  }

  fresh.sort((a, b) => (a.original_date < b.original_date ? 1 : a.original_date > b.original_date ? -1 : 0));
  longTenure.sort((a, b) => (a.original_date > b.original_date ? 1 : a.original_date < b.original_date ? -1 : 0));
  return { scanned, candidates: [...fresh, ...longTenure].slice(0, MAX_CANDIDATES) };
}

/**
 * Turn public rows into candidate signals for the agency's target area.
 * FL uses the DBPR construction file, WA uses the L&I contractor file, and
 * OR uses the CCB active license file.
 */
export function buildCandidates(rows, rawConfig, now = new Date(), sourceKey = 'fl_dbpr_construction') {
  if (sourceKey === 'wa_lni_construction') return buildWaCandidates(rows, rawConfig, now);
  if (sourceKey === 'or_ccb_construction') return buildOrCandidates(rows, rawConfig, now);
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const occSet = new Set(config.occupation_codes);
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const scanned = Array.isArray(rows) ? rows.length : 0;
  if (!hasArea) return { scanned, candidates: [] };

  const fresh = [];
  const longTenure = [];
  for (const cols of rows) {
    const r = decodeDbprRow(cols);
    if (!r) continue;
    if (r.state && r.state !== 'FL') continue;
    if (config.active_only) {
      if (r.primary_status !== 'C') continue;
      if (r.secondary_status !== '' && r.secondary_status !== 'A') continue;
    }
    const zip5 = r.zip.slice(0, 5);
    const areaHit = citySet.has(r.city.toUpperCase()) || zipPrefixes.some((p) => zip5.startsWith(p));
    if (!areaHit) continue;
    if (occSet.size > 0 && !occSet.has(r.occupation_code)) continue;

    const businessName = r.dba || r.licensee_name;
    if (!businessName) continue;
    if (!r.original_date) continue;
    const ageDays = daysBetween(r.original_date, now);
    if (ageDays === null || ageDays < 0) continue;
    const years = ageDays / 365.25;

    const base = {
      external_id: r.license_number,
      business_name: businessName,
      dba: r.dba || null,
      person_name: r.licensee_name || null,
      occupation_code: r.occupation_code || null,
      class_code: r.class_code || null,
      address_line1: r.address_line1,
      city: r.city || null,
      state: r.state || 'FL',
      zip: r.zip || null,
      county_code: r.county_code || null,
      license_number: r.license_number,
      original_date: r.original_date,
      effective_date: r.effective_date,
      expiration_date: r.expiration_date,
      primary_status: r.primary_status,
      secondary_status: r.secondary_status,
      event_date: r.original_date,
      source_url: '',
      evidence_text: '',
    };

    if (config.include_new_license && ageDays <= config.new_license_days) {
      fresh.push({
        ...base,
        type: 'license_new',
        scores: { key_person: 40, buy_sell: 30 },
        evidence_text:
          `Florida DBPR construction license ${r.license_number} is new (original license date ${r.original_date}). ` +
          `Status ${r.primary_status}${r.secondary_status ? '/' + r.secondary_status : ''}. ` +
          `Licensee: ${r.licensee_name || 'not listed'}. Occupation code ${r.occupation_code}.`,
      });
    }
    if (config.include_long_tenure && r.dba && years >= config.min_years_open) {
      longTenure.push({
        ...base,
        type: 'license_long_tenure',
        scores: { buy_sell: 55, key_person: 40 },
        evidence_text:
          `Florida DBPR construction business ${r.dba} is in business since ${r.original_date} (${Math.floor(years)} years). ` +
          `Status ${r.primary_status}${r.secondary_status ? '/' + r.secondary_status : ''}. ` +
          `License ${r.license_number}. Licensee: ${r.licensee_name || 'not listed'}.`,
      });
    }
  }

  fresh.sort((a, b) => (a.original_date < b.original_date ? 1 : a.original_date > b.original_date ? -1 : 0));
  longTenure.sort((a, b) => (a.original_date > b.original_date ? 1 : a.original_date < b.original_date ? -1 : 0));
  const candidates = [...fresh, ...longTenure].slice(0, MAX_CANDIDATES);
  return { scanned, candidates };
}

/** Download the public file, decode rows, and return the completion payload. */
export async function runJob(job, fetchImpl = fetch, now = new Date()) {
  const res = await fetchImpl(job.dataset_url, {
    headers: { accept: 'text/csv,*/*', 'user-agent': 'AqtivelyCRM-SignalWorker/1.0' },
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
  const text = await res.text();
  const rows = parseCsv(text);
  const { scanned, candidates } = buildCandidates(rows, job.config, now, job.source_key);
  const sourceUrl = job.dataset_url;
  for (const c of candidates) c.source_url = sourceUrl;
  return { status: 'done', rows_scanned: scanned, candidates };
}

async function api(path, body) {
  return fetch(`${CRM_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-signal-token': TOKEN },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(30000),
  });
}

export async function tick() {
  const claimBody = { worker_id: WORKER_ID };
  if (TENANT_ID) claimBody.tenant_id = TENANT_ID;
  const claimRes = await api('/api/signals/worker/claim', claimBody);
  if (claimRes.status === 503) {
    throw new Error('CRM says signals are not configured yet (set SIGNAL_WORKER_TOKEN there).');
  }
  if (!claimRes.ok) {
    throw new Error(`Claim failed with HTTP ${claimRes.status}`);
  }
  const data = await claimRes.json();
  const job = data.job;
  if (!job) return false;
  const tenantPart = TENANT_ID ? { tenant_id: TENANT_ID } : {};
  try {
    const result = await runJob(job);
    const done = await api(`/api/signals/worker/runs/${job.run_id}/complete`, { ...result, ...tenantPart });
    if (!done.ok) throw new Error(`Complete failed with HTTP ${done.status}`);
    console.log(`Signal run ${job.source_key}: scanned ${result.rows_scanned}, sent ${result.candidates.length} candidate(s).`);
  } catch (err) {
    console.error('Signal run failed', job.run_id, err.message);
    await api(`/api/signals/worker/runs/${job.run_id}/complete`, {
      status: 'failed',
      error: String(err.message || 'Signal worker failed').slice(0, 500),
      ...tenantPart,
    }).catch(() => {});
    if (ONCE) throw err;
  }
  return true;
}

async function runOnce() {
  if (!TOKEN) {
    console.error('Missing CRM_SIGNAL_WORKER_TOKEN (same value as SIGNAL_WORKER_TOKEN on the CRM).');
    process.exitCode = 1;
    return;
  }
  console.log(`Signal worker ${WORKER_ID} single run for ${CRM_URL}.`);
  let ran = 0;
  for (;;) {
    const worked = await tick();
    if (!worked) break;
    ran += 1;
    if (ran >= 5) break;
  }
  console.log(ran > 0 ? `Signal worker finished ${ran} run(s).` : 'Signal worker: no due source.');
}

async function loop() {
  if (!TOKEN) {
    console.error('Missing CRM_SIGNAL_WORKER_TOKEN (same value as SIGNAL_WORKER_TOKEN on the CRM).');
    process.exit(1);
  }
  console.log(`Signal worker ${WORKER_ID} started for ${CRM_URL}.`);
  for (;;) {
    try {
      const worked = await tick();
      if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
    } catch (err) {
      console.error('Worker loop error:', err.message);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (ONCE) {
    runOnce().catch((err) => {
      console.error('Worker once error:', err.message);
      process.exitCode = 1;
    });
  } else {
    void loop();
  }
}
