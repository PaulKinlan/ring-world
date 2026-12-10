import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import cavesLightingFlag, { CAVES_LIGHTING_FLAG } from './caves-lighting.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [CAVES_LIGHTING_FLAG],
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

describe('flags/caves-lighting (#1421)', () => {
  it('registers canonical metadata matching web-caves-lighting-flag', () => {
    expect(cavesLightingFlag.name).toBe('caves-lighting');
    expect(cavesLightingFlag.task).toBe('web-caves-lighting-flag');
    expect(cavesLightingFlag.turnsOn).toMatch(/headlamp|skylight|caves/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = cavesLightingFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and tears down cleanly immediately or after import', async () => {
    const immediate = cavesLightingFlag.apply?.(fakeApp());
    expect(typeof immediate).toBe('function');
    immediate?.();

    const deferred = cavesLightingFlag.apply?.(fakeApp());
    expect(typeof deferred).toBe('function');
    await import('../caves-lighting/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    deferred?.();
    deferred?.();
  });
});
