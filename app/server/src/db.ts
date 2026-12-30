import fs from 'node:fs';
import path from 'node:path';
import { createClient, type Client, type Row, type Transaction } from '@libsql/client';
import { config } from './config.js';

export interface QueryResult {
  rows: Record<string, any>[];
  rowCount: number;
}

export interface Db {
  query(sql: string, params?: unknown[]): Promise<QueryResult>;
}

type Executor = Client | Transaction;

const JSON_COLUMNS = new Set(['score_reasons', 'source_detail', 'metadata', 'raw_payload', 'evidence', 'before', 'after', 'input_json']);
const BOOLEAN_COLUMNS = new Set(['do_not_contact', 'is_active', 'verified', 'consent_confirmed']);

function prepValue(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

function convertValue(column: string, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (BOOLEAN_COLUMNS.has(column) && (value === 0 || value === 1)) return value === 1;
  if (JSON_COLUMNS.has(column) && typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * Convert PostgreSQL-style `$1, $2 ...` placeholders to libSQL `?` placeholders.
 * Handles repeated placeholders and skips quoted strings and comments.
 */
function toSqlite(sqlText: string, params: unknown[]): { sql: string; args: unknown[] } {
  let out = '';
  const args: unknown[] = [];
  let i = 0;
  let quote: string | null = null;

  while (i < sqlText.length) {
    const ch = sqlText[i];
    const next = sqlText[i + 1];

    if (quote) {
      out += ch;
      if (ch === quote) {
        if (next === quote) {
          out += next;
          i += 2;
          continue;
        }
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      const end = sqlText.indexOf('\n', i);
      if (end === -1) {
        out += sqlText.slice(i);
        break;
      }
      out += sqlText.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      const end = sqlText.indexOf('*/', i);
      if (end === -1) {
        out += sqlText.slice(i);
        break;
      }
      out += sqlText.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    if (ch === '$' && next !== undefined && next >= '0' && next <= '9') {
      let j = i + 1;
      while (j < sqlText.length && sqlText[j] >= '0' && sqlText[j] <= '9') j += 1;
      const index = Number(sqlText.slice(i + 1, j)) - 1;
      out += '?';
      args.push(prepValue(params[index]));
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }

  return { sql: out, args };
}

async function run(exec: Executor, sqlText: string, params: unknown[] = []): Promise<QueryResult> {
  const { sql, args } = toSqlite(sqlText, params);
  const rs = await exec.execute({ sql, args: args as any });
  const columns = rs.columns;
  const rows = rs.rows.map((row: Row) => {
    const obj: Record<string, any> = {};
    for (const col of columns) {
      obj[col] = convertValue(col, (row as any)[col]);
    }
    return obj;
  });
  const rowCount = rs.rowsAffected > 0 ? rs.rowsAffected : rows.length;
  return { rows, rowCount };
}

function makeDb(exec: Executor): Db {
  return {
    query: (sqlText: string, params?: unknown[]) => run(exec, sqlText, params),
  };
}

// Make sure the directory for a local libSQL file exists.
if (!config.isTurso && config.databaseUrl.startsWith('file:')) {
  const filePath = config.databaseUrl.slice('file:'.length);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export const client: Client = createClient(
  config.isTurso
    ? { url: config.tursoUrl!, authToken: config.tursoAuthToken ?? undefined }
    : { url: config.databaseUrl },
);

/** Non-transactional query helper (health check, scripts, tests). */
export const db: Db = makeDb(client);

/** Kept for existing callers (`/api/health`). */
export const pool = db;

/**
 * Run a function inside a write transaction.
 * Every query must scope rows by tenant_id explicitly (SQLite has no RLS).
 */
export async function withTenant<T>(
  _tenantId: string,
  fn: (client: Db) => Promise<T>,
): Promise<T> {
  const tx = await client.transaction('write');
  try {
    const result = await fn(makeDb(tx));
    await tx.commit();
    return result;
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      // ignore rollback errors
    }
    throw err;
  } finally {
    tx.close();
  }
}

export async function closeDb(): Promise<void> {
  client.close();
}
