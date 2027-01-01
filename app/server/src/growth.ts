import crypto from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { PRODUCTS } from './constants.js';
import { isEmail, normalizeEmail } from './normalize.js';
import { createLead } from './leads.js';
import { getBranding } from './branding.js';
import { buildDigestData, digestText } from './automations.js';
import { aiDraft, aiDraftJson } from './ai.js';
import { searchKnowledge } from './knowledge.js';

/**
 * Growth suite: reviews, social planner, landing pages, payments, AI receptionist,
 * scheduled reports and AI workflows. Every automation stays off until the owner turns it on.
 * External sends use the existing CRM email queue or configured webhooks only.
 */

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

export const SOCIAL_CHANNELS = ['facebook', 'instagram', 'linkedin', 'google_business', 'x', 'tiktok', 'youtube'] as const;
export type SocialChannel = (typeof SOCIAL_CHANNELS)[number];

export const WORKFLOW_TRIGGERS = ['new_lead', 'appointment_booked', 'policy_issued', 'no_contact'] as const;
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
  payments_enabled: boolean;
  payment_instructions: string;
  social_auto_publish: boolean;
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
    payments_enabled: Boolean(r.payments_enabled),
    payment_instructions: String(r.payment_instructions ?? ''),
    social_auto_publish: Boolean(r.social_auto_publish),
    updated_at: r.updated_at,
  };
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
  payments_enabled: z.boolean().optional(),
  payment_instructions: z.string().trim().max(2000).optional(),
  social_auto_publish: z.boolean().optional(),
});

export async function updateGrowthSettings(
  client: Db,
  tenantId: string,
  input: z.infer<typeof growthSettingsSchema>,
  userId: string | null,
  ip?: string | null,
): Promise<GrowthSettings> {
  const cur = await getGrowthSettings(client, tenantId);
  const cleanUrl = (v: string | null | undefined, fallback: string | null): string | null => {
    if (v === undefined) return fallback;
    if (v === null || v === '') return null;
    return /^https?:\/\//i.test(v) ? v : null;
  };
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
    payments_enabled: input.payments_enabled ?? cur.payments_enabled,
    payment_instructions: input.payment_instructions ?? cur.payment_instructions,
    social_auto_publish: input.social_auto_publish ?? cur.social_auto_publish,
  };
  await client.query(
    `update growth_settings set reviews_enabled = $2, review_delay_days = $3, review_subject_en = $4, review_body_en = $5,
       review_subject_es = $6, review_body_es = $7, google_review_url = $8, facebook_review_url = $9,
       receptionist_enabled = $10, receptionist_ai_enabled = $11, receptionist_greeting = $12, receptionist_after_hours = $13,
       receptionist_forward_phone = $14, receptionist_sms_reply = $15, payments_enabled = $16, payment_instructions = $17,
       social_auto_publish = $18, updated_at = $19
     where tenant_id = $1`,
    [
      tenantId, next.reviews_enabled ? 1 : 0, next.review_delay_days, next.review_subject_en, next.review_body_en,
      next.review_subject_es, next.review_body_es, next.google_review_url, next.facebook_review_url,
      next.receptionist_enabled ? 1 : 0, next.receptionist_ai_enabled ? 1 : 0, next.receptionist_greeting,
      next.receptionist_after_hours, next.receptionist_forward_phone, next.receptionist_sms_reply,
      next.payments_enabled ? 1 : 0, next.payment_instructions, next.social_auto_publish ? 1 : 0, nowIso(),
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

async function queueAgencyEmail(client: Db, tenantId: string, recipient: string, subject: string, body: string): Promise<boolean> {
  const box = await senderMailbox(client, tenantId);
  if (!box) return false;
  const now = nowIso();
  await client.query(
    `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, recipient_email, recipient_name, subject, body, created_at, updated_at)
     values ($1, $2, 'alert', 'queued', $3, $4, $5, $6, $7, $8, $8)`,
    [uuid(), tenantId, box.id, recipient, null, subject, body, now],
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
  const id = uuid();
  const token = crypto.randomBytes(18).toString('hex');
  await client.query(
    `insert into review_requests (id, tenant_id, lead_id, customer_name, customer_email, token, created_by, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, tenantId, leadId, name, emailNorm, token, userId, nowIso()],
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
  if (!row.customer_email) throw new DomainError('no_email', 422, 'This review request has no email.');
  const settings = await getGrowthSettings(client, tenantId);
  if (!settings.reviews_enabled) throw new DomainError('reviews_disabled', 409, 'Turn on review requests first.');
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
  await client.query(
    "update review_requests set status = case when status = 'pending' then 'sent' else status end, sent_at = $1 where id = $2 and tenant_id = $3",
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
  const settings = await getGrowthSettings(client, tenantId);
  return { ok: true, links: { google: settings.google_review_url, facebook: settings.facebook_review_url } };
}

export async function suggestReviewReply(
  client: Db,
  tenantId: string,
  id: string,
  modelId?: string | null,
): Promise<{ draft: string; model: string }> {
  const res = await client.query('select * from review_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = res.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Review request not found.');
  if (!row.feedback) throw new DomainError('no_feedback', 422, 'This customer has not left written feedback yet.');
  const agency = await tenantName(client, tenantId);
  const result = await aiDraft(
    'Write a short, warm public reply from the insurance agency to a customer review. 2 to 4 sentences. Thank the customer, ' +
      'never confirm policy details or promises, never give medical or legal advice, and never ask for private information in the reply. ' +
      'If the review is negative, invite the customer to call the office. Reply in the language of the review. Return only the reply text.',
    `Agency: ${agency}\nRating: ${row.rating ?? 'unknown'} out of 5\nReview: ${row.feedback}`,
    modelId,
  );
  await client.query('update review_requests set ai_reply = $1 where id = $2 and tenant_id = $3', [result.text, id, tenantId]);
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
  baseUrl = '',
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
  if (input.publish_now) return publishSocialPost(client, tenantId, id, baseUrl);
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
  baseUrl = '',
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
  if (status === 'queued' && baseUrl) return publishSocialPost(client, tenantId, id, baseUrl);
  const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapSocial(next.rows[0]);
}

export async function deleteSocialPost(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('delete from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Post not found.');
  return { ok: true };
}

export function socialWorkerAuthorized(token: unknown): boolean {
  const expected = process.env.SOCIAL_WORKER_TOKEN?.trim() ?? '';
  if (!expected || typeof token !== 'string' || !token) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function socialStatus() {
  return {
    webhook_configured: Boolean(process.env.SOCIAL_PUBLISH_URL?.trim()),
    worker_configured: Boolean(process.env.SOCIAL_WORKER_TOKEN?.trim()),
  };
}

export async function publishSocialPost(
  client: Db,
  tenantId: string,
  id: string,
  _baseUrl = '',
): Promise<SocialPost> {
  const cur = await client.query('select * from social_posts where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Post not found.');
  if (row.status === 'published') return mapSocial(row);
  const webhook = process.env.SOCIAL_PUBLISH_URL?.trim();
  if (!webhook) {
    const worker = process.env.SOCIAL_WORKER_TOKEN?.trim();
    if (!worker) {
      throw new DomainError('social_not_configured', 409, 'Set SOCIAL_PUBLISH_URL or SOCIAL_WORKER_TOKEN on the server to publish posts. You can still save posts and schedule them.');
    }
    await client.query("update social_posts set status = 'queued', error = null, updated_at = $1 where id = $2 and tenant_id = $3", [nowIso(), id, tenantId]);
    const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
    return mapSocial(next.rows[0]);
  }
  let ok = false;
  let errorText = '';
  let externalId: string | null = null;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = process.env.SOCIAL_PUBLISH_TOKEN?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(webhook, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        post_id: row.id,
        channel: row.channel,
        body: row.body,
        link_url: row.link_url,
        media_url: row.media_url,
        scheduled_at: row.scheduled_at,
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
  if (ok) {
    await client.query(
      "update social_posts set status = 'published', published_at = $1, external_id = $2, error = null, updated_at = $1 where id = $3 and tenant_id = $4",
      [nowIso(), externalId, id, tenantId],
    );
  } else {
    await client.query(
      "update social_posts set status = 'failed', error = $1, updated_at = $2 where id = $3 and tenant_id = $4",
      [errorText, nowIso(), id, tenantId],
    );
  }
  const next = await client.query('select * from social_posts where id = $1 and tenant_id = $2', [id, tenantId]);
  if (!ok) throw new DomainError('social_publish_failed', 502, `The social webhook failed (${errorText}). Check SOCIAL_PUBLISH_URL and SOCIAL_PUBLISH_TOKEN.`);
  return mapSocial(next.rows[0]);
}

/** Timer hook: publish due posts when a webhook is configured. Worker tokens use the claim routes instead. */
export async function processDueSocialPosts(client: Db, tenantId: string): Promise<number> {
  if (!process.env.SOCIAL_PUBLISH_URL?.trim()) return 0;
  const res = await client.query(
    "select id from social_posts where tenant_id = $1 and status = 'scheduled' and scheduled_at is not null and scheduled_at <= $2 order by scheduled_at asc limit 10",
    [tenantId, nowIso()],
  );
  let done = 0;
  for (const row of res.rows) {
    try {
      await publishSocialPost(client, tenantId, String(row.id));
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
  input: z.infer<typeof socialDraftSchema>,
): Promise<{ posts: { body: string }[]; model: string }> {
  const count = input.count ?? 3;
  const { obj, model } = await aiDraftJson(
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
  const exists = await client.query('select id from landing_pages where tenant_id = $1 and slug = $2 limit 1', [tenantId, input.slug]);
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
    const dup = await client.query('select id from landing_pages where tenant_id = $1 and slug = $2 and id <> $3 limit 1', [tenantId, slug, id]);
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
    <label class="consent"><input type="checkbox" name="consent" style="width:auto;margin-top:3px"> I agree to be contacted by ${escapeHtml(brand.brand_name)} about my request.</label>
    <button type="submit">${escapeHtml(page.cta_label || 'Get my free quote')}</button>
    <div class="msg" id="lp-msg"></div>
  </form>
</div>
<script>
(function(){var f=document.getElementById('lp-form'),m=document.getElementById('lp-msg');
f.addEventListener('submit',function(e){e.preventDefault();m.className='msg';m.textContent='';
var fd=new FormData(f),o={};fd.forEach(function(v,k){o[k]=v});o.consent=!!o.consent;
fetch('/api/v1/sites/${encodeURIComponent(page.slug)}/submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(o)})
.then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
.then(function(res){if(res.ok){m.className='msg ok';m.textContent=res.j.thank_you||'Thank you!';f.reset();}
else{m.className='msg err';m.textContent=(res.j&&res.j.message)||'Please check the form and try again.';}})
.catch(function(){m.className='msg err';m.textContent='Network error. Please try again.';});});})();
</script>
</body></html>`;
}

// ---------- payments ----------

export interface PaymentRequest {
  id: string;
  lead_id: string | null;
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
  customer_name: z.string().trim().max(160).optional().nullable(),
  customer_email: z.string().trim().max(320).optional().nullable(),
  description: z.string().trim().min(1).max(300),
  amount_cents: z.coerce.number().int().min(50).max(10_000_000),
  currency: z.string().trim().min(3).max(3).optional(),
  create_checkout: z.boolean().optional(),
});

export function stripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

async function startStripeCheckout(
  client: Db,
  tenantId: string,
  payment: PaymentRequest,
  baseUrl: string,
): Promise<PaymentRequest> {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new DomainError('stripe_not_configured', 409, 'Add STRIPE_SECRET_KEY on the server to take card payments online.');
  const onlineSettings = await getGrowthSettings(client, tenantId);
  if (!onlineSettings.payments_enabled) {
    throw new DomainError('payments_disabled', 409, 'Turn on online card payments in Payment settings first.');
  }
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
  await client.query(
    'update payment_requests set stripe_session_id = $1, stripe_checkout_url = $2, updated_at = $3 where id = $4 and tenant_id = $5',
    [data.id, data.url, nowIso(), payment.id, tenantId],
  );
  return { ...payment, stripe_session_id: data.id, stripe_checkout_url: data.url };
}

export async function createPaymentRequest(
  client: Db,
  tenantId: string,
  input: z.infer<typeof paymentCreateSchema>,
  userId: string | null,
  ip?: string | null,
  baseUrl = '',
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
  const currency = /^[a-z]{3}$/.test(input.currency ?? 'usd') ? (input.currency ?? 'usd').toLowerCase() : 'usd';
  if (input.create_checkout) {
    if (!stripeConfigured()) throw new DomainError('stripe_not_configured', 409, 'Add STRIPE_SECRET_KEY on the server to take card payments online.');
    const online = await getGrowthSettings(client, tenantId);
    if (!online.payments_enabled) throw new DomainError('payments_disabled', 409, 'Turn on online card payments in Payment settings first.');
  }
  const id = uuid();
  const token = crypto.randomBytes(18).toString('hex');
  await client.query(
    `insert into payment_requests (id, tenant_id, lead_id, customer_name, customer_email, description, amount_cents, currency, token, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
    [id, tenantId, leadId, name, emailNorm, input.description, input.amount_cents, currency, token, userId, nowIso()],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'growth.payment_requested', 'payment_request', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ amount_cents: input.amount_cents, currency, lead_id: leadId }), ip ?? null],
  );
  const row = await client.query('select * from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
  let payment = mapPayment(row.rows[0]);
  if (input.create_checkout) {
    payment = await startStripeCheckout(client, tenantId, payment, baseUrl);
  }
  return payment;
}

export async function syncPayment(client: Db, tenantId: string, id: string): Promise<PaymentRequest> {
  const cur = await client.query('select * from payment_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Payment request not found.');
  if (row.status === 'paid') return mapPayment(row);
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || !row.stripe_session_id) return mapPayment(row);
  let paid = false;
  try {
    const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(String(row.stripe_session_id))}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      const data = (await res.json()) as { payment_status?: string };
      paid = data.payment_status === 'paid';
    }
  } catch {
    paid = false;
  }
  if (paid) {
    await client.query(
      "update payment_requests set status = 'paid', paid_at = $1, updated_at = $1 where id = $2 and tenant_id = $3",
      [nowIso(), id, tenantId],
    );
    const next = await client.query('select * from payment_requests where id = $1 and tenant_id = $2', [id, tenantId]);
    return mapPayment(next.rows[0]);
  }
  return mapPayment(row);
}

export async function markPaymentPaid(client: Db, tenantId: string, id: string, userId: string | null, ip?: string | null): Promise<PaymentRequest> {
  const cur = await client.query('select * from payment_requests where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Payment request not found.');
  await client.query(
    "update payment_requests set status = 'paid', paid_at = coalesce(paid_at, $1), updated_at = $1 where id = $2 and tenant_id = $3",
    [nowIso(), id, tenantId],
  );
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

export async function syncPublicPayment(client: Db, tenantId: string, token: string): Promise<{ status: string }> {
  const res = await client.query('select id from payment_requests where token = $1 and tenant_id = $2 limit 1', [token, tenantId]);
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Payment link not found.');
  const p = await syncPayment(client, tenantId, String(res.rows[0].id));
  return { status: p.status };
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
var extra='';if(res.j.links){if(res.j.links.google)extra+='<a href="'+res.j.links.google+'" target="_blank" rel="noopener">Review us on Google</a>';if(res.j.links.facebook)extra+='<a href="'+res.j.links.facebook+'" target="_blank" rel="noopener">Review us on Facebook</a>';}
if(extra){var d=document.createElement('div');d.className='links';d.innerHTML=extra;m.parentNode.appendChild(d);}}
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
  type: 'task' | 'email' | 'wait' | 'review_request';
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
    if (!['task', 'email', 'wait', 'review_request'].includes(type)) continue;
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
  input: z.infer<typeof workflowDraftSchema>,
): Promise<{ name: string; trigger_type: WorkflowTrigger; steps: WorkflowStep[]; summary: string; model: string }> {
  const { obj, model } = await aiDraftJson(
    'You build simple follow-up workflows for a life-insurance CRM. Choose one trigger: new_lead, appointment_booked, policy_issued, no_contact. ' +
      'Choose 2 to 6 steps in order from these types only: "wait" (delay_days 1-30), "task" (title for the agent), "email" (subject and body draft for the agent to review; it does not send email), "review_request" (create a review request; use it only when trigger_type is policy_issued). ' +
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

export async function runWorkflowNow(
  client: Db,
  tenantId: string,
  id: string,
  userId: string | null = null,
): Promise<{ summary: string; tasks: number; reviews: number; leads: number }> {
  const cur = await client.query('select * from workflows where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Workflow not found.');
  const w = mapWorkflow(row);
  const now = nowIso();
  const cutoff = new Date(Date.now() - 7 * 86_400_000).toISOString();
  let leads: Record<string, any>[] = [];
  if (w.trigger_type === 'new_lead') {
    const res = await client.query(
      `select l.id, p.first_name, p.last_name, p.email from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null and l.status not in ('lost') and l.first_seen_at >= $2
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
  const hasTaskStep = w.steps.some((s) => s.type === 'task' || s.type === 'email');
  // Review requests only make sense after a policy is issued.
  const hasReviewStep = w.trigger_type === 'policy_issued' && w.steps.some((s) => s.type === 'review_request');
  const taskStep = w.steps.find((s) => s.type === 'task') ?? w.steps.find((s) => s.type === 'email');
  const waitDays = w.steps.filter((s) => s.type === 'wait').reduce((sum, s) => sum + (s.delay_days ?? 0), 0);
  const dueAt = new Date(Date.now() + waitDays * 86_400_000).toISOString();
  let tasks = 0;
  let reviews = 0;
  for (const lead of leads) {
    const name = `${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim();
    if (hasTaskStep && taskStep) {
      const dup = await client.query(
        "select id from lead_tasks where tenant_id = $1 and lead_id = $2 and source = 'workflow' and automation_key = $3 and status = 'open' limit 1",
        [tenantId, lead.id, w.id],
      );
      if (!dup.rows[0]) {
        const rawTitle = taskStep.type === 'task' ? (taskStep.title || w.name) : `Send email: ${taskStep.subject || w.name}`;
        const title = rawTitle.replace(/\{\{\s*name\s*\}\}/gi, name).slice(0, 200);
        const notes = taskStep.type === 'email' ? (taskStep.body ?? null) : null;
        await client.query(
          `insert into lead_tasks (id, tenant_id, lead_id, title, notes, due_at, status, source, automation_key, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, 'open', 'workflow', $7, $8, $8)`,
          [uuid(), tenantId, lead.id, title, notes, dueAt, w.id, now],
        );
        tasks += 1;
      }
    }
    if (hasReviewStep && lead.email) {
      const dup = await client.query('select id from review_requests where tenant_id = $1 and lead_id = $2 limit 1', [tenantId, lead.id]);
      if (!dup.rows[0]) {
        await client.query(
          `insert into review_requests (id, tenant_id, lead_id, customer_name, customer_email, token, created_by, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [uuid(), tenantId, lead.id, name || 'Customer', normalizeEmail(String(lead.email)), crypto.randomBytes(18).toString('hex'), userId, now],
        );
        reviews += 1;
      }
    }
  }
  const summary = leads.length === 0
    ? 'No matching leads right now.'
    : `Checked ${leads.length} lead(s): created ${tasks} task(s) and ${reviews} review request(s).`;
  await client.query(
    'insert into workflow_runs (id, tenant_id, workflow_id, status, summary, created_at) values ($1, $2, $3, $4, $5, $6)',
    [uuid(), tenantId, w.id, leads.length === 0 ? 'skipped' : 'done', summary, now],
  );
  await client.query('update workflows set last_run_at = $1, updated_at = $1 where id = $2 and tenant_id = $3', [now, w.id, tenantId]);
  return { summary, tasks, reviews, leads: leads.length };
}

export async function runEnabledWorkflows(client: Db, tenantId: string): Promise<number> {
  const cutoff = new Date(Date.now() - 86_400_000).toISOString();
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

export async function receptionistAnswer(
  client: Db,
  tenantId: string,
  input: z.infer<typeof receptionistChatSchema>,
): Promise<{ answer: string; model: string | null }> {
  const settings = await getGrowthSettings(client, tenantId);
  if (!settings.receptionist_enabled) {
    throw new DomainError('receptionist_disabled', 409, 'Turn on the receptionist first.');
  }
  const now = nowIso();
  if (!settings.receptionist_ai_enabled) {
    const answer = settings.receptionist_greeting;
    await client.query(
      "insert into receptionist_inquiries (id, tenant_id, kind, question, answer, created_at) values ($1, $2, 'chat', $3, $4, $5)",
      [uuid(), tenantId, input.question, answer, now],
    );
    return { answer, model: null };
  }
  let answer = settings.receptionist_greeting;
  let model: string | null = null;
  try {
    const hits = await searchKnowledge(client, tenantId, input.question, 4);
    const context = hits.map((h) => `[${h.title}] ${h.content}`).join('\n').slice(0, 6000);
    const history = (input.history ?? []).map((h) => `${h.role === 'user' ? 'Visitor' : 'Agent'}: ${h.content}`).join('\n');
    const agency = await tenantName(client, tenantId);
    const result = await aiDraft(
      'You are the friendly after-hours receptionist for a life-insurance agency. Answer briefly (1 to 3 sentences) using ONLY the knowledge ' +
        'context below. Never invent rates, carriers, coverage, legal, tax or medical advice. Never ask for Social Security numbers, ' +
        'medical details or payment card numbers. If the answer is not in the context, say the team will follow up and offer a call back. ' +
        'Reply in the language of the visitor. Return only the reply text.',
      `Agency: ${agency}\nKnowledge context:\n${context || '(no knowledge documents yet)'}\n\nConversation:\n${history}\nVisitor: ${input.question}`,
      input.model ?? null,
    );
    answer = result.text;
    model = result.model;
  } catch {
    answer = settings.receptionist_after_hours || settings.receptionist_greeting;
  }
  await client.query(
    "insert into receptionist_inquiries (id, tenant_id, kind, question, answer, created_at) values ($1, $2, 'chat', $3, $4, $5)",
    [uuid(), tenantId, input.question, answer, now],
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
  const reply = settings.receptionist_enabled ? settings.receptionist_sms_reply : null;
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

// ---------- overview ----------

export async function getGrowthOverview(client: Db, tenantId: string) {
  const settings = await getGrowthSettings(client, tenantId);
  // Run one query at a time: all of them share one SQLite write transaction, and libSQL
  // does not allow parallel statements on a single transaction.
  const reviews = await listReviews(client, tenantId);
  const social = await listSocialPosts(client, tenantId);
  const pages = await listLandingPages(client, tenantId);
  const payments = await listPayments(client, tenantId);
  const inquiries = await listInquiries(client, tenantId);
  const schedules = await listReportSchedules(client, tenantId);
  const workflows = await listWorkflows(client, tenantId);
  const runs = await listWorkflowRuns(client, tenantId);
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
    payments,
    inquiries,
    schedules,
    workflows,
    runs,
    leads: leadsRes.rows as { id: string; first_name: string; last_name: string; email: string | null; status: string }[],
    status: {
      stripe_configured: stripeConfigured(),
      social_webhook_configured: socialStatus().webhook_configured,
      social_worker_configured: socialStatus().worker_configured,
      email_ready: Boolean(mailbox),
    },
  };
}

export const socialPostUpdateSchema = socialUpdateSchema;
export const landingPageUpdateSchema = landingUpdateSchema;
export const reviewUpdateRequestSchema = reviewUpdateSchema;
export const reportScheduleUpdateInputSchema = reportScheduleUpdateSchema;
export const workflowUpdateInputSchema = workflowUpdateSchema;
export const aiDraftSocialSchema = socialDraftSchema;
export const aiDraftWorkflowSchema = workflowDraftSchema;
