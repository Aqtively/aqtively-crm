/**
 * Sets up the local libSQL (SQLite) database file, runs migrations and seeds data.
 * Safe to run again: existing migrations and seed data are kept, unless --reset.
 */
import { client, closeDb, db } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { seed } from '../src/seed.js';
import { config } from '../src/config.js';

const reset = process.argv.includes('--reset');

if (config.isTurso) {
  console.error(
    'TURSO_DATABASE_URL is set, so the app uses Turso. Use "npm run db:turso" for the cloud schema, or unset it for the local file.',
  );
  process.exit(1);
}

if (reset) {
  await dropAll(client);
  console.log('Dropped local schema.');
}

const applied = await runMigrations(client);
console.log(`${config.databaseUrl}: ${applied.length ? 'applied ' + applied.join(', ') : 'migrations up to date'}`);

const summary = await seed();
console.log(
  `Seed done: tenant="${summary.tenantName}", owner=${summary.ownerEmail} (${summary.ownerCreated ? 'created' : 'existing'}), demo leads inserted=${summary.leadsInserted}, api key ready=${summary.apiKeyReady}`,
);

// Quick sanity check that the file is writable.
const check = await db.query('select count(*) as n from leads');
console.log(`Leads in local database: ${check.rows[0].n}`);

await closeDb();
