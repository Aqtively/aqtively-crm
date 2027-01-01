import fs from 'node:fs';
import path from 'node:path';
import type { Client } from '@libsql/client';
import { config } from './config.js';
import { client } from './db.js';

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

/** Drop every table, view, trigger and index. Used by db:reset and tests. */
export async function dropAll(target: Client): Promise<void> {
  const rs = await target.execute(
    "select type, name from sqlite_master where name not like 'sqlite_%'",
  );
  const objects = rs.rows.map((r) => ({ type: String(r.type), name: String(r.name) }));
  // Drop triggers and views first, then tables in reverse creation order (children before parents).
  for (const type of ['trigger', 'view']) {
    for (const obj of objects.filter((o) => o.type === type)) {
      await target.execute(`drop ${type} if exists ${quoteIdent(obj.name)}`);
    }
  }
  for (const obj of objects.filter((o) => o.type === 'table').reverse()) {
    await target.execute(`drop table if exists ${quoteIdent(obj.name)}`);
  }
}

export async function runMigrations(target: Client): Promise<string[]> {
  await target.execute(`
    create table if not exists schema_migrations (
      name text primary key,
      applied_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )`);
  const doneRes = await target.execute('select name from schema_migrations');
  const done = new Set(doneRes.rows.map((r) => String(r.name)));
  const files = fs
    .readdirSync(config.migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  // Table rebuilds (for example, widening a CHECK constraint) need foreign keys off.
  // Turn enforcement back on after all pending migrations finish.
  await target.execute('PRAGMA foreign_keys = OFF');
  try {
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(config.migrationsDir, file), 'utf8');
      const tx = await target.transaction('write');
      try {
        await tx.executeMultiple(sql);
        await tx.execute({ sql: 'insert into schema_migrations (name) values (?)', args: [file] });
        await tx.commit();
        applied.push(file);
      } catch (err) {
        try {
          await tx.rollback();
        } catch {
          // ignore rollback errors
        }
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      } finally {
        tx.close();
      }
    }
  } finally {
    await target.execute('PRAGMA foreign_keys = ON');
  }
  return applied;
}

// Allow `npm run migrate`.
if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('src', 'migrate.ts'))) {
  runMigrations(client)
    .then((applied) => {
      console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'No pending migrations.');
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
