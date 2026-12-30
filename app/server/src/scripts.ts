import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { ScriptCreateInput, ScriptRenameInput } from './schemas.js';

/**
 * Call scripts are a shared library for the whole team (table call_scripts).
 * Owners and admins add, rename and delete scripts in Settings. Each lead
 * selects which library scripts to show on its record (table lead_scripts links).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SCRIPT_COLS = 'c.id, c.name, c.content, c.source_filename, c.created_at, c.updated_at';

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

/** All scripts in the team library. */
export async function listScripts(client: Db, tenantId: string) {
  const res = await client.query(
    `select ${SCRIPT_COLS} from call_scripts c
      where c.tenant_id = $1
      order by c.created_at asc, c.rowid asc`,
    [tenantId],
  );
  return res.rows.map(publicScript);
}

/** Scripts selected on one lead, in the order they were added to the lead. */
export async function listLeadScripts(client: Db, tenantId: string, leadId: string) {
  const res = await client.query(
    `select ${SCRIPT_COLS}
       from lead_scripts ls
       join call_scripts c on c.id = ls.script_id and c.tenant_id = ls.tenant_id
      where ls.tenant_id = $1 and ls.lead_id = $2
      order by ls.added_at asc, ls.rowid asc`,
    [tenantId, leadId],
  );
  return res.rows.map(publicScript);
}

export async function createScript(
  client: Db,
  tenantId: string,
  input: ScriptCreateInput,
  userId: string | null,
  ip?: string | null,
) {
  const text = input.text.trim();
  if (!text) throw new DomainError('validation_error', 422, 'Add the script text.');
  const namesRes = await client.query('select name from call_scripts where tenant_id = $1', [tenantId]);
  const name = (input.name ?? '').trim() || nextScriptName(namesRes.rows.map((r) => String(r.name)));
  const sourceFilename = (input.source_filename ?? '').trim() || null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await client.query(
    `insert into call_scripts (id, tenant_id, name, content, source_filename, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $7)`,
    [id, tenantId, name, text, sourceFilename, userId, now],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'script.added', 'script', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ name, source_filename: sourceFilename, chars: text.length }), ip ?? null],
  );
  const res = await client.query(
    `select ${SCRIPT_COLS} from call_scripts c where c.id = $1 and c.tenant_id = $2 limit 1`,
    [id, tenantId],
  );
  return publicScript(res.rows[0]);
}

export async function renameScript(
  client: Db,
  tenantId: string,
  scriptId: string,
  input: ScriptRenameInput,
  userId: string | null,
  ip?: string | null,
) {
  if (!UUID_RE.test(scriptId)) throw new DomainError('not_found', 404, 'Script not found.');
  const cur = await client.query(
    'select id, name from call_scripts where id = $1 and tenant_id = $2 limit 1',
    [scriptId, tenantId],
  );
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Script not found.');
  const name = input.name.trim();
  if (!name) throw new DomainError('validation_error', 422, 'Add a name for the script.');
  await client.query(
    'update call_scripts set name = $2, updated_at = $3 where id = $1 and tenant_id = $4',
    [scriptId, name, new Date().toISOString(), tenantId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'script.renamed', 'script', $3, $4, $5, $6)`,
    [tenantId, userId, scriptId, JSON.stringify({ name: cur.rows[0].name }), JSON.stringify({ name }), ip ?? null],
  );
  const res = await client.query(
    `select ${SCRIPT_COLS} from call_scripts c where c.id = $1 and c.tenant_id = $2 limit 1`,
    [scriptId, tenantId],
  );
  return publicScript(res.rows[0]);
}

export async function deleteScript(
  client: Db,
  tenantId: string,
  scriptId: string,
  userId: string | null,
  ip?: string | null,
) {
  if (!UUID_RE.test(scriptId)) throw new DomainError('not_found', 404, 'Script not found.');
  const cur = await client.query(
    'select id, name from call_scripts where id = $1 and tenant_id = $2 limit 1',
    [scriptId, tenantId],
  );
  if (!cur.rows[0]) throw new DomainError('not_found', 404, 'Script not found.');
  // Remove the script from every lead that selected it, then from the library.
  await client.query('delete from lead_scripts where script_id = $1 and tenant_id = $2', [scriptId, tenantId]);
  await client.query('delete from call_scripts where id = $1 and tenant_id = $2', [scriptId, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'script.deleted', 'script', $3, $4, $5)`,
    [tenantId, userId, scriptId, JSON.stringify({ name: cur.rows[0].name }), ip ?? null],
  );
  return { ok: true };
}

/** Replace the scripts selected on one lead. */
export async function setLeadScripts(
  client: Db,
  tenantId: string,
  leadId: string,
  scriptIds: string[],
  userId: string | null,
  ip?: string | null,
) {
  await requireLead(client, tenantId, leadId);
  const unique = Array.from(new Set(scriptIds));
  for (const id of unique) {
    if (!UUID_RE.test(id)) throw new DomainError('not_found', 404, 'Script not found.');
    const found = await client.query(
      'select id from call_scripts where id = $1 and tenant_id = $2 limit 1',
      [id, tenantId],
    );
    if (!found.rows[0]) throw new DomainError('not_found', 404, 'Script not found.');
  }
  const cur = await client.query(
    'select script_id from lead_scripts where tenant_id = $1 and lead_id = $2',
    [tenantId, leadId],
  );
  const before = cur.rows.map((r) => String(r.script_id)).sort();
  const next = [...unique].sort();
  for (const oldId of before) {
    if (!unique.includes(oldId)) {
      await client.query(
        'delete from lead_scripts where tenant_id = $1 and lead_id = $2 and script_id = $3',
        [tenantId, leadId, oldId],
      );
    }
  }
  const now = new Date().toISOString();
  for (const id of unique) {
    if (!before.includes(id)) {
      await client.query(
        `insert into lead_scripts (tenant_id, lead_id, script_id, added_by, added_at)
         values ($1, $2, $3, $4, $5)`,
        [tenantId, leadId, id, userId, now],
      );
    }
  }
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'lead.scripts_updated', 'lead', $3, $4, $5)`,
    [tenantId, userId, leadId, JSON.stringify({ script_ids: next }), ip ?? null],
  );
  return listLeadScripts(client, tenantId, leadId);
}
