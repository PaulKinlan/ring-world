import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import expeditionLoopFlag, { EXPEDITION_LOOP_FLAG } from './expedition-loop.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('?flags=expedition-loop (Lens 1 #3)', () => {
  it('registers uniquely in allFlags() and stays strictly off bare `/` defaults', () => {
    expect(EXPEDITION_LOOP_FLAG).toBe('expedition-loop');
    expect(expeditionLoopFlag.name).toBe(EXPEDITION_LOOP_FLAG);
    expect(expeditionLoopFlag.task).toBe('expedition-loop');
    expect(expeditionLoopFlag.configure).toBeUndefined();

    const registered = allFlags();
    const matches = registered.filter((f) => f.name === EXPEDITION_LOOP_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.turnsOn).toMatch(/Survey.*Lore.*Discoveries/i);

    expect(SKELETON_DEFAULT_FLAGS).not.toContain(EXPEDITION_LOOP_FLAG);
    const resolvedDefaults = resolveSkeletonDefaultFlags(new Set());
    expect(resolvedDefaults).not.toContain(EXPEDITION_LOOP_FLAG);
    expect(flagsOn(resolvedDefaults, registered).some((f) => f.name === EXPEDITION_LOOP_FLAG)).toBe(
      false,
    );
  });

  it('is a no-op when app.spec is missing and handles immediate or deferred teardown cleanly', async () => {
    expect(expeditionLoopFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();

    const app = {
      spec: ringSpecFromName('amber-reach').spec,
      flags: [EXPEDITION_LOOP_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const immediateStop = expeditionLoopFlag.apply?.(app);
    expect(typeof immediateStop).toBe('function');
    immediateStop?.();

    const settledStop = expeditionLoopFlag.apply?.(app);
    expect(typeof settledStop).toBe('function');
    await import('../expedition/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    settledStop?.();
    settledStop?.();
  });
});
