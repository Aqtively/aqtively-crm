import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const envFile = path.join(APP_ROOT, '.env');
if (fs.existsSync(envFile)) {
  // Minimal .env loader. Existing process env values win (used by tests and secrets).
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)=(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing required env var ${name}. Copy .env.example to .env.`);
  return v;
}

function localFileUrl(raw: string): string {
  if (!raw.startsWith('file:')) return raw;
  const p = raw.slice('file:'.length);
  if (path.isAbsolute(p)) return raw;
  return 'file:' + path.resolve(APP_ROOT, p);
}

const tursoUrl = (process.env.TURSO_DATABASE_URL ?? '').trim();
const tursoAuthToken = (process.env.TURSO_AUTH_TOKEN ?? '').trim();
const localUrl = localFileUrl((process.env.DATABASE_URL ?? '').trim() || 'file:./.data/aqtively.db');

export const config = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '0.0.0.0',
  // Turso wins when TURSO_DATABASE_URL is set. Otherwise DATABASE_URL points at a local libSQL file.
  tursoUrl: tursoUrl || null,
  tursoAuthToken: tursoAuthToken || null,
  databaseUrl: tursoUrl || localUrl,
  isTurso: Boolean(tursoUrl),
  tenantId: required('TENANT_ID', '11111111-1111-4111-8111-111111111111'),
  tenantName: process.env.TENANT_NAME ?? 'Aqtively Life Agency',
  ownerEmail: process.env.OWNER_EMAIL ?? 'owner@aqtively.local',
  ownerPassword: process.env.OWNER_PASSWORD ?? '',
  ownerName: process.env.OWNER_NAME ?? 'Owner',
  demoIngestKey: process.env.DEMO_INGEST_KEY ?? '',
  // Contact for web push (VAPID). Must be a mailto: or https: address.
  vapidSubject: process.env.VAPID_SUBJECT?.trim() || 'mailto:admin@aqtively.com',
  // Public site URL used in emails and share links (for example https://crm.aqtively.com).
  // When empty, the request host is used after a strict host check.
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, ''),
  webDist: path.join(APP_ROOT, 'web', 'dist'),
  migrationsDir: path.join(APP_ROOT, 'server', 'migrations'),
};
