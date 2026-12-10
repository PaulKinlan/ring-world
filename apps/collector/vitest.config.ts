import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests start the local Workers runtime (about 2 s each file).
    isolate: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
