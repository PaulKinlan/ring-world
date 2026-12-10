import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import transitFlag, { TRANSIT_FLAG } from './transit.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [TRANSIT_FLAG],
    exitPointerLock: () => {},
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

describe('flags/transit (#1355)', () => {
  it('registers canonical metadata matching web-transit-flag', () => {
    expect(transitFlag.name).toBe('transit');
    expect(transitFlag.task).toBe('web-transit-flag');
    expect(transitFlag.turnsOn).toMatch(/transit/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = transitFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly on immediate or async teardown', async () => {
    const cleanupImmediate = transitFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    cleanupImmediate?.();

    const cleanup = transitFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../transit/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });
});
