#!/usr/bin/env node
/**
 * Aqtively CRM — signal worker (Business Protection, Signals & Outbound).
 *
 * Phase 0/1: state contractor license files and SBA 7(a) / 504 loan files.
 * The worker polls the CRM for the next enabled, due source, downloads the public file,
 * finds new-license, long-tenure and new-loan rows for the agency's cities or ZIP codes,
 * and posts candidate signals back. The CRM removes repeats, matches or creates business
 * records, and stores the proof link. The worker sends no messages and holds no secrets
 * except the worker token.
 *
 * Environment:
 *   CRM_URL                    e.g. https://crm.aqtively.com
 *   CRM_SIGNAL_WORKER_TOKEN    same value as SIGNAL_WORKER_TOKEN on the CRM
 *   SIGNAL_POLL_MS             optional, default 60000
 *   SIGNAL_ONCE                optional, "1" runs due jobs once and exits (for cron/GitHub Actions)
 *   SIGNAL_TENANT_ID           optional agency tenant id (default: the CRM's TENANT_ID)
 *   SIGNAL_WORKER_ID           optional worker name
 */

import crypto from 'node:crypto';
import zlib from 'node:zlib';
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
  loan_min_amount: 0,
  loan_max_amount: 0,
  job_boards: [],
};

export const SBA_METADATA_URL = 'https://data.sba.gov/api/1/metastore/schemas/dataset/items/SBA-OHA-2016-08-001?show-reference-ids=false';
export const GDELT_GKG_BASE_URL = 'https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/';
const GDELT_MAX_DAYS = 14;
const GDELT_CONCURRENCY = 4;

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
    loan_min_amount: num(input.loan_min_amount, DEFAULT_CONFIG.loan_min_amount),
    loan_max_amount: num(input.loan_max_amount, DEFAULT_CONFIG.loan_max_amount),
    job_boards: list(input.job_boards, false),
  };
}

/** Parse delimited text with quotes, delimiters inside quotes and CRLF line ends. */
function parseDelimited(text, delimiter) {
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
    } else if (ch === delimiter) {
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

/** Parse CSV text with quotes, commas inside quotes and CRLF line ends. */
export function parseCsv(text) {
  return parseDelimited(text, ',');
}

/** Parse tab-delimited text (Virginia DPOR regulant lists). */
export function parseTsv(text) {
  return parseDelimited(text, '\t');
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
      phone: r.phone || null,
      email: null,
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
      phone: r.phone || null,
      email: null,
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

const FIRST_SEEN_CAP = 500;

/** Helper for files that share one row shape but may repeat a header row per file. */
function isHeaderRow(cols, firstCell) {
  return Array.isArray(cols) && String(cols[0] ?? '').trim().toLowerCase() === firstCell;
}

// ---------- Virginia DPOR ----------

/** Decode one Virginia DPOR tab-delimited row using the header map. */
export function decodeVaRow(headerIndex, cols) {
  if (!Array.isArray(cols)) return null;
  const get = (name) => {
    const i = headerIndex.get(name);
    return i === undefined ? '' : String(cols[i] ?? '').trim();
  };
  const license = get('CERTIFICATE #');
  const businessName = get('BUSINESS NAME') || get('INDIVIDUAL NAME');
  if (!license || !businessName) return null;
  return {
    business_name: businessName,
    individual_name: get('INDIVIDUAL NAME') || null,
    license_number: license,
    occupation_code: get('LICENSE RANK') || get('OCCUPATION'),
    specialty: get('LICENSE SPECIALTY'),
    address_line1: get('FIRST LINE ADDRESS') || null,
    city: get('CITY'),
    state: get('STATE').toUpperCase(),
    zip: get('FIVE DIGIT ZIP CODE').slice(0, 10),
    expiration_date: parseLooseDate(get('EXPIRATION DATE')),
    original_date: parseLooseDate(get('CERTIFICATION DATE')),
    email: get('EMAILADDRESS') || null,
  };
}

/** Virginia DPOR Class A, B and C contractor files (tab delimited, current list). */
function buildVaCandidates(rows, rawConfig, now) {
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const occSet = new Set(config.occupation_codes);
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const list = Array.isArray(rows) ? rows : [];
  const today = isoToday(now);
  let headerIndex = new Map();
  let scanned = 0;
  const fresh = [];
  const longTenure = [];
  for (const cols of list) {
    if (isHeaderRow(cols, 'board')) {
      headerIndex = new Map(cols.map((h, i) => [String(h ?? '').trim().toUpperCase(), i]));
      continue;
    }
    scanned += 1;
    if (!hasArea || headerIndex.size === 0) continue;
    const r = decodeVaRow(headerIndex, cols);
    if (!r) continue;
    if (r.state && r.state !== 'VA') continue;
    if (config.active_only) {
      if (!r.expiration_date || r.expiration_date < today) continue;
    }
    const zip5 = r.zip.slice(0, 5);
    const areaHit = citySet.has(r.city.toUpperCase()) || zipPrefixes.some((p) => zip5.startsWith(p));
    if (!areaHit) continue;
    if (occSet.size > 0 && !occSet.has(r.occupation_code)) continue;
    if (!r.original_date) continue;
    const ageDays = daysBetween(r.original_date, now);
    if (ageDays === null || ageDays < 0) continue;
    const years = ageDays / 365.25;
    const typeLabel = r.specialty || r.occupation_code || 'contractor';

    const base = {
      external_id: r.license_number,
      business_name: r.business_name,
      dba: r.business_name,
      person_name: r.individual_name,
      occupation_code: r.occupation_code || null,
      class_code: null,
      address_line1: r.address_line1,
      city: r.city || null,
      state: r.state || 'VA',
      zip: r.zip || null,
      county_code: null,
      license_number: r.license_number,
      original_date: r.original_date,
      effective_date: r.original_date,
      expiration_date: r.expiration_date,
      primary_status: null,
      secondary_status: null,
      event_date: r.original_date,
      source_url: '',
      evidence_text: '',
      phone: null,
      email: r.email || null,
    };

    if (config.include_new_license && ageDays <= config.new_license_days) {
      fresh.push({
        ...base,
        type: 'license_new',
        scores: { key_person: 40, buy_sell: 30 },
        evidence_text:
          `Virginia DPOR contractor license ${r.license_number} (${typeLabel}) is new (certification date ${r.original_date}). ` +
          `Business: ${r.business_name}. Licensee: ${r.individual_name || 'not listed'}.`,
      });
    }
    if (config.include_long_tenure && years >= config.min_years_open) {
      longTenure.push({
        ...base,
        type: 'license_long_tenure',
        scores: { buy_sell: 55, key_person: 40 },
        evidence_text:
          `Virginia DPOR contractor business ${r.business_name} is certified since ${r.original_date} (${Math.floor(years)} years). ` +
          `License ${r.license_number}. Specialty ${typeLabel}. Licensee: ${r.individual_name || 'not listed'}.`,
      });
    }
  }
  fresh.sort((a, b) => (a.original_date < b.original_date ? 1 : a.original_date > b.original_date ? -1 : 0));
  longTenure.sort((a, b) => (a.original_date > b.original_date ? 1 : a.original_date < b.original_date ? -1 : 0));
  return { scanned, candidates: [...fresh, ...longTenure].slice(0, MAX_CANDIDATES) };
}

// ---------- Texas TDLR (first seen) ----------

const TX_TYPE_CODES = {
  'ELECTRICAL CONTRACTOR': 'EC',
  'ELECTRICAL SIGN CONTRACTOR': 'ESC',
  'ELEVATOR CONTRACTOR': 'ELV',
  'MOLD REMEDIATION CONTRACTOR': 'MOLD',
  'RESIDENTIAL APPLIANCE INSTALLER': 'RAI',
  'RESIDENTIAL APPLIANCE INSTALLATION CONTRACTOR': 'RAIC',
};

function txTypeCode(value) {
  const key = String(value ?? '').trim().toUpperCase();
  return TX_TYPE_CODES[key] || key.replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'TX';
}

function parseCityStateZip(value, fallbackZip = '') {
  const s = String(value ?? '').trim();
  let city = s;
  let state = '';
  let zip = String(fallbackZip ?? '').trim();
  const m = s.match(/^(.*?)[,\s]+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i);
  if (m) {
    city = m[1].trim();
    state = m[2].toUpperCase();
    zip = zip || m[3];
  }
  return { city: city.toUpperCase(), state, zip: zip.slice(0, 10) };
}

/** Decode one Texas TDLR row using the lowercase CSV header map. */
export function decodeTxRow(headerIndex, cols) {
  if (!Array.isArray(cols)) return null;
  const get = (name) => {
    const i = headerIndex.get(name);
    return i === undefined ? '' : String(cols[i] ?? '').trim();
  };
  const licenseNo = get('license number');
  const licenseType = get('license type');
  const name = get('name');
  const businessName = get('business name') || name;
  if (!licenseNo || !businessName) return null;
  const biz = parseCityStateZip(get('business city, state zip'), get('business zip'));
  const mail = parseCityStateZip(get('mailing address city, state zip'));
  return {
    business_name: businessName,
    licensee_name: name || null,
    license_number: licenseNo,
    license_type: licenseType,
    occupation_code: txTypeCode(licenseType),
    address_line1: get('business address-line1') || null,
    city: biz.city || mail.city,
    state: biz.state || mail.state || 'TX',
    zip: biz.zip || mail.zip,
    expiration_date: parseLooseDate(get('license expiration date')),
    phone: get('business phone') || get('phone number') || null,
  };
}

/** Texas TDLR contractor files have no original date. Signals are first seen after a baseline. */
function buildTxCandidates(rows, rawConfig, now) {
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const occSet = new Set(config.occupation_codes);
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const list = Array.isArray(rows) ? rows : [];
  const today = isoToday(now);
  let headerIndex = new Map();
  let scanned = 0;
  const found = [];
  // Every license id in the file, for the whole state. The CRM stores this list as
  // the baseline, so a city or ZIP added later does not make old licenses look new.
  const seenIds = new Set();
  for (const cols of list) {
    if (isHeaderRow(cols, 'license type')) {
      headerIndex = new Map(cols.map((h, i) => [String(h ?? '').trim().toLowerCase(), i]));
      continue;
    }
    scanned += 1;
    if (headerIndex.size === 0) continue;
    const r = decodeTxRow(headerIndex, cols);
    if (!r) continue;
    if (r.state && r.state !== 'TX') continue;
    const externalId = `${r.license_type}:${r.license_number}`.slice(0, 64);
    seenIds.add(externalId);
    if (!config.include_new_license) continue;
    if (!hasArea) continue;
    if (config.active_only) {
      if (!r.expiration_date || r.expiration_date < today) continue;
    }
    const zip5 = r.zip.slice(0, 5);
    const areaHit = citySet.has(r.city) || zipPrefixes.some((p) => zip5.startsWith(p));
    if (!areaHit) continue;
    if (occSet.size > 0 && !occSet.has(r.occupation_code)) continue;
    found.push({
      type: 'license_new',
      first_seen: true,
      external_id: externalId,
      business_name: r.business_name,
      dba: null,
      person_name: r.licensee_name && r.licensee_name !== r.business_name ? r.licensee_name : null,
      occupation_code: r.occupation_code,
      class_code: null,
      address_line1: r.address_line1,
      city: r.city || null,
      state: r.state || 'TX',
      zip: r.zip || null,
      county_code: null,
      license_number: r.license_number,
      original_date: null,
      effective_date: null,
      expiration_date: r.expiration_date,
      primary_status: null,
      secondary_status: null,
      event_date: today,
      source_url: '',
      evidence_text:
        `Texas TDLR ${r.license_type || 'contractor'} license ${r.license_number} (${r.business_name}) was first seen in the TDLR file on ${today}. ` +
        `TDLR does not publish an original issue date. Principal: ${r.licensee_name || 'not listed'}.`,
      phone: r.phone || null,
      email: null,
      scores: { key_person: 40, buy_sell: 30 },
    });
  }
  found.sort((a, b) => Number(String(b.license_number).replace(/\D/g, '')) - Number(String(a.license_number).replace(/\D/g, '')));
  return { scanned, candidates: found.slice(0, FIRST_SEEN_CAP), seen_ids: Array.from(seenIds) };
}

// ---------- Ohio OCILB (first seen, generated roster) ----------

/** Download the current Ohio OCILB contractor roster. The site needs a form session. */
async function fetchOhioRoster(fetchImpl = fetch) {
  const base = 'https://elicense4.com.ohio.gov/Lookup/';
  const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
  let cookies = '';
  const saveCookies = (res) => {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    const arr = list.length ? list : res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : [];
    for (const c of arr) {
      const kv = String(c).split(';')[0].trim();
      if (kv) cookies = cookies ? `${cookies}; ${kv}` : kv;
    }
  };
  const request = async (url, opts = {}) => {
    const res = await fetchImpl(url, {
      ...opts,
      headers: {
        'user-agent': ua,
        accept: '*/*',
        ...(cookies ? { cookie: cookies } : {}),
        ...(opts.headers || {}),
      },
      signal: AbortSignal.timeout(90000),
    });
    saveCookies(res);
    if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
    return res;
  };
  const decode = (s) =>
    String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const page = await (await request(base + 'GenerateRoster.aspx')).text();
  const hidden = {};
  for (const tag of page.match(/<input\b[^>]*>/gi) || []) {
    if (!/type=["']hidden["']/i.test(tag)) continue;
    const name = (tag.match(/name=["']([^"']*)["']/i) || [])[1];
    const value = (tag.match(/value=["']([^"']*)["']/i) || [])[1] || '';
    if (name) hidden[decode(name)] = decode(value);
  }
  const form = new URLSearchParams();
  form.set('__EVENTTARGET', '');
  form.set('__EVENTARGUMENT', '');
  form.set('__VIEWSTATE', hidden.__VIEWSTATE || '');
  form.set('__VIEWSTATEGENERATOR', hidden.__VIEWSTATEGENERATOR || '');
  form.set('__VIEWSTATEENCRYPTED', hidden.__VIEWSTATEENCRYPTED || '');
  form.set('ctl00$MainContentPlaceHolder$ckbRoster0', 'on');
  for (const t of ['63', '64', '65', '66', '67']) {
    form.append('ctl00$MainContentPlaceHolder$ucSearchCriteria139$lbMultipleCredentialTypePrefix', t);
  }
  form.set('ctl00$MainContentPlaceHolder$hfValidPage', '');
  form.set('ctl00$MainContentPlaceHolder$btnRosterContinue', 'Continue');
  const listHtml = await (
    await request(base + 'GenerateRoster.aspx', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
  ).text();
  const rosterId = (listHtml.match(/OpenFileDownloadWindow\((\d+),/) || [])[1];
  if (!rosterId) throw new Error('Ohio roster is not ready');
  return (await request(`${base}FileDownload.aspx?Idnt=${rosterId}&Type=Comma`)).text();
}

/** Decode one Ohio OCILB roster row using the lowercase header map. */
export function decodeOhRow(headerIndex, cols) {
  if (!Array.isArray(cols)) return null;
  const get = (name) => {
    const i = headerIndex.get(name);
    return i === undefined ? '' : String(cols[i] ?? '').trim();
  };
  const license = get('formattedcredential');
  const person = get('name');
  const company = get('company');
  const businessName = company || person;
  if (!license || !businessName) return null;
  return {
    business_name: businessName,
    licensee_name: person || null,
    license_number: license,
    license_type: get('type').toUpperCase(),
    status: get('status').toUpperCase(),
    address_line1: get('company address') || null,
    city: get('company city'),
    state: get('company state').toUpperCase() || get('state').toUpperCase() || 'OH',
    zip: get('company zip').slice(0, 10),
    effective_date: parseLooseDate(get('effective date')),
    expiration_date: parseLooseDate(get('expiration date')),
    phone: get('company phone') || null,
    email: get('company email') || null,
  };
}

/** Ohio roster has no original date. Signals are first seen after a baseline. */
function buildOhCandidates(rows, rawConfig, now) {
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const occSet = new Set(config.occupation_codes);
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const list = Array.isArray(rows) ? rows : [];
  const today = isoToday(now);
  let headerIndex = new Map();
  let scanned = 0;
  const found = [];
  // Every license id in the roster, for the whole state. Stored as the baseline.
  const seenIds = new Set();
  for (const cols of list) {
    if (isHeaderRow(cols, 'formattedcredential')) {
      headerIndex = new Map(cols.map((h, i) => [String(h ?? '').trim().toLowerCase(), i]));
      continue;
    }
    scanned += 1;
    if (headerIndex.size === 0) continue;
    const r = decodeOhRow(headerIndex, cols);
    if (!r) continue;
    if (r.state && r.state !== 'OH') continue;
    const externalId = r.license_number.slice(0, 64);
    seenIds.add(externalId);
    if (!config.include_new_license) continue;
    if (!hasArea) continue;
    if (config.active_only && !r.status.startsWith('ACTIVE')) continue;
    if (config.active_only && r.expiration_date && r.expiration_date < today) continue;
    const zip5 = r.zip.slice(0, 5);
    const areaHit = citySet.has(r.city.toUpperCase()) || zipPrefixes.some((p) => zip5.startsWith(p));
    if (!areaHit) continue;
    if (occSet.size > 0 && !occSet.has(r.license_type)) continue;
    found.push({
      type: 'license_new',
      first_seen: true,
      external_id: externalId,
      business_name: r.business_name,
      dba: null,
      person_name: r.licensee_name,
      occupation_code: r.license_type || null,
      class_code: null,
      address_line1: r.address_line1,
      city: r.city || null,
      state: r.state || 'OH',
      zip: r.zip || null,
      county_code: null,
      license_number: r.license_number,
      original_date: null,
      effective_date: r.effective_date,
      expiration_date: r.expiration_date,
      primary_status: null,
      secondary_status: null,
      event_date: today,
      source_url: '',
      evidence_text:
        `Ohio OCILB ${r.license_type || 'contractor'} license ${r.license_number} (${r.status}) was first seen in the Ohio eLicense roster on ${today}. ` +
        `Ohio lists the license term start (${r.effective_date || 'not listed'}), not the original issue date. ` +
        `Business: ${r.business_name}. Principal: ${r.licensee_name || 'not listed'}.`,
      phone: r.phone || null,
      email: r.email || null,
      scores: { key_person: 40, buy_sell: 30 },
    });
  }
  found.sort((a, b) => Number(String(b.license_number).replace(/\D/g, '')) - Number(String(a.license_number).replace(/\D/g, '')));
  return { scanned, candidates: found.slice(0, FIRST_SEEN_CAP), seen_ids: Array.from(seenIds) };
}

// ---------- California CSLB ----------

/** Decode one California CSLB master-list row using the lowercase header map. */
export function decodeCaRow(headerIndex, cols) {
  if (!Array.isArray(cols)) return null;
  const get = (name) => {
    const i = headerIndex.get(name);
    return i === undefined ? '' : String(cols[i] ?? '').trim();
  };
  const license = get('licenseno');
  const businessName = get('businessname') || get('fullbusinessname');
  if (!license || !businessName) return null;
  const classification = get('classifications(s)').split(/[,;/\s]+/).filter(Boolean)[0] || '';
  return {
    business_name: businessName,
    dba: get('fullbusinessname') && get('fullbusinessname') !== get('businessname') ? get('fullbusinessname') : null,
    license_number: license,
    occupation_code: classification.slice(0, 12).toUpperCase() || null,
    address_line1: get('mailingaddress') || null,
    city: get('city'),
    state: get('state').toUpperCase(),
    zip: get('zipcode').slice(0, 10),
    business_type: get('businesstype'),
    primary_status: get('primarystatus').toUpperCase(),
    issue_date: parseLooseDate(get('issuedate')),
    expiration_date: parseLooseDate(get('expirationdate')),
    phone: get('businessphone') || null,
  };
}

/** California CSLB master file: original issue date, expiration and status. */
function buildCaCandidates(rows, rawConfig, now) {
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const occSet = new Set(config.occupation_codes);
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const list = Array.isArray(rows) ? rows : [];
  const today = isoToday(now);
  const headerRow = list.find((r) => isHeaderRow(r, 'licenseno'));
  if (!headerRow) return { scanned: list.length, candidates: [] };
  const headerIndex = new Map(headerRow.map((h, i) => [String(h ?? '').trim().toLowerCase(), i]));
  if (!hasArea) return { scanned: Math.max(0, list.length - 1), candidates: [] };

  const fresh = [];
  const longTenure = [];
  let scanned = 0;
  for (const cols of list) {
    if (cols === headerRow) continue;
    scanned += 1;
    const r = decodeCaRow(headerIndex, cols);
    if (!r) continue;
    if (r.state && r.state !== 'CA') continue;
    if (config.active_only) {
      if (r.primary_status !== 'CLEAR') continue;
      if (!r.expiration_date || r.expiration_date < today) continue;
    }
    const zip5 = r.zip.slice(0, 5);
    const areaHit = citySet.has(r.city.toUpperCase()) || zipPrefixes.some((p) => zip5.startsWith(p));
    if (!areaHit) continue;
    if (occSet.size > 0 && !occSet.has(r.occupation_code)) continue;
    if (!r.issue_date) continue;
    const ageDays = daysBetween(r.issue_date, now);
    if (ageDays === null || ageDays < 0) continue;
    const years = ageDays / 365.25;
    const typeLabel = r.occupation_code || r.business_type || 'contractor';

    const base = {
      external_id: r.license_number,
      business_name: r.business_name,
      dba: r.dba,
      person_name: null,
      occupation_code: r.occupation_code,
      class_code: null,
      address_line1: r.address_line1,
      city: r.city || null,
      state: r.state || 'CA',
      zip: r.zip || null,
      county_code: null,
      license_number: r.license_number,
      original_date: r.issue_date,
      effective_date: r.issue_date,
      expiration_date: r.expiration_date,
      primary_status: null,
      secondary_status: null,
      event_date: r.issue_date,
      source_url: '',
      evidence_text: '',
      phone: r.phone || null,
      email: null,
    };

    if (config.include_new_license && ageDays <= config.new_license_days) {
      fresh.push({
        ...base,
        type: 'license_new',
        scores: { key_person: 40, buy_sell: 30 },
        evidence_text:
          `California CSLB contractor license ${r.license_number} (${typeLabel}) is new (issue date ${r.issue_date}). ` +
          `Business: ${r.business_name}. Status CLEAR.`,
      });
    }
    if (config.include_long_tenure && years >= config.min_years_open) {
      longTenure.push({
        ...base,
        type: 'license_long_tenure',
        scores: { buy_sell: 55, key_person: 40 },
        evidence_text:
          `California CSLB contractor business ${r.business_name} is licensed since ${r.issue_date} (${Math.floor(years)} years). ` +
          `License ${r.license_number}. Classification ${typeLabel}. Status CLEAR.`,
      });
    }
  }
  fresh.sort((a, b) => (a.original_date < b.original_date ? 1 : a.original_date > b.original_date ? -1 : 0));
  longTenure.sort((a, b) => (a.original_date > b.original_date ? 1 : a.original_date < b.original_date ? -1 : 0));
  return { scanned, candidates: [...fresh, ...longTenure].slice(0, MAX_CANDIDATES) };
}

function sbaHeaderMap(row) {
  const map = new Map();
  if (!Array.isArray(row)) return map;
  for (let i = 0; i < row.length; i += 1) {
    const key = String(row[i] ?? '').replace(/^\uFEFF/, '').trim().toLowerCase();
    if (key && !map.has(key)) map.set(key, i);
  }
  return map;
}

/** Decode one SBA 7(a) or 504 FOIA row using the header map. */
export function decodeSbaRow(headerMap, cols, rawConfig, now = new Date()) {
  if (!Array.isArray(cols)) return null;
  const config = normalizeConfig(rawConfig);
  const get = (name) => {
    const i = headerMap.get(name.toLowerCase());
    return i === undefined ? '' : String(cols[i] ?? '').trim();
  };
  const borrower = get('BorrName');
  const city = get('BorrCity').toUpperCase();
  const zip5 = get('BorrZip').slice(0, 5);
  if (!borrower || !get('BorrState')) return null;
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  if (citySet.size === 0 && zipPrefixes.length === 0) return null;
  const areaHit = citySet.has(city) || zipPrefixes.some((p) => zip5.startsWith(p));
  if (!areaHit) return null;
  if (!config.include_new_license) return null;
  const approvalDate = parseLooseDate(get('ApprovalDate'));
  if (!approvalDate) return null;
  const ageDays = daysBetween(approvalDate, now);
  if (ageDays === null || ageDays < 0 || ageDays > config.new_license_days) return null;
  const status = get('LoanStatus').toUpperCase();
  if (/^(P\s*I\s*F|CHG\s*OFF|CANCEL|CANCL)/.test(status)) return null;
  const amount = Number(String(get('GrossApproval')).replace(/[$,]/g, ''));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (config.loan_min_amount > 0 && amount < config.loan_min_amount) return null;
  if (config.loan_max_amount > 0 && amount > config.loan_max_amount) return null;
  const programRaw = get('Program').toUpperCase().replace(/\s+/g, '');
  const program = programRaw === '504' ? '504' : '7(a)';
  const locationId = get('LocationID');
  const externalId = `sba:${program}:${locationId || borrower}:${approvalDate}:${Math.round(amount)}`.slice(0, 64);
  const lender = get('BankName');
  const naics = get('NaicsCode');
  return {
    type: 'sba_loan',
    external_id: externalId,
    business_name: borrower,
    dba: null,
    person_name: null,
    address_line1: get('BorrStreet') || null,
    city: get('BorrCity') || null,
    state: get('BorrState').toUpperCase(),
    zip: get('BorrZip') || null,
    event_date: approvalDate,
    original_date: null,
    loan_amount: Math.round(amount),
    loan_program: program,
    lender_name: lender || null,
    naics_code: naics || null,
    source_url: '',
    scores: { loan_protection: 80, buy_sell: 60 },
    evidence_text:
      `SBA ${program} loan of $${Math.round(amount).toLocaleString('en-US')} approved ${approvalDate}. ` +
      `Borrower: ${borrower}. Lender: ${lender || 'not listed'}. ` +
      `NAICS ${naics || 'not listed'}. Loan status: ${status || 'not listed'}.`,
  };
}

/** Turn parsed SBA CSV rows (header first) into candidate signals. */
export function buildSbaCandidates(rows, rawConfig, now = new Date()) {
  const list = Array.isArray(rows) ? rows : [];
  const headerRow = list.find((r) => Array.isArray(r) && sbaHeaderMap(r).has('borrname'));
  if (!headerRow) return { scanned: 0, candidates: [] };
  const map = sbaHeaderMap(headerRow);
  const start = list.indexOf(headerRow) + 1;
  const config = normalizeConfig(rawConfig);
  const candidates = [];
  let scanned = 0;
  for (let i = start; i < list.length; i += 1) {
    scanned += 1;
    const c = decodeSbaRow(map, list[i], config, now);
    if (c) candidates.push(c);
  }
  candidates.sort((a, b) => (a.event_date < b.event_date ? 1 : a.event_date > b.event_date ? -1 : 0));
  const limited = candidates.slice(0, MAX_CANDIDATES);
  return { scanned, candidates: limited, allMatched: candidates.length };
}

/** Find the current 7(a) FY2020-present and 504 FY2010-present CSV files from SBA metadata. */
export async function resolveSbaUrls(fetchImpl = fetch) {
  const res = await fetchImpl(SBA_METADATA_URL, {
    headers: { accept: 'application/json', 'user-agent': 'AqtivelyCRM-SignalWorker/1.0' },
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`SBA metadata download failed with HTTP ${res.status}`);
  const meta = await res.json();
  const dist = Array.isArray(meta?.distribution) ? meta.distribution : [];
  const files = dist
    .map((d) => d?.data)
    .filter((d) => d && d.format === 'csv' && typeof d.downloadURL === 'string' && d.downloadURL.startsWith('https://data.sba.gov/'))
    .map((d) => ({ title: String(d.title ?? ''), url: String(d.downloadURL) }));
  const sevenA = files.find((f) => /FY2020-Present/i.test(f.title) && /7\(a\)/i.test(f.title));
  const loan504 = files.find((f) => /FY2010-Present/i.test(f.title) && /\b504\b/.test(f.title));
  if (!sevenA || !loan504) throw new Error('SBA loan files were not found in the public metadata.');
  return [sevenA.url, loan504.url];
}

/** Read CSV rows from a fetch response body without loading the whole file into memory. */
async function* streamCsvRows(body) {
  if (!body || typeof body.getReader !== 'function') return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let row = [];
  let field = '';
  let inQuotes = false;
  const pushField = () => {
    row.push(field);
    field = '';
  };
  const hasRow = () => row.length > 1 || row[0] !== '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const s = decoder.decode(value, { stream: true });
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
        pushField();
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i += 1;
        pushField();
        if (hasRow()) yield row;
        row = [];
      } else {
        field += ch;
      }
    }
  }
  field += decoder.decode();
  if (field.length > 0 || row.length > 0) {
    pushField();
    if (hasRow()) yield row;
  }
}

function formatBoardToken(token) {
  return String(token || '')
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Parse a job board spec: provider:token, provider:token|Company Name, or a supported ATS URL. */
export function parseJobBoardSpec(spec) {
  const raw = String(spec ?? '').trim();
  if (!raw) return null;
  let provider = '';
  let token = '';
  let label = '';
  if (/^https?:\/\//i.test(raw)) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      return null;
    }
    if (u.hostname === 'boards-api.greenhouse.io') {
      provider = 'greenhouse';
      token = u.pathname.match(/\/v1\/boards\/([^/]+)/)?.[1] ?? '';
    } else if (u.hostname === 'api.ashbyhq.com') {
      provider = 'ashby';
      token = u.pathname.match(/\/job-board\/([^/]+)/)?.[1] ?? '';
    } else if (u.hostname === 'api.lever.co') {
      provider = 'lever';
      token = u.pathname.match(/\/v0\/postings\/([^/]+)/)?.[1] ?? '';
    } else {
      return null;
    }
  } else {
    const [head, ...labelParts] = raw.split('|');
    const idx = head.indexOf(':');
    if (idx < 1) return null;
    provider = head.slice(0, idx).trim().toLowerCase();
    token = head.slice(idx + 1).trim();
    label = labelParts.join('|').trim();
  }
  token = decodeURIComponent(token).trim();
  if (!token || !['greenhouse', 'ashby', 'lever'].includes(provider)) return null;
  label = label || formatBoardToken(token);
  const url = provider === 'greenhouse'
    ? `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=false`
    : provider === 'ashby'
      ? `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}`
      : `https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`;
  return { provider, token, label, url };
}

function isoDateOnly(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' || /^\d{10,13}$/.test(String(value))) {
    const n = Number(value);
    const d = new Date(n < 10_000_000_000 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Normalize jobs from a Greenhouse, Ashby or Lever public board JSON response. */
export function decodeAtsBoard(board, payload) {
  if (!board || !payload) return [];
  const out = [];
  if (board.provider === 'greenhouse') {
    const jobs = Array.isArray(payload.jobs) ? payload.jobs : [];
    for (const j of jobs) {
      if (!j || !j.title) continue;
      const loc = String(j.location?.name ?? '').trim();
      out.push({
        external_id: String(j.id ?? j.internal_job_id ?? ''),
        title: String(j.title),
        company: String(j.company_name || board.label),
        location: loc,
        posted_date: isoDateOnly(j.first_published ?? j.updated_at),
        url: String(j.absolute_url ?? ''),
        board: 'Greenhouse',
      });
    }
  } else if (board.provider === 'ashby') {
    const jobs = Array.isArray(payload.jobs) ? payload.jobs : [];
    for (const j of jobs) {
      if (!j || !j.title) continue;
      const addr = j.address?.postalAddress ?? {};
      const loc = String(j.location ?? [addr.addressLocality, addr.addressRegion].filter(Boolean).join(', ')).trim();
      out.push({
        external_id: String(j.id ?? ''),
        title: String(j.title),
        company: board.label,
        location: loc,
        posted_date: isoDateOnly(j.publishedAt),
        url: String(j.jobUrl ?? j.applyUrl ?? ''),
        board: 'Ashby',
      });
    }
  } else if (board.provider === 'lever') {
    const jobs = Array.isArray(payload) ? payload : [];
    for (const j of jobs) {
      if (!j || !j.text) continue;
      out.push({
        external_id: String(j.id ?? ''),
        title: String(j.text),
        company: board.label,
        location: String(j.categories?.location ?? '').trim(),
        posted_date: isoDateOnly(j.createdAt),
        url: String(j.hostedUrl ?? j.applyUrl ?? ''),
        board: 'Lever',
      });
    }
  }
  return out.filter((j) => j.external_id && j.url);
}

export function isExecutiveJobTitle(title) {
  const t = String(title ?? '');
  if (/\b(general manager|chief operating officer|chief financial officer|chief executive officer|director of operations|vp of operations|vice president of operations|head of operations)\b/i.test(t)) return true;
  return /\bpresident\b/i.test(t) && !/\bvice\s+president\b/i.test(t);
}

function parseJobLocation(location) {
  const raw = String(location ?? '').trim();
  const m = raw.match(/^([^,]+),\s*([A-Z]{2})(?:,|\s|$)/);
  if (m) return { raw, city: m[1].trim(), state: m[2] };
  const m2 = raw.match(/,\s*([A-Za-z .]+)$/);
  const stateMap = { California: 'CA', 'New York': 'NY', Texas: 'TX', Florida: 'FL', Washington: 'WA' };
  if (m2 && stateMap[m2[1].trim()]) return { raw, city: raw.slice(0, m2.index).trim() || null, state: stateMap[m2[1].trim()] };
  return { raw, city: null, state: null };
}

/** Turn normalized ATS jobs into executive job-post candidates. */
export function buildJobPostCandidates(jobs, rawConfig, now = new Date()) {
  const config = normalizeConfig(rawConfig);
  const citySet = new Set(config.cities);
  const zipPrefixes = config.zips.filter((z) => /^\d{5}$/.test(z));
  const hasArea = citySet.size > 0 || zipPrefixes.length > 0;
  const candidates = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || !job.title || !job.company || !job.url) continue;
    if (!isExecutiveJobTitle(job.title)) continue;
    if (!config.include_new_license) continue;
    const eventDate = job.posted_date;
    if (!eventDate) continue;
    const ageDays = daysBetween(eventDate, now);
    if (ageDays === null || ageDays < 0 || ageDays > config.new_license_days) continue;
    const loc = parseJobLocation(job.location);
    if (hasArea) {
      const upper = loc.raw.toUpperCase();
      const areaHit = (loc.city && citySet.has(loc.city.toUpperCase())) || Array.from(citySet).some((c) => upper.includes(c)) || zipPrefixes.some((z) => upper.includes(z));
      if (!areaHit) continue;
    }
    const ext = `job:${crypto.createHash('sha256').update(`${job.company}:${job.external_id}`).digest('hex').slice(0, 40)}`;
    candidates.push({
      type: 'job_post',
      external_id: ext,
      business_name: job.company,
      dba: null,
      person_name: null,
      address_line1: null,
      city: loc.city,
      state: loc.state,
      zip: null,
      event_date: eventDate,
      job_title: String(job.title).slice(0, 200),
      source_url: job.url,
      scores: { key_person: 75, buy_sell: 35 },
      evidence_text:
        `${job.board} public job board lists "${job.title}" at ${job.company}` +
        `${loc.raw ? ` (${loc.raw})` : ''}. Posted ${eventDate}.`,
    });
  }
  candidates.sort((a, b) => (a.event_date < b.event_date ? 1 : a.event_date > b.event_date ? -1 : 0));
  return { scanned: Array.isArray(jobs) ? jobs.length : 0, candidates: candidates.slice(0, MAX_CANDIDATES) };
}

function gdeltStamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** Build official GDELT 2.0 GKG bulk file URLs for the lookback window (15-minute files). */
export function buildGdeltGkgUrls(rawConfig, now = new Date()) {
  const config = normalizeConfig(rawConfig);
  const days = Math.min(GDELT_MAX_DAYS, Math.max(1, config.new_license_days));
  const step = 15 * 60 * 1000;
  const end = Math.floor(now.getTime() / step) * step;
  const start = Math.floor((now.getTime() - days * 86_400_000) / step) * step;
  const urls = [];
  for (let t = start; t <= end; t += step) {
    urls.push(`${GDELT_GKG_BASE_URL}${gdeltStamp(t)}.gkg.csv.zip`);
  }
  return urls;
}

/** Extract the first file from a ZIP archive (stored or deflate). */
export function extractZipFirstFile(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const minEocd = 22;
  let eocd = -1;
  for (let i = buf.length - minEocd; i >= Math.max(0, buf.length - minEocd - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('GDELT file is not a valid ZIP archive.');
  if (buf.readUInt16LE(eocd + 10) < 1) throw new Error('GDELT ZIP archive has no files.');
  const centralOffset = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(centralOffset) !== 0x02014b50) throw new Error('GDELT ZIP central directory is invalid.');
  const method = buf.readUInt16LE(centralOffset + 10);
  const compressedSize = buf.readUInt32LE(centralOffset + 20);
  const localOffset = buf.readUInt32LE(centralOffset + 42);
  if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('GDELT ZIP local header is invalid.');
  const localNameLen = buf.readUInt16LE(localOffset + 26);
  const localExtraLen = buf.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + localNameLen + localExtraLen;
  const data = buf.subarray(dataStart, dataStart + compressedSize);
  if (method === 0) return data;
  if (method === 8) return zlib.inflateRawSync(data);
  throw new Error(`GDELT ZIP compression method ${method} is not supported.`);
}

function decodeNewsEntities(text) {
  return String(text ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

const NEWS_NOISE_RE = /\b(coach|football|basketball|baseball|soccer|NFL|NBA|MLB|NCAA|WWE|UFC|CFP|ACC|CONCACAF|quarterback|defensive coordinator|offensive coordinator|victory|beats|season|tournament|rapper|song|album|actor|actress|celebrity|White House|Congress|Senate|court|judge|mayor|governor|minister|military|airstrikes|diplomacy|G20|Summit|township|trustee|bus service|airport|housing|residence|gala|fundraiser|museum|opens up|opens? an? investigation|opens? (the )?(path|way|door)|opens? as)\b/i;
const FOOD_VENUE_RE = /\b(restaurants?|cafes?|caf\u00e9s?|coffee shops?|baker(?:y|ies)|pizzerias?|pizzerias?|pizza|brewer(?:y|ies)|brewpubs?|taverns?|saloons?|bistros?|eater(?:y|ies)|diners?|deli|delicatessen|lounges?|bars?(?!\s+(?:association|exam|code|none|mitzvah))|grills?|grilles?|steakhouses?|juice bars?|ice cream|frozen yogurt|yogurt|oysters?|chefs?|michelin|menus?|food|dining|brunch|cuisine|cocktails?|gourmet|burgers?|tacos?|sushi|ramen|noodles?|donuts?|bagels?|smoothies?|candy|pizzerias?)\b/i;
const FOOD_OPENING_RE = /\b(?:gourmet\s+)?markets?\b|\b(?:grocery|grocer(?:y|ies)|supermarkets?|food halls?)\b/i;
const BUSINESS_ROLE_RE = /\b(CEO|CFO|COO|chief|president|vice president|director|general manager|managing director|partner|chairman|board|head of)\b/i;

const NEWS_PATTERNS = [
  {
    kind: 'new_executive',
    re: /^(.{2,90}?)\s+(?:(?:names|appoints|hires|promotes|taps)\s+|announces\s+(?:new\s+)?(?:ceo|president|chief|general manager)\b)/i,
    scores: { key_person: 75, buy_sell: 35 },
  },
  {
    kind: 'merger_acquisition',
    re: /^(.{2,90}?)\s+(?:acquires|acquired|merges with|to merge with|announces acquisition|completes acquisition)\b/i,
    scores: { buy_sell: 70, key_person: 45 },
  },
  {
    kind: 'funding',
    re: /^(.{2,90}?)\s+(?:raises|raised|closes|secures|receives)\s+(?:\$|funding|investment|growth|financing|million|billion)/i,
    scores: { buy_sell: 55, key_person: 50 },
  },
  {
    kind: 'expansion',
    re: /^(.{2,90}?)\s+(?:opens|opened|expands|expanded|relocates|to open|plans to open)\b/i,
    scores: { key_person: 50, buy_sell: 40 },
  },
];

function cleanNewsCompany(raw, cities) {
  let s = decodeNewsEntities(raw)
    .replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/g, '')
    .replace(/^(?:[A-Z][A-Za-z.]+(?:,\s*[A-Z]{2})?\s*[- ]based\s+)/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length < 2 || s.length > 180 || !/[A-Za-z]/.test(s)) return null;
  if (/^(?:city|county|state|local|new)\b/i.test(s)) return null;
  if (cities.some((c) => s.toUpperCase() === c)) return null;
  if (cities.some((c) => new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(?:company|business|firm|startup|area)\\b`, 'i').test(s))) return null;
  s = s.replace(/[,\-:;]+$/, '').trim();
  return s || null;
}

/** Decode one GDELT article into a public-news candidate signal. */
export function decodeNewsArticle(article, rawConfig, now = new Date()) {
  if (!article || !article.url || !article.title) return null;
  const config = normalizeConfig(rawConfig);
  const title = decodeNewsEntities(article.title);
  const pattern = NEWS_PATTERNS.find((p) => p.re.test(title));
  if (!pattern) return null;
  if (NEWS_NOISE_RE.test(title)) return null;
  if (FOOD_VENUE_RE.test(title)) return null;
  if (pattern.kind === 'expansion' && FOOD_OPENING_RE.test(title)) return null;
  if (pattern.kind === 'new_executive' && !BUSINESS_ROLE_RE.test(title)) return null;
  if (article.city_in_title === false && (pattern.kind === 'merger_acquisition' || pattern.kind === 'expansion')) return null;
  const match = title.match(pattern.re);
  const company = cleanNewsCompany(match?.[1], config.cities);
  if (!company) return null;
  const sd = String(article.seendate ?? '');
  const eventDate = /^\d{8}T/.test(sd) ? `${sd.slice(0, 4)}-${sd.slice(4, 6)}-${sd.slice(6, 8)}` : isoDateOnly(sd);
  if (!eventDate) return null;
  const ageDays = daysBetween(eventDate, now);
  if (ageDays === null || ageDays < 0 || ageDays > config.new_license_days) return null;
  const hint = String(article.city ?? '').trim().toUpperCase();
  const matchedCity = config.cities.find((c) => title.toUpperCase().includes(c)) ?? (config.cities.includes(hint) ? hint : null);
  const city = matchedCity ? matchedCity[0] + matchedCity.slice(1).toLowerCase() : null;
  const ext = `news:${crypto.createHash('sha256').update(String(article.url)).digest('hex').slice(0, 40)}`;
  return {
    type: 'news_event',
    external_id: ext,
    business_name: company,
    dba: null,
    person_name: null,
    address_line1: null,
    city,
    state: null,
    zip: null,
    event_date: eventDate,
    news_kind: pattern.kind,
    source_url: String(article.url),
    scores: { ...pattern.scores },
    evidence_text:
      `News headline: "${title.slice(0, 500)}" (${String(article.domain ?? 'news source')}, ${eventDate}). ` +
      `Detected topic: ${pattern.kind.replace(/_/g, ' ')}.`,
  };
}

function ownText(value) {
  const s = String(value ?? '');
  return s ? Buffer.from(s, 'utf8').toString('utf8') : '';
}

/** Keep GKG article rows that have a title, URL and one of the target cities in the text locations or title. */
export function parseGkgArticles(text, rawConfig) {
  const config = normalizeConfig(rawConfig);
  const cities = config.cities.map((c) => c.toUpperCase()).filter(Boolean);
  if (cities.length === 0) return { scanned: 0, articles: [] };
  const articles = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    const cols = line.split('\t');
    if (cols.length < 27) continue;
    const date = String(cols[1] ?? '');
    if (!/^\d{14}$/.test(date)) continue;
    const url = ownText(String(cols[4] ?? '').trim().split(';')[0].trim());
    if (!/^https?:\/\//i.test(url)) continue;
    const titleMatch = /<PAGE_TITLE>([\s\S]*?)<\/PAGE_TITLE>/i.exec(String(cols[26] ?? ''));
    if (!titleMatch) continue;
    const title = ownText(decodeNewsEntities(titleMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '')));
    if (!title) continue;
    const upperTitle = title.toUpperCase();
    const locations = String(cols[9] ?? '').toUpperCase();
    const titleCity = cities.find((c) => upperTitle.includes(c));
    const city = titleCity ?? cities.find((c) => locations.includes(c));
    if (!city) continue;
    articles.push({
      url,
      title,
      seendate: `${date.slice(0, 8)}T${date.slice(8, 14)}Z`,
      domain: ownText(String(cols[3] ?? '').trim()) || undefined,
      city,
      city_in_title: Boolean(titleCity),
    });
  }
  return { scanned: articles.length, articles };
}

function newsDedupeKey(businessName, headline) {
  const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return `${norm(businessName)}|${norm(headline)}`;
}

export function buildNewsCandidates(articles, rawConfig, now = new Date()) {
  const list = Array.isArray(articles) ? articles : [];
  const built = [];
  for (const a of list) {
    const c = decodeNewsArticle(a, rawConfig, now);
    if (c) built.push({ candidate: c, headline: a.title });
  }
  built.sort((x, y) =>
    x.candidate.event_date < y.candidate.event_date ? 1 : x.candidate.event_date > y.candidate.event_date ? -1 : 0,
  );
  const seen = new Set();
  const candidates = [];
  for (const { candidate, headline } of built) {
    const key = newsDedupeKey(candidate.business_name, headline);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
  }
  return { scanned: list.length, candidates: candidates.slice(0, MAX_CANDIDATES) };
}

/**
 * Turn public rows into candidate signals for the agency's target area.
 * SBA loans, job boards, news, plus FL DBPR, WA L&I, OR CCB, VA DPOR, TX TDLR, OH OCILB and CA CSLB.
 */
export function buildCandidates(rows, rawConfig, now = new Date(), sourceKey = 'fl_dbpr_construction') {
  if (sourceKey === 'sba_7a_504_loans') return buildSbaCandidates(rows, rawConfig, now);
  if (sourceKey === 'wa_lni_construction') return buildWaCandidates(rows, rawConfig, now);
  if (sourceKey === 'or_ccb_construction') return buildOrCandidates(rows, rawConfig, now);
  if (sourceKey === 'va_dpor_construction') return buildVaCandidates(rows, rawConfig, now);
  if (sourceKey === 'tx_tdlr_construction') return buildTxCandidates(rows, rawConfig, now);
  if (sourceKey === 'oh_ocilb_construction') return buildOhCandidates(rows, rawConfig, now);
  if (sourceKey === 'ca_cslb_construction') return buildCaCandidates(rows, rawConfig, now);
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
      phone: null,
      email: null,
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchGdeltGkgFile(url, fetchImpl) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const res = await fetchImpl(url, {
        headers: { accept: 'application/zip,*/*', 'user-agent': 'AqtivelyCRM-SignalWorker/1.0' },
        signal: controller.signal,
      });
      if (res.status === 404) return null;
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      lastErr = new Error(`GDELT news file download failed with HTTP ${res.status}`);
      if (res.status !== 429 && res.status < 500) throw lastErr;
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < 2) await sleep(1500 * (attempt + 1));
  }
  throw lastErr ?? new Error('GDELT news file download failed.');
}

/** Download the public file(s), decode rows, and return the completion payload. */
export async function runJob(job, fetchImpl = fetch, now = new Date()) {
  if (job.source_key === 'sba_7a_504_loans') {
    const urls = await resolveSbaUrls(fetchImpl);
    const config = normalizeConfig(job.config);
    let scanned = 0;
    let matched = 0;
    let candidates = [];
    for (const url of urls) {
      const res = await fetchImpl(url, {
        headers: { accept: 'text/csv,*/*', 'user-agent': 'AqtivelyCRM-SignalWorker/1.0' },
        signal: AbortSignal.timeout(240000),
      });
      if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
      let headerMap = null;
      for await (const cols of streamCsvRows(res.body)) {
        if (!headerMap) {
          headerMap = sbaHeaderMap(cols);
          if (!headerMap.has('borrname')) throw new Error('SBA loan file header is missing BorrName.');
          continue;
        }
        scanned += 1;
        const c = decodeSbaRow(headerMap, cols, config, now);
        if (c) {
          matched += 1;
          c.source_url = url;
          candidates.push(c);
        }
      }
    }
    candidates.sort((a, b) => (a.event_date < b.event_date ? 1 : a.event_date > b.event_date ? -1 : 0));
    candidates = candidates.slice(0, MAX_CANDIDATES);
    return { status: 'done', rows_scanned: scanned, candidates, rows_matched: matched };
  }
  if (job.source_key === 'public_job_boards') {
    const config = normalizeConfig(job.config);
    const boards = config.job_boards.map(parseJobBoardSpec).filter(Boolean);
    if (boards.length === 0) throw new Error('No valid public job boards are configured.');
    let scanned = 0;
    let candidates = [];
    for (const board of boards) {
      const res = await fetchImpl(board.url, {
        headers: { accept: 'application/json', 'user-agent': 'AqtivelyCRM-SignalWorker/1.0' },
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`Job board download failed (${board.provider}) with HTTP ${res.status}`);
      const payload = await res.json();
      const jobs = decodeAtsBoard(board, payload);
      scanned += jobs.length;
      const built = buildJobPostCandidates(jobs, config, now);
      candidates = candidates.concat(built.candidates);
    }
    candidates.sort((a, b) => (a.event_date < b.event_date ? 1 : a.event_date > b.event_date ? -1 : 0));
    return { status: 'done', rows_scanned: scanned, candidates: candidates.slice(0, MAX_CANDIDATES) };
  }
  if (job.source_key === 'gdelt_business_news') {
    const config = normalizeConfig(job.config);
    if (config.cities.length === 0) throw new Error('Add at least one city for news.');
    const urls = buildGdeltGkgUrls(config, now);
    const articlesByUrl = new Map();
    let filesOk = 0;
    let failed = 0;
    let lastError = null;
    for (let start = 0; start < urls.length; start += GDELT_CONCURRENCY) {
      const batch = urls.slice(start, start + GDELT_CONCURRENCY);
      await Promise.all(batch.map(async (url) => {
        try {
          const buf = await fetchGdeltGkgFile(url, fetchImpl);
          if (!buf) return;
          filesOk += 1;
          const parsed = parseGkgArticles(extractZipFirstFile(buf).toString('utf8'), config);
          for (const article of parsed.articles) {
            if (!articlesByUrl.has(article.url)) articlesByUrl.set(article.url, article);
          }
        } catch (err) {
          failed += 1;
          lastError = err;
        }
      }));
    }
    if (filesOk === 0) throw lastError ?? new Error('GDELT news files were not found.');
    const maxFailures = Math.max(3, Math.ceil(urls.length * 0.005));
    if (failed > maxFailures) {
      throw new Error(`GDELT news download failed for ${failed} files: ${lastError?.message || 'unknown error'}`);
    }
    const built = buildNewsCandidates(Array.from(articlesByUrl.values()), config, now);
    return { status: 'done', rows_scanned: built.scanned, candidates: built.candidates };
  }
  let rows = [];
  if (job.source_key === 'oh_ocilb_construction') {
    const text = await fetchOhioRoster(fetchImpl);
    rows = parseCsv(text);
  } else {
    const urls = Array.isArray(job.dataset_urls) && job.dataset_urls.length > 0 ? job.dataset_urls : [job.dataset_url];
    for (const url of urls) {
      const res = await fetchImpl(url, {
        headers: { accept: 'text/csv,*/*', 'user-agent': 'AqtivelyCRM-SignalWorker/1.0' },
        signal: AbortSignal.timeout(180000),
      });
      if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
      const text = await res.text();
      const parsed = job.source_key === 'va_dpor_construction' ? parseTsv(text) : parseCsv(text);
      rows = rows.length === 0 ? parsed : rows.concat(parsed);
    }
  }
  const built = buildCandidates(rows, job.config, now, job.source_key);
  const { scanned, candidates } = built;
  const sourceUrl = job.dataset_url;
  for (const c of candidates) c.source_url = sourceUrl;
  const result = { status: 'done', rows_scanned: scanned, candidates };
  if (Array.isArray(built.seen_ids)) result.seen_ids = built.seen_ids;
  return result;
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
