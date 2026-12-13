import {
  type CoralLagoonHandle,
  type CoralLagoonSampleInput,
  computeCoralLagoonTargets,
  createAudioDirector,
  emptyCoralLagoonSample,
  mergeCoralLagoonSample,
} from '@arcward/audio';
import { describe, expect, it } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
  AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS,
  buildCoralLagoonSample,
  resolveAudioDirectorCoralLagoonStatus,
  resolveCoralLagoonMode,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M3 coral-lagoon (21st worklet) into ambience bus on unlock, enforces Option B glass-bay & vacuum/wrecked silence, fires dawn/arch-rise reef bubble & arrival shrimp snap, obeys reducedMotion & falls back cleanly', async () => {
    const atollSpec = makeSpec({
      generator: 'coral-atoll-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const biolumSpec = makeSpec({
      generator: 'bioluminescent-fjords-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const oneillDefaultedSpec = makeSpec({
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: undefined,
      circumferenceM: 12_000,
      oceanFraction: 0.35,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const oneillAtollSpec = makeSpec({
      generator: 'coral-atoll-v1',
      ends: 'caps',
      bands: 6,
      circumferenceM: 12_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      generator: 'coral-atoll-v1',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const wreckedSpec = makeSpec({
      generator: 'coral-atoll-v1',
      condition: 'wrecked',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });

    // 1. Mode mapping across curated reef/lagoon generators (case/whitespace tolerant) and non-reef generators.
    expect(resolveCoralLagoonMode(atollSpec)).toBe('atoll-reef');
    expect(resolveCoralLagoonMode(biolumSpec)).toBe('biolum-shoal');
    expect(resolveCoralLagoonMode({ generator: '  ARCHIPELAGO-V1 ' })).toBe('tide-pool');
    expect(resolveCoralLagoonMode({ generator: 'sea-stacks-v1' })).toBe('kelp-cove');
    expect(resolveCoralLagoonMode({ generator: 'desert-dunes-v1' })).toBeNull();
    expect(resolveCoralLagoonMode(null)).toBeNull();

    // 2. O'Neill Option B glass skylight bays (both defaulted `oneill-banded-v1` and banded `coral-atoll-v1`) enforce exact 0.0000 silence.
    const defaultedGlassSample = buildCoralLagoonSample({
      spec: oneillDefaultedSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 4 },
      groundH: 4,
      aglM: 2,
      heightM: 6,
      daylight: 0.3,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const defaultedGlassStatus = resolveAudioDirectorCoralLagoonStatus(true, defaultedGlassSample);
    expect(defaultedGlassStatus.inOptionBWindow).toBe(true);
    expect(defaultedGlassStatus.optionBSilent).toBe(true);
    expect(defaultedGlassStatus.lagoonPresence).toBe(0);
    expect(defaultedGlassStatus.surfLevel).toBe(0);
    expect(defaultedGlassStatus.swellLevel).toBe(0);

    const bandedAtollGlassSample = buildCoralLagoonSample({
      spec: oneillAtollSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.3,
      windSpeedMps: 12,
      gain: AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const bandedAtollGlassStatus = resolveAudioDirectorCoralLagoonStatus(
      true,
      bandedAtollGlassSample,
    );
    expect(bandedAtollGlassStatus.inOptionBWindow).toBe(true);
    expect(bandedAtollGlassStatus.optionBSilent).toBe(true);
    expect(bandedAtollGlassStatus.surfLevel).toBe(0);

    // Vacuum & wrecked rings enforce exact 0.0000 silence; deep underwater / high AGL roll off cleanly.
    const vacSample = buildCoralLagoonSample({
      spec: airlessSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.25,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorCoralLagoonStatus(true, vacSample).vacuumSilent).toBe(true);

    const wreckedSample = buildCoralLagoonSample({
      spec: wreckedSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.25,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorCoralLagoonStatus(true, wreckedSample).vacuumSilent).toBe(true);

    const deepSubmergedSample = buildCoralLagoonSample({
      spec: atollSpec,
      pos: { ts0: 0, s: 0, u: 0, h: -6 },
      groundH: -8,
      aglM: 2,
      heightM: -6,
      daylight: 0.4,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(deepSubmergedSample.lagoonPresence).toBe(0);

    const highAglSample = buildCoralLagoonSample({
      spec: atollSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 400 },
      groundH: 2,
      aglM: 398,
      heightM: 400,
      daylight: 0.4,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(highAglSample.lagoonPresence).toBe(0);

    // 3. Live controller wiring: lazy unlock -> ambience bus, weather/wind sync, dawn reef bubble, cave occlusion -> emergence arrival shrimp snap, reducedMotion, ring swap & fallback.
    const harness = createFakeApp(atollSpec);
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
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
    const director = createAudioDirector({ createContext: () => fakeCtx });

    let fakeNowMs = 1_000;
    const lagoonUpdates: Array<Readonly<CoralLagoonSampleInput>> = [];
    const shrimpCalls: Array<{ strength?: number; pan?: number; pitchScale?: number }> = [];
    const bubbleCalls: Array<{ strength?: number; pan?: number; pitchScale?: number }> = [];
    let lagoonResets = 0;
    let lagoonStops = 0;
    let lagoonDest: AudioNode | null = null;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      nowMs: () => fakeNowMs,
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
      startSoaringWind: null,
      startExcavation: null,
      startCaveDrip: null,
      startAuroraChoir: null,
      startTidalEstuary: null,
      startRedwoodCanopy: null,
      startObsidianSteppe: null,
      startCoralLagoon: (_ctx, destination, options): CoralLagoonHandle => {
        lagoonDest = destination;
        const state = mergeCoralLagoonSample(emptyCoralLagoonSample(), options.initialSample);
        let targets = computeCoralLagoonTargets(state);
        lagoonUpdates.push({ ...state });
        return {
          ready: Promise.resolve(),
          get sample() {
            return { ...state };
          },
          get targets() {
            return targets;
          },
          setSample(patch) {
            mergeCoralLagoonSample(state, patch);
            targets = computeCoralLagoonTargets(state);
            lagoonUpdates.push({ ...state });
            return targets;
          },
          triggerShrimpSnap(strength, pan, pitchScale) {
            shrimpCalls.push({ strength, pan, pitchScale });
          },
          triggerReefBubble(strength, pan, pitchScale) {
            bubbleCalls.push({ strength, pan, pitchScale });
          },
          reset() {
            lagoonResets += 1;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            shrimpCount: shrimpCalls.length,
            bubbleCount: bubbleCalls.length,
            surfEnv: 0,
            swellEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            lagoonStops += 1;
          },
        };
      },
    });

    expect(ctrl.coralLagoon).toBeNull();
    expect(ctrl.getStatus().coralLagoon.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.coralLagoon).not.toBeNull();
    expect(lagoonDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().coralLagoon.active).toBe(true);
    expect(ctrl.getStatus().coralLagoon.mode).toBe('atoll-reef');
    expect(ctrl.getStatus().coralLagoon.lagoonPresence).toBeGreaterThan(0.8);

    // Live weather wind updates modulate shallow reef surf & swell.
    winTarget.emit('arcward:weather', {
      windSpeedMps: 14,
      stormIntensity: 0.3,
      precipKind: 'rain',
    });
    expect(ctrl.getStatus().coralLagoon.windSpeedMps).toBe(14);
    expect(ctrl.getStatus().coralLagoon.surfLevel).toBeGreaterThan(0);
    expect(ctrl.getStatus().coralLagoon.swellLevel).toBeGreaterThan(0);

    // Earned dawn bloom inside active coral lagoon triggers a rising reef bubble pop!
    expect(ctrl.triggerBloom('dawn')).toBe(true);
    expect(bubbleCalls.length).toBe(1);

    // Entering an underground cave damps lagoon presence; emerging back onto the reef fires arrival shrimp snap!
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0.95,
      depthBelowM: 40,
      dripActivity: 0.8,
      caveTheme: 'karst-grotto',
    });
    expect(ctrl.getStatus().coralLagoon.lagoonPresence).toBeLessThan(0.2);

    fakeNowMs += AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS + 1_000;
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0,
      depthBelowM: 0,
      dripActivity: 0,
    });
    expect(ctrl.getStatus().coralLagoon.lagoonPresence).toBeGreaterThan(0.8);
    expect(shrimpCalls.length).toBe(1);

    // Reduced-motion a11y event propagates immediately to coralLagoon.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, { reducedMotion: true });
    expect(lagoonUpdates[lagoonUpdates.length - 1]?.reducedMotion).toBe(true);

    // Ring swap resets cleanly and switches to airless vacuum silence.
    harness.swapRing(airlessSpec);
    expect(lagoonResets).toBe(1);
    expect(ctrl.getStatus().coralLagoon.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().coralLagoon.surfLevel).toBe(0);

    ctrl.stop();
    expect(lagoonStops).toBe(1);
    expect(ctrl.coralLagoon).toBeNull();
    expect(ctrl.getStatus().coralLagoon.active).toBe(false);

    // Rejected AudioWorklet ready falls back gracefully (microtask flush, zero setTimeout).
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
      startSoaringWind: null,
      startExcavation: null,
      startCaveDrip: null,
      startAuroraChoir: null,
      startTidalEstuary: null,
      startRedwoodCanopy: null,
      startObsidianSteppe: null,
      startCoralLagoon: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyCoralLagoonSample(),
        targets: computeCoralLagoonTargets(emptyCoralLagoonSample()),
        setSample: () => computeCoralLagoonTargets(emptyCoralLagoonSample()),
        triggerShrimpSnap() {},
        triggerReefBubble() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          shrimpCount: 0,
          bubbleCount: 0,
          surfEnv: 0,
          swellEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackCtrl.coralLagoon).toBeNull();
    expect(fallbackCtrl.getStatus().coralLagoon.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
