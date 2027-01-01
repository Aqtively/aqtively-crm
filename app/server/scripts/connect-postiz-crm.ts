/**
 * Saves the Postiz connection for one CRM agency (growth_settings).
 *
 * Called by server/scripts/postiz-hetzner.sh after the Postiz server is ready.
 * Can also be run by hand:
 *
 *   POSTIZ_URL=https://postiz.aqtively.com POSTIZ_API_KEY=... \
 *     TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... \
 *     npx tsx server/scripts/connect-postiz-crm.ts
 *
 * Without CRM_TENANT_ID it uses the oldest agency (the owner agency).
 * The API key is written to the CRM database only. It is never printed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const envFile = path.join(appRoot, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)=(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

async function main() {
  const url = (process.env.POSTIZ_URL ?? '').trim().replace(/\/+$/, '');
  const key = (process.env.POSTIZ_API_KEY ?? '').trim();
  let tenantId = (process.env.CRM_TENANT_ID ?? '').trim();

  if (!process.env.TURSO_DATABASE_URL) fail('TURSO_DATABASE_URL is missing.');
  if (!/^https:\/\/[^\s]+$/i.test(url)) fail('POSTIZ_URL must be an https:// web address.');
  if (!key) fail('POSTIZ_API_KEY is empty.');

  const { createClient } = await import('@libsql/client');
  const client = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN || undefined,
  });

  try {
    if (!tenantId) {
      const found = await client.execute('select id, name from tenants order by created_at asc limit 1');
      tenantId = String(found.rows[0]?.id ?? '');
      if (!tenantId) fail('No agency found. Set CRM_TENANT_ID.');
    }
    const tenant = await client.execute({ sql: 'select id, name from tenants where id = ?', args: [tenantId] });
    if (!tenant.rows[0]) fail(`Agency ${tenantId} was not found.`);

    const now = new Date().toISOString();
    await client.execute({
      sql: 'insert into growth_settings (tenant_id) values (?) on conflict (tenant_id) do nothing',
      args: [tenantId],
    });
    await client.execute({
      sql: 'update growth_settings set postiz_api_key = ?, postiz_url = ?, updated_at = ? where tenant_id = ?',
      args: [key, url, now, tenantId],
    });
    await client.execute({
      sql: `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
            values (?, 'system', 'postiz-setup', 'growth.settings_updated', 'growth_settings', ?, ?, null)`,
      args: [tenantId, tenantId, JSON.stringify({ postiz_url: url })],
    });

    const check = await client.execute({
      sql: `select postiz_url,
                   case when postiz_api_key is not null and postiz_api_key <> '' then 1 else 0 end as postiz_key_set
            from growth_settings where tenant_id = ?`,
      args: [tenantId],
    });
    const row = check.rows[0];
    console.log(
      `Postiz connected for agency "${String(tenant.rows[0].name)}" (${tenantId}): ` +
      `${String(row?.postiz_url ?? '')} key_set=${Number(row?.postiz_key_set ?? 0)}`,
    );
  } finally {
    client.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
