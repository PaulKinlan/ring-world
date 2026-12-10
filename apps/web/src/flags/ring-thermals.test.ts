import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import ringThermalsFlag, { RING_THERMALS_FLAG } from './ring-thermals.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('flags/ring-thermals', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './ring-thermals.ts': ringThermalsFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(RING_THERMALS_FLAG);
    expect(flags[0]?.task).toBe('sim-ring-thermals');
  });

  it('returns undefined when app.spec is missing and cancels cleanly if stopped mid-load', async () => {
    const emptyStop = ringThermalsFlag.apply?.({ spec: undefined } as unknown as App);
    expect(emptyStop).toBeUndefined();

    const spec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    const stop = ringThermalsFlag.apply?.({
      spec,
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    expect(typeof stop).toBe('function');
    // Stop immediately before the dynamic import resolves — must not throw or leak a timer.
    stop?.();
    await import('../thermals/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
});
