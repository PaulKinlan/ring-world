import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import * as thermalsBoot from '../thermals/boot.ts';
import ringThermalsFlag, { RING_THERMALS_FLAG } from './ring-thermals.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('flags/ring-thermals', () => {
  it('registers cleanly in allFlags with expected metadata', () => {
    const flags = allFlags({ './ring-thermals.ts': ringThermalsFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(RING_THERMALS_FLAG);
    expect(flags[0]?.task).toBe('sim-ring-thermals');
  });

  it('stays deferred on ground spawn and wakes on KeyL or flight mode (#4765)', async () => {
    const emptyStop = ringThermalsFlag.apply?.({ spec: undefined } as unknown as App);
    expect(emptyStop).toBeUndefined();

    const docBus = new EventTarget();
    const winBus = new EventTarget();
    vi.stubGlobal('document', docBus);
    vi.stubGlobal('window', winBus);

    const attachSpy = vi
      .spyOn(thermalsBoot, 'attachRingThermals')
      .mockReturnValue({ stop: vi.fn() } as unknown as thermalsBoot.RingThermalsController);

    let onView: ((m: { mode?: string; pos?: { h?: number } }) => void) | undefined;
    let onRing: (() => void) | undefined;
    const spec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    const stop = ringThermalsFlag.apply?.({
      spec,
      sim: {
        on(type: string, fn: (m: { mode?: string; pos?: { h?: number } }) => void) {
          if (type === 'view') onView = fn;
          return () => {
            onView = undefined;
          };
        },
      },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: (fn: () => void) => {
        onRing = fn;
        return () => {
          onRing = undefined;
        };
      },
    } as unknown as App);
    expect(typeof stop).toBe('function');
    await vi.dynamicImportSettled();

    // Ground walk spawn — even on elevated highland terrain (h >= 25 m above datum) — stays deferred.
    onView?.({ mode: 'walk', pos: { h: 120 } });
    onView?.({ mode: 'walk', pos: { h: 121.2 } });
    await vi.dynamicImportSettled();
    expect(attachSpy).not.toHaveBeenCalled();

    // Hot-swapping to an even higher-elevation ring resets the walk baseline without waking thermals.
    onRing?.();
    onView?.({ mode: 'walk', pos: { h: 280 } });
    await vi.dynamicImportSettled();
    expect(attachSpy).not.toHaveBeenCalled();

    // Switching to flight (or climbing / KeyL) wakes attachRingThermals.
    onView?.({ mode: 'fly', pos: { h: 5 } });
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(1);

    stop?.();

    // Explicit sky-spawn URL `?alt=80` wakes attachRingThermals on first view.
    let skyOnView: ((m: { mode?: string; pos?: { h?: number } }) => void) | undefined;
    const skyStop = ringThermalsFlag.apply?.({
      spec,
      address: { ring: spec.name, alt: 80, overrides: {}, flags: [] },
      sim: {
        on(type: string, fn: (m: { mode?: string; pos?: { h?: number } }) => void) {
          if (type === 'view') skyOnView = fn;
          return () => {
            skyOnView = undefined;
          };
        },
      },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    skyOnView?.({ mode: 'walk', pos: { h: 80 } });
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(2);
    skyStop?.();

    // KeyL wakes even before movement.
    const stopKey = ringThermalsFlag.apply?.({
      spec,
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    winBus.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), { code: 'KeyL' }),
    );
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(3);
    stopKey?.();

    // Explicit `?flags=ring-thermals` attaches boot.ts immediately.
    const explicitStop = ringThermalsFlag.apply?.({
      spec,
      address: { ring: spec.name, overrides: {}, flags: [RING_THERMALS_FLAG] },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(4);
    explicitStop?.();
  });
});
