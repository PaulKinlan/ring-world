import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests start the local Workers runtime; globalSetup provides a single per-run
    // temp root so `startTestWorker()` applies real Wrangler D1 migrations once lazily (#5184).
    globalSetup: ['./src/test/global-setup.ts'],
    isolate: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
