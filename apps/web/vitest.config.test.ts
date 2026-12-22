import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import vitestConfig from './vitest.config.ts';
import copyConfig from './vitest.copy.config.ts';

const WEB_ROOT = import.meta.dirname;

it.each([
  ['isolated', vitestConfig],
  ['copy', copyConfig],
] as const)('prebundles the layout worker dependencies before %s Chromium starts', (_, config) => {
  expect(config.optimizeDeps?.include).toEqual(
    expect.arrayContaining(['@jitl/quickjs-wasmfile-release-sync', 'quickjs-emscripten-core']),
  );
});

it('runs production builds in serial, disposable forks outside the shared Node suite (#6936)', () => {
  const builds = ['dev/shared-workers.test.ts', 'dev/worklet-dist.test.ts'];
  const projects = vitestConfig.test.projects ?? [];
  expect(projects).toContainEqual(
    expect.objectContaining({
      test: expect.objectContaining({ name: 'node', exclude: expect.arrayContaining(builds) }),
    }),
  );
  expect(projects).toContainEqual(
    expect.objectContaining({
      test: expect.objectContaining({
        name: 'node-build',
        include: builds,
        pool: 'forks',
        isolate: true,
        maxWorkers: 1,
        env: expect.objectContaining({
          RAYON_NUM_THREADS: '1',
          TOKIO_WORKER_THREADS: '1',
          MALLOC_ARENA_MAX: '1',
        }),
      }),
    }),
  );
  const { scripts } = JSON.parse(readFileSync(resolve(WEB_ROOT, 'package.json'), 'utf8'));
  expect(scripts['test:node']).toContain('--project node-build');
});

describe('apps/web root config test discovery (#5482)', () => {
  it('includes *.config.test.ts in vitest node project, tsconfig.node.json, and turbo.json inputs', () => {
    const projects = vitestConfig.test?.projects ?? [];
    const nodeProject = projects.find(
      (p) =>
        p &&
        typeof p === 'object' &&
        'test' in p &&
        (p as { test?: { name?: string } }).test?.name === 'node',
    ) as { test?: { include?: string[] } } | undefined;

    expect(nodeProject?.test?.include).toContain('*.config.test.ts');

    const tsconfigNode = JSON.parse(
      readFileSync(resolve(WEB_ROOT, 'tsconfig.node.json'), 'utf8'),
    ) as { include?: string[] };
    expect(tsconfigNode.include).toContain('*.config.ts');
    expect(tsconfigNode.include).toContain('*.config.test.ts');

    const workspaceTasks = JSON.parse(
      readFileSync(resolve(WEB_ROOT, '../../workspace-tasks.json'), 'utf8'),
    ) as {
      packages?: Record<string, Record<string, { inputs?: string[] }>>;
    };
    const webTasks = workspaceTasks.packages?.['@arcward/web'];
    expect(webTasks?.typecheck?.inputs).toContain('*.config.test.ts');
    expect(webTasks?.test?.inputs).toContain('*.config.test.ts');
    expect(webTasks?.['test:node']?.inputs).toContain('*.config.test.ts');
  });
});
