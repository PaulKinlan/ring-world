import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  browserTest,
  NODE_WORKERS_ENV,
  nodeTest,
  resolveNodeParallelism,
  TEST_TIMEOUT_MS,
} from './index.ts';

describe('nodeTest and browserTest node worker caps (#5379, #5389)', () => {
  beforeEach(() => {
    vi.stubEnv(NODE_WORKERS_ENV, '');
    vi.stubEnv('CI', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('bounds projects[0] (node) maxWorkers on the forks pool in browserTest()', () => {
    const cfg = browserTest();
    const nodeProject = (cfg.test?.projects ?? [])[0] as {
      test?: { name?: string; pool?: string; maxWorkers?: number };
    };
    expect(nodeProject.test?.name).toBe('node');
    expect(nodeProject.test?.pool).toBe('forks');
    expect(nodeProject.test?.maxWorkers).toBe(resolveNodeParallelism().maxWorkers);

    vi.stubEnv(NODE_WORKERS_ENV, '2');
    const envCfg = browserTest();
    const envNode = (envCfg.test?.projects ?? [])[0] as { test?: { maxWorkers?: number } };
    expect(envNode.test?.maxWorkers).toBe(2);

    const explicitCfg = browserTest({ nodeMaxWorkers: 1 });
    const explicitNode = (explicitCfg.test?.projects ?? [])[0] as {
      test?: { maxWorkers?: number };
    };
    expect(explicitNode.test?.maxWorkers).toBe(1);
  });

  it('configures pure-Node packages cleanly via nodeTest()', () => {
    const defaults = nodeTest();
    expect(defaults.test?.pool).toBe('forks');
    expect(defaults.test?.maxWorkers).toBe(resolveNodeParallelism().maxWorkers);
    expect(defaults.test?.isolate).toBe(true);
    expect(defaults.test?.testTimeout).toBe(TEST_TIMEOUT_MS);
    expect(defaults.test?.hookTimeout).toBe(TEST_TIMEOUT_MS);

    vi.stubEnv(NODE_WORKERS_ENV, '4');
    const capped = nodeTest({ cap: 2, isolate: false, include: ['src/**/*.test.ts'] });
    expect(capped.test?.maxWorkers).toBe(2);
    expect(capped.test?.isolate).toBe(false);
    expect(capped.test?.include).toEqual(['src/**/*.test.ts']);

    const explicitCapped = nodeTest({ maxWorkers: 5, cap: 2 });
    expect(explicitCapped.test?.maxWorkers).toBe(2);
  });
});
