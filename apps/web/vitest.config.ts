import { resolve } from 'node:path';
import { browserTest } from '@arcward/testkit';
import { models } from './dev/models.ts';
import { surfaces } from './dev/surfaces.ts';

const repo = resolve(import.meta.dirname, '../..');

// Cross-origin isolated: snapshots use SharedArrayBuffer. vitest.copy.config.ts runs the
// browser tests again without isolation (the copy fallback).
// Mount `surfaces(repo)` and `models(repo)` so default-on `surfaces` (#1080) and `?flags=models`
// (#1416) fetch real JSON/binary assets instead of Vite's HTML fallback (#1178).
// Chromium runs serially on software-GPU hosts (headless Linux, CI) via `@arcward/testkit` (#5172).
const config = browserTest({
  nodeInclude: ['src/**/*.test.ts', 'dev/**/*.test.ts'],
  nodeIsolate: false,
});
export default {
  ...config,
  plugins: [...(config.plugins ?? []), surfaces(repo), models(repo)],
  test: {
    ...config.test,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
};
