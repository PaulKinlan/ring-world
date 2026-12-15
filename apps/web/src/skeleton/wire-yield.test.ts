import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import type { FeatureFlag } from './flag-helpers.ts';
import { type SkeletonDeps, startSkeleton } from './wire.ts';

function fakeStartApp(
  appStopMock: ReturnType<typeof vi.fn>,
): NonNullable<SkeletonDeps['startApp']> {
  return () =>
    ({
      started: Promise.resolve(true),
      firstFrame: Promise.resolve(),
      stop: appStopMock,
      on: () => () => {},
      flags: [],
      address: { raw: '0-amber-hollow-a', flags: [] },
    }) as unknown as App;
}

describe('wire.ts Worker.onmessage LoAF yield (#6460)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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

    const appStopMock = vi.fn();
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
        message: {} as HTMLElement,
        hud: false,
        location: { search: '?flags=test-immediate-flag' } as Location,
      },
      [testFlag],
      { startApp: fakeStartApp(appStopMock) },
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

    const appStopMock = vi.fn();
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
        message: {} as HTMLElement,
        hud: false,
        location: { search: '?flags=test-canceled-flag' } as Location,
      },
      [testFlag],
      { startApp: fakeStartApp(appStopMock) },
    );

    for (let i = 0; i < 4; i++) await Promise.resolve();
    sk.stop();
    releaseYield();

    await expect(sk.applied).resolves.toBe(false);
    expect(applyCalls).toBe(0);
    expect(appStopMock).toHaveBeenCalledTimes(1);
  });
});
