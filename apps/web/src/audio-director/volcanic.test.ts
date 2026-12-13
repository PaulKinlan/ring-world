import {
  computeVolcanicGeothermalTargets,
  createAudioDirector,
  emptyVolcanicGeothermalSample,
  type VolcanicGeothermalHandle,
  type VolcanicGeothermalSample,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import { AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN, buildVolcanicGeothermalSample } from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live volcanic-geothermal into ambience bus on unlock, reacts to caldera/selective/non-volcanic generators, weather, altitude, Option B windows, airless/wrecked silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const calderaSpec = {
      ...makeSpec({
        name: 'obsidian-caldera',
        seed: 0x1122_3344_5566_7788n,
        ends: 'rim',
        oceanFraction: 0.15,
        atmosphere: { density: 1, tintRGB: [0.9, 0.6, 0.5], haze: 0.25 },
      }),
      generator: 'volcanic-caldera-v1',
    } as RingSpec;
    const basaltSpec = {
      ...calderaSpec,
      name: 'basalt-coast',
      generator: 'basalt-columns-v1',
    } as RingSpec;
    const glacialSpec = {
      ...calderaSpec,
      name: 'glacial-sheet',
      generator: 'glacial-icecap-v1',
    } as RingSpec;
    const temperateSpec = {
      ...calderaSpec,
      name: 'temperate-ring',
      generator: 'ring-v1',
    } as RingSpec;
    const oneillVolcanicOdd = {
      ...makeSpec({
        name: 'oneill-volcanic-banded',
        ends: 'caps',
        bands: 3,
        circumferenceM: circM,
        radiusM: 3_200,
        widthM: 32_000,
        oceanFraction: 0.2,
        atmosphere: { density: 1, tintRGB: [0.8, 0.7, 0.6], haze: 0.2 },
      }),
      generator: 'volcanic-caldera-v1',
    } as RingSpec;
    const oneillVolcanicEven = { ...oneillVolcanicOdd, bands: 6 } as RingSpec;
    const airlessSpec = {
      ...calderaSpec,
      name: 'airless-caldera',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.6, 0.6], haze: 0 },
    } as RingSpec;
    const wreckedSpec = {
      ...calderaSpec,
      name: 'wrecked-caldera',
      condition: 'wrecked' as const,
    } as RingSpec;

    // 1. Pure sample builder & target checks: caldera-rich vs basalt selective vs glacial/temperate/high/Option B/airless/wrecked silence.
    const calderaSample = buildVolcanicGeothermalSample({
      spec: calderaSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      altitudeM: 12,
      groundH: 10,
      windIntensity: 0.3,
      stormIntensity: 0.1,
      gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(calderaSample.seed).toBe(0x5566_7788);
    const calderaTargets = computeVolcanicGeothermalTargets(calderaSample);
    expect(calderaTargets.active).toBe(true);
    expect(calderaTargets.biomeMode).toBe('caldera-rich');
    expect(calderaTargets.fumaroleSteam).toBeGreaterThan(0.5);
    expect(calderaTargets.springBubbles).toBeGreaterThan(0.4);
    expect(calderaTargets.calderaTremor).toBeGreaterThan(0.5);

    const basaltTargets = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: basaltSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        altitudeM: 12,
        groundH: 10,
        windIntensity: 0.3,
        stormIntensity: 0,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(basaltTargets.active).toBe(true);
    expect(basaltTargets.biomeMode).toBe('selective');
    expect(basaltTargets.fumaroleSteam).toBeLessThan(calderaTargets.fumaroleSteam);

    for (const silentSpec of [glacialSpec, temperateSpec, airlessSpec, wreckedSpec]) {
      const t = computeVolcanicGeothermalTargets(
        buildVolcanicGeothermalSample({
          spec: silentSpec,
          pos: { ts0: 0, s: 0, u: 0, h: 12 },
          altitudeM: 12,
          groundH: 10,
          windIntensity: 0.5,
          stormIntensity: 0.5,
          gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
          reducedMotion: false,
          monoAudio: false,
        }),
      );
      expect(t.active).toBe(false);
      expect(t.fumaroleSteam).toBe(0);
      expect(t.springBubbles).toBe(0);
      expect(t.calderaTremor).toBe(0);
    }

    // High altitude (> 320 m AGL) silences geothermal layers cleanly.
    const highTargets = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: calderaSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 400 },
        altitudeM: 400,
        groundH: 10,
        windIntensity: 0.5,
        stormIntensity: 0.5,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(highTargets.active).toBe(false);

    // Even (6) & odd (3) Option B glass strips suppress volcanic layers identically.
    const oddWin = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: oneillVolcanicOdd,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        groundH: 10,
        windIntensity: 0.3,
        stormIntensity: 0,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    const evenWin = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: oneillVolcanicEven,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        groundH: 10,
        windIntensity: 0.3,
        stormIntensity: 0,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(oddWin.inOptionBWindow).toBe(true);
    expect(oddWin.active).toBe(false);
    expect(evenWin.inOptionBWindow).toBe(true);
    expect(evenWin.active).toBe(false);

    // 2. Live attachAudioDirector integration: ambience bus routing, weather modulation, Option B strip flips, a11y/mute, ring swap & fallback.
    const harness = createFakeApp(calderaSpec);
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
    const sampleUpdates: Array<Partial<VolcanicGeothermalSample>> = [];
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
      startCylinder: null,
      startVolcanic: (_ctx, destination, options): VolcanicGeothermalHandle => {
        startedDest = destination;
        const cur = { ...emptyVolcanicGeothermalSample(), ...options.initialSample };
        let curTargets = computeVolcanicGeothermalTargets(cur);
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
            curTargets = computeVolcanicGeothermalTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeBubbles: 0,
            steamEnv: 0,
            tremorEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.volcanic).toBeNull();
    expect(ctrl.getStatus().volcanic.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.volcanic).not.toBeNull();
    expect(ctrl.getStatus().volcanic.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().volcanic.biomeMode).toBe('caldera-rich');
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBeGreaterThan(0.5);

    // Live weather event pushes elevated ventProximity/calderaActivity to volcanicHandle.
    const beforeVent = sampleUpdates[sampleUpdates.length - 1]?.ventProximity ?? 0;
    winTarget.emit('arcward:weather', {
      windSpeedMps: 24,
      intensity: 0.9,
      precipitation: 'storm',
    });
    expect(sampleUpdates[sampleUpdates.length - 1]?.ventProximity ?? 0).toBeGreaterThan(beforeVent);

    // Swapping to O'Neill Option B volcanic cylinder: Land Strip 0 active -> Window Strip 1 suppressed.
    harness.swapRing(oneillVolcanicOdd);
    expect(resetCalls).toBe(1);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 2,
    });
    expect(ctrl.getStatus().volcanic.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBeGreaterThan(0.4);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 3,
    });
    expect(ctrl.getStatus().volcanic.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBe(0);
    expect(ctrl.getStatus().volcanic.calderaTremor).toBe(0);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Ring swap to glacial-icecap-v1 & airless silences volcanic layers cleanly.
    harness.swapRing(glacialSpec);
    expect(resetCalls).toBe(2);
    expect(ctrl.getStatus().volcanic.biomeMode).toBe('inactive');
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBe(0);

    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(3);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBe(0);

    // Idempotent stop() never closes caller AudioContext.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.volcanic).toBeNull();
    expect(ctrl.getStatus().volcanic.active).toBe(false);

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
      startVolcanic: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyVolcanicGeothermalSample(),
        targets: computeVolcanicGeothermalTargets(emptyVolcanicGeothermalSample()),
        setSample: () => computeVolcanicGeothermalTargets(emptyVolcanicGeothermalSample()),
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeBubbles: 0,
          steamEnv: 0,
          tremorEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.volcanic).toBeNull();
      expect(fallbackCtrl.getStatus().volcanic.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
