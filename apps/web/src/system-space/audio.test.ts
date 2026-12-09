import {
  AUDIO_SYSTEM_SPACE_CUE_EVENT,
  emptySystemSpaceAudioParams,
  type SystemSpaceAudioController,
  type SystemSpaceAudioEventKind,
  type SystemSpaceAudioParams,
  type SystemSpaceCueEvent,
  systemSpaceParamsFromSnapshot,
} from '@arcward/audio';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { createSystemSpaceAudioBridge } from './audio.ts';

function fakeEventsTarget() {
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
    asDoc: target as unknown as Document,
    asWin: target as unknown as Window,
    dispatched,
  };
}

describe('web-system-space-audio bridge (#1646)', () => {
  it('stays dormant on the ring surface, unlocks on gesture, and drives launch/vacuum/reentry/jump/dock + a11y', () => {
    const { spec } = ringSpecFromName('salt-reef', { ringClass: 'small', radiusM: 5_000_000 });
    const { spec: nextSpec } = ringSpecFromName('pale-span', { ringClass: 'great' });
    const docEv = fakeEventsTarget();
    const winEv = fakeEventsTarget();

    const params: SystemSpaceAudioParams = emptySystemSpaceAudioParams();
    const events: Array<{ kind: SystemSpaceAudioEventKind; pan?: number; intensity?: number }> = [];
    const seeds: unknown[] = [];
    const volumes: number[] = [];
    let createCalls = 0;
    let disposed = false;
    let unlocked = false;
    let onCueCb: ((cue: SystemSpaceCueEvent) => void) | undefined;

    const fakeCtrl: SystemSpaceAudioController = {
      ready: Promise.resolve(),
      get disposed() {
        return disposed;
      },
      get unlocked() {
        return unlocked;
      },
      underruns: 0,
      unlock() {
        unlocked = true;
      },
      setSeed(seed) {
        seeds.push(seed);
      },
      update(patch) {
        Object.assign(params, patch);
        return {
          activeVoices: params.active ? 1 : 0,
          cabinMix: params.cabinPressurized ? params.cabinLevel : 0,
          launchMix: params.launchDrive,
          plasmaMix: params.returnPlasma,
          launchHz: 54 + params.launchSpeedFactor * 136,
        };
      },
      updateSnapshot(input) {
        systemSpaceParamsFromSnapshot(input, params);
        return this.update(params);
      },
      triggerEvent(kind, pan, intensity) {
        events.push({ kind, pan, intensity });
        onCueCb?.({
          kind: kind === 'gate-jump' ? 'gate-jump' : kind === 'dock-seal' ? 'dock-seal' : kind,
          label: `cue:${kind}`,
          direction: 'center',
          pan: pan ?? 0,
          intensity: intensity ?? 1,
          tsMs: 123,
        });
      },
      setVolume(v) {
        volumes.push(v);
      },
      stats: async () => null,
      dispose() {
        disposed = true;
      },
    };

    const bridge = createSystemSpaceAudioBridge({
      spec,
      doc: docEv.asDoc,
      win: winEv.asWin,
      storage: {
        getItem: () => JSON.stringify({ monoAudio: false, effectsGain: 0.5 }),
      } as unknown as Storage,
      enableAudio: true,
      createAudioController(opts) {
        createCalls++;
        onCueCb = opts.onCue;
        return fakeCtrl;
      },
    });

    // Stays completely unallocated while exploring on the ring surface.
    const idleFrame = bridge.sync({ mode: 'on-ring', phaseProgress: 0, spec });
    expect(idleFrame.activeVoices).toBe(0);
    expect(createCalls).toBe(0);

    // User gesture unlocks Web Audio cleanly.
    winEv.asWin.dispatchEvent({ type: 'pointerdown' } as unknown as Event);
    expect(createCalls).toBe(1);
    expect(unlocked).toBe(true);

    // Launch triggers magnetic rail thrust + pressurized cabin + WCAG caption forward.
    bridge.triggerLaunch(0, 1);
    const launchFrame = bridge.sync({ mode: 'rim-launch', phaseProgress: 0.5, spec });
    expect(launchFrame.activeVoices).toBe(1);
    expect(launchFrame.cabinMix).toBeGreaterThan(0);
    expect(launchFrame.launchMix).toBeGreaterThan(0.5);
    expect(docEv.dispatched.some((e) => e.type === AUDIO_SYSTEM_SPACE_CUE_EVENT)).toBe(true);
    expect(docEv.dispatched.some((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)).toBe(true);

    // Whole-ring reveal switches exterior density & cabin to 0 (vacuum silence).
    const orbitalFrame = bridge.sync({ mode: 'whole-ring-reveal', phaseProgress: 1, spec });
    expect(orbitalFrame.cabinMix).toBe(0);
    expect(params.airDensity).toBe(0);

    // Return reentry triggers atmospheric plasma onset once per flight.
    bridge.sync({ mode: 'system-space', phaseProgress: 0.1, spec });
    const reentryFrame = bridge.sync({ mode: 'system-space', phaseProgress: 0.55, spec });
    expect(reentryFrame.plasmaMix).toBeGreaterThan(0);
    expect(events.filter((e) => e.kind === 'plasma-entry')).toHaveLength(1);

    // Live a11y slider updates sync monoAudio & effectsGain cleanly.
    docEv.asDoc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: true, effectsGain: 0.25 },
      }),
    );
    expect(volumes.at(-1)).toBeCloseTo(0.18, 4);
    expect(params.mono).toBe(true);

    // Dock seal & Builders' Gate jump + ring swap update seed & dispose cleanly.
    bridge.triggerDockSeal();
    bridge.triggerGateJump('gate');
    bridge.onRingSwap(nextSpec);
    expect(seeds).toContain(nextSpec.seed);
    expect(events.map((e) => e.kind)).toEqual([
      'rim-launch',
      'plasma-entry',
      'dock-seal',
      'gate-jump',
    ]);

    bridge.stop();
    expect(disposed).toBe(true);
    expect(vi.fn()).toBeTypeOf('function');
  });

  it('isolates throwing factory, nullish sync/onRingSwap, non-finite pan/intensity, and throwing stop() listeners', () => {
    const { spec } = ringSpecFromName('salt-reef', { ringClass: 'small', radiusM: 5_000_000 });
    const docEv = fakeEventsTarget();
    let failFactory = true;
    let disposed = false;
    const triggerCalls: Array<{
      kind: string;
      pan: number | undefined;
      intensity: number | undefined;
    }> = [];

    const bridge = createSystemSpaceAudioBridge({
      spec,
      doc: docEv.asDoc,
      win: {
        addEventListener() {},
        removeEventListener() {
          throw new Error('removeEventListener threw');
        },
      } as unknown as Window,
      storage: null,
      enableAudio: true,
      createAudioController() {
        if (failFactory) {
          failFactory = false;
          throw new Error('AudioWorklet init failed');
        }
        return {
          ready: Promise.resolve(),
          disposed: false,
          unlocked: true,
          underruns: 0,
          unlock() {},
          setSeed() {},
          update: () => ({
            activeVoices: 1,
            cabinMix: 0.5,
            launchMix: 0.5,
            plasmaMix: 0,
            launchHz: 80,
          }),
          updateSnapshot: () => ({
            activeVoices: 1,
            cabinMix: 0.5,
            launchMix: 0.5,
            plasmaMix: 0,
            launchHz: 80,
          }),
          triggerEvent(kind, pan, intensity) {
            triggerCalls.push({ kind, pan, intensity });
          },
          setVolume() {},
          stats: async () => null,
          dispose() {
            disposed = true;
          },
        };
      },
    });

    // Nullish sync input returns zero frame without crashing.
    expect(bridge.sync(null as unknown as Parameters<typeof bridge.sync>[0]).activeVoices).toBe(0);
    // First factory call throws -> caught cleanly, returns zero frame.
    expect(bridge.sync({ mode: 'rim-launch', phaseProgress: 0.5, spec }).activeVoices).toBe(0);
    // Next call recovers and sanitizes NaN pan/intensity.
    expect(
      bridge.sync({ mode: 'rim-launch', phaseProgress: 0.5, dockPan: Number.NaN, spec })
        .activeVoices,
    ).toBe(1);
    bridge.triggerLaunch(Number.NaN, Number.POSITIVE_INFINITY);
    expect(triggerCalls[0]).toEqual({ kind: 'rim-launch', pan: 0, intensity: 1 });
    // Nullish onRingSwap does not throw.
    expect(() => bridge.onRingSwap(null as unknown as typeof spec)).not.toThrow();
    // Throwing win.removeEventListener still disposes controller.
    expect(() => bridge.stop()).not.toThrow();
    expect(disposed).toBe(true);
  });
});
