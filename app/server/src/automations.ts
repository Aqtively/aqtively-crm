import crypto from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { config } from './config.js';
import { PRODUCTS } from './constants.js';
import { enqueueAutomationPush } from './push.js';
import { getEmailSettings, sendLeadEmail } from './email.js';
import { createJdiSends } from './jdi.js';
import { saveBusinessMatch } from './businessMatch.js';

/**
 * Prospecting automations. Every automation is OFF until the owner turns it on.
 * Each one reads its own config row, writes a run record, and never picks a carrier
 * or invents a rate. Email goes through the CRM email queue (needs a sender mailbox
 * and a physical address in Email settings). SMS waits for the JDI 10DLC approval.
 */

export const AUTOMATION_KEYS = [
  'speed_to_lead',
  'language_routing',
  'followup_cadence',
  'assessment_followup',
  'prefill_match',
  'hot_lead',
  'referral_engine',
  'reactivation',
  'weekly_digest',
] as const;
export type AutomationKey = (typeof AUTOMATION_KEYS)[number];

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

export type AutomationConfig = Record<string, unknown>;

export const AUTOMATION_DEFAULTS: Record<AutomationKey, AutomationConfig> = {
  speed_to_lead: {
    email_to_lead: true,
    task_due_hours: 24,
    email_subject_en: 'Thank you for reaching out',
    email_body_en:
      'Hi {{first_name}},\n\nThank you for contacting {{agency}} about life insurance. I will call you soon to learn what you need. If you want to talk sooner, reply to this email or call us.\n\nTalk soon.',
    email_subject_es: 'Gracias por comunicarse con nosotros',
    email_body_es:
      'Hola {{first_name}},\n\nGracias por contactar a {{agency}} sobre seguros de vida. Le llamaré pronto para conocer lo que necesita. Si desea hablar antes, responda a este correo o llámenos.\n\nHasta pronto.',
    task_title_en: 'Call new lead: {{name}}',
    task_title_es: 'Llamar al nuevo prospecto: {{name}}',
  },
  language_routing: {
    spanish_user_id: null,
    english_user_id: null,
  },
  followup_cadence: {
    days: 3,
    stages: ['new', 'contact_attempted', 'contacted', 'nurture'],
    action: 'task',
    task_title_en: 'Follow up with {{name}}',
    task_title_es: 'Dar seguimiento a {{name}}',
    email_subject_en: 'Following up on your life insurance options',
    email_body_en:
      'Hi {{first_name}},\n\nI wanted to follow up on your life insurance request. When is a good time for a short call?\n\nThank you.',
    email_subject_es: 'Seguimiento a sus opciones de seguro de vida',
    email_body_es:
      'Hola {{first_name}},\n\nQuería dar seguimiento a su solicitud de seguro de vida. ¿Cuándo tiene unos minutos para una llamada corta?\n\nGracias.',
  },
  assessment_followup: {
    booking_url: '',
    notify_email: '',
  },
  prefill_match: {
    product: 'key_person',
  },
  hot_lead: {
    threshold: 75,
  },
  referral_engine: {
    subject_en: 'Know someone who needs life insurance?',
    body_en:
      'Hi {{first_name}},\n\nThank you for meeting with us. If a friend or family member needs help with life insurance, I would be glad to help them too. Just reply with their name and phone number.\n\nThank you.',
    subject_es: '¿Conoce a alguien que necesite seguro de vida?',
    body_es:
      'Hola {{first_name}},\n\nGracias por reunirse con nosotros. Si un amigo o familiar necesita ayuda con seguro de vida, con gusto le ayudo también. Responda con su nombre y teléfono.\n\nGracias.',
  },
  reactivation: {
    days: 30,
    stages: ['nurture', 'contacted', 'contact_attempted'],
    script_en:
      'Hi {{first_name}}, this is {{agency}}. You asked about life insurance some time ago and I wanted to check if now is a good time to go over your options. Press 1 to talk or call us back.',
    script_es:
      'Hola {{first_name}}, le habla {{agency}}. Usted preguntó por seguro de vida hace algún tiempo y quería ver si ahora es buen momento para revisar sus opciones. Presione 1 para hablar o devuélvanos la llamada.',
  },
  weekly_digest: {
    recipients: 'admins',
  },
};

function sanitizeConfig(key: AutomationKey, raw: unknown): AutomationConfig {
  const defaults = AUTOMATION_DEFAULTS[key];
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: AutomationConfig = { ...defaults };
  for (const field of Object.keys(defaults)) {
    if (!(field in input)) continue;
    const def = defaults[field];
    const val = input[field];
    if (typeof def === 'boolean') {
      out[field] = Boolean(val);
    } else if (typeof def === 'number') {
      const n = Number(val);
      if (!Number.isFinite(n)) throw new DomainError('validation_error', 422, `${field} must be a number.`);
      out[field] = Math.max(0, Math.min(3650, Math.round(n)));
    } else if (Array.isArray(def)) {
      if (!Array.isArray(val)) throw new DomainError('validation_error', 422, `${field} must be a list.`);
      out[field] = Array.from(new Set(val.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))).slice(0, 20);
    } else if (def === null) {
      out[field] = val === null || val === '' ? null : String(val).trim().slice(0, 64);
    } else if (typeof def === 'string') {
      out[field] = String(val ?? '').slice(0, 4000);
    }
  }
  if (key === 'prefill_match') {
    const product = String(out.product ?? '');
    if (!(PRODUCTS as readonly string[]).includes(product)) out.product = 'key_person';
  }
  if (key === 'followup_cadence') {
    if (!['task', 'email', 'jdi'].includes(String(out.action))) out.action = 'task';
  }
  if (key === 'weekly_digest') {
    if (!['admins', 'all'].includes(String(out.recipients))) out.recipients = 'admins';
  }
  return out;
}

export interface AutomationSetting {
  key: AutomationKey;
  enabled: boolean;
  config: AutomationConfig;
  updated_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
}

export async function getAutomationSetting(client: Db, tenantId: string, key: AutomationKey): Promise<{ enabled: boolean; config: AutomationConfig }> {
  const res = await client.query(
    'select enabled, config from automation_settings where tenant_id = $1 and key = $2 limit 1',
    [tenantId, key],
  );
  const row = res.rows[0];
  return {
    enabled: Boolean(row?.enabled),
    config: sanitizeConfig(key, safeParse(row?.config)),
  };
}

function safeParse(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function listAutomations(client: Db, tenantId: string): Promise<AutomationSetting[]> {
  const res = await client.query(
    'select key, enabled, config, updated_at from automation_settings where tenant_id = $1',
    [tenantId],
  );
  const byKey = new Map<string, Record<string, any>>();
  for (const row of res.rows) byKey.set(String(row.key), row);
  const lastRes = await client.query(
    `select key, status, created_at from automation_runs
      where tenant_id = $1 and id in (
        select id from automation_runs r2
         where r2.tenant_id = automation_runs.tenant_id and r2.key = automation_runs.key
         order by created_at desc, id desc limit 1
      )`,
    [tenantId],
  );
  const lastByKey = new Map<string, Record<string, any>>();
  for (const row of lastRes.rows) lastByKey.set(String(row.key), row);
  return AUTOMATION_KEYS.map((key) => {
    const row = byKey.get(key);
    const last = lastByKey.get(key);
    return {
      key,
      enabled: Boolean(row?.enabled),
      config: sanitizeConfig(key, safeParse(row?.config)),
      updated_at: row ? String(row.updated_at) : null,
      last_run_at: last ? String(last.created_at) : null,
      last_status: last ? String(last.status) : null,
    };
  });
}

export async function updateAutomation(
  client: Db,
  tenantId: string,
  key: string,
  input: { enabled?: boolean; config?: Record<string, unknown> },
  userId: string | null,
  ip?: string | null,
): Promise<AutomationSetting> {
  if (!(AUTOMATION_KEYS as readonly string[]).includes(key)) {
    throw new DomainError('not_found', 404, 'Automation not found.');
  }
  const k = key as AutomationKey;
  const cur = await getAutomationSetting(client, tenantId, k);
  const enabled = input.enabled === undefined ? cur.enabled : Boolean(input.enabled);
  const merged = input.config ? { ...cur.config, ...input.config } : cur.config;
  const next = sanitizeConfig(k, merged);
  await client.query(
    `insert into automation_settings (tenant_id, key, enabled, config, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (tenant_id, key) do update set
       enabled = excluded.enabled, config = excluded.config,
       updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [tenantId, k, enabled ? 1 : 0, JSON.stringify(next), userId, nowIso()],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'automation.updated', 'automation', $3, $4, $5)`,
    [tenantId, userId, k, JSON.stringify({ enabled, config: next }), ip ?? null],
  );
  const all = await listAutomations(client, tenantId);
  return all.find((a) => a.key === k)!;
}

// ---------- shared helpers ----------

async function tenantName(client: Db, tenantId: string): Promise<string> {
  const res = await client.query('select name from tenants where id = $1 limit 1', [tenantId]);
  return String(res.rows[0]?.name ?? config.tenantName ?? 'our agency');
}

function fillTemplate(text: string, vars: Record<string, string>): string {
  let out = text;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'gi'), v);
  }
  return out;
}

async function actorUserId(client: Db, tenantId: string): Promise<string | null> {
  const res = await client.query(
    "select id from users where tenant_id = $1 and is_active = 1 order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at asc limit 1",
    [tenantId],
  );
  return (res.rows[0]?.id as string | undefined) ?? null;
}

async function senderMailbox(client: Db, tenantId: string): Promise<{ id: string; email_address: string } | null> {
  const res = await client.query(
    "select id, email_address from email_mailboxes where tenant_id = $1 and role = 'sender' and paused = 0 order by created_at asc limit 1",
    [tenantId],
  );
  return (res.rows[0] as { id: string; email_address: string } | undefined) ?? null;
}

async function queueAgencyEmail(
  client: Db,
  tenantId: string,
  subject: string,
  body: string,
  recipients?: string[],
): Promise<{ queued: number; reason?: string }> {
  const box = await senderMailbox(client, tenantId);
  if (!box) return { queued: 0, reason: 'no_sender_mailbox' };
  let emails = recipients;
  if (!emails || emails.length === 0) {
    const res = await client.query(
      "select email from users where tenant_id = $1 and is_active = 1 and role in ('owner', 'admin') and email is not null",
      [tenantId],
    );
    emails = res.rows.map((r) => String(r.email));
  }
  emails = Array.from(new Set(emails.filter((e) => e && e.includes('@'))));
  if (emails.length === 0) return { queued: 0, reason: 'no_recipient' };
  const now = nowIso();
  for (const email of emails) {
    await client.query(
      `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, recipient_email, recipient_name, subject, body, created_at, updated_at)
       values ($1, $2, 'alert', 'queued', $3, $4, $5, $6, $7, $8, $8)`,
      [uuid(), tenantId, box.id, email, null, subject, body, now],
    );
  }
  return { queued: emails.length };
}

async function sendLeadEmailAuto(
  client: Db,
  tenantId: string,
  leadId: string,
  subject: string,
  body: string,
  userId: string | null,
): Promise<{ ok: boolean; reason?: string }> {
  const settings = await getEmailSettings(client, tenantId);
  if (!String(settings.physical_address ?? '').trim()) return { ok: false, reason: 'no_physical_address' };
  const box = await senderMailbox(client, tenantId);
  if (!box) return { ok: false, reason: 'no_sender_mailbox' };
  const actor = userId ?? (await actorUserId(client, tenantId));
  if (!actor) return { ok: false, reason: 'no_user' };
  try {
    await sendLeadEmail(client, tenantId, leadId, { mailbox_id: box.id, subject, body }, actor);
    return { ok: true };
  } catch (err) {
    const code = err instanceof DomainError ? err.code : 'send_failed';
    return { ok: false, reason: code };
  }
}

async function addLeadNote(client: Db, tenantId: string, leadId: string, body: string, meta: Record<string, unknown>): Promise<void> {
  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata)
     select $1, $2, $3, l.person_id, 'system', $4, $5 from leads l where l.id = $3 and l.tenant_id = $2`,
    [uuid(), tenantId, leadId, body, JSON.stringify(meta)],
  );
}

async function createTask(
  client: Db,
  tenantId: string,
  input: { leadId: string; title: string; notes?: string | null; dueAt: string | null; automationKey: string; assignedUserId?: string | null },
): Promise<string> {
  const id = uuid();
  const now = nowIso();
  await client.query(
    `insert into lead_tasks (id, tenant_id, lead_id, title, notes, due_at, status, source, automation_key, assigned_user_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'open', 'automation', $7, $8, $9, $9)`,
    [id, tenantId, input.leadId, input.title.slice(0, 200), input.notes ?? null, input.dueAt, input.automationKey, input.assignedUserId ?? null, now],
  );
  return id;
}

async function logRun(
  client: Db,
  tenantId: string,
  key: AutomationKey,
  status: 'done' | 'skipped' | 'failed',
  entityType: string | null,
  entityId: string | null,
  summary: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await client.query(
    `insert into automation_runs (id, tenant_id, key, status, entity_type, entity_id, summary, detail, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [uuid(), tenantId, key, status, entityType, entityId, summary.slice(0, 300), JSON.stringify(detail), nowIso()],
  );
}

interface LeadInfo {
  id: string;
  person_id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_e164: string | null;
  city: string | null;
  state: string | null;
  status: string;
  score: number;
  language: string;
  assigned_user_id: string | null;
}

async function loadLead(client: Db, tenantId: string, leadId: string): Promise<LeadInfo | null> {
  const res = await client.query(
    `select l.id, l.person_id, p.first_name, p.last_name, p.email, p.phone_e164, p.city, p.state,
            l.status, l.score, l.language, l.assigned_user_id
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId],
  );
  return (res.rows[0] as LeadInfo | undefined) ?? null;
}

// ---------- item 1: speed to lead ----------

export async function afterLeadCreated(
  client: Db,
  tenantId: string,
  lead: { leadId: string; score: number; language?: string | null; assignedUserId?: string | null },
): Promise<void> {
  try {
    await runSpeedToLead(client, tenantId, lead.leadId, null);
  } catch {
    // Best effort: creating the lead must never fail because of an automation.
  }
  try {
    await routeLeadByLanguage(client, tenantId, lead.leadId, null, { force: true });
  } catch {
    // Best effort.
  }
  try {
    await markHotLead(client, tenantId, lead.leadId, null);
  } catch {
    // Best effort.
  }
}

export async function runSpeedToLead(
  client: Db,
  tenantId: string,
  leadId: string,
  userId: string | null,
): Promise<{ task_created: boolean; email: string }> {
  const setting = await getAutomationSetting(client, tenantId, 'speed_to_lead');
  if (!setting.enabled) return { task_created: false, email: 'disabled' };
  const lead = await loadLead(client, tenantId, leadId);
  if (!lead) throw new DomainError('not_found', 404, 'Lead not found.');
  const es = lead.language === 'es';
  const cfg = setting.config;
  const vars = {
    first_name: lead.first_name ?? '',
    last_name: lead.last_name ?? '',
    name: `${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim(),
    agency: await tenantName(client, tenantId),
  };
  const dueHours = Number(cfg.task_due_hours ?? 24);
  const title = fillTemplate(String(es ? cfg.task_title_es : cfg.task_title_en), vars);
  const taskId = await createTask(client, tenantId, {
    leadId,
    title,
    notes: es ? 'Creado por la automatización de respuesta inmediata.' : 'Created by the speed-to-lead automation.',
    dueAt: new Date(Date.now() + dueHours * 3_600_000).toISOString(),
    automationKey: 'speed_to_lead',
    assignedUserId: lead.assigned_user_id,
  });
  let emailResult: { ok: boolean; reason?: string } = { ok: false, reason: 'off' };
  if (cfg.email_to_lead) {
    const subject = fillTemplate(String(es ? cfg.email_subject_es : cfg.email_subject_en), vars);
    const body = fillTemplate(String(es ? cfg.email_body_es : cfg.email_body_en), vars);
    emailResult = await sendLeadEmailAuto(client, tenantId, leadId, subject, body, userId);
  }
  await logRun(client, tenantId, 'speed_to_lead', 'done', 'lead', leadId,
    `Task for ${vars.name}; email ${emailResult.ok ? 'queued' : `skipped (${emailResult.reason})`}`,
    { task_id: taskId, language: es ? 'es' : 'en', email: emailResult.ok ? 'queued' : emailResult.reason });
  await addLeadNote(client, tenantId, leadId,
    es ? 'Respuesta inmediata: tarea creada y correo en cola.' : 'Speed-to-lead: follow-up task created.',
    { automation: 'speed_to_lead', email: emailResult.ok ? 'queued' : emailResult.reason });
  return { task_created: true, email: emailResult.ok ? 'queued' : (emailResult.reason ?? 'skipped') };
}

// ---------- item 2: language routing ----------

export async function routeLeadByLanguage(
  client: Db,
  tenantId: string,
  leadId: string,
  userId: string | null,
  opts: { force?: boolean } = {},
): Promise<{ assigned: boolean; user_id: string | null }> {
  const setting = await getAutomationSetting(client, tenantId, 'language_routing');
  if (!setting.enabled) return { assigned: false, user_id: null };
  const lead = await loadLead(client, tenantId, leadId);
  if (!lead) throw new DomainError('not_found', 404, 'Lead not found.');
  const lang = lead.language === 'es' ? 'es' : 'en';
  const target = (lang === 'es' ? setting.config.spanish_user_id : setting.config.english_user_id) as string | null;
  if (!target) {
    await logRun(client, tenantId, 'language_routing', 'skipped', 'lead', leadId,
      `No ${lang === 'es' ? 'Spanish' : 'English'} agent chosen`, { language: lang });
    return { assigned: false, user_id: null };
  }
  if (!opts.force && lead.assigned_user_id && lead.assigned_user_id !== target) {
    return { assigned: false, user_id: lead.assigned_user_id };
  }
  if (lead.assigned_user_id === target) return { assigned: false, user_id: target };
  const userRes = await client.query(
    'select id, full_name from users where id = $1 and tenant_id = $2 and is_active = 1 limit 1',
    [target, tenantId],
  );
  if (!userRes.rows[0]) {
    await logRun(client, tenantId, 'language_routing', 'skipped', 'lead', leadId, 'Chosen agent is not active', { user_id: target });
    return { assigned: false, user_id: null };
  }
  await client.query(
    "update leads set assigned_user_id = $2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = $1 and tenant_id = $3",
    [leadId, target, tenantId],
  );
  await logRun(client, tenantId, 'language_routing', 'done', 'lead', leadId,
    `Assigned to ${userRes.rows[0].full_name} (${lang === 'es' ? 'Spanish' : 'English'} lead)`,
    { language: lang, user_id: target, actor: userId });
  await addLeadNote(client, tenantId, leadId,
    lang === 'es' ? `Enrutado por idioma: asignado a ${userRes.rows[0].full_name}.` : `Language routing: assigned to ${userRes.rows[0].full_name}.`,
    { automation: 'language_routing', user_id: target });
  return { assigned: true, user_id: target };
}

// ---------- item 6: hot lead priority ----------

export async function markHotLead(
  client: Db,
  tenantId: string,
  leadId: string,
  userId: string | null,
  opts: { alert?: boolean } = {},
): Promise<{ priority: boolean }> {
  const setting = await getAutomationSetting(client, tenantId, 'hot_lead');
  if (!setting.enabled) return { priority: false };
  const threshold = Number(setting.config.threshold ?? 75);
  const res = await client.query(
    `select l.id, l.score, l.priority, p.first_name, p.last_name
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [leadId, tenantId],
  );
  const row = res.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Lead not found.');
  if (Number(row.score) < threshold) return { priority: false };
  if (Number(row.priority) !== 1) {
    await client.query('update leads set priority = 1, updated_at = $3 where id = $1 and tenant_id = $2', [leadId, tenantId, nowIso()]);
  }
  const name = `${row.first_name ?? ''} ${row.last_name ?? ''}`.trim();
  if (opts.alert !== false) {
    await enqueueAutomationPush(client, tenantId, 'hot_lead', { lead_id: leadId, name, score: Number(row.score) });
  }
  await logRun(client, tenantId, 'hot_lead', 'done', 'lead', leadId,
    `Hot lead (score ${row.score} ≥ ${threshold}); moved to top of dial queue`, { score: Number(row.score), threshold, actor: userId });
  await addLeadNote(client, tenantId, leadId,
    `Hot lead: score ${row.score}. Puesto primero en la cola de llamadas.`, { automation: 'hot_lead', score: Number(row.score) });
  return { priority: true };
}

// ---------- item 3: follow-up cadence ----------

function numbersFor(ids: Array<string | number>): string {
  return ids.map((n) => Number(n) || 0).join(', ');
}

export async function listFollowupDue(client: Db, tenantId: string, cfg?: AutomationConfig): Promise<Record<string, any>[]> {
  const setting = cfg ? { config: cfg } : await getAutomationSetting(client, tenantId, 'followup_cadence');
  const configValue = setting.config;
  const days = Math.max(1, Number(configValue.days ?? 3));
  const stages = (Array.isArray(configValue.stages) && configValue.stages.length ? configValue.stages : AUTOMATION_DEFAULTS.followup_cadence.stages) as string[];
  if (stages.length === 0) return [];
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const now = nowIso();
  const res = await client.query(
    `select l.id, l.status, l.score, l.language, l.first_seen_at, l.last_contacted_at, l.next_step_at,
            p.first_name, p.last_name, p.email, p.phone_e164, p.city, p.state,
            coalesce(l.last_contacted_at, l.first_seen_at) as touched_at,
            coalesce(u.full_name, '') as owner_name
       from leads l join persons p on p.id = l.person_id
       left join users u on u.id = l.assigned_user_id
      where l.tenant_id = $1 and l.deleted_at is null and l.not_interested = 0 and l.do_not_contact = 0
        and l.status in (${stages.map((_, i) => `$${i + 2}`).join(', ')})
        and coalesce(l.last_contacted_at, l.first_seen_at) <= $${stages.length + 2}
        and (l.next_step_at is null or l.next_step_at < $${stages.length + 3})
        and not exists (select 1 from lead_tasks t where t.tenant_id = l.tenant_id and t.lead_id = l.id
                         and t.automation_key = 'followup_cadence' and t.status = 'open')
        and not exists (select 1 from automation_runs r where r.tenant_id = l.tenant_id and r.key = 'followup_cadence'
                         and r.entity_id = l.id and r.status = 'done'
                         and r.created_at >= coalesce(l.last_contacted_at, l.first_seen_at))
      order by l.score desc, coalesce(l.last_contacted_at, l.first_seen_at) asc
      limit 100`,
    [tenantId, ...stages, cutoff, now],
  );
  return res.rows;
}

export async function runFollowupCadence(client: Db, tenantId: string, userId: string | null): Promise<{ processed: number }> {
  const setting = await getAutomationSetting(client, tenantId, 'followup_cadence');
  if (!setting.enabled) return { processed: 0 };
  const cfg = setting.config;
  const action = String(cfg.action ?? 'task');
  const due = await listFollowupDue(client, tenantId, cfg);
  const agency = await tenantName(client, tenantId);
  let processed = 0;
  for (const lead of due) {
    const es = lead.language === 'es';
    const vars = {
      first_name: String(lead.first_name ?? ''),
      last_name: String(lead.last_name ?? ''),
      name: `${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim(),
      agency,
    };
    let outcome = 'task';
    if (action === 'email') {
      const subject = fillTemplate(String(es ? cfg.email_subject_es : cfg.email_subject_en), vars);
      const body = fillTemplate(String(es ? cfg.email_body_es : cfg.email_body_en), vars);
      const sent = await sendLeadEmailAuto(client, tenantId, String(lead.id), subject, body, userId);
      outcome = sent.ok ? 'email_queued' : `email_skipped:${sent.reason}`;
      if (!sent.ok) {
        await createTask(client, tenantId, {
          leadId: String(lead.id),
          title: fillTemplate(String(es ? cfg.task_title_es : cfg.task_title_en), vars),
          notes: es ? 'El correo no se pudo enviar. Llama al prospecto.' : 'The email could not be sent. Call the lead.',
          dueAt: nowIso(),
          automationKey: 'followup_cadence',
          assignedUserId: null,
        });
      }
    } else if (action === 'jdi') {
      try {
        const res = await createJdiSends(client, tenantId, [String(lead.id)], { trigger: 'manual', dedupe_key: `followup:${lead.id}:${nowIso().slice(0, 10)}` }, userId);
        outcome = res.scheduled.length > 0 ? 'jdi_scheduled' : `jdi_skipped:${res.skipped[0]?.reason ?? 'none'}`;
      } catch {
        outcome = 'jdi_failed';
      }
      if (outcome !== 'jdi_scheduled') {
        await createTask(client, tenantId, {
          leadId: String(lead.id),
          title: fillTemplate(String(es ? cfg.task_title_es : cfg.task_title_en), vars),
          notes: es ? 'No se pudo programar el mensaje de voz. Llama al prospecto.' : 'The voicemail drop could not be scheduled. Call the lead.',
          dueAt: nowIso(),
          automationKey: 'followup_cadence',
          assignedUserId: null,
        });
      }
    } else {
      await createTask(client, tenantId, {
        leadId: String(lead.id),
        title: fillTemplate(String(es ? cfg.task_title_es : cfg.task_title_en), vars),
        notes: es ? `Sin contacto por ${cfg.days} días.` : `No contact for ${cfg.days} days.`,
        dueAt: nowIso(),
        automationKey: 'followup_cadence',
        assignedUserId: null,
      });
    }
    await logRun(client, tenantId, 'followup_cadence', 'done', 'lead', String(lead.id),
      `${vars.name}: ${outcome} (stage ${lead.status}, ${cfg.days} day rule)`,
      { action, outcome, stage: lead.status, language: es ? 'es' : 'en' });
    processed += 1;
  }
  if (processed > 0) {
    await addLeadNote(client, tenantId, String(due[0].id), `Follow-up cadence ran for ${processed} lead(s).`, { automation: 'followup_cadence', processed });
  }
  return { processed };
}

// ---------- item 4 + 5: business assessment follow-up and pre-filled match ----------

export interface AssessmentIntakeInfo {
  leadId: string;
  businessId: string;
  personId: string | null;
  businessName: string;
  language: string;
  readinessScore: number;
  readinessBand: string;
  answers: Record<string, unknown>;
  estimates?: Record<string, unknown>[];
  recommended?: string[];
  state?: string | null;
  industry?: string | null;
}

export async function afterAssessmentIntake(client: Db, tenantId: string, info: AssessmentIntakeInfo): Promise<void> {
  try {
    await runAssessmentFollowup(client, tenantId, info);
  } catch {
    // Best effort.
  }
  try {
    await runPrefillMatch(client, tenantId, info);
  } catch {
    // Best effort.
  }
}

export async function runAssessmentFollowup(
  client: Db,
  tenantId: string,
  info: AssessmentIntakeInfo,
  userId: string | null = null,
): Promise<{ brief: string | null }> {
  const setting = await getAutomationSetting(client, tenantId, 'assessment_followup');
  if (!setting.enabled) return { brief: null };
  const cfg = setting.config;
  const lead = await loadLead(client, tenantId, info.leadId).catch(() => null);
  const es = info.language === 'es';
  const vars = {
    first_name: lead?.first_name ?? '',
    last_name: lead?.last_name ?? '',
    name: `${lead?.first_name ?? ''} ${lead?.last_name ?? ''}`.trim() || info.businessName,
    business: info.businessName,
    agency: await tenantName(client, tenantId),
  };
  const scoreLine = `${info.readinessScore}/100 (${info.readinessBand})`;

  // 1. Push alert to users with new-lead alerts on.
  await enqueueAutomationPush(client, tenantId, 'assessment', {
    lead_id: info.leadId,
    business_id: info.businessId,
    name: info.businessName,
    score: info.readinessScore,
  });

  // 2. AI advisor brief draft (plain text; never sent to the client).
  let brief: string | null = null;
  let briefModel: string | null = null;
  try {
    const ai = await import('./ai.js');
    const res = await ai.advisorBrief({
      business_name: info.businessName,
      industry: info.industry ?? null,
      readiness_score: info.readinessScore,
      readiness_band: info.readinessBand,
      answers: info.answers,
      estimates: info.estimates,
      recommended: info.recommended,
      language: info.language,
    });
    brief = res.brief;
    briefModel = res.model;
  } catch {
    brief = es
      ? `Evaluación recibida para ${info.businessName}. Puntaje de preparación: ${scoreLine}. Llame al dueño para revisar los riesgos y los siguientes pasos.`
      : `Assessment received for ${info.businessName}. Readiness score: ${scoreLine}. Call the owner to review the risks and next steps.`;
  }

  // 3. Follow-up task for the owner.
  const bookingUrl = String(cfg.booking_url ?? '').trim();
  const taskTitle = es ? `Llamar al negocio: ${info.businessName}` : `Call business: ${info.businessName}`;
  const notes = `${brief ?? ''}${bookingUrl ? `\n\n${es ? 'Enlace de reserva' : 'Booking link'}: ${bookingUrl}` : ''}`.trim();
  const taskId = await createTask(client, tenantId, {
    leadId: info.leadId,
    title: taskTitle,
    notes,
    dueAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    automationKey: 'assessment_followup',
    assignedUserId: lead?.assigned_user_id ?? null,
  });

  // 4. Email to the agency.
  const customTo = String(cfg.notify_email ?? '').trim();
  const subject = es ? `Nueva evaluación de negocio: ${info.businessName}` : `New business assessment: ${info.businessName}`;
  const body = [
    es ? `Negocio: ${info.businessName}` : `Business: ${info.businessName}`,
    es ? `Puntaje de preparación: ${scoreLine}` : `Readiness score: ${scoreLine}`,
    '',
    brief ?? '',
    bookingUrl ? `\n${es ? 'Enlace de reserva' : 'Booking link'}: ${bookingUrl}` : '',
  ].join('\n');
  const mail = await queueAgencyEmail(client, tenantId, subject, body, customTo ? customTo.split(/[,;\s]+/).filter(Boolean) : undefined);

  await addLeadNote(client, tenantId, info.leadId,
    es ? `Seguimiento de evaluación de negocio: tarea creada. ${brief ?? ''}` : `Business assessment follow-up: task created. ${brief ?? ''}`,
    { automation: 'assessment_followup', business_id: info.businessId, task_id: taskId, brief_model: briefModel, email: mail.queued > 0 ? 'queued' : mail.reason });
  await logRun(client, tenantId, 'assessment_followup', 'done', 'business', info.businessId,
    `${info.businessName} (${scoreLine}): task, alert, brief; email ${mail.queued > 0 ? 'queued' : `skipped (${mail.reason})`}`,
    { task_id: taskId, brief_model: briefModel, email: mail.queued > 0 ? 'queued' : mail.reason, actor: userId });
  return { brief };
}

export async function runPrefillMatch(
  client: Db,
  tenantId: string,
  info: AssessmentIntakeInfo,
  userId: string | null = null,
): Promise<{ match_id: string | null }> {
  const setting = await getAutomationSetting(client, tenantId, 'prefill_match');
  if (!setting.enabled) return { match_id: null };
  const existing = await client.query(
    `select id from business_matches where business_id = $1 and tenant_id = $2 limit 1`,
    [info.businessId, tenantId],
  );
  if (existing.rows[0]) {
    await logRun(client, tenantId, 'prefill_match', 'skipped', 'business', info.businessId, 'Business already has a saved match');
    return { match_id: null };
  }
  const answers = info.answers as Record<string, unknown>;
  const ageBand = String(answers.owner_age_band ?? '');
  const age = ageBand === '65_plus' ? 68 : ageBand === '55_64' ? 60 : 45;
  const buyers = String(answers.buy_sell_status ?? '');
  const product = (['none', 'informal', 'review'].includes(buyers) ? 'buy_sell' : String(setting.config.product ?? 'key_person')) as (typeof PRODUCTS)[number];
  const estimates = info.estimates ?? [];
  const keyEst = estimates.find((e) => String(e.id ?? '') === 'key_person');
  const amount = keyEst ? Number(keyEst.amount) : NaN;
  let coverage: number | null = null;
  if (Number.isFinite(amount) && amount > 0) coverage = Math.round(amount);
  const state = info.state ? String(info.state).toUpperCase().slice(0, 2) : null;
  const saved = await saveBusinessMatch(
    client,
    tenantId,
    info.businessId,
    {
      product,
      answers: {
        age,
        state: state ?? undefined,
        product,
        coverage: coverage ?? undefined,
        conditions: [],
        notes: `Pre-filled from website assessment. Age is an estimate from the owner age band. Readiness ${info.readinessScore}/100. Review every field before you choose a carrier.`,
      },
    },
    userId,
  );
  await logRun(client, tenantId, 'prefill_match', 'done', 'business', info.businessId,
    `Pre-filled ${product} match: ${saved.result.matches.length} carrier match(es) for agent review`,
    { match_id: saved.id, product, matches: saved.result.matches.length });
  await addLeadNote(client, tenantId, info.leadId,
    `Carrier match pre-filled for ${product}: ${saved.result.matches.length} carrier(s) ready for review.`,
    { automation: 'prefill_match', match_id: saved.id, business_id: info.businessId });
  return { match_id: saved.id };
}

// ---------- item 7: referral engine ----------

export async function afterAppointmentCompleted(
  client: Db,
  tenantId: string,
  leadId: string,
  userId: string | null = null,
): Promise<{ sent: boolean }> {
  try {
    const setting = await getAutomationSetting(client, tenantId, 'referral_engine');
    if (!setting.enabled) return { sent: false };
    const seen = await client.query(
      `select 1 from automation_runs where tenant_id = $1 and key = 'referral_engine' and entity_id = $2 and status = 'done' limit 1`,
      [tenantId, leadId],
    );
    if (seen.rows[0]) return { sent: false };
    const lead = await loadLead(client, tenantId, leadId);
    if (!lead) return { sent: false };
    const es = lead.language === 'es';
    const cfg = setting.config;
    const vars = {
      first_name: lead.first_name ?? '',
      last_name: lead.last_name ?? '',
      name: `${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim(),
      agency: await tenantName(client, tenantId),
    };
    const subject = fillTemplate(String(es ? cfg.subject_es : cfg.subject_en), vars);
    const body = fillTemplate(String(es ? cfg.body_es : cfg.body_en), vars);
    const sent = await sendLeadEmailAuto(client, tenantId, leadId, subject, body, userId);
    await logRun(client, tenantId, 'referral_engine', sent.ok ? 'done' : 'skipped', 'lead', leadId,
      sent.ok ? `Referral request queued for ${vars.name}` : `Referral request skipped (${sent.reason})`,
      { email: sent.ok ? 'queued' : sent.reason });
    if (sent.ok) {
      await addLeadNote(client, tenantId, leadId,
        es ? 'Solicitud de referidos enviada por correo.' : 'Referral request email queued.',
        { automation: 'referral_engine' });
    }
    return { sent: sent.ok };
  } catch {
    return { sent: false };
  }
}

// ---------- item 8: reactivation campaigns ----------

export interface ReactivationLead {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_e164: string | null;
  language: string;
  status: string;
  city: string | null;
  state: string | null;
  last_touch: string;
}

export async function previewReactivation(
  client: Db,
  tenantId: string,
  input: { stage?: string; language?: 'en' | 'es' | 'any'; state?: string; days?: number },
): Promise<{ leads: ReactivationLead[]; script_en: string; script_es: string }> {
  const setting = await getAutomationSetting(client, tenantId, 'reactivation');
  const cfg = setting.config;
  const days = Math.max(1, Math.min(3650, Number(input.days ?? cfg.days ?? 30)));
  const stagesInput = input.stage ? [input.stage] : (Array.isArray(cfg.stages) ? (cfg.stages as string[]) : []);
  const stages = stagesInput.length ? stagesInput : ['nurture'];
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const values: unknown[] = [tenantId, ...stages, cutoff];
  const where = [
    'l.tenant_id = $1',
    'l.deleted_at is null',
    'l.not_interested = 0',
    'l.do_not_contact = 0',
    `l.status in (${stages.map((_, i) => `$${i + 2}`).join(', ')})`,
    `coalesce(l.last_contacted_at, l.first_seen_at) <= $${stages.length + 3}`,
  ];
  if (input.language === 'en' || input.language === 'es') {
    values.push(input.language);
    where.push(`l.language = $${values.length}`);
  }
  if (input.state && /^[A-Za-z]{2}$/.test(input.state)) {
    values.push(input.state.toUpperCase());
    where.push(`upper(coalesce(p.state, '')) = $${values.length}`);
  }
  const res = await client.query(
    `select l.id, p.first_name, p.last_name, p.email, p.phone_e164, l.language, l.status,
            p.city, p.state,
            coalesce(l.last_contacted_at, l.first_seen_at) as last_touch
       from leads l join persons p on p.id = l.person_id
      where ${where.join(' and ')}
      order by coalesce(l.last_contacted_at, l.first_seen_at) asc
      limit 200`,
    values,
  );
  return {
    leads: res.rows as ReactivationLead[],
    script_en: String(cfg.script_en ?? ''),
    script_es: String(cfg.script_es ?? ''),
  };
}

export async function sendReactivation(
  client: Db,
  tenantId: string,
  input: { lead_ids: string[]; channel: 'email' | 'voicemail'; subject?: string; body?: string },
  userId: string | null,
): Promise<{ queued: string[]; skipped: { lead_id: string; reason: string }[] }> {
  const setting = await getAutomationSetting(client, tenantId, 'reactivation');
  if (!setting.enabled) throw new DomainError('automation_disabled', 409, 'Turn on the reactivation automation first.');
  const cfg = setting.config;
  const ids = Array.from(new Set(input.lead_ids)).slice(0, 200);
  const queued: string[] = [];
  const skipped: { lead_id: string; reason: string }[] = [];
  const agency = await tenantName(client, tenantId);
  if (input.channel === 'voicemail') {
    const res = await createJdiSends(client, tenantId, ids, { trigger: 'manual' }, userId);
    for (const s of res.scheduled) queued.push(s.lead_id);
    for (const s of res.skipped) skipped.push({ lead_id: s.lead_id, reason: s.reason });
  } else {
    for (const id of ids) {
      const lead = await loadLead(client, tenantId, id);
      if (!lead) {
        skipped.push({ lead_id: id, reason: 'not_found' });
        continue;
      }
      const es = lead.language === 'es';
      const vars = {
        first_name: lead.first_name ?? '',
        last_name: lead.last_name ?? '',
        name: `${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim(),
        agency,
      };
      const subject = input.subject?.trim() || (es ? '¿Sigue interesado en su seguro de vida?' : 'Still interested in your life insurance options?');
      const body = input.body?.trim() || fillTemplate(String(es ? cfg.script_es : cfg.script_en), vars);
      const res = await sendLeadEmailAuto(client, tenantId, id, fillTemplate(subject, vars), fillTemplate(body, vars), userId);
      if (res.ok) queued.push(id);
      else skipped.push({ lead_id: id, reason: res.reason ?? 'send_failed' });
    }
  }
  await logRun(client, tenantId, 'reactivation', queued.length > 0 ? 'done' : 'skipped', 'batch', null,
    `Reactivation ${input.channel}: ${queued.length} queued, ${skipped.length} skipped`,
    { channel: input.channel, queued: queued.length, skipped: skipped.length, lead_ids: queued.slice(0, 50), actor: userId });
  return { queued, skipped };
}

// ---------- item 9: weekly prospecting digest ----------

export interface DigestData {
  generated_at: string;
  new_leads_7d: number;
  new_leads_en_7d: number;
  new_leads_es_7d: number;
  business_leads_7d: number;
  hot_no_next_step: { id: string; name: string; score: number; status: string; language: string }[];
  followups_due: { id: string; name: string; status: string; language: string; touched_at: string }[];
  upcoming_appointments: number;
  business_assessments_7d: { id: string; name: string; score: number | null; band: string | null; language: string }[];
}

export async function buildDigestData(client: Db, tenantId: string): Promise<DigestData> {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const now = nowIso();
  const counts = await client.query(
    `select count(*) as total,
            coalesce(sum(case when l.language = 'en' then 1 else 0 end), 0) as en,
            coalesce(sum(case when l.language = 'es' then 1 else 0 end), 0) as es,
            coalesce(sum(case when p.contact_type = 'business' then 1 else 0 end), 0) as business
       from leads l join persons p on p.id = l.person_id
      where l.tenant_id = $1 and l.deleted_at is null and l.first_seen_at >= $2`,
    [tenantId, weekAgo],
  );
  const hot = await client.query(
    `select l.id, trim(p.first_name || ' ' || p.last_name) as name, l.score, l.status, l.language
       from leads l join persons p on p.id = l.person_id
      where l.tenant_id = $1 and l.deleted_at is null and l.not_interested = 0
        and l.score >= 75 and l.status not in ('lost', 'paid')
        and (l.next_step_at is null or l.next_step_at < $2)
      order by l.score desc limit 20`,
    [tenantId, now],
  );
  const cadence = await getAutomationSetting(client, tenantId, 'followup_cadence');
  const due = await listFollowupDue(client, tenantId, cadence.config);
  const appts = await client.query(
    `select count(*) as n from calendar_bookings
      where tenant_id = $1 and status in ('booked', 'rescheduled') and start_time >= $2`,
    [tenantId, now],
  );
  const assessments = await client.query(
    `select b.id, b.name, a.readiness_score, a.readiness_band, b.language
       from businesses b left join business_assessments a on a.business_id = b.id and a.tenant_id = b.tenant_id
      where b.tenant_id = $1 and coalesce(a.created_at, b.created_at) >= $2
      order by coalesce(a.created_at, b.created_at) desc limit 20`,
    [tenantId, weekAgo],
  );
  return {
    generated_at: now,
    new_leads_7d: Number(counts.rows[0]?.total ?? 0),
    new_leads_en_7d: Number(counts.rows[0]?.en ?? 0),
    new_leads_es_7d: Number(counts.rows[0]?.es ?? 0),
    business_leads_7d: Number(counts.rows[0]?.business ?? 0),
    hot_no_next_step: hot.rows as DigestData['hot_no_next_step'],
    followups_due: due.slice(0, 20).map((r) => ({
      id: String(r.id),
      name: `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim(),
      status: String(r.status),
      language: String(r.language ?? 'en'),
      touched_at: String(r.touched_at ?? ''),
    })),
    upcoming_appointments: Number(appts.rows[0]?.n ?? 0),
    business_assessments_7d: assessments.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      score: r.readiness_score == null ? null : Number(r.readiness_score),
      band: r.readiness_band == null ? null : String(r.readiness_band),
      language: String(r.language ?? 'en'),
    })),
  };
}

export function digestText(data: DigestData, locale: 'en' | 'es', agency: string): string {
  const es = locale === 'es';
  const lines: string[] = [];
  lines.push(es ? `Resumen semanal de prospección — ${agency}` : `Weekly prospecting digest — ${agency}`);
  lines.push('');
  lines.push(es ? 'Nuevos prospectos (7 días)' : 'New leads (7 days)');
  lines.push(es
    ? `  Total: ${data.new_leads_7d} · Inglés: ${data.new_leads_en_7d} · Español: ${data.new_leads_es_7d} · Negocios: ${data.business_leads_7d} · Citas próximas: ${data.upcoming_appointments}`
    : `  Total: ${data.new_leads_7d} · English: ${data.new_leads_en_7d} · Spanish: ${data.new_leads_es_7d} · Business: ${data.business_leads_7d} · Upcoming appointments: ${data.upcoming_appointments}`);
  lines.push('');
  lines.push(es ? `Prospectos calientes sin próximo paso (${data.hot_no_next_step.length})` : `Hot leads with no next step (${data.hot_no_next_step.length})`);
  if (data.hot_no_next_step.length === 0) lines.push(es ? '  Ninguno.' : '  None.');
  for (const l of data.hot_no_next_step) lines.push(`  - ${l.name} · ${es ? 'puntaje' : 'score'} ${l.score} · ${l.status} · ${l.language === 'es' ? 'ES' : 'EN'}`);
  lines.push('');
  lines.push(es ? `Seguimientos pendientes (${data.followups_due.length})` : `Follow-ups due (${data.followups_due.length})`);
  if (data.followups_due.length === 0) lines.push(es ? '  Ninguno.' : '  None.');
  for (const l of data.followups_due) lines.push(`  - ${l.name} · ${l.status} · ${l.language === 'es' ? 'ES' : 'EN'}`);
  lines.push('');
  lines.push(es ? `Evaluaciones de negocios (7 días): ${data.business_assessments_7d.length}` : `Business assessments (7 days): ${data.business_assessments_7d.length}`);
  for (const b of data.business_assessments_7d) {
    lines.push(`  - ${b.name}${b.score != null ? ` · ${b.score}/100 (${b.band ?? ''})` : ''} · ${b.language === 'es' ? 'ES' : 'EN'}`);
  }
  lines.push('');
  lines.push(es ? 'Este resumen usa solo datos de su CRM.' : 'This digest uses only your CRM data.');
  return lines.join('\n');
}

export async function sendWeeklyDigest(
  client: Db,
  tenantId: string,
  userId: string | null = null,
  opts: { previewLocale?: 'en' | 'es' } = {},
): Promise<{ sent: number; reason?: string; text: string }> {
  const data = await buildDigestData(client, tenantId);
  const agency = await tenantName(client, tenantId);
  if (opts.previewLocale) {
    return { sent: 0, text: digestText(data, opts.previewLocale, agency) };
  }
  const setting = await getAutomationSetting(client, tenantId, 'weekly_digest');
  if (!setting.enabled) throw new DomainError('automation_disabled', 409, 'Turn on the weekly digest first.');
  const all = String(setting.config.recipients ?? 'admins') === 'all';
  const users = await client.query(
    `select email, locale from users where tenant_id = $1 and is_active = 1
       ${all ? '' : "and role in ('owner', 'admin')"} and email is not null`,
    [tenantId],
  );
  const box = await senderMailbox(client, tenantId);
  if (!box) {
    await logRun(client, tenantId, 'weekly_digest', 'skipped', 'batch', null, 'No sender mailbox', {});
    return { sent: 0, reason: 'no_sender_mailbox', text: digestText(data, 'en', agency) };
  }
  if (users.rows.length === 0) {
    await logRun(client, tenantId, 'weekly_digest', 'skipped', 'batch', null, 'No active users with email', {});
    return { sent: 0, reason: 'no_recipient', text: digestText(data, 'en', agency) };
  }
  const now = nowIso();
  let sent = 0;
  for (const u of users.rows) {
    const locale = u.locale === 'es' ? 'es' : 'en';
    const text = digestText(data, locale, agency);
    await client.query(
      `insert into email_jobs (id, tenant_id, kind, status, mailbox_id, recipient_email, recipient_name, subject, body, created_at, updated_at)
       values ($1, $2, 'alert', 'queued', $3, $4, $5, $6, $7, $8, $8)`,
      [
        uuid(), tenantId, box.id, String(u.email), null,
        locale === 'es' ? `Resumen semanal de prospección — ${agency}` : `Weekly prospecting digest — ${agency}`,
        text, now,
      ],
    );
    sent += 1;
  }
  await logRun(client, tenantId, 'weekly_digest', 'done', 'batch', null,
    `Weekly digest queued for ${sent} recipient(s)`,
    { sent, new_leads_7d: data.new_leads_7d, hot: data.hot_no_next_step.length, followups: data.followups_due.length, actor: userId });
  return { sent, text: digestText(data, 'en', agency) };
}

// ---------- manual run + scheduler ----------

export async function runAutomationNow(
  client: Db,
  tenantId: string,
  key: string,
  userId: string | null,
): Promise<Record<string, unknown>> {
  if (!(AUTOMATION_KEYS as readonly string[]).includes(key)) throw new DomainError('not_found', 404, 'Automation not found.');
  const k = key as AutomationKey;
  const setting = await getAutomationSetting(client, tenantId, k);
  if (!setting.enabled) throw new DomainError('automation_disabled', 409, 'Turn on this automation first.');
  switch (k) {
    case 'followup_cadence':
      return { ...(await runFollowupCadence(client, tenantId, userId)) };
    case 'reactivation':
      throw new DomainError('manual_only', 409, 'Use the reactivation panel to preview and send.');
    case 'weekly_digest':
      return { sent: (await sendWeeklyDigest(client, tenantId, userId)).sent };
    case 'hot_lead': {
      await sweepHotLeads(client, tenantId);
      return { ok: true };
    }
    case 'speed_to_lead':
    case 'language_routing':
    case 'assessment_followup':
    case 'prefill_match':
    case 'referral_engine':
      return { ok: true, note: 'Runs when a lead, assessment, or appointment event happens.' };
  }
}

async function sweepHotLeads(client: Db, tenantId: string): Promise<number> {
  const setting = await getAutomationSetting(client, tenantId, 'hot_lead');
  if (!setting.enabled) return 0;
  const threshold = Number(setting.config.threshold ?? 75);
  const res = await client.query(
    `select l.id from leads l
      where l.tenant_id = $1 and l.deleted_at is null and l.not_interested = 0
        and l.score >= $2 and l.priority = 0 and l.status not in ('lost', 'paid')
      limit 200`,
    [tenantId, threshold],
  );
  let n = 0;
  for (const row of res.rows) {
    await client.query('update leads set priority = 1, updated_at = $3 where id = $1 and tenant_id = $2', [row.id, tenantId, nowIso()]);
    n += 1;
  }
  if (n > 0) await logRun(client, tenantId, 'hot_lead', 'done', 'batch', null, `Priority set on ${n} hot lead(s)`, { count: n });
  return n;
}

export interface AutomationScheduleResult {
  followup: number;
  digest_sent: number;
  hot: number;
}

/** Called on a timer. Runs daily follow-ups and the weekly digest at most once per window. */
export async function runScheduledAutomations(client: Db, tenantId: string): Promise<AutomationScheduleResult> {
  const out: AutomationScheduleResult = { followup: 0, digest_sent: 0, hot: 0 };
  const lastRun = async (key: AutomationKey): Promise<string | null> => {
    const res = await client.query(
      "select max(created_at) as at from automation_runs where tenant_id = $1 and key = $2 and status = 'done'",
      [tenantId, key],
    );
    return (res.rows[0]?.at as string | null | undefined) ?? null;
  };
  const olderThan = (at: string | null, ms: number) => !at || Date.now() - Date.parse(at) >= ms;

  const cadence = await getAutomationSetting(client, tenantId, 'followup_cadence');
  if (cadence.enabled) {
    const recent = await client.query(
      "select 1 from automation_runs where tenant_id = $1 and key = 'followup_cadence' and created_at >= $2 limit 1",
      [tenantId, new Date(Date.now() - 6 * 3_600_000).toISOString()],
    );
    if (!recent.rows[0]) {
      try {
        out.followup = (await runFollowupCadence(client, tenantId, null)).processed;
      } catch {
        // Keep other jobs running.
      }
    }
  }

  const digest = await getAutomationSetting(client, tenantId, 'weekly_digest');
  if (digest.enabled && olderThan(await lastRun('weekly_digest'), 6 * 86_400_000)) {
    try {
      out.digest_sent = (await sendWeeklyDigest(client, tenantId, null)).sent;
    } catch {
      // Keep other jobs running.
    }
  }

  if ((await getAutomationSetting(client, tenantId, 'hot_lead')).enabled) {
    try {
      out.hot = await sweepHotLeads(client, tenantId);
    } catch {
      // Keep other jobs running.
    }
  }
  return out;
}

// ---------- tasks ----------

export interface LeadTask {
  id: string;
  lead_id: string;
  title: string;
  notes: string | null;
  due_at: string | null;
  status: 'open' | 'done' | 'dismissed';
  source: string;
  automation_key: string | null;
  created_at: string;
  completed_at: string | null;
}

export async function listLeadTasks(client: Db, tenantId: string, leadId: string): Promise<LeadTask[]> {
  const res = await client.query(
    `select id, lead_id, title, notes, due_at, status, source, automation_key, created_at, completed_at
       from lead_tasks where tenant_id = $1 and lead_id = $2
      order by case status when 'open' then 0 else 1 end, coalesce(due_at, created_at) asc limit 100`,
    [tenantId, leadId],
  );
  return res.rows as LeadTask[];
}

export async function updateLeadTaskStatus(
  client: Db,
  tenantId: string,
  taskId: string,
  status: 'open' | 'done' | 'dismissed',
): Promise<LeadTask> {
  const now = nowIso();
  const res = await client.query(
    `update lead_tasks set status = $3, completed_at = case when $3 = 'open' then null else $4 end, updated_at = $4
      where id = $1 and tenant_id = $2
      returning id, lead_id, title, notes, due_at, status, source, automation_key, created_at, completed_at`,
    [taskId, tenantId, status, now],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Task not found.');
  return res.rows[0] as LeadTask;
}

export async function listRuns(client: Db, tenantId: string, key?: string | null): Promise<Record<string, unknown>[]> {
  const values: unknown[] = [tenantId];
  let where = 'tenant_id = $1';
  if (key) {
    values.push(key);
    where += ' and key = $2';
  }
  const res = await client.query(
    `select id, key, status, entity_type, entity_id, summary, detail, created_at
       from automation_runs where ${where} order by created_at desc, id desc limit 100`,
    values,
  );
  return res.rows;
}

// ---------- request schemas (used by app.ts) ----------

export const automationUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

export const reactivationPreviewSchema = z.object({
  stage: z.string().trim().max(40).optional(),
  language: z.enum(['en', 'es', 'any']).optional(),
  state: z.string().trim().max(2).optional(),
  days: z.coerce.number().int().min(1).max(3650).optional(),
});

export const reactivationSendSchema = z.object({
  lead_ids: z.array(z.string().trim().min(1)).min(1).max(200),
  channel: z.enum(['email', 'voicemail']),
  subject: z.string().trim().max(200).optional(),
  body: z.string().trim().max(4000).optional(),
});

export { numbersFor };
