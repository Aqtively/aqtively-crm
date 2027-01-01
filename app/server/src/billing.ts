import type { Db } from './db.js';
import { DomainError } from './errors.js';

/**
 * Subscription plans and billing gates for the Growth Suite.
 * Each agency has one tenant_subscriptions row. Growth routes and background jobs
 * check that row before they run.
 */

export const PLAN_KEYS = ['starter', 'growth', 'agency'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export const FEATURE_KEYS = [
  'reviews', 'sites', 'workflows', 'social', 'reports', 'payments', 'receptionist', 'ai',
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export interface PlanDef {
  key: PlanKey;
  name: string;
  price_cents: number;
  features: FeatureKey[];
}

const STARTER_FEATURES: FeatureKey[] = ['reviews', 'sites', 'workflows'];
const GROWTH_FEATURES: FeatureKey[] = [...STARTER_FEATURES, 'social', 'reports', 'ai'];
const AGENCY_FEATURES: FeatureKey[] = [...GROWTH_FEATURES, 'payments', 'receptionist'];

export const PLANS: Record<PlanKey, PlanDef> = {
  starter: { key: 'starter', name: 'Starter', price_cents: 4900, features: STARTER_FEATURES },
  growth: { key: 'growth', name: 'Growth', price_cents: 9900, features: GROWTH_FEATURES },
  agency: { key: 'agency', name: 'Agency', price_cents: 19900, features: AGENCY_FEATURES },
};

export const PLAN_LIST: PlanDef[] = PLAN_KEYS.map((k) => PLANS[k]);

export const TRIAL_DAYS = 14;

export function isPlanKey(v: unknown): v is PlanKey {
  return typeof v === 'string' && (PLAN_KEYS as readonly string[]).includes(v);
}

export interface BillingState {
  plan: PlanKey;
  plan_name: string;
  status: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled';
  active: boolean;
  trial_ends_at: string | null;
  current_period_end: string | null;
  features: FeatureKey[];
}

interface SubscriptionRow {
  plan: string;
  status: string;
  trial_ends_at: string | null;
  current_period_end: string | null;
}

function isActiveStatus(status: string, trialEndsAt: string | null, nowMs = Date.now()): boolean {
  if (status === 'active') return true;
  if (status === 'trialing') {
    if (!trialEndsAt) return false;
    const t = new Date(trialEndsAt).getTime();
    return Number.isFinite(t) && t > nowMs;
  }
  return false;
}

export async function getBilling(client: Db, tenantId: string): Promise<BillingState> {
  const res = await client.query(
    'select plan, status, trial_ends_at, current_period_end from tenant_subscriptions where tenant_id = $1 limit 1',
    [tenantId],
  );
  const row = res.rows[0] as SubscriptionRow | undefined;
  if (!row) {
    return {
      plan: 'starter',
      plan_name: PLANS.starter.name,
      status: 'none',
      active: false,
      trial_ends_at: null,
      current_period_end: null,
      features: [],
    };
  }
  const plan = isPlanKey(row.plan) ? row.plan : 'starter';
  const status = ['trialing', 'active', 'past_due', 'canceled'].includes(row.status)
    ? (row.status as BillingState['status'])
    : 'none';
  const active = isActiveStatus(status, row.trial_ends_at);
  return {
    plan,
    plan_name: PLANS[plan].name,
    status,
    active,
    trial_ends_at: row.trial_ends_at,
    current_period_end: row.current_period_end,
    features: active ? PLANS[plan].features : [],
  };
}

export async function billingActive(client: Db, tenantId: string): Promise<boolean> {
  return (await getBilling(client, tenantId)).active;
}

export interface AccessResult {
  ok: boolean;
  status?: number;
  error?: string;
  message?: string;
  billing: BillingState;
}

/**
 * Check subscription state and optional plan features.
 * Error codes: subscription_required, trial_expired, subscription_past_due,
 * subscription_canceled, plan_upgrade_required.
 */
export async function checkGrowthAccess(
  client: Db,
  tenantId: string,
  feature?: FeatureKey | FeatureKey[],
): Promise<AccessResult> {
  const billing = await getBilling(client, tenantId);
  if (!billing.active) {
    if (billing.status === 'trialing') {
      return { ok: false, status: 402, error: 'trial_expired', message: 'Your free trial ended. Choose a plan to keep using the Growth Suite.', billing };
    }
    if (billing.status === 'past_due') {
      return { ok: false, status: 402, error: 'subscription_past_due', message: 'Your last payment did not go through. Update billing to keep using the Growth Suite.', billing };
    }
    if (billing.status === 'canceled') {
      return { ok: false, status: 402, error: 'subscription_canceled', message: 'Your subscription is canceled. Choose a plan to keep using the Growth Suite.', billing };
    }
    return { ok: false, status: 402, error: 'subscription_required', message: 'Choose a subscription plan to use the Growth Suite.', billing };
  }
  const wanted = feature === undefined ? [] : Array.isArray(feature) ? feature : [feature];
  const missing = wanted.filter((f) => !billing.features.includes(f));
  if (missing.length > 0) {
    const planName = PLANS[billing.plan].name;
    return {
      ok: false,
      status: 403,
      error: 'plan_upgrade_required',
      message: `Your ${planName} plan does not include this feature. Upgrade your plan to use it.`,
      billing,
    };
  }
  return { ok: true, billing };
}

export function assertGrowthAccess(access: AccessResult, feature?: FeatureKey): void {
  if (!access.ok) {
    throw new DomainError(access.error ?? 'subscription_required', access.status ?? 402, access.message ?? 'Upgrade your plan.');
  }
  if (feature && !access.billing.features.includes(feature)) {
    throw new DomainError('plan_upgrade_required', 403, `Your plan does not include ${feature}. Upgrade to use it.`);
  }
}

export async function createTrialSubscription(client: Db, tenantId: string, plan: PlanKey): Promise<BillingState> {
  const now = new Date();
  const trialEnds = new Date(now.getTime() + TRIAL_DAYS * 86_400_000).toISOString();
  await client.query(
    `insert into tenant_subscriptions (tenant_id, plan, status, trial_ends_at, created_at, updated_at)
     values ($1, $2, 'trialing', $3, $4, $4)
     on conflict (tenant_id) do update set plan = excluded.plan, status = 'trialing',
       trial_ends_at = excluded.trial_ends_at, updated_at = excluded.updated_at`,
    [tenantId, plan, trialEnds, now.toISOString()],
  );
  return getBilling(client, tenantId);
}

export async function setTenantPlan(client: Db, tenantId: string, plan: PlanKey): Promise<BillingState> {
  if (!isPlanKey(plan)) throw new DomainError('invalid_plan', 422, 'Choose a valid plan.');
  const cur = await client.query('select plan from tenant_subscriptions where tenant_id = $1 limit 1', [tenantId]);
  const now = nowIso();
  if (!cur.rows[0]) {
    throw new DomainError('subscription_required', 402, 'This agency has no subscription yet.');
  }
  await client.query('update tenant_subscriptions set plan = $2, updated_at = $3 where tenant_id = $1', [tenantId, plan, now]);
  return getBilling(client, tenantId);
}

export interface ActiveSubscriptionTenant {
  tenant_id: string;
  plan: string;
  status: string;
  trial_ends_at: string | null;
}

/** Tenants whose subscription allows Growth jobs (timer hook). */
export async function listActiveGrowthTenants(client: Db): Promise<string[]> {
  const res = await client.query('select tenant_id, plan, status, trial_ends_at from tenant_subscriptions');
  const now = Date.now();
  const out: string[] = [];
  for (const row of res.rows as unknown as ActiveSubscriptionTenant[]) {
    if (isActiveStatus(row.status, row.trial_ends_at, now)) {
      if (isPlanKey(row.plan)) out.push(row.tenant_id);
    }
  }
  return out;
}

function nowIso(): string {
  return new Date().toISOString();
}
