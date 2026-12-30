import { buildApp } from './app.js';
import { config } from './config.js';
import { closeDb } from './db.js';

const app = await buildApp();

try {
  await app.listen({ port: config.port, host: config.host });
  console.log(`Aqtively CRM server listening on http://127.0.0.1:${config.port}`);
} catch (err) {
  console.error('Failed to start server:', err);
  process.exit(1);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    try {
      await app.close();
      await closeDb();
    } finally {
      process.exit(0);
    }
  });
}
