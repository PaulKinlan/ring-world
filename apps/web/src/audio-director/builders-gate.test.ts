import {
  type BuildersGateHandle,
  type BuildersGateSampleInput,
  computeBuildersGateTargets,
  createAudioDirector,
  emptyBuildersGateSample,
  mergeBuildersGateSample,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
  buildBuildersGateSample,
  resolveAudioDirectorBuildersGateStatus,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M6 builders-gate AudioWorklet with craft-flight-envelope, system-space & EVA vacuum honesty', async () => {
    const temperateSpec = makeSpec();
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });
    // 1. Pure sample/status mapping: on-ring surface silent, pressurized orbital cabin hush + choir,
    //    rim launch rail rise, and unmounted EVA exterior vacuum strictly silent.
    const surfaceSample = buildBuildersGateSample({
      spec: temperateSpec,
      altitudeM: 12,
      gain: AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const surfaceStatus = resolveAudioDirectorBuildersGateStatus(true, surfaceSample);
    expect(surfaceStatus.phase).toBe('on-ring');
    expect(surfaceStatus.gateChoir).toBe(0);
    expect(surfaceStatus.orbitalCabinHush).toBe(0);
    expect(surfaceStatus.railResonance).toBe(0);

    const orbitalSample = buildBuildersGateSample({
      spec: temperateSpec,
      altitudeM: 32_000,
      craftMounted: true,
      craftRegime: 'orbital-handoff',
      craftSpeedMps: 640,
      craftAirDensity: 0,
      rcsAuthority: 0.95,
      orbitalHandoffReady: true,
      gateProximity: 0.72,
      railCharge: 0.5,
      gain: AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const orbitalStatus = resolveAudioDirectorBuildersGateStatus(true, orbitalSample);
    expect(orbitalStatus.phase).toBe('orbital');
    expect(orbitalStatus.cabinPressurized).toBe(true);
    expect(orbitalStatus.exteriorVacuumSilent).toBe(false);
    expect(orbitalStatus.orbitalCabinHush).toBeGreaterThan(0.2);
    expect(orbitalStatus.gateChoir).toBeGreaterThan(0.2);

    const evaVacuumSample = buildBuildersGateSample({
      spec: airlessSpec,
      altitudeM: 40_000,
      craftMounted: false,
      cabinPressurized: false,
      craftAirDensity: 0,
      orbitalHandoffReady: true,
      gateProximity: 0.9,
      railCharge: 0.8,
      gain: AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const evaStatus = resolveAudioDirectorBuildersGateStatus(true, evaVacuumSample);
    expect(evaStatus.exteriorVacuumSilent).toBe(true);
    expect(evaStatus.gateChoir).toBe(0);
    expect(evaStatus.orbitalCabinHush).toBe(0);
    expect(evaStatus.railResonance).toBe(0);

    // 2. Live AudioDirector controller wiring: craft-flight-envelope + system-space-render doc->win dedup,
    //    harmonic surge on orbital handoff & gate approach, ring-swap reset, teardown & rejected ready.
    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => ({
        gain: { value: 1, setTargetAtTime() {} },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {},
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const harness = createFakeApp(temperateSpec);

    const gateUpdates: BuildersGateSampleInput[] = [];
    const surgeCalls: Array<{ strength: number; pan: number }> = [];
    let gateDest: AudioNode | null = null;
    let gateResets = 0;
    let gateStops = 0;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: null,
      startStorm: null,
      startBiome: null,
      startBeacons: null,
      startWater: null,
      startCylinder: null,
      startVolcanic: null,
      startGlacier: null,
      startDesert: null,
      startShelter: null,
      startBuildersGate: (_ctx, dest, opts): BuildersGateHandle => {
        gateDest = dest;
        const cur = mergeBuildersGateSample(emptyBuildersGateSample(), opts.initialSample);
        let curTargets = computeBuildersGateTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            gateUpdates.push(patch);
            mergeBuildersGateSample(cur, patch);
            curTargets = computeBuildersGateTargets(cur);
            return curTargets;
          },
          triggerHarmonicSurge(strength = 0.85, pan = 0) {
            surgeCalls.push({ strength, pan });
          },
          reset() {
            gateResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeSurges: 0,
            surgeCount: surgeCalls.length,
            choirEnv: 0,
            hushEnv: 0,
            railEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            gateStops++;
          },
        };
      },
    });

    expect(ctrl.buildersGate).toBeNull();
    expect(ctrl.getStatus().buildersGate.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.buildersGate).not.toBeNull();
    expect(gateDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().buildersGate.active).toBe(true);
    expect(ctrl.getStatus().buildersGate.phase).toBe('on-ring');

    // Bubble-deduplicated craft-flight-envelope transition into orbital handoff fires 1 harmonic surge.
    const envEv = {
      type: 'arcward:craft-flight-envelope',
      detail: {
        mounted: true,
        regime: 'orbital-handoff',
        altitudeM: 48_000,
        speedMps: 560,
        airDensity: 0,
        rcsAuthority: 0.92,
        orbitalHandoffReady: true,
      },
    } as unknown as Event;
    docTarget.dispatchEvent(envEv);
    winTarget.dispatchEvent(envEv);
    expect(ctrl.getStatus().buildersGate.phase).toBe('orbital');
    expect(ctrl.getStatus().buildersGate.cabinPressurized).toBe(true);
    expect(ctrl.getStatus().buildersGate.orbitalCabinHush).toBeGreaterThan(0.2);
    expect(surgeCalls.length).toBe(1);

    // System-space Builders' Gate approach fires gate choir + 2nd surge with pan.
    const gateEv = {
      type: 'arcward:system-space-render',
      detail: {
        phase: 'gate-transit',
        cabinPressurized: true,
        gateProximity: 0.88,
        gatePan: -0.35,
        railCharge: 0.65,
      },
    } as unknown as Event;
    docTarget.dispatchEvent(gateEv);
    winTarget.dispatchEvent(gateEv);
    expect(ctrl.getStatus().buildersGate.phase).toBe('gate-transit');
    expect(ctrl.getStatus().buildersGate.gateChoir).toBeGreaterThan(0.3);
    expect(ctrl.getStatus().buildersGate.railResonance).toBeGreaterThan(0.1);
    expect(surgeCalls.length).toBe(2);
    expect(surgeCalls[1]?.pan).toBeCloseTo(-0.35, 2);

    // Ring swap resets M6 state & buildersGate handle cleanly.
    harness.swapRing(airlessSpec);
    expect(gateResets).toBe(1);
    expect(ctrl.getStatus().buildersGate.phase).toBe('on-ring');
    expect(ctrl.getStatus().buildersGate.gateProximity).toBe(0);
    expect(ctrl.getStatus().buildersGate.cabinPressurized).toBe(false);

    ctrl.stop();
    expect(gateStops).toBe(1);
    expect(ctrl.buildersGate).toBeNull();
    expect(ctrl.getStatus().buildersGate.active).toBe(false);
    expect(gateUpdates.length).toBeGreaterThan(2);
    expect(docTarget.listeners.get('arcward:craft-flight-envelope')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:craft-flight-envelope')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:system-space-render')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:system-space-render')?.size ?? 0).toBe(0);

    // Rejected `ready` promise degrades gracefully without leaving stale handle.
    const fallbackCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: null,
      startStorm: null,
      startBiome: null,
      startBeacons: null,
      startWater: null,
      startCylinder: null,
      startVolcanic: null,
      startGlacier: null,
      startDesert: null,
      startShelter: null,
      startBuildersGate: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyBuildersGateSample(),
        targets: computeBuildersGateTargets(emptyBuildersGateSample()),
        setSample: () => computeBuildersGateTargets(emptyBuildersGateSample()),
        triggerHarmonicSurge() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeSurges: 0,
          surgeCount: 0,
          choirEnv: 0,
          hushEnv: 0,
          railEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.buildersGate).toBeNull();
      expect(fallbackCtrl.getStatus().buildersGate.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
