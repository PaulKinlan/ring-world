import { resolve } from 'node:path';
import { browserTest } from '@arcward/testkit';
import { surfaces } from './dev/surfaces.ts';

const repo = resolve(import.meta.dirname, '../..');

// Cross-origin isolated: snapshots use SharedArrayBuffer. vitest.copy.config.ts runs the
// browser tests again without isolation (the copy fallback).
// Mount `surfaces(repo)` so default-on `surfaces` (#1080) fetches real JSON/textures at
// `/assets/surfaces/*` instead of Vite's HTML fallback (#1178).
const config = browserTest({ nodeInclude: ['src/**/*.test.ts', 'dev/**/*.test.ts'] });
export default {
  ...config,
  plugins: [...(config.plugins ?? []), surfaces(repo)],
  test: { ...config.test, testTimeout: 30_000, hookTimeout: 60_000 },
};
