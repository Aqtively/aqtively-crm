import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizeState, normalizeEmail, normalizePhone, isEmail } from './normalize.js';
import type { ContactProfileInput, ContactUpdateInput, contactMethodSchema } from './schemas.js';
import type { z } from 'zod';

type MethodInput = z.infer<typeof contactMethodSchema>;

/**
 * Residential vs business contact model.
 *
 * - The person is always the human contact.
 * - Residential: the address lives on the linked household record.
 * - Business: the company name and address live on the linked company record;
 *   the person holds the job title (role) on that company.
 * - phone_type says mobile / home / work; dnc is our own do-not-call flag.
 */

const uuid = () => crypto.randomUUID();

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

interface AddressFields {
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
}

function addressFields(input: ContactProfileInput | ContactUpdateInput): AddressFields {
  const rawState = str(input.state);
  return {
    address_line1: str(input.address_line1),
    city: str(input.city),
    state: rawState ? normalizeState(rawState) ?? rawState.toUpperCase() : null,
    zip: str(input.zip),
  };
}

async function upsertCompany(
  client: Db,
  tenantId: string,
  name: string,
  address: AddressFields,
  existingId: string | null,
  replace: boolean,
): Promise<string> {
  if (existingId) {
    const found = await client.query('select id from companies where id = $1 and tenant_id = $2 limit 1', [existingId, tenantId]);
    if (found.rows[0]) {
      await client.query(
        `update companies
            set name = $2,
                address_line1 = coalesce($3, address_line1), city = coalesce($4, city),
                state = coalesce($5, state), zip = coalesce($6, zip),
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          where id = $1 and tenant_id = $7`,
        [existingId, name, address.address_line1, address.city, address.state, address.zip, tenantId],
      );
      return existingId;
    }
  }
  const byName = await client.query(
    'select id from companies where tenant_id = $1 and lower(name) = lower($2) limit 1',
    [tenantId, name],
  );
  if (byName.rows[0]) {
    const id = byName.rows[0].id as string;
    await client.query(
      `update companies
          set address_line1 = coalesce($3, address_line1), city = coalesce($4, city),
              state = coalesce($5, state), zip = coalesce($6, zip),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        where id = $1 and tenant_id = $2`,
      [id, tenantId, address.address_line1, address.city, address.state, address.zip],
    );
    return id;
  }
  const id = uuid();
  await client.query(
    `insert into companies (id, tenant_id, name, address_line1, city, state, zip)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [id, tenantId, name, address.address_line1, address.city, address.state, address.zip],
  );
  return id;
}

async function upsertHousehold(
  client: Db,
  tenantId: string,
  name: string,
  address: AddressFields,
  existingId: string | null,
): Promise<string> {
  if (existingId) {
    const found = await client.query('select id from households where id = $1 and tenant_id = $2 limit 1', [existingId, tenantId]);
    if (found.rows[0]) {
      await client.query(
        `update households
            set address_line1 = coalesce($2, address_line1), city = coalesce($3, city),
                state = coalesce($4, state), zip = coalesce($5, zip)
          where id = $1 and tenant_id = $6`,
        [existingId, address.address_line1, address.city, address.state, address.zip, tenantId],
      );
      return existingId;
    }
  }
  const id = uuid();
  await client.query(
    `insert into households (id, tenant_id, name, address_line1, city, state, zip)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [id, tenantId, name, address.address_line1, address.city, address.state, address.zip],
  );
  return id;
}

interface PersonContactRow {
  household_id: string | null;
  company_id: string | null;
  contact_type: string;
  phone_type: string;
  dnc: number;
  first_name: string;
  last_name: string;
}

/**
 * Apply the profile on a new or existing person.
 * replace=true (contact edit endpoint) writes every field; replace=false only fills.
 */
export async function applyContactProfile(
  client: Db,
  tenantId: string,
  personId: string,
  input: ContactProfileInput | ContactUpdateInput,
  replace: boolean,
): Promise<void> {
  const res = await client.query(
    'select household_id, company_id, contact_type, phone_type, dnc, first_name, last_name from persons where id = $1 and tenant_id = $2 limit 1',
    [personId, tenantId],
  );
  const cur = res.rows[0] as PersonContactRow | undefined;
  if (!cur) return;

  const edit = input as ContactUpdateInput;
  const nextFirst = replace && edit.first_name !== undefined ? str(edit.first_name) ?? cur.first_name : cur.first_name;
  const nextLast = replace && edit.last_name !== undefined ? str(edit.last_name) ?? cur.last_name : cur.last_name;
  const type = input.contact_type ?? cur.contact_type ?? 'residential';
  const phoneType = input.phone_type ?? cur.phone_type ?? 'mobile';
  const dnc = input.dnc === true ? 1 : replace && input.dnc === false ? 0 : cur.dnc ?? 0;
  const address = addressFields(input);
  const hasAddress = Boolean(address.address_line1 || address.city || address.state || address.zip);
  const companyName = str(input.company_name);
  const fullName = `${nextFirst} ${nextLast}`.trim();

  let companyId = cur.company_id;
  let householdId = cur.household_id;

  if (type === 'business' && companyName) {
    companyId = await upsertCompany(client, tenantId, companyName, address, companyId, replace && hasAddress);
  } else if (type === 'residential' && hasAddress) {
    householdId = await upsertHousehold(client, tenantId, fullName, address, householdId);
  }

  await client.query(
    `update persons
        set contact_type = $2,
            phone_type = $3,
            dnc = $4,
            household_id = $5,
            company_id = $6,
            job_title = coalesce($7, job_title),
            first_name = $9,
            last_name = $10,
            version = version + 1
      where id = $1 and tenant_id = $8`,
    [personId, type, phoneType, dnc, householdId, companyId, str(input.job_title), tenantId, nextFirst, nextLast],
  );
  // Keep the household label in step with the contact name when this person named it.
  const oldFullName = `${cur.first_name} ${cur.last_name}`.trim();
  if (replace && householdId && cur.household_id === householdId && fullName !== oldFullName) {
    await client.query(
      'update households set name = $3 where id = $1 and tenant_id = $2 and name = $4',
      [householdId, tenantId, fullName, oldFullName],
    );
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Edit the contact profile from the lead detail page. */
export async function updateLeadContact(
  client: Db,
  tenantId: string,
  leadId: string,
  input: ContactUpdateInput,
  userId: string,
  ip?: string | null,
) {
  if (!UUID_RE.test(leadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const lead = await client.query('select person_id from leads where id = $1 and tenant_id = $2 and deleted_at is null limit 1', [leadId, tenantId]);
  const personId = lead.rows[0]?.person_id as string | undefined;
  if (!personId) throw new DomainError('not_found', 404, 'Lead not found.');

  const curRes = await client.query(
    `select contact_type, company_id, first_name, last_name, email, email_normalized,
            phone_e164, phone_normalized
       from persons where id = $1 and tenant_id = $2 limit 1`,
    [personId, tenantId],
  );
  const cur = curRes.rows[0] as {
    contact_type: string;
    company_id: string | null;
    first_name: string;
    last_name: string;
    email: string | null;
    email_normalized: string | null;
    phone_e164: string | null;
    phone_normalized: string | null;
  } | undefined;
  if (!cur) throw new DomainError('not_found', 404, 'Lead not found.');

  // Primary email and phone: undefined keeps the current value, null or empty clears it.
  let nextEmail: string | null = cur.email_normalized;
  if (input.email !== undefined) {
    const raw = str(input.email);
    const norm = normalizeEmail(raw);
    if (raw && (!norm || !isEmail(raw))) throw new DomainError('invalid_email', 422, 'Email is not valid.');
    nextEmail = raw ? norm : null;
  }
  let nextPhone: string | null = cur.phone_e164;
  if (input.phone !== undefined) {
    const raw = str(input.phone);
    const norm = normalizePhone(raw);
    if (raw && !norm) throw new DomainError('invalid_phone', 422, 'Phone number is not valid.');
    nextPhone = raw ? norm : null;
  }

  // Additional emails and phones live in person_identities with a label.
  const identRes = await client.query(
    `select id, kind, value_normalized, label from person_identities
      where person_id = $1 and tenant_id = $2 order by created_at asc, id asc`,
    [personId, tenantId],
  );
  const identities = identRes.rows as { id: string; kind: string; value_normalized: string; label: string | null }[];

  async function buildDesired(kind: 'email' | 'phone', primary: string | null, provided: MethodInput[] | undefined, oldPrimary: string | null) {
    const out = new Map<string, string | null>();
    const existing = identities.filter((r) => r.kind === kind);
    if (provided !== undefined) {
      for (const item of provided) {
        const raw = str(item.value);
        if (!raw) continue;
        if (kind === 'email') {
          const norm = normalizeEmail(raw);
          if (!norm || !isEmail(raw)) throw new DomainError('invalid_email', 422, 'Email is not valid.');
          if (norm === primary) continue;
          if (!out.has(norm)) out.set(norm, str(item.label));
        } else {
          const norm = normalizePhone(raw);
          if (!norm) throw new DomainError('invalid_phone', 422, 'Phone number is not valid.');
          if (norm === primary) continue;
          if (!out.has(norm)) out.set(norm, str(item.label));
        }
      }
    } else {
      for (const row of existing) {
        const v = row.value_normalized;
        if (v === oldPrimary || v === primary) continue;
        out.set(v, row.label ?? null);
      }
    }
    return out;
  }

  const extraEmails = await buildDesired('email', nextEmail, input.additional_emails, cur.email_normalized);
  const extraPhones = await buildDesired('phone', nextPhone, input.additional_phones, cur.phone_normalized);
  if (!nextEmail && !nextPhone && extraEmails.size === 0 && extraPhones.size === 0) {
    throw new DomainError('contact_required', 422, 'Provide an email or a phone number.');
  }

  // One identity value can belong to only one person in the tenant.
  async function syncKind(kind: 'email' | 'phone', primary: string | null, extras: Map<string, string | null>) {
    const desired = new Map<string, string | null>();
    if (primary) desired.set(primary, null);
    for (const [v, label] of extras) desired.set(v, label);
    const existing = identities.filter((r) => r.kind === kind);
    const existingByValue = new Map(existing.map((r) => [r.value_normalized, r]));
    for (const value of desired.keys()) {
      const conflict = await client.query(
        'select person_id from person_identities where tenant_id = $1 and kind = $2 and value_normalized = $3 and person_id <> $4 limit 1',
        [tenantId, kind, value, personId],
      );
      if (conflict.rows[0]) {
        throw new DomainError(kind === 'email' ? 'email_in_use' : 'phone_in_use', 409,
          kind === 'email' ? 'This email belongs to another contact.' : 'This phone belongs to another contact.');
      }
      const primaryConflict = await client.query(
        kind === 'email'
          ? 'select id from persons where tenant_id = $1 and id <> $2 and email_normalized = $3 limit 1'
          : 'select id from persons where tenant_id = $1 and id <> $2 and phone_normalized = $3 limit 1',
        [tenantId, personId, value],
      );
      if (primaryConflict.rows[0]) {
        throw new DomainError(kind === 'email' ? 'email_in_use' : 'phone_in_use', 409,
          kind === 'email' ? 'This email belongs to another contact.' : 'This phone belongs to another contact.');
      }
    }
    for (const row of existing) {
      if (!desired.has(row.value_normalized)) {
        await client.query('delete from person_identities where id = $1 and tenant_id = $2', [row.id, tenantId]);
      } else {
        const label = desired.get(row.value_normalized) ?? null;
        if ((row.label ?? null) !== label) {
          await client.query('update person_identities set label = $3 where id = $1 and tenant_id = $2', [row.id, tenantId, label]);
        }
      }
    }
    for (const [value, label] of desired) {
      if (!existingByValue.has(value)) {
        await client.query(
          `insert into person_identities (id, tenant_id, person_id, kind, value_normalized, source, label)
           values ($1, $2, $3, $4, $5, 'manual', $6)`,
          [uuid(), tenantId, personId, kind, value, label],
        );
      }
    }
  }

  await syncKind('email', nextEmail, extraEmails);
  await syncKind('phone', nextPhone, extraPhones);

  await client.query(
    `update persons set email = $2, email_normalized = $3, phone_e164 = $4, phone_normalized = $5,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      where id = $1 and tenant_id = $6`,
    [personId, nextEmail, nextEmail, nextPhone, nextPhone, tenantId],
  );

  const nextFirst = input.first_name === undefined ? null : str(input.first_name);
  const nextLast = input.last_name === undefined ? null : str(input.last_name);
  if ((input.first_name !== undefined && !nextFirst) || (input.last_name !== undefined && !nextLast)) {
    throw new DomainError('name_required', 422, 'First name and last name are required.');
  }
  const nextType = (input.contact_type ?? cur.contact_type) as 'residential' | 'business';
  let companyName = str(input.company_name);
  if (nextType === 'business' && !companyName && !cur.company_id) {
    throw new DomainError('company_required', 422, 'Business contacts need a company name.');
  }
  if (nextType === 'business' && !companyName && cur.company_id) {
    const existing = await client.query('select name from companies where id = $1 and tenant_id = $2 limit 1', [cur.company_id, tenantId]);
    companyName = (existing.rows[0]?.name as string | undefined) ?? null;
  }
  const rawState = str(input.state);
  if (rawState && !normalizeState(rawState)) {
    throw new DomainError('invalid_state', 422, 'State must be a two-letter US state code.');
  }

  await applyContactProfile(
    client,
    tenantId,
    personId,
    {
      first_name: nextFirst ?? undefined,
      last_name: nextLast ?? undefined,
      contact_type: nextType,
      company_name: companyName,
      job_title: str(input.job_title),
      address_line1: str(input.address_line1),
      city: str(input.city),
      state: rawState,
      zip: str(input.zip),
      phone_type: input.phone_type ?? undefined,
      dnc: input.dnc,
    },
    true,
  );

  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.contact_updated', 'lead', $3, $4, $5)`,
    [
      tenantId, userId, leadId,
      JSON.stringify({
        first_name: nextFirst,
        last_name: nextLast,
        contact_type: nextType,
        company_name: companyName,
        phone_type: input.phone_type ?? null,
        dnc: input.dnc ?? null,
        additional_emails: extraEmails.size,
        additional_phones: extraPhones.size,
      }),
      ip ?? null,
    ],
  );
  return { ok: true };
}
