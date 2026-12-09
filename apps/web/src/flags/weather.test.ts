import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import weatherFlag, { WEATHER_FLAG } from './weather.ts';

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [WEATHER_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/weather (#1369)', () => {
  it('registers the canonical weather feature flag metadata', () => {
    expect(weatherFlag.name).toBe('weather');
    expect(weatherFlag.task).toBe('worldgen-weather');
    expect(weatherFlag.turnsOn).toMatch(/weather/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = weatherFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly on immediate or deferred teardown', async () => {
    const cleanupImmediate = weatherFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    cleanupImmediate?.();

    const cleanup = weatherFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await new Promise((r) => setTimeout(r, 40));
    cleanup?.();
    cleanup?.();
  });
});
