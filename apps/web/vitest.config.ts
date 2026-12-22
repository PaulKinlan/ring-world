import { resolve } from 'node:path';
import { webBrowserTest } from './dev/browser-test.ts';
import { flagManifest } from './dev/flag-manifest.ts';
import { models } from './dev/models.ts';
import { surfaces } from './dev/surfaces.ts';

const repo = resolve(import.meta.dirname, '../..');

// Cross-origin isolated: snapshots use SharedArrayBuffer. vitest.copy.config.ts runs the
// browser tests again without isolation (the copy fallback).
// Mount `surfaces(repo)` and `models(repo)` so default-on `surfaces` (#1080) and `?flags=models`
// (#1416) fetch real JSON/binary assets instead of Vite's HTML fallback (#1178).
// Chromium runs serially on software-GPU hosts (headless Linux, CI) via `@arcward/testkit` (#5172)
// and caps desktop browser tabs to 1 (`maxWorkersCap: 1`) so apps/web's 127-file / 2,840-module
// WebGPU + dual-worker suite never saturates Vite's single-threaded dev server or hits Vitest's
// browser connect timeout under multi-tab load (#5412). Override with `ARCWARD_BROWSER_WORKERS`.
const config = webBrowserTest({
  nodeInclude: ['src/**/*.test.ts', 'dev/**/*.test.ts', '*.config.test.ts'],
  nodeIsolate: false,
  maxWorkersCap: 1,
});
// Each production build allocates a full Rolldown graph, including native memory
// outside V8's heap. Exit the fork after each build instead of carrying those
// allocations into hundreds of unrelated tests in the reused Node fork (#6936).
const builds = ['dev/shared-workers.test.ts', 'dev/worklet-dist.test.ts'];
const projects = (config.test?.projects ?? []).map((project) => {
  if (typeof project !== 'object' || !('test' in project) || project.test?.name !== 'node') {
    return project;
  }
  return {
    ...project,
    test: { ...project.test, exclude: [...(project.test.exclude ?? []), ...builds] },
  };
});

export default {
  ...config,
  plugins: [...(config.plugins ?? []), surfaces(repo), models(repo), flagManifest(repo)],
  test: {
    ...config.test,
    projects: [
      ...projects,
      {
        extends: true,
        test: {
          name: 'node-build',
          include: builds,
          pool: 'forks',
          isolate: true,
          maxWorkers: 1,
          // maxWorkers only limits Vitest forks. Bound native pools and glibc arenas
          // at fork startup, before Vite loads Rolldown on shared check hosts (#7364).
          env: { RAYON_NUM_THREADS: '1', TOKIO_WORKER_THREADS: '1', MALLOC_ARENA_MAX: '1' },
          sequence: { groupOrder: 2 }, // After Node (0) and, if enabled, Chromium (1).
        },
      },
    ],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
};
