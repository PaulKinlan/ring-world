import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import chordDriveFlag, { CHORD_DRIVE_FLAG } from './chord-drive.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('flags/chord-drive (#331)', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './chord-drive.ts': chordDriveFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(CHORD_DRIVE_FLAG);
    expect(flags[0]?.task).toBe('sim-suborbital-chord-drive');
  });

  it('returns undefined when app.spec is missing and cancels cleanly if stopped mid-load', async () => {
    const emptyStop = chordDriveFlag.apply?.({ spec: undefined } as unknown as App);
    expect(emptyStop).toBeUndefined();

    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const stop = chordDriveFlag.apply?.({
      spec,
      sim: undefined,
      render: undefined,
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    expect(typeof stop).toBe('function');
    // Stop immediately before the dynamic import resolves — must not throw or leak timers.
    stop?.();
    await import('../chord-drive/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
});
