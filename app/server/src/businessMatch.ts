import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { listCarriers, matchForTenant, type MatchResult } from './carrierMatch.js';
import { CARRIER_REQUIREMENTS } from './schemas.js';
import type {
  BusinessMatchCarrierInput, BusinessMatchInput, BusinessMatchRequirementCreateInput,
  BusinessMatchRequirementUpdateInput, MatchRequirementStatus, QualifyAnswersInput,
} from './schemas.js';

/**
 * Business Protection step 4: business carrier match and requirement checklist.
 * A match runs the same carrier guide rules as the lead Carrier Match tool, but it is
 * saved on the business for one insured person (or the business) and one product.
 * Choosing a carrier copies the requirements set in the carrier guide into a checklist.
 * The CRM never invents a carrier, a rate or a requirement.
 */

export interface BusinessMatchRequirement {
  id: string;
  requirement_key: string | null;
  label: string | null;
  status: MatchRequirementStatus;
  notes: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface BusinessMatchChosenCarrier {
  id: string | null;
  name: string;
  plan: string | null;
  underwriting: string | null;
  eapp_url: string | null;
  chosen_at: string;
}

export interface BusinessMatch {
  id: string;
  business_id: string;
  person_id: string | null;
  person_name: string | null;
  product: string;
  answers: QualifyAnswersInput;
  result: MatchResult;
  chosen_carrier: BusinessMatchChosenCarrier | null;
  requirements: BusinessMatchRequirement[];
  created_at: string;
  updated_at: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = () => crypto.randomUUID();

const MATCH_COLS = `id, business_id, person_id, person_name, product, answers, result,
  chosen_carrier_id, chosen_carrier_name, chosen_carrier_plan, chosen_carrier_underwriting,
  chosen_carrier_eapp_url, chosen_at, created_at, updated_at`;
const REQ_COLS = 'id, requirement_key, label, status, notes, sort_order, created_at, updated_at';

function text(v: string | null | undefined): string | null {
  const s = (v ?? '').trim();
  return s || null;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function statusOf(raw: unknown): MatchRequirementStatus {
  return raw === 'requested' || raw === 'received' || raw === 'not_needed' ? raw : 'pending';
}

function publicRequirement(row: Record<string, any>): BusinessMatchRequirement {
  return {
    id: String(row.id),
    requirement_key: (row.requirement_key as string | null) ?? null,
    label: (row.label as string | null) ?? null,
    status: statusOf(row.status),
    notes: (row.notes as string | null) ?? null,
    sort_order: Number(row.sort_order ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function publicMatch(row: Record<string, any>, requirements: BusinessMatchRequirement[]): BusinessMatch {
  const chosen = row.chosen_carrier_name
    ? {
      id: (row.chosen_carrier_id as string | null) ?? null,
      name: String(row.chosen_carrier_name),
      plan: (row.chosen_carrier_plan as string | null) ?? null,
      underwriting: (row.chosen_carrier_underwriting as string | null) ?? null,
      eapp_url: (row.chosen_carrier_eapp_url as string | null) ?? null,
      chosen_at: String(row.chosen_at ?? row.updated_at),
    }
    : null;
  return {
    id: String(row.id),
    business_id: String(row.business_id),
    person_id: (row.person_id as string | null) ?? null,
    person_name: (row.person_name as string | null) ?? null,
    product: String(row.product),
    answers: parseJson<QualifyAnswersInput>(row.answers, {} as QualifyAnswersInput),
    result: parseJson<MatchResult>(row.result, { matches: [], declined: [], skipped: 0, total: 0 }),
    chosen_carrier: chosen,
    requirements,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

async function ensureBusiness(client: Db, tenantId: string, businessId: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(businessId)) throw new DomainError('not_found', 404, 'Business not found.');
  const res = await client.query('select id, name, state from businesses where id = $1 and tenant_id = $2 limit 1', [businessId, tenantId]);
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Business not found.');
  return res.rows[0];
}

async function ensureMatch(client: Db, tenantId: string, businessId: string, matchId: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(matchId)) throw new DomainError('not_found', 404, 'Match not found.');
  const res = await client.query(
    `select ${MATCH_COLS} from business_matches where id = $1 and business_id = $2 and tenant_id = $3 limit 1`,
    [matchId, businessId, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Match not found.');
  return res.rows[0];
}

async function audit(
  client: Db,
  tenantId: string,
  userId: string | null,
  action: string,
  businessId: string,
  after: Record<string, unknown>,
  ip?: string | null,
): Promise<void> {
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, $3, 'business', $4, $5, $6)`,
    [tenantId, userId, action, businessId, JSON.stringify(after), ip ?? null],
  );
}

export async function getBusinessMatches(client: Db, tenantId: string, businessId: string): Promise<BusinessMatch[]> {
  const mRes = await client.query(
    `select ${MATCH_COLS} from business_matches where business_id = $1 and tenant_id = $2 order by created_at desc, id desc`,
    [businessId, tenantId],
  );
  if (mRes.rows.length === 0) return [];
  const rRes = await client.query(
    `select match_id, ${REQ_COLS} from business_match_requirements
      where business_id = $1 and tenant_id = $2
      order by sort_order asc, created_at asc, id asc`,
    [businessId, tenantId],
  );
  const byMatch = new Map<string, BusinessMatchRequirement[]>();
  for (const row of rRes.rows) {
    const key = String(row.match_id);
    const list = byMatch.get(key) ?? [];
    list.push(publicRequirement(row));
    byMatch.set(key, list);
  }
  return mRes.rows.map((row) => publicMatch(row, byMatch.get(String(row.id)) ?? []));
}

/** Run the carrier guide match for one business/product and save the answers and result. */
export async function saveBusinessMatch(
  client: Db,
  tenantId: string,
  businessId: string,
  input: BusinessMatchInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessMatch> {
  await ensureBusiness(client, tenantId, businessId);
  let personId: string | null = null;
  let personName = text(input.person_name);
  const rawPerson = text(input.person_id);
  if (rawPerson) {
    if (!UUID_RE.test(rawPerson)) throw new DomainError('not_found', 404, 'Person not found.');
    const pRes = await client.query(
      'select id, name from business_people where id = $1 and business_id = $2 and tenant_id = $3 limit 1',
      [rawPerson, businessId, tenantId],
    );
    if (!pRes.rows[0]) throw new DomainError('not_found', 404, 'Person not found.');
    personId = String(pRes.rows[0].id);
    if (!personName) personName = String(pRes.rows[0].name);
  }
  const answers: QualifyAnswersInput = { ...input.answers, product: input.product };
  const result = await matchForTenant(client, tenantId, answers);
  const id = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into business_matches (id, tenant_id, business_id, person_id, person_name, product, answers, result, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
    [id, tenantId, businessId, personId, personName, input.product, JSON.stringify(answers), JSON.stringify(result), userId, now],
  );
  await audit(client, tenantId, userId, 'business.match_saved', businessId, {
    match_id: id, person_name: personName, product: input.product,
    matches: result.matches.length, declined: result.declined.length, skipped: result.skipped,
  }, ip);
  const saved = await client.query(`select ${MATCH_COLS} from business_matches where id = $1 and tenant_id = $2 limit 1`, [id, tenantId]);
  return publicMatch(saved.rows[0], []);
}

/**
 * Choose one carrier from the match result (or clear the choice with carrierId null).
 * Choosing stores a snapshot and builds the checklist from the carrier's requirements.
 * Re-choosing keeps the status and notes of requirement rows that stay.
 */
export async function chooseBusinessMatchCarrier(
  client: Db,
  tenantId: string,
  businessId: string,
  matchId: string,
  carrierId: string | null,
  userId: string | null,
  ip?: string | null,
): Promise<void> {
  await ensureBusiness(client, tenantId, businessId);
  const match = await ensureMatch(client, tenantId, businessId, matchId);
  const now = new Date().toISOString();

  if (carrierId === null) {
    await client.query(
      `update business_matches
          set chosen_carrier_id = null, chosen_carrier_name = null, chosen_carrier_plan = null,
              chosen_carrier_underwriting = null, chosen_carrier_eapp_url = null, chosen_at = null, updated_at = $2
        where id = $1 and tenant_id = $3`,
      [matchId, now, tenantId],
    );
    await audit(client, tenantId, userId, 'business.match_carrier_cleared', businessId, { match_id: matchId }, ip);
    return;
  }

  const carriers = await listCarriers(client, tenantId);
  const carrier = carriers.find((c) => c.id === carrierId);
  if (!carrier) throw new DomainError('not_found', 404, 'Carrier not found.');
  if (!carrier.products.includes(String(match.product))) {
    throw new DomainError('validation_error', 422, 'This carrier does not offer the product in this match.');
  }

  await client.query(
    `update business_matches
        set chosen_carrier_id = $2, chosen_carrier_name = $3, chosen_carrier_plan = $4,
            chosen_carrier_underwriting = $5, chosen_carrier_eapp_url = $6, chosen_at = $7, updated_at = $7
      where id = $1 and tenant_id = $8`,
    [matchId, carrier.id, carrier.name, carrier.plan, carrier.underwriting, carrier.eapp_url, now, tenantId],
  );

  const wanted = carrier.requirements.filter((r) => (CARRIER_REQUIREMENTS as readonly string[]).includes(r));
  const existing = await client.query(
    `select ${REQ_COLS} from business_match_requirements
      where match_id = $1 and business_id = $2 and tenant_id = $3 order by sort_order asc, created_at asc`,
    [matchId, businessId, tenantId],
  );
  const byKey = new Map<string, Record<string, any>>();
  for (const row of existing.rows) {
    if (row.requirement_key) byKey.set(String(row.requirement_key), row);
  }
  const wantedSet = new Set(wanted);
  for (const row of existing.rows) {
    if (!row.requirement_key) continue;
    if (!wantedSet.has(String(row.requirement_key))) {
      await client.query('delete from business_match_requirements where id = $1 and tenant_id = $2', [row.id, tenantId]);
    }
  }
  for (let i = 0; i < wanted.length; i += 1) {
    const key = wanted[i];
    const cur = byKey.get(key);
    if (cur) {
      await client.query(
        'update business_match_requirements set sort_order = $2 where id = $1 and tenant_id = $3',
        [cur.id, i, tenantId],
      );
    } else {
      await client.query(
        `insert into business_match_requirements (id, tenant_id, business_id, match_id, requirement_key, status, sort_order, created_at, updated_at)
         values ($1, $2, $3, $4, $5, 'pending', $6, $7, $7)`,
        [uuid(), tenantId, businessId, matchId, key, i, now],
      );
    }
  }
  await audit(client, tenantId, userId, 'business.match_carrier_chosen', businessId, {
    match_id: matchId, carrier: carrier.name, plan: carrier.plan, requirements: wanted.length,
  }, ip);
  void match;
}

export async function updateBusinessMatchRequirement(
  client: Db,
  tenantId: string,
  businessId: string,
  matchId: string,
  requirementId: string,
  input: BusinessMatchRequirementUpdateInput,
  userId: string | null,
  ip?: string | null,
): Promise<void> {
  await ensureBusiness(client, tenantId, businessId);
  await ensureMatch(client, tenantId, businessId, matchId);
  if (!UUID_RE.test(requirementId)) throw new DomainError('not_found', 404, 'Checklist item not found.');
  const cur = await client.query(
    `select ${REQ_COLS} from business_match_requirements
      where id = $1 and match_id = $2 and business_id = $3 and tenant_id = $4 limit 1`,
    [requirementId, matchId, businessId, tenantId],
  );
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Checklist item not found.');
  const status = input.status === undefined ? statusOf(cur.rows[0].status) : input.status;
  const notes = input.notes === undefined ? ((cur.rows[0].notes as string | null) ?? null) : text(input.notes);
  await client.query(
    'update business_match_requirements set status = $2, notes = $3, updated_at = $4 where id = $1 and tenant_id = $5',
    [requirementId, status, notes, new Date().toISOString(), tenantId],
  );
  await audit(client, tenantId, userId, 'business.match_requirement_updated', businessId, {
    match_id: matchId, requirement_id: requirementId,
    requirement_key: cur.rows[0].requirement_key ?? null, status,
  }, ip);
}

export async function addBusinessMatchRequirement(
  client: Db,
  tenantId: string,
  businessId: string,
  matchId: string,
  input: BusinessMatchRequirementCreateInput,
  userId: string | null,
  ip?: string | null,
): Promise<void> {
  await ensureBusiness(client, tenantId, businessId);
  await ensureMatch(client, tenantId, businessId, matchId);
  const countRes = await client.query(
    'select count(*) as n from business_match_requirements where match_id = $1 and tenant_id = $2 and requirement_key is null',
    [matchId, tenantId],
  );
  const id = uuid();
  const now = new Date().toISOString();
  await client.query(
    `insert into business_match_requirements (id, tenant_id, business_id, match_id, requirement_key, label, status, sort_order, created_at, updated_at)
     values ($1, $2, $3, $4, null, $5, 'pending', $6, $7, $7)`,
    [id, tenantId, businessId, matchId, input.label.trim(), 100 + Number(countRes.rows[0]?.n ?? 0), now],
  );
  await audit(client, tenantId, userId, 'business.match_requirement_added', businessId, {
    match_id: matchId, requirement_id: id, label: input.label.trim(),
  }, ip);
}

export async function deleteBusinessMatch(
  client: Db,
  tenantId: string,
  businessId: string,
  matchId: string,
  userId: string | null,
  ip?: string | null,
): Promise<void> {
  await ensureBusiness(client, tenantId, businessId);
  const match = await ensureMatch(client, tenantId, businessId, matchId);
  await client.query('delete from business_match_requirements where match_id = $1 and tenant_id = $2', [matchId, tenantId]);
  await client.query('delete from business_matches where id = $1 and business_id = $2 and tenant_id = $3', [matchId, businessId, tenantId]);
  await audit(client, tenantId, userId, 'business.match_deleted', businessId, {
    match_id: matchId, person_name: (match.person_name as string | null) ?? null, product: match.product,
  }, ip);
}

export type { BusinessMatchCarrierInput, BusinessMatchRequirementCreateInput, BusinessMatchRequirementUpdateInput };
