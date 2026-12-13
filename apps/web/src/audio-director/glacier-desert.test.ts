import {
  type AlpineGlacierHandle,
  type AlpineGlacierSampleInput,
  computeAlpineGlacierTargets,
  computeDesertCanyonTargets,
  createAudioDirector,
  type DesertCanyonHandle,
  type DesertCanyonSampleInput,
  emptyAlpineGlacierSample,
  emptyDesertCanyonSample,
  mergeAlpineGlacierSample,
  mergeDesertCanyonSample,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_DESERT_BASE_GAIN,
  AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
  buildAlpineGlacierSample,
  buildDesertCanyonSample,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live alpine-glacier (#3077) and desert-canyon (#3169) into ambience bus on unlock with biome/proglacial/badlands gating, Option B even/odd window suppression, vacuum/wrecked silence, weather, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const glacialLagoonSpec = {
      ...makeSpec({
        name: 'proglacial-lagoon',
        seed: 0x0102_0304_aabb_ccddn,
        ends: 'rim',
        oceanFraction: 0.35,
        atmosphere: { density: 1, tintRGB: [0.7, 0.85, 1], haze: 0.15 },
      }),
      generator: 'glacial-lagoons-v1',
    } as RingSpec;
    const desertDuneSpec = {
      ...glacialLagoonSpec,
      name: 'singing-dunes',
      oceanFraction: 0.01,
      generator: 'desert-dunes-v1',
    } as RingSpec;
    const badlandsSpec = {
      ...desertDuneSpec,
      name: 'painted-badlands',
      generator: 'badlands-hoodoos-v1',
    } as RingSpec;
    const saltFlatsSpec = {
      ...desertDuneSpec,
      name: 'salar-salt-flats',
      generator: 'salt-flats-v1',
    } as RingSpec;
    const oneillDesertOdd = {
      ...makeSpec({
        name: 'oneill-desert-banded',
        ends: 'caps',
        bands: 3,
        circumferenceM: circM,
        radiusM: 3_200,
        widthM: 32_000,
        oceanFraction: 0.02,
        atmosphere: { density: 1, tintRGB: [0.9, 0.8, 0.65], haze: 0.15 },
      }),
      generator: 'desert-dunes-v1',
    } as RingSpec;
    const oneillDesertEven = { ...oneillDesertOdd, bands: 6 } as RingSpec;
    const airlessSpec = {
      ...glacialLagoonSpec,
      name: 'airless-glacier',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.6, 0.6], haze: 0 },
    } as RingSpec;
    const wreckedSpec = {
      ...desertDuneSpec,
      name: 'wrecked-desert',
      condition: 'wrecked' as const,
    } as RingSpec;

    // 1. Pure sample builders & target checks across glacial-lagoons-v1, desert-dunes-v1, badlands-hoodoos-v1, salt-flats-v1, Option B even/odd, airless & wrecked.
    const glacierSample = buildAlpineGlacierSample({
      spec: glacialLagoonSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      altitudeM: 12,
      groundH: 10,
      windSpeedMps: 14,
      daylight: 0.8,
      gain: AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(glacierSample.seed).toBe(0xaabb_ccdd);
    const glacierTargets = computeAlpineGlacierTargets(glacierSample);
    expect(glacierTargets.active).toBe(true);
    expect(glacierTargets.biomeMode).toBe('glacial-rich');
    expect(glacierTargets.calvingRate).toBeGreaterThan(0.5);
    expect(glacierTargets.spindriftHiss).toBeGreaterThan(0.2);

    // Badlands hoodoos stay strictly silent for alpine-glacier even at high peaks, while activating canyon-rich desert-canyon.
    const badlandsGlacier = computeAlpineGlacierTargets(
      buildAlpineGlacierSample({
        spec: badlandsSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 420 },
        altitudeM: 420,
        groundH: 410,
        windSpeedMps: 16,
        daylight: 0.9,
        gain: AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(badlandsGlacier.active).toBe(false);
    expect(badlandsGlacier.biomeMode).toBe('inactive');

    const badlandsDesert = computeDesertCanyonTargets(
      buildDesertCanyonSample({
        spec: badlandsSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 14 },
        altitudeM: 14,
        groundH: 10,
        windSpeedMps: 16,
        daylight: 0.9,
        gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(badlandsDesert.active).toBe(true);
    expect(badlandsDesert.biomeMode).toBe('canyon-rich');
    expect(badlandsDesert.canyonWhistle).toBeGreaterThan(0.4);

    const duneDesert = computeDesertCanyonTargets(
      buildDesertCanyonSample({
        spec: desertDuneSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 14 },
        altitudeM: 14,
        groundH: 10,
        windSpeedMps: 16,
        daylight: 0.9,
        gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(duneDesert.active).toBe(true);
    expect(duneDesert.biomeMode).toBe('dune-rich');
    expect(duneDesert.singingDune).toBeGreaterThan(0.4);
    expect(duneDesert.sandSaltation).toBeGreaterThan(0.3);

    const salarDesert = computeDesertCanyonTargets(
      buildDesertCanyonSample({
        spec: saltFlatsSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 14 },
        altitudeM: 14,
        groundH: 10,
        windSpeedMps: 10,
        daylight: 0.95,
        gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(salarDesert.active).toBe(true);
    expect(salarDesert.biomeMode).toBe('salar-rich');
    expect(salarDesert.saltCrackle).toBeGreaterThan(0.5);

    // Non-arid glacial-lagoons-v1, airless, wrecked, and Option B even/odd glass windows are strictly silent for desert-canyon.
    for (const silentSpec of [glacialLagoonSpec, airlessSpec, wreckedSpec]) {
      const t = computeDesertCanyonTargets(
        buildDesertCanyonSample({
          spec: silentSpec,
          pos: { ts0: 0, s: 0, u: 0, h: 12 },
          altitudeM: 12,
          groundH: 10,
          windSpeedMps: 18,
          daylight: 0.9,
          gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
          reducedMotion: false,
          monoAudio: false,
        }),
      );
      expect(t.active).toBe(false);
      expect(t.singingDune).toBe(0);
      expect(t.canyonWhistle).toBe(0);
      expect(t.saltCrackle).toBe(0);
    }

    for (const optBSpec of [oneillDesertOdd, oneillDesertEven]) {
      const winT = computeDesertCanyonTargets(
        buildDesertCanyonSample({
          spec: optBSpec,
          pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
          altitudeM: 12,
          groundH: 10,
          windSpeedMps: 18,
          daylight: 0.9,
          gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
          reducedMotion: false,
          monoAudio: false,
        }),
      );
      expect(winT.inOptionBWindow).toBe(true);
      expect(winT.active).toBe(false);
    }

    // 2. Live attachAudioDirector integration for both glacier & desert handles.
    const harness = createFakeApp(glacialLagoonSpec);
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

    let glacierDest: AudioNode | null = null;
    let desertDest: AudioNode | null = null;
    const glacierUpdates: Array<Readonly<AlpineGlacierSampleInput>> = [];
    const desertUpdates: Array<Readonly<DesertCanyonSampleInput>> = [];
    let glacierResets = 0;
    let desertResets = 0;
    let glacierStops = 0;
    let desertStops = 0;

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
      startGlacier: (_ctx, destination, options): AlpineGlacierHandle => {
        glacierDest = destination;
        const cur = mergeAlpineGlacierSample(emptyAlpineGlacierSample(), options.initialSample);
        let curTargets = computeAlpineGlacierTargets(cur);
        if (options.initialSample) glacierUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            mergeAlpineGlacierSample(cur, patch);
            glacierUpdates.push({ ...patch });
            curTargets = computeAlpineGlacierTargets(cur);
            return curTargets;
          },
          triggerCalving() {},
          reset() {
            glacierResets++;
          },
          stats: async () => ({
            blocks: 0,
            calvingCount: 0,
            activeRivulets: 0,
            spindriftEnv: 0,
            creakEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            glacierStops++;
          },
        };
      },
      startDesert: (_ctx, destination, options): DesertCanyonHandle => {
        desertDest = destination;
        const cur = mergeDesertCanyonSample(emptyDesertCanyonSample(), options.initialSample);
        let curTargets = computeDesertCanyonTargets(cur);
        if (options.initialSample) desertUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            mergeDesertCanyonSample(cur, patch);
            desertUpdates.push({ ...patch });
            curTargets = computeDesertCanyonTargets(cur);
            return curTargets;
          },
          triggerCrackle() {},
          reset() {
            desertResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeCrackles: 0,
            crackleCount: 0,
            duneEnv: 0,
            whistleEnv: 0,
            saltationEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            desertStops++;
          },
        };
      },
    });

    expect(ctrl.glacier).toBeNull();
    expect(ctrl.desert).toBeNull();
    expect(ctrl.getStatus().glacier.active).toBe(false);
    expect(ctrl.getStatus().desert.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.glacier).not.toBeNull();
    expect(ctrl.desert).not.toBeNull();
    expect(glacierDest).toBe(director.categoryInput('ambience'));
    expect(desertDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().glacier.active).toBe(true);
    expect(ctrl.getStatus().glacier.biomeMode).toBe('glacial-rich');
    expect(ctrl.getStatus().glacier.calvingRate).toBeGreaterThan(0.5);
    expect(ctrl.getStatus().desert.biomeMode).toBe('inactive');
    expect(ctrl.getStatus().desert.singingDune).toBe(0);

    // Ring swap from glacial-lagoons-v1 -> desert-dunes-v1 flips active layer cleanly.
    harness.swapRing(desertDuneSpec);
    expect(glacierResets).toBe(1);
    expect(desertResets).toBe(1);
    expect(ctrl.getStatus().glacier.biomeMode).toBe('inactive');
    expect(ctrl.getStatus().glacier.calvingRate).toBe(0);
    expect(ctrl.getStatus().desert.biomeMode).toBe('dune-rich');
    expect(ctrl.getStatus().desert.singingDune).toBeGreaterThan(0.2);

    // Live weather event pushes elevated windSpeedMps to desertHandle and swells singingDune.
    const beforeWind = desertUpdates[desertUpdates.length - 1]?.windSpeedMps ?? 0;
    winTarget.emit('arcward:weather', {
      windSpeedMps: 22,
      intensity: 0.4,
      precipitation: 'dust',
    });
    expect(desertUpdates[desertUpdates.length - 1]?.windSpeedMps ?? 0).toBeGreaterThan(beforeWind);
    expect(ctrl.getStatus().desert.singingDune).toBeGreaterThan(0.5);

    // Swapping to O'Neill Option B desert cylinder: Land Strip 0 active -> Window Strip 1 suppressed.
    harness.swapRing(oneillDesertOdd);
    expect(desertResets).toBe(2);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 2,
    });
    expect(ctrl.getStatus().desert.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().desert.singingDune).toBeGreaterThan(0.2);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 3,
    });
    expect(ctrl.getStatus().desert.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().desert.singingDune).toBe(0);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const lastGlacier = glacierUpdates[glacierUpdates.length - 1];
    const lastDesert = desertUpdates[desertUpdates.length - 1];
    expect(lastGlacier?.monoAudio).toBe(true);
    expect(lastGlacier?.reducedMotion).toBe(true);
    expect(lastGlacier?.gain).toBeCloseTo(AUDIO_DIRECTOR_GLACIER_BASE_GAIN * 0.5, 2);
    expect(lastDesert?.monoAudio).toBe(true);
    expect(lastDesert?.reducedMotion).toBe(true);
    expect(lastDesert?.gain).toBeCloseTo(AUDIO_DIRECTOR_DESERT_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(glacierUpdates[glacierUpdates.length - 1]?.gain).toBe(0);
    expect(desertUpdates[desertUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Idempotent stop() never closes caller AudioContext.
    ctrl.stop();
    ctrl.stop();
    expect(glacierStops).toBe(1);
    expect(desertStops).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.glacier).toBeNull();
    expect(ctrl.desert).toBeNull();
    expect(ctrl.getStatus().glacier.active).toBe(false);
    expect(ctrl.getStatus().desert.active).toBe(false);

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
      startWater: null,
      startCylinder: null,
      startVolcanic: null,
      startGlacier: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyAlpineGlacierSample(),
        targets: computeAlpineGlacierTargets(emptyAlpineGlacierSample()),
        setSample: () => computeAlpineGlacierTargets(emptyAlpineGlacierSample()),
        triggerCalving() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          calvingCount: 0,
          activeRivulets: 0,
          spindriftEnv: 0,
          creakEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
      startDesert: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyDesertCanyonSample(),
        targets: computeDesertCanyonTargets(emptyDesertCanyonSample()),
        setSample: () => computeDesertCanyonTargets(emptyDesertCanyonSample()),
        triggerCrackle() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeCrackles: 0,
          crackleCount: 0,
          duneEnv: 0,
          whistleEnv: 0,
          saltationEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.glacier).toBeNull();
      expect(fallbackCtrl.desert).toBeNull();
      expect(fallbackCtrl.getStatus().glacier.active).toBe(false);
      expect(fallbackCtrl.getStatus().desert.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
