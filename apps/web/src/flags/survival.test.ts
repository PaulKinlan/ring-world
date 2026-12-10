import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import survivalFlag, { SURVIVAL_FLAG } from './survival.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [SURVIVAL_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 12, u: 0, h: 15 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 12, u: 0, h: 15 },
      look: [0, 0],
      timeS: 100,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/survival (#1379)', () => {
  it('registers opt-in survival feature flag metadata cleanly', () => {
    expect(SURVIVAL_FLAG).toBe('survival');
    expect(survivalFlag.name).toBe('survival');
    expect(survivalFlag.task).toBe('web-survival-flag');
    expect(survivalFlag.turnsOn).toMatch(/survival/i);
  });

  it('is a strict no-op when app.spec is missing', () => {
    const cleanup = survivalFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot bridge and tears down safely even before import settles', async () => {
    const immediateCleanup = survivalFlag.apply?.(fakeApp());
    expect(typeof immediateCleanup).toBe('function');
    immediateCleanup?.();

    const cleanup = survivalFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../survival/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });
});
