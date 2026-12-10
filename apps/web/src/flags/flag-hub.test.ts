// Tests for lazy `?flags=flag-hub` registration (docs/tasks/web-flag-hub-flag.md, #1413).
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flagHubFlag, { FLAG_HUB_FLAG } from './flag-hub.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-reach').spec): App {
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [FLAG_HUB_FLAG] },
    flags: [FLAG_HUB_FLAG],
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

describe('flags/flag-hub (#1413)', () => {
  it('registers canonical flag-hub metadata', () => {
    expect(FLAG_HUB_FLAG).toBe('flag-hub');
    expect(flagHubFlag.name).toBe('flag-hub');
    expect(flagHubFlag.task).toBe('web-flag-hub-flag');
    expect(flagHubFlag.turnsOn).toMatch(/flag/i);
  });

  it('lazy-loads boot controller even before ring spec resolves and stops cleanly on teardown', async () => {
    const cleanupNoSpec = flagHubFlag.apply?.({
      spec: undefined,
      address: { ring: 'amber-reach', overrides: {}, flags: [FLAG_HUB_FLAG] },
      flags: [FLAG_HUB_FLAG],
    } as unknown as App);
    expect(typeof cleanupNoSpec).toBe('function');
    cleanupNoSpec?.();

    const cleanup = flagHubFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../flag-hub/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });
});
