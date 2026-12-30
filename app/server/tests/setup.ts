// Runs before app modules load. Points the app at a temporary local libSQL file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dbDir = path.join(appRoot, '.data');
fs.mkdirSync(dbDir, { recursive: true });
const testFile = path.join(dbDir, `test-${process.pid}.db`);
for (const f of [testFile, `${testFile}-wal`, `${testFile}-shm`]) fs.rmSync(f, { force: true });

delete process.env.TURSO_DATABASE_URL;
delete process.env.TURSO_AUTH_TOKEN;
process.env.DATABASE_URL = 'file:' + testFile;
process.env.TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
process.env.TENANT_NAME = 'Test Agency A';
process.env.OWNER_EMAIL = 'owner@test.local';
process.env.OWNER_PASSWORD = 'TestPass!123';
process.env.OWNER_NAME = 'Test Owner';
process.env.DEMO_INGEST_KEY = 'test_ingest_key_123456';
process.env.NODE_ENV = 'test';
