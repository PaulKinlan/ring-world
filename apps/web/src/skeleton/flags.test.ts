import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags, applyFlagsStaggered, type FeatureFlag, flagsOn } from './flags.ts';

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

  it('sanitizes NaN/fractional sliceSize & maxSyncOptIn, guards nullish inputs & rejecting yieldFrame', async () => {
    const appliedNan: string[] = [];
    const flags: FeatureFlag[] = ['o1', 'o2', 'o3', 'o4', 'o5'].map((name) => ({
      name,
      task: 't',
      turnsOn: name,
      apply: () => {
        appliedNan.push(name);
        return undefined;
      },
    }));

    // NaN / fractional sliceSize & NaN maxSyncOptIn previously skipped deferred flags or indexed deferred[1.5] -> TypeError.
    expect(
      await applyFlagsStaggered(flags, fakeApp(), {
        sliceSize: Number.NaN,
        maxSyncOptIn: Number.NaN,
        yieldFrame: async () => {},
      }),
    ).toBe(true);
    expect(appliedNan).toEqual(['o1', 'o2', 'o3', 'o4', 'o5']);

    const appliedFrac: string[] = [];
    const fracFlags: FeatureFlag[] = ['f1', 'f2', 'f3', 'f4'].map((name) => ({
      name,
      task: 't',
      turnsOn: name,
      apply: () => {
        appliedFrac.push(name);
        return undefined;
      },
    }));
    expect(
      await applyFlagsStaggered(fracFlags, fakeApp(), {
        sliceSize: 1.9,
        maxSyncOptIn: 0,
        yieldFrame: async () => {
          throw new Error('yield failed');
        },
      }),
    ).toBe(true);
    expect(appliedFrac).toEqual(['f1', 'f2', 'f3', 'f4']);

    // Nullish flags / opts / names degrade cleanly.
    expect(
      applyFlagsStaggered(
        null as unknown as FeatureFlag[],
        fakeApp(),
        null as unknown as Parameters<typeof applyFlagsStaggered>[2],
      ),
    ).toBe(true);
    expect(flagsOn(null as unknown as string[], flags)).toEqual([]);
    expect(flagsOn(['o1'], null as unknown as FeatureFlag[])).toEqual([]);
    expect(allFlags(null as unknown as Record<string, FeatureFlag | undefined>)).toEqual([]);
  });

  it('activates defaultEnabled flags automatically and honors no-<name> and -<name> opt-outs (#10443)', () => {
    const flags: FeatureFlag[] = [
      { name: 'core-audio', task: 't', turnsOn: 'c', defaultEnabled: true },
      { name: 'core-other', task: 't', turnsOn: 'o', defaultEnabled: true },
      { name: 'opt-in', task: 't', turnsOn: 'opt' },
    ];

    expect(flagsOn([], flags).map((f) => f.name)).toEqual(['core-audio', 'core-other']);
    expect(flagsOn(['opt-in'], flags).map((f) => f.name)).toEqual([
      'core-audio',
      'core-other',
      'opt-in',
    ]);
    expect(flagsOn(['no-core-audio'], flags).map((f) => f.name)).toEqual(['core-other']);
    expect(flagsOn(['-core-other'], flags).map((f) => f.name)).toEqual(['core-audio']);
    expect(flagsOn(['core-audio', 'no-core-audio'], flags).map((f) => f.name)).toEqual([
      'core-other',
    ]);
  });

  it('rejects missing/non-string flag names in allFlags, isolates throwing onError/isStopped, and survives throwing rAF in yieldAnimationFrame', async () => {
    // Regression: NAME.test(undefined) coerced to "undefined" and falsely passed regex validation!
    expect(() =>
      allFlags({
        './bad.ts': { name: undefined as unknown as string, task: 't', turnsOn: 'x' },
      }),
    ).toThrow(TypeError);
    expect(allFlags([] as unknown as Record<string, FeatureFlag | undefined>)).toEqual([]);

    const ran: string[] = [];
    const flags: FeatureFlag[] = [
      {
        name: 'f-throw',
        task: 't',
        turnsOn: 'a',
        apply() {
          throw new Error('apply boom');
        },
      },
      {
        name: 'f-ok',
        task: 't',
        turnsOn: 'b',
        apply() {
          ran.push('f-ok');
          return undefined;
        },
      },
    ];
    expect(
      applyFlagsStaggered(flags, fakeApp(), {
        isStopped: () => {
          throw new Error('isStopped boom');
        },
        onError: () => {
          throw new Error('onError boom');
        },
      }),
    ).toBe(true);
    expect(ran).toEqual(['f-ok']);

    const { yieldAnimationFrame } = await import('./frame-yield.ts');
    const savedRaf = globalThis.requestAnimationFrame;
    try {
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => {
        throw new Error('detached frame');
      };
      await expect(yieldAnimationFrame()).resolves.toBeUndefined();
    } finally {
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = savedRaf;
    }
  });

  it('staggers overflow non-core immediate flags when immediateNames exceeds LARGE_IMMEDIATE_BATCH_THRESHOLD (#5078)', async () => {
    const applied: string[] = [];
    let yields = 0;
    const names = [
      'ui-onboarding-and-privacy',
      'mobile-quality-tier',
      'extra-1',
      'extra-2',
      'extra-3',
      'extra-4',
      'extra-5',
      'extra-6',
    ];
    const flags: FeatureFlag[] = names.map((name) => ({
      name,
      task: 't',
      turnsOn: name,
      apply() {
        applied.push(name);
        return undefined;
      },
    }));

    const promise = applyFlagsStaggered(flags, fakeApp(), {
      immediateNames: new Set(names),
      sliceSize: 2,
      yieldFrame: async () => {
        yields += 1;
      },
    });

    // Core immediate flags (2) + up to MAX_NON_CORE_IMMEDIATE (4) run synchronously;
    // overflow immediate flags ('extra-5', 'extra-6') stagger across yielded frames.
    expect(applied).toEqual([
      'ui-onboarding-and-privacy',
      'mobile-quality-tier',
      'extra-1',
      'extra-2',
      'extra-3',
      'extra-4',
    ]);
    expect(yields).toBe(1);

    expect(await promise).toBe(true);
    expect(applied).toEqual(names);
    expect(yields).toBe(1);
  });

  it('runs CORE_IMMEDIATE_FLAGS ahead of alphabetically earlier non-core immediate flags (#5620)', async () => {
    const applied: string[] = [];
    // Alphabetical order (matching `allFlags()`): non-core `app-*` and `audio-*` precede `ui-*`.
    const names = [
      'app-atlas-store',
      'app-sector-link-landing',
      'audio-ambience',
      'audio-director',
      'audio-soundscape',
      'mobile-quality-tier',
      'mobile-shell',
      'ui-onboarding-and-privacy',
    ];
    const flags: FeatureFlag[] = names.map((name) => ({
      name,
      task: 't',
      turnsOn: name,
      apply() {
        applied.push(name);
        return undefined;
      },
    }));

    const promise = applyFlagsStaggered(flags, fakeApp(), {
      immediateNames: new Set(names),
      sliceSize: 1,
      yieldFrame: async () => {},
    });

    // Core immediate flags run first on tick 0, followed by up to 4 non-core immediate flags.
    expect(applied).toEqual([
      'mobile-quality-tier',
      'mobile-shell',
      'ui-onboarding-and-privacy',
      'app-atlas-store',
      'app-sector-link-landing',
      'audio-ambience',
      'audio-director',
    ]);
    expect(await promise).toBe(true);
    expect(applied).toContain('audio-soundscape');
  });

  it('time-slices immediate flag.apply() hooks across yieldFrame once sliceBudgetMs is reached', async () => {
    let now = 100;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const events: string[] = [];
      let yields = 0;
      const flags: FeatureFlag[] = ['f1', 'f2', 'f3', 'f4'].map((name) => ({
        name,
        task: 't',
        turnsOn: name,
        apply() {
          events.push(`apply:${name}`);
          // f1 and f3 exceed the 10 ms slice budget; f2 and f4 stay inside their slice.
          if (name === 'f1' || name === 'f3') now += 12;
          else now += 2;
          return undefined;
        },
      }));

      const promise = applyFlagsStaggered(flags, fakeApp(), {
        immediateNames: new Set(['f1', 'f2', 'f3', 'f4']),
        sliceBudgetMs: 10,
        yieldFrame: () =>
          new Promise<void>((resolve) => {
            queueMicrotask(() => {
              yields += 1;
              events.push(`yield:${yields}`);
              resolve();
            });
          }),
      });

      expect(events).toEqual(['apply:f1']);
      expect(await promise).toBe(true);
      expect(yields).toBe(2);
      expect(events).toEqual([
        'apply:f1',
        'yield:1',
        'apply:f2',
        'apply:f3',
        'yield:2',
        'apply:f4',
      ]);
    } finally {
      perfSpy.mockRestore();
    }
  });
});
