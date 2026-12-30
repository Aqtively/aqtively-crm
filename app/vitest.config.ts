import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['server/tests/**/*.test.ts'],
    setupFiles: ['server/tests/setup.ts'],
    environment: 'node',
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
