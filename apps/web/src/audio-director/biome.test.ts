import {
  type BiomeAmbienceHandle,
  type BiomeAmbienceSample,
  computeBiomeAmbienceTargets,
  createAudioDirector,
  emptyBiomeAmbienceSample,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_BIOME_BASE_GAIN,
  buildBiomeAmbienceSample,
  isPoseInOptionBWindow,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live biome-ambience into soundscape bus on unlock, reacts to coast/alpine/axial/Option-B/submerged, airless reset, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const coastalSpec = makeSpec({
      name: 'emerald-coast',
      ends: 'rim',
      oceanFraction: 0.65,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const oneillBanded = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      oceanFraction: 0.45,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      name: 'airless-biome-ring',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });

    const harness = createFakeApp(coastalSpec);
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
    const sampleUpdates: Array<Partial<BiomeAmbienceSample>> = [];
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
      startBiome: (_ctx, destination, options): BiomeAmbienceHandle => {
        startedDest = destination;
        const cur = { ...emptyBiomeAmbienceSample(), ...options.initialSample };
        let curTargets = computeBiomeAmbienceTargets(cur);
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
            curTargets = computeBiomeAmbienceTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeChirps: 0,
            coastalEnv: 0,
            canopyEnv: 0,
            alpineEnv: 0,
            axialEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    // Not started before unlock.
    expect(ctrl.biome).toBeNull();
    expect(ctrl.getStatus().biome.active).toBe(false);

    // 1. Unlock connects biome-ambience straight into director.categoryInput('soundscape').
    ctrl.unlock();
    expect(ctrl.biome).not.toBeNull();
    expect(ctrl.getStatus().biome.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('soundscape'));

    // 2. Pure sample builder distinguishes coastal surf, high alpine wind, O'Neill axial hum, and bigint RingSpec seeds.
    const seedSampleA = buildBiomeAmbienceSample({
      spec: makeSpec({ seed: 0x1234_5678_9abc_def1n }),
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      altitudeM: 4,
      groundH: 2,
      windSpeedMps: 10,
      daylight: 0.35,
      gain: 0.7,
      reducedMotion: false,
      monoAudio: false,
    });
    const seedSampleB = buildBiomeAmbienceSample({
      spec: makeSpec({ seed: 0xfeed_face_cafe_0007n }),
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      altitudeM: 4,
      groundH: 2,
      windSpeedMps: 10,
      daylight: 0.35,
      gain: 0.7,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(seedSampleA.seed).toBe(0x9abc_def1);
    expect(seedSampleB.seed).toBe(0xcafe_0007);
    expect(seedSampleA.seed).not.toBe(seedSampleB.seed);
    const shoreTargets = computeBiomeAmbienceTargets(
      buildBiomeAmbienceSample({
        spec: coastalSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 4 },
        altitudeM: 4,
        groundH: 2,
        windSpeedMps: 10,
        daylight: 0.35,
        gain: 0.7,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(shoreTargets.coastalSurf).toBeGreaterThan(0.4);

    // 3. Climbing to alpine elevation (> 1,200 m) activates alpineWind.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: 2_600 },
      look: [0, 0],
      mode: 'fly',
      timeS: 10,
    });
    expect(ctrl.getStatus().biome.alpineWind).toBeGreaterThan(0.35);

    // 4. Diving underwater immediately flips submerged and silences aerial layers.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: -2 },
      look: [0, 0],
      mode: 'walk',
      timeS: 11,
    });
    expect(ctrl.getStatus().biome.submerged).toBe(true);
    expect(ctrl.getStatus().biome.coastalSurf).toBe(0);

    // 5. Swapping to O'Neill Option B banded cylinder: high altitude triggers axialHum; walking onto Window Strip 1 mutes coastal/canopy/chorus.
    harness.swapRing(oneillBanded);
    expect(resetCalls).toBe(1);
    const stripLen = oneillBanded.circumferenceM / 6;
    expect(isPoseInOptionBWindow(oneillBanded, { ts0: 0, s: stripLen * 0.5, u: 0, h: 4 })).toBe(
      false,
    );
    expect(isPoseInOptionBWindow(oneillBanded, { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 })).toBe(
      true,
    );
    // Odd bands: 3 represents 3 land + 3 window strips (6 total strips) matching oneill.ts.
    const oneillOddBands = { ...oneillBanded, bands: 3 };
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 0.5, u: 0, h: 4 })).toBe(
      false,
    );
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 })).toBe(
      true,
    );
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 2.5, u: 0, h: 4 })).toBe(
      false,
    );
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 5.5, u: 0, h: 4 })).toBe(
      true,
    );

    // Move horizontally from Land Strip 0 to Window Strip 1 at constant altitude (instant flip without 500 ms poll).
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 6 },
      look: [0, 0],
      mode: 'walk',
      timeS: 12,
    });
    expect(ctrl.getStatus().biome.inOptionBWindow).toBe(false);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 6 },
      look: [0, 0],
      mode: 'walk',
      timeS: 13,
    });
    expect(ctrl.getStatus().biome.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().biome.coastalSurf).toBe(0);
    expect(ctrl.getStatus().biome.canopyRustle).toBe(0);
    expect(ctrl.getStatus().biome.avianChorus).toBe(0);

    // Rising toward O'Neill axial core (> 0.35 * R = 1,120 m) activates axialHum.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 2_200 },
      look: [0, 0],
      mode: 'fly',
      timeS: 14,
    });
    expect(ctrl.getStatus().biome.axialHum).toBeGreaterThan(0.5);

    // 6. a11y-settings sync (monoAudio, ambienceGain, reducedMotion) + mute.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_BIOME_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // 7. Airless ring swap resets handle & enforces airDensity = 0 vacuum silence.
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(2);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().biome.coastalSurf).toBe(0);
    expect(ctrl.getStatus().biome.axialHum).toBe(0);

    // 8. Clean idempotent stop() tears down biome handle without closing ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.biome).toBeNull();
    expect(ctrl.getStatus().biome.active).toBe(false);

    // 9. Graceful fallback when AudioWorklet `ready` rejects.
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
      startBiome: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyBiomeAmbienceSample(),
        targets: computeBiomeAmbienceTargets(emptyBiomeAmbienceSample()),
        setSample: () => computeBiomeAmbienceTargets(emptyBiomeAmbienceSample()),
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeChirps: 0,
          coastalEnv: 0,
          canopyEnv: 0,
          alpineEnv: 0,
          axialEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.biome).toBeNull();
      expect(fallbackCtrl.getStatus().biome.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
