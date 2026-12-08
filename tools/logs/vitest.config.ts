import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Under concurrent 2-core CI (`pnpm check`), SQLite temp-dir fixture setup and Vitest
    // worker startup can exceed Vitest's default 5 s / 10 s bounds (#626).
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
