import {
  computeWaterAcousticsTargets,
  createAudioDirector,
  emptyWaterAcousticsSample,
  type WaterAcousticsHandle,
  type WaterAcousticsSample,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_WATER_BASE_GAIN,
  buildWaterAcousticsSample,
  resolveGeneratorWaterProfile,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live water-acoustics into ambience bus on unlock, reacts to generator water profiles, altitude, submerged dive, Option B windows, airless silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const deltaSpec = {
      ...makeSpec({
        name: 'emerald-delta',
        seed: 0x0a0b_0c0d_1122_3344n,
        ends: 'rim',
        oceanFraction: 0.45,
        atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      }),
      generator: 'braided-delta-v1',
    } as RingSpec;
    const desertSpec = {
      ...makeSpec({
        name: 'dry-erg',
        ends: 'rim',
        oceanFraction: 0,
        atmosphere: { density: 1, tintRGB: [0.9, 0.8, 0.6], haze: 0.2 },
      }),
      generator: 'desert-dunes-v1',
    } as RingSpec;
    const oneillOddSpec = {
      ...makeSpec({
        name: 'island-three-water',
        ends: 'caps',
        bands: 3,
        circumferenceM: circM,
        radiusM: 3_200,
        widthM: 32_000,
        oceanFraction: 0.5,
        atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
      }),
      generator: 'alpine-fjord-v1',
    } as RingSpec;
    const airlessSpec = makeSpec({
      name: 'airless-water-ring',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });

    // 1. Pure generator profile & sample builder checks: delta/fjord rich vs dry desert vs high altitude vs Option B window vs airless.
    expect(resolveGeneratorWaterProfile('braided-delta-v1').cascadeBoost).toBeGreaterThan(0.7);
    expect(resolveGeneratorWaterProfile('coral-atoll-v1').shoreBoost).toBe(1);
    expect(resolveGeneratorWaterProfile('desert-dunes-v1').cascadeBoost).toBe(0);

    const deltaShore = buildWaterAcousticsSample({
      spec: deltaSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      altitudeM: 4,
      groundH: 2,
      windIntensity: 0.4,
      stormIntensity: 0,
      gain: 0.72,
      reducedMotion: false,
      monoAudio: false,
    });
    const deltaShoreTargets = computeWaterAcousticsTargets(deltaShore);
    expect(deltaShoreTargets.waveLap).toBeGreaterThan(0.35);
    expect(deltaShoreTargets.cascadeHiss).toBeGreaterThan(0.35);
    expect(deltaShore.seed).toBe(0x1122_3344);

    // High altitude (> 200 m AGL) attenuates shore & cascade cleanly to 0.
    const deltaHigh = computeWaterAcousticsTargets(
      buildWaterAcousticsSample({
        spec: deltaSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 400 },
        altitudeM: 400,
        groundH: 2,
        windIntensity: 0.4,
        stormIntensity: 0,
        gain: 0.72,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(deltaHigh.waveLap).toBe(0);
    expect(deltaHigh.cascadeHiss).toBe(0);

    // Dry desert-dunes-v1 stays strictly silent when oceanFraction = 0.
    const desertTargets = computeWaterAcousticsTargets(
      buildWaterAcousticsSample({
        spec: desertSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 4 },
        altitudeM: 4,
        groundH: 2,
        windIntensity: 0.5,
        stormIntensity: 0,
        gain: 0.72,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(desertTargets.waveLap).toBe(0);
    expect(desertTargets.cascadeHiss).toBe(0);
    expect(desertTargets.hydrophoneRumble).toBe(0);

    // 2. Live attachAudioDirector integration: ambience bus routing, dive hydrophone, Option B odd-band suppression, a11y/mute, airless reset & fallback.
    const harness = createFakeApp(deltaSpec);
    let closedCount = 0;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let startedDest: AudioNode | null = null;
    const sampleUpdates: Array<Partial<WaterAcousticsSample>> = [];
    let resetCalls = 0;
    let stopCalls = 0;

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
      startWater: (_ctx, destination, options): WaterAcousticsHandle => {
        startedDest = destination;
        const cur = { ...emptyWaterAcousticsSample(), ...options.initialSample };
        let curTargets = computeWaterAcousticsTargets(cur);
        if (options.initialSample) sampleUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            Object.assign(cur, patch);
            sampleUpdates.push({ ...patch });
            curTargets = computeWaterAcousticsTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeBubbles: 0,
            whaleActive: false,
            hydrophoneEnv: 0,
            cascadeEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.water).toBeNull();
    expect(ctrl.getStatus().water.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.water).not.toBeNull();
    expect(ctrl.getStatus().water.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ambience'));

    // Live weather events immediately push elevated waveEnergy to waterHandle.setSample.
    const baselineWaveEnergy = sampleUpdates[sampleUpdates.length - 1]?.waveEnergy ?? 0;
    const updatesBeforeWeather = sampleUpdates.length;
    winTarget.emit('arcward:weather', {
      windSpeedMps: 24,
      intensity: 0.9,
      precipitation: 'storm',
    });
    expect(sampleUpdates.length).toBeGreaterThan(updatesBeforeWeather);
    expect(sampleUpdates[sampleUpdates.length - 1]?.waveEnergy ?? 0).toBeGreaterThan(
      baselineWaveEnergy + 0.35,
    );

    // Diving underwater activates submerged hydrophone rumble and silences above-water waveLap/cascadeHiss.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: -6 },
      look: [0, 0],
      mode: 'walk',
      timeS: 5,
    });
    expect(ctrl.getStatus().water.submerged).toBe(true);
    expect(ctrl.getStatus().water.hydrophoneRumble).toBeGreaterThan(0.5);
    expect(ctrl.getStatus().water.waveLap).toBe(0);

    // Swapping to odd-band O'Neill Option B cylinder (bands: 3 -> 6 strips): Window Strip 1 suppresses water layers immediately.
    harness.swapRing(oneillOddSpec);
    expect(resetCalls).toBe(1);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 4 },
      look: [0, 0],
      mode: 'walk',
      timeS: 6,
    });
    expect(ctrl.getStatus().water.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().water.cascadeHiss).toBeGreaterThan(0.2);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 },
      look: [0, 0],
      mode: 'walk',
      timeS: 7,
    });
    expect(ctrl.getStatus().water.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().water.waveLap).toBe(0);
    expect(ctrl.getStatus().water.cascadeHiss).toBe(0);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_WATER_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Airless ring swap resets handle & enforces airDensity = 0 vacuum silence.
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(2);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().water.waveLap).toBe(0);
    expect(ctrl.getStatus().water.cascadeHiss).toBe(0);
    expect(ctrl.getStatus().water.hydrophoneRumble).toBe(0);

    // Clean idempotent stop() without closing caller ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.water).toBeNull();
    expect(ctrl.getStatus().water.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects.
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
      startWater: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyWaterAcousticsSample(),
        targets: computeWaterAcousticsTargets(emptyWaterAcousticsSample()),
        setSample: () => computeWaterAcousticsTargets(emptyWaterAcousticsSample()),
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeBubbles: 0,
          whaleActive: false,
          hydrophoneEnv: 0,
          cascadeEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.water).toBeNull();
      expect(fallbackCtrl.getStatus().water.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
