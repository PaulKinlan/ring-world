import {
  type CylinderResonanceHandle,
  type CylinderResonanceSample,
  computeCylinderResonanceTargets,
  createAudioDirector,
  emptyCylinderResonanceSample,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import { AUDIO_DIRECTOR_CYLINDER_BASE_GAIN, buildCylinderResonanceSample } from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live cylinder-resonance into ambience bus on unlock, reacts to Option B even/odd glass strips, zero-G axial flight, open-ring/vacuum/wrecked silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const oneillOddSpec = makeSpec({
      name: 'island-three-banded',
      seed: 0x0102_0304_aabb_ccddn,
      ends: 'caps',
      bands: 3,
      circumferenceM: circM,
      radiusM: 3_200,
      widthM: 32_000,
      gravityG: 1,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const oneillEvenSpec = makeSpec({
      ...oneillOddSpec,
      bands: 6,
    });
    const openRingSpec = makeSpec({
      name: 'open-ring-silent-cyl',
      ends: 'rim',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessCylSpec = makeSpec({
      ...oneillOddSpec,
      name: 'airless-cylinder',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const wreckedCylSpec = makeSpec({
      ...oneillOddSpec,
      name: 'wrecked-cylinder',
      condition: 'wrecked',
    });

    // 1. Pure sample builder & target checks: even (6) & odd (3) Option B parity, axial zero-G flight, open/airless/wrecked exact silence.
    const oddLand = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: oneillOddSpec,
        pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    const evenWin = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: oneillEvenSpec,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    const oddWin = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: oneillOddSpec,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(oddLand.active).toBe(true);
    expect(oddLand.inOptionBWindow).toBe(false);
    expect(oddLand.landDampTone).toBeGreaterThan(0.5);
    expect(oddLand.windowShimmer).toBe(0);
    expect(oddWin.inOptionBWindow).toBe(true);
    expect(oddWin.windowShimmer).toBeGreaterThan(0.5);
    expect(oddWin.windowShimmer).toBeCloseTo(evenWin.windowShimmer, 5);

    const openTargets = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: openRingSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(openTargets.active).toBe(false);
    expect(openTargets.coriolisBed).toBe(0);
    expect(openTargets.windowShimmer).toBe(0);

    const wreckedTargets = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: wreckedCylSpec,
        pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(wreckedTargets.active).toBe(false);
    expect(wreckedTargets.coriolisBed).toBe(0);

    // 2. Live attachAudioDirector integration: ambience bus routing, Option B strip flips, zero-G axial flight, a11y/mute, ring swap & fallback.
    const harness = createFakeApp(oneillOddSpec);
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
    const sampleUpdates: Array<Partial<CylinderResonanceSample>> = [];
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
      startWater: null,
      startCylinder: (_ctx, destination, options): CylinderResonanceHandle => {
        startedDest = destination;
        const cur = { ...emptyCylinderResonanceSample(), ...options.initialSample };
        let curTargets = computeCylinderResonanceTargets(cur);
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
            curTargets = computeCylinderResonanceTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            coriolisEnv: 0,
            windowEnv: 0,
            axialEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.cylinder).toBeNull();
    expect(ctrl.getStatus().cylinder.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.cylinder).not.toBeNull();
    expect(ctrl.getStatus().cylinder.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().cylinder.coriolisBed).toBeGreaterThan(0.3);

    // Flying across Option B strip 0 (Land) -> strip 1 (Window) switches landDampTone -> windowShimmer.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 10 },
      look: [0, 0],
      mode: 'walk',
      timeS: 2,
    });
    expect(ctrl.getStatus().cylinder.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().cylinder.landDampTone).toBeGreaterThan(0.5);
    expect(ctrl.getStatus().cylinder.windowShimmer).toBe(0);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 10 },
      look: [0, 0],
      mode: 'walk',
      timeS: 3,
    });
    expect(ctrl.getStatus().cylinder.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().cylinder.windowShimmer).toBeGreaterThan(0.5);

    // Climbing into zero-G axial hub (0.72 R = 2,304 m) brings in axialCavernAir smoothly.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 2_304 },
      look: [0, 0],
      mode: 'fly',
      timeS: 4,
    });
    expect(ctrl.getStatus().cylinder.axialRatio).toBeGreaterThan(0.65);
    expect(ctrl.getStatus().cylinder.axialCavernAir).toBeGreaterThan(0.4);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_CYLINDER_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Swapping to open ring silences cylinder-resonance cleanly; swapping to airless cylinder enforces airDensity = 0.
    harness.swapRing(openRingSpec);
    expect(resetCalls).toBe(1);
    expect(ctrl.getStatus().cylinder.coriolisBed).toBe(0);
    expect(ctrl.getStatus().cylinder.windowShimmer).toBe(0);
    expect(ctrl.getStatus().cylinder.axialCavernAir).toBe(0);

    harness.swapRing(airlessCylSpec);
    expect(resetCalls).toBe(2);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().cylinder.coriolisBed).toBe(0);

    // Idempotent stop() never closes caller AudioContext.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.cylinder).toBeNull();
    expect(ctrl.getStatus().cylinder.active).toBe(false);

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
      startCylinder: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyCylinderResonanceSample(),
        targets: computeCylinderResonanceTargets(emptyCylinderResonanceSample()),
        setSample: () => computeCylinderResonanceTargets(emptyCylinderResonanceSample()),
        reset() {},
        stats: async () => ({
          blocks: 0,
          coriolisEnv: 0,
          windowEnv: 0,
          axialEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.cylinder).toBeNull();
      expect(fallbackCtrl.getStatus().cylinder.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
