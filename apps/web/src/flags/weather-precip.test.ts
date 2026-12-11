import { discoverPasses } from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import weatherPrecipFlag, { WEATHER_PRECIP_FLAG } from './weather-precip.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('?flags=weather-precip (#1298, #1827)', () => {
  it('registers uniquely in allFlags(), gates WeatherPass, and stays strictly off bare `/` defaults', () => {
    expect(WEATHER_PRECIP_FLAG).toBe('weather-precip');
    expect(weatherPrecipFlag.name).toBe(WEATHER_PRECIP_FLAG);
    expect(weatherPrecipFlag.task).toBe('render-weather');
    expect(weatherPrecipFlag.configure).toBeUndefined();

    const registered = allFlags();
    const matches = registered.filter((f) => f.name === WEATHER_PRECIP_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.task).toBe('render-weather');

    // On by default since 2026-12-11 (decision 2026-12-11-flags-on-as-much-as-possible),
    // except where the page starts on low quality; `no-weather-precip` switches it off.
    expect(SKELETON_DEFAULT_FLAGS).toContain(WEATHER_PRECIP_FLAG);
    const resolvedDefaults = resolveSkeletonDefaultFlags(new Set());
    expect(resolvedDefaults).toContain(WEATHER_PRECIP_FLAG);
    expect(flagsOn(resolvedDefaults, registered).some((f) => f.name === WEATHER_PRECIP_FLAG)).toBe(
      true,
    );
    expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: true })).not.toContain(
      WEATHER_PRECIP_FLAG,
    );
    expect(resolveSkeletonDefaultFlags(new Set(['no-weather-precip']))).not.toContain(
      WEATHER_PRECIP_FLAG,
    );

    const entry = discoverPasses().find((p) => p.id === 'weather');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(WEATHER_PRECIP_FLAG);
  });

  it('lazy-loads synoptic HUD bridge in apply() and handles immediate or settled teardown cleanly', async () => {
    const app = {
      spec: ringSpecFromName('amber-reach').spec,
      flags: [WEATHER_PRECIP_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const immediateStop = weatherPrecipFlag.apply?.(app);
    expect(typeof immediateStop).toBe('function');
    immediateStop?.();

    const settledStop = weatherPrecipFlag.apply?.(app);
    expect(typeof settledStop).toBe('function');
    await import('../weather/hud.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    settledStop?.();
    settledStop?.();
  });
});
