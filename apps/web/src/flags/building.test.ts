// Tests for lazy `?flags=building` registration (docs/tasks/web-building-flag.md, #1382).
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import buildingFlag, { BUILDING_FLAG } from './building.ts';

function fakeApp(spec = ringSpecFromName('amber-reach').spec): App {
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [BUILDING_FLAG] },
    flags: [BUILDING_FLAG],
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

describe('flags/building (#1382)', () => {
  it('registers the canonical building feature flag metadata', () => {
    expect(BUILDING_FLAG).toBe('building');
    expect(buildingFlag.name).toBe('building');
    expect(buildingFlag.task).toBe('web-building-flag');
    expect(buildingFlag.turnsOn).toMatch(/build|shelter/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = buildingFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly before or after dynamic import resolves', async () => {
    const cleanupImmediate = buildingFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    cleanupImmediate?.();

    const cleanup = buildingFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await new Promise((r) => setTimeout(r, 40));
    cleanup?.();
    cleanup?.();
  });
});
