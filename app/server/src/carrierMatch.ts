import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { CarrierInput, QualifyAnswersInput } from './schemas.js';

/**
 * Carrier Match: a small guide of carrier rules plus a deterministic matcher.
 * The agent answers the usual application questions (age, state, tobacco,
 * coverage, build, health and lifestyle) and the matcher lists the carriers
 * that fit and the carriers that do not, with the reason for each.
 *
 * Starter rules come from public carrier summaries and are a STARTING POINT only.
 * Rules change and vary by state, age and plan. The agency edits the rules and
 * must check the current carrier guide before an application. The CRM never
 * promises approval.
 */

export const CONDITION_IDS = [
  // Health
  'high_bp', 'high_cholesterol', 'diabetes', 'heart_disease', 'stroke', 'cancer', 'copd', 'asthma',
  'kidney_disease', 'liver_disease', 'depression', 'arthritis', 'sleep_apnea', 'thyroid', 'blood_clot',
  'aneurysm', 'alzheimers', 'hiv', 'transplant', 'oxygen', 'hospice', 'amputation', 'huntington_als',
  'sickle_cell', 'hospitalized', 'disability',
  // Lifestyle and other
  'dui', 'felony', 'declined',
] as const;
export type ConditionId = (typeof CONDITION_IDS)[number];
const CONDITION_SET = new Set<string>(CONDITION_IDS);

export type Underwriting = 'simplified' | 'guaranteed';
export type CarrierRule = 'review' | 'decline';

/** Lower top coverage for one age range. */
export interface AgeBand {
  min_age: number;
  max_age: number;
  max_coverage: number;
}

/** Top weight in pounds for one height (total inches). */
export interface BuildPoint {
  height_in: number;
  max_weight: number;
}

export interface Carrier {
  id: string;
  name: string;
  plan: string | null;
  underwriting: Underwriting;
  products: string[];
  min_age: number;
  max_age: number;
  min_coverage: number;
  max_coverage: number;
  senior_age: number | null;
  senior_max_coverage: number | null;
  age_bands: AgeBand[];
  build_chart: BuildPoint[];
  source_checked_at: string | null;
  eapp_url: string | null;
  tobacco: 'accepted' | 'declined';
  excluded_states: string[];
  max_bmi: number | null;
  rules: Record<string, CarrierRule>;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export type MatchReasonCode = 'age' | 'state' | 'tobacco' | 'coverage_min' | 'coverage_max' | 'build' | 'condition' | 'product';

export interface MatchReason {
  code: MatchReasonCode;
  condition?: string;
  state?: string;
  min?: number;
  max?: number;
  value?: number;
  /** For build watch-outs: 'lb' means value/max are pounds; 'bmi' (default) means BMI. */
  unit?: 'bmi' | 'lb';
}

export interface CarrierMatch {
  carrier_id: string;
  name: string;
  plan: string | null;
  underwriting: Underwriting;
  fit: 'strong' | 'possible';
  watch_outs: MatchReason[];
  notes: string | null;
  eapp_url: string | null;
  source_checked_at: string | null;
}

export interface CarrierDecline {
  carrier_id: string;
  name: string;
  plan: string | null;
  underwriting: Underwriting;
  reasons: MatchReason[];
}

export interface MatchResult {
  matches: CarrierMatch[];
  declined: CarrierDecline[];
  skipped: number;
  total: number;
}

type StarterCarrier = Omit<Carrier, 'id' | 'created_at' | 'updated_at' | 'age_bands' | 'build_chart' | 'source_checked_at' | 'eapp_url'> & {
  age_bands?: AgeBand[];
  build_chart?: BuildPoint[];
  source_checked_at?: string | null;
  eapp_url?: string | null;
};

const DECLINE = 'decline' as const;
const REVIEW = 'review' as const;

// Starter rules: public summaries of common final expense carriers, kept simple.
// Edit them in the carrier guide to match your contracts and current guides.
export const STARTER_CARRIERS: StarterCarrier[] = [
  {
    name: 'Mutual of Omaha',
    plan: 'Living Promise (Level Benefit)',
    underwriting: 'simplified',
    products: ['final_expense'],
    min_age: 45, max_age: 85, min_coverage: 2000, max_coverage: 50000,
    senior_age: null, senior_max_coverage: null,
    tobacco: 'accepted', excluded_states: [], max_bmi: 45,
    rules: {
      hospice: DECLINE, oxygen: DECLINE, transplant: DECLINE, hiv: DECLINE, alzheimers: DECLINE,
      huntington_als: DECLINE, sickle_cell: DECLINE, kidney_disease: DECLINE, amputation: DECLINE,
      liver_disease: REVIEW, cancer: REVIEW, heart_disease: REVIEW, stroke: REVIEW, copd: REVIEW,
      diabetes: REVIEW, blood_clot: REVIEW, aneurysm: REVIEW, hospitalized: REVIEW, disability: REVIEW,
      dui: REVIEW, felony: REVIEW, declined: REVIEW,
    },
    notes: 'Starter rule. Health questions apply; a graded benefit plan exists for some answers. Confirm issue ages, coverage limits, state availability and build chart in the current guide.',
  },
  {
    name: 'Foresters Financial',
    plan: 'PlanRight Whole Life',
    underwriting: 'simplified',
    products: ['final_expense'],
    min_age: 50, max_age: 85, min_coverage: 5000, max_coverage: 35000,
    senior_age: null, senior_max_coverage: null,
    tobacco: 'accepted', excluded_states: [], max_bmi: 45,
    rules: {
      hospice: DECLINE, oxygen: DECLINE, transplant: DECLINE, hiv: DECLINE, alzheimers: DECLINE,
      huntington_als: DECLINE, sickle_cell: DECLINE, kidney_disease: DECLINE, amputation: DECLINE,
      liver_disease: REVIEW, cancer: REVIEW, heart_disease: REVIEW, stroke: REVIEW, copd: REVIEW,
      diabetes: REVIEW, blood_clot: REVIEW, aneurysm: REVIEW, hospitalized: REVIEW, disability: REVIEW,
      dui: REVIEW, felony: REVIEW, declined: REVIEW,
    },
    notes: 'Starter rule. Answers place the client in Preferred, Standard or Basic. Coverage limits are lower at older ages and on some plans. Confirm in the current guide.',
  },
  {
    name: 'Transamerica',
    plan: 'Final Expense Immediate Solution',
    underwriting: 'simplified',
    products: ['final_expense'],
    min_age: 18, max_age: 85, min_coverage: 1000, max_coverage: 50000,
    senior_age: null, senior_max_coverage: null,
    age_bands: [
      { min_age: 66, max_age: 75, max_coverage: 30000 },
      { min_age: 76, max_age: 85, max_coverage: 25000 },
    ],
    tobacco: 'accepted', excluded_states: [], max_bmi: 47,
    rules: {
      hospice: DECLINE, oxygen: DECLINE, transplant: DECLINE, hiv: DECLINE, alzheimers: DECLINE,
      huntington_als: DECLINE, sickle_cell: DECLINE, amputation: DECLINE,
      kidney_disease: REVIEW, liver_disease: REVIEW, cancer: REVIEW, heart_disease: REVIEW, stroke: REVIEW,
      copd: REVIEW, diabetes: REVIEW, blood_clot: REVIEW, aneurysm: REVIEW, hospitalized: REVIEW,
      disability: REVIEW, dui: REVIEW, felony: REVIEW, declined: REVIEW,
    },
    notes: 'Starter rule. Published limits drop by age band (about $30,000 at ages 66-75 and $25,000 at 76-85). Recent cancer, dementia and some other answers can decline or move the case to a graded plan. Confirm in the current guide.',
  },
  {
    name: 'Royal Neighbors of America',
    plan: 'Simplified Issue Whole Life',
    underwriting: 'simplified',
    products: ['final_expense'],
    min_age: 50, max_age: 85, min_coverage: 5000, max_coverage: 25000,
    senior_age: null, senior_max_coverage: null,
    tobacco: 'accepted', excluded_states: [], max_bmi: 45,
    rules: {
      hospice: DECLINE, oxygen: DECLINE, transplant: DECLINE, hiv: DECLINE, alzheimers: DECLINE,
      huntington_als: DECLINE, sickle_cell: DECLINE, kidney_disease: DECLINE, liver_disease: DECLINE,
      amputation: DECLINE, cancer: REVIEW, heart_disease: REVIEW, stroke: REVIEW, copd: REVIEW,
      diabetes: REVIEW, blood_clot: REVIEW, aneurysm: REVIEW, hospitalized: REVIEW, disability: REVIEW,
      dui: REVIEW, felony: REVIEW, declined: REVIEW,
    },
    notes: 'Starter rule. No substandard class. A graded death benefit plan is available with lower limits. Confirm in the current guide.',
  },
  {
    name: 'Gerber Life',
    plan: 'Guaranteed Life Insurance',
    underwriting: 'guaranteed',
    products: ['final_expense'],
    min_age: 50, max_age: 80, min_coverage: 5000, max_coverage: 25000,
    senior_age: null, senior_max_coverage: null,
    tobacco: 'accepted', excluded_states: [], max_bmi: null,
    rules: {},
    notes: 'Starter rule. Guaranteed acceptance with no health questions. Two-year graded benefit. New York issue ages 50-75 and South Dakota maximum is $15,000. Confirm in the current guide.',
  },
  {
    name: 'Corebridge Financial (AIG)',
    plan: 'Guaranteed Issue Whole Life',
    underwriting: 'guaranteed',
    products: ['final_expense'],
    min_age: 50, max_age: 85, min_coverage: 5000, max_coverage: 25000,
    senior_age: null, senior_max_coverage: null,
    tobacco: 'accepted', excluded_states: [], max_bmi: null,
    rules: {},
    notes: 'Starter rule. Guaranteed acceptance with no health questions. Two-year graded benefit. Total coverage under these policies is limited per person. Confirm in the current guide.',
  },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = () => crypto.randomUUID();
const CARRIER_COLS = `id, name, plan, underwriting, products, min_age, max_age, min_coverage, max_coverage,
  senior_age, senior_max_coverage, age_bands, build_chart, source_checked_at, eapp_url,
  tobacco, excluded_states, max_bmi, rules, notes, created_at, updated_at`;

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string') return Array.isArray(raw) ? raw.map(String) : [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function parseRules(raw: unknown): Record<string, CarrierRule> {
  if (typeof raw !== 'string') return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object') return {};
    const out: Record<string, CarrierRule> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (CONDITION_SET.has(k) && (val === 'review' || val === 'decline')) out[k] = val;
    }
    return out;
  } catch {
    return {};
  }
}

function parseAgeBands(raw: unknown): AgeBand[] {
  if (typeof raw !== 'string') return [];
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const out: AgeBand[] = [];
    for (const item of v) {
      if (!item || typeof item !== 'object') continue;
      const min = Number((item as Record<string, unknown>).min_age);
      const max = Number((item as Record<string, unknown>).max_age);
      const cov = Number((item as Record<string, unknown>).max_coverage);
      if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(cov)) continue;
      if (min < 0 || max > 120 || max < min || cov < 0) continue;
      out.push({ min_age: Math.round(min), max_age: Math.round(max), max_coverage: Math.round(cov) });
    }
    return out.sort((a, b) => a.min_age - b.min_age || a.max_age - b.max_age);
  } catch {
    return [];
  }
}

function parseBuildChart(raw: unknown): BuildPoint[] {
  if (typeof raw !== 'string') return [];
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const byHeight = new Map<number, number>();
    for (const item of v) {
      if (!item || typeof item !== 'object') continue;
      const h = Number((item as Record<string, unknown>).height_in);
      const w = Number((item as Record<string, unknown>).max_weight);
      if (!Number.isFinite(h) || !Number.isFinite(w)) continue;
      if (h < 36 || h > 96 || w < 50 || w > 1000) continue;
      byHeight.set(Math.round(h), Math.round(w));
    }
    return Array.from(byHeight.entries())
      .map(([height_in, max_weight]) => ({ height_in, max_weight }))
      .sort((a, b) => a.height_in - b.height_in);
  } catch {
    return [];
  }
}

function cleanEappUrl(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  if (!v || v.length > 500) return null;
  return /^https?:\/\//i.test(v) ? v : null;
}

function publicCarrier(row: Record<string, any>): Carrier {
  return {
    id: String(row.id),
    name: String(row.name),
    plan: (row.plan as string | null) ?? null,
    underwriting: row.underwriting === 'guaranteed' ? 'guaranteed' : 'simplified',
    products: parseJsonArray(row.products),
    min_age: Number(row.min_age),
    max_age: Number(row.max_age),
    min_coverage: Number(row.min_coverage),
    max_coverage: Number(row.max_coverage),
    senior_age: row.senior_age == null ? null : Number(row.senior_age),
    senior_max_coverage: row.senior_max_coverage == null ? null : Number(row.senior_max_coverage),
    age_bands: parseAgeBands(row.age_bands),
    build_chart: parseBuildChart(row.build_chart),
    source_checked_at: typeof row.source_checked_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.source_checked_at)
      ? row.source_checked_at
      : null,
    eapp_url: cleanEappUrl(row.eapp_url as string | null),
    tobacco: row.tobacco === 'declined' ? 'declined' : 'accepted',
    excluded_states: parseJsonArray(row.excluded_states).map((s) => s.toUpperCase()),
    max_bmi: row.max_bmi == null ? null : Number(row.max_bmi),
    rules: parseRules(row.rules),
    notes: (row.notes as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function cleanRules(rules: Record<string, CarrierRule> | undefined): Record<string, CarrierRule> {
  const out: Record<string, CarrierRule> = {};
  for (const [k, v] of Object.entries(rules ?? {})) {
    if (CONDITION_SET.has(k) && (v === 'review' || v === 'decline')) out[k] = v;
  }
  return out;
}

function cleanCarrierInput(input: CarrierInput) {
  if (input.max_age < input.min_age) throw new DomainError('validation_error', 422, 'Maximum age must be at least the minimum age.');
  if (input.max_coverage > 0 && input.max_coverage < input.min_coverage) {
    throw new DomainError('validation_error', 422, 'Maximum coverage must be at least the minimum coverage.');
  }
  const seniorAge = input.senior_age ?? null;
  const seniorMax = input.senior_max_coverage ?? null;
  const ageBands: AgeBand[] = [];
  for (const b of input.age_bands ?? []) {
    if (b.max_age < b.min_age) throw new DomainError('validation_error', 422, 'An age band ends before it starts.');
    ageBands.push({ min_age: b.min_age, max_age: b.max_age, max_coverage: b.max_coverage });
  }
  ageBands.sort((a, b) => a.min_age - b.min_age || a.max_age - b.max_age);
  const buildByHeight = new Map<number, number>();
  for (const p of input.build_chart ?? []) buildByHeight.set(p.height_in, p.max_weight);
  const buildChart: BuildPoint[] = Array.from(buildByHeight.entries())
    .map(([height_in, max_weight]) => ({ height_in, max_weight }))
    .sort((a, b) => a.height_in - b.height_in);
  const eappUrl = input.eapp_url ? input.eapp_url.trim() : null;
  if (eappUrl && !/^https?:\/\//i.test(eappUrl)) throw new DomainError('validation_error', 422, 'e-App link must start with http:// or https://.');
  return {
    name: input.name.trim(),
    plan: (input.plan ?? '')?.trim() || null,
    underwriting: input.underwriting,
    products: JSON.stringify(Array.from(new Set(input.products))),
    min_age: input.min_age,
    max_age: input.max_age,
    min_coverage: input.min_coverage,
    max_coverage: input.max_coverage,
    senior_age: seniorAge,
    senior_max_coverage: seniorAge != null ? seniorMax : null,
    age_bands: JSON.stringify(ageBands),
    build_chart: JSON.stringify(buildChart),
    source_checked_at: input.source_checked_at ?? null,
    eapp_url: eappUrl,
    tobacco: input.tobacco,
    excluded_states: JSON.stringify(Array.from(new Set(input.excluded_states.map((s) => s.toUpperCase())))),
    max_bmi: input.max_bmi ?? null,
    // A guaranteed issue carrier has no health questions.
    rules: JSON.stringify(input.underwriting === 'guaranteed' ? {} : cleanRules(input.rules)),
    notes: (input.notes ?? '')?.trim() || null,
  };
}

/** Add the starter carriers when a tenant has no carriers yet. */
export async function ensureStarterCarriers(client: Db, tenantId: string): Promise<number> {
  const count = await client.query('select count(*) as n from carriers where tenant_id = $1', [tenantId]);
  if (Number(count.rows[0]?.n ?? 0) > 0) return 0;
  const now = new Date().toISOString();
  for (const c of STARTER_CARRIERS) {
    await client.query(
      `insert into carriers (id, tenant_id, name, plan, underwriting, products, min_age, max_age, min_coverage, max_coverage,
                             senior_age, senior_max_coverage, age_bands, build_chart, source_checked_at, eapp_url,
                             tobacco, excluded_states, max_bmi, rules, notes, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $22)`,
      [
        crypto.randomUUID(), tenantId, c.name, c.plan, c.underwriting, JSON.stringify(c.products), c.min_age, c.max_age,
        c.min_coverage, c.max_coverage, c.senior_age, c.senior_max_coverage,
        JSON.stringify(c.age_bands ?? []), JSON.stringify(c.build_chart ?? []),
        c.source_checked_at ?? null, c.eapp_url ?? null, c.tobacco,
        JSON.stringify(c.excluded_states), c.max_bmi, JSON.stringify(c.rules), c.notes, now,
      ],
    );
  }
  return STARTER_CARRIERS.length;
}

export async function listCarriers(client: Db, tenantId: string): Promise<Carrier[]> {
  await ensureStarterCarriers(client, tenantId);
  const res = await client.query(
    `select ${CARRIER_COLS} from carriers where tenant_id = $1 order by created_at asc, name asc`,
    [tenantId],
  );
  return res.rows.map(publicCarrier);
}

export async function createCarrier(
  client: Db,
  tenantId: string,
  input: CarrierInput,
  userId: string | null,
  ip?: string | null,
): Promise<Carrier> {
  const c = cleanCarrierInput(input);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await client.query(
    `insert into carriers (id, tenant_id, name, plan, underwriting, products, min_age, max_age, min_coverage, max_coverage,
                           senior_age, senior_max_coverage, age_bands, build_chart, source_checked_at, eapp_url,
                           tobacco, excluded_states, max_bmi, rules, notes, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $22)`,
    [
      id, tenantId, c.name, c.plan, c.underwriting, c.products, c.min_age, c.max_age, c.min_coverage, c.max_coverage,
      c.senior_age, c.senior_max_coverage, c.age_bands, c.build_chart, c.source_checked_at, c.eapp_url,
      c.tobacco, c.excluded_states, c.max_bmi, c.rules, c.notes, now,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'carrier.added', 'carrier', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ name: c.name, plan: c.plan }), ip ?? null],
  );
  const res = await client.query(`select ${CARRIER_COLS} from carriers where id = $1 and tenant_id = $2 limit 1`, [id, tenantId]);
  return publicCarrier(res.rows[0]);
}

export async function updateCarrier(
  client: Db,
  tenantId: string,
  id: string,
  input: CarrierInput,
  userId: string | null,
  ip?: string | null,
): Promise<Carrier> {
  if (!UUID_RE.test(id)) throw new DomainError('not_found', 404, 'Carrier not found.');
  const cur = await client.query('select id, name from carriers where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Carrier not found.');
  const c = cleanCarrierInput(input);
  await client.query(
    `update carriers
        set name = $2, plan = $3, underwriting = $4, products = $5, min_age = $6, max_age = $7,
            min_coverage = $8, max_coverage = $9, senior_age = $10, senior_max_coverage = $11,
            age_bands = $12, build_chart = $13, source_checked_at = $14, eapp_url = $15,
            tobacco = $16, excluded_states = $17, max_bmi = $18, rules = $19, notes = $20, updated_at = $21
      where id = $1 and tenant_id = $22`,
    [
      id, c.name, c.plan, c.underwriting, c.products, c.min_age, c.max_age, c.min_coverage, c.max_coverage,
      c.senior_age, c.senior_max_coverage, c.age_bands, c.build_chart, c.source_checked_at, c.eapp_url,
      c.tobacco, c.excluded_states, c.max_bmi, c.rules, c.notes,
      new Date().toISOString(), tenantId,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'carrier.updated', 'carrier', $3, $4, $5, $6)`,
    [tenantId, userId, id, JSON.stringify({ name: cur.rows[0].name }), JSON.stringify({ name: c.name, plan: c.plan }), ip ?? null],
  );
  const res = await client.query(`select ${CARRIER_COLS} from carriers where id = $1 and tenant_id = $2 limit 1`, [id, tenantId]);
  return publicCarrier(res.rows[0]);
}

export async function deleteCarrier(
  client: Db,
  tenantId: string,
  id: string,
  userId: string | null,
  ip?: string | null,
): Promise<{ ok: true }> {
  if (!UUID_RE.test(id)) throw new DomainError('not_found', 404, 'Carrier not found.');
  const cur = await client.query('select id, name from carriers where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Carrier not found.');
  await client.query('delete from carriers where id = $1 and tenant_id = $2', [id, tenantId]);
  // Keep the chosen-carrier snapshot on leads, but drop the link to the removed guide entry.
  await client.query('update leads set chosen_carrier_id = null where tenant_id = $1 and chosen_carrier_id = $2', [tenantId, id]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'carrier.deleted', 'carrier', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ name: cur.rows[0].name }), ip ?? null],
  );
  return { ok: true };
}

export function bmiFor(heightFt: number, heightIn: number, weightLb: number): number | null {
  const inches = heightFt * 12 + heightIn;
  if (inches <= 0 || weightLb <= 0) return null;
  return Math.round((703 * weightLb / (inches * inches)) * 10) / 10;
}

/**
 * Match one client's answers against the carrier rules.
 * - Carriers that do not offer the chosen product are counted in `skipped`.
 * - Carriers with a blocking answer (age, state, tobacco, coverage, a decline condition) go to `declined`.
 * - The rest go to `matches`. A "review" condition or a build over the carrier limit adds a watch-out and
 *   lowers the fit from strong to possible. Guaranteed issue carriers have no health questions.
 */
export function matchCarriers(carriers: Carrier[], answers: QualifyAnswersInput): MatchResult {
  const selected = Array.from(new Set(answers.conditions ?? [])).filter((c) => CONDITION_SET.has(c));
  const bmi = answers.height_ft != null && answers.weight != null
    ? bmiFor(answers.height_ft, answers.height_in ?? 0, answers.weight)
    : null;

  const ranked: { match: CarrierMatch; score: number; guaranteed: boolean }[] = [];
  const declined: CarrierDecline[] = [];
  let skipped = 0;

  for (const c of carriers) {
    if (answers.product && !c.products.includes(answers.product)) {
      skipped += 1;
      continue;
    }
    const reasons: MatchReason[] = [];
    const watch: MatchReason[] = [];

    if (answers.age < c.min_age || answers.age > c.max_age) {
      reasons.push({ code: 'age', min: c.min_age, max: c.max_age });
    }
    const state = answers.state?.trim().toUpperCase() ?? '';
    if (state && c.excluded_states.includes(state)) {
      reasons.push({ code: 'state', state });
    }
    if (answers.tobacco === 'yes' && c.tobacco === 'declined') {
      reasons.push({ code: 'tobacco' });
    }
    if (answers.coverage != null && answers.coverage > 0) {
      if (c.min_coverage > 0 && answers.coverage < c.min_coverage) {
        reasons.push({ code: 'coverage_min', min: c.min_coverage });
      }
      let maxCoverage = c.max_coverage;
      if (c.senior_age != null && c.senior_max_coverage != null && answers.age >= c.senior_age) {
        maxCoverage = maxCoverage > 0 ? Math.min(maxCoverage, c.senior_max_coverage) : c.senior_max_coverage;
      }
      // Age-band limits: every band that covers this age can lower the top coverage.
      for (const band of c.age_bands ?? []) {
        if (answers.age >= band.min_age && answers.age <= band.max_age && band.max_coverage > 0) {
          maxCoverage = maxCoverage > 0 ? Math.min(maxCoverage, band.max_coverage) : band.max_coverage;
        }
      }
      if (maxCoverage > 0 && answers.coverage > maxCoverage) {
        reasons.push({ code: 'coverage_max', max: maxCoverage });
      }
    }

    const guaranteed = c.underwriting === 'guaranteed';
    if (!guaranteed) {
      // Height and weight chart: when the height is listed, the top weight replaces the BMI limit.
      let chartChecked = false;
      if (answers.height_ft != null && answers.weight != null && (c.build_chart ?? []).length > 0) {
        const totalIn = answers.height_ft * 12 + (answers.height_in ?? 0);
        const point = c.build_chart.find((p) => p.height_in === totalIn);
        if (point) {
          chartChecked = true;
          if (answers.weight > point.max_weight) {
            watch.push({ code: 'build', value: answers.weight, max: point.max_weight, unit: 'lb' });
          }
        }
      }
      if (!chartChecked && bmi != null && c.max_bmi != null && bmi > c.max_bmi) {
        watch.push({ code: 'build', value: bmi, max: c.max_bmi });
      }
      for (const cond of selected) {
        const rule = c.rules[cond];
        if (rule === 'decline') reasons.push({ code: 'condition', condition: cond });
        else if (rule === 'review') watch.push({ code: 'condition', condition: cond });
      }
    }

    if (reasons.length > 0) {
      declined.push({
        carrier_id: c.id, name: c.name, plan: c.plan, underwriting: c.underwriting, reasons,
      });
      continue;
    }
    const score = guaranteed ? 75 : Math.max(50, 100 - watch.length * 8);
    ranked.push({
      match: {
        carrier_id: c.id,
        name: c.name,
        plan: c.plan,
        underwriting: c.underwriting,
        fit: watch.length > 0 ? 'possible' : 'strong',
        watch_outs: watch,
        notes: c.notes,
        eapp_url: c.eapp_url,
        source_checked_at: c.source_checked_at,
      },
      score,
      guaranteed,
    });
  }

  ranked.sort((a, b) => b.score - a.score || Number(a.guaranteed) - Number(b.guaranteed) || a.match.name.localeCompare(b.match.name));
  declined.sort((a, b) => a.name.localeCompare(b.name));

  return {
    matches: ranked.map((r) => r.match),
    declined,
    skipped,
    total: carriers.length,
  };
}

export async function matchForTenant(client: Db, tenantId: string, answers: QualifyAnswersInput): Promise<MatchResult> {
  const carriers = await listCarriers(client, tenantId);
  return matchCarriers(carriers, answers);
}

export interface SavedQualification {
  answers: QualifyAnswersInput;
  result: MatchResult;
  saved_at: string;
}

export async function getQualification(client: Db, tenantId: string, leadId: string): Promise<SavedQualification | null> {
  const res = await client.query(
    'select answers, result, updated_at from lead_qualifications where tenant_id = $1 and lead_id = $2 limit 1',
    [tenantId, leadId],
  );
  const row = res.rows[0];
  if (!row) return null;
  try {
    return {
      answers: JSON.parse(String(row.answers)) as QualifyAnswersInput,
      result: JSON.parse(String(row.result)) as MatchResult,
      saved_at: String(row.updated_at),
    };
  } catch {
    return null;
  }
}

export async function saveQualification(
  client: Db,
  tenantId: string,
  leadId: string,
  answers: QualifyAnswersInput,
  result: MatchResult,
  userId: string | null,
  ip?: string | null,
): Promise<SavedQualification> {
  if (!UUID_RE.test(leadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const lead = await client.query(
    'select id from leads where id = $1 and tenant_id = $2 and deleted_at is null limit 1',
    [leadId, tenantId],
  );
  if (!lead.rows[0]) throw new DomainError('not_found', 404, 'Lead not found.');
  const now = new Date().toISOString();
  const existing = await client.query(
    'select id from lead_qualifications where tenant_id = $1 and lead_id = $2 limit 1',
    [tenantId, leadId],
  );
  if (existing.rows[0]) {
    await client.query(
      `update lead_qualifications set answers = $2, result = $3, updated_at = $4 where id = $1 and tenant_id = $5`,
      [existing.rows[0].id, JSON.stringify(answers), JSON.stringify(result), now, tenantId],
    );
  } else {
    await client.query(
      `insert into lead_qualifications (id, tenant_id, lead_id, answers, result, created_by, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [crypto.randomUUID(), tenantId, leadId, JSON.stringify(answers), JSON.stringify(result), userId, now],
    );
  }
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.qualification_saved', 'lead', $3, $4, $5)`,
    [
      tenantId, userId, leadId,
      JSON.stringify({ matches: result.matches.length, declined: result.declined.length, top: result.matches[0]?.name ?? null }),
      ip ?? null,
    ],
  );
  return { answers, result, saved_at: now };
}

export interface ChosenCarrier {
  id: string | null;
  name: string;
  plan: string | null;
  underwriting: Underwriting | null;
  eapp_url: string | null;
  chosen_at: string;
}

/**
 * Choose one carrier for a lead (a snapshot of the carrier at choice time), or clear the choice.
 * The snapshot stays on the lead if the guide entry is deleted later.
 */
export async function setChosenCarrier(
  client: Db,
  tenantId: string,
  leadId: string,
  carrierId: string | null,
  userId: string | null,
  ip?: string | null,
): Promise<{ chosen_carrier: ChosenCarrier | null }> {
  if (!UUID_RE.test(leadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const leadRes = await client.query(
    'select id, person_id, chosen_carrier_id, chosen_carrier_name, chosen_carrier_plan, chosen_carrier_underwriting, chosen_carrier_eapp_url, chosen_carrier_at from leads where id = $1 and tenant_id = $2 and deleted_at is null limit 1',
    [leadId, tenantId],
  );
  const lead = leadRes.rows[0];
  if (!lead) throw new DomainError('not_found', 404, 'Lead not found.');
  const before = lead.chosen_carrier_name
    ? { carrier_id: lead.chosen_carrier_id ?? null, name: String(lead.chosen_carrier_name), plan: (lead.chosen_carrier_plan as string | null) ?? null }
    : null;
  const now = new Date().toISOString();

  if (carrierId === null) {
    await client.query(
      `update leads
          set chosen_carrier_id = null, chosen_carrier_name = null, chosen_carrier_plan = null,
              chosen_carrier_underwriting = null, chosen_carrier_eapp_url = null, chosen_carrier_at = null,
              chosen_carrier_by = null, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        where id = $1 and tenant_id = $2`,
      [leadId, tenantId],
    );
    if (before) {
      await client.query(
        `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, actor_user_id)
         values ($1, $2, $3, $4, 'system', $5, $6, $7)`,
        [uuid(), tenantId, leadId, lead.person_id, `Chosen carrier cleared: ${before.name}`, JSON.stringify({ carrier_id: before.carrier_id }), userId],
      );
    }
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
       values ($1, 'user', $2, 'lead.carrier_cleared', 'lead', $3, $4, $5, $6)`,
      [tenantId, userId, leadId, before ? JSON.stringify(before) : null, JSON.stringify({ chosen_carrier: null }), ip ?? null],
    );
    return { chosen_carrier: null };
  }

  if (!UUID_RE.test(carrierId)) throw new DomainError('carrier_not_found', 404, 'Carrier not found.');
  const carrierRes = await client.query(
    `select ${CARRIER_COLS} from carriers where id = $1 and tenant_id = $2 limit 1`,
    [carrierId, tenantId],
  );
  if (!carrierRes.rows[0]) throw new DomainError('carrier_not_found', 404, 'Carrier not found.');
  const carrier = publicCarrier(carrierRes.rows[0]);
  await client.query(
    `update leads
        set chosen_carrier_id = $2, chosen_carrier_name = $3, chosen_carrier_plan = $4,
            chosen_carrier_underwriting = $5, chosen_carrier_eapp_url = $6, chosen_carrier_at = $7,
            chosen_carrier_by = $8, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      where id = $1 and tenant_id = $9`,
    [leadId, carrier.id, carrier.name, carrier.plan, carrier.underwriting, carrier.eapp_url, now, userId, tenantId],
  );
  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, actor_user_id)
     values ($1, $2, $3, $4, 'system', $5, $6, $7)`,
    [
      uuid(), tenantId, leadId, lead.person_id,
      `Chosen carrier: ${carrier.name}${carrier.plan ? ` — ${carrier.plan}` : ''}`,
      JSON.stringify({ carrier_id: carrier.id, name: carrier.name, plan: carrier.plan }),
      userId,
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'lead.carrier_chosen', 'lead', $3, $4, $5, $6)`,
    [tenantId, userId, leadId, before ? JSON.stringify(before) : null, JSON.stringify({ carrier_id: carrier.id, name: carrier.name, plan: carrier.plan }), ip ?? null],
  );
  return {
    chosen_carrier: {
      id: carrier.id,
      name: carrier.name,
      plan: carrier.plan,
      underwriting: carrier.underwriting,
      eapp_url: carrier.eapp_url,
      chosen_at: now,
    },
  };
}
