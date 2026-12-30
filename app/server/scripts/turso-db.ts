/**
 * Prepares the Turso cloud database: runs migrations (creates tables, triggers, view).
 *
 *   TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run db:turso
 *   ... npm run db:turso -- --seed   (also seeds an empty database with demo data)
 *
 * Then run `npm run db:copy` to move local data, and set the same env vars for the app.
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

if (!process.env.TURSO_DATABASE_URL) {
  console.error('TURSO_DATABASE_URL is missing. Set it to your Turso database URL (libsql://...).');
  process.exit(1);
}

const { client, closeDb } = await import('../src/db.js');
const { runMigrations } = await import('../src/migrate.js');
const { config } = await import('../src/config.js');

console.log(`Connected to Turso database for migrations.`);
const applied = await runMigrations(client);
console.log(`Turso schema ready: ${applied.length ? 'applied ' + applied.join(', ') : 'migrations up to date'}.`);

if (process.argv.includes('--seed')) {
  const { seed } = await import('../src/seed.js');
  const s = await seed();
  console.log(
    `Turso seed done: owner=${s.ownerEmail} (${s.ownerCreated ? 'created' : 'existing'}), demo leads inserted=${s.leadsInserted}, api key ready=${s.apiKeyReady}`,
  );
} else {
  console.log('Next: run "npm run db:copy" to move local data, or start the app with the same Turso env vars.');
}

void config;
await closeDb();
