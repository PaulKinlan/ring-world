import {
  computeSoaringWindTargets,
  createAudioDirector,
  emptySoaringWindSample,
  mergeSoaringWindSample,
  type SoaringWindHandle,
  type SoaringWindSampleInput,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
  buildSoaringWindSample,
  resolveAudioDirectorSoaringWindStatus,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M2/M6 soaring-wind (14th worklet) with craft-flight-envelope, thermal gusts, stratospheric roll-off & vacuum honesty', async () => {
    const temperateSpec = makeSpec({
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 0.95], haze: 0.2 },
    });
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });

    // 1. Pure sample & status mapping: airborne soaring vs grounded walking vs stratospheric & airless vacuum.
    const soarSample = buildSoaringWindSample({
      spec: temperateSpec,
      airborne: true,
      airspeedMps: 95,
      altitudeM: 1_800,
      craftAirDensity: 0.9,
      daylight: 0.9,
      stormIntensity: 0.6,
      explicitThermalLift: 0.72,
      bankRad: 0.55,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const soarStatus = resolveAudioDirectorSoaringWindStatus(true, soarSample);
    expect(soarStatus.active).toBe(true);
    expect(soarStatus.vacuumSilent).toBe(false);
    expect(soarStatus.wingWhistle).toBeGreaterThan(0.2);
    expect(soarStatus.wingWhistleHz).toBeGreaterThan(800);
    expect(soarStatus.thermalSwell).toBeGreaterThan(0.3);
    expect(soarStatus.cloudFlutter).toBeGreaterThan(0.2);

    const groundedSample = buildSoaringWindSample({
      spec: temperateSpec,
      airborne: false,
      airspeedMps: 95,
      altitudeM: 12,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const groundedStatus = resolveAudioDirectorSoaringWindStatus(true, groundedSample);
    expect(groundedStatus.airspeedMps).toBe(0);
    expect(groundedStatus.wingWhistle).toBe(0);
    expect(groundedStatus.thermalSwell).toBe(0);
    expect(groundedStatus.cloudFlutter).toBe(0);

    const stratVacuumSample = buildSoaringWindSample({
      spec: temperateSpec,
      airborne: true,
      airspeedMps: 240,
      altitudeM: 35_000,
      craftAirDensity: 0.001,
      explicitThermalLift: 0.9,
      explicitCloudMoisture: 0.9,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const stratVacuumStatus = resolveAudioDirectorSoaringWindStatus(true, stratVacuumSample);
    expect(stratVacuumStatus.vacuumSilent).toBe(true);
    expect(stratVacuumStatus.wingWhistle).toBe(0);
    expect(stratVacuumStatus.thermalSwell).toBe(0);
    expect(stratVacuumStatus.cloudFlutter).toBe(0);

    const airlessSample = buildSoaringWindSample({
      spec: airlessSpec,
      airborne: true,
      airspeedMps: 180,
      altitudeM: 600,
      craftAirDensity: 1,
      explicitThermalLift: 0.8,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const airlessStatus = resolveAudioDirectorSoaringWindStatus(true, airlessSample);
    expect(airlessStatus.airDensity).toBe(0);
    expect(airlessStatus.vacuumSilent).toBe(true);
    expect(airlessStatus.wingWhistle).toBe(0);

    // 2. Live AudioDirector controller wiring: craft bus routing, craft-flight-envelope doc->win dedup,
    // thermal/cloud gust trigger, vacuum suppression, mute, ring-swap reset, and clean teardown.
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
    } as unknown as AudioContext;
    const director = createAudioDirector({
      createContext: () => fakeCtx,
    });
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const harness = createFakeApp(temperateSpec);

    const soaringUpdates: SoaringWindSampleInput[] = [];
    const gustCalls: Array<{ strength: number; pan: number }> = [];
    let soaringDest: AudioNode | null = null;
    let soaringResets = 0;
    let soaringStops = 0;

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
      startBuildersGate: null,
      startMaglev: null,
      startSoaringWind: (_ctx, dest, opts): SoaringWindHandle => {
        soaringDest = dest;
        const cur = mergeSoaringWindSample(emptySoaringWindSample(), opts.initialSample);
        let curTargets = computeSoaringWindTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            soaringUpdates.push(patch);
            mergeSoaringWindSample(cur, patch);
            curTargets = computeSoaringWindTargets(cur);
            return curTargets;
          },
          triggerThermalGust(strength = 0.72, pan = 0) {
            gustCalls.push({ strength, pan });
          },
          reset() {
            soaringResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeGusts: 0,
            gustCount: gustCalls.length,
            whistleEnv: 0,
            thermalEnv: 0,
            cloudEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            soaringStops++;
          },
        };
      },
    });

    expect(ctrl.soaringWind).toBeNull();
    expect(ctrl.getStatus().soaringWind.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.soaringWind).not.toBeNull();
    expect(soaringDest).toBe(director.categoryInput('craft'));
    expect(ctrl.getStatus().soaringWind.active).toBe(true);
    expect(ctrl.getStatus().soaringWind.wingWhistle).toBe(0);

    // Bubble-deduplicated craft-flight-envelope into atmospheric soaring + thermal updraft triggers 1 gust.
    const thermalEv = {
      type: 'arcward:craft-flight-envelope',
      detail: {
        mounted: true,
        regime: 'surface-aero',
        speedMps: 110,
        altitudeM: 1_900,
        airDensity: 0.85,
        rcsAuthority: 0,
        orbitalHandoffReady: false,
        thermalLift: 0.78,
        bankRad: 0.45,
      },
    } as unknown as Event;
    docTarget.dispatchEvent(thermalEv);
    winTarget.dispatchEvent(thermalEv);
    expect(ctrl.getStatus().soaringWind.airspeedMps).toBeCloseTo(110, 1);
    expect(ctrl.getStatus().soaringWind.wingWhistle).toBeGreaterThan(0.25);
    expect(ctrl.getStatus().soaringWind.thermalSwell).toBeGreaterThan(0.35);
    expect(ctrl.getStatus().soaringWind.vacuumSilent).toBe(false);
    expect(gustCalls.length).toBe(1);

    // Climbing into exosphere (>= 32 km) forces exact vacuum silence and suppresses gusts.
    docTarget.emit('arcward:craft-flight-envelope', {
      mounted: true,
      regime: 'exosphere-rcs',
      speedMps: 320,
      altitudeM: 38_000,
      airDensity: 0.001,
      rcsAuthority: 0.95,
      orbitalHandoffReady: true,
      thermalLift: 0.9,
      cloudMoisture: 0.9,
    });
    expect(ctrl.getStatus().soaringWind.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().soaringWind.wingWhistle).toBe(0);
    expect(gustCalls.length).toBe(1);

    // Mute drops gain to 0; dismount clears flight overrides; ring change resets cleanly.
    ctrl.setMuted(true);
    expect(soaringUpdates[soaringUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    docTarget.emit('arcward:craft-flight-envelope', {
      mounted: false,
      regime: 'surface-aero',
      speedMps: 0,
      altitudeM: 14,
      airDensity: 1,
    });
    expect(ctrl.getStatus().soaringWind.airspeedMps).toBe(0);
    expect(ctrl.getStatus().soaringWind.thermalLift).toBe(0);

    harness.swapRing(airlessSpec);
    expect(soaringResets).toBe(1);
    expect(ctrl.getStatus().soaringWind.airDensity).toBe(0);
    expect(ctrl.getStatus().soaringWind.vacuumSilent).toBe(true);

    ctrl.stop();
    expect(soaringStops).toBe(1);
    expect(ctrl.soaringWind).toBeNull();
    expect(ctrl.getStatus().soaringWind.active).toBe(false);

    // Rejected AudioWorklet ready falls back gracefully.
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
      startBuildersGate: null,
      startMaglev: null,
      startSoaringWind: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptySoaringWindSample(),
        targets: computeSoaringWindTargets(emptySoaringWindSample()),
        setSample: () => computeSoaringWindTargets(emptySoaringWindSample()),
        triggerThermalGust() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeGusts: 0,
          gustCount: 0,
          whistleEnv: 0,
          thermalEnv: 0,
          cloudEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.soaringWind).toBeNull();
      expect(fallbackCtrl.getStatus().soaringWind.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
