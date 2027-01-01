import crypto from 'node:crypto';
import { z } from 'zod';
import { withTenant, type Db } from './db.js';
import { config } from './config.js';
import { DomainError } from './errors.js';
import { getBilling } from './billing.js';
import { PRODUCTS } from './constants.js';
import { isEmail, normalizeEmail, normalizePhone } from './normalize.js';
import { createLead } from './leads.js';
import { getBranding } from './branding.js';
import { buildDigestData, digestText } from './automations.js';
import { aiDraft, aiDraftJson } from './ai.js';
import { searchKnowledge } from './knowledge.js';
import { listFormSubmissions, listGrowthForms } from './growthForms.js';

/**
 * Growth suite: reviews, social planner, landing pages, payments, AI receptionist,
 * scheduled reports and AI workflows. Every automation stays off until the owner turns it on.
 * External sends use the existing CRM email queue or configured webhooks only.
 */

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const DAY_MS = 86_400_000;
const addDaysIso = (days: number, fromMs = Date.now()) => new Date(fromMs + Math.max(0, days) * DAY_MS).toISOString();

export const SOCIAL_CHANNELS = ['facebook', 'instagram', 'linkedin', 'google_business', 'x', 'tiktok', 'youtube'] as const;
export type SocialChannel = (typeof SOCIAL_CHANNELS)[number];

export const WORKFLOW_TRIGGERS = ['new_lead', 'form_submitted', 'appointment_booked', 'policy_issued', 'payment_paid', 'review_received', 'no_contact'] as const;
export type WorkflowTrigger = (typeof WORKFLOW_TRIGGERS)[number];

// ---------- settings ----------

export interface GrowthSettings {
  reviews_enabled: boolean;
  review_delay_days: number;
  review_subject_en: string;
  review_body_en: string;
  review_subject_es: string;
  review_body_es: string;
  google_review_url: string | null;
  facebook_review_url: string | null;
  receptionist_enabled: boolean;
  receptionist_ai_enabled: boolean;
  receptionist_greeting: string;
  receptionist_after_hours: string;
  receptionist_forward_phone: string | null;
  receptionist_sms_reply: string;
  receptionist_allowed_origins: string;
  payments_enabled: boolean;
  payment_instructions: string;
  social_auto_publish: boolean;
  // Provider settings for this agency. Secrets are never returned; only "set" flags are shown.
  stripe_key_set: boolean;
  social_publish_url: string;
  social_token_set: boolean;
  social_worker_token_set: boolean;
  ayrshare_key_set: boolean;
  postiz_key_set: boolean;
  postiz_url: string;
  ai_api_key_set: boolean;
  ai_model: string;
  ai_base_url: string;
  updated_at?: string;
}

async function settingsRow(client: Db, tenantId: string): Promise<Record<string, any>> {
  await client.query('insert into growth_settings (tenant_id) values ($1) on conflict (tenant_id) do nothing', [tenantId]);
  const res = await client.query('select * from growth_settings where tenant_id = $1 limit 1', [tenantId]);
  return res.rows[0];
}

export async function getGrowthSettings(client: Db, tenantId: string): Promise<GrowthSettings> {
  const r = await settingsRow(client, tenantId);
  return {
    reviews_enabled: Boolean(r.reviews_enabled),
    review_delay_days: Number(r.review_delay_days ?? 3),
    review_subject_en: String(r.review_subject_en ?? ''),
    review_body_en: String(r.review_body_en ?? ''),
    review_subject_es: String(r.review_subject_es ?? ''),
    review_body_es: String(r.review_body_es ?? ''),
    google_review_url: (r.google_review_url as string | null) ?? null,
    facebook_review_url: (r.facebook_review_url as string | null) ?? null,
    receptionist_enabled: Boolean(r.receptionist_enabled),
    receptionist_ai_enabled: Boolean(r.receptionist_ai_enabled),
    receptionist_greeting: String(r.receptionist_greeting ?? ''),
    receptionist_after_hours: String(r.receptionist_after_hours ?? ''),
    receptionist_forward_phone: (r.receptionist_forward_phone as string | null) ?? null,
    receptionist_sms_reply: String(r.receptionist_sms_reply ?? ''),
    receptionist_allowed_origins: String(r.receptionist_allowed_origins ?? ''),
    payments_enabled: Boolean(r.payments_enabled),
    payment_instructions: String(r.payment_instructions ?? ''),
    social_auto_publish: Boolean(r.social_auto_publish),
    stripe_key_set: Boolean(String(r.stripe_secret_key ?? '').trim()),
    social_publish_url: String(r.social_publish_url ?? ''),
    social_token_set: Boolean(String(r.social_publish_token ?? '').trim()),
    social_worker_token_set: Boolean(String(r.social_worker_token ?? '').trim()),
    ayrshare_key_set: Boolean(String(r.ayrshare_api_key ?? '').trim()),
    postiz_key_set: Boolean(String(r.postiz_api_key ?? '').trim()),
    postiz_url: String(r.postiz_url ?? ''),
    ai_api_key_set: Boolean(String(r.ai_api_key ?? '').trim()),
    ai_model: String(r.ai_model ?? ''),
    ai_base_url: String(r.ai_base_url ?? ''),
    updated_at: r.updated_at,
  };
}

export interface GrowthProviderConfig {
  stripeKey: string;
  socialUrl: string;
  socialToken: string;
  socialWorkerToken: string;
  ayrshareKey: string;
  postizKey: string;
  postizUrl: string;
  aiKey: string;
  aiModel: string;
  aiBaseUrl: string;
  isPlatformTenant: boolean;
}

/** Per-agency provider config. The platform tenant may fall back to server env vars. */
export async function getGrowthProviderConfig(client: Db, tenantId: string): Promise<GrowthProviderConfig> {
  const r = await settingsRow(client, tenantId);
  const platform = tenantId === config.tenantId;
  const env = (name: string) => (platform ? String(process.env[name] ?? '').trim() : '');
  return {
    stripeKey: String(r.stripe_secret_key ?? '').trim() || env('STRIPE_SECRET_KEY'),
    socialUrl: String(r.social_publish_url ?? '').trim() || env('SOCIAL_PUBLISH_URL'),
    socialToken: String(r.social_publish_token ?? '').trim() || env('SOCIAL_PUBLISH_TOKEN'),
    socialWorkerToken: String(r.social_worker_token ?? '').trim() || env('SOCIAL_WORKER_TOKEN'),
    ayrshareKey: String(r.ayrshare_api_key ?? '').trim() || env('AYRSHARE_API_KEY'),
    postizKey: String(r.postiz_api_key ?? '').trim() || env('POSTIZ_API_KEY'),
    postizUrl: String(r.postiz_url ?? '').trim() || env('POSTIZ_URL'),
    aiKey: String(r.ai_api_key ?? '').trim(),
    aiModel: String(r.ai_model ?? '').trim() || env('AI_MODEL') || 'gpt-4o-mini',
    aiBaseUrl: String(r.ai_base_url ?? '').trim() || env('AI_BASE_URL') || 'https://api.openai.com/v1',
    isPlatformTenant: platform,
  };
}

async function providerConfigForTenant(tenantId: string): Promise<GrowthProviderConfig> {
  return withTenant(tenantId, (c) => getGrowthProviderConfig(c, tenantId));
}

// ---------- per-agency AI ----------

function parseLooseJson(text: string): Record<string, unknown> {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  try {
    const v = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function callTenantAi(
  cfg: GrowthProviderConfig,
  system: string,
  user: string,
  temperature: number,
  maxTokens: number,
): Promise<{ text: string; model: string; model_id: string }> {
  if (!cfg.aiKey) {
    throw new DomainError('ai_not_configured', 409, 'Add your AI provider key in Growth settings to use AI drafts.');
  }
  const url = `${cfg.aiBaseUrl.replace(/\/+$/, '')}/chat/completions`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.aiKey}` },
      body: JSON.stringify({
        model: cfg.aiModel,
        messages: [
          { role: 'system', content: `Never invent rates, carrier facts, guaranteed outcomes, testimonials or legal, tax or medical advice.\n\n${system}` },
          { role: 'user', content: user },
        ],
        temperature,
        max_tokens: maxTokens,
      }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new DomainError('ai_unavailable', 502, 'Could not reach your AI provider. Check the AI base URL and key in Growth settings.');
  }
  if (!res.ok) {
    throw new DomainError('ai_unavailable', 502, `AI provider error (${res.status}). Check the AI key and model in Growth settings.`);
  }
  const data = (await res.json().catch(() => ({}))) as { choices?: { message?: { content?: string | null } }[] };
  const text = data.choices?.[0]?.message?.content?.trim() ?? '';
  if (!text) throw new DomainError('ai_unavailable', 502, 'The AI provider returned an empty answer.');
  return { text, model: cfg.aiModel, model_id: `tenant:${cfg.aiModel}` };
}

/** Use the agency's own OpenAI-compatible key. The platform tenant falls back to server AI keys. */
export async function tenantAiDraft(
  cfg: GrowthProviderConfig,
  system: string,
  user: string,
  modelId?: string | null,
): Promise<{ text: string; model: string; model_id: string }> {
  if (cfg.aiKey) return callTenantAi(cfg, system, user, 0.4, 800);
  if (cfg.isPlatformTenant) return aiDraft(system, user, modelId);
  throw new DomainError('ai_not_configured', 409, 'Add your AI provider key in Growth settings to use AI drafts.');
}

export async function tenantAiDraftJson(
  cfg: GrowthProviderConfig,
  system: string,
  user: string,
  modelId?: string | null,
): Promise<{ obj: Record<string, unknown>; model: string; model_id: string }> {
  if (cfg.aiKey) {
    const out = await callTenantAi(cfg, system, user, 0.2, 1400);
    return { obj: parseLooseJson(out.text), model: out.model, model_id: out.model_id };
  }
  if (cfg.isPlatformTenant) return aiDraftJson(system, user, modelId);
  throw new DomainError('ai_not_configured', 409, 'Add your AI provider key in Growth settings to use AI drafts.');
}

export const growthSettingsSchema = z.object({
  reviews_enabled: z.boolean().optional(),
  review_delay_days: z.coerce.number().int().min(0).max(365).optional(),
  review_subject_en: z.string().trim().max(200).optional(),
  review_body_en: z.string().trim().max(4000).optional(),
  review_subject_es: z.string().trim().max(200).optional(),
  review_body_es: z.string().trim().max(4000).optional(),
  google_review_url: z.string().trim().max(500).optional().nullable(),
  facebook_review_url: z.string().trim().max(500).optional().nullable(),
  receptionist_enabled: z.boolean().optional(),
  receptionist_ai_enabled: z.boolean().optional(),
  receptionist_greeting: z.string().trim().max(1000).optional(),
  receptionist_after_hours: z.string().trim().max(1000).optional(),
  receptionist_forward_phone: z.string().trim().max(40).optional().nullable(),
  receptionist_sms_reply: z.string().trim().max(1000).optional(),
  receptionist_allowed_origins: z.string().trim().max(2000).optional(),
  payments_enabled: z.boolean().optional(),
  payment_instructions: z.string().trim().max(2000).optional(),
  social_auto_publish: z.boolean().optional(),
  // Provider settings. A non-empty secret replaces the saved value. Clear flags remove it.
  stripe_secret_key: z.string().trim().max(300).optional().nullable(),
  clear_stripe_secret_key: z.boolean().optional(),
  social_publish_url: z.string().trim().max(500).optional().nullable(),
  social_publish_token: z.string().trim().max(500).optional().nullable(),
  clear_social_publish_token: z.boolean().optional(),
  social_worker_token: z.string().trim().max(500).optional().nullable(),
  clear_social_worker_token: z.boolean().optional(),
  ayrshare_api_key: z.string().trim().max(500).optional().nullable(),
  clear_ayrshare_api_key: z.boolean().optional(),
  postiz_api_key: z.string().trim().max(500).optional().nullable(),
  clear_postiz_api_key: z.boolean().optional(),
  postiz_url: z.string().trim().max(500).optional().nullable(),
  ai_api_key: z.string().trim().max(500).optional().nullable(),
  clear_ai_api_key: z.boolean().optional(),
  ai_model: z.string().trim().max(120).optional(),
  ai_base_url: z.string().trim().max(500).optional(),
});

export async function updateGrowthSettings(
  client: Db,
  tenantId: string,
  input: z.infer<typeof growthSettingsSchema>,
  userId: string | null,
  ip?: string | null,
): Promise<GrowthSettings> {
  const cur = await getGrowthSettings(client, tenantId);
  const raw = await settingsRow(client, tenantId);
  const cleanUrl = (v: string | null | undefined, fallback: string | null): string | null => {
    if (v === undefined) return fallback;
    if (v === null || v === '') return null;
    return /^https?:\/\//i.test(v) ? v : null;
  };
  const nextSecret = (v: string | null | undefined, clear: boolean | undefined, fallback: string | null): string | null => {
    if (clear) return null;
    if (v === undefined) return fallback;
    if (v === null || v === '') return fallback;
    return v;
  };
  const stripeSecret = nextSecret(input.stripe_secret_key, input.clear_stripe_secret_key, (raw.stripe_secret_key as string | null) ?? null);
  const socialToken = nextSecret(input.social_publish_token, input.clear_social_publish_token, (raw.social_publish_token as string | null) ?? null);
  const socialWorkerToken = nextSecret(input.social_worker_token, input.clear_social_worker_token, (raw.social_worker_token as string | null) ?? null);
  const ayrshareKey = nextSecret(input.ayrshare_api_key, input.clear_ayrshare_api_key, (raw.ayrshare_api_key as string | null) ?? null);
  const postizKey = nextSecret(input.postiz_api_key, input.clear_postiz_api_key, (raw.postiz_api_key as string | null) ?? null);
  const postizUrl = input.postiz_url === undefined
    ? String(raw.postiz_url ?? '')
    : (input.postiz_url === null || input.postiz_url === '' ? '' : input.postiz_url);
  const aiKey = nextSecret(input.ai_api_key, input.clear_ai_api_key, (raw.ai_api_key as string | null) ?? null);
  const socialUrl = input.social_publish_url === undefined ? ((raw.social_publish_url as string | null) ?? null) : cleanUrl(input.social_publish_url, null);
  const aiModel = input.ai_model === undefined ? String(raw.ai_model ?? '') : input.ai_model;
  const aiBaseUrl = input.ai_base_url === undefined ? String(raw.ai_base_url ?? '') : cleanUrl(input.ai_base_url, '') || '';
  const next: GrowthSettings = {
    reviews_enabled: input.reviews_enabled ?? cur.reviews_enabled,
    review_delay_days: input.review_delay_days ?? cur.review_delay_days,
    review_subject_en: input.review_subject_en ?? cur.review_subject_en,
    review_body_en: input.review_body_en ?? cur.review_body_en,
    review_subject_es: input.review_subject_es ?? cur.review_subject_es,
    review_body_es: input.review_body_es ?? cur.review_body_es,
    google_review_url: cleanUrl(input.google_review_url, cur.google_review_url),
    facebook_review_url: cleanUrl(input.facebook_review_url, cur.facebook_review_url),
    receptionist_enabled: input.receptionist_enabled ?? cur.receptionist_enabled,
    receptionist_ai_enabled: input.receptionist_ai_enabled ?? cur.receptionist_ai_enabled,
    receptionist_greeting: input.receptionist_greeting ?? cur.receptionist_greeting,
    receptionist_after_hours: input.receptionist_after_hours ?? cur.receptionist_after_hours,
    receptionist_forward_phone: input.receptionist_forward_phone === undefined
      ? cur.receptionist_forward_phone
      : (input.receptionist_forward_phone?.trim() || null),
    receptionist_sms_reply: input.receptionist_sms_reply ?? cur.receptionist_sms_reply,
    receptionist_allowed_origins: input.receptionist_allowed_origins ?? cur.receptionist_allowed_origins,
    payments_enabled: input.payments_enabled ?? cur.payments_enabled,
    payment_instructions: input.payment_instructions ?? cur.payment_instructions,
    social_auto_publish: input.social_auto_publish ?? cur.social_auto_publish,
    stripe_key_set: Boolean(stripeSecret),
    social_publish_url: socialUrl ?? '',
    social_token_set: Boolean(socialToken),
    social_worker_token_set: Boolean(socialWorkerToken),
    ayrshare_key_set: Boolean(ayrshareKey),
    postiz_key_set: Boolean(postizKey),
    postiz_url: postizUrl,
    ai_api_key_set: Boolean(aiKey),
    ai_model: aiModel,
    ai_base_url: aiBaseUrl,
  };
  await client.query(
    `update growth_settings set reviews_enabled = $2, review_delay_days = $3, review_subject_en = $4, review_body_en = $5,
       review_subject_es = $6, review_body_es = $7, google_review_url = $8, facebook_review_url = $9,
       receptionist_enabled = $10, receptionist_ai_enabled = $11, receptionist_greeting = $12, receptionist_after_hours = $13,
       receptionist_forward_phone = $14, receptionist_sms_reply = $15, payments_enabled = $16, payment_instructions = $17,
       social_auto_publish = $18, receptionist_allowed_origins = $19,
       stripe_secret_key = $20, social_publish_url = $21, social_publish_token = $22, social_worker_token = $23,
       ai_api_key = $24, ai_model = $25, ai_base_url = $26, ayrshare_api_key = $27,
       postiz_api_key = $28, postiz_url = $29, updated_at = $30
     where tenant_id = $1`,
    [
      tenantId, next.reviews_enabled ? 1 : 0, next.review_delay_days, next.review_subject_en, next.review_body_en,
      next.review_subject_es, next.review_body_es, next.google_review_url, next.facebook_review_url,
      next.receptionist_enabled ? 1 : 0, next.receptionist_ai_enabled ? 1 : 0, next.receptionist_greeting,
      next.receptionist_after_hours, next.receptionist_forward_phone, next.receptionist_sms_reply,
      next.payments_enabled ? 1 : 0, next.payment_instructions, next.social_auto_publish ? 1 : 0,
      next.receptionist_allowed_origins, stripeSecret, socialUrl, socialToken, socialWorkerToken,
      aiKey, aiModel, aiBaseUrl, ayrshareKey, postizKey, postizUrl || null, nowIso(),
    ],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'growth.settings_updated', 'growth_settings', $1, $3, $4)`,
    [tenantId, userId, JSON.stringify({ reviews_enabled: next.reviews_enabled, receptionist_enabled: next.receptionist_enabled, payments_enabled: next.payments_enabled }), ip ?? null],
  );
  return { ...next, updated_at: nowIso() };
}

// ---------- shared helpers ----------

async function senderMailbox(client: Db, tenantId: string): Promise<{ id: string; email_address: string } | null> {
  const res = await client.query(
    "select id, email_address from email_mailboxes where tenant_id = $1 and role = 'sender' and paused = 0 order by created_at asc limit 1",
    [tenantId],
  );
  return (res.rows[0] as { id: string; email_address: string } | undefined) ?? null;
}

async function queueAgencyEmail(client: Db, tenantId: string, recipient: string, subject: string, body: string, leadId: string | null = null): Promise<boolean> {
  const box = await senderMailbox(client, tenantId);
  if (!box) return false;
  const now = nowIso();
  await client.query(
    `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, recipient_email, recipient_name, subject, body, lead_id, created_at, updated_at)
     values ($1, $2, 'alert', 'queued', $3, $4, $5, $6, $7, $8, $9, $9)`,
    [uuid(), tenantId, box.id, recipient, null, subject, body, leadId, now],
  );
  return true;
}

async function tenantName(client: Db, tenantId: string): Promise<string> {
  const res = await client.query('select brand_name, name from tenants where id = $1 limit 1', [tenantId]);
  const r = res.rows[0];
  return String(r?.brand_name || r?.name || 'our agency');
}

function escapeHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------- reviews ----------

export interface ReviewRequest {
  id: string;
  lead_id: string | null;
  customer_name: string;
  customer_email: string | null;
  token: string;
  status: string;
  rating: number | null;
  feedback: string | null;
  reply: string | null;
  ai_reply: string | null;
  scheduled_for: string | null;
  send_error: string | null;
  created_at: string;
  sent_at: string | null;
  responded_at: string | null;
}

function mapReview(r: Record<string, any>): ReviewRequest {
  return {
    id: String(r.id),
    lead_id: (r.lead_id as string | null) ?? null,
    customer_name: String(r.customer_name ?? ''),
    customer_email: (r.customer_email as string | null) ?? null,
    token: String(r.token),
    status: String(r.status),
    rating: r.rating === null || r.rating === undefined ? null : Number(r.rating),
    feedback: (r.feedback as string | null) ?? null,
    reply: (r.reply as string | null) ?? null,
    ai_reply: (r.ai_reply as string | null) ?? null,
    scheduled_for: (r.scheduled_for as string | null) ?? null,
    send_error: (r.send_error as string | null) ?? null,
    created_at: String(r.created_at),
    sent_at: (r.sent_at as string | null) ?? null,
    responded_at: (r.responded_at as string | null) ?? null,
  };
}

export async function listReviews(client: Db, tenantId: string): Promise<ReviewRequest[]> {
  const res = await client.query('select * from review_requests where tenant_id = $1 order by created_at desc limit 200', [tenantId]);
  return res.rows.map(mapReview);
}

export const reviewCreateSchema = z.object({
  lead_id: z.string().trim().max(64).optional().nullable(),
  customer_name: z.string().trim().max(160).optional().nullable(),
  customer_email: z.string().trim().max(320).optional().nullable(),
});

export async function createReviewRequest(
  client: Db,
  tenantId: string,
  input: z.infer<typeof reviewCreateSchema>,
  userId: string | null,
  ip?: string | null,
): Promise<ReviewRequest> {
  let name = String(input.customer_name ?? '').trim();
  let email = String(input.customer_email ?? '').trim();
  let leadId: string | null = input.lead_id?.trim() || null;
  if (leadId) {
    const lead = await client.query(
      `select l.id, p.first_name, p.last_name, p.email
         from leads l join persons p on p.id = l.person_id
        where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
      [leadId, tenantId],
    );
    if (!lead.rows[0]) throw new DomainError('not_found', 404, 'Lead not found.');
    name = name || `${lead.rows[0].first_name ?? ''} ${lead.rows[0].last_name ?? ''}`.trim();
    email = email || String(lead.rows[0].email ?? '').trim();
  } else {
    leadId = null;
  }
  if (!name) throw new DomainError('name_required', 422, 'Add the customer name.');
  if (!email || !isEmail(email)) throw new DomainError('invalid_email', 422, 'Add a valid customer email.');
  const emailNorm = normalizeEmail(email);
  if (!emailNorm) throw new DomainError('invalid_email', 422, 'Add a valid customer email.');
  const settings = await getGrowthSettings(client, tenantId);
  const id = uuid();
  const token = crypto.randomBytes(18).toString('hex');
  const now = nowIso();
  const scheduledFor = addDaysIso(settings.review_delay_days);
  await client.query(
    `insert into review_requests (id, tenant_id, lead_id, customer_name, customer_email, token, created_by, created_at, scheduled_for)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, tenantId, leadId, name, emailNorm, token, userId, now, scheduledFor],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'growth.review_requested', 'review_request', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ lead_id: leadId }), ip ?? null],
  );
  const row = await client.query('select * from review_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapReview(row.rows[0]);
}

const reviewUpdateSchema = z.object({
  reply: z.string().trim().max(4000).optional().nullable(),
  status: z.enum(['pending', 'sent', 'reviewed', 'declined']).optional(),
});

export async function updateReviewRequest(
  client: Db,
  tenantId: string,
  id: string,
  input: z.infer<typeof reviewUpdateSchema>,
): Promise<ReviewRequest> {
  const cur = await client.query('select * from review_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Review request not found.');
  const row = cur.rows[0];
  const reply = input.reply === undefined ? row.reply : (input.reply?.trim() || null);
  const status = input.status ?? row.status;
  await client.query(
    'update review_requests set reply = $1, status = $2 where id = $3 and tenant_id = $4',
    [reply, status, id, tenantId],
  );
  const next = await client.query('select * from review_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapReview(next.rows[0]);
}

export async function deleteReviewRequest(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('delete from review_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Review request not found.');
  return { ok: true };
}

async function queueReviewEmail(
  client: Db,
  tenantId: string,
  row: Record<string, any>,
  settings: GrowthSettings,
  baseUrl: string,
): Promise<void> {
  if (!row.customer_email) throw new DomainError('no_email', 422, 'This review request has no email.');
  const emailNorm = normalizeEmail(String(row.customer_email));
  if (emailNorm) {
    const sup = await client.query(
      "select 1 from suppression_list where tenant_id = $1 and kind = 'email' and value_normalized = $2 limit 1",
      [tenantId, emailNorm],
    );
    if (sup.rows[0]) throw new DomainError('suppressed', 422, 'This email is on the suppression list. The CRM will not email it.');
  }
  const agency = await tenantName(client, tenantId);
  const link = `${baseUrl.replace(/\/+$/, '')}/r/${row.token}`;
  const first = String(row.customer_name ?? '').split(' ')[0] ?? '';
  // Use the Spanish templates when the linked lead prefers Spanish.
  let locale: 'en' | 'es' = 'en';
  if (row.lead_id) {
    const l = await client.query('select language from leads where id = $1 and tenant_id = $2 limit 1', [row.lead_id, tenantId]);
    if (l.rows[0]?.language === 'es') locale = 'es';
  }
  const fill = (text: string) =>
    text
      .replace(/\{\{\s*first_name\s*\}\}/gi, first)
      .replace(/\{\{\s*agency\s*\}\}/gi, agency)
      .replace(/\{\{\s*link\s*\}\}/gi, link);
  const queued = await queueAgencyEmail(
    client, tenantId, String(row.customer_email),
    fill(locale === 'es' ? settings.review_subject_es : settings.review_subject_en),
    fill(locale === 'es' ? settings.review_body_es : settings.review_body_en),
  );
  if (!queued) throw new DomainError('no_sender_mailbox', 422, 'Add an active sender mailbox in Email settings first.');
}

export async function sendReviewRequest(
  client: Db,
  tenantId: string,
  id: string,
  baseUrl: string,
  userId: string | null,
  ip?: string | null,
): Promise<{ review: ReviewRequest; sent: boolean }> {
  const cur = await client.query('select * from review_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Review request not found.');
  const settings = await getGrowthSettings(client, tenantId);
  if (!settings.reviews_enabled) throw new DomainError('reviews_disabled', 409, 'Turn on review requests first.');
  await queueReviewEmail(client, tenantId, row, settings, baseUrl);
  await client.query(
    "update review_requests set status = case when status = 'pending' then 'sent' else status end, sent_at = $1, send_error = null where id = $2 and tenant_id = $3",
    [nowIso(), id, tenantId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'growth.review_sent', 'review_request', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ to: row.customer_email }), ip ?? null],
  );
  const next = await client.query('select * from review_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return { review: mapReview(next.rows[0]), sent: true };
}

/**
 * Timer hook: send review requests when their due time has passed. The wait comes from
 * review_delay_days plus any wait steps in the workflow that created the request.
 * Nothing sends while review requests are turned off.
 */
export async function processDueReviewRequests(client: Db, tenantId: string, baseUrl: string): Promise<number> {
  const settings = await getGrowthSettings(client, tenantId);
  if (!settings.reviews_enabled) return 0;
  const due = await client.query(
    "select * from review_requests where tenant_id = $1 and status = 'pending' and scheduled_for is not null and scheduled_for <= $2 order by scheduled_for asc limit 20",
    [tenantId, nowIso()],
  );
  let sent = 0;
  for (const row of due.rows) {
    try {
      await queueReviewEmail(client, tenantId, row, settings, baseUrl);
      const now = nowIso();
      await client.query(
        "update review_requests set status = 'sent', sent_at = $1, send_error = null, scheduled_for = null where id = $2 and tenant_id = $3",
        [now, row.id, tenantId],
      );
      await client.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
         values ($1, 'system', null, 'growth.review_sent', 'review_request', $2, $3, null)`,
        [tenantId, row.id, JSON.stringify({ to: row.customer_email, auto: true })],
      );
      sent += 1;
    } catch (e) {
      const msg = e instanceof DomainError ? e.message : 'send_failed';
      const terminal = e instanceof DomainError && (e.code === 'suppressed' || e.code === 'no_email');
      // Suppressed or missing emails stop. A missing mailbox retries tomorrow so it does not block others.
      await client.query(
        'update review_requests set send_error = $1, scheduled_for = $2 where id = $3 and tenant_id = $4',
        [msg.slice(0, 300), terminal ? null : addDaysIso(1), row.id, tenantId],
      );
    }
  }
  return sent;
}

export const reviewSubmitSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  feedback: z.string().trim().max(2000).optional().nullable(),
});

export async function getPublicReview(client: Db, tenantId: string, token: string) {
  const res = await client.query(
    'select id, customer_name, status, rating, feedback, created_at from review_requests where token = $1 and tenant_id = $2 limit 1',
    [token, tenantId],
  );
  const r = res.rows[0];
  if (!r) return null;
  const brand = await getBranding(client, tenantId);
  return { brand_name: brand.brand_name, color_primary: brand.color_primary, customer_name: r.customer_name, status: r.status, rating: r.rating ?? null };
}

export async function submitReview(
  client: Db,
  tenantId: string,
  token: string,
  input: z.infer<typeof reviewSubmitSchema>,
): Promise<{ ok: true; links: { google: string | null; facebook: string | null } }> {
  const res = await client.query('select * from review_requests where token = $1 and tenant_id = $2 limit 1', [token, tenantId]);
  const row = res.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Review link not found.');
  if (row.status === 'reviewed') throw new DomainError('already_reviewed', 409, 'Thank you. Your review was already received.');
  await client.query(
    "update review_requests set rating = $1, feedback = $2, status = 'reviewed', responded_at = $3 where id = $4 and tenant_id = $5",
    [input.rating, input.feedback?.trim() || null, nowIso(), row.id, tenantId],
  );
  if (row.lead_id) await enrollLeadInTriggerWorkflows(client, tenantId, 'review_received', String(row.lead_id)).catch(() => 0);
  const settings = await getGrowthSettings(client, tenantId);
  return { ok: true, links: { google: settings.google_review_url, facebook: settings.facebook_review_url } };
}

/** Draft a review reply. The AI call runs outside any database transaction. */
export async function suggestReviewReplyFlow(
  tenantId: string,
  id: string,
  modelId?: string | null,
): Promise<{ draft: string; model: string }> {
  const info = await withTenant(tenantId, async (c) => {
    const res = await c.query('select * from review_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
    const row = res.rows[0];
    if (!row) throw new DomainError('not_found', 404, 'Review request not found.');
    if (!row.feedback) throw new DomainError('no_feedback', 422, 'This customer has not left written feedback yet.');
    return {
      rating: row.rating ?? 'unknown',
      feedback: String(row.feedback),
      agency: await tenantName(c, tenantId),
      cfg: await getGrowthProviderConfig(c, tenantId),
    };
  });
  const result = await tenantAiDraft(
    info.cfg,
    'Write a short, warm public reply from the insurance agency to a customer review. 2 to 4 sentences. Thank the customer, ' +
      'never confirm policy details or promises, never give medical or legal advice, and never ask for private information in the reply. ' +
      'If the review is negative, invite the customer to call the office. Reply in the language of the review. Return only the reply text.',
    `Agency: ${info.agency}\nRating: ${info.rating} out of 5\nReview: ${info.feedback}`,
    modelId,
  );
  await withTenant(tenantId, (c) => c.query('update review_requests set ai_reply = $1 where id = $2 and tenant_id = $3', [result.text, id, tenantId]));
  return { draft: result.text, model: result.model };
}

// ---------- social planner ----------

export interface SocialPost {
  id: string;
  channel: SocialChannel;
  body: string;
  link_url: string | null;
  media_url: string | null;
  status: string;
  scheduled_at: string | null;
  published_at: string | null;
  external_id: string | null;
  error: string | null;
  created_at: string;
}

function mapSocial(r: Record<string, any>): SocialPost {
  return {
    id: String(r.id),
    channel: String(r.channel) as SocialChannel,
    body: String(r.body ?? ''),
    link_url: (r.link_url as string | null) ?? null,
    media_url: (r.media_url as string | null) ?? null,
    status: String(r.status),
    scheduled_at: (r.scheduled_at as string | null) ?? null,
    published_at: (r.published_at as string | null) ?? null,
    external_id: (r.external_id as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    created_at: String(r.created_at),
  };
}

export async function listSocialPosts(client: Db, tenantId: string): Promise<SocialPost[]> {
  const res = await client.query('select * from social_posts where tenant_id = $1 order by created_at desc limit 200', [tenantId]);
  return res.rows.map(mapSocial);
}

export const socialPostSchema = z.object({
  channel: z.enum(SOCIAL_CHANNELS),
  body: z.string().trim().min(1).max(5000),
  link_url: z.string().trim().max(1000).optional().nullable(),
  media_url: z.string().trim().max(1000).optional().nullable(),
  scheduled_at: z.string().trim().max(40).optional().nullable(),
  publish_now: z.boolean().optional(),
});

function cleanUrlField(v: string | null | undefined): string | null {
  if (!v || !v.trim()) return null;
  return /^https?:\/\//i.test(v.trim()) ? v.trim() : null;
}

function parseScheduled(v: string | null | undefined): string | null {
  if (!v || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function createSocialPost(
  client: Db,
  tenantId: string,
  input: z.infer<typeof socialPostSchema>,
  userId: string | null,
  ip?: string | null,
  _baseUrl = '',
): Promise<SocialPost> {
  const scheduled = parseScheduled(input.scheduled_at);
  let status = 'draft';
  if (input.publish_now) status = 'queued';
  else if (scheduled) status = new Date(scheduled).getTime() <= Date.now() ? 'queued' : 'scheduled';
  const id = uuid();
  await client.query(
    `insert into social_posts (id, tenant_id, channel, body, link_url, media_url, status, scheduled_at, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
    [id, tenantId, input.channel, input.body, cleanUrlField(input.link_url), cleanUrlField(input.media_url), status, scheduled, userId, nowIso()],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'growth.social_post_created', 'social_post', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ channel: input.channel, status }), ip ?? null],
  );
  const row = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapSocial(row.rows[0]);
}

const socialUpdateSchema = z.object({
  channel: z.enum(SOCIAL_CHANNELS).optional(),
  body: z.string().trim().min(1).max(5000).optional(),
  link_url: z.string().trim().max(1000).optional().nullable(),
  media_url: z.string().trim().max(1000).optional().nullable(),
  scheduled_at: z.string().trim().max(40).optional().nullable(),
});

export async function updateSocialPost(
  client: Db,
  tenantId: string,
  id: string,
  input: z.infer<typeof socialUpdateSchema>,
  _baseUrl = '',
): Promise<SocialPost> {
  const cur = await client.query('select * from social_posts where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Post not found.');
  if (row.status === 'published') throw new DomainError('already_published', 409, 'This post was already published.');
  const scheduled = input.scheduled_at === undefined ? (row.scheduled_at as string | null) : parseScheduled(input.scheduled_at);
  const body = input.body ?? String(row.body);
  const channel = input.channel ?? String(row.channel);
  const link = input.link_url === undefined ? (row.link_url as string | null) : cleanUrlField(input.link_url);
  const media = input.media_url === undefined ? (row.media_url as string | null) : cleanUrlField(input.media_url);
  let status = String(row.status);
  if (status === 'draft' || status === 'scheduled' || status === 'failed') {
    status = scheduled ? (new Date(scheduled).getTime() <= Date.now() ? 'queued' : 'scheduled') : 'draft';
  }
  await client.query(
    `update social_posts set channel = $2, body = $3, link_url = $4, media_url = $5, scheduled_at = $6, status = $7, error = null, updated_at = $8
      where id = $1 and tenant_id = $9`,
    [id, channel, body, link, media, scheduled, status, nowIso(), tenantId],
  );
  const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapSocial(next.rows[0]);
}

export async function deleteSocialPost(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('delete from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Post not found.');
  return { ok: true };
}

function safeTokenMatch(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Resolve the agency that owns a social worker token. Worker tokens are per agency. */
export async function resolveSocialWorkerTenant(token: unknown): Promise<{ tenantId: string | null; configured: boolean }> {
  const raw = typeof token === 'string' ? token.trim() : '';
  const res = await withTenant(config.tenantId, (c) =>
    c.query("select tenant_id, social_worker_token from growth_settings where social_worker_token is not null and social_worker_token <> ''"),
  );
  for (const row of res.rows) {
    if (raw && safeTokenMatch(String(row.social_worker_token ?? ''), raw)) {
      return { tenantId: String(row.tenant_id), configured: true };
    }
  }
  const envToken = process.env.SOCIAL_WORKER_TOKEN?.trim() ?? '';
  if (raw && envToken && safeTokenMatch(envToken, raw)) return { tenantId: config.tenantId, configured: true };
  return { tenantId: null, configured: res.rows.length > 0 || Boolean(envToken) };
}

export function socialStatus(cfg: GrowthProviderConfig) {
  return {
    postiz_configured: Boolean(cfg.postizKey && cfg.postizUrl),
    ayrshare_configured: Boolean(cfg.ayrshareKey),
    webhook_configured: Boolean(cfg.socialUrl),
    worker_configured: Boolean(cfg.socialWorkerToken),
  };
}

type SocialPublishResult = { ok: boolean; externalId: string | null; errorText: string };

type PreparedSocialPublish =
  | { kind: 'done'; post: SocialPost }
  | { kind: 'webhook'; post: SocialPost; webhook: string; token: string }
  | { kind: 'postiz'; post: SocialPost; apiBase: string; apiKey: string }
  | { kind: 'ayrshare'; post: SocialPost; apiKey: string }
  | { kind: 'worker'; post: SocialPost };

const AYRSHARE_API = 'https://api.ayrshare.com/api';
const AYRSHARE_PLATFORM: Record<SocialChannel, string> = {
  facebook: 'facebook',
  instagram: 'instagram',
  linkedin: 'linkedin',
  google_business: 'gmb',
  x: 'twitter',
  tiktok: 'tiktok',
  youtube: 'youtube',
};
const AYRSHARE_CHANNEL: Record<string, string> = { gmb: 'google_business', twitter: 'x', google_business: 'google_business', x: 'x' };

function normalizeAyrshareAccounts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    let raw = '';
    if (typeof item === 'string') raw = item;
    else if (item && typeof item === 'object') {
      const row = item as Record<string, unknown>;
      raw = String(row.platform ?? row.network ?? row.name ?? row.channel ?? '');
    }
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const mapped = AYRSHARE_CHANNEL[key] ?? key;
    if (!out.includes(mapped)) out.push(mapped);
  }
  return out;
}

function numberOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

interface AyrshareProfile {
  accounts: string[];
  email: string | null;
  title: string | null;
  postCount: number | null;
  postQuota: number | null;
}

async function fetchAyrshareProfile(apiKey: string): Promise<AyrshareProfile> {
  let res: Response;
  try {
    res = await fetch(`${AYRSHARE_API}/user`, {
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new DomainError('social_connection_failed', 502, 'Could not reach Ayrshare. Try again in a moment.');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new DomainError('social_key_rejected', 422, 'Ayrshare did not accept this API key. Copy the key again from Ayrshare > API Key.');
    }
    throw new DomainError('social_connection_failed', 502, `Ayrshare returned an error (${res.status}). Try again.`);
  }
  if (data.status === 'error') {
    const msg = typeof data.message === 'string' ? data.message.slice(0, 200) : 'Ayrshare rejected the request.';
    throw new DomainError('social_connection_failed', 502, msg);
  }
  const active = normalizeAyrshareAccounts(data.activeSocialAccounts);
  const linked = normalizeAyrshareAccounts(data.linkedSocialAccounts);
  return {
    accounts: active.length > 0 ? active : linked,
    email: typeof data.email === 'string' && data.email ? data.email : null,
    title: typeof data.title === 'string' && data.title ? data.title : null,
    postCount: numberOrNull(data.monthlyPostCount),
    postQuota: numberOrNull(data.monthlyPostQuota),
  };
}

export interface SocialConnectionInfo {
  provider: 'postiz' | 'ayrshare' | 'webhook' | 'worker' | 'none';
  connected: boolean;
  verified: boolean;
  accounts: string[];
  email: string | null;
  title: string | null;
  post_count: number | null;
  post_quota: number | null;
  error: string | null;
}

/** Connection summary for the Social tab. Ayrshare is checked live; the key never leaves the server. */
export async function getSocialConnectionFlow(tenantId: string): Promise<SocialConnectionInfo> {
  const cfg = await providerConfigForTenant(tenantId);
  const empty = { accounts: [] as string[], email: null, title: null, post_count: null, post_quota: null };
  if (cfg.postizKey && cfg.postizUrl) {
    try {
      const apiBase = postizApiBase(cfg.postizUrl);
      const integrations = await fetchPostizIntegrations(apiBase, cfg.postizKey);
      let title = cfg.postizUrl;
      try { title = new URL(cfg.postizUrl).hostname; } catch { /* keep raw value */ }
      return {
        provider: 'postiz', connected: true, verified: true,
        accounts: normalizePostizAccounts(integrations), email: null, title,
        post_count: null, post_quota: null, error: null,
      };
    } catch (e) {
      const msg = e instanceof DomainError ? e.message : 'Could not verify the Postiz connection.';
      return { provider: 'postiz', connected: true, verified: false, ...empty, error: msg };
    }
  }
  if (cfg.ayrshareKey) {
    try {
      const profile = await fetchAyrshareProfile(cfg.ayrshareKey);
      return {
        provider: 'ayrshare', connected: true, verified: true,
        accounts: profile.accounts, email: profile.email, title: profile.title,
        post_count: profile.postCount, post_quota: profile.postQuota, error: null,
      };
    } catch (e) {
      const msg = e instanceof DomainError ? e.message : 'Could not verify the Ayrshare key.';
      return { provider: 'ayrshare', connected: true, verified: false, ...empty, error: msg };
    }
  }
  if (cfg.socialUrl) return { provider: 'webhook', connected: true, verified: true, ...empty, error: null };
  if (cfg.socialWorkerToken) return { provider: 'worker', connected: true, verified: true, ...empty, error: null };
  return { provider: 'none', connected: false, verified: false, ...empty, error: null };
}

async function prepareSocialPublish(
  client: Db,
  tenantId: string,
  id: string,
): Promise<PreparedSocialPublish> {
  const cur = await client.query('select * from social_posts where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Post not found.');
  if (row.status === 'published') return { kind: 'done', post: mapSocial(row) };
  const cfg = await getGrowthProviderConfig(client, tenantId);
  if (cfg.postizKey && cfg.postizUrl) return { kind: 'postiz', post: mapSocial(row), apiBase: postizApiBase(cfg.postizUrl), apiKey: cfg.postizKey };
  if (cfg.ayrshareKey) return { kind: 'ayrshare', post: mapSocial(row), apiKey: cfg.ayrshareKey };
  if (cfg.socialUrl) return { kind: 'webhook', post: mapSocial(row), webhook: cfg.socialUrl, token: cfg.socialToken };
  if (cfg.socialWorkerToken) {
    await client.query("update social_posts set status = 'queued', error = null, updated_at = $1 where id = $2 and tenant_id = $3", [nowIso(), id, tenantId]);
    const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
    return { kind: 'worker', post: mapSocial(next.rows[0]) };
  }
  throw new DomainError('social_not_configured', 409, 'Connect a social account in the Social tab first. You can still save posts as drafts.');
}

/** Network call only. Run this outside a database transaction. */
async function sendSocialWebhook(webhook: string, token: string, post: SocialPost): Promise<SocialPublishResult> {
  let ok = false;
  let errorText = '';
  let externalId: string | null = null;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(webhook, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        post_id: post.id,
        channel: post.channel,
        body: post.body,
        link_url: post.link_url,
        media_url: post.media_url,
        scheduled_at: post.scheduled_at,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      ok = true;
      const text = await res.text().catch(() => '');
      try {
        const j = JSON.parse(text) as { id?: string; post_id?: string };
        externalId = j.id ?? j.post_id ?? null;
      } catch {
        externalId = null;
      }
    } else {
      errorText = `http_${res.status}`;
    }
  } catch {
    errorText = 'network_error';
  }
  return { ok, externalId, errorText };
}

const POSTIZ_KEY_REJECTED = 'Postiz did not accept this API key. Open Postiz, then Settings > API and copy the key again.';
const POSTIZ_CHANNEL: Record<string, SocialChannel> = {
  facebook: 'facebook',
  instagram: 'instagram',
  'instagram-standalone': 'instagram',
  linkedin: 'linkedin',
  'linkedin-page': 'linkedin',
  gmb: 'google_business',
  x: 'x',
  tiktok: 'tiktok',
  youtube: 'youtube',
};

/** Turn a Postiz web address into its public API base. Blocks internal addresses. */
function postizApiBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new DomainError('social_postiz_url', 422, 'Enter your Postiz web address first.');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new DomainError('social_postiz_url', 422, 'Enter a valid web address, for example https://postiz.yourdomain.com.');
  }
  if (url.protocol !== 'https:') {
    throw new DomainError('social_postiz_url', 422, 'Use an https:// address for your Postiz server.');
  }
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' || host === '::1' || host.endsWith('.local') ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new DomainError('social_postiz_url', 422, 'Use a public https:// address for your Postiz server.');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/public/v1')) return `${url.origin}${path}`;
  if (host === 'api.postiz.com') return `${url.origin}/public/v1`;
  return `${url.origin}/api/public/v1`;
}

interface PostizIntegration {
  id: string;
  name: string;
  identifier: string;
  profile: string;
  disabled: boolean;
}

function normalizePostizAccounts(list: PostizIntegration[]): string[] {
  const out: string[] = [];
  for (const item of list) {
    if (item.disabled) continue;
    const mapped = POSTIZ_CHANNEL[item.identifier];
    if (mapped && !out.includes(mapped)) out.push(mapped);
  }
  return out;
}

async function fetchPostizIntegrations(apiBase: string, apiKey: string): Promise<PostizIntegration[]> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}/integrations`, {
      headers: { Authorization: apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new DomainError('social_connection_failed', 502, 'Could not reach your Postiz server. Check the server address and try again.');
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new DomainError('social_key_rejected', 422, POSTIZ_KEY_REJECTED);
    if (res.status === 404) throw new DomainError('social_connection_failed', 502, 'Could not find the Postiz API at this address. Use the full API address, for example https://postiz.example.com/api/public/v1.');
    throw new DomainError('social_connection_failed', 502, `Your Postiz server returned an error (${res.status}). Try again.`);
  }
  const data = await res.json().catch(() => null) as unknown;
  const rows = Array.isArray(data)
    ? data
    : (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).integrations)
      ? (data as Record<string, unknown>).integrations as unknown[]
      : []);
  const out: PostizIntegration[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const id = String(r.id ?? '').trim();
    const identifier = String(r.identifier ?? r.providerIdentifier ?? '').trim();
    if (!id || !identifier) continue;
    out.push({
      id,
      name: String(r.name ?? identifier),
      identifier,
      profile: String(r.profile ?? ''),
      disabled: Boolean(r.disabled),
    });
  }
  return out;
}

function postizSettings(identifier: string, post: SocialPost): Record<string, unknown> {
  const settings: Record<string, unknown> = { __type: identifier };
  if (identifier === 'instagram' || identifier === 'instagram-standalone') settings.post_type = 'post';
  if (identifier === 'x') settings.who_can_reply_post = 'everyone';
  if (identifier === 'linkedin' || identifier === 'linkedin-page') settings.post_as_images_carousel = false;
  if (identifier === 'gmb') {
    settings.topicType = 'STANDARD';
    if (post.link_url) {
      settings.callToActionType = 'LEARN_MORE';
      settings.callToActionUrl = post.link_url;
    }
  }
  if (identifier === 'youtube') {
    const title = (post.body.split('\n')[0] || 'Aqtively post').replace(/\s+/g, ' ').trim().slice(0, 95);
    settings.title = title.length >= 2 ? title : 'Aqtively post';
    settings.type = 'public';
    settings.selfDeclaredMadeForKids = 'no';
  }
  if (identifier === 'tiktok') {
    settings.privacy_level = 'PUBLIC_TO_EVERYONE';
    settings.duet = false;
    settings.stitch = false;
    settings.comment = true;
    settings.autoAddMusic = 'no';
    settings.brand_content_toggle = false;
    settings.brand_organic_toggle = false;
    settings.content_posting_method = 'DIRECT_POST';
  }
  return settings;
}

/** Publish one post through a self-hosted Postiz server. Runs outside a database transaction. */
async function sendPostizPost(apiBase: string, apiKey: string, post: SocialPost): Promise<SocialPublishResult> {
  const headers = { Authorization: apiKey, Accept: 'application/json', 'Content-Type': 'application/json' };
  let integrations: PostizIntegration[];
  try {
    integrations = await fetchPostizIntegrations(apiBase, apiKey);
  } catch (e) {
    return { ok: false, externalId: null, errorText: e instanceof DomainError ? e.message : 'Could not load Postiz channels.' };
  }
  const integration = integrations.find((i) => !i.disabled && POSTIZ_CHANNEL[i.identifier] === post.channel);
  if (!integration) {
    return { ok: false, externalId: null, errorText: `No ${post.channel} account is linked in Postiz. Open Postiz, add the channel, and try again.` };
  }

  let image: { id: string; path: string }[] = [];
  if (post.media_url) {
    let uploadRes: Response;
    try {
      uploadRes = await fetch(`${apiBase}/upload-from-url`, {
        method: 'POST', headers, body: JSON.stringify({ url: post.media_url }), signal: AbortSignal.timeout(30_000),
      });
    } catch {
      return { ok: false, externalId: null, errorText: 'Could not send the media link to Postiz.' };
    }
    const media = (await uploadRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!uploadRes.ok || !media.id || !media.path) {
      const msg = typeof media.message === 'string' && media.message ? media.message : `http_${uploadRes.status}`;
      return { ok: false, externalId: null, errorText: `Postiz could not load the media: ${msg}`.slice(0, 300) };
    }
    image = [{ id: String(media.id), path: String(media.path) }];
  }

  const text = post.link_url && !post.body.includes(post.link_url) ? `${post.body}\n\n${post.link_url}` : post.body;
  const payload = {
    type: 'now',
    date: post.scheduled_at ?? nowIso(),
    shortLink: false,
    tags: [],
    posts: [{
      integration: { id: integration.id },
      value: [{ content: text, image }],
      settings: postizSettings(integration.identifier, post),
    }],
  };

  let res: Response;
  try {
    res = await fetch(`${apiBase}/posts`, {
      method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, externalId: null, errorText: 'network_error' };
  }
  const data = await res.json().catch(() => null) as unknown;
  if (!res.ok) {
    let message = `http_${res.status}`;
    if (data && typeof data === 'object') {
      const d = data as Record<string, unknown>;
      if (typeof d.message === 'string' && d.message) message = d.message;
      else if (Array.isArray(d.message) && d.message.length > 0) message = String(d.message[0]);
      else if (typeof d.error === 'string' && d.error) message = d.error;
    }
    return { ok: false, externalId: null, errorText: message.slice(0, 300) };
  }
  const first = Array.isArray(data) ? data[0] : data;
  const row = first && typeof first === 'object' ? (first as Record<string, unknown>) : null;
  const externalId = row ? (row.postId ?? row.id ?? null) : null;
  return { ok: true, externalId: externalId == null ? null : String(externalId), errorText: '' };
}

/** Publish one post through Ayrshare. Runs outside a database transaction. */
async function sendAyrsharePost(apiKey: string, post: SocialPost): Promise<SocialPublishResult> {
  const text = post.link_url && !post.body.includes(post.link_url) ? `${post.body}\n\n${post.link_url}` : post.body;
  const payload: Record<string, unknown> = {
    post: text,
    platforms: [AYRSHARE_PLATFORM[post.channel]],
  };
  if (post.media_url) payload.mediaUrls = [post.media_url];
  if (post.channel === 'youtube') {
    const title = (post.body.split('\n')[0] || 'Aqtively post').replace(/\s+/g, ' ').trim().slice(0, 95);
    payload.youTubeOptions = { title: title || 'Aqtively post', visibility: 'public' };
  }
  let res: Response;
  try {
    res = await fetch(`${AYRSHARE_API}/post`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, externalId: null, errorText: 'network_error' };
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errs = Array.isArray(data.errors) ? data.errors : [];
    const first = errs[0] && typeof errs[0] === 'object' ? (errs[0] as Record<string, unknown>).message : null;
    const message = typeof first === 'string' && first ? first : typeof data.message === 'string' && data.message ? data.message : `http_${res.status}`;
    return { ok: false, externalId: null, errorText: message.slice(0, 300) };
  }
  const errors = Array.isArray(data.errors) ? data.errors : [];
  const postIds = Array.isArray(data.postIds) ? data.postIds : [];
  if (data.status === 'error' || (errors.length > 0 && postIds.length === 0) || postIds.length === 0) {
    const first = errors[0] && typeof errors[0] === 'object' ? (errors[0] as Record<string, unknown>).message : null;
    const message = typeof first === 'string' && first ? first : typeof data.message === 'string' && data.message ? data.message : 'Ayrshare did not publish the post.';
    return { ok: false, externalId: null, errorText: message.slice(0, 300) };
  }
  const firstPost = postIds[0] && typeof postIds[0] === 'object' ? (postIds[0] as Record<string, unknown>) : null;
  const externalId = data.id ?? firstPost?.id ?? firstPost?.postId ?? firstPost?.postUrl ?? null;
  return { ok: true, externalId: externalId == null ? null : String(externalId), errorText: '' };
}

async function finishSocialPublish(client: Db, tenantId: string, id: string, result: SocialPublishResult): Promise<{ post: SocialPost; error: string | null }> {
  if (result.ok) {
    await client.query(
      "update social_posts set status = 'published', published_at = $1, external_id = $2, error = null, updated_at = $1 where id = $3 and tenant_id = $4",
      [nowIso(), result.externalId, id, tenantId],
    );
  } else {
    await client.query(
      "update social_posts set status = 'failed', error = $1, updated_at = $2 where id = $3 and tenant_id = $4",
      [result.errorText, nowIso(), id, tenantId],
    );
  }
  const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  return { post: mapSocial(next.rows[0]), error: result.ok ? null : result.errorText };
}

/** Publish one post. Each database step is short; the provider call runs outside any transaction. */
export async function publishSocialPostFlow(tenantId: string, id: string): Promise<SocialPost> {
  const prepared = await withTenant(tenantId, (c) => prepareSocialPublish(c, tenantId, id));
  if (prepared.kind === 'done' || prepared.kind === 'worker') return prepared.post;
  const result = prepared.kind === 'postiz'
    ? await sendPostizPost(prepared.apiBase, prepared.apiKey, prepared.post)
    : prepared.kind === 'ayrshare'
      ? await sendAyrsharePost(prepared.apiKey, prepared.post)
      : await sendSocialWebhook(prepared.webhook, prepared.token, prepared.post);
  const out = await withTenant(tenantId, (c) => finishSocialPublish(c, tenantId, id, result));
  if (out.error !== null) {
    const message = prepared.kind === 'postiz'
      ? `Postiz could not publish this post: ${out.error}. Check your linked account in Postiz.`
      : prepared.kind === 'ayrshare'
        ? `Ayrshare could not publish this post: ${out.error}. Open Ayrshare to check your linked account and permissions.`
        : `The social webhook failed (${out.error}). Check your social webhook settings in Connections.`;
    throw new DomainError('social_publish_failed', 502, message);
  }
  return out.post;
}

/** Timer hook: publish due posts when Ayrshare or a webhook is configured. Worker tokens use the claim routes instead. */
export async function processDueSocialPosts(tenantId: string): Promise<number> {
  const cfg = await providerConfigForTenant(tenantId);
  if (!cfg.socialUrl && !cfg.ayrshareKey && !(cfg.postizKey && cfg.postizUrl)) return 0;
  const due = await withTenant(tenantId, (c) =>
    c.query(
      "select id from social_posts where tenant_id = $1 and status = 'scheduled' and scheduled_at is not null and scheduled_at <= $2 order by scheduled_at asc limit 10",
      [tenantId, nowIso()],
    ),
  );
  let done = 0;
  for (const row of due.rows) {
    try {
      await publishSocialPostFlow(tenantId, String(row.id));
      done += 1;
    } catch {
      // The post is marked failed with its error; keep going.
    }
  }
  return done;
}

export async function claimSocialPost(client: Db, tenantId: string, workerId: string): Promise<{ post: SocialPost | null }> {
  const res = await client.query(
    `select * from social_posts
      where tenant_id = $1 and (status = 'queued' or (status = 'scheduled' and scheduled_at is not null and scheduled_at <= $2))
      order by coalesce(scheduled_at, created_at) asc limit 1`,
    [tenantId, nowIso()],
  );
  const row = res.rows[0];
  if (!row) return { post: null };
  await client.query(
    "update social_posts set status = 'claimed', error = $1, updated_at = $2 where id = $3 and tenant_id = $4",
    [`claimed by ${workerId}`, nowIso(), row.id, tenantId],
  );
  const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [row.id, tenantId]);
  return { post: mapSocial(next.rows[0]) };
}

export async function completeSocialPost(
  client: Db,
  tenantId: string,
  id: string,
  input: { external_id?: string | null; error?: string | null; ok: boolean },
): Promise<SocialPost> {
  const cur = await client.query('select * from social_posts where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Post not found.');
  if (input.ok) {
    await client.query(
      "update social_posts set status = 'published', published_at = $1, external_id = $2, error = null, updated_at = $1 where id = $3 and tenant_id = $4",
      [nowIso(), input.external_id ?? null, id, tenantId],
    );
  } else {
    await client.query(
      "update social_posts set status = 'failed', error = $1, updated_at = $2 where id = $3 and tenant_id = $4",
      [input.error ?? 'worker_failed', nowIso(), id, tenantId],
    );
  }
  const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapSocial(next.rows[0]);
}

export const socialDraftSchema = z.object({
  topic: z.string().trim().min(3).max(500),
  channel: z.enum(SOCIAL_CHANNELS),
  count: z.coerce.number().int().min(1).max(5).optional(),
  model: z.string().trim().max(100).optional().nullable(),
});

export async function draftSocialPosts(
  tenantId: string,
  input: z.infer<typeof socialDraftSchema>,
): Promise<{ posts: { body: string }[]; model: string }> {
  const count = input.count ?? 3;
  const cfg = await providerConfigForTenant(tenantId);
  const { obj, model } = await tenantAiDraftJson(
    cfg,
    'You write social media posts for a licensed US life-insurance agency. Never promise rates or approval, never invent carrier facts or testimonials, ' +
      'and never give legal, tax or medical advice. Return ONLY JSON in this shape: {"posts":[{"body":"..."}]}. ' +
      'Each post is short, useful and friendly. No hashtags spam; at most 3 relevant hashtags.',
    `Channel: ${input.channel}\nNumber of posts: ${count}\nTopic: ${input.topic}`,
    input.model ?? null,
  );
  const raw = Array.isArray(obj.posts) ? obj.posts : [];
  const posts = raw
    .map((p) => (p && typeof p === 'object' && typeof (p as { body?: unknown }).body === 'string' ? String((p as { body: string }).body).trim() : ''))
    .filter(Boolean)
    .slice(0, count)
    .map((body) => ({ body: body.slice(0, 5000) }));
  return { posts, model };
}

// ---------- landing pages ----------

export interface LandingPage {
  id: string;
  slug: string;
  title: string;
  headline: string;
  subheadline: string;
  body: string;
  cta_label: string;
  fields_json: Record<string, unknown>;
  thank_you: string;
  accent_color: string;
  published: boolean;
  views: number;
  submissions: number;
  created_at: string;
  updated_at: string;
}

function parseObj(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function mapLanding(r: Record<string, any>): LandingPage {
  return {
    id: String(r.id),
    slug: String(r.slug ?? r.path ?? ''),
    title: String(r.title ?? r.name ?? ''),
    headline: String(r.headline ?? ''),
    subheadline: String(r.subheadline ?? ''),
    body: String(r.body ?? ''),
    cta_label: String(r.cta_label ?? 'Get my free quote'),
    fields_json: parseObj(r.fields_json),
    thank_you: String(r.thank_you ?? ''),
    accent_color: String(r.accent_color ?? '#1f4fd1'),
    published: Boolean(r.published),
    views: Number(r.views ?? 0),
    submissions: Number(r.submissions ?? 0),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at ?? r.created_at),
  };
}

export async function listLandingPages(client: Db, tenantId: string): Promise<LandingPage[]> {
  const res = await client.query('select * from landing_pages where tenant_id = $1 and slug is not null order by created_at desc limit 100', [tenantId]);
  return res.rows.map(mapLanding);
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/;

export const landingPageSchema = z.object({
  slug: z.string().trim().min(3).max(60).transform((s) => s.toLowerCase()),
  title: z.string().trim().min(1).max(160),
  headline: z.string().trim().max(200).optional(),
  subheadline: z.string().trim().max(400).optional(),
  body: z.string().trim().max(8000).optional(),
  cta_label: z.string().trim().max(80).optional(),
  thank_you: z.string().trim().max(500).optional(),
  accent_color: z.string().trim().max(20).optional(),
  fields_json: z.record(z.string(), z.unknown()).optional(),
  published: z.boolean().optional(),
});

const DEFAULT_FIELDS: Record<string, unknown> = { show_phone: true, show_city: true, show_state: true, show_zip: true, show_product: true, show_message: false };

export async function createLandingPage(
  client: Db,
  tenantId: string,
  input: z.infer<typeof landingPageSchema>,
  _userId: string | null,
): Promise<LandingPage> {
  if (!SLUG_RE.test(input.slug)) throw new DomainError('invalid_slug', 422, 'Use lowercase letters, numbers and dashes for the page address.');
  // One public page per address across all agencies, so /s/:slug is always clear.
  const exists = await client.query('select id from landing_pages where slug = $1 limit 1', [input.slug]);
  if (exists.rows[0]) throw new DomainError('slug_in_use', 409, 'Another landing page already uses this address.');
  const id = uuid();
  const now = nowIso();
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(input.accent_color ?? '') ? input.accent_color! : '#1f4fd1';
  await client.query(
    `insert into landing_pages (id, tenant_id, name, path, slug, title, headline, subheadline, body, cta_label, fields_json,
       thank_you, accent_color, published, views, submissions, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 0, 0, $15, $15)`,
    [
      id, tenantId, input.title, input.slug, input.slug, input.title, input.headline ?? '', input.subheadline ?? '', input.body ?? '',
      input.cta_label || 'Get my free quote', JSON.stringify({ ...DEFAULT_FIELDS, ...(input.fields_json ?? {}) }),
      input.thank_you || 'Thank you! We will contact you soon.', accent, input.published ? 1 : 0, now,
    ],
  );
  const row = await client.query('select * from landing_pages where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapLanding(row.rows[0]);
}

const landingUpdateSchema = landingPageSchema.partial();

export async function updateLandingPage(
  client: Db,
  tenantId: string,
  id: string,
  input: z.infer<typeof landingUpdateSchema>,
): Promise<LandingPage> {
  const cur = await client.query('select * from landing_pages where id = $1 and tenant_id = $2 and slug is not null limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Landing page not found.');
  const page = mapLanding(row);
  const slug = input.slug ?? page.slug;
  if (!SLUG_RE.test(slug)) throw new DomainError('invalid_slug', 422, 'Use lowercase letters, numbers and dashes for the page address.');
  if (slug !== page.slug) {
    const dup = await client.query('select id from landing_pages where slug = $1 and id <> $2 limit 1', [slug, id]);
    if (dup.rows[0]) throw new DomainError('slug_in_use', 409, 'Another landing page already uses this address.');
  }
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(input.accent_color ?? '') ? input.accent_color! : page.accent_color;
  await client.query(
    `update landing_pages set name = $2, path = $3, slug = $4, title = $5, headline = $6, subheadline = $7, body = $8,
       cta_label = $9, fields_json = $10, thank_you = $11, accent_color = $12, published = $13, updated_at = $14
     where id = $1 and tenant_id = $15`,
    [
      id,
      input.title ?? page.title,
      slug,
      slug,
      input.title ?? page.title,
      input.headline ?? page.headline,
      input.subheadline ?? page.subheadline,
      input.body ?? page.body,
      input.cta_label ?? page.cta_label,
      JSON.stringify(input.fields_json === undefined ? page.fields_json : { ...DEFAULT_FIELDS, ...input.fields_json }),
      input.thank_you ?? page.thank_you,
      accent,
      (input.published ?? page.published) ? 1 : 0,
      nowIso(),
      tenantId,
    ],
  );
  const next = await client.query('select * from landing_pages where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapLanding(next.rows[0]);
}

export async function deleteLandingPage(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('delete from landing_pages where id = $1 and tenant_id = $2 and slug is not null', [id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Landing page not found.');
  return { ok: true };
}

export async function getPublicLandingPage(client: Db, tenantId: string, slug: string) {
  const res = await client.query('select * from landing_pages where tenant_id = $1 and slug = $2 and published = 1 limit 1', [tenantId, slug]);
  if (!res.rows[0]) return null;
  await client.query('update landing_pages set views = views + 1 where id = $1 and tenant_id = $2', [res.rows[0].id, tenantId]);
  const brand = await getBranding(client, tenantId);
  return { page: mapLanding(res.rows[0]), brand };
}

export const landingSubmitSchema = z.object({
  first_name: z.string().trim().min(1).max(120),
  last_name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(320).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  city: z.string().trim().max(120).optional().nullable(),
  state: z.string().trim().max(2).optional().nullable(),
  zip: z.string().trim().max(12).optional().nullable(),
  product_interest: z.enum(PRODUCTS).optional().nullable(),
  language: z.enum(['en', 'es']).optional(),
  consent: z.boolean().optional(),
  // Spam trap: real visitors never see or fill this field.
  website: z.string().max(200).optional().nullable(),
});

export async function submitLandingPage(
  client: Db,
  tenantId: string,
  slug: string,
  input: z.infer<typeof landingSubmitSchema>,
  opts: { ip?: string | null; userAgent?: string | null } = {},
): Promise<{ ok: true; lead_id: string; thank_you: string }> {
  const res = await client.query('select * from landing_pages where tenant_id = $1 and slug = $2 and published = 1 limit 1', [tenantId, slug]);
  const page = res.rows[0];
  if (!page) throw new DomainError('not_found', 404, 'Landing page not found.');
  if (!input.email && !input.phone) throw new DomainError('contact_required', 422, 'Enter an email or a phone number.');
  if (input.consent !== true) {
    throw new DomainError('consent_required', 422, 'Please agree to be contacted before you submit.');
  }
  const thankYou = String(page.thank_you || 'Thank you! We will contact you soon.');
  // Spam trap: pretend success and do not create a lead.
  if (input.website && input.website.trim()) {
    return { ok: true, lead_id: '', thank_you: thankYou };
  }
  // Double-submit guard: the same email or phone in the last 2 minutes returns the same lead.
  const emailNorm = input.email ? normalizeEmail(input.email) : null;
  const phoneNorm = input.phone ? normalizePhone(input.phone) : null;
  if (emailNorm || phoneNorm) {
    const dup = await client.query(
      `select l.id from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null and l.first_seen_at >= $2
          and (($3 is not null and p.email_normalized = $3) or ($4 is not null and p.phone_e164 = $4))
        order by l.first_seen_at desc limit 1`,
      [tenantId, new Date(Date.now() - 2 * 60_000).toISOString(), emailNorm, phoneNorm],
    );
    if (dup.rows[0]) return { ok: true, lead_id: String(dup.rows[0].id), thank_you: thankYou };
  }
  await client.query(
    `insert into lead_sources (id, tenant_id, source_key, label, channel)
     values ($1, $2, 'landing_page', 'Landing page', 'website')
     on conflict (tenant_id, source_key) do nothing`,
    [uuid(), tenantId],
  );
  const owner = await client.query(
    "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
    [tenantId],
  );
  const consent = input.consent
    ? [{ channel: 'call' as const, purpose: 'service' as const, status: 'granted' as const, text: 'I agree to be contacted about my request.', source: 'landing_page' }]
    : undefined;
  const created = await createLead(
    client,
    tenantId,
    {
      first_name: input.first_name,
      last_name: input.last_name,
      email: input.email || undefined,
      phone: input.phone || undefined,
      city: input.city || undefined,
      state: input.state ? (input.state.toUpperCase() as never) : undefined,
      zip: input.zip || undefined,
      product_interest: input.product_interest ?? undefined,
      language: input.language,
      attribution: { landing_page_url: `/s/${slug}`, utm_source: 'landing_page' },
      consent,
      metadata: { landing_page: slug },
    },
    {
      sourceKey: 'landing_page',
      assignedUserId: owner.rows[0]?.id ?? null,
      actorType: 'api',
      ip: opts.ip ?? null,
      userAgent: opts.userAgent ?? null,
    },
  );
  await client.query('update landing_pages set submissions = submissions + 1 where id = $1 and tenant_id = $2', [page.id, tenantId]);
  await enrollLeadInTriggerWorkflows(client, tenantId, 'new_lead', created.leadId).catch(() => 0);
  return { ok: true, lead_id: created.leadId, thank_you: String(page.thank_you || 'Thank you! We will contact you soon.') };
}

export function renderLandingHtml(page: LandingPage, brand: { brand_name: string; color_primary: string; logo_url?: string | null }): string {
  const accent = page.accent_color || brand.color_primary || '#1f4fd1';
  const f = page.fields_json;
  const showPhone = f.show_phone !== false;
  const showCity = f.show_city !== false;
  const showState = f.show_state !== false;
  const showZip = f.show_zip !== false;
  const showProduct = f.show_product !== false;
  const productOptions = PRODUCTS.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p.replace(/_/g, ' '))}</option>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(page.title)} — ${escapeHtml(brand.brand_name)}</title>
<style>
  *{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#13203a;background:#f5f7fb;line-height:1.5}
  .bar{display:flex;align-items:center;gap:10px;padding:16px 22px;background:#fff;border-bottom:1px solid #e4e9f2}
  .bar b{font-size:16px}.wrap{max-width:1040px;margin:0 auto;padding:36px 20px;display:grid;grid-template-columns:1.15fr .85fr;gap:28px;align-items:start}
  .hero h1{font-size:40px;line-height:1.1;margin:0 0 12px;letter-spacing:-1px}.hero p.sub{font-size:18px;color:#4a5872;margin:0 0 16px}
  .hero .body{white-space:pre-line;color:#33405a}.card{background:#fff;border:1px solid #e4e9f2;border-radius:18px;padding:22px;box-shadow:0 20px 45px -30px rgba(15,30,61,.45)}
  label{display:block;font-size:12px;font-weight:700;color:#3d4a63;margin:10px 0 4px}
  input,select,textarea{width:100%;padding:10px 12px;border:1px solid #d4dbe8;border-radius:10px;font-size:14px;font-family:inherit}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:10px}.consent{display:flex;gap:8px;align-items:flex-start;font-size:12px;color:#4a5872;margin:12px 0}
  button{width:100%;margin-top:12px;padding:12px;border:0;border-radius:11px;background:${escapeHtml(accent)};color:#fff;font-size:15px;font-weight:700;cursor:pointer}
  .msg{margin-top:12px;font-size:14px;padding:10px;border-radius:10px;display:none}.msg.ok{display:block;background:#e6f6ec;color:#1c5c37}.msg.err{display:block;background:#fdeaea;color:#8f1d14}
  @media(max-width:820px){.wrap{grid-template-columns:1fr}.hero h1{font-size:30px}}
</style></head><body>
<div class="bar"><b>${escapeHtml(brand.brand_name)}</b></div>
<div class="wrap">
  <div class="hero">
    <h1>${escapeHtml(page.headline || page.title)}</h1>
    ${page.subheadline ? `<p class="sub">${escapeHtml(page.subheadline)}</p>` : ''}
    ${page.body ? `<div class="body">${escapeHtml(page.body)}</div>` : ''}
  </div>
  <form class="card" id="lp-form">
    <div class="row"><div><label>First name</label><input name="first_name" required maxlength="120"></div>
    <div><label>Last name</label><input name="last_name" required maxlength="120"></div></div>
    <label>Email</label><input name="email" type="email" maxlength="320">
    ${showPhone ? '<label>Phone</label><input name="phone" type="tel" maxlength="40">' : ''}
    ${showCity || showState || showZip ? '<div class="row">' + (showCity ? '<div><label>City</label><input name="city" maxlength="120"></div>' : '') + (showState ? '<div><label>State (2 letters)</label><input name="state" maxlength="2"></div>' : '') + (showZip ? '<div><label>ZIP</label><input name="zip" maxlength="12"></div>' : '') + '</div>' : ''}
    ${showProduct ? `<label>What do you need help with?</label><select name="product_interest"><option value="">Select one</option>${productOptions}</select>` : ''}
    <label class="consent"><input type="checkbox" name="consent" required style="width:auto;margin-top:3px"> I agree to be contacted by ${escapeHtml(brand.brand_name)} about my request.</label>
    <div style="position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
    <button type="submit">${escapeHtml(page.cta_label || 'Get my free quote')}</button>
    <div class="msg" id="lp-msg"></div>
  </form>
</div>
<script>
(function(){var f=document.getElementById('lp-form'),m=document.getElementById('lp-msg');
f.addEventListener('submit',function(e){e.preventDefault();m.className='msg';m.textContent='';
var fd=new FormData(f),o={};fd.forEach(function(v,k){o[k]=v});o.consent=!!o.consent;
if(!o.consent){m.className='msg err';m.textContent='Please agree to be contacted before you submit.';return;}
fetch('/api/v1/sites/${encodeURIComponent(page.slug)}/submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(o)})
.then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
.then(function(res){if(res.ok){m.className='msg ok';m.textContent=res.j.thank_you||'Thank you!';f.reset();}
else{m.className='msg err';m.textContent=(res.j&&res.j.message)||'Please check the form and try again.';}})
.catch(function(){m.className='msg err';m.textContent='Network error. Please try again.';});});})();
</script>
</body></html>`;
}

// ---------- products and payments ----------

export interface GrowthProduct {
  id: string;
  name: string;
  description: string;
  amount_cents: number;
  currency: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

function mapProduct(r: Record<string, any>): GrowthProduct {
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    description: String(r.description ?? ''),
    amount_cents: Number(r.amount_cents ?? 0),
    currency: String(r.currency ?? 'usd'),
    active: Boolean(r.active),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at ?? r.created_at),
  };
}

export const growthProductSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).optional().default(''),
  amount_cents: z.coerce.number().int().min(50).max(10_000_000),
  currency: z.string().trim().min(3).max(3).regex(/^[a-zA-Z]{3}$/).optional().default('usd'),
  active: z.boolean().optional().default(true),
});

export const growthProductUpdateSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).optional(),
  amount_cents: z.coerce.number().int().min(50).max(10_000_000).optional(),
  currency: z.string().trim().min(3).max(3).regex(/^[a-zA-Z]{3}$/).optional(),
  active: z.boolean().optional(),
});

export async function listProducts(client: Db, tenantId: string): Promise<GrowthProduct[]> {
  const res = await client.query('select * from growth_products where tenant_id = $1 order by active desc, created_at desc limit 200', [tenantId]);
  return res.rows.map(mapProduct);
}

export async function createProduct(
  client: Db,
  tenantId: string,
  input: z.infer<typeof growthProductSchema>,
  userId: string | null,
): Promise<GrowthProduct> {
  const id = uuid();
  const now = nowIso();
  await client.query(
    `insert into growth_products (id, tenant_id, name, description, amount_cents, currency, active, created_by, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
    [id, tenantId, input.name, input.description ?? '', input.amount_cents, (input.currency || 'usd').toLowerCase(), input.active === false ? 0 : 1, userId, now],
  );
  const row = await client.query('select * from growth_products where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapProduct(row.rows[0]);
}

export async function updateProduct(
  client: Db,
  tenantId: string,
  id: string,
  input: z.infer<typeof growthProductUpdateSchema>,
): Promise<GrowthProduct> {
  const cur = await client.query('select * from growth_products where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Product not found.');
  const p = mapProduct(cur.rows[0]);
  await client.query(
    'update growth_products set name = $3, description = $4, amount_cents = $5, currency = $6, active = $7, updated_at = $8 where id = $1 and tenant_id = $2',
    [id, tenantId, input.name ?? p.name, input.description ?? p.description, input.amount_cents ?? p.amount_cents,
      (input.currency ?? p.currency).toLowerCase(), (input.active ?? p.active) ? 1 : 0, nowIso()],
  );
  const next = await client.query('select * from growth_products where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapProduct(next.rows[0]);
}

export async function deleteProduct(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('update growth_products set active = 0, updated_at = $1 where id = $2 and tenant_id = $3', [nowIso(), id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Product not found.');
  return { ok: true };
}

export interface PaymentRequest {
  id: string;
  lead_id: string | null;
  product_id: string | null;
  customer_name: string;
  customer_email: string | null;
  description: string;
  amount_cents: number;
  currency: string;
  status: string;
  token: string;
  stripe_session_id: string | null;
  stripe_checkout_url: string | null;
  paid_at: string | null;
  created_at: string;
}

function mapPayment(r: Record<string, any>): PaymentRequest {
  return {
    id: String(r.id),
    lead_id: (r.lead_id as string | null) ?? null,
    product_id: (r.product_id as string | null) ?? null,
    customer_name: String(r.customer_name ?? ''),
    customer_email: (r.customer_email as string | null) ?? null,
    description: String(r.description ?? ''),
    amount_cents: Number(r.amount_cents ?? 0),
    currency: String(r.currency ?? 'usd'),
    status: String(r.status),
    token: String(r.token),
    stripe_session_id: (r.stripe_session_id as string | null) ?? null,
    stripe_checkout_url: (r.stripe_checkout_url as string | null) ?? null,
    paid_at: (r.paid_at as string | null) ?? null,
    created_at: String(r.created_at),
  };
}

export async function listPayments(client: Db, tenantId: string): Promise<PaymentRequest[]> {
  const res = await client.query('select * from payment_requests where tenant_id = $1 order by created_at desc limit 200', [tenantId]);
  return res.rows.map(mapPayment);
}

export const paymentCreateSchema = z.object({
  lead_id: z.string().trim().max(64).optional().nullable(),
  product_id: z.string().trim().max(64).optional().nullable(),
  customer_name: z.string().trim().max(160).optional().nullable(),
  customer_email: z.string().trim().max(320).optional().nullable(),
  description: z.string().trim().max(300).optional().nullable(),
  amount_cents: z.coerce.number().int().min(50).max(10_000_000).optional().nullable(),
  currency: z.string().trim().min(3).max(3).optional(),
  create_checkout: z.boolean().optional(),
}).refine((v) => Boolean(v.product_id) || (Boolean(v.description && v.description.trim()) && typeof v.amount_cents === 'number'), {
  message: 'Choose a product or enter a description and an amount.',
});

/** Network call only. Run this outside a database transaction so a slow Stripe reply cannot lock writes. */
export async function createStripeCheckoutSession(
  payment: PaymentRequest,
  tenantId: string,
  baseUrl: string,
): Promise<{ id: string; url: string }> {
  const cfg = await providerConfigForTenant(tenantId);
  const key = cfg.stripeKey;
  if (!key) throw new DomainError('stripe_not_configured', 409, 'Add your Stripe secret key in Growth settings to take card payments online.');
  const origin = (baseUrl || '').replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('success_url', `${origin}/pay/${payment.token}?paid=1`);
  params.set('cancel_url', `${origin}/pay/${payment.token}`);
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', payment.currency);
  params.set('line_items[0][price_data][unit_amount]', String(payment.amount_cents));
  params.set('line_items[0][price_data][product_data][name]', payment.description.slice(0, 250));
  if (payment.customer_email) params.set('customer_email', payment.customer_email);
  params.set('metadata[payment_request_id]', payment.id);
  params.set('metadata[tenant_id]', tenantId);
  let data: { id?: string; url?: string; error?: { message?: string } };
  try {
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(20_000),
    });
    data = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
    if (!res.ok || !data.id || !data.url) {
      throw new DomainError('stripe_error', 502, data.error?.message || 'Stripe did not create a checkout session.');
    }
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError('stripe_error', 502, 'Could not reach Stripe. Try again.');
  }
  return { id: data.id, url: data.url };
}

export async function saveStripeCheckout(client: Db, tenantId: string, id: string, sessionId: string, url: string): Promise<PaymentRequest> {
  await client.query(
    'update payment_requests set stripe_session_id = $1, stripe_checkout_url = $2, updated_at = $3 where id = $4 and tenant_id = $5',
    [sessionId, url, nowIso(), id, tenantId],
  );
  const row = await client.query('select * from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapPayment(row.rows[0]);
}

export async function deletePaymentRequest(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  await client.query('delete from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return { ok: true };
}

export async function createPaymentRequest(
  client: Db,
  tenantId: string,
  input: z.infer<typeof paymentCreateSchema>,
  userId: string | null,
  ip?: string | null,
  _baseUrl = '',
): Promise<PaymentRequest> {
  let name = String(input.customer_name ?? '').trim();
  let email = String(input.customer_email ?? '').trim();
  let leadId: string | null = input.lead_id?.trim() || null;
  if (leadId) {
    const lead = await client.query(
      `select l.id, p.first_name, p.last_name, p.email
         from leads l join persons p on p.id = l.person_id
        where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
      [leadId, tenantId],
    );
    if (!lead.rows[0]) throw new DomainError('not_found', 404, 'Lead not found.');
    name = name || `${lead.rows[0].first_name ?? ''} ${lead.rows[0].last_name ?? ''}`.trim();
    email = email || String(lead.rows[0].email ?? '').trim();
  } else {
    leadId = null;
  }
  if (!name) throw new DomainError('name_required', 422, 'Add the customer name.');
  let emailNorm: string | null = null;
  if (email) {
    if (!isEmail(email)) throw new DomainError('invalid_email', 422, 'Add a valid customer email.');
    emailNorm = normalizeEmail(email);
  }
  let description = String(input.description ?? '').trim();
  let amountCents = input.amount_cents ?? null;
  let currency = /^[a-z]{3}$/i.test(input.currency ?? 'usd') ? (input.currency ?? 'usd').toLowerCase() : 'usd';
  const productId = input.product_id?.trim() || null;
  if (productId) {
    const prod = await client.query('select * from growth_products where id = $1 and tenant_id = $2 and active = 1 limit 1', [productId, tenantId]);
    if (!prod.rows[0]) throw new DomainError('product_not_found', 404, 'Product not found or not active.');
    const p = mapProduct(prod.rows[0]);
    if (!description) description = [p.name, p.description].filter(Boolean).join(' — ').slice(0, 300);
    if (amountCents === null) amountCents = p.amount_cents;
    if (!input.currency) currency = p.currency;
  }
  if (!description) throw new DomainError('description_required', 422, 'Add a payment description.');
  if (amountCents === null || !Number.isFinite(amountCents) || amountCents < 50) {
    throw new DomainError('amount_required', 422, 'Add a valid amount.');
  }
  if (input.create_checkout) {
    const cfg = await getGrowthProviderConfig(client, tenantId);
    if (!cfg.stripeKey) throw new DomainError('stripe_not_configured', 409, 'Add your Stripe secret key in Growth settings to take card payments online.');
    const online = await getGrowthSettings(client, tenantId);
    if (!online.payments_enabled) throw new DomainError('payments_disabled', 409, 'Turn on online card payments in Payment settings first.');
  }
  const id = uuid();
  const token = crypto.randomBytes(18).toString('hex');
  await client.query(
    `insert into payment_requests (id, tenant_id, lead_id, product_id, customer_name, customer_email, description, amount_cents, currency, token, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
    [id, tenantId, leadId, productId, name, emailNorm, description, amountCents, currency, token, userId, nowIso()],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'growth.payment_requested', 'payment_request', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ amount_cents: amountCents, currency, lead_id: leadId, product_id: productId }), ip ?? null],
  );
  const row = await client.query('select * from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapPayment(row.rows[0]);
}

export async function getPaymentRequest(client: Db, tenantId: string, id: string): Promise<PaymentRequest | null> {
  const cur = await client.query('select * from payment_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  return cur.rows[0] ? mapPayment(cur.rows[0]) : null;
}

export async function getPaymentRequestByToken(client: Db, tenantId: string, token: string): Promise<PaymentRequest | null> {
  const cur = await client.query('select * from payment_requests where token = $1 and tenant_id = $2 limit 1', [token, tenantId]);
  return cur.rows[0] ? mapPayment(cur.rows[0]) : null;
}

/** Network call only. Run this outside a database transaction. */
export async function fetchStripeSessionPaid(tenantId: string, sessionId: string): Promise<boolean> {
  const cfg = await providerConfigForTenant(tenantId);
  const key = cfg.stripeKey;
  if (!key || !sessionId) return false;
  try {
    const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { payment_status?: string };
    return data.payment_status === 'paid';
  } catch {
    return false;
  }
}

export async function applyStripePaid(client: Db, tenantId: string, id: string): Promise<PaymentRequest> {
  const cur = await client.query('select * from payment_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Payment request not found.');
  if (row.status !== 'paid') {
    await client.query(
      "update payment_requests set status = 'paid', paid_at = $1, updated_at = $1 where id = $2 and tenant_id = $3",
      [nowIso(), id, tenantId],
    );
    if (row.lead_id) await enrollLeadInTriggerWorkflows(client, tenantId, 'payment_paid', String(row.lead_id)).catch(() => 0);
  }
  const next = await client.query('select * from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapPayment(next.rows[0]);
}

export async function markPaymentPaid(client: Db, tenantId: string, id: string, userId: string | null, ip?: string | null): Promise<PaymentRequest> {
  const cur = await client.query('select * from payment_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Payment request not found.');
  const wasPaid = cur.rows[0].status === 'paid';
  await client.query(
    "update payment_requests set status = 'paid', paid_at = coalesce(paid_at, $1), updated_at = $1 where id = $2 and tenant_id = $3",
    [nowIso(), id, tenantId],
  );
  if (!wasPaid && cur.rows[0].lead_id) {
    await enrollLeadInTriggerWorkflows(client, tenantId, 'payment_paid', String(cur.rows[0].lead_id)).catch(() => 0);
  }
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, ip)
     values ($1, 'user', $2, 'growth.payment_marked_paid', 'payment_request', $3, $4)`,
    [tenantId, userId, id, ip ?? null],
  );
  const next = await client.query('select * from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapPayment(next.rows[0]);
}

export async function cancelPayment(client: Db, tenantId: string, id: string): Promise<PaymentRequest> {
  const cur = await client.query('select * from payment_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Payment request not found.');
  if (row.status === 'paid') throw new DomainError('already_paid', 409, 'This payment was already paid.');
  await client.query("update payment_requests set status = 'cancelled', updated_at = $1 where id = $2 and tenant_id = $3", [nowIso(), id, tenantId]);
  const next = await client.query('select * from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapPayment(next.rows[0]);
}

export async function getPublicPayment(client: Db, tenantId: string, token: string) {
  const res = await client.query('select * from payment_requests where token = $1 and tenant_id = $2 limit 1', [token, tenantId]);
  const row = res.rows[0];
  if (!row) return null;
  const settings = await getGrowthSettings(client, tenantId);
  const brand = await getBranding(client, tenantId);
  return { payment: mapPayment(row), instructions: settings.payment_instructions, brand };
}


export function renderPaymentHtml(
  data: { payment: PaymentRequest; instructions: string; brand: { brand_name: string; color_primary: string } },
  baseUrl: string,
): string {
  const { payment, instructions, brand } = data;
  const accent = brand.color_primary || '#1f4fd1';
  const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: payment.currency.toUpperCase() }).format(payment.amount_cents / 100);
  const body =
    payment.status === 'paid'
      ? `<div class="pill ok">Paid</div><p>Thank you. This payment is complete.</p>`
      : payment.status === 'cancelled'
        ? `<div class="pill bad">Cancelled</div><p>This payment request is no longer active. Contact our office if you need help.</p>`
        : payment.stripe_checkout_url
          ? `<div class="amt">${escapeHtml(amount)}</div><a class="paybtn" href="${escapeHtml(payment.stripe_checkout_url)}">Pay ${escapeHtml(amount)} securely</a>
             <p class="hint">After payment, return to this page. Press refresh to see the new status.</p>
             <button class="ghost" id="sync">Refresh status</button>`
          : `<div class="amt">${escapeHtml(amount)}</div><p>${escapeHtml(instructions)}</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pay — ${escapeHtml(brand.brand_name)}</title><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f7fb;color:#13203a;line-height:1.5;display:grid;place-items:center;min-height:100vh;padding:20px}
.card{width:100%;max-width:460px;background:#fff;border:1px solid #e4e9f2;border-radius:20px;padding:26px;box-shadow:0 25px 50px -35px rgba(15,30,61,.5)}
h1{font-size:21px;margin:0 0 4px}.desc{color:#4a5872;margin:0 0 18px}.amt{font-size:34px;font-weight:800;letter-spacing:-1px;margin:10px 0 16px}
.paybtn{display:block;text-align:center;padding:13px;border-radius:12px;background:${escapeHtml(accent)};color:#fff;font-weight:700;text-decoration:none}
.ghost{display:block;width:100%;margin-top:10px;padding:11px;border-radius:11px;border:1px solid #d4dbe8;background:#fff;font-weight:600;cursor:pointer}
.pill{display:inline-block;font-size:12px;font-weight:700;padding:3px 10px;border-radius:99px;margin-bottom:8px}.pill.ok{background:#e6f6ec;color:#1c5c37}.pill.bad{background:#fdeaea;color:#8f1d14}
.hint{font-size:12.5px;color:#6b7891}
</style></head><body><div class="card"><h1>${escapeHtml(brand.brand_name)}</h1><p class="desc">${escapeHtml(payment.description)}</p>${body}</div>
<script>var b=document.getElementById('sync');if(b){b.addEventListener('click',function(){b.disabled=true;fetch('/api/v1/payments/${encodeURIComponent(payment.token)}/sync',{method:'POST'}).then(function(){location.reload()}).catch(function(){b.disabled=false});});}</script>
</body></html>`;
}

export function reviewPageHtml(data: { brand_name: string; color_primary: string; customer_name: string; status: string }, token: string): string {
  const accent = data.color_primary || '#1f4fd1';
  const first = String(data.customer_name ?? '').split(' ')[0] ?? '';
  const content =
    data.status === 'reviewed'
      ? `<p>Thank you. Your review was already received.</p>`
      : `<p>Hi ${escapeHtml(first)}, thanks for choosing ${escapeHtml(data.brand_name)}. How was your experience?</p>
         <form id="rf">
           <div class="stars" id="stars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>
           <textarea id="fb" rows="4" maxlength="2000" placeholder="Share a few words (optional)"></textarea>
           <button class="send" type="submit">Send review</button>
         </form>
         <div id="rm" class="msg"></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review — ${escapeHtml(data.brand_name)}</title><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f7fb;color:#13203a;line-height:1.5;display:grid;place-items:center;min-height:100vh;padding:20px}
.card{width:100%;max-width:470px;background:#fff;border:1px solid #e4e9f2;border-radius:20px;padding:26px;box-shadow:0 25px 50px -35px rgba(15,30,61,.5)}
h1{font-size:20px;margin:0 0 4px}.stars{display:flex;gap:6px;margin:14px 0}.stars button{font-size:34px;line-height:1;border:0;background:none;color:#cfd7e6;cursor:pointer}.stars button.on{color:#f2b01e}
textarea{width:100%;border:1px solid #d4dbe8;border-radius:11px;padding:10px;font:inherit}.send{width:100%;margin-top:12px;padding:12px;border:0;border-radius:11px;background:${escapeHtml(accent)};color:#fff;font-weight:700;font-size:15px;cursor:pointer}
.msg{margin-top:12px;font-size:14px;padding:10px;border-radius:10px;display:none}.msg.ok{display:block;background:#e6f6ec;color:#1c5c37}.msg.err{display:block;background:#fdeaea;color:#8f1d14}
.links a{display:block;margin-top:10px;padding:11px;border-radius:11px;border:1px solid #d4dbe8;text-align:center;text-decoration:none;color:#13203a;font-weight:600}
</style></head><body><div class="card"><h1>${escapeHtml(data.brand_name)}</h1>${content}</div>
<script>(function(){var rating=0,fb=document.getElementById('fb'),f=document.getElementById('rf');if(!f)return;
document.querySelectorAll('#stars button').forEach(function(b){b.addEventListener('click',function(){rating=Number(b.dataset.n);document.querySelectorAll('#stars button').forEach(function(x){x.classList.toggle('on',Number(x.dataset.n)<=rating);});});});
f.addEventListener('submit',function(e){e.preventDefault();var m=document.getElementById('rm');m.className='msg';
fetch('/api/v1/reviews/${encodeURIComponent(token)}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rating:rating,feedback:fb.value})})
.then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
.then(function(res){if(res.ok){m.className='msg ok';m.textContent='Thank you for your review!';f.style.display='none';
var extra='';if(res.j.links){var box=document.createElement('div');box.className='links';
function addLink(href,label){if(typeof href!=='string'||!/^https?:\/\//i.test(href))return;var a=document.createElement('a');a.href=href;a.target='_blank';a.rel='noopener';a.textContent=label;box.appendChild(a);}
addLink(res.j.links.google,'Review us on Google');addLink(res.j.links.facebook,'Review us on Facebook');if(box.childNodes.length)m.parentNode.appendChild(box);}}
else{m.className='msg err';m.textContent=(res.j&&res.j.message)||'Choose a star rating first.';}})
.catch(function(){m.className='msg err';m.textContent='Network error. Please try again.';});});})();</script>
</body></html>`;
}

// ---------- scheduled reports ----------

export interface ReportSchedule {
  id: string;
  name: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  recipients: string;
  enabled: boolean;
  last_sent_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
  created_at: string;
}

function mapSchedule(r: Record<string, any>): ReportSchedule {
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    frequency: String(r.frequency) as 'daily' | 'weekly' | 'monthly',
    recipients: String(r.recipients ?? ''),
    enabled: Boolean(r.enabled),
    last_sent_at: (r.last_sent_at as string | null) ?? null,
    last_status: (r.last_status as string | null) ?? null,
    next_run_at: (r.next_run_at as string | null) ?? null,
    created_at: String(r.created_at),
  };
}

function nextRun(frequency: string, from = new Date()): string {
  const d = new Date(from.getTime());
  if (frequency === 'daily') d.setUTCDate(d.getUTCDate() + 1);
  else if (frequency === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString();
}

function parseRecipients(raw: string): string[] {
  const list = raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const e of list) {
    if (!isEmail(e)) throw new DomainError('invalid_email', 422, `Email is not valid: ${e}`);
    out.push(normalizeEmail(e) ?? e.toLowerCase());
  }
  return Array.from(new Set(out)).slice(0, 20);
}

export async function listReportSchedules(client: Db, tenantId: string): Promise<ReportSchedule[]> {
  const res = await client.query('select * from report_schedules where tenant_id = $1 order by created_at desc', [tenantId]);
  return res.rows.map(mapSchedule);
}

export const reportScheduleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  recipients: z.string().trim().max(1000),
  enabled: z.boolean().optional(),
});

export async function createReportSchedule(
  client: Db,
  tenantId: string,
  input: z.infer<typeof reportScheduleSchema>,
  userId: string | null,
): Promise<ReportSchedule> {
  parseRecipients(input.recipients);
  const id = uuid();
  const now = nowIso();
  await client.query(
    `insert into report_schedules (id, tenant_id, name, frequency, recipients, enabled, next_run_at, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
    [id, tenantId, input.name, input.frequency, input.recipients.trim(), input.enabled ? 1 : 0, nextRun(input.frequency), userId, now],
  );
  const row = await client.query('select * from report_schedules where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapSchedule(row.rows[0]);
}

const reportScheduleUpdateSchema = reportScheduleSchema.partial();

export async function updateReportSchedule(
  client: Db,
  tenantId: string,
  id: string,
  input: z.infer<typeof reportScheduleUpdateSchema>,
): Promise<ReportSchedule> {
  const cur = await client.query('select * from report_schedules where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Report schedule not found.');
  const curM = mapSchedule(row);
  const recipients = input.recipients ?? curM.recipients;
  parseRecipients(recipients);
  const enabled = input.enabled ?? curM.enabled;
  const frequency = input.frequency ?? curM.frequency;
  const next = enabled && (!curM.next_run_at || frequency !== curM.frequency) ? nextRun(frequency) : curM.next_run_at;
  await client.query(
    'update report_schedules set name = $2, frequency = $3, recipients = $4, enabled = $5, next_run_at = $6, updated_at = $7 where id = $1 and tenant_id = $8',
    [id, input.name ?? curM.name, frequency, recipients.trim(), enabled ? 1 : 0, next, nowIso(), tenantId],
  );
  const updated = await client.query('select * from report_schedules where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapSchedule(updated.rows[0]);
}

export async function deleteReportSchedule(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('delete from report_schedules where id = $1 and tenant_id = $2', [id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Report schedule not found.');
  return { ok: true };
}

export async function sendReportSchedule(
  client: Db,
  tenantId: string,
  id: string,
): Promise<{ sent: number; text: string }> {
  const cur = await client.query('select * from report_schedules where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Report schedule not found.');
  const recipients = parseRecipients(String(row.recipients ?? ''));
  if (recipients.length === 0) throw new DomainError('no_recipient', 422, 'Add at least one recipient email.');
  const data = await buildDigestData(client, tenantId);
  const agency = await tenantName(client, tenantId);
  const text = digestText(data, 'en', agency);
  const subject = `${row.name} — ${agency} (${new Date().toISOString().slice(0, 10)})`;
  const now = nowIso();
  let sent = 0;
  for (const recipient of recipients) {
    const ok = await queueAgencyEmail(client, tenantId, recipient, subject, text);
    if (!ok) throw new DomainError('no_sender_mailbox', 422, 'Add an active sender mailbox in Email settings first.');
    sent += 1;
  }
  await client.query(
    'update report_schedules set last_sent_at = $1, last_status = $2, next_run_at = $3, updated_at = $1 where id = $4 and tenant_id = $5',
    [now, `sent:${sent}`, nextRun(String(row.frequency)), id, tenantId],
  );
  return { sent, text };
}

export async function runDueReportSchedules(client: Db, tenantId: string): Promise<number> {
  const res = await client.query(
    "select id from report_schedules where tenant_id = $1 and enabled = 1 and (next_run_at is null or next_run_at <= $2) limit 20",
    [tenantId, nowIso()],
  );
  let sentCount = 0;
  for (const row of res.rows) {
    try {
      const out = await sendReportSchedule(client, tenantId, String(row.id));
      sentCount += out.sent;
    } catch (e) {
      const msg = e instanceof DomainError ? e.message : 'send_failed';
      await client.query(
        'update report_schedules set last_status = $1, next_run_at = $2, updated_at = $3 where id = $4 and tenant_id = $5',
        [`error: ${msg}`.slice(0, 200), nextRun('daily'), nowIso(), row.id, tenantId],
      );
    }
  }
  return sentCount;
}

// ---------- AI workflows ----------

export interface WorkflowStep {
  type: 'task' | 'email' | 'wait' | 'send_email' | 'review_request';
  title?: string;
  subject?: string;
  body?: string;
  delay_days?: number;
}

export interface Workflow {
  id: string;
  name: string;
  trigger_type: WorkflowTrigger;
  prompt: string;
  steps: WorkflowStep[];
  enabled: boolean;
  last_run_at: string | null;
  created_at: string;
}

function sanitizeSteps(raw: unknown): WorkflowStep[] {
  const arr = Array.isArray(raw) ? raw : [];
  const out: WorkflowStep[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const type = String(o.type ?? '');
    if (!['task', 'email', 'wait', 'send_email', 'review_request'].includes(type)) continue;
    const step: WorkflowStep = { type: type as WorkflowStep['type'] };
    if (typeof o.title === 'string') step.title = o.title.slice(0, 200);
    if (typeof o.subject === 'string') step.subject = o.subject.slice(0, 200);
    if (typeof o.body === 'string') step.body = o.body.slice(0, 2000);
    const d = Number(o.delay_days);
    if (Number.isFinite(d) && d > 0) step.delay_days = Math.min(365, Math.round(d));
    out.push(step);
    if (out.length >= 10) break;
  }
  return out;
}

function mapWorkflow(r: Record<string, any>): Workflow {
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    trigger_type: String(r.trigger_type) as WorkflowTrigger,
    prompt: String(r.prompt ?? ''),
    steps: sanitizeSteps(parseObjArray(r.steps_json)),
    enabled: Boolean(r.enabled),
    last_run_at: (r.last_run_at as string | null) ?? null,
    created_at: String(r.created_at),
  };
}

function parseObjArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export async function listWorkflows(client: Db, tenantId: string): Promise<Workflow[]> {
  const res = await client.query('select * from workflows where tenant_id = $1 order by created_at desc limit 100', [tenantId]);
  return res.rows.map(mapWorkflow);
}

export async function listWorkflowRuns(client: Db, tenantId: string): Promise<Record<string, unknown>[]> {
  const res = await client.query(
    `select r.id, r.workflow_id, r.status, r.summary, r.created_at, w.name as workflow_name
       from workflow_runs r join workflows w on w.id = r.workflow_id and w.tenant_id = r.tenant_id
      where r.tenant_id = $1 order by r.created_at desc limit 50`,
    [tenantId],
  );
  return res.rows as Record<string, unknown>[];
}

export const workflowDraftSchema = z.object({
  prompt: z.string().trim().min(5).max(2000),
  model: z.string().trim().max(100).optional().nullable(),
});

export async function draftWorkflow(
  tenantId: string,
  input: z.infer<typeof workflowDraftSchema>,
): Promise<{ name: string; trigger_type: WorkflowTrigger; steps: WorkflowStep[]; summary: string; model: string }> {
  const cfg = await providerConfigForTenant(tenantId);
  const { obj, model } = await tenantAiDraftJson(
    cfg,
    'You build simple follow-up workflows for a life-insurance CRM. Choose one trigger: new_lead, form_submitted, appointment_booked, policy_issued, payment_paid, review_received, no_contact. ' +
      'Choose 2 to 6 steps in order from these types only: "wait" (delay_days 1-30), "task" (title for the agent), "email" (subject and body draft for the agent to review; it does not send email), "send_email" (sends a real email from the agency mailbox when the workflow is enabled), "review_request" (create a review request; use it only when trigger_type is policy_issued). ' +
      'Never invent rates, carrier facts, or guaranteed outcomes. Return ONLY JSON in this shape: ' +
      '{"name":"short name","trigger_type":"new_lead","summary":"one sentence","steps":[{"type":"wait","delay_days":1},{"type":"task","title":"Call the new lead"}]}',
    `Owner request: ${input.prompt}`,
    input.model ?? null,
  );
  const trigger = WORKFLOW_TRIGGERS.includes(String(obj.trigger_type) as WorkflowTrigger)
    ? (String(obj.trigger_type) as WorkflowTrigger)
    : 'new_lead';
  const steps = sanitizeSteps(obj.steps);
  if (steps.length === 0) {
    steps.push({ type: 'task', title: 'Follow up with the lead' }, { type: 'email', subject: 'Checking in', body: 'Hi {{first_name}}, I wanted to follow up on your request. When is a good time for a short call?' });
  }
  return {
    name: String(obj.name ?? 'New workflow').slice(0, 120) || 'New workflow',
    trigger_type: trigger,
    steps,
    summary: String(obj.summary ?? '').slice(0, 500),
    model,
  };
}

export const workflowSaveSchema = z.object({
  name: z.string().trim().min(1).max(120),
  trigger_type: z.enum(WORKFLOW_TRIGGERS),
  prompt: z.string().trim().max(2000).optional(),
  steps: z.array(z.record(z.string(), z.unknown())).max(10),
  enabled: z.boolean().optional(),
});

export async function createWorkflow(
  client: Db,
  tenantId: string,
  input: z.infer<typeof workflowSaveSchema>,
  userId: string | null,
): Promise<Workflow> {
  const id = uuid();
  const steps = sanitizeSteps(input.steps);
  if (steps.length === 0) throw new DomainError('steps_required', 422, 'Add at least one workflow step.');
  await client.query(
    `insert into workflows (id, tenant_id, name, trigger_type, prompt, steps_json, enabled, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
    [id, tenantId, input.name, input.trigger_type, input.prompt ?? '', JSON.stringify(steps), input.enabled ? 1 : 0, userId, nowIso()],
  );
  const row = await client.query('select * from workflows where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapWorkflow(row.rows[0]);
}

const workflowUpdateSchema = workflowSaveSchema.partial();

export async function updateWorkflow(
  client: Db,
  tenantId: string,
  id: string,
  input: z.infer<typeof workflowUpdateSchema>,
): Promise<Workflow> {
  const cur = await client.query('select * from workflows where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Workflow not found.');
  const w = mapWorkflow(row);
  const steps = input.steps === undefined ? w.steps : sanitizeSteps(input.steps);
  if (steps.length === 0) throw new DomainError('steps_required', 422, 'Add at least one workflow step.');
  await client.query(
    'update workflows set name = $2, trigger_type = $3, prompt = $4, steps_json = $5, enabled = $6, updated_at = $7 where id = $1 and tenant_id = $8',
    [id, input.name ?? w.name, input.trigger_type ?? w.trigger_type, input.prompt ?? w.prompt, JSON.stringify(steps), (input.enabled ?? w.enabled) ? 1 : 0, nowIso(), tenantId],
  );
  const next = await client.query('select * from workflows where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapWorkflow(next.rows[0]);
}

export async function deleteWorkflow(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('delete from workflows where id = $1 and tenant_id = $2', [id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Workflow not found.');
  return { ok: true };
}

interface WorkflowLead {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
}

async function workflowLead(client: Db, tenantId: string, leadId: string): Promise<WorkflowLead | null> {
  const res = await client.query(
    `select l.id, p.first_name, p.last_name, p.email from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId],
  );
  const r = res.rows[0];
  if (!r) return null;
  return { id: String(r.id), first_name: String(r.first_name ?? ''), last_name: String(r.last_name ?? ''), email: (r.email as string | null) ?? null };
}

function fillLeadTokens(text: string, lead: WorkflowLead): string {
  const name = `${lead.first_name} ${lead.last_name}`.trim();
  return text
    .replace(/\{\{\s*name\s*\}\}/gi, name)
    .replace(/\{\{\s*first_name\s*\}\}/gi, lead.first_name)
    .replace(/\{\{\s*last_name\s*\}\}/gi, lead.last_name);
}

interface WorkflowAdvanceResult {
  tasks: number;
  reviews: number;
  emails: number;
  waiting: boolean;
  done: boolean;
}

/**
 * Run the next group of steps for one enrolled lead. Steps run in order. A wait step saves the
 * next run time and stops. Every task and email step creates its own task. Review requests are
 * created only after a policy is issued and are scheduled after review_delay_days.
 */
async function advanceWorkflowEnrollment(
  client: Db,
  tenantId: string,
  enrollmentId: string,
  userId: string | null,
): Promise<WorkflowAdvanceResult> {
  const out: WorkflowAdvanceResult = { tasks: 0, reviews: 0, emails: 0, waiting: false, done: false };
  const enrRes = await client.query('select * from workflow_enrollments where id = $1 and tenant_id = $2 limit 1', [enrollmentId, tenantId]);
  const enr = enrRes.rows[0];
  if (!enr || enr.status !== 'active') return out;
  const wfRes = await client.query('select * from workflows where id = $1 and tenant_id = $2 limit 1', [enr.workflow_id, tenantId]);
  if (!wfRes.rows[0]) {
    await client.query("update workflow_enrollments set status = 'cancelled', updated_at = $1 where id = $2 and tenant_id = $3", [nowIso(), enrollmentId, tenantId]);
    return out;
  }
  const w = mapWorkflow(wfRes.rows[0]);
  const lead = await workflowLead(client, tenantId, String(enr.lead_id));
  if (!lead) {
    await client.query("update workflow_enrollments set status = 'cancelled', updated_at = $1 where id = $2 and tenant_id = $3", [nowIso(), enrollmentId, tenantId]);
    return out;
  }
  // Use the step snapshot saved when the lead joined, so editing the workflow does not change work in flight.
  const steps = enr.steps_json ? sanitizeSteps(parseObjArray(enr.steps_json)) : w.steps;
  let index = Number(enr.next_step_index ?? 0);
  while (index < steps.length) {
    const step = steps[index];
    if (step.type === 'wait') {
      const days = step.delay_days && step.delay_days > 0 ? step.delay_days : 1;
      index += 1;
      await client.query(
        'update workflow_enrollments set next_step_index = $1, next_run_at = $2, updated_at = $3, last_error = null where id = $4 and tenant_id = $5',
        [index, addDaysIso(days), nowIso(), enrollmentId, tenantId],
      );
      out.waiting = true;
      return out;
    }
    if (step.type === 'send_email') {
      const key = `${w.id}:${index}`;
      const subject = fillLeadTokens(step.subject || w.name, lead).slice(0, 200);
      const body = fillLeadTokens(step.body || '', lead);
      const box = await senderMailbox(client, tenantId);
      const canSend = Boolean(lead.email) && Boolean(box) && Boolean(subject.trim()) && Boolean(body.trim());
      if (canSend && lead.email) {
        const recipient = normalizeEmail(String(lead.email)) ?? String(lead.email).trim().toLowerCase();
        const dup = await client.query(
          "select id from email_jobs where tenant_id = $1 and lead_id = $2 and recipient_email = $3 and subject = $4 and status in ('queued','claimed','sent') limit 1",
          [tenantId, lead.id, recipient, subject],
        );
        if (!dup.rows[0]) {
          const queued = await queueAgencyEmail(client, tenantId, recipient, subject, body, lead.id);
          if (queued) out.emails += 1;
        }
      } else {
        // No mailbox, no lead email, or empty content: leave a task so the agent can send it by hand.
        const dup = await client.query(
          "select id from lead_tasks where tenant_id = $1 and lead_id = $2 and source = 'workflow' and automation_key = $3 limit 1",
          [tenantId, lead.id, key],
        );
        if (!dup.rows[0]) {
          const title = `Send email: ${step.subject || w.name}`.slice(0, 200);
          const now = nowIso();
          await client.query(
            `insert into lead_tasks (id, tenant_id, lead_id, title, notes, due_at, status, source, automation_key, created_at, updated_at)
             values ($1, $2, $3, $4, $5, $6, 'open', 'workflow', $7, $8, $8)`,
            [uuid(), tenantId, lead.id, title, step.body ? fillLeadTokens(step.body, lead) : null, now, key, now],
          );
          out.tasks += 1;
        }
      }
    } else if (step.type === 'task' || step.type === 'email') {
      const key = `${w.id}:${index}`;
      // Older tasks used the workflow id alone as the key. Check it too for the first step to avoid duplicates after upgrade.
      const legacyKey = index === 0 ? w.id : null;
      const dup = await client.query(
        "select id from lead_tasks where tenant_id = $1 and lead_id = $2 and source = 'workflow' and (automation_key = $3 or ($4 is not null and automation_key = $4)) limit 1",
        [tenantId, lead.id, key, legacyKey],
      );
      if (!dup.rows[0]) {
        const rawTitle = step.type === 'task' ? (step.title || w.name) : `Send email: ${step.subject || w.name}`;
        const title = fillLeadTokens(rawTitle, lead).slice(0, 200);
        const notes = step.type === 'email' ? (step.body ? fillLeadTokens(step.body, lead) : null) : null;
        const now = nowIso();
        await client.query(
          `insert into lead_tasks (id, tenant_id, lead_id, title, notes, due_at, status, source, automation_key, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, 'open', 'workflow', $7, $8, $8)`,
          [uuid(), tenantId, lead.id, title, notes, now, key, now],
        );
        out.tasks += 1;
      }
    } else if (step.type === 'review_request') {
      // Review requests only make sense after a policy is issued.
      if (w.trigger_type === 'policy_issued' && lead.email) {
        const sourceKey = `wf:${w.id}:${lead.id}:${index}`;
        const dup = await client.query('select id from review_requests where tenant_id = $1 and source_key = $2 limit 1', [tenantId, sourceKey]);
        if (!dup.rows[0]) {
          const settings = await getGrowthSettings(client, tenantId);
          const now = nowIso();
          const name = `${lead.first_name} ${lead.last_name}`.trim() || 'Customer';
          await client.query(
            `insert into review_requests (id, tenant_id, lead_id, customer_name, customer_email, token, created_by, created_at, scheduled_for, source_key)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [uuid(), tenantId, lead.id, name, normalizeEmail(String(lead.email)), crypto.randomBytes(18).toString('hex'), userId, now, addDaysIso(settings.review_delay_days), sourceKey],
          );
          out.reviews += 1;
        }
      }
    }
    index += 1;
    await client.query(
      'update workflow_enrollments set next_step_index = $1, updated_at = $2 where id = $3 and tenant_id = $4',
      [index, nowIso(), enrollmentId, tenantId],
    );
  }
  out.done = true;
  await client.query(
    "update workflow_enrollments set status = 'done', next_step_index = $1, next_run_at = $2, updated_at = $2, last_error = null where id = $3 and tenant_id = $4",
    [index, nowIso(), enrollmentId, tenantId],
  );
  return out;
}

/** Enroll one lead in every enabled workflow for an event. Used by forms, landing pages and direct triggers. */
export async function enrollLeadInTriggerWorkflows(
  client: Db,
  tenantId: string,
  triggerType: WorkflowTrigger,
  leadId: string,
  userId: string | null = null,
): Promise<number> {
  const res = await client.query(
    "select * from workflows where tenant_id = $1 and trigger_type = $2 and enabled = 1 order by created_at asc limit 20",
    [tenantId, triggerType],
  );
  let enrolled = 0;
  const now = nowIso();
  for (const row of res.rows) {
    try {
      const w = mapWorkflow(row);
      const existing = await client.query(
        'select id from workflow_enrollments where tenant_id = $1 and workflow_id = $2 and lead_id = $3 limit 1',
        [tenantId, w.id, leadId],
      );
      if (existing.rows[0]) continue;
      const enrollmentId = uuid();
      await client.query(
        `insert into workflow_enrollments (id, tenant_id, workflow_id, lead_id, status, next_step_index, next_run_at, steps_json, created_at, updated_at)
         values ($1, $2, $3, $4, 'active', 0, $5, $6, $5, $5)`,
        [enrollmentId, tenantId, w.id, leadId, now, JSON.stringify(w.steps)],
      );
      await advanceWorkflowEnrollment(client, tenantId, enrollmentId, userId);
      enrolled += 1;
    } catch {
      // A workflow error must not block the lead or the form submission.
    }
  }
  return enrolled;
}

export async function listWorkflowEnrollments(client: Db, tenantId: string): Promise<Record<string, unknown>[]> {
  const res = await client.query(
    `select e.id, e.workflow_id, e.lead_id, e.status, e.next_step_index, e.next_run_at, e.last_error,
            e.created_at, w.name as workflow_name, coalesce(e.steps_json, w.steps_json) as steps_json, p.first_name, p.last_name
       from workflow_enrollments e
       join workflows w on w.id = e.workflow_id and w.tenant_id = e.tenant_id
       join leads l on l.id = e.lead_id and l.tenant_id = e.tenant_id
       join persons p on p.id = l.person_id
      where e.tenant_id = $1 and e.status = 'active'
      order by e.next_run_at asc limit 50`,
    [tenantId],
  );
  return res.rows.map((r) => {
    const steps = sanitizeSteps(parseObjArray(r.steps_json));
    const idx = Number(r.next_step_index ?? 0);
    return {
      id: r.id,
      workflow_id: r.workflow_id,
      lead_id: r.lead_id,
      workflow_name: r.workflow_name,
      lead_name: `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim(),
      next_step_index: idx,
      next_step_type: steps[idx]?.type ?? null,
      steps_total: steps.length,
      next_run_at: r.next_run_at,
      last_error: r.last_error ?? null,
    };
  });
}

export async function runWorkflowNow(
  client: Db,
  tenantId: string,
  id: string,
  userId: string | null = null,
): Promise<{ summary: string; tasks: number; reviews: number; emails: number; leads: number; enrolled: number; waiting: number }> {
  const cur = await client.query('select * from workflows where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Workflow not found.');
  const w = mapWorkflow(row);
  const now = nowIso();
  const cutoff = new Date(Date.now() - 7 * DAY_MS).toISOString();
  let leads: Record<string, any>[] = [];
  if (w.trigger_type === 'new_lead') {
    const res = await client.query(
      `select l.id, p.first_name, p.last_name, p.email from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null and l.status not in ('lost') and l.first_seen_at >= $2
        order by l.first_seen_at desc limit 25`,
      [tenantId, cutoff],
    );
    leads = res.rows;
  } else if (w.trigger_type === 'form_submitted') {
    const res = await client.query(
      `select distinct l.id, p.first_name, p.last_name, p.email
         from growth_form_submissions s
         join leads l on l.id = s.lead_id and l.tenant_id = s.tenant_id
         join persons p on p.id = l.person_id
        where s.tenant_id = $1 and s.created_at >= $2 and l.deleted_at is null
        order by l.first_seen_at desc limit 25`,
      [tenantId, cutoff],
    );
    leads = res.rows;
  } else if (w.trigger_type === 'payment_paid') {
    const res = await client.query(
      `select distinct l.id, p.first_name, p.last_name, p.email
         from payment_requests pr
         join leads l on l.id = pr.lead_id and l.tenant_id = pr.tenant_id
         join persons p on p.id = l.person_id
        where pr.tenant_id = $1 and pr.status = 'paid' and pr.paid_at >= $2 and l.deleted_at is null
        order by l.first_seen_at desc limit 25`,
      [tenantId, cutoff],
    );
    leads = res.rows;
  } else if (w.trigger_type === 'review_received') {
    const res = await client.query(
      `select distinct l.id, p.first_name, p.last_name, p.email
         from review_requests r
         join leads l on l.id = r.lead_id and l.tenant_id = r.tenant_id
         join persons p on p.id = l.person_id
        where r.tenant_id = $1 and r.status = 'reviewed' and r.responded_at >= $2 and l.deleted_at is null
        order by l.first_seen_at desc limit 25`,
      [tenantId, cutoff],
    );
    leads = res.rows;
  } else if (w.trigger_type === 'no_contact') {
    const res = await client.query(
      `select l.id, p.first_name, p.last_name, p.email from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null and l.status in ('new','contact_attempted','contacted') and l.last_contacted_at is null
        order by l.first_seen_at desc limit 25`,
      [tenantId],
    );
    leads = res.rows;
  } else if (w.trigger_type === 'appointment_booked') {
    const res = await client.query(
      `select l.id, p.first_name, p.last_name, p.email from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null and l.status in ('appointment_scheduled','appointment_completed')
        order by l.first_seen_at desc limit 25`,
      [tenantId],
    );
    leads = res.rows;
  } else {
    const res = await client.query(
      `select l.id, p.first_name, p.last_name, p.email from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null and l.status in ('issued','paid')
        order by l.first_seen_at desc limit 25`,
      [tenantId],
    );
    leads = res.rows;
  }
  let tasks = 0;
  let reviews = 0;
  let emails = 0;
  let enrolled = 0;
  let waiting = 0;
  for (const lead of leads) {
    const existing = await client.query('select id from workflow_enrollments where tenant_id = $1 and workflow_id = $2 and lead_id = $3 limit 1', [tenantId, w.id, lead.id]);
    if (existing.rows[0]) continue;
    const enrollmentId = uuid();
    await client.query(
      `insert into workflow_enrollments (id, tenant_id, workflow_id, lead_id, status, next_step_index, next_run_at, steps_json, created_at, updated_at)
       values ($1, $2, $3, $4, 'active', 0, $5, $6, $5, $5)`,
      [enrollmentId, tenantId, w.id, lead.id, now, JSON.stringify(w.steps)],
    );
    enrolled += 1;
    const stepOut = await advanceWorkflowEnrollment(client, tenantId, enrollmentId, userId);
    tasks += stepOut.tasks;
    reviews += stepOut.reviews;
    emails += stepOut.emails;
    if (stepOut.waiting) waiting += 1;
  }
  const summary = leads.length === 0
    ? 'No matching leads right now.'
    : enrolled === 0
      ? `Checked ${leads.length} lead(s): they are already in this workflow.`
      : `Started ${enrolled} lead(s): created ${tasks} task(s), ${emails} email(s) and ${reviews} review request(s) now${waiting > 0 ? `; ${waiting} lead(s) wait for the next step` : ''}.`;
  await client.query(
    'insert into workflow_runs (id, tenant_id, workflow_id, status, summary, created_at) values ($1, $2, $3, $4, $5, $6)',
    [uuid(), tenantId, w.id, leads.length === 0 ? 'skipped' : 'done', summary, now],
  );
  await client.query('update workflows set last_run_at = $1, updated_at = $1 where id = $2 and tenant_id = $3', [now, w.id, tenantId]);
  return { summary, tasks, reviews, emails, leads: leads.length, enrolled, waiting };
}

/** Timer hook: continue active workflow enrollments whose next step is due. */
export async function runDueWorkflowEnrollments(client: Db, tenantId: string): Promise<number> {
  const res = await client.query(
    "select id from workflow_enrollments where tenant_id = $1 and status = 'active' and next_run_at <= $2 order by next_run_at asc limit 50",
    [tenantId, nowIso()],
  );
  let ran = 0;
  for (const row of res.rows) {
    try {
      await advanceWorkflowEnrollment(client, tenantId, String(row.id), null);
      ran += 1;
    } catch (e) {
      const msg = e instanceof DomainError ? e.message : 'step_failed';
      // Retry in one hour. Keep the other enrollments moving.
      await client.query(
        'update workflow_enrollments set last_error = $1, next_run_at = $2, updated_at = $3 where id = $4 and tenant_id = $5',
        [msg.slice(0, 300), new Date(Date.now() + 3_600_000).toISOString(), nowIso(), row.id, tenantId],
      );
    }
  }
  return ran;
}

export async function runEnabledWorkflows(client: Db, tenantId: string): Promise<number> {
  const cutoff = new Date(Date.now() - DAY_MS).toISOString();
  const res = await client.query(
    "select id from workflows where tenant_id = $1 and enabled = 1 and (last_run_at is null or last_run_at <= $2) limit 20",
    [tenantId, cutoff],
  );
  let ran = 0;
  for (const row of res.rows) {
    try {
      await runWorkflowNow(client, tenantId, String(row.id), null);
      ran += 1;
    } catch {
      // Keep the other workflows running.
    }
  }
  return ran;
}

// ---------- AI receptionist ----------

export async function listInquiries(client: Db, tenantId: string): Promise<Record<string, unknown>[]> {
  const res = await client.query('select * from receptionist_inquiries where tenant_id = $1 order by created_at desc limit 100', [tenantId]);
  return res.rows as Record<string, unknown>[];
}

export const receptionistChatSchema = z.object({
  question: z.string().trim().min(1).max(2000),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().max(2000) }))
    .max(10)
    .optional(),
  model: z.string().trim().max(100).optional().nullable(),
});

/**
 * Public receptionist reply. Database reads and writes are split so the AI network call
 * runs outside any SQLite write transaction.
 */
export async function receptionistAnswerFlow(
  tenantId: string,
  input: z.infer<typeof receptionistChatSchema>,
): Promise<{ answer: string; model: string | null }> {
  type Prep =
    | { done: true; answer: string }
    | { done: false; settings: GrowthSettings; context: string; agency: string; cfg: GrowthProviderConfig };
  const prep: Prep = await withTenant(tenantId, async (c) => {
    const settings = await getGrowthSettings(c, tenantId);
    if (!settings.receptionist_enabled) {
      throw new DomainError('receptionist_disabled', 409, 'Turn on the receptionist first.');
    }
    if (!settings.receptionist_ai_enabled) {
      await c.query(
        "insert into receptionist_inquiries (id, tenant_id, kind, question, answer, created_at) values ($1, $2, 'chat', $3, $4, $5)",
        [uuid(), tenantId, input.question, settings.receptionist_greeting, nowIso()],
      );
      return { done: true, answer: settings.receptionist_greeting };
    }
    const hits = await searchKnowledge(c, tenantId, input.question, 4);
    return {
      done: false,
      settings,
      context: hits.map((h) => `[${h.title}] ${h.content}`).join('\n').slice(0, 6000),
      agency: await tenantName(c, tenantId),
      cfg: await getGrowthProviderConfig(c, tenantId),
    };
  });
  if (prep.done) return { answer: prep.answer, model: null };
  let answer = prep.settings.receptionist_greeting;
  let model: string | null = null;
  try {
    const history = (input.history ?? []).map((h) => `${h.role === 'user' ? 'Visitor' : 'Agent'}: ${h.content}`).join('\n');
    const result = await tenantAiDraft(
      prep.cfg,
      'You are the friendly after-hours receptionist for a life-insurance agency. Answer briefly (1 to 3 sentences) using ONLY the knowledge ' +
        'context below. Never invent rates, carriers, coverage, legal, tax or medical advice. Never ask for Social Security numbers, ' +
        'medical details or payment card numbers. If the answer is not in the context, say the team will follow up and offer a call back. ' +
        'Reply in the language of the visitor. Return only the reply text.',
      `Agency: ${prep.agency}\nKnowledge context:\n${prep.context || '(no knowledge documents yet)'}\n\nConversation:\n${history}\nVisitor: ${input.question}`,
      input.model ?? null,
    );
    answer = result.text;
    model = result.model;
  } catch {
    answer = prep.settings.receptionist_after_hours || prep.settings.receptionist_greeting;
  }
  await withTenant(tenantId, (c) =>
    c.query(
      "insert into receptionist_inquiries (id, tenant_id, kind, question, answer, created_at) values ($1, $2, 'chat', $3, $4, $5)",
      [uuid(), tenantId, input.question, answer, nowIso()],
    ),
  );
  return { answer, model };
}

export const missedCallSchema = z.object({
  phone: z.string().trim().min(7).max(40),
  name: z.string().trim().max(160).optional().nullable(),
});

export async function recordMissedCall(
  client: Db,
  tenantId: string,
  input: z.infer<typeof missedCallSchema>,
): Promise<{ ok: true; reply: string | null }> {
  const settings = await getGrowthSettings(client, tenantId);
  if (!settings.receptionist_enabled) {
    throw new DomainError('receptionist_disabled', 409, 'Turn on the receptionist first.');
  }
  const reply = settings.receptionist_sms_reply;
  await client.query(
    "insert into receptionist_inquiries (id, tenant_id, kind, name, phone, answer, created_at) values ($1, $2, 'missed_call', $3, $4, $5, $6)",
    [uuid(), tenantId, input.name?.trim() || null, input.phone.trim(), reply, nowIso()],
  );
  return { ok: true, reply };
}

export async function updateInquiry(
  client: Db,
  tenantId: string,
  id: string,
  status: 'open' | 'done',
): Promise<{ ok: true }> {
  const res = await client.query('update receptionist_inquiries set status = $1 where id = $2 and tenant_id = $3', [status, id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Inquiry not found.');
  return { ok: true };
}

// ---------- public tenant lookup ----------

/** Find the agency that owns a review link token (tokens are unique across all agencies). */
export async function findTenantByReviewToken(client: Db, token: string): Promise<string | null> {
  const res = await client.query('select tenant_id from review_requests where token = $1 limit 1', [token]);
  return res.rows[0] ? String(res.rows[0].tenant_id) : null;
}

export async function findTenantByPaymentToken(client: Db, token: string): Promise<string | null> {
  const res = await client.query('select tenant_id from payment_requests where token = $1 limit 1', [token]);
  return res.rows[0] ? String(res.rows[0].tenant_id) : null;
}

export async function findTenantByLandingSlug(client: Db, slug: string): Promise<string | null> {
  const res = await client.query('select tenant_id from landing_pages where slug = $1 and published = 1 order by created_at asc limit 1', [slug]);
  return res.rows[0] ? String(res.rows[0].tenant_id) : null;
}

/** Resolve the agency that allows this browser origin for the public receptionist. */
export async function resolveReceptionistTenant(client: Db, originRaw: string): Promise<string | null> {
  const origin = originRaw.trim().replace(/\/+$/, '');
  if (!origin) return config.tenantId;
  const res = await client.query(
    "select tenant_id, receptionist_allowed_origins from growth_settings where receptionist_allowed_origins is not null and receptionist_allowed_origins <> ''",
  );
  for (const row of res.rows) {
    const allowed = String(row.receptionist_allowed_origins ?? '')
      .split(/[\s,]+/)
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    if (allowed.includes(origin)) return String(row.tenant_id);
  }
  return null;
}

// ---------- overview ----------

export async function getGrowthOverview(client: Db, tenantId: string) {
  const settings = await getGrowthSettings(client, tenantId);
  const cfg = await getGrowthProviderConfig(client, tenantId);
  const billing = await getBilling(client, tenantId);
  const platformAi = cfg.isPlatformTenant &&
    ['OPENROUTER_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'POE_API_KEY', 'GLOBALGPT_API_KEY', 'AI_API_KEY']
      .some((k) => Boolean(process.env[k]?.trim()));
  // Run one query at a time: all of them share one SQLite write transaction, and libSQL
  // does not allow parallel statements on a single transaction.
  const reviews = await listReviews(client, tenantId);
  const social = await listSocialPosts(client, tenantId);
  const pages = await listLandingPages(client, tenantId);
  const forms = await listGrowthForms(client, tenantId);
  const formSubmissions = await listFormSubmissions(client, tenantId);
  const products = await listProducts(client, tenantId);
  const payments = await listPayments(client, tenantId);
  const inquiries = await listInquiries(client, tenantId);
  const schedules = await listReportSchedules(client, tenantId);
  const workflows = await listWorkflows(client, tenantId);
  const runs = await listWorkflowRuns(client, tenantId);
  const enrollments = await listWorkflowEnrollments(client, tenantId);
  const leadsRes = await client.query(
    `select l.id, p.first_name, p.last_name, p.email, l.status
       from leads l join persons p on p.id = l.person_id
      where l.tenant_id = $1 and l.deleted_at is null
      order by l.first_seen_at desc limit 100`,
    [tenantId],
  );
  const mailbox = await senderMailbox(client, tenantId);
  return {
    settings,
    reviews,
    social,
    pages,
    forms,
    formSubmissions,
    products,
    payments,
    inquiries,
    schedules,
    workflows,
    runs,
    enrollments,
    leads: leadsRes.rows as { id: string; first_name: string; last_name: string; email: string | null; status: string }[],
    status: {
      stripe_configured: Boolean(cfg.stripeKey),
      social_postiz_configured: socialStatus(cfg).postiz_configured,
      social_ayrshare_configured: socialStatus(cfg).ayrshare_configured,
      social_webhook_configured: socialStatus(cfg).webhook_configured,
      social_worker_configured: socialStatus(cfg).worker_configured,
      ai_configured: Boolean(cfg.aiKey) || platformAi,
      email_ready: Boolean(mailbox),
    },
    billing,
  };
}

export const socialPostUpdateSchema = socialUpdateSchema;
export const landingPageUpdateSchema = landingUpdateSchema;
export const reviewUpdateRequestSchema = reviewUpdateSchema;
export const reportScheduleUpdateInputSchema = reportScheduleUpdateSchema;
export const workflowUpdateInputSchema = workflowUpdateSchema;
export const aiDraftSocialSchema = socialDraftSchema;
export const aiDraftWorkflowSchema = workflowDraftSchema;
