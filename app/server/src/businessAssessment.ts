import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { AssessmentInput, AssessmentQuestionKey } from './schemas.js';

/**
 * Business Protection step 3: the 12-question Business Dependency Assessment.
 * The server scores the answers (0–100), builds the estimates from entered numbers and
 * recommends strategies. Every output is an estimate. The CRM never invents a value.
 */

export interface AssessmentBreakdownItem {
  key: AssessmentQuestionKey;
  value: string;
  points: number;
  max: number;
}

export interface AssessmentEstimate {
  id: 'key_person' | 'buy_sell' | 'loan' | 'lost_profit' | 'exec_bonus' | 'split_dollar';
  amount: number | null;
  inputs: Record<string, number | null>;
  methods?: Record<string, number | null>;
  missing: string[];
}

export interface AssessmentRecommendation {
  key: string;
  priority: 'high' | 'medium' | 'low';
  reasons: string[];
  products: string[];
}

export interface AssessmentResult {
  score: number;
  band: 'critical' | 'exposed' | 'developing' | 'strong';
  breakdown: AssessmentBreakdownItem[];
  estimates: AssessmentEstimate[];
  recommendations: AssessmentRecommendation[];
}

export interface BusinessAssessment {
  id: string;
  business_id: string;
  answers: AssessmentInput;
  results: AssessmentResult;
  readiness_score: number;
  readiness_band: string;
  source: string;
  created_at: string;
  updated_at: string;
}

/** Weight per question (adds up to 100) and the points level (0 to 1) of each answer. */
export const ASSESSMENT_RULES: Record<AssessmentQuestionKey, { weight: number; levels: Record<string, number> }> = {
  owner_dependence: { weight: 10, levels: { high: 0, some: 0.5, low: 1 } },
  key_person_impact: { weight: 10, levels: { critical: 0, moderate: 0.5, minimal: 1 } },
  absence_runway: { weight: 8, levels: { under_1m: 0, '1_3m': 0.5, over_3m: 1 } },
  buy_sell_status: { weight: 12, levels: { none: 0, informal: 0.33, review: 0.67, funded: 1 } },
  reserve_funding: { weight: 8, levels: { none: 0, some: 0.5, full: 1 } },
  key_person_coverage: { weight: 10, levels: { none: 0, unsure: 0, partial: 0.5, adequate: 1 } },
  debt_coverage: { weight: 8, levels: { none: 0, some: 0.5, full: 1 } },
  customer_concentration: { weight: 8, levels: { over_50: 0, '25_50': 0.5, under_25: 1 } },
  owner_age_band: { weight: 6, levels: { '65_plus': 0, '55_64': 0.5, under_55: 1 } },
  tenure: { weight: 5, levels: { under_3: 0, '3_10': 0.5, over_10: 1 } },
  advisors: { weight: 5, levels: { none: 0, one: 0.5, both: 1 } },
  succession: { weight: 10, levels: { none: 0, informal: 0.5, written: 1 } },
};

export const ASSESSMENT_QUESTION_KEYS = Object.keys(ASSESSMENT_RULES) as AssessmentQuestionKey[];

const QUESTION_OPTIONS: Record<AssessmentQuestionKey, readonly string[]> = {
  owner_dependence: ['high', 'some', 'low'],
  key_person_impact: ['critical', 'moderate', 'minimal'],
  absence_runway: ['under_1m', '1_3m', 'over_3m'],
  buy_sell_status: ['none', 'informal', 'review', 'funded'],
  reserve_funding: ['none', 'some', 'full'],
  key_person_coverage: ['none', 'unsure', 'partial', 'adequate'],
  debt_coverage: ['none', 'some', 'full'],
  customer_concentration: ['over_50', '25_50', 'under_25'],
  owner_age_band: ['65_plus', '55_64', 'under_55'],
  tenure: ['under_3', '3_10', 'over_10'],
  advisors: ['none', 'one', 'both'],
  succession: ['none', 'informal', 'written'],
};

export interface AssessmentBusinessFacts {
  annual_revenue: number | null;
  net_profit: number | null;
  total_debt: number | null;
  business_value: number | null;
  existing_business_coverage: number;
}

function round(n: number): number {
  return Math.round(n);
}

export function bandOf(score: number): AssessmentResult['band'] {
  if (score >= 80) return 'strong';
  if (score >= 60) return 'developing';
  if (score >= 40) return 'exposed';
  return 'critical';
}

export function scoreAssessment(answers: AssessmentInput): { score: number; band: AssessmentResult['band']; breakdown: AssessmentBreakdownItem[] } {
  const breakdown: AssessmentBreakdownItem[] = [];
  let total = 0;
  for (const key of ASSESSMENT_QUESTION_KEYS) {
    const rule = ASSESSMENT_RULES[key];
    const value = String(answers[key]);
    const level = rule.levels[value];
    if (level === undefined) throw new DomainError('validation_error', 422, `Bad answer for ${key}.`);
    const points = round(rule.weight * level);
    total += points;
    breakdown.push({ key, value, points, max: rule.weight });
  }
  const score = Math.max(0, Math.min(100, total));
  return { score, band: bandOf(score), breakdown };
}

export function buildEstimates(facts: AssessmentBusinessFacts, answers: AssessmentInput): AssessmentEstimate[] {
  const out: AssessmentEstimate[] = [];

  // 1. Key person value: average of the revenue method (x3) and the salary method (x5) when both exist.
  {
    const revenue = facts.annual_revenue;
    const pct = answers.key_person_revenue_pct ?? null;
    const salary = answers.key_person_salary ?? null;
    const revenueMethod = revenue != null && pct != null ? round(revenue * (pct / 100) * 3) : null;
    const salaryMethod = salary != null ? round(salary * 5) : null;
    const amount = revenueMethod != null && salaryMethod != null
      ? round((revenueMethod + salaryMethod) / 2)
      : (revenueMethod ?? salaryMethod ?? null);
    const missing: string[] = [];
    if (revenue == null) missing.push('annual_revenue');
    if (pct == null) missing.push('key_person_revenue_pct');
    if (salary == null) missing.push('key_person_salary');
    out.push({
      id: 'key_person',
      amount,
      inputs: { annual_revenue: revenue, key_person_revenue_pct: pct, key_person_salary: salary },
      methods: { revenue_method: revenueMethod, salary_method: salaryMethod },
      missing,
    });
  }

  // 2. Buy-sell funding gap: business value x owner share minus funds already set aside.
  {
    const value = facts.business_value;
    const share = answers.main_owner_share_pct ?? null;
    const funding = answers.buy_sell_funding ?? 0;
    const amount = value != null && share != null ? Math.max(0, round(value * (share / 100) - funding)) : null;
    const missing: string[] = [];
    if (value == null) missing.push('business_value');
    if (share == null) missing.push('main_owner_share_pct');
    out.push({
      id: 'buy_sell',
      amount,
      inputs: { business_value: value, main_owner_share_pct: share, buy_sell_funding: funding },
      missing,
    });
  }

  // 3. Business loan and debt cover: total debt minus business-owned coverage on file.
  {
    const debt = facts.total_debt;
    const coverage = facts.existing_business_coverage;
    const amount = debt != null ? Math.max(0, round(debt - coverage)) : null;
    out.push({
      id: 'loan',
      amount,
      inputs: { total_debt: debt, existing_business_coverage: round(coverage) },
      missing: debt == null ? ['total_debt'] : [],
    });
  }

  // 4. Lost-profit exposure: monthly net profit times months to recover. A net loss counts as $0.
  {
    const profit = facts.net_profit;
    const months = answers.recovery_months ?? null;
    const amount = profit != null && months != null ? round((Math.max(0, profit) / 12) * months) : null;
    const missing: string[] = [];
    if (profit == null) missing.push('net_profit');
    if (months == null) missing.push('recovery_months');
    out.push({
      id: 'lost_profit',
      amount,
      inputs: { net_profit: profit, recovery_months: months },
      missing,
    });
  }

  // 5. Executive bonus (annual employer cost): salary x bonus %.
  {
    const salary = answers.key_person_salary ?? null;
    const pct = answers.exec_bonus_pct ?? null;
    const amount = salary != null && pct != null ? round(salary * (pct / 100)) : null;
    const missing: string[] = [];
    if (salary == null) missing.push('key_person_salary');
    if (pct == null) missing.push('exec_bonus_pct');
    out.push({
      id: 'exec_bonus',
      amount,
      inputs: { key_person_salary: salary, exec_bonus_pct: pct },
      missing,
    });
  }

  // 6. Split-dollar employer share (annual): annual premium x employer share %.
  {
    const premium = answers.split_dollar_premium ?? null;
    const pct = answers.split_dollar_employer_pct ?? null;
    const amount = premium != null && pct != null ? round(premium * (pct / 100)) : null;
    const missing: string[] = [];
    if (premium == null) missing.push('split_dollar_premium');
    if (pct == null) missing.push('split_dollar_employer_pct');
    out.push({
      id: 'split_dollar',
      amount,
      inputs: { split_dollar_premium: premium, split_dollar_employer_pct: pct },
      missing,
    });
  }

  return out;
}

/** Rule-based shortlist of the 10 strategies. The agent decides; the CRM never picks a carrier. */
export function recommendStrategies(facts: AssessmentBusinessFacts, answers: AssessmentInput, estimates: AssessmentEstimate[]): AssessmentRecommendation[] {
  const recs: AssessmentRecommendation[] = [];
  const owners = answers.owners_count ?? (answers.main_owner_share_pct === 100 ? 1 : null);
  const keyAffected = answers.key_person_impact === 'critical' || answers.key_person_impact === 'moderate';
  const coverWeak = answers.key_person_coverage === 'none' || answers.key_person_coverage === 'unsure';
  const gap = estimates.find((e) => e.id === 'buy_sell')?.amount ?? null;
  const debtGap = estimates.find((e) => e.id === 'loan')?.amount ?? null;

  // Key person coverage.
  if (keyAffected || coverWeak || answers.owner_dependence === 'high') {
    const reasons: string[] = [];
    if (keyAffected) reasons.push('key_person_impact');
    if (coverWeak) reasons.push('no_key_person_cover');
    if (answers.owner_dependence === 'high') reasons.push('owner_dependence');
    if ((answers.key_person_revenue_pct ?? 0) >= 25 || answers.customer_concentration === 'over_50') reasons.push('customer_concentration');
    recs.push({
      key: 'key_person',
      priority: answers.key_person_impact === 'critical' || coverWeak || answers.owner_dependence === 'high' ? 'high' : 'medium',
      reasons,
      products: ['key_person', 'term_life', 'iul'],
    });
  }

  // Buy-sell strategies when there is more than one owner.
  if (owners != null && owners >= 2) {
    if (answers.buy_sell_status !== 'funded') {
      const reasons: string[] = ['owners_multiple'];
      if (answers.buy_sell_status === 'none' || answers.buy_sell_status === 'informal') reasons.push('no_buy_sell');
      const priority: AssessmentRecommendation['priority'] = answers.buy_sell_status === 'none' || answers.buy_sell_status === 'informal' ? 'high' : 'medium';
      recs.push({ key: 'buy_sell_wait_see', priority, reasons, products: ['buy_sell', 'term_life', 'iul'] });
      recs.push({ key: 'buy_sell_entity', priority: 'medium', reasons: [...reasons], products: ['buy_sell', 'term_life', 'iul'] });
      if (owners <= 3) recs.push({ key: 'buy_sell_cross', priority: 'medium', reasons: [...reasons], products: ['buy_sell', 'term_life', 'iul'] });
    } else if (gap != null && gap > 0) {
      recs.push({
        key: 'buy_sell_wait_see',
        priority: 'high',
        reasons: ['owners_multiple', 'no_buy_sell'],
        products: ['buy_sell', 'term_life', 'iul'],
      });
    }
  }

  // Loan and debt protection.
  if ((facts.total_debt ?? 0) > 0 && answers.debt_coverage !== 'full') {
    recs.push({
      key: 'loan_protection',
      priority: answers.debt_coverage === 'none' ? 'high' : 'medium',
      reasons: ['debt_uncovered'],
      products: ['business_protection', 'term_life'],
    });
  } else if (debtGap != null && debtGap > 0) {
    recs.push({
      key: 'loan_protection',
      priority: 'medium',
      reasons: ['debt_uncovered'],
      products: ['business_protection', 'term_life'],
    });
  }

  // Business overhead expense: cash to keep the doors open while the key person is replaced.
  if (answers.absence_runway === 'under_1m' || answers.absence_runway === '1_3m' || (answers.recovery_months ?? 0) >= 3) {
    recs.push({
      key: 'business_overhead',
      priority: answers.absence_runway === 'under_1m' ? 'high' : 'medium',
      reasons: ['no_runway'],
      products: ['business_protection', 'key_person'],
    });
  }

  // Executive bonus and split dollar for retention when there is a paid key person.
  if ((answers.key_person_salary ?? 0) > 0) {
    recs.push({
      key: 'executive_bonus',
      priority: 'medium',
      reasons: ['retain_key_person'],
      products: ['iul', 'whole_life'],
    });
    recs.push({
      key: 'split_dollar',
      priority: 'medium',
      reasons: ['employer_funded'],
      products: ['iul', 'whole_life'],
    });
    if (answers.tenure === 'over_10' || keyAffected) {
      recs.push({
        key: 'deferred_comp',
        priority: 'low',
        reasons: ['retain_key_person'],
        products: ['iul', 'annuity'],
      });
    }
  }

  // Succession and estate liquidity.
  if (answers.succession !== 'written' || answers.owner_age_band !== 'under_55') {
    const reasons: string[] = [];
    if (answers.succession !== 'written') reasons.push('succession_none');
    if (answers.owner_age_band !== 'under_55') reasons.push('owner_age');
    recs.push({
      key: 'succession_legacy',
      priority: answers.succession === 'none' || answers.owner_age_band === '65_plus' ? 'high' : 'medium',
      reasons,
      products: ['iul', 'whole_life', 'will_trust'],
    });
  }

  // Always give the agent a starting point.
  if (recs.length === 0) {
    recs.push({
      key: 'key_person',
      priority: 'low',
      reasons: ['key_person_impact'],
      products: ['key_person', 'term_life'],
    });
  }

  const rank = { high: 0, medium: 1, low: 2 } as const;
  return recs.sort((a, b) => rank[a.priority] - rank[b.priority]);
}

export function evaluateAssessment(facts: AssessmentBusinessFacts, answers: AssessmentInput): AssessmentResult {
  const { score, band, breakdown } = scoreAssessment(answers);
  const estimates = buildEstimates(facts, answers);
  const recommendations = recommendStrategies(facts, answers, estimates);
  return { score, band, breakdown, estimates, recommendations };
}

async function loadFacts(client: Db, tenantId: string, businessId: string): Promise<AssessmentBusinessFacts> {
  const bRes = await client.query(
    'select id, annual_revenue, net_profit, total_debt, business_value from businesses where id = $1 and tenant_id = $2 limit 1',
    [businessId, tenantId],
  );
  const row = bRes.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Business not found.');
  const cov = await client.query(
    "select coalesce(sum(coverage_amount), 0) as total from business_coverage where business_id = $1 and tenant_id = $2 and subject_type = 'business'",
    [businessId, tenantId],
  );
  const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  const n0 = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
  return {
    annual_revenue: n(row.annual_revenue),
    net_profit: n(row.net_profit),
    total_debt: n(row.total_debt),
    business_value: n(row.business_value),
    existing_business_coverage: n0(cov.rows[0]?.total),
  };
}

function publicAssessment(row: Record<string, any>): BusinessAssessment {
  return {
    id: String(row.id),
    business_id: String(row.business_id),
    answers: JSON.parse(String(row.answers)) as AssessmentInput,
    results: JSON.parse(String(row.results)) as AssessmentResult,
    readiness_score: Number(row.readiness_score),
    readiness_band: String(row.readiness_band),
    source: String(row.source ?? 'crm'),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export async function getAssessment(client: Db, tenantId: string, businessId: string): Promise<BusinessAssessment | null> {
  const res = await client.query(
    'select id, business_id, answers, results, readiness_score, readiness_band, source, created_at, updated_at from business_assessments where business_id = $1 and tenant_id = $2 limit 1',
    [businessId, tenantId],
  );
  return res.rows[0] ? publicAssessment(res.rows[0]) : null;
}

export async function saveAssessment(
  client: Db,
  tenantId: string,
  businessId: string,
  input: AssessmentInput,
  opts: { userId: string | null; ip?: string | null; source?: 'crm' | 'website' },
): Promise<BusinessAssessment> {
  const facts = await loadFacts(client, tenantId, businessId);
  const results = evaluateAssessment(facts, input);
  const now = new Date().toISOString();
  const source = opts.source ?? 'crm';
  const existing = await client.query('select id from business_assessments where business_id = $1 and tenant_id = $2 limit 1', [businessId, tenantId]);
  if (existing.rows[0]) {
    await client.query(
      `update business_assessments
          set answers = $3, results = $4, readiness_score = $5, readiness_band = $6, source = $7, updated_at = $8
        where business_id = $1 and tenant_id = $2`,
      [businessId, tenantId, JSON.stringify(input), JSON.stringify(results), results.score, results.band, source, now],
    );
  } else {
    await client.query(
      `insert into business_assessments (id, tenant_id, business_id, answers, results, readiness_score, readiness_band, source, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
      [crypto.randomUUID(), tenantId, businessId, JSON.stringify(input), JSON.stringify(results), results.score, results.band, source, now],
    );
  }
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'business.assessment_saved', 'business', $3, $4, $5)`,
    [tenantId, opts.userId, businessId, JSON.stringify({ readiness_score: results.score, readiness_band: results.band, source }), opts.ip ?? null],
  );
  const saved = await getAssessment(client, tenantId, businessId);
  if (!saved) throw new DomainError('not_found', 404, 'Assessment not found.');
  return saved;
}
