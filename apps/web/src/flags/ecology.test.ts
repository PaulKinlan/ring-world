import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import ecologyFlag, { ECOLOGY_FLAG } from './ecology.ts';

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [ECOLOGY_FLAG],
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

describe('flags/ecology (#1261)', () => {
  it('registers the canonical ecology feature flag metadata', () => {
    expect(ecologyFlag.name).toBe('ecology');
    expect(ecologyFlag.task).toBe('worldgen-ecology-grid');
    expect(ecologyFlag.turnsOn).toMatch(/ecology/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = ecologyFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly on teardown (even before import resolves)', async () => {
    const cleanupImmediate = ecologyFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    // Immediate teardown before dynamic import resolves must not throw or leak.
    cleanupImmediate?.();

    const cleanup = ecologyFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await new Promise((r) => setTimeout(r, 40));
    cleanup?.();
    cleanup?.();
  });
});
