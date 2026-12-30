import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizeState } from './normalize.js';
import type { ContactProfileInput, ContactUpdateInput } from './schemas.js';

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
    'select contact_type, company_id from persons where id = $1 and tenant_id = $2 limit 1',
    [personId, tenantId],
  );
  const cur = curRes.rows[0] as { contact_type: string; company_id: string | null } | undefined;
  if (!cur) throw new DomainError('not_found', 404, 'Lead not found.');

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
      JSON.stringify({ first_name: nextFirst, last_name: nextLast, contact_type: nextType, company_name: companyName, phone_type: input.phone_type ?? null, dnc: input.dnc ?? null }),
      ip ?? null,
    ],
  );
  return { ok: true };
}
