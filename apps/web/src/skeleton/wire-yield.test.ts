import { afterEach, describe, expect, it, vi } from 'vitest';

const appStopMock = vi.fn();

vi.mock('../app.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../app.ts')>();
  return {
    ...actual,
    startApp: () => ({
      started: Promise.resolve(true),
      stop: appStopMock,
      on: () => () => {},
      flags: [],
      address: { raw: '0-amber-hollow-a', flags: [] },
    }),
  };
});

import type { FeatureFlag } from './flag-helpers.ts';
import { startSkeleton } from './wire.ts';

describe('wire.ts Worker.onmessage LoAF yield (#6460)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    appStopMock.mockReset();
  });

  it('yields via yieldToMain before running applyFlagsStaggered after app.started settles', async () => {
    let releaseYield!: () => void;
    const yieldMock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseYield = resolve;
        }),
    );
    vi.stubGlobal('scheduler', { yield: yieldMock });

    let applyCalls = 0;
    const testFlag: FeatureFlag = {
      name: 'test-immediate-flag',
      task: 'test',
      turnsOn: 'test',
      apply() {
        applyCalls += 1;
        return () => {};
      },
    };

    const sk = startSkeleton(
      {
        canvas: {} as HTMLCanvasElement,
        hud: false,
        location: { search: '?flags=test-immediate-flag' } as Location,
      },
      [testFlag],
    );

    // Flushing app.started microtasks must hit yieldToMain() before applying any immediate flags.
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(yieldMock).toHaveBeenCalledTimes(1);
    expect(applyCalls).toBe(0);

    releaseYield();
    await expect(sk.applied).resolves.toBe(true);
    expect(applyCalls).toBe(1);
    sk.stop();
  });

  it('skips applyFlagsStaggered cleanly if skeleton stops before yieldToMain resumes', async () => {
    let releaseYield!: () => void;
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          releaseYield = resolve;
        }),
    });

    let applyCalls = 0;
    const testFlag: FeatureFlag = {
      name: 'test-canceled-flag',
      task: 'test',
      turnsOn: 'test',
      apply() {
        applyCalls += 1;
        return () => {};
      },
    };

    const sk = startSkeleton(
      {
        canvas: {} as HTMLCanvasElement,
        hud: false,
        location: { search: '?flags=test-canceled-flag' } as Location,
      },
      [testFlag],
    );

    for (let i = 0; i < 4; i++) await Promise.resolve();
    sk.stop();
    releaseYield();

    await expect(sk.applied).resolves.toBe(false);
    expect(applyCalls).toBe(0);
    expect(appStopMock).toHaveBeenCalledTimes(1);
  });
});
