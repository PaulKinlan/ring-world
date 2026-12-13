import {
  computeObsidianSteppeTargets,
  createAudioDirector,
  emptyObsidianSteppeSample,
  mergeObsidianSteppeSample,
  type ObsidianSteppeHandle,
  type ObsidianSteppeSampleInput,
} from '@arcward/audio';
import { describe, expect, it } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS,
  AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
  buildObsidianSteppeSample,
  resolveAudioDirectorObsidianSteppeStatus,
  resolveObsidianSteppeMode,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M3 obsidian-steppe (20th worklet) into ambience bus on unlock, enforces Option B glass-bay & vacuum/wrecked silence, fires arch-rise column resonance & arrival shard clink, obeys reducedMotion & falls back cleanly', async () => {
    const basaltSpec = makeSpec({
      generator: 'basalt-columns-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const obsidianSpec = makeSpec({
      generator: 'obsidian-steppes-v1',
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
    const oneillBasaltSpec = makeSpec({
      generator: 'basalt-columns-v1',
      ends: 'caps',
      bands: 6,
      circumferenceM: 12_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      generator: 'basalt-columns-v1',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const wreckedSpec = makeSpec({
      generator: 'basalt-columns-v1',
      condition: 'wrecked',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });

    // 1. Mode mapping across curated basalt/obsidian generators (case/whitespace tolerant) and non-steppe generators.
    expect(resolveObsidianSteppeMode(basaltSpec)).toBe('basalt-harp');
    expect(resolveObsidianSteppeMode(obsidianSpec)).toBe('obsidian-plain');
    expect(resolveObsidianSteppeMode({ generator: '  SEA-STACKS-V1 ' })).toBe('sea-stack');
    expect(resolveObsidianSteppeMode({ generator: 'mesa-buttes-v1' })).toBe('mesa-rim');
    expect(resolveObsidianSteppeMode({ generator: 'badlands-hoodoos-v1' })).toBe('mesa-rim');
    expect(resolveObsidianSteppeMode({ generator: 'redwood-calderas-v1' })).toBeNull();
    expect(resolveObsidianSteppeMode(null)).toBeNull();

    // 2. O'Neill Option B glass skylight bays (both defaulted `oneill-banded-v1` and banded `basalt-columns-v1`) enforce exact 0.0000 silence.
    const defaultedGlassSample = buildObsidianSteppeSample({
      spec: oneillDefaultedSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 4 },
      groundH: 4,
      aglM: 2,
      heightM: 6,
      daylight: 0.3,
      windSpeedMps: 12,
      gain: AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const defaultedGlassStatus = resolveAudioDirectorObsidianSteppeStatus(
      true,
      defaultedGlassSample,
    );
    expect(defaultedGlassStatus.inOptionBWindow).toBe(true);
    expect(defaultedGlassStatus.optionBSilent).toBe(true);
    expect(defaultedGlassStatus.steppePresence).toBe(0);
    expect(defaultedGlassStatus.harpLevel).toBe(0);
    expect(defaultedGlassStatus.humLevel).toBe(0);

    const bandedBasaltGlassSample = buildObsidianSteppeSample({
      spec: oneillBasaltSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 12 },
      groundH: 10,
      aglM: 2,
      heightM: 12,
      daylight: 0.3,
      windSpeedMps: 14,
      gain: AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const bandedBasaltGlassStatus = resolveAudioDirectorObsidianSteppeStatus(
      true,
      bandedBasaltGlassSample,
    );
    expect(bandedBasaltGlassStatus.inOptionBWindow).toBe(true);
    expect(bandedBasaltGlassStatus.optionBSilent).toBe(true);
    expect(bandedBasaltGlassStatus.harpLevel).toBe(0);

    // Vacuum & wrecked rings enforce exact 0.0000 silence; submerged / high-AGL / deep-cave roll off cleanly.
    const vacSample = buildObsidianSteppeSample({
      spec: airlessSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      groundH: 10,
      aglM: 2,
      heightM: 12,
      daylight: 0.2,
      windSpeedMps: 12,
      gain: AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorObsidianSteppeStatus(true, vacSample).vacuumSilent).toBe(true);

    const wreckedSample = buildObsidianSteppeSample({
      spec: wreckedSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      groundH: 10,
      aglM: 2,
      heightM: 12,
      daylight: 0.2,
      windSpeedMps: 12,
      gain: AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorObsidianSteppeStatus(true, wreckedSample).vacuumSilent).toBe(true);

    const submergedSample = buildObsidianSteppeSample({
      spec: basaltSpec,
      pos: { ts0: 0, s: 0, u: 0, h: -4 },
      groundH: -5,
      aglM: 1,
      heightM: -4,
      daylight: 0.4,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(submergedSample.steppePresence).toBe(0);

    // 3. Live controller wiring: lazy unlock -> ambience bus, weather/wind sync, arch-rise column resonance, cave occlusion -> emergence arrival shard clink, reducedMotion, ring swap & fallback.
    const harness = createFakeApp(basaltSpec);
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
    const steppeUpdates: Array<Readonly<ObsidianSteppeSampleInput>> = [];
    const shardCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    const columnCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    let steppeDest: AudioNode | null = null;
    let steppeResets = 0;
    let steppeStops = 0;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => fakeNowMs,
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
      startObsidianSteppe: (_ctx, dest, options): ObsidianSteppeHandle => {
        steppeDest = dest;
        const cur = mergeObsidianSteppeSample(emptyObsidianSteppeSample(), options.initialSample);
        let curTargets = computeObsidianSteppeTargets(cur);
        steppeUpdates.push({ ...cur });
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            if (patch) {
              mergeObsidianSteppeSample(cur, patch);
              curTargets = computeObsidianSteppeTargets(cur);
              steppeUpdates.push({ ...cur });
            }
            return curTargets;
          },
          triggerShardClink(strength = 0.72, pan = 0, pitchScale = 1) {
            shardCalls.push({ strength, pan, pitchScale });
          },
          triggerColumnResonance(strength = 0.74, pan = 0, pitchScale = 1) {
            columnCalls.push({ strength, pan, pitchScale });
          },
          reset() {
            steppeResets += 1;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            shardCount: shardCalls.length,
            columnCount: columnCalls.length,
            harpEnv: 0,
            humEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            steppeStops += 1;
          },
        };
      },
    });

    expect(ctrl.obsidianSteppe).toBeNull();
    expect(ctrl.getStatus().obsidianSteppe.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.obsidianSteppe).not.toBeNull();
    expect(steppeDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().obsidianSteppe.active).toBe(true);
    expect(ctrl.getStatus().obsidianSteppe.mode).toBe('basalt-harp');
    expect(ctrl.getStatus().obsidianSteppe.steppePresence).toBeGreaterThan(0.8);

    // Live weather wind updates modulate basalt wind-harps & sub-hum.
    winTarget.emit('arcward:weather', {
      windSpeedMps: 16,
      stormIntensity: 0.4,
      precipKind: 'rain',
    });
    expect(ctrl.getStatus().obsidianSteppe.windSpeedMps).toBe(16);
    expect(ctrl.getStatus().obsidianSteppe.harpLevel).toBeGreaterThan(0);
    expect(ctrl.getStatus().obsidianSteppe.humLevel).toBeGreaterThan(0);

    // Earned arch-rise bloom inside active basalt steppe triggers column resonance!
    expect(ctrl.triggerBloom('arch-rise')).toBe(true);
    expect(columnCalls.length).toBe(1);

    // Entering an underground cave damps steppe presence; emerging back onto basalt columns fires arrival shard clink!
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0.95,
      depthBelowM: 40,
      dripActivity: 0.8,
      caveTheme: 'lava-tube',
    });
    expect(ctrl.getStatus().obsidianSteppe.steppePresence).toBeLessThan(0.2);

    fakeNowMs += AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS + 1_000;
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0,
      depthBelowM: 0,
      dripActivity: 0,
    });
    expect(ctrl.getStatus().obsidianSteppe.steppePresence).toBeGreaterThan(0.8);
    expect(shardCalls.length).toBe(1);

    // Reduced-motion a11y event propagates immediately to obsidianSteppe.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, { reducedMotion: true });
    expect(steppeUpdates[steppeUpdates.length - 1]?.reducedMotion).toBe(true);

    // Ring swap resets cleanly and switches to airless vacuum silence.
    harness.swapRing(airlessSpec);
    expect(steppeResets).toBe(1);
    expect(ctrl.getStatus().obsidianSteppe.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().obsidianSteppe.harpLevel).toBe(0);

    ctrl.stop();
    expect(steppeStops).toBe(1);
    expect(ctrl.obsidianSteppe).toBeNull();
    expect(ctrl.getStatus().obsidianSteppe.active).toBe(false);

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
      startObsidianSteppe: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyObsidianSteppeSample(),
        targets: computeObsidianSteppeTargets(emptyObsidianSteppeSample()),
        setSample: () => computeObsidianSteppeTargets(emptyObsidianSteppeSample()),
        triggerShardClink() {},
        triggerColumnResonance() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          shardCount: 0,
          columnCount: 0,
          harpEnv: 0,
          humEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackCtrl.obsidianSteppe).toBeNull();
    expect(fallbackCtrl.getStatus().obsidianSteppe.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
