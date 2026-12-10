import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Full-repo integration checks (`ui-hygiene`, `test-hygiene`, `wgsl`, `pr-quality-guards`)
    // scan ~2,000 workspace files; bounding worker concurrency + 60 s timeout prevents CPU/disk
    // starvation under parallel `pnpm check` runs.
    testTimeout: 60_000,
    maxWorkers: 2,
    isolate: false,
  },
});
