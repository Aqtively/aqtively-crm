import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type {
  BusinessAdvisorInput, BusinessCoverageInput, BusinessInput, BusinessPersonInput, BusinessStage,
} from './schemas.js';
import { getAssessment, type BusinessAssessment } from './businessAssessment.js';
import { getBusinessMatches, type BusinessMatch } from './businessMatch.js';
import { listBusinessDocuments, type BusinessDocumentMeta } from './businessDocuments.js';

/**
 * Business Protection workspace: business records, owners and key people, advisors
 * (CPA, attorney) and existing coverage. Every value comes from the agent. The CRM
 * stores what the agent enters and never invents a valuation, a rate or a carrier fact.
 */

export interface Business {
  id: string;
  name: string;
  dba: string | null;
  entity_type: string | null;
  industry: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  years_open: number | null;
  employees: number | null;
  annual_revenue: number | null;
  net_profit: number | null;
  total_debt: number | null;
  business_value: number | null;
  valuation_source: string | null;
  buy_sell_status: string;
  stage: BusinessStage;
  language: 'en' | 'es';
  lead_id: string | null;
  notes: string | null;
  people_count: number;
  key_people_count: number;
  owners_count: number;
  coverage_count: number;
  created_at: string;
  updated_at: string;
}

export interface BusinessPerson {
  id: string;
  person_id: string | null;
  person_name: string | null;
  name: string;
  role: string | null;
  ownership_pct: number | null;
  is_key_person: boolean;
  phone: string | null;
  email: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface BusinessAdvisor {
  id: string;
  kind: string;
  name: string;
  firm: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface BusinessCoverage {
  id: string;
  subject_type: string;
  subject_person_id: string | null;
  subject_name: string | null;
  carrier: string | null;
  product: string | null;
  coverage_amount: number | null;
  monthly_premium: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface BusinessDetail extends Business {
  people: BusinessPerson[];
  advisors: BusinessAdvisor[];
  coverage: BusinessCoverage[];
  assessment: BusinessAssessment | null;
  matches: BusinessMatch[];
  documents: BusinessDocumentMeta[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = () => crypto.randomUUID();

const BUSINESS_COLS = `id, name, dba, entity_type, industry, website, phone, email, address_line1, city, state, zip,
  years_open, employees, annual_revenue, net_profit, total_debt, business_value, valuation_source,
  buy_sell_status, stage, language, lead_id, notes, created_at, updated_at`;

const BUSINESS_SELECT = `select b.${BUSINESS_COLS.replace(/, /g, ', b.')},
  (select count(*) from business_people p where p.business_id = b.id and p.tenant_id = b.tenant_id) as people_count,
  (select count(*) from business_people p where p.business_id = b.id and p.tenant_id = b.tenant_id and p.is_key_person = 1) as key_people_count,
  (select count(*) from business_people p where p.business_id = b.id and p.tenant_id = b.tenant_id and p.ownership_pct is not null) as owners_count,
  (select count(*) from business_coverage cv where cv.business_id = b.id and cv.tenant_id = b.tenant_id) as coverage_count
  from businesses b`;

const PERSON_COLS = `p.id, p.person_id, p.name, p.role, p.ownership_pct, p.is_key_person, p.phone, p.email, p.notes, p.created_at, p.updated_at`;
const ADVISOR_COLS = `a.id, a.kind, a.name, a.firm, a.phone, a.email, a.notes, a.created_at, a.updated_at`;
const COVERAGE_COLS = `cv.id, cv.subject_type, cv.subject_person_id, cv.carrier, cv.product, cv.coverage_amount, cv.monthly_premium, cv.notes, cv.created_at, cv.updated_at`;

function text(v: string | null | undefined): string | null {
  const s = (v ?? '').trim();
  return s || null;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function stageOf(raw: unknown): BusinessStage {
  const s = String(raw ?? 'lead');
  return (['lead', 'assessment', 'design', 'presented', 'application', 'underwriting', 'placed', 'renewal'] as const).includes(s as BusinessStage)
    ? (s as BusinessStage)
    : 'lead';
}

function publicBusiness(row: Record<string, any>): Business {
  return {
    id: String(row.id),
    name: String(row.name),
    dba: (row.dba as string | null) ?? null,
    entity_type: (row.entity_type as string | null) ?? null,
    industry: (row.industry as string | null) ?? null,
    website: (row.website as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    address_line1: (row.address_line1 as string | null) ?? null,
    city: (row.city as string | null) ?? null,
    state: (row.state as string | null) ?? null,
    zip: (row.zip as string | null) ?? null,
    years_open: numOrNull(row.years_open),
    employees: numOrNull(row.employees),
    annual_revenue: numOrNull(row.annual_revenue),
    net_profit: numOrNull(row.net_profit),
    total_debt: numOrNull(row.total_debt),
    business_value: numOrNull(row.business_value),
    valuation_source: (row.valuation_source as string | null) ?? null,
    buy_sell_status: String(row.buy_sell_status ?? 'none'),
    stage: stageOf(row.stage),
    language: row.language === 'es' ? 'es' : 'en',
    lead_id: (row.lead_id as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    people_count: Number(row.people_count ?? 0),
    key_people_count: Number(row.key_people_count ?? 0),
    owners_count: Number(row.owners_count ?? 0),
    coverage_count: Number(row.coverage_count ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function publicPerson(row: Record<string, any>): BusinessPerson {
  return {
    id: String(row.id),
    person_id: (row.person_id as string | null) ?? null,
    person_name: text(row.person_name as string | null),
    name: String(row.name),
    role: (row.role as string | null) ?? null,
    ownership_pct: numOrNull(row.ownership_pct),
    is_key_person: Boolean(Number(row.is_key_person ?? 0)),
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function publicAdvisor(row: Record<string, any>): BusinessAdvisor {
  return {
    id: String(row.id),
    kind: String(row.kind ?? 'other'),
    name: String(row.name),
    firm: (row.firm as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function publicCoverage(row: Record<string, any>): BusinessCoverage {
  return {
    id: String(row.id),
    subject_type: String(row.subject_type ?? 'business'),
    subject_person_id: (row.subject_person_id as string | null) ?? null,
    subject_name: text(row.subject_name as string | null),
    carrier: (row.carrier as string | null) ?? null,
    product: (row.product as string | null) ?? null,
    coverage_amount: numOrNull(row.coverage_amount),
    monthly_premium: numOrNull(row.monthly_premium),
    notes: (row.notes as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function cleanBusinessInput(input: BusinessInput) {
  const leadId = text(input.lead_id);
  if (leadId && !UUID_RE.test(leadId)) throw new DomainError('validation_error', 422, 'Lead not found.');
  return {
    name: input.name.trim(),
    dba: text(input.dba),
    entity_type: input.entity_type ?? null,
    industry: text(input.industry),
    website: text(input.website),
    phone: text(input.phone),
    email: text(input.email),
    address_line1: text(input.address_line1),
    city: text(input.city),
    state: text(input.state)?.toUpperCase() ?? null,
    zip: text(input.zip),
    years_open: input.years_open ?? null,
    employees: input.employees ?? null,
    annual_revenue: input.annual_revenue ?? null,
    net_profit: input.net_profit ?? null,
    total_debt: input.total_debt ?? null,
    business_value: input.business_value ?? null,
    valuation_source: text(input.valuation_source),
    buy_sell_status: input.buy_sell_status ?? 'none',
    stage: input.stage ?? 'lead',
    language: input.language === 'es' ? 'es' : 'en',
    lead_id: leadId,
    notes: text(input.notes),
  };
}

async function ensureBusiness(client: Db, tenantId: string, id: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(id)) throw new DomainError('not_found', 404, 'Business not found.');
  const res = await client.query('select id, name from businesses where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Business not found.');
  return res.rows[0];
}

async function ensureLead(client: Db, tenantId: string, leadId: string | null): Promise<void> {
  if (!leadId) return;
  const res = await client.query('select id from leads where id = $1 and tenant_id = $2 and deleted_at is null limit 1', [leadId, tenantId]);
  if (!res.rows[0]) throw new DomainError('validation_error', 422, 'Lead not found.');
}

// The linked lead uses the same call language as the business record.
async function syncLeadLanguage(
  client: Db,
  tenantId: string,
  leadId: string | null,
  language: string,
  now: string,
): Promise<void> {
  if (!leadId) return;
  await client.query(
    'update leads set language = $1, updated_at = $2 where id = $3 and tenant_id = $4 and language <> $1',
    [language, now, leadId, tenantId],
  );
}

async function cleanPersonLink(client: Db, tenantId: string, personId: string | null): Promise<string | null> {
  const id = text(personId);
  if (!id) return null;
  if (!UUID_RE.test(id)) throw new DomainError('validation_error', 422, 'Person not found.');
  const res = await client.query('select id from persons where id = $1 and tenant_id = $2 and deleted_at is null limit 1', [id, tenantId]);
  if (!res.rows[0]) throw new DomainError('validation_error', 422, 'Person not found.');
  return id;
}

async function ensureBusinessPerson(client: Db, tenantId: string, businessId: string, personRowId: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(personRowId)) throw new DomainError('not_found', 404, 'Person not found.');
  const res = await client.query(
    'select id, name from business_people where id = $1 and business_id = $2 and tenant_id = $3 limit 1',
    [personRowId, businessId, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Person not found.');
  return res.rows[0];
}

async function ensureAdvisor(client: Db, tenantId: string, businessId: string, advisorId: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(advisorId)) throw new DomainError('not_found', 404, 'Advisor not found.');
  const res = await client.query(
    'select id, name from business_advisors where id = $1 and business_id = $2 and tenant_id = $3 limit 1',
    [advisorId, businessId, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Advisor not found.');
  return res.rows[0];
}

async function ensureCoverage(client: Db, tenantId: string, businessId: string, coverageId: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(coverageId)) throw new DomainError('not_found', 404, 'Coverage not found.');
  const res = await client.query(
    'select id, carrier from business_coverage where id = $1 and business_id = $2 and tenant_id = $3 limit 1',
    [coverageId, businessId, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Coverage not found.');
  return res.rows[0];
}

async function audit(
  client: Db,
  tenantId: string,
  userId: string | null,
  action: string,
  entityId: string,
  after: Record<string, unknown>,
  ip?: string | null,
  before?: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, $3, 'business', $4, $5, $6, $7)`,
    [tenantId, userId, action, entityId, before ? JSON.stringify(before) : null, JSON.stringify(after), ip ?? null],
  );
}

export async function listBusinesses(client: Db, tenantId: string): Promise<Business[]> {
  const res = await client.query(`${BUSINESS_SELECT} where b.tenant_id = $1 order by b.updated_at desc, b.name asc`, [tenantId]);
  return res.rows.map(publicBusiness);
}

export async function getBusinessDetail(client: Db, tenantId: string, id: string): Promise<BusinessDetail> {
  await ensureBusiness(client, tenantId, id);
  const bRes = await client.query(`${BUSINESS_SELECT} where b.id = $1 and b.tenant_id = $2 limit 1`, [id, tenantId]);
  const business = publicBusiness(bRes.rows[0]);
  const peopleRes = await client.query(
    `select ${PERSON_COLS}, trim(coalesce(per.first_name, '') || ' ' || coalesce(per.last_name, '')) as person_name
       from business_people p
       left join persons per on per.id = p.person_id and per.tenant_id = p.tenant_id
      where p.business_id = $1 and p.tenant_id = $2
      order by p.created_at asc, p.name asc`,
    [id, tenantId],
  );
  const advisorsRes = await client.query(
    `select ${ADVISOR_COLS} from business_advisors a where a.business_id = $1 and a.tenant_id = $2 order by a.created_at asc, a.name asc`,
    [id, tenantId],
  );
  const coverageRes = await client.query(
    `select ${COVERAGE_COLS}, p.name as subject_name
       from business_coverage cv
       left join business_people p on p.id = cv.subject_person_id and p.tenant_id = cv.tenant_id
      where cv.business_id = $1 and cv.tenant_id = $2
      order by cv.created_at asc, cv.id asc`,
    [id, tenantId],
  );
  return {
    ...business,
    people: peopleRes.rows.map(publicPerson),
    advisors: advisorsRes.rows.map(publicAdvisor),
    coverage: coverageRes.rows.map(publicCoverage),
    assessment: await getAssessment(client, tenantId, id),
    matches: await getBusinessMatches(client, tenantId, id),
    documents: await listBusinessDocuments(client, tenantId, id),
  };
}

export async function createBusiness(
  client: Db,
  tenantId: string,
  input: BusinessInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  const c = cleanBusinessInput(input);
  await ensureLead(client, tenantId, c.lead_id);
  const id = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into businesses (id, tenant_id, name, dba, entity_type, industry, website, phone, email, address_line1, city, state, zip,
                             years_open, employees, annual_revenue, net_profit, total_debt, business_value, valuation_source,
                             buy_sell_status, stage, language, lead_id, notes, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $26)`,
    [
      id, tenantId, c.name, c.dba, c.entity_type, c.industry, c.website, c.phone, c.email, c.address_line1, c.city, c.state, c.zip,
      c.years_open, c.employees, c.annual_revenue, c.net_profit, c.total_debt, c.business_value, c.valuation_source,
      c.buy_sell_status, c.stage, c.language, c.lead_id, c.notes, now,
    ],
  );
  await syncLeadLanguage(client, tenantId, c.lead_id, c.language, now);
  await audit(client, tenantId, userId, 'business.added', id, { name: c.name, stage: c.stage, language: c.language }, ip);
  return getBusinessDetail(client, tenantId, id);
}

export async function updateBusiness(
  client: Db,
  tenantId: string,
  id: string,
  input: BusinessInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  const cur = await ensureBusiness(client, tenantId, id);
  const c = cleanBusinessInput(input);
  await ensureLead(client, tenantId, c.lead_id);
  const now = new Date().toISOString();
  await client.query(
    `update businesses
        set name = $2, dba = $3, entity_type = $4, industry = $5, website = $6, phone = $7, email = $8,
            address_line1 = $9, city = $10, state = $11, zip = $12, years_open = $13, employees = $14,
            annual_revenue = $15, net_profit = $16, total_debt = $17, business_value = $18, valuation_source = $19,
            buy_sell_status = $20, stage = $21, language = $22, lead_id = $23, notes = $24, updated_at = $25
      where id = $1 and tenant_id = $26`,
    [
      id, c.name, c.dba, c.entity_type, c.industry, c.website, c.phone, c.email, c.address_line1, c.city, c.state, c.zip,
      c.years_open, c.employees, c.annual_revenue, c.net_profit, c.total_debt, c.business_value, c.valuation_source,
      c.buy_sell_status, c.stage, c.language, c.lead_id, c.notes, now, tenantId,
    ],
  );
  await syncLeadLanguage(client, tenantId, c.lead_id, c.language, now);
  await audit(client, tenantId, userId, 'business.updated', id, { name: c.name, stage: c.stage, language: c.language }, ip, { name: String(cur.name) });
  return getBusinessDetail(client, tenantId, id);
}

export async function deleteBusiness(
  client: Db,
  tenantId: string,
  id: string,
  userId: string | null,
  ip?: string | null,
): Promise<{ ok: true }> {
  const cur = await ensureBusiness(client, tenantId, id);
  await client.query('delete from business_documents where business_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from business_coach_briefs where business_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from business_match_requirements where business_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from business_matches where business_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from business_coverage where business_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from business_advisors where business_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from business_people where business_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from businesses where id = $1 and tenant_id = $2', [id, tenantId]);
  await audit(client, tenantId, userId, 'business.deleted', id, { name: String(cur.name) }, ip);
  return { ok: true };
}

// ---------- Owners and key people ----------

export async function addBusinessPerson(
  client: Db,
  tenantId: string,
  businessId: string,
  input: BusinessPersonInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  await ensureBusiness(client, tenantId, businessId);
  const personId = await cleanPersonLink(client, tenantId, input.person_id ?? null);
  const id = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into business_people (id, tenant_id, business_id, person_id, name, role, ownership_pct, is_key_person, phone, email, notes, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
    [
      id, tenantId, businessId, personId, input.name.trim(), text(input.role), input.ownership_pct ?? null,
      input.is_key_person ? 1 : 0, text(input.phone), text(input.email), text(input.notes), now,
    ],
  );
  await audit(client, tenantId, userId, 'business.person_added', businessId, { name: input.name.trim() }, ip);
  return getBusinessDetail(client, tenantId, businessId);
}

export async function updateBusinessPerson(
  client: Db,
  tenantId: string,
  businessId: string,
  personRowId: string,
  input: BusinessPersonInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  const cur = await ensureBusinessPerson(client, tenantId, businessId, personRowId);
  const personId = await cleanPersonLink(client, tenantId, input.person_id ?? null);
  await client.query(
    `update business_people
        set person_id = $4, name = $5, role = $6, ownership_pct = $7, is_key_person = $8, phone = $9, email = $10, notes = $11, updated_at = $12
      where id = $1 and business_id = $2 and tenant_id = $3`,
    [
      personRowId, businessId, tenantId, personId, input.name.trim(), text(input.role), input.ownership_pct ?? null,
      input.is_key_person ? 1 : 0, text(input.phone), text(input.email), text(input.notes), new Date().toISOString(),
    ],
  );
  await audit(client, tenantId, userId, 'business.person_updated', businessId, { name: input.name.trim() }, ip, { name: String(cur.name) });
  return getBusinessDetail(client, tenantId, businessId);
}

export async function deleteBusinessPerson(
  client: Db,
  tenantId: string,
  businessId: string,
  personRowId: string,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  const cur = await ensureBusinessPerson(client, tenantId, businessId, personRowId);
  await client.query(
    'update business_coverage set subject_person_id = null, subject_type = $4 where subject_person_id = $1 and business_id = $2 and tenant_id = $3',
    [personRowId, businessId, tenantId, 'business'],
  );
  await client.query(
    'update business_matches set person_id = null where person_id = $1 and business_id = $2 and tenant_id = $3',
    [personRowId, businessId, tenantId],
  );
  await client.query('delete from business_people where id = $1 and business_id = $2 and tenant_id = $3', [personRowId, businessId, tenantId]);
  await audit(client, tenantId, userId, 'business.person_deleted', businessId, { name: String(cur.name) }, ip);
  return getBusinessDetail(client, tenantId, businessId);
}

// ---------- Advisors ----------

export async function addBusinessAdvisor(
  client: Db,
  tenantId: string,
  businessId: string,
  input: BusinessAdvisorInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  await ensureBusiness(client, tenantId, businessId);
  const id = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into business_advisors (id, tenant_id, business_id, kind, name, firm, phone, email, notes, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
    [id, tenantId, businessId, input.kind ?? 'other', input.name.trim(), text(input.firm), text(input.phone), text(input.email), text(input.notes), now],
  );
  await audit(client, tenantId, userId, 'business.advisor_added', businessId, { name: input.name.trim(), kind: input.kind ?? 'other' }, ip);
  return getBusinessDetail(client, tenantId, businessId);
}

export async function updateBusinessAdvisor(
  client: Db,
  tenantId: string,
  businessId: string,
  advisorId: string,
  input: BusinessAdvisorInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  const cur = await ensureAdvisor(client, tenantId, businessId, advisorId);
  await client.query(
    `update business_advisors
        set kind = $4, name = $5, firm = $6, phone = $7, email = $8, notes = $9, updated_at = $10
      where id = $1 and business_id = $2 and tenant_id = $3`,
    [advisorId, businessId, tenantId, input.kind ?? 'other', input.name.trim(), text(input.firm), text(input.phone), text(input.email), text(input.notes), new Date().toISOString()],
  );
  await audit(client, tenantId, userId, 'business.advisor_updated', businessId, { name: input.name.trim() }, ip, { name: String(cur.name) });
  return getBusinessDetail(client, tenantId, businessId);
}

export async function deleteBusinessAdvisor(
  client: Db,
  tenantId: string,
  businessId: string,
  advisorId: string,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  const cur = await ensureAdvisor(client, tenantId, businessId, advisorId);
  await client.query('delete from business_advisors where id = $1 and business_id = $2 and tenant_id = $3', [advisorId, businessId, tenantId]);
  await audit(client, tenantId, userId, 'business.advisor_deleted', businessId, { name: String(cur.name) }, ip);
  return getBusinessDetail(client, tenantId, businessId);
}

// ---------- Existing coverage ----------

async function cleanCoverageInput(
  client: Db,
  tenantId: string,
  businessId: string,
  input: BusinessCoverageInput,
): Promise<{ subject_type: string; subject_person_id: string | null; carrier: string | null; product: string | null; coverage_amount: number | null; monthly_premium: number | null; notes: string | null }> {
  const subjectType = input.subject_type ?? 'business';
  let subjectPersonId: string | null = null;
  if (subjectType === 'person') {
    const raw = text(input.subject_person_id);
    if (!raw) throw new DomainError('validation_error', 422, 'Pick the person for this coverage.');
    await ensureBusinessPerson(client, tenantId, businessId, raw);
    subjectPersonId = raw;
  }
  return {
    subject_type: subjectType,
    subject_person_id: subjectPersonId,
    carrier: text(input.carrier),
    product: text(input.product),
    coverage_amount: input.coverage_amount ?? null,
    monthly_premium: input.monthly_premium ?? null,
    notes: text(input.notes),
  };
}

export async function addBusinessCoverage(
  client: Db,
  tenantId: string,
  businessId: string,
  input: BusinessCoverageInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  await ensureBusiness(client, tenantId, businessId);
  const c = await cleanCoverageInput(client, tenantId, businessId, input);
  const id = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into business_coverage (id, tenant_id, business_id, subject_type, subject_person_id, carrier, product, coverage_amount, monthly_premium, notes, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
    [id, tenantId, businessId, c.subject_type, c.subject_person_id, c.carrier, c.product, c.coverage_amount, c.monthly_premium, c.notes, now],
  );
  await audit(client, tenantId, userId, 'business.coverage_added', businessId, { carrier: c.carrier, subject_type: c.subject_type }, ip);
  return getBusinessDetail(client, tenantId, businessId);
}

export async function updateBusinessCoverage(
  client: Db,
  tenantId: string,
  businessId: string,
  coverageId: string,
  input: BusinessCoverageInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  const cur = await ensureCoverage(client, tenantId, businessId, coverageId);
  const c = await cleanCoverageInput(client, tenantId, businessId, input);
  await client.query(
    `update business_coverage
        set subject_type = $4, subject_person_id = $5, carrier = $6, product = $7, coverage_amount = $8, monthly_premium = $9, notes = $10, updated_at = $11
      where id = $1 and business_id = $2 and tenant_id = $3`,
    [coverageId, businessId, tenantId, c.subject_type, c.subject_person_id, c.carrier, c.product, c.coverage_amount, c.monthly_premium, c.notes, new Date().toISOString()],
  );
  await audit(client, tenantId, userId, 'business.coverage_updated', businessId, { carrier: c.carrier }, ip, { carrier: cur.carrier ?? null });
  return getBusinessDetail(client, tenantId, businessId);
}

export async function deleteBusinessCoverage(
  client: Db,
  tenantId: string,
  businessId: string,
  coverageId: string,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDetail> {
  await ensureCoverage(client, tenantId, businessId, coverageId);
  await client.query('delete from business_coverage where id = $1 and business_id = $2 and tenant_id = $3', [coverageId, businessId, tenantId]);
  await audit(client, tenantId, userId, 'business.coverage_deleted', businessId, { id: coverageId }, ip);
  return getBusinessDetail(client, tenantId, businessId);
}
