import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import firstLightFlag, { FIRST_LIGHT_FLAG } from './first-light.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('?flags=first-light (docs/design/31-onboarding.md)', () => {
  it('registers uniquely in allFlags() and is on by default as a page-only flag, with no-first-light as the way back', () => {
    expect(FIRST_LIGHT_FLAG).toBe('first-light');
    expect(firstLightFlag.name).toBe(FIRST_LIGHT_FLAG);
    expect(firstLightFlag.task).toBe('first-light');
    expect(firstLightFlag.configure).toBeUndefined();

    const registered = allFlags();
    const matches = registered.filter((f) => f.name === FIRST_LIGHT_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.turnsOn).toMatch(/arrival|dawn|eclipse/i);

    // On by default since 2026-12-11 (decision 2026-12-11-flags-on-as-much-as-possible).
    // Page-only, so it is `defaultEnabled` and never sent to the workers.
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(FIRST_LIGHT_FLAG);
    expect(firstLightFlag.defaultEnabled).toBe(true);
    const resolvedDefaults = resolveSkeletonDefaultFlags(new Set());
    expect(resolvedDefaults).not.toContain(FIRST_LIGHT_FLAG);
    expect(flagsOn(resolvedDefaults, registered).some((f) => f.name === FIRST_LIGHT_FLAG)).toBe(
      true,
    );
    expect(
      flagsOn(['no-first-light', ...resolvedDefaults], registered).some(
        (f) => f.name === FIRST_LIGHT_FLAG,
      ),
    ).toBe(false);
  });

  it('is a no-op when app.spec is missing and handles immediate or deferred teardown cleanly', async () => {
    expect(firstLightFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();

    const app = {
      spec: ringSpecFromName('amber-reach').spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [FIRST_LIGHT_FLAG] },
      flags: [FIRST_LIGHT_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const immediateStop = firstLightFlag.apply?.(app);
    expect(typeof immediateStop).toBe('function');
    immediateStop?.();

    const settledStop = firstLightFlag.apply?.(app);
    expect(typeof settledStop).toBe('function');
    await import('../first-light/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    settledStop?.();
    settledStop?.();
  });
});
