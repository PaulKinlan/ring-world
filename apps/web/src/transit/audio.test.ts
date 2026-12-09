import { ringSpecFromName } from '@arcward/ringspec';
import type { TransitStation } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import {
  computeTransitAirDensity,
  createTransitAudioBridge,
  type StartTransitAudioOptions,
  TRANSIT_AUDIO_CUE_EVENT,
  type TransitAudioCueKind,
  type TransitAudioHandle,
  type TransitSnapshotAudioInput,
  type TransitStationAudioKind,
  toAudioStationKind,
} from './audio.ts';

function fakeEventTarget() {
  const listeners = new Map<string, Set<EventListener>>();
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const target = {
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      dispatched.push({ type: ev.type, detail: (ev as CustomEvent).detail });
      for (const fn of listeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };
  return {
    target: target as unknown as Document & Window,
    dispatched,
    listeners,
  };
}

function fakeStation(kind: TransitStation['kind']): TransitStation {
  return {
    id: `st-${kind}`,
    kind,
    nameSeed: 1,
    surfacePos: { ts0: 0, s: 100, u: 0, h: 12 },
    vaultPos: { ts0: 0, s: 100, u: 0, h: -18 },
    accessibleFromSurface: kind !== 'buried-undercroft',
    lineIds: [0],
  };
}

describe('transit audio bridge & WCAG directional captions (#1664)', () => {
  it('maps worldgen station kinds and enforces vacuum zero airDensity at rim orbital heights', () => {
    expect(toAudioStationKind('surface-hub')).toBe('surface-halt');
    expect(toAudioStationKind('buried-undercroft')).toBe('undercroft-vault');
    expect(toAudioStationKind('rim-terminal')).toBe('rim-wall-terminal');
    expect(toAudioStationKind(undefined)).toBeUndefined();

    const spec = ringSpecFromName('amber-arc').spec;
    expect(computeTransitAirDensity(spec, 10)).toBeGreaterThan(0.5);
    expect(computeTransitAirDensity(spec, 500_000)).toBeLessThanOrEqual(0.005);

    const vacuumSpec = {
      ...spec,
      atmosphere: { ...spec.atmosphere, density: 0 },
    };
    expect(computeTransitAirDensity(vacuumSpec, 0)).toBe(0);
  });

  it('stays unallocated until first gesture, syncs tunnel/express/captions/a11y, and closes cleanly', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const docEv = fakeEventTarget();
    const winEv = fakeEventTarget();

    let closed = false;
    let resumed = 0;
    let ctxState: AudioContextState = 'suspended';
    const ctx = {
      get state() {
        return ctxState;
      },
      resume: vi.fn(async () => {
        resumed += 1;
        ctxState = 'running';
      }),
      close: vi.fn(async () => {
        closed = true;
        ctxState = 'closed';
      }),
    } as unknown as BaseAudioContext;

    const snapshots: TransitSnapshotAudioInput[] = [];
    const volumes: number[] = [];
    const cues: Array<{ kind: TransitAudioCueKind; stationKind?: TransitStationAudioKind }> = [];
    let activeFlag = false;
    let capturedOnCue: StartTransitAudioOptions['onCue'];

    const createAudioHandle = vi.fn(
      (_c: BaseAudioContext, opts: StartTransitAudioOptions): TransitAudioHandle => {
        activeFlag = Boolean(opts.active);
        capturedOnCue = opts.onCue;
        return {
          ready: Promise.resolve(),
          output: null,
          underruns: null,
          get active() {
            return activeFlag;
          },
          setActive(a) {
            activeFlag = a;
          },
          setVolume(v) {
            volumes.push(v);
          },
          setParams() {},
          stats: async () => ({ blocks: 0, activeTriggers: 0, totalTriggers: 0, underruns: null }),
          applySnapshot(s) {
            snapshots.push({
              enabled: s.enabled,
              airDensity: s.airDensity,
              mono: s.mono,
              nearestStation: s.nearestStation ? { kind: s.nearestStation.kind } : null,
              ride: s.ride ? { ...s.ride } : null,
            });
          },
          triggerCue(kind, pan = 0, intensity = 0.85, stationKind) {
            cues.push({ kind, stationKind });
            capturedOnCue?.({
              kind,
              pan,
              intensity,
              direction: pan <= -0.2 ? 'left' : pan >= 0.2 ? 'right' : 'center',
              stationKind,
              caption: `${kind}:${stationKind ?? 'none'}`,
            });
          },
          stop: vi.fn(),
        };
      },
    );

    const bridge = createTransitAudioBridge({
      spec,
      doc: docEv.target,
      win: winEv.target,
      storage: null,
      nowMs: () => 42_000,
      enableAudio: true,
      createAudioContext: () => ctx,
      createAudioHandle,
    });

    // Zero AudioContext / AudioWorklet handle allocated prior to user gesture.
    bridge.onStationDiscovered(fakeStation('surface-hub'));
    expect(createAudioHandle).not.toHaveBeenCalled();
    expect(bridge.unlocked()).toBe(false);

    // User pointerdown gesture unlocks AudioContext while leaving transit AudioWorklet dormant (`active: false`).
    winEv.target.dispatchEvent(new Event('pointerdown'));
    expect(bridge.unlocked()).toBe(true);
    expect(resumed).toBe(1);
    expect(createAudioHandle).toHaveBeenCalledTimes(1);
    expect(activeFlag).toBe(false);

    // Departure triggers station chime + Rim Express shimmer + directional WCAG captions.
    const rimStation = fakeStation('rim-terminal');
    const vaultStation = fakeStation('buried-undercroft');
    bridge.onDeparture(rimStation, 'spinward', true, spec);
    expect(cues.map((c) => c.kind)).toEqual(['departure-chime', 'rim-express']);
    expect(cues[0]?.stationKind).toBe('rim-wall-terminal');
    expect(docEv.dispatched.some((e) => e.type === TRANSIT_AUDIO_CUE_EVENT)).toBe(true);
    const captionEv = docEv.dispatched.find((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT);
    expect(captionEv?.detail).toMatchObject({
      kind: 'departure-chime',
      direction: 'right',
      tsMs: 42_000,
    });

    // Live crossing triggers tunnel-entry chime strictly ONCE when dropping underground.
    bridge.syncRide({
      spec,
      altitudeM: -10,
      visualSpeedMps: 1200,
      physicalSpeedMps: 1200,
      direction: 'antispin',
      isRimExpress: false,
      nearestStation: vaultStation,
    });
    bridge.syncRide({
      spec,
      altitudeM: -14,
      visualSpeedMps: 1200,
      physicalSpeedMps: 1200,
      direction: 'antispin',
      isRimExpress: false,
      nearestStation: vaultStation,
    });
    expect(cues.filter((c) => c.kind === 'tunnel-entry')).toHaveLength(1);
    expect(snapshots.at(-1)).toMatchObject({
      enabled: true,
      nearestStation: { kind: 'undercroft-vault' },
      ride: { phase: 'riding', direction: 'anti-spinward' },
    });

    // Live a11y changes propagate monoAudio + effectsGain immediately.
    docEv.target.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: true, ambienceGain: 1, effectsGain: 0.5, uiGain: 1 },
      }),
    );
    expect(volumes.at(-1)).toBeCloseTo(0.275, 4);
    expect(snapshots.at(-1)?.mono).toBe(true);

    // Arrival dispatches arrival-chime and silences riding bed cleanly; stop closes context.
    bridge.onArrival(vaultStation, 'antispin', spec);
    expect(cues.at(-1)).toEqual({ kind: 'arrival-chime', stationKind: 'undercroft-vault' });
    expect(snapshots.at(-1)?.enabled).toBe(false);

    bridge.stop();
    expect(closed).toBe(true);
    expect(bridge.hasHandle()).toBe(false);

    // Post-stop calls are silent no-ops and never re-allocate AudioContext or handles.
    const eventsAfterStop = docEv.dispatched.length;
    bridge.onDeparture(rimStation, 'spinward', true, spec);
    bridge.syncRide({
      spec,
      altitudeM: -10,
      visualSpeedMps: Number.NaN,
      physicalSpeedMps: Number.NaN,
      direction: 'spinward',
      isRimExpress: false,
    });
    bridge.onArrival(vaultStation, 'spinward', spec);
    bridge.onAbort({ ts0: 0, s: 0, u: 0, h: 0 }, spec);
    bridge.onStationDiscovered(rimStation);
    bridge.onRingSwap(spec);
    expect(bridge.hasHandle()).toBe(false);
    expect(docEv.dispatched.length).toBe(eventsAfterStop);

    // Throwing createAudioHandle isolates AudioWorklet failure cleanly.
    const brokenBridge = createTransitAudioBridge({
      spec,
      doc: docEv.target,
      win: winEv.target,
      enableAudio: true,
      createAudioContext: () =>
        ({
          state: 'running',
          resume: async () => {},
          close: async () => {},
        }) as unknown as BaseAudioContext,
      createAudioHandle: () => {
        throw new Error('worklet init boom');
      },
    });
    expect(() => brokenBridge.unlock()).not.toThrow();
    expect(brokenBridge.hasHandle()).toBe(false);
    brokenBridge.stop();
  });
});
