import crypto from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { PRODUCTS } from './constants.js';
import { isEmail, normalizeEmail, normalizePhone } from './normalize.js';
import { createLead } from './leads.js';
import { getBranding } from './branding.js';

/**
 * Growth Suite forms and surveys. Each agency owns its forms, public pages and
 * submissions. A submission can create a lead and enroll that lead in matching workflows.
 */

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

export const FORM_KINDS = ['form', 'survey'] as const;
export type FormKind = (typeof FORM_KINDS)[number];

export const FORM_FIELD_TYPES = [
  'text', 'email', 'phone', 'textarea', 'select', 'radio', 'checkbox', 'rating', 'hidden',
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export interface GrowthFormField {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  placeholder: string;
  options: string[];
  help: string;
}

export interface GrowthForm {
  id: string;
  name: string;
  kind: FormKind;
  slug: string;
  title: string;
  description: string;
  submit_label: string;
  success_message: string;
  redirect_url: string | null;
  fields: GrowthFormField[];
  consent_text: string;
  require_consent: boolean;
  published: boolean;
  views: number;
  submissions: number;
  created_at: string;
  updated_at: string;
}

export interface GrowthFormSubmission {
  id: string;
  form_id: string;
  form_name: string;
  form_kind: FormKind;
  lead_id: string | null;
  answers: Record<string, unknown>;
  submitter_name: string | null;
  submitter_email: string | null;
  submitter_phone: string | null;
  created_at: string;
}

export const formFieldSchema = z.object({
  key: z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'Field keys use letters, numbers and underscores.'),
  label: z.string().trim().min(1).max(120),
  type: z.enum(FORM_FIELD_TYPES).default('text'),
  required: z.boolean().optional().default(false),
  placeholder: z.string().trim().max(160).optional().nullable(),
  options: z.array(z.string().trim().min(1).max(120)).max(30).optional().nullable(),
  help: z.string().trim().max(200).optional().nullable(),
});

const slugSchema = z.string().trim().toLowerCase().min(2).max(60).regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, 'Use letters, numbers and dashes.');

function cleanHttpUrl(v: string | null | undefined): string | null {
  if (!v) return null;
  const text = v.trim();
  return /^https?:\/\/[^\s]+$/i.test(text) ? text.slice(0, 500) : null;
}

export const growthFormSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(FORM_KINDS).optional().default('form'),
  slug: slugSchema,
  title: z.string().trim().max(160).optional().default(''),
  description: z.string().trim().max(2000).optional().default(''),
  submit_label: z.string().trim().max(60).optional().default('Submit'),
  success_message: z.string().trim().max(500).optional().default('Thank you! We received your answer.'),
  redirect_url: z.string().trim().max(500).optional().nullable(),
  fields: z.array(formFieldSchema).min(1).max(30),
  consent_text: z.string().trim().max(500).optional().default('I agree to be contacted about my request.'),
  require_consent: z.boolean().optional().default(true),
  published: z.boolean().optional().default(false),
});

export const growthFormUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(FORM_KINDS).optional(),
  slug: slugSchema.optional(),
  title: z.string().trim().max(160).optional(),
  description: z.string().trim().max(2000).optional(),
  submit_label: z.string().trim().max(60).optional(),
  success_message: z.string().trim().max(500).optional(),
  redirect_url: z.string().trim().max(500).optional().nullable(),
  fields: z.array(formFieldSchema).min(1).max(30).optional(),
  consent_text: z.string().trim().max(500).optional(),
  require_consent: z.boolean().optional(),
  published: z.boolean().optional(),
});

function sanitizeFields(raw: unknown): GrowthFormField[] {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = []; }
  }
  if (!Array.isArray(parsed)) return [];
  const out: GrowthFormField[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    const result = formFieldSchema.safeParse(item);
    if (!result.success) continue;
    const f = result.data;
    const key = f.key.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: f.label.trim(),
      type: f.type,
      required: Boolean(f.required),
      placeholder: (f.placeholder ?? '').trim(),
      options: (f.options ?? []).map((o) => o.trim()).filter(Boolean),
      help: (f.help ?? '').trim(),
    });
    if (out.length >= 30) break;
  }
  return out;
}

function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string') return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function mapForm(r: Record<string, any>): GrowthForm {
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    kind: String(r.kind) === 'survey' ? 'survey' : 'form',
    slug: String(r.slug ?? ''),
    title: String(r.title ?? ''),
    description: String(r.description ?? ''),
    submit_label: String(r.submit_label ?? 'Submit'),
    success_message: String(r.success_message ?? ''),
    redirect_url: (r.redirect_url as string | null) ?? null,
    fields: sanitizeFields(r.fields_json),
    consent_text: String(r.consent_text ?? ''),
    require_consent: Boolean(r.require_consent),
    published: Boolean(r.published),
    views: Number(r.views ?? 0),
    submissions: Number(r.submissions ?? 0),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at ?? r.created_at),
  };
}

function mapSubmission(r: Record<string, any>): GrowthFormSubmission {
  return {
    id: String(r.id),
    form_id: String(r.form_id),
    form_name: String(r.form_name ?? ''),
    form_kind: String(r.form_kind) === 'survey' ? 'survey' : 'form',
    lead_id: (r.lead_id as string | null) ?? null,
    answers: parseJsonRecord(r.answers_json),
    submitter_name: (r.submitter_name as string | null) ?? null,
    submitter_email: (r.submitter_email as string | null) ?? null,
    submitter_phone: (r.submitter_phone as string | null) ?? null,
    created_at: String(r.created_at),
  };
}

async function assertSlugFree(client: Db, slug: string, exceptId: string | null): Promise<void> {
  const res = await client.query(
    'select id from growth_forms where slug = $1 and ($2 is null or id <> $2) limit 1',
    [slug, exceptId],
  );
  if (res.rows[0]) throw new DomainError('slug_in_use', 409, 'That form link is already used. Choose another address.');
}

export async function listGrowthForms(client: Db, tenantId: string): Promise<GrowthForm[]> {
  const res = await client.query('select * from growth_forms where tenant_id = $1 order by created_at desc limit 100', [tenantId]);
  return res.rows.map(mapForm);
}

export async function listFormSubmissions(client: Db, tenantId: string): Promise<GrowthFormSubmission[]> {
  const res = await client.query(
    `select s.*, f.name as form_name, f.kind as form_kind
       from growth_form_submissions s
       join growth_forms f on f.id = s.form_id and f.tenant_id = s.tenant_id
      where s.tenant_id = $1
      order by s.created_at desc limit 100`,
    [tenantId],
  );
  return res.rows.map(mapSubmission);
}

export async function createGrowthForm(
  client: Db,
  tenantId: string,
  input: z.infer<typeof growthFormSchema>,
  userId: string | null,
): Promise<GrowthForm> {
  const slug = input.slug.trim().toLowerCase();
  await assertSlugFree(client, slug, null);
  const fields = sanitizeFields(input.fields);
  if (fields.length === 0) throw new DomainError('fields_required', 422, 'Add at least one form field.');
  const id = uuid();
  const now = nowIso();
  await client.query(
    `insert into growth_forms
       (id, tenant_id, name, kind, slug, title, description, submit_label, success_message, redirect_url,
        fields_json, consent_text, require_consent, published, created_by, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)`,
    [
      id, tenantId, input.name, input.kind, slug, input.title || input.name, input.description,
      input.submit_label || 'Submit', input.success_message || 'Thank you! We received your answer.',
      cleanHttpUrl(input.redirect_url), JSON.stringify(fields), input.consent_text || 'I agree to be contacted about my request.',
      input.require_consent ? 1 : 0, input.published ? 1 : 0, userId, now,
    ],
  );
  const row = await client.query('select * from growth_forms where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapForm(row.rows[0]);
}

export async function updateGrowthForm(
  client: Db,
  tenantId: string,
  id: string,
  input: z.infer<typeof growthFormUpdateSchema>,
): Promise<GrowthForm> {
  const cur = await client.query('select * from growth_forms where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Form not found.');
  const form = mapForm(cur.rows[0]);
  const slug = input.slug === undefined ? form.slug : input.slug.trim().toLowerCase();
  if (slug !== form.slug) await assertSlugFree(client, slug, id);
  const fields = input.fields === undefined ? form.fields : sanitizeFields(input.fields);
  if (fields.length === 0) throw new DomainError('fields_required', 422, 'Add at least one form field.');
  const redirect = input.redirect_url === undefined ? form.redirect_url : cleanHttpUrl(input.redirect_url);
  await client.query(
    `update growth_forms set
       name = $3, kind = $4, slug = $5, title = $6, description = $7, submit_label = $8,
       success_message = $9, redirect_url = $10, fields_json = $11, consent_text = $12,
       require_consent = $13, published = $14, updated_at = $15
     where id = $1 and tenant_id = $2`,
    [
      id, tenantId, input.name ?? form.name, input.kind ?? form.kind, slug,
      input.title ?? form.title, input.description ?? form.description,
      input.submit_label ?? form.submit_label, input.success_message ?? form.success_message,
      redirect, JSON.stringify(fields), input.consent_text ?? form.consent_text,
      (input.require_consent ?? form.require_consent) ? 1 : 0,
      (input.published ?? form.published) ? 1 : 0, nowIso(),
    ],
  );
  const next = await client.query('select * from growth_forms where id = $1 and tenant_id = $2', [id, tenantId]);
  return mapForm(next.rows[0]);
}

export async function deleteGrowthForm(client: Db, tenantId: string, id: string): Promise<{ ok: true }> {
  const res = await client.query('delete from growth_forms where id = $1 and tenant_id = $2', [id, tenantId]);
  if (res.rowCount === 0) throw new DomainError('not_found', 404, 'Form not found.');
  return { ok: true };
}

export async function getPublicGrowthForm(client: Db, tenantId: string, slug: string) {
  const res = await client.query('select * from growth_forms where tenant_id = $1 and slug = $2 and published = 1 limit 1', [tenantId, slug]);
  if (!res.rows[0]) return null;
  await client.query('update growth_forms set views = views + 1 where id = $1 and tenant_id = $2', [res.rows[0].id, tenantId]);
  const brand = await getBranding(client, tenantId);
  return { form: mapForm(res.rows[0]), brand };
}

export async function findTenantByFormSlug(client: Db, slug: string): Promise<string | null> {
  const res = await client.query('select tenant_id from growth_forms where slug = $1 and published = 1 limit 1', [slug]);
  return res.rows[0] ? String(res.rows[0].tenant_id) : null;
}

export const formSubmitSchema = z.object({
  answers: z.record(z.string(), z.unknown()).default({}),
  consent: z.boolean().optional(),
  // Spam trap: real visitors never see or fill this field.
  website: z.string().max(200).optional().nullable(),
});

type CleanedAnswer = string | boolean | number | string[];

function answerText(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function isBlank(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'boolean') return v === false;
  return false;
}

/** Validate each configured field. Unknown fields are ignored so bots cannot store junk. */
function cleanAnswers(fields: GrowthFormField[], raw: Record<string, unknown>): { answers: Record<string, CleanedAnswer>; firstError: string | null } {
  const answers: Record<string, CleanedAnswer> = {};
  for (const f of fields) {
    let v = raw[f.key];
    if (f.required && isBlank(v)) return { answers, firstError: `${f.label} is required.` };
    if (isBlank(v)) {
      if (f.type === 'checkbox') answers[f.key] = f.options.length > 0 ? [] : false;
      continue;
    }
    if (f.type === 'email') {
      const s = answerText(v).slice(0, 320);
      if (!isEmail(s)) return { answers, firstError: `Enter a valid email for ${f.label}.` };
      answers[f.key] = s;
    } else if (f.type === 'phone') {
      const s = answerText(v).slice(0, 40);
      if (!/^[+()\d\s.\-]{7,40}$/.test(s)) return { answers, firstError: `Enter a valid phone number for ${f.label}.` };
      answers[f.key] = s;
    } else if (f.type === 'textarea') {
      answers[f.key] = answerText(v).slice(0, 4000);
    } else if (f.type === 'text' || f.type === 'hidden') {
      answers[f.key] = answerText(v).slice(0, 500);
    } else if (f.type === 'select' || f.type === 'radio') {
      const s = answerText(v).slice(0, 120);
      if (f.options.length > 0 && !f.options.includes(s)) return { answers, firstError: `Choose a valid option for ${f.label}.` };
      answers[f.key] = s;
    } else if (f.type === 'checkbox') {
      if (f.options.length > 0) {
        const arr = Array.isArray(v) ? v.map((x) => answerText(x)).filter(Boolean) : [answerText(v)].filter(Boolean);
        if (arr.some((x) => !f.options.includes(x))) return { answers, firstError: `Choose valid options for ${f.label}.` };
        answers[f.key] = arr.slice(0, 30);
      } else {
        answers[f.key] = v === true || v === 'true' || v === 'on' || v === 1;
      }
    } else if (f.type === 'rating') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 5) return { answers, firstError: `Choose a rating from 1 to 5 for ${f.label}.` };
      answers[f.key] = n;
    }
  }
  return { answers, firstError: null };
}

function pickText(answers: Record<string, CleanedAnswer>, key: string): string {
  const v = answers[key];
  return typeof v === 'string' ? v.trim() : '';
}

export async function submitGrowthForm(
  client: Db,
  tenantId: string,
  slug: string,
  input: z.infer<typeof formSubmitSchema>,
  opts: { ip?: string | null; userAgent?: string | null } = {},
): Promise<{ ok: true; lead_id: string | null; submission_id: string; thank_you: string; redirect_url: string | null }> {
  const res = await client.query('select * from growth_forms where tenant_id = $1 and slug = $2 and published = 1 limit 1', [tenantId, slug]);
  const row = res.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Form not found.');
  const form = mapForm(row);
  const thankYou = form.success_message || 'Thank you! We received your answer.';
  // Spam trap: pretend success and do not store or create a lead.
  if (input.website && input.website.trim()) {
    return { ok: true, lead_id: null, submission_id: '', thank_you: thankYou, redirect_url: form.redirect_url };
  }
  if (form.require_consent && input.consent !== true) {
    throw new DomainError('consent_required', 422, `Please agree before you submit: ${form.consent_text || 'I agree to be contacted about my request.'}`);
  }
  const { answers, firstError } = cleanAnswers(form.fields, input.answers ?? {});
  if (firstError) throw new DomainError('validation_error', 422, firstError);

  const emailField = form.fields.find((f) => f.type === 'email');
  const phoneField = form.fields.find((f) => f.type === 'phone');
  const emailRaw = pickText(answers, 'email') || (emailField ? pickText(answers, emailField.key) : '');
  const phoneRaw = pickText(answers, 'phone') || (phoneField ? pickText(answers, phoneField.key) : '');
  const firstRaw = pickText(answers, 'first_name');
  const lastRaw = pickText(answers, 'last_name');
  const fullRaw = pickText(answers, 'full_name') || pickText(answers, 'name');
  let first = firstRaw;
  let last = lastRaw;
  if (!first && fullRaw) {
    const parts = fullRaw.split(/\s+/);
    first = parts[0] ?? '';
    last = last || parts.slice(1).join(' ');
  }
  if (!first) first = 'Website';
  if (!last) last = form.kind === 'survey' ? 'Survey' : 'Lead';
  const name = `${first} ${last}`.trim();
  const emailNorm = emailRaw ? normalizeEmail(emailRaw) : null;
  const phoneNorm = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (form.kind === 'form' && !emailNorm && !phoneNorm) {
    throw new DomainError('contact_required', 422, 'Enter an email or a phone number.');
  }

  let leadId: string | null = null;
  if (emailNorm || phoneNorm) {
    // Double-submit guard: reuse the same lead for a matching email or phone from the last 2 minutes.
    const dup = await client.query(
      `select l.id from leads l join persons p on p.id = l.person_id
        where l.tenant_id = $1 and l.deleted_at is null and l.first_seen_at >= $2
          and (($3 is not null and p.email_normalized = $3) or ($4 is not null and p.phone_e164 = $4))
        order by l.first_seen_at desc limit 1`,
      [tenantId, new Date(Date.now() - 2 * 60_000).toISOString(), emailNorm, phoneNorm],
    );
    if (dup.rows[0]) {
      leadId = String(dup.rows[0].id);
    } else {
      await client.query(
        `insert into lead_sources (id, tenant_id, source_key, label, channel)
         values ($1, $2, 'growth_form', 'Website form', 'website')
         on conflict (tenant_id, source_key) do nothing`,
        [uuid(), tenantId],
      );
      const owner = await client.query(
        "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
        [tenantId],
      );
      const productRaw = pickText(answers, 'product_interest');
      const product = (PRODUCTS as readonly string[]).includes(productRaw) ? productRaw : undefined;
      const stateRaw = pickText(answers, 'state').toUpperCase();
      const state = /^[A-Z]{2}$/.test(stateRaw) ? stateRaw : undefined;
      const consent = input.consent === true
        ? [{
            channel: 'call' as const,
            purpose: 'service' as const,
            status: 'granted' as const,
            text: (form.consent_text || 'I agree to be contacted about my request.').slice(0, 500),
            source: 'growth_form',
          }]
        : undefined;
      const extra: Record<string, CleanedAnswer> = {};
      for (const [k, v] of Object.entries(answers)) {
        if (!['first_name', 'last_name', 'full_name', 'name', 'email', 'phone', 'city', 'state', 'zip', 'product_interest', 'message'].includes(k)) {
          extra[k] = v;
        }
      }
      const created = await createLead(
        client,
        tenantId,
        {
          first_name: first.slice(0, 120),
          last_name: last.slice(0, 120),
          email: emailRaw || undefined,
          phone: phoneRaw || undefined,
          city: pickText(answers, 'city') || undefined,
          state: state as never,
          zip: pickText(answers, 'zip') || undefined,
          product_interest: product as never,
          consent,
          attribution: { landing_page_url: `/f/${slug}`, utm_source: 'growth_form' },
          metadata: { growth_form: slug, form_kind: form.kind, message: pickText(answers, 'message') || undefined, answers: extra },
        },
        {
          sourceKey: 'growth_form',
          assignedUserId: owner.rows[0]?.id ?? null,
          actorType: 'api',
          ip: opts.ip ?? null,
          userAgent: opts.userAgent ?? null,
        },
      );
      leadId = created.leadId;
    }
  }

  const submissionId = uuid();
  await client.query(
    `insert into growth_form_submissions
       (id, tenant_id, form_id, lead_id, answers_json, submitter_name, submitter_email, submitter_phone, ip, user_agent, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      submissionId, tenantId, form.id, leadId, JSON.stringify(answers), name,
      emailNorm, phoneNorm, opts.ip ?? null, opts.userAgent ?? null, nowIso(),
    ],
  );
  await client.query('update growth_forms set submissions = submissions + 1 where id = $1 and tenant_id = $2', [form.id, tenantId]);
  return { ok: true, lead_id: leadId, submission_id: submissionId, thank_you: thankYou, redirect_url: form.redirect_url };
}

// ---------- public HTML page ----------

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fieldHtml(f: GrowthFormField): string {
  const req = f.required ? ' required' : '';
  const label = escapeHtml(f.label);
  const key = escapeHtml(f.key);
  const ph = f.placeholder ? ` placeholder="${escapeHtml(f.placeholder)}"` : '';
  const help = f.help ? `<small class="help">${escapeHtml(f.help)}</small>` : '';
  const opts = f.options.length > 0
    ? f.options
    : (f.key === 'product_interest' ? [...PRODUCTS] : []);
  let input = '';
  if (f.type === 'textarea') {
    input = `<textarea data-field="${key}" data-type="textarea" rows="4" maxlength="4000"${ph}${req}></textarea>`;
  } else if (f.type === 'select') {
    input = `<select data-field="${key}" data-type="select"${req}><option value="">Select one</option>${opts.map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o.replace(/_/g, ' '))}</option>`).join('')}</select>`;
  } else if (f.type === 'radio') {
    input = `<div class="choices">${opts.map((o, i) => `<label class="choice"><input type="radio" data-field="${key}" data-type="radio" name="gf-${key}" value="${escapeHtml(o)}"${i === 0 && f.required ? ' required' : ''}> ${escapeHtml(o.replace(/_/g, ' '))}</label>`).join('')}</div>`;
  } else if (f.type === 'checkbox' && opts.length > 0) {
    input = `<div class="choices">${opts.map((o) => `<label class="choice"><input type="checkbox" data-field="${key}" data-type="checkbox" data-multi="1" value="${escapeHtml(o)}"> ${escapeHtml(o.replace(/_/g, ' '))}</label>`).join('')}</div>`;
  } else if (f.type === 'checkbox') {
    input = `<label class="choice"><input type="checkbox" data-field="${key}" data-type="checkbox"${req}> ${f.required ? 'Yes' : 'Check to select'}</label>`;
  } else if (f.type === 'rating') {
    input = `<select data-field="${key}" data-type="rating"${req}><option value="">Choose a rating</option>${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${n} / 5</option>`).join('')}</select>`;
  } else if (f.type === 'hidden') {
    return `<input type="hidden" data-field="${key}" data-type="hidden" value="${escapeHtml(f.placeholder)}">`;
  } else {
    const type = f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : 'text';
    input = `<input type="${type}" data-field="${key}" data-type="${type}" maxlength="${type === 'email' ? 320 : 160}"${ph}${req}>`;
  }
  return `<div class="field"><label>${label}${f.required ? ' *' : ''}</label>${input}${help}</div>`;
}

export function renderGrowthFormHtml(
  form: GrowthForm,
  brand: { brand_name: string; color_primary: string; logo_url?: string | null },
): string {
  const accent = /^#[0-9a-fA-F]{6}$/.test(brand.color_primary) ? brand.color_primary : '#1f4fd1';
  const fields = form.fields.map(fieldHtml).join('');
  const consentBlock = form.require_consent
    ? `<label class="consent"><input type="checkbox" name="consent" required> ${escapeHtml(form.consent_text || 'I agree to be contacted about my request.')}</label>`
    : '';
  const logo = brand.logo_url ? `<img src="${escapeHtml(brand.logo_url)}" alt="" class="logo">` : '';
  const title = form.title || form.name;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} — ${escapeHtml(brand.brand_name)}</title>
<style>
  *{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#13203a;background:#f5f7fb;line-height:1.5}
  .bar{display:flex;align-items:center;gap:10px;padding:16px 22px;background:#fff;border-bottom:1px solid #e4e9f2}.logo{height:28px;width:auto}.bar b{font-size:16px}
  .wrap{max-width:${form.kind === 'survey' ? '680px' : '760px'};margin:0 auto;padding:36px 20px}
  .hero{text-align:center;margin-bottom:22px}.hero h1{font-size:34px;line-height:1.15;margin:0 0 8px;letter-spacing:-.5px}.hero p{color:#4a5872;margin:0;white-space:pre-line}
  .card{background:#fff;border:1px solid #e4e9f2;border-radius:18px;padding:24px;box-shadow:0 20px 45px -30px rgba(15,30,61,.45)}
  .field{margin-bottom:14px}label{display:block;font-size:12px;font-weight:700;color:#3d4a63;margin:0 0 5px}.help{display:block;color:#68758d;font-size:11px;margin-top:4px}
  input[type=text],input[type=email],input[type=tel],select,textarea{width:100%;padding:10px 12px;border:1px solid #d4dbe8;border-radius:10px;font-size:14px;font-family:inherit;background:#fff}
  .choices{display:flex;flex-wrap:wrap;gap:8px 16px}.choice{display:flex;align-items:center;gap:7px;font-size:14px;font-weight:500;color:#25324a;margin:0}.choice input{width:auto}
  .consent{display:flex;gap:8px;align-items:flex-start;font-size:12px;color:#4a5872;margin:14px 0;font-weight:500}.consent input{width:auto;margin-top:3px}
  button{width:100%;margin-top:8px;padding:12px;border:0;border-radius:11px;background:${accent};color:#fff;font-size:15px;font-weight:700;cursor:pointer}
  .msg{margin-top:12px;font-size:14px;padding:10px;border-radius:10px;display:none}.msg.ok{display:block;background:#e6f6ec;color:#1c5c37}.msg.err{display:block;background:#fdeaea;color:#8f1d14}
</style></head><body>
<div class="bar">${logo}<b>${escapeHtml(brand.brand_name)}</b></div>
<div class="wrap">
  <div class="hero"><h1>${escapeHtml(title)}</h1>${form.description ? `<p>${escapeHtml(form.description)}</p>` : ''}</div>
  <form class="card" id="gf-form" novalidate>
    ${fields}
    ${consentBlock}
    <div style="position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
    <button type="submit">${escapeHtml(form.submit_label || 'Submit')}</button>
    <div class="msg" id="gf-msg" role="status"></div>
  </form>
</div>
<script>
(function(){
  var f=document.getElementById('gf-form'),m=document.getElementById('gf-msg');
  f.addEventListener('submit',function(e){
    e.preventDefault();m.className='msg';m.textContent='';
    var answers={};
    f.querySelectorAll('[data-field]').forEach(function(el){
      var key=el.getAttribute('data-field'),type=el.getAttribute('data-type');
      if(type==='checkbox'){
        if(el.hasAttribute('data-multi')){
          if(el.checked){(answers[key]=answers[key]||[]).push(el.value);}
        } else {answers[key]=el.checked;}
      } else if(type==='radio'){
        if(el.checked){answers[key]=el.value;}
      } else if(type==='rating'){
        if(el.value){answers[key]=Number(el.value);}
      } else if(el.value!==undefined){
        answers[key]=el.value;
      }
    });
    var c=f.querySelector('[name=consent]');
    var payload={answers:answers};
    if(c){payload.consent=!!c.checked;}
    var w=f.querySelector('[name=website]');if(w){payload.website=w.value;}
    fetch('/api/v1/forms/${encodeURIComponent(form.slug)}/submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
      .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j};});})
      .then(function(res){
        if(res.ok){
          m.className='msg ok';m.textContent=res.j.thank_you||'Thank you!';
          if(res.j.redirect_url){window.location.href=res.j.redirect_url;return;}
          f.reset();
        } else {
          m.className='msg err';m.textContent=(res.j&&res.j.message)||'Please check the form and try again.';
        }
      })
      .catch(function(){m.className='msg err';m.textContent='Network error. Please try again.';});
  });
})();
</script>
</body></html>`;
}
