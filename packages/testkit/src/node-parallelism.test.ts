import { describe, expect, it } from 'vitest';
import {
  CI_NODE_MAX_WORKERS,
  DEFAULT_NODE_MAX_WORKERS,
  NODE_WORKERS_ENV,
  resolveNodeParallelism,
} from './index.ts';

describe('testkit/node-parallelism (#5389)', () => {
  it('uses desktop and CI defaults clamped to [1, availableCpus]', () => {
    expect(DEFAULT_NODE_MAX_WORKERS).toBe(3);
    expect(CI_NODE_MAX_WORKERS).toBe(2);
    expect(NODE_WORKERS_ENV).toBe('ARCWARD_NODE_WORKERS');

    expect(resolveNodeParallelism({ env: {}, availableCpus: 14 })).toEqual({
      maxWorkers: 3,
      reason: 'default',
    });
    expect(resolveNodeParallelism({ env: { CI: 'true' }, availableCpus: 14 })).toEqual({
      maxWorkers: 2,
      reason: 'ci',
    });
    expect(resolveNodeParallelism({ env: { CI: '0' }, availableCpus: 14 })).toEqual({
      maxWorkers: 3,
      reason: 'default',
    });
    expect(resolveNodeParallelism({ env: {}, availableCpus: 2 })).toEqual({
      maxWorkers: 2,
      reason: 'default',
    });
    expect(resolveNodeParallelism({ env: { CI: '1' }, availableCpus: 1 })).toEqual({
      maxWorkers: 1,
      reason: 'ci',
    });
  });

  it('honors ARCWARD_NODE_WORKERS override, optional cap, and ignores invalid or inherited values', () => {
    expect(
      resolveNodeParallelism({
        env: { [NODE_WORKERS_ENV]: '5', CI: 'true' },
        availableCpus: 14,
      }),
    ).toEqual({ maxWorkers: 5, reason: 'env:ARCWARD_NODE_WORKERS' });

    expect(
      resolveNodeParallelism({
        env: { [NODE_WORKERS_ENV]: '6' },
        cap: 2,
        availableCpus: 14,
      }),
    ).toEqual({ maxWorkers: 2, reason: 'env:ARCWARD_NODE_WORKERS' });

    expect(
      resolveNodeParallelism({
        env: { [NODE_WORKERS_ENV]: '1' },
        cap: 2,
        availableCpus: 14,
      }),
    ).toEqual({ maxWorkers: 1, reason: 'env:ARCWARD_NODE_WORKERS' });

    expect(
      resolveNodeParallelism({
        env: {},
        cap: 2,
        availableCpus: 14,
      }),
    ).toEqual({ maxWorkers: 2, reason: 'default' });

    expect(
      resolveNodeParallelism({
        env: { [NODE_WORKERS_ENV]: '0', CI: 'true' },
        availableCpus: 8,
      }),
    ).toEqual({ maxWorkers: 2, reason: 'ci' });

    expect(
      resolveNodeParallelism({
        env: { [NODE_WORKERS_ENV]: 'invalid' },
        availableCpus: 8,
      }),
    ).toEqual({ maxWorkers: 3, reason: 'default' });

    expect(
      resolveNodeParallelism({
        env: Object.create({ [NODE_WORKERS_ENV]: '8', CI: 'true' }) as Record<
          string,
          string | undefined
        >,
        availableCpus: 8,
      }),
    ).toEqual({ maxWorkers: 3, reason: 'default' });
  });
});
