import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { applyFlagsStaggered, type FeatureFlag } from './flags.ts';

function fakeApp(): App {
  return {} as App;
}

describe('skeleton/flags staggered multi-flag apply (#1578)', () => {
  it('runs defaults and <= 2 opt-in apply() flags synchronously with zero yield delay', () => {
    const applied: string[] = [];
    const stops: string[] = [];
    let yields = 0;
    const flags: FeatureFlag[] = [
      { name: 'def-a', task: 't', turnsOn: 'a', apply: () => () => stops.push('def-a') },
      { name: 'def-b', task: 't', turnsOn: 'b', apply: () => () => stops.push('def-b') },
      { name: 'opt-1', task: 't', turnsOn: 'o1', apply: () => () => stops.push('opt-1') },
      { name: 'opt-2', task: 't', turnsOn: 'o2', apply: () => () => stops.push('opt-2') },
    ];
    for (const f of flags) {
      const orig = f.apply;
      (f as { apply: FeatureFlag['apply'] }).apply = (app) => {
        applied.push(f.name);
        return orig?.(app);
      };
    }

    const res = applyFlagsStaggered(flags, fakeApp(), {
      immediateNames: new Set(['def-a', 'def-b']),
      yieldFrame: async () => {
        yields++;
      },
    });

    expect(res).toBe(true);
    expect(yields).toBe(0);
    expect(applied).toEqual(['def-a', 'def-b', 'opt-1', 'opt-2']);
    expect(stops).toEqual([]);
  });

  it('staggers > 2 opt-in apply() flags across yielded slices while isolating errors', async () => {
    const events: string[] = [];
    const errors: string[] = [];
    const stops: string[] = [];
    const flags: FeatureFlag[] = [
      {
        name: 'def-0',
        task: 't',
        turnsOn: 'd',
        apply: () => {
          events.push('apply:def-0');
          return () => stops.push('stop:def-0');
        },
      },
      ...['opt-1', 'opt-2', 'opt-3', 'opt-4', 'opt-5'].map<FeatureFlag>((name) => ({
        name,
        task: 't',
        turnsOn: name,
        apply: () => {
          events.push(`apply:${name}`);
          if (name === 'opt-4') throw new Error('boom');
          return () => stops.push(`stop:${name}`);
        },
      })),
    ];

    let yieldCount = 0;
    const promise = applyFlagsStaggered(flags, fakeApp(), {
      immediateNames: new Set(['def-0']),
      maxSyncOptIn: 2,
      sliceSize: 1,
      onStop: (fn) => fn(),
      onError: (_e, flag) => errors.push(flag.name),
      yieldFrame: () =>
        new Promise<void>((resolve) => {
          queueMicrotask(() => {
            yieldCount++;
            events.push(`yield:${yieldCount}`);
            resolve();
          });
        }),
    });

    expect(promise).toBeInstanceOf(Promise);
    expect(events).toEqual(['apply:def-0', 'apply:opt-1', 'apply:opt-2']);
    expect(await promise).toBe(true);
    expect(yieldCount).toBe(3);
    expect(events).toEqual([
      'apply:def-0',
      'apply:opt-1',
      'apply:opt-2',
      'yield:1',
      'apply:opt-3',
      'yield:2',
      'apply:opt-4',
      'yield:3',
      'apply:opt-5',
    ]);
    expect(errors).toEqual(['opt-4']);
    expect(stops).toContain('stop:opt-5');
  });

  it('aborts pending staggered flags cleanly when stop() is requested mid-load', async () => {
    const applied: string[] = [];
    const flags: FeatureFlag[] = ['o1', 'o2', 'o3', 'o4'].map((name) => ({
      name,
      task: 't',
      turnsOn: name,
      apply: () => {
        applied.push(name);
        return undefined;
      },
    }));

    let stopped = false;
    let yieldN = 0;
    const done = await applyFlagsStaggered(flags, fakeApp(), {
      maxSyncOptIn: 2,
      isStopped: () => stopped,
      yieldFrame: async () => {
        yieldN++;
        if (yieldN === 2) stopped = true;
      },
    });

    expect(done).toBe(false);
    expect(applied).toEqual(['o1', 'o2', 'o3']);
  });
});
