/**
 * Load the starter life insurance library into the CRM knowledge base.
 *
 *   npm run kb:seed            (uses TURSO_* env vars when set, else the local file)
 *
 * Documents with the same title in this tenant are replaced, so it is safe to
 * run again. Documents added by the agent with other titles are left alone.
 */
import { client, db } from '../src/db.js';
import { config } from '../src/config.js';
import { addDocument, listDocuments } from '../src/knowledge.js';
import { STARTER_DOCS } from '../kb/starter-docs.js';

async function main() {
  const tenantId = config.tenantId;
  const tenant = await db.query('select id, name from tenants where id = $1 limit 1', [tenantId]);
  if (!tenant.rows[0]) {
    throw new Error(`Tenant ${tenantId} not found. Check TENANT_ID.`);
  }
  const owner = await db.query(
    "select id from users where tenant_id = $1 and role = 'owner' and is_active = 1 order by created_at asc limit 1",
    [tenantId],
  );
  const actorId = (owner.rows[0]?.id as string | undefined) ?? null;

  const existing = await db.query('select id, title from kb_documents where tenant_id = $1', [tenantId]);
  const byTitle = new Map(existing.rows.map((r) => [String(r.title), String(r.id)]));

  let added = 0;
  let replaced = 0;
  for (const doc of STARTER_DOCS) {
    const oldId = byTitle.get(doc.title);
    if (oldId) {
      await db.query('delete from kb_chunks where document_id = $1 and tenant_id = $2', [oldId, tenantId]);
      await db.query('delete from kb_documents where id = $1 and tenant_id = $2', [oldId, tenantId]);
      replaced += 1;
    } else {
      added += 1;
    }
    await addDocument(db, tenantId, { ...doc, category: 'agency', expiry_date: null, source_type: 'text' }, actorId, null);
  }

  const after = await listDocuments(db, tenantId);
  console.log(
    `Knowledge base (${tenant.rows[0].name}): ${added} added, ${replaced} replaced. ` +
      `Total: ${after.documents.length} documents, ${after.chunks} sections.`,
  );
  client.close();
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
