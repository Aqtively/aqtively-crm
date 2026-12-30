import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { LeadScriptCreateInput, LeadScriptRenameInput } from './schemas.js';

/**
 * Call scripts that live on a lead. A script is plain text: typed, pasted, or
 * loaded from an uploaded file in the browser. Any signed-in user can add,
 * rename or delete a script on a lead they can open.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SCRIPT_COLS = 'id, name, content, source_filename, created_at, updated_at';

function publicScript(row: Record<string, any>) {
  return {
    id: row.id as string,
    name: row.name as string,
    text: row.content as string,
    source_filename: (row.source_filename as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

async function requireLead(client: Db, tenantId: string, leadId: string) {
  if (!UUID_RE.test(leadId)) throw new DomainError('not_found', 404, 'Lead not found.');
  const res = await client.query(
    'select id from leads where id = $1 and tenant_id = $2 and deleted_at is null limit 1',
    [leadId, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Lead not found.');
}

/** Next free default name: Script 1, Script 2, Script 3... */
export function nextScriptName(existingNames: string[]): string {
  let max = existingNames.length;
  for (const name of existingNames) {
    const m = /^Script\s+(\d+)$/i.exec(name.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `Script ${max + 1}`;
}

export async function listLeadScripts(client: Db, tenantId: string, leadId: string) {
  const res = await client.query(
    `select ${SCRIPT_COLS} from lead_scripts
      where tenant_id = $1 and lead_id = $2
      order by created_at asc, rowid asc`,
    [tenantId, leadId],
  );
  return res.rows.map(publicScript);
}

export async function createLeadScript(
  client: Db,
  tenantId: string,
  leadId: string,
  input: LeadScriptCreateInput,
  userId: string | null,
  ip?: string | null,
) {
  await requireLead(client, tenantId, leadId);
  const text = input.text.trim();
  if (!text) throw new DomainError('validation_error', 422, 'Add the script text.');
  const namesRes = await client.query(
    'select name from lead_scripts where tenant_id = $1 and lead_id = $2',
    [tenantId, leadId],
  );
  const name = (input.name ?? '').trim() || nextScriptName(namesRes.rows.map((r) => String(r.name)));
  const sourceFilename = (input.source_filename ?? '').trim() || null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await client.query(
    `insert into lead_scripts (id, tenant_id, lead_id, name, content, source_filename, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
    [id, tenantId, leadId, name, text, sourceFilename, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.script_added', 'lead_script', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ lead_id: leadId, name, source_filename: sourceFilename, chars: text.length }), ip ?? null],
  );
  const res = await client.query(
    `select ${SCRIPT_COLS} from lead_scripts where id = $1 and tenant_id = $2 limit 1`,
    [id, tenantId],
  );
  return publicScript(res.rows[0]);
}

export async function renameLeadScript(
  client: Db,
  tenantId: string,
  leadId: string,
  scriptId: string,
  input: LeadScriptRenameInput,
  userId: string | null,
  ip?: string | null,
) {
  if (!UUID_RE.test(scriptId)) throw new DomainError('not_found', 404, 'Script not found.');
  const cur = await client.query(
    'select id, name from lead_scripts where id = $1 and lead_id = $2 and tenant_id = $3 limit 1',
    [scriptId, leadId, tenantId],
  );
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Script not found.');
  const name = input.name.trim();
  if (!name) throw new DomainError('validation_error', 422, 'Add a name for the script.');
  await client.query(
    `update lead_scripts set name = $2, updated_at = $3 where id = $1 and tenant_id = $4`,
    [scriptId, name, new Date().toISOString(), tenantId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'lead.script_renamed', 'lead_script', $3, $4, $5, $6)`,
    [tenantId, userId, scriptId, JSON.stringify({ name: cur.rows[0].name }), JSON.stringify({ lead_id: leadId, name }), ip ?? null],
  );
  const res = await client.query(
    `select ${SCRIPT_COLS} from lead_scripts where id = $1 and tenant_id = $2 limit 1`,
    [scriptId, tenantId],
  );
  return publicScript(res.rows[0]);
}

export async function deleteLeadScript(
  client: Db,
  tenantId: string,
  leadId: string,
  scriptId: string,
  userId: string | null,
  ip?: string | null,
) {
  if (!UUID_RE.test(scriptId)) throw new DomainError('not_found', 404, 'Script not found.');
  const cur = await client.query(
    'select id, name from lead_scripts where id = $1 and lead_id = $2 and tenant_id = $3 limit 1',
    [scriptId, leadId, tenantId],
  );
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Script not found.');
  await client.query('delete from lead_scripts where id = $1 and tenant_id = $2', [scriptId, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.script_deleted', 'lead_script', $3, $4, $5)`,
    [tenantId, userId, scriptId, JSON.stringify({ lead_id: leadId, name: cur.rows[0].name }), ip ?? null],
  );
  return { ok: true };
}
