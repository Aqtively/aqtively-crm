import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizeEmail, normalizePhone, normalizeState, normalizeName, isEmail } from './normalize.js';
import { getLeadBookings } from './bookings.js';
import type { LeadInput, LeadUpdateInput, ReferralCreateInput } from './schemas.js';
import { applyContactProfile } from './contacts.js';
import { listLeadScripts } from './scripts.js';
import { getQualification } from './carrierMatch.js';
import { callWindowForState, STATE_TIMEZONE_RANK } from './callWindow.js';
import { STAGES } from './constants.js';
import { cancelAppointmentAlerts } from './appointments.js';
import { triggerJdiNewLead, triggerJdiStageChange } from './jdi.js';
import { enqueueNewLeadPush } from './push.js';

const uuid = () => crypto.randomUUID();

export interface CreateLeadOptions {
  sourceKey: string;
  assignedUserId?: string | null;
  idempotencyKey?: string | null;
  actorType?: 'user' | 'api' | 'system';
  actorUserId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  firstSeenAt?: Date;
}

export interface ScoreReason {
  code: string;
  points: number;
}

const SOURCE_WEIGHTS: Record<string, number> = {
  website: 20,
  referral: 25,
  meta_lead_ads: 15,
  manual: 10,
  vendor: 5,
  other: 5,
};

export function computeScore(input: {
  hasPhone: boolean;
  hasEmail: boolean;
  hasConsent: boolean;
  hasProduct: boolean;
  hasState: boolean;
  hasCityAndZip: boolean;
  sourceChannel: string;
}): { score: number; reasons: ScoreReason[] } {
  const reasons: ScoreReason[] = [];
  const add = (code: string, points: number, ok: boolean) => {
    if (ok && points > 0) reasons.push({ code, points });
  };
  add('valid_phone', 15, input.hasPhone);
  add('valid_email', 10, input.hasEmail);
  add('consent_granted', 15, input.hasConsent);
  add('product_interest', 10, input.hasProduct);
  add('state_provided', 10, input.hasState);
  add('address_complete', 5, input.hasCityAndZip);
  add('source_quality', SOURCE_WEIGHTS[input.sourceChannel] ?? 5, true);
  const score = Math.min(100, reasons.reduce((sum, r) => sum + r.points, 0));
  return { score, reasons };
}

function str(v: string | null | undefined): string | null {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t.length ? t : null;
}

export interface CreateLeadResult {
  leadId: string;
  personId: string;
  score: number;
  created: boolean;
  idempotent: boolean;
  possibleDuplicate: boolean;
  doNotContact: boolean;
}

async function addIdentity(
  client: Db,
  tenantId: string,
  personId: string,
  kind: 'email' | 'phone',
  value: string,
  source: string,
): Promise<boolean> {
  const existing = await client.query(
    'select person_id from person_identities where tenant_id = $1 and kind = $2 and value_normalized = $3 limit 1',
    [tenantId, kind, value],
  );
  if (existing.rows[0]) return existing.rows[0].person_id === personId;
  await client.query(
    `insert into person_identities (id, tenant_id, person_id, kind, value_normalized, source)
     values ($1, $2, $3, $4, $5, $6)`,
    [uuid(), tenantId, personId, kind, value, source],
  );
  return true;
}

/**
 * Create a lead from a normalized input. Runs inside a tenant-scoped transaction.
 * - deduplicates on normalized email/phone through person_identities
 * - stores first-source attribution, consent proof, raw payload, activity and audit
 * - idempotency key prevents duplicate leads from webhook retries
 */
export async function createLead(
  client: Db,
  tenantId: string,
  input: LeadInput,
  opts: CreateLeadOptions,
): Promise<CreateLeadResult> {
  const idempotencyKey = str(opts.idempotencyKey ?? null);

  if (idempotencyKey) {
    const prev = await client.query(
      `select l.id as lead_id, l.person_id, l.score, l.do_not_contact
         from ingest_requests r join leads l on l.id = r.lead_id
        where r.idempotency_key = $1 and r.tenant_id = $2 and l.tenant_id = $2 limit 1`,
      [idempotencyKey, tenantId],
    );
    if (prev.rows[0]) {
      const p = prev.rows[0];
      return {
        leadId: p.lead_id,
        personId: p.person_id,
        score: p.score,
        created: false,
        idempotent: true,
        possibleDuplicate: false,
        doNotContact: p.do_not_contact,
      };
    }
  }

  // Validate and normalize contact fields.
  const rawEmail = str(input.email);
  const rawPhone = str(input.phone);
  if (!rawEmail && !rawPhone) {
    throw new DomainError('contact_required', 422, 'Provide an email or a phone number.');
  }
  const emailNorm = normalizeEmail(rawEmail);
  if (rawEmail && (!emailNorm || !isEmail(rawEmail))) {
    throw new DomainError('invalid_email', 422, 'Email is not valid.');
  }
  const phoneE164 = normalizePhone(rawPhone);
  if (rawPhone && !phoneE164) {
    throw new DomainError('invalid_phone', 422, 'Phone is not valid.');
  }
  const state = normalizeState(input.state);
  if (input.state && !state) {
    throw new DomainError('invalid_state', 422, 'State must be a two-letter US state code.');
  }

  const sourceRes = await client.query(
    'select id, source_key, label, channel from lead_sources where source_key = $1 and tenant_id = $2 limit 1',
    [opts.sourceKey, tenantId],
  );
  const source = sourceRes.rows[0] as { id: string; source_key: string; label: string; channel: string } | undefined;
  if (!source) {
    throw new DomainError('unknown_source', 422, `Unknown source_key "${opts.sourceKey}".`);
  }

  // Find existing person by normalized identity. Email match first, then phone.
  const emailMatch = emailNorm
    ? await client.query(
        'select person_id from person_identities where tenant_id = $1 and kind = $2 and value_normalized = $3 limit 1',
        [tenantId, 'email', emailNorm],
      )
    : { rows: [] as { person_id: string }[] };
  const phoneMatch = phoneE164
    ? await client.query(
        'select person_id from person_identities where tenant_id = $1 and kind = $2 and value_normalized = $3 limit 1',
        [tenantId, 'phone', phoneE164],
      )
    : { rows: [] as { person_id: string }[] };

  const emailPerson = emailMatch.rows[0]?.person_id ?? null;
  const phonePerson = phoneMatch.rows[0]?.person_id ?? null;
  let possibleDuplicate = false;
  let personId: string | null = null;

  if (emailPerson && phonePerson && emailPerson !== phonePerson) {
    possibleDuplicate = true;
    personId = phonePerson;
  } else {
    personId = phonePerson ?? emailPerson;
  }

  const firstName = normalizeName(input.first_name);
  const lastName = normalizeName(input.last_name);
  const city = str(input.city);
  const zip = str(input.zip);
  const ownerUserId = opts.assignedUserId ?? null;
  const firstSeenAt = opts.firstSeenAt ?? new Date();

  const fullName = `${firstName} ${lastName}`;

  if (!personId) {
    personId = uuid();
    await client.query(
      `insert into persons (id, tenant_id, first_name, last_name, email, email_normalized,
                            phone_e164, phone_normalized, city, state, zip, owner_user_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [personId, tenantId, firstName, lastName, emailNorm, emailNorm, phoneE164, phoneE164, city, state, zip, ownerUserId],
    );
    if (emailNorm) await client.query(
      `insert into person_identities (id, tenant_id, person_id, kind, value_normalized, source)
       values ($1, $2, $3, 'email', $4, $5)`,
      [uuid(), tenantId, personId, emailNorm, source.source_key],
    );
    if (phoneE164) await client.query(
      `insert into person_identities (id, tenant_id, person_id, kind, value_normalized, source)
       values ($1, $2, $3, 'phone', $4, $5)`,
      [uuid(), tenantId, personId, phoneE164, source.source_key],
    );
  } else {
    // Existing person: fill missing fields only. Never overwrite earlier data here.
    await client.query(
      `update persons
          set email = coalesce(email, $2),
              email_normalized = coalesce(email_normalized, $2),
              phone_e164 = coalesce(phone_e164, $3),
              phone_normalized = coalesce(phone_normalized, $3),
              city = coalesce(city, $4),
              state = coalesce(state, $5),
              zip = coalesce(zip, $6),
              owner_user_id = coalesce(owner_user_id, $7),
              version = version + 1
        where id = $1 and tenant_id = $8`,
      [personId, emailNorm, phoneE164, city, state, zip, ownerUserId, tenantId],
    );
    if (emailNorm) {
      const ok = await addIdentity(client, tenantId, personId, 'email', emailNorm, source.source_key);
      if (!ok) possibleDuplicate = true;
    }
    if (phoneE164) {
      const ok = await addIdentity(client, tenantId, personId, 'phone', phoneE164, source.source_key);
      if (!ok) possibleDuplicate = true;
    }
  }

  // Residential/business profile: household address, company link, phone type, DNC flag.
  await applyContactProfile(client, tenantId, personId, input, false);

  // Suppression check.
  let doNotContact = false;
  if (emailNorm || phoneE164) {
    const sup = await client.query(
      `select 1 from suppression_list
        where tenant_id = $1
          and ((kind = 'email' and value_normalized = $2)
            or (kind = 'phone' and value_normalized = $3))
        limit 1`,
      [tenantId, emailNorm ?? '', phoneE164 ?? ''],
    );
    doNotContact = (sup.rowCount ?? 0) > 0;
  }

  // Optional campaign link from UTM campaign or campaign key.
  const attr = input.attribution ?? {};
  const campaignLookup = str(attr.utm_campaign) ?? str(attr.campaign_key);
  let campaignId: string | null = null;
  if (campaignLookup) {
    const c = await client.query(
      'select id from campaigns where tenant_id = $2 and (utm_campaign = $1 or name = $1) order by (utm_campaign = $1) desc limit 1',
      [campaignLookup, tenantId],
    );
    campaignId = c.rows[0]?.id ?? null;
  }

  const grantedConsents = (input.consent ?? []).filter((c) => c.status === 'granted');
  const { score, reasons } = computeScore({
    hasPhone: Boolean(phoneE164),
    hasEmail: Boolean(emailNorm),
    hasConsent: grantedConsents.length > 0,
    hasProduct: Boolean(input.product_interest),
    hasState: Boolean(state),
    hasCityAndZip: Boolean(city && zip),
    sourceChannel: source.channel,
  });

  const leadId = uuid();
  await client.query(
    `insert into leads (id, tenant_id, person_id, lead_source_id, campaign_id, status, score,
                        score_reasons, product_interest, language, next_step_label, next_step_at,
                        assigned_user_id, do_not_contact, source_detail, first_seen_at)
     values ($1, $2, $3, $4, $5, 'new', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      leadId,
      tenantId,
      personId,
      source.id,
      campaignId,
      score,
      JSON.stringify(reasons),
      input.product_interest ?? null,
      input.language ?? 'en',
      str(input.next_step_label),
      input.next_step_at ?? null,
      ownerUserId,
      doNotContact,
      JSON.stringify(input.metadata ?? {}),
      firstSeenAt,
    ],
  );

  await client.query(
    `insert into lead_attributions (id, tenant_id, lead_id, source_key, campaign_key,
                                    utm_source, utm_medium, utm_campaign, utm_term, utm_content,
                                    referrer, landing_page_url, gclid, fbclid, fb_form_id,
                                    occurred_at, raw_payload)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [
      uuid(), tenantId, leadId, source.source_key, str(attr.campaign_key),
      str(attr.utm_source), str(attr.utm_medium), str(attr.utm_campaign), str(attr.utm_term), str(attr.utm_content),
      str(attr.referrer), str(attr.landing_page_url), str(attr.gclid), str(attr.fbclid), str(attr.fb_form_id),
      firstSeenAt, JSON.stringify(input.metadata ?? {}),
    ],
  );

  const evidenceBase = {
    ip: opts.ip ?? null,
    user_agent: opts.userAgent ?? null,
    source_key: source.source_key,
  };

  for (const c of input.consent ?? []) {
    await client.query(
      `insert into consent_records (id, tenant_id, person_id, lead_id, channel, purpose, status,
                                    consent_text, evidence, granted_at, revoked_at, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        uuid(), tenantId, personId, leadId, c.channel, c.purpose, c.status, c.text,
        JSON.stringify({ ...evidenceBase, ...(c.evidence ?? {}) }),
        firstSeenAt,
        c.status === 'revoked' ? new Date() : null,
        c.source ?? 'form',
      ],
    );
  }

  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at, actor_user_id)
     values ($1, $2, $3, $4, 'lead_created', $5, $6, $7, $8)`,
    [
      uuid(), tenantId, leadId, personId,
      possibleDuplicate ? 'Possible duplicate: another person already uses one of these contact values.' : null,
      JSON.stringify({ source_key: source.source_key, score }),
      firstSeenAt,
      opts.actorUserId ?? null,
    ],
  );

  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, $2, $3, 'lead.created', 'lead', $4, $5, $6)`,
    [
      tenantId,
      opts.actorType ?? 'system',
      opts.actorUserId ?? null,
      leadId,
      JSON.stringify({ person_id: personId, source_key: source.source_key, score, name: fullName }),
      opts.ip ?? null,
    ],
  );

  if (idempotencyKey) {
    await client.query(
      `insert into ingest_requests (id, tenant_id, idempotency_key, lead_id)
       values ($1, $2, $3, $4)
       on conflict (tenant_id, idempotency_key) do nothing`,
      [uuid(), tenantId, idempotencyKey, leadId],
    );
  }

  // Queue a phone alert for users who turned on new-lead notifications.
  try {
    await enqueueNewLeadPush(client, tenantId, { id: leadId, name: fullName, source: source.label });
  } catch {
    // Push alerts are best effort; the lead must still be created.
  }

  try {
    await triggerJdiNewLead(client, tenantId, leadId);
  } catch {
    // Automatic JDI trigger is best effort; the lead must still be created.
  }
  try {
    const { afterLeadCreated } = await import('./automations.js');
    await afterLeadCreated(client, tenantId, { leadId, score, language: input.language ?? 'en', assignedUserId: ownerUserId });
  } catch {
    // Prospecting automations are best effort; the lead must still be created.
  }
  return { leadId, personId, score, created: true, idempotent: false, possibleDuplicate, doNotContact };
}

// ---------- reads ----------

export interface LeadListParams {
  tab?: string | null;
  q?: string | null;
  /** score (default), city, state or timezone (East to West). */
  sort?: string | null;
  /** Callback language filter: en or es. */
  language?: string | null;
  /** Business filter: '1' keeps business contacts and leads linked to a business record. */
  business?: string | null;
  limit?: number;
}

// SQL CASE rank for states (East to West). Unknown or empty state goes last.
const STATE_TZ_RANK_SQL = `case upper(coalesce(p.state, '')) ${
  Object.entries(STATE_TIMEZONE_RANK)
    .map(([st, rank]) => `when '${st}' then ${rank}`)
    .join(' ')
} else 9 end`;

export async function listLeads(client: Db, params: LeadListParams, tenantId: string): Promise<unknown[]> {
  const where: string[] = ['l.tenant_id = $1', 'l.deleted_at is null'];
  const values: unknown[] = [tenantId];
  let i = 2;

  if (params.tab === 'not_interested') where.push(`l.not_interested = 1`);
  else if (params.tab === 'new') where.push(`l.status = 'new' and l.not_interested = 0`);
  else if (params.tab === 'hot') where.push(`l.score >= 75 and l.status not in ('lost') and l.not_interested = 0`);
  else if (params.tab === 'followup') where.push(`l.status in ('contact_attempted', 'contacted', 'nurture') and l.not_interested = 0`);
  else if (params.tab === 'appointment') where.push(`l.status in ('appointment_scheduled', 'appointment_completed') and l.not_interested = 0`);

  if (params.language === 'en' || params.language === 'es') {
    values.push(params.language);
    where.push(`l.language = $${i++}`);
  }

  if (params.business === '1' || params.business === 'true') {
    where.push(`(p.contact_type = 'business' or exists (
      select 1 from businesses b where b.lead_id = l.id and b.tenant_id = l.tenant_id
    ))`);
  }

  const q = str(params.q);
  if (q) {
    values.push(`%${q.replace(/[%_\\]/g, (m) => '\\' + m)}%`);
    const p = `$${i++}`;
    where.push(`(p.first_name like ${p} escape '\\' or p.last_name like ${p} escape '\\'
                 or (p.first_name || ' ' || p.last_name) like ${p} escape '\\'
                 or p.email like ${p} escape '\\' or p.phone_e164 like ${p} escape '\\')`);
  }

  const limit = Math.min(Math.max(params.limit ?? 200, 1), 500);
  values.push(limit);

  const sort = params.sort ?? 'score';
  let orderBy = 'l.score desc, l.first_seen_at desc';
  if (sort === 'city') {
    orderBy = `case when p.city is null or trim(p.city) = '' then 1 else 0 end, lower(p.city) asc,
               case when p.state is null or trim(p.state) = '' then 1 else 0 end, p.state asc,
               lower(p.last_name) asc, lower(p.first_name) asc`;
  } else if (sort === 'state') {
    orderBy = `case when p.state is null or trim(p.state) = '' then 1 else 0 end, p.state asc,
               lower(p.city) asc, lower(p.last_name) asc, lower(p.first_name) asc`;
  } else if (sort === 'timezone') {
    orderBy = `${STATE_TZ_RANK_SQL} asc, p.state asc, lower(p.city) asc, lower(p.last_name) asc, lower(p.first_name) asc`;
  }

  const sql = `
    select l.id, l.status, l.score, l.product_interest, l.language, l.not_interested, l.next_step_label, l.next_step_at,
           l.first_seen_at, l.last_contacted_at, l.do_not_contact, l.person_id,
           l.referred_by_lead_id,
           p.first_name, p.last_name, p.email, p.phone_e164, p.city, p.state, p.contact_type, p.dnc,
           c.name as company_name,
           trim(coalesce(rp.first_name, '') || ' ' || coalesce(rp.last_name, '')) as referred_by_name,
           ls.label as source_label, ls.source_key as source_key, ls.channel as source_channel,
           u.full_name as owner_name
      from leads l
      join persons p on p.id = l.person_id
      left join companies c on c.id = p.company_id and c.tenant_id = l.tenant_id
      left join leads rl on rl.id = l.referred_by_lead_id and rl.tenant_id = l.tenant_id
      left join persons rp on rp.id = rl.person_id
      join lead_sources ls on ls.id = l.lead_source_id
      left join users u on u.id = l.assigned_user_id
     where ${where.join(' and ')}
     order by ${orderBy}
     limit $${i}`;

  const { rows } = await client.query(sql, values);
  const now = new Date();
  return rows.map((row: Record<string, any>) => ({ ...row, ...callWindowForState(row.state, now) }));
}

export async function getLeadDetail(client: Db, leadId: string, tenantId: string): Promise<unknown | null> {
  const lead = await client.query(
    `select l.id, l.status, l.score, l.score_reasons, l.product_interest, l.language, l.not_interested, l.next_step_label,
            l.next_step_at, l.first_seen_at, l.last_contacted_at, l.do_not_contact, l.source_detail,
            l.person_id, l.referred_by_lead_id,
            l.chosen_carrier_id, l.chosen_carrier_name, l.chosen_carrier_plan, l.chosen_carrier_underwriting,
            l.chosen_carrier_eapp_url, l.chosen_carrier_at,
            p.first_name, p.last_name, p.email, p.email_normalized, p.phone_e164, p.phone_normalized,
            p.city, p.state, p.zip,
            p.contact_type, p.job_title, p.phone_type, p.dnc, p.household_id, p.company_id,
            ls.label as source_label, ls.source_key as source_key, ls.channel as source_channel,
            u.full_name as owner_name
       from leads l
       join persons p on p.id = l.person_id
       join lead_sources ls on ls.id = l.lead_source_id
       left join users u on u.id = l.assigned_user_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null`,
    [leadId, tenantId],
  );
  if (!lead.rows[0]) return null;
  const leadRow: Record<string, any> = {
    ...lead.rows[0],
    dnc: Boolean(lead.rows[0].dnc),
    not_interested: Boolean(lead.rows[0].not_interested),
    ...callWindowForState(lead.rows[0].state),
  };
  const chosenCarrier = leadRow.chosen_carrier_name
    ? {
        id: (leadRow.chosen_carrier_id as string | null) ?? null,
        name: String(leadRow.chosen_carrier_name),
        plan: (leadRow.chosen_carrier_plan as string | null) ?? null,
        underwriting: (leadRow.chosen_carrier_underwriting as string | null) ?? null,
        eapp_url: (leadRow.chosen_carrier_eapp_url as string | null) ?? null,
        chosen_at: String(leadRow.chosen_carrier_at ?? ''),
      }
    : null;
  for (const key of Object.keys(leadRow)) {
    if (key.startsWith('chosen_carrier_')) delete leadRow[key];
  }
  const company = leadRow.company_id
    ? (
        await client.query(
          'select id, name, phone_e164, address_line1, city, state, zip, industry from companies where id = $1 and tenant_id = $2 limit 1',
          [leadRow.company_id, tenantId],
        )
      ).rows[0] ?? null
    : null;
  const household = leadRow.household_id
    ? (
        await client.query(
          'select id, name, phone_e164, address_line1, city, state, zip from households where id = $1 and tenant_id = $2 limit 1',
          [leadRow.household_id, tenantId],
        )
      ).rows[0] ?? null
    : null;

  // All emails and phones for the contact: primary first, then extra methods with labels.
  const identRes = await client.query(
    `select id, kind, value_normalized, label from person_identities
      where person_id = $1 and tenant_id = $2 order by created_at asc, id asc`,
    [leadRow.person_id, tenantId],
  );
  const emailMethods: { id: string | null; value: string; label: string | null; primary: boolean }[] = [];
  const phoneMethods: { id: string | null; value: string; label: string | null; primary: boolean }[] = [];
  if (leadRow.email) emailMethods.push({ id: null, value: leadRow.email, label: null, primary: true });
  if (leadRow.phone_e164) phoneMethods.push({ id: null, value: leadRow.phone_e164, label: null, primary: true });
  for (const row of identRes.rows as { id: string; kind: string; value_normalized: string; label: string | null }[]) {
    if (row.kind === 'email') {
      if (row.value_normalized === leadRow.email_normalized || emailMethods.some((m) => m.value === row.value_normalized)) continue;
      emailMethods.push({ id: row.id, value: row.value_normalized, label: row.label ?? null, primary: false });
    } else if (row.kind === 'phone') {
      if (row.value_normalized === leadRow.phone_normalized || phoneMethods.some((m) => m.value === row.value_normalized)) continue;
      phoneMethods.push({ id: row.id, value: row.value_normalized, label: row.label ?? null, primary: false });
    }
  }

  // Email history: jobs linked to this lead, plus older jobs sent to any of the contact's emails.
  const historyParams: unknown[] = [tenantId, leadId];
  let historyMatch = 'j.lead_id = $2';
  const emailValues = emailMethods.map((m) => m.value.toLowerCase());
  if (emailValues.length > 0) {
    const placeholders = emailValues.map((v) => {
      historyParams.push(v);
      return `$${historyParams.length}`;
    });
    historyMatch += ` or (j.lead_id is null and lower(j.recipient_email) in (${placeholders.join(', ')}))`;
  }
  const emailHistory = await client.query(
    `select j.id, j.subject, j.body, j.status, j.recipient_email, j.created_at, j.sent_at, j.error,
            j.campaign_id, m.email_address as from_email
       from email_jobs j left join email_mailboxes m on m.id = j.mailbox_id
      where j.tenant_id = $1 and j.kind = 'blast' and (${historyMatch})
      order by j.created_at desc limit 100`,
    historyParams,
  );

  const attributions = await client.query(
    `select id, source_key, campaign_key, utm_source, utm_medium, utm_campaign, utm_term,
            utm_content, referrer, landing_page_url, gclid, fbclid, fb_form_id, occurred_at, raw_payload
       from lead_attributions where lead_id = $1 and tenant_id = $2 order by occurred_at asc`,
    [leadId, tenantId],
  );
  const consents = await client.query(
    `select id, channel, purpose, status, consent_text, evidence, granted_at, revoked_at, source, lead_id
       from consent_records where person_id = $1 and tenant_id = $2 order by granted_at desc`,
    [lead.rows[0].person_id, tenantId],
  );
  const activities = await client.query(
    `select a.id, a.type, a.body, a.metadata, a.occurred_at, u.full_name as actor_name
       from lead_activities a left join users u on u.id = a.actor_user_id
      where a.lead_id = $1 and a.tenant_id = $2 order by a.occurred_at desc`,
    [leadId, tenantId],
  );

  // Referral links: who referred this lead, and who this lead referred.
  const referredByLeadId = (leadRow.referred_by_lead_id as string | null) ?? null;
  let referredBy: Record<string, any> | null = null;
  if (referredByLeadId) {
    const rb = await client.query(
      `select l.id as lead_id, p.first_name, p.last_name, p.email, p.phone_e164,
              (l.deleted_at is not null) as deleted
         from leads l join persons p on p.id = l.person_id
        where l.id = $1 and l.tenant_id = $2 limit 1`,
      [referredByLeadId, tenantId],
    );
    referredBy = rb.rows[0] ?? null;
  }
  const referrals = await client.query(
    `select l.id as lead_id, l.status, l.score, l.created_at, p.first_name, p.last_name, p.email, p.phone_e164
       from leads l join persons p on p.id = l.person_id
      where l.tenant_id = $1 and l.referred_by_lead_id = $2 and l.deleted_at is null
      order by l.created_at desc`,
    [tenantId, leadId],
  );

  return {
    lead: leadRow,
    company,
    household,
    referred_by: referredBy,
    referrals: referrals.rows,
    emails: emailMethods,
    phones: phoneMethods,
    email_history: emailHistory.rows,
    attributions: attributions.rows,
    consents: consents.rows,
    activities: activities.rows,
    scripts: await listLeadScripts(client, tenantId, leadId),
    qualification: await getQualification(client, tenantId, leadId),
    chosen_carrier: chosenCarrier,
    bookings: await getLeadBookings(client, leadId, tenantId),
  };
}

/** Move a lead to a new stage and/or set its next step. Records a stage_change activity. */
export async function updateLead(
  client: Db,
  tenantId: string,
  leadId: string,
  input: LeadUpdateInput,
  userId: string,
  ip?: string | null,
) {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(leadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const cur = await client.query(
    'select id, person_id, status, language, not_interested, next_step_label, next_step_at from leads where id = $1 and tenant_id = $2 and deleted_at is null limit 1',
    [leadId, tenantId],
  );
  const row = cur.rows[0];
  if (!row) throw new DomainError('not_found', 404, 'Lead not found.');

  const nextStatus = input.status ?? (row.status as string);
  const nextLabel = input.next_step_label !== undefined ? (input.next_step_label ?? null) : (row.next_step_label ?? null);
  const nextAt = input.next_step_at !== undefined ? (input.next_step_at ?? null) : (row.next_step_at ?? null);
  const nextLanguage = input.language ?? (row.language as string);
  const nextNotInterested = input.not_interested !== undefined ? (input.not_interested ? 1 : 0) : Number(row.not_interested ?? 0);
  const stageChanged = Boolean(input.status && input.status !== row.status);
  const languageChanged = Boolean(input.language && input.language !== row.language);
  const notInterestedChanged = Boolean(input.not_interested !== undefined && nextNotInterested !== Number(row.not_interested ?? 0));

  if (stageChanged && nextStatus !== 'appointment_scheduled') {
    await cancelAppointmentAlerts(client, tenantId, { leadId, reason: 'Stage changed' });
  }
  if (nextNotInterested) {
    await cancelAppointmentAlerts(client, tenantId, { leadId, reason: 'Lead marked not interested' });
  }

  if (stageChanged) {
    await client.query(
      `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, actor_user_id)
       values ($1, $2, $3, $4, 'stage_change', $5, $6, $7)`,
      [
        uuid(), tenantId, leadId, row.person_id,
        `Stage: ${row.status} → ${nextStatus}`,
        JSON.stringify({ from: row.status, to: nextStatus }),
        userId,
      ],
    );
  }

  await client.query(
    `update leads
        set status = $2, next_step_label = $3, next_step_at = $4, language = $5, not_interested = $7,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      where id = $1 and tenant_id = $6`,
    [leadId, nextStatus, nextLabel, nextAt, nextLanguage, tenantId, nextNotInterested],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, $3, 'lead', $4, $5, $6)`,
    [
      tenantId, userId,
      stageChanged ? 'lead.stage_changed' : languageChanged ? 'lead.language_updated' : notInterestedChanged ? 'lead.not_interested_updated' : 'lead.next_step_updated',
      leadId,
      JSON.stringify({ status: nextStatus, language: nextLanguage, not_interested: Boolean(nextNotInterested), next_step_label: nextLabel, next_step_at: nextAt }),
      ip ?? null,
    ],
  );
  if (stageChanged) {
    try {
      await triggerJdiStageChange(client, tenantId, leadId, nextStatus, userId);
    } catch {
      // Automatic JDI trigger is best effort; the stage change must still save.
    }
  }
  try {
    const { routeLeadByLanguage, afterAppointmentCompleted } = await import('./automations.js');
    if (languageChanged) await routeLeadByLanguage(client, tenantId, leadId, userId, { force: true });
    if (stageChanged && nextStatus === 'appointment_completed') await afterAppointmentCompleted(client, tenantId, leadId, userId);
  } catch {
    // Prospecting automations are best effort; the lead update must still save.
  }
  return { lead_id: leadId, status: nextStatus, language: nextLanguage, not_interested: Boolean(nextNotInterested), next_step_label: nextLabel, next_step_at: nextAt };
}

export interface BulkLeadLanguageResult {
  updated: string[];
  unchanged: string[];
  not_found: string[];
}

/** Change the call language (English or Spanish) for many leads at once. */
export async function bulkUpdateLeadLanguage(
  client: Db,
  tenantId: string,
  leadIds: string[],
  language: 'en' | 'es',
  userId: string,
  ip?: string | null,
): Promise<BulkLeadLanguageResult> {
  const ids = Array.from(new Set(leadIds));
  const updated: string[] = [];
  const unchanged: string[] = [];
  const not_found: string[] = [];
  if (ids.length === 0) return { updated, unchanged, not_found };
  const placeholders = ids.map((_, idx) => `$${idx + 2}`).join(', ');
  const res = await client.query(
    `select id, language from leads where tenant_id = $1 and deleted_at is null and id in (${placeholders})`,
    [tenantId, ...ids],
  );
  const found = new Map(res.rows.map((r) => [String(r.id), String(r.language)]));
  for (const id of ids) {
    if (!found.has(id)) {
      not_found.push(id);
      continue;
    }
    if (found.get(id) === language) {
      unchanged.push(id);
      continue;
    }
    await client.query(
      `update leads set language = $2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = $1 and tenant_id = $3`,
      [id, language, tenantId],
    );
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
       values ($1, 'user', $2, 'lead.language_updated', 'lead', $3, $4, $5, $6)`,
      [tenantId, userId, id, JSON.stringify({ language: found.get(id) }), JSON.stringify({ language, bulk: true }), ip ?? null],
    );
    updated.push(id);
  }
  return { updated, unchanged, not_found };
}

export interface BulkLeadDismissResult {
  updated: string[];
  unchanged: string[];
  not_found: string[];
}

/** Mark many leads as not interested at once. */
export async function bulkDismissLeads(
  client: Db,
  tenantId: string,
  leadIds: string[],
  userId: string,
  ip?: string | null,
): Promise<BulkLeadDismissResult> {
  const ids = Array.from(new Set(leadIds));
  const updated: string[] = [];
  const unchanged: string[] = [];
  const not_found: string[] = [];
  if (ids.length === 0) return { updated, unchanged, not_found };
  const placeholders = ids.map((_, idx) => `$${idx + 2}`).join(', ');
  const res = await client.query(
    `select id, not_interested from leads where tenant_id = $1 and deleted_at is null and id in (${placeholders})`,
    [tenantId, ...ids],
  );
  const found = new Map(res.rows.map((r) => [String(r.id), Number(r.not_interested ?? 0)]));
  for (const id of ids) {
    if (!found.has(id)) {
      not_found.push(id);
      continue;
    }
    if (found.get(id) === 1) {
      unchanged.push(id);
      continue;
    }
    await client.query(
      `update leads set not_interested = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = $1 and tenant_id = $2`,
      [id, tenantId],
    );
    await cancelAppointmentAlerts(client, tenantId, { leadId: id, reason: 'Lead marked not interested' });
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
       values ($1, 'user', $2, 'lead.not_interested_updated', 'lead', $3, $4, $5, $6)`,
      [tenantId, userId, id, JSON.stringify({ not_interested: false }), JSON.stringify({ not_interested: true, bulk: true }), ip ?? null],
    );
    updated.push(id);
  }
  return { updated, unchanged, not_found };
}

/**
 * Add one referral to a lead. The referral becomes a new lead (source "referral" when
 * it exists) linked back to the referring lead through leads.referred_by_lead_id.
 * One call = one referral, so the agent adds people one at a time.
 */
export async function createReferral(
  client: Db,
  tenantId: string,
  referrerLeadId: string,
  input: ReferralCreateInput,
  userId: string,
  ip?: string | null,
  userAgent?: string | null,
) {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(referrerLeadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const refRes = await client.query(
    `select l.id, p.first_name, p.last_name
       from leads l join persons p on p.id = l.person_id
      where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
    [referrerLeadId, tenantId],
  );
  const referrer = refRes.rows[0];
  if (!referrer) throw new DomainError('not_found', 404, 'Lead not found.');
  const referrerName = `${referrer.first_name} ${referrer.last_name}`.trim();

  const email = str(input.email);
  const phone = str(input.phone);
  if (!email && !phone) throw new DomainError('contact_required', 422, 'Provide an email or a phone number.');

  // Do not create a second lead for a person who is already in the CRM.
  const emailNorm = normalizeEmail(email);
  const phoneE164 = normalizePhone(phone);
  if ((email && !emailNorm) || (email && !isEmail(email))) throw new DomainError('invalid_email', 422, 'Email is not valid.');
  if (phone && !phoneE164) throw new DomainError('invalid_phone', 422, 'Phone is not valid.');
  const dup = await client.query(
    `select l.id from leads l join persons p on p.id = l.person_id
      where l.tenant_id = $1 and l.deleted_at is null
        and ((p.email_normalized is not null and p.email_normalized = $2)
          or (p.phone_normalized is not null and p.phone_normalized = $3))
      limit 1`,
    [tenantId, emailNorm ?? '', phoneE164 ?? ''],
  );
  if (dup.rows[0]) throw new DomainError('already_a_lead', 409, 'This phone or email is already a lead.');

  const sourceRes = await client.query(
    "select source_key from lead_sources where tenant_id = $1 and source_key in ('referral', 'manual') order by case when source_key = 'referral' then 0 else 1 end limit 1",
    [tenantId],
  );
  const sourceKey = (sourceRes.rows[0]?.source_key as string | undefined) ?? 'manual';

  const consentText =
    str(input.consent_text) ??
    'I agree to be contacted by phone and text message about life insurance options. I understand I can opt out at any time.';
  const consent = input.consent
    ? [
        { channel: 'call' as const, purpose: 'marketing' as const, status: 'granted' as const, text: consentText, source: 'referral' },
        { channel: 'sms' as const, purpose: 'marketing' as const, status: 'granted' as const, text: consentText, source: 'referral' },
      ]
    : undefined;

  const leadInput: LeadInput = {
    first_name: normalizeName(input.first_name),
    last_name: normalizeName(input.last_name),
    email,
    phone,
    attribution: { campaign_key: 'referral' },
    metadata: { referred_by_lead_id: referrerLeadId },
    consent,
  };

  const created = await createLead(client, tenantId, leadInput, {
    sourceKey,
    assignedUserId: userId,
    actorType: 'user',
    actorUserId: userId,
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });

  await client.query(
    'update leads set referred_by_lead_id = $2, updated_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\') where id = $1 and tenant_id = $3',
    [created.leadId, referrerLeadId, tenantId],
  );

  const newName = `${leadInput.first_name} ${leadInput.last_name}`.trim();
  if (input.notes) await addNote(client, tenantId, created.leadId, input.notes, userId, ip ?? null);
  await addNote(client, tenantId, created.leadId, `Referred by ${referrerName}.`, userId, ip ?? null);
  await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, actor_user_id)
     select $1, $2, $3, l.person_id, 'system', $4, $5, $6 from leads l where l.id = $3 and l.tenant_id = $2`,
    [uuid(), tenantId, referrerLeadId, `Referral added: ${newName}`, JSON.stringify({ referral_lead_id: created.leadId }), userId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.referral_added', 'lead', $3, $4, $5)`,
    [tenantId, userId, referrerLeadId, JSON.stringify({ referral_lead_id: created.leadId, name: newName }), ip ?? null],
  );
  return {
    lead_id: created.leadId,
    person_id: created.personId,
    score: created.score,
    name: newName,
    referred_by_lead_id: referrerLeadId,
    referred_by_name: referrerName,
  };
}

export async function addNote(
  client: Db,
  tenantId: string,
  leadId: string,
  body: string,
  userId: string,
  ip?: string | null,
): Promise<unknown> {
  const lead = await client.query('select person_id from leads where id = $1 and tenant_id = $2 and deleted_at is null', [leadId, tenantId]);
  if (!lead.rows[0]) throw new DomainError('not_found', 404, 'Lead not found.');
  const id = uuid();
  const { rows } = await client.query(
    `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, actor_user_id)
     values ($1, $2, $3, $4, 'note', $5, $6)
     returning id, type, body, occurred_at`,
    [id, tenantId, leadId, lead.rows[0].person_id, body, userId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.note_added', 'lead', $3, $4, $5)`,
    [tenantId, userId, leadId, JSON.stringify({ activity_id: id }), ip ?? null],
  );
  return rows[0];
}

export async function getDashboard(client: Db, tenantId: string) {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const cards = await client.query(
    `select
       count(*) as total,
       coalesce(sum(case when first_seen_at >= $2 then 1 else 0 end), 0) as new_today,
       coalesce(sum(case when status = 'new' and last_contacted_at is null then 1 else 0 end), 0) as not_contacted,
       coalesce(sum(case when status = 'appointment_scheduled' then 1 else 0 end), 0) as appointments,
       coalesce(sum(case when score >= 75 and status <> 'lost' then 1 else 0 end), 0) as hot
     from leads where tenant_id = $1 and deleted_at is null`,
    [tenantId, dayStart.toISOString()],
  );
  const stagesRes = await client.query(
    'select status, count(*) as count from leads where tenant_id = $1 and deleted_at is null group by status',
    [tenantId],
  );
  const stageMap = new Map<string, number>();
  for (const row of stagesRes.rows) stageMap.set(row.status, row.count);
  const stages = STAGES.map((status) => ({ status, count: stageMap.get(status) ?? 0 }));

  const sourcesRes = await client.query(
    `select ls.source_key as key, ls.label, count(*) as count
       from leads l join lead_sources ls on ls.id = l.lead_source_id
      where l.tenant_id = $1 and l.deleted_at is null
      group by ls.source_key, ls.label
      order by count desc`,
    [tenantId],
  );

  return { cards: cards.rows[0], stages, sources: sourcesRes.rows };
}

export interface SoftDeleteResult {
  deleted: string[];
  not_found: string[];
}

/**
 * Delete leads (soft delete). Only owners and admins may call this; the route checks the role.
 * The lead row stays for audit and proof records, but deletion hides it from the list, the
 * dashboard, reports, imports, dialer, email and texts. Pending queued jobs for the lead are
 * canceled so nothing is sent after delete.
 */
export async function softDeleteLeads(
  client: Db,
  tenantId: string,
  leadIds: string[],
  userId: string,
  ip?: string | null,
): Promise<SoftDeleteResult> {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const deleted: string[] = [];
  const notFound: string[] = [];
  const now = new Date().toISOString();
  for (const leadId of Array.from(new Set(leadIds))) {
    if (!UUID_RE.test(leadId)) {
      notFound.push(leadId);
      continue;
    }
    const cur = await client.query(
      `select l.id, l.person_id, p.first_name, p.last_name
         from leads l join persons p on p.id = l.person_id
        where l.id = $1 and l.tenant_id = $2 and l.deleted_at is null limit 1`,
      [leadId, tenantId],
    );
    const row = cur.rows[0];
    if (!row) {
      notFound.push(leadId);
      continue;
    }
    await client.query(
      `update leads set deleted_at = $3, deleted_by_user_id = $4, updated_at = $3
        where id = $1 and tenant_id = $2`,
      [leadId, tenantId, now, userId],
    );
    await client.query(
      "update message_jobs set status = 'canceled', error = 'Lead deleted', updated_at = $3 where tenant_id = $1 and lead_id = $2 and status in ('queued', 'claimed')",
      [tenantId, leadId, now],
    );
    await client.query(
      "update dialer_jobs set status = 'canceled', error = 'Lead deleted', updated_at = $3 where tenant_id = $1 and lead_id = $2 and status in ('queued', 'claimed')",
      [tenantId, leadId, now],
    );
    await client.query(
      `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
       values ($1, 'user', $2, 'lead.deleted', 'lead', $3, $4, $5, $6)`,
      [
        tenantId, userId, leadId,
        JSON.stringify({ name: `${row.first_name} ${row.last_name}`, person_id: row.person_id }),
        JSON.stringify({ deleted_at: now }),
        ip ?? null,
      ],
    );
    deleted.push(leadId);
  }
  return { deleted, not_found: notFound };
}
