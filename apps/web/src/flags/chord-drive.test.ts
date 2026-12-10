import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import * as chordDriveBoot from '../chord-drive/boot.ts';
import { publishCraftTelemetry, registerCraftBridge } from '../craft/bridge.ts';
import { allFlags } from '../skeleton/flags.ts';
import chordDriveFlag, { CHORD_DRIVE_FLAG } from './chord-drive.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.restoreAllMocks();
});

describe('flags/chord-drive (#331)', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './chord-drive.ts': chordDriveFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(CHORD_DRIVE_FLAG);
    expect(flags[0]?.task).toBe('sim-suborbital-chord-drive');
  });

  it('defers loading chord-drive/boot until ship craft telemetry and cancels cleanly if stopped mid-load', async () => {
    const emptyStop = chordDriveFlag.apply?.({ spec: undefined } as unknown as App);
    expect(emptyStop).toBeUndefined();

    const attachSpy = vi
      .spyOn(chordDriveBoot, 'attachChordDrive')
      .mockReturnValue({ stop: vi.fn() } as unknown as chordDriveBoot.ChordDriveController);

    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const app = {
      spec,
      flags: ['craft', CHORD_DRIVE_FLAG],
      sim: { send: vi.fn(), on: () => () => {} },
      render: { send: vi.fn(), on: () => () => {} },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const cleanupBridge = registerCraftBridge(app, {
      setCraftTier() {},
      setCraftReducedMotion() {},
    });

    const stop = chordDriveFlag.apply?.(app);
    expect(typeof stop).toBe('function');
    await vi.dynamicImportSettled();

    // Walking/hovercraft tiers never pull or attach chord-drive (#4765).
    publishCraftTelemetry(app, {
      tier: 'suit',
      mounted: true,
      speedMps: 0,
      velS: 0,
      velU: 0,
      velH: 0,
      altAglM: 1,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: true,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });
    await vi.dynamicImportSettled();
    expect(attachSpy).not.toHaveBeenCalled();

    // Switching to ship wakes chord-drive cleanly.
    publishCraftTelemetry(app, {
      tier: 'ship',
      mounted: true,
      speedMps: 0,
      velS: 0,
      velU: 0,
      velH: 0,
      altAglM: 100,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(1);

    stop?.();
    cleanupBridge();
  });
});
