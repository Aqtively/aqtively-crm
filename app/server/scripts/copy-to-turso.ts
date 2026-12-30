/**
 * Copies all data from the local libSQL file to Turso.
 *
 *   TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run db:copy
 *
 * - Source: LOCAL_DATABASE_URL, DATABASE_URL (when local), or file:./.data/aqtively.db
 * - Target: TURSO_DATABASE_URL (+ TURSO_AUTH_TOKEN)
 *
 * Copies tenants, agencies, users, sources, campaigns, websites, landing pages,
 * API keys, households, persons, identities, leads, attributions, consent,
 * suppression list, activities, ingest requests, audit events and bookings.
 * Login sessions are not copied (sign in again).
 * Safe to re-run: rows already in Turso are kept (ON CONFLICT DO NOTHING).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const envFile = path.join(appRoot, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)=(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const resolveFile = (raw: string) => {
  if (!raw.startsWith('file:')) return raw;
  const p = raw.slice('file:'.length);
  return path.isAbsolute(p) ? raw : 'file:' + path.resolve(appRoot, p);
};

const targetUrl = (process.env.TURSO_DATABASE_URL ?? '').trim();
const targetToken = (process.env.TURSO_AUTH_TOKEN ?? '').trim();
if (!targetUrl) {
  console.error('TURSO_DATABASE_URL is missing. Set it to your Turso database URL (libsql://...).');
  process.exit(1);
}

const rawLocal = (process.env.LOCAL_DATABASE_URL ?? process.env.DATABASE_URL ?? 'file:./.data/aqtively.db').trim();
const sourceUrl = resolveFile(rawLocal).startsWith('file:') ? resolveFile(rawLocal) : 'file:' + path.resolve(appRoot, '.data/aqtively.db');
if (sourceUrl === targetUrl) {
  console.error('Source and target database are the same. Nothing to copy.');
  process.exit(1);
}

if (!fs.existsSync(sourceUrl.slice('file:'.length))) {
  console.error(`Local database file not found: ${sourceUrl}. Run "npm run db:reset" first.`);
  process.exit(1);
}

const source = createClient({ url: sourceUrl });
const target = createClient({ url: targetUrl, authToken: targetToken || undefined });

// Parent tables first so foreign keys resolve.
const TABLES = [
  'tenants',
  'agencies',
  'users',
  'lead_sources',
  'websites',
  'landing_pages',
  'campaigns',
  'api_keys',
  'households',
  'persons',
  'person_identities',
  'leads',
  'lead_attributions',
  'consent_records',
  'suppression_list',
  'lead_activities',
  'ingest_requests',
  'audit_events',
  'calendar_bookings',
];

try {
  // Make sure the Turso schema exists before copying.
  process.env.TURSO_DATABASE_URL = targetUrl;
  process.env.TURSO_AUTH_TOKEN = targetToken;
  const { runMigrations } = await import('../src/migrate.js');
  await runMigrations(target);

  const existing = await source.execute("select name from sqlite_master where type = 'table'");
  const sourceTables = new Set(existing.rows.map((r) => String(r.name)));

  const summary: string[] = [];
  for (const table of TABLES) {
    if (!sourceTables.has(table)) {
      summary.push(`${table}=missing`);
      continue;
    }
    const rs = await source.execute(`select * from "${table}"`);
    const columns = rs.columns;
    const colSql = columns.map((c) => '"' + c.replace(/"/g, '""') + '"').join(', ');
    const rows = rs.rows;

    const batchSize = 25;
    for (let i = 0; i < rows.length; i += batchSize) {
      const chunk = rows.slice(i, i + batchSize);
      const statements = chunk.map((row) => ({
        sql: `insert into "${table}" (${colSql}) values (${columns.map(() => '?').join(', ')}) on conflict do nothing`,
        args: columns.map((c) => (row as any)[c] as any),
      }));
      if (statements.length) await target.batch(statements);
    }

    const count = await target.execute(`select count(*) as n from "${table}"`);
    summary.push(`${table}=${Number(count.rows[0].n)}`);
  }

  console.log('Copied local data to Turso: ' + summary.join(', '));
  const users = await target.execute('select count(*) as n from users');
  if (Number(users.rows[0].n) === 0) {
    console.log('The local database has no users. Run "npm run db:turso -- --seed" to create the first owner.');
  } else {
    console.log('Done. Start the app with TURSO_DATABASE_URL and TURSO_AUTH_TOKEN set (and restart it).');
  }
} finally {
  source.close();
  target.close();
}
