import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { isEmail, normalizeEmail, normalizePhone, normalizeState } from './normalize.js';
import { PRODUCTS, US_STATES } from './constants.js';
import { leadInputSchema, type LeadInput } from './schemas.js';
import { addNote, createLead } from './leads.js';

/**
 * CSV lead import.
 *
 * The CSV must have a header row. Common column names (English and Spanish)
 * map to lead fields. Each row becomes one lead. A row that matches a lead
 * already in the CRM is skipped. Bad rows are reported with a row number and
 * do not stop the other rows.
 */

export const MAX_IMPORT_ROWS = 1000;
// Rows per write transaction. A big file makes a few round trips to Turso instead of one per row.
export const IMPORT_BATCH_SIZE = 50;

const STATE_BY_NAME = new Map(US_STATES.map((s) => [s.name.toLowerCase(), s.code]));

function normalizeHeader(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const FIELD_ALIASES: Record<string, string[]> = {
  first_name: ['firstname', 'first', 'fname', 'givenname', 'nombre', 'primernombre'],
  last_name: ['lastname', 'last', 'lname', 'surname', 'familyname', 'apellido', 'apellidos'],
  full_name: ['fullname', 'name', 'nombrecompleto', 'contactname', 'contact'],
  email: ['email', 'emailaddress', 'mail', 'correo', 'correoelectronico'],
  phone: ['phone', 'phonenumber', 'telephone', 'tel', 'mobile', 'cell', 'cellphone', 'telefono', 'telefonocelular', 'phonee164'],
  address_line1: ['address', 'address1', 'addressline1', 'street', 'streetaddress', 'direccion'],
  city: ['city', 'ciudad'],
  state: ['state', 'st', 'estado', 'province'],
  zip: ['zip', 'zipcode', 'postalcode', 'postal', 'codigopostal', 'cp'],
  contact_type: ['contacttype', 'type', 'tipo', 'tipodecontacto'],
  company_name: ['company', 'companyname', 'business', 'businessname', 'organization', 'empresa', 'negocio', 'compania'],
  job_title: ['jobtitle', 'title', 'role', 'position', 'puesto', 'cargo'],
  phone_type: ['phonetype', 'tipotelefono', 'phoneline'],
  dnc: ['dnc', 'donotcall', 'donotcontact', 'donotcalllist', 'optout', 'nollamar'],
  product_interest: ['product', 'productinterest', 'producto', 'interes', 'productodeinteres'],
  source_key: ['source', 'sourcekey', 'fuente', 'fuentedelprospecto', 'leadsource'],
  notes: ['notes', 'note', 'notas', 'nota', 'comments', 'comment'],
  language: ['language', 'lang', 'languagecode', 'calllanguage', 'callbacklanguage', 'idioma', 'lenguaje'],
};

const PRODUCT_ALIASES: Record<string, (typeof PRODUCTS)[number]> = {
  finalexpense: 'final_expense',
  final: 'final_expense',
  terminurance: 'term_life',
  term: 'term_life',
  termlife: 'term_life',
  iul: 'iul',
  indexeduniversallife: 'iul',
  wholelife: 'whole_life',
  whole: 'whole_life',
  livingbenefits: 'living_benefits',
  livingbenefit: 'living_benefits',
  mortgageprotection: 'mortgage_protection',
  mortgage: 'mortgage_protection',
  businessprotection: 'business_protection',
  keyperson: 'key_person',
  keyman: 'key_person',
  buysell: 'buy_sell',
  buysellagreement: 'buy_sell',
  annuity: 'annuity',
  annuities: 'annuity',
  willtrust: 'will_trust',
  willandtrust: 'will_trust',
  will: 'will_trust',
  trust: 'will_trust',
  livingtrust: 'will_trust',
  testamento: 'will_trust',
  other: 'other',
};

const TRUTHY = new Set(['true', 'yes', 'y', '1', 'si', 'x', 'dnc']);

function detectDelimiter(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  let best = ',';
  for (const d of Object.keys(counts)) {
    if (counts[d] > counts[best]) best = d;
  }
  return best;
}

/** Parse CSV text into rows of cells. Handles quotes, "" escapes and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const delim = detectDelimiter(clean);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && !fieldStarted && field.trim() === '') {
      field = '';
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === delim) {
      row.push(field);
      field = '';
      fieldStarted = false;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStarted = false;
    } else if (ch !== '\r') {
      field += ch;
      if (ch.trim() !== '') fieldStarted = true;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function mapHeaders(headerRow: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  headerRow.forEach((raw, idx) => {
    const norm = normalizeHeader(raw);
    for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
      if (map[field] === undefined && aliases.includes(norm)) map[field] = idx;
    }
  });
  return map;
}

function normalizeStateText(raw: string): string | null {
  if (!raw) return null;
  return normalizeState(raw) ?? STATE_BY_NAME.get(raw.trim().toLowerCase()) ?? null;
}

function parseContactType(raw: string): 'residential' | 'business' {
  const v = normalizeHeader(raw);
  if (['business', 'company', 'negocio', 'empresa', 'commercial'].includes(v)) return 'business';
  return 'residential';
}

function parsePhoneType(raw: string): 'mobile' | 'home' | 'work' {
  const v = normalizeHeader(raw);
  if (['home', 'house', 'casa'].includes(v)) return 'home';
  if (['work', 'office', 'business', 'trabajo', 'oficina'].includes(v)) return 'work';
  return 'mobile';
}

function parseProduct(raw: string): string | null {
  const v = normalizeHeader(raw);
  if (!v) return null;
  return PRODUCT_ALIASES[v] ?? null;
}

function parseLanguage(raw: string, fallback: 'en' | 'es'): 'en' | 'es' {
  const v = normalizeHeader(raw);
  if (['es', 'spanish', 'espanol', 'castellano', 'latino'].includes(v)) return 'es';
  if (['en', 'english', 'ingles'].includes(v)) return 'en';
  return fallback;
}

export interface PreparedImportRow {
  row: number;
  name: string;
  sourceKey: string;
  notes: string | null;
  input?: LeadInput;
  error?: string;
}

export interface PreparedImport {
  rows: PreparedImportRow[];
  fatal?: 'empty_file' | 'missing_columns' | 'too_many_rows';
}

/**
 * Turn CSV text into validated lead inputs.
 * Row numbers match the spreadsheet: the header is row 1, the first data row is row 2.
 */
export function prepareLeadImport(
  csv: string,
  validSources: Set<string>,
  defaultSourceKey: string,
  defaultLanguage: 'en' | 'es' = 'en',
): PreparedImport {
  const all = parseCsv(csv);
  if (all.length < 2) return { rows: [], fatal: 'empty_file' };

  const header = all[0];
  const map = mapHeaders(header);
  const hasName = map.first_name !== undefined || map.last_name !== undefined || map.full_name !== undefined;
  const hasContact = map.email !== undefined || map.phone !== undefined;
  if (!hasName || !hasContact) return { rows: [], fatal: 'missing_columns' };

  const dataRows = all.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) return { rows: [], fatal: 'too_many_rows' };

  const sourcesByLower = new Map([...validSources].map((s) => [s.toLowerCase(), s]));

  const rows: PreparedImportRow[] = dataRows.map((cells, index) => {
    const rowNumber = index + 2;
    const cell = (field: string): string => {
      const idx = map[field];
      return idx === undefined ? '' : (cells[idx] ?? '').trim();
    };

    let firstName = cell('first_name');
    let lastName = cell('last_name');
    const fullName = cell('full_name');
    if (!firstName && !lastName && fullName) {
      const parts = fullName.split(/\s+/);
      firstName = parts[0] ?? '';
      lastName = parts.slice(1).join(' ');
    }
    const name = [firstName, lastName].filter(Boolean).join(' ') || '(no name)';
    const rawSource = cell('source_key').toLowerCase();
    const sourceKey = (rawSource && sourcesByLower.get(rawSource)) || defaultSourceKey;
    const notes = cell('notes') || null;
    const fail = (error: string): PreparedImportRow => ({ row: rowNumber, name, sourceKey, notes, error });

    if (!firstName || !lastName) return fail('names_required');

    const email = cell('email') || null;
    const phone = cell('phone') || null;
    if (!email && !phone) return fail('contact_required');
    if (email && (!isEmail(email) || !normalizeEmail(email))) return fail('invalid_email');
    if (phone && !normalizePhone(phone)) return fail('invalid_phone');

    const rawState = cell('state');
    const state = rawState ? normalizeStateText(rawState) : null;
    if (rawState && !state) return fail('invalid_state');

    const contactType = parseContactType(cell('contact_type'));
    const companyName = cell('company_name') || null;
    if (contactType === 'business' && !companyName) return fail('company_required');

    const raw = {
      first_name: firstName,
      last_name: lastName,
      email,
      phone,
      city: cell('city') || null,
      state,
      zip: cell('zip') || null,
      contact_type: contactType,
      company_name: companyName,
      job_title: cell('job_title') || null,
      address_line1: cell('address_line1') || null,
      phone_type: parsePhoneType(cell('phone_type')),
      dnc: TRUTHY.has(normalizeHeader(cell('dnc'))),
      product_interest: parseProduct(cell('product_interest')),
      language: parseLanguage(cell('language'), defaultLanguage),
      attribution: { campaign_key: 'csv-import' },
      metadata: { imported: true },
    };
    const parsed = leadInputSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const path = String(first?.path?.[0] ?? '');
      const code = path === 'state' ? 'invalid_state' : path === 'email' ? 'invalid_email' : path === 'phone' ? 'invalid_phone' : 'invalid_row';
      return fail(code);
    }
    return { row: rowNumber, name, sourceKey, notes, input: parsed.data };
  });

  return { rows };
}

export interface ImportRowOutcome {
  row: number;
  name: string;
  status: 'imported' | 'skipped' | 'failed';
  code?: string;
  lead_id?: string;
}

/**
 * Run one prepared row inside a tenant transaction.
 * Throws DomainError for validation errors from createLead (for example unknown_source).
 */
export async function runLeadImportRow(
  client: Db,
  tenantId: string,
  row: PreparedImportRow,
  opts: { userId: string; ip?: string | null },
): Promise<ImportRowOutcome> {
  if (row.error || !row.input) {
    return { row: row.row, name: row.name, status: 'failed', code: row.error ?? 'invalid_row' };
  }
  const input = row.input;
  const emailNorm = normalizeEmail(input.email);
  const phoneNorm = normalizePhone(input.phone);

  if (emailNorm || phoneNorm) {
    const dup = await client.query(
      `select l.id from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null
          and ((p.email_normalized is not null and p.email_normalized = $2)
            or (p.phone_normalized is not null and p.phone_normalized = $3))
        limit 1`,
      [tenantId, emailNorm ?? '', phoneNorm ?? ''],
    );
    if (dup.rows[0]) return { row: row.row, name: row.name, status: 'skipped', code: 'duplicate' };
  }

  const created = await createLead(client, tenantId, input, {
    sourceKey: row.sourceKey,
    assignedUserId: opts.userId,
    actorType: 'user',
    actorUserId: opts.userId,
    ip: opts.ip ?? null,
  });
  if (row.notes) await addNote(client, tenantId, created.leadId, row.notes, opts.userId, opts.ip ?? null);
  return { row: row.row, name: row.name, status: 'imported', lead_id: created.leadId };
}

/**
 * Run a batch of rows inside one tenant transaction.
 * Uses a savepoint per row, so one bad row rolls back only that row and the rest of
 * the batch commits. A batch keeps Turso round trips low for big files.
 */
export async function runLeadImportBatch(
  client: Db,
  tenantId: string,
  rows: PreparedImportRow[],
  opts: { userId: string; ip?: string | null },
): Promise<ImportRowOutcome[]> {
  const outcomes: ImportRowOutcome[] = [];
  for (const row of rows) {
    if (row.error || !row.input) {
      outcomes.push({ row: row.row, name: row.name, status: 'failed', code: row.error ?? 'invalid_row' });
      continue;
    }
    await client.query('savepoint import_row');
    try {
      outcomes.push(await runLeadImportRow(client, tenantId, row, opts));
      await client.query('release savepoint import_row');
    } catch (e) {
      await client.query('rollback to savepoint import_row');
      await client.query('release savepoint import_row');
      if (e instanceof DomainError) {
        outcomes.push({ row: row.row, name: row.name, status: 'failed', code: e.code });
      } else {
        throw e;
      }
    }
  }
  return outcomes;
}
