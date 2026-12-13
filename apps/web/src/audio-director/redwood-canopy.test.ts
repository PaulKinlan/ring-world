import {
  computeRedwoodCanopyTargets,
  createAudioDirector,
  emptyRedwoodCanopySample,
  mergeRedwoodCanopySample,
  type RedwoodCanopyHandle,
  type RedwoodCanopySampleInput,
} from '@arcward/audio';
import { describe, expect, it } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
  AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS,
  buildRedwoodCanopySample,
  resolveAudioDirectorRedwoodCanopyStatus,
  resolveRedwoodCanopyMode,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M3 redwood-canopy (19th worklet) into ambience bus on unlock, enforces Option B glass-bay & vacuum/wrecked silence, fires dawn canopy call & arrival drip, obeys reducedMotion & falls back cleanly', async () => {
    const redwoodSpec = makeSpec({
      generator: 'redwood-calderas-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const cloudForestSpec = makeSpec({
      generator: 'cloud-forest-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.25 },
    });
    const oneillDefaultedSpec = makeSpec({
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: undefined,
      circumferenceM: 12_000,
      oceanFraction: 0.35,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      generator: 'redwood-calderas-v1',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const wreckedSpec = makeSpec({
      generator: 'redwood-calderas-v1',
      condition: 'wrecked',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });

    // 1. Mode mapping across curated forest generators and non-forest generators.
    expect(resolveRedwoodCanopyMode(redwoodSpec)).toBe('redwood-grove');
    expect(resolveRedwoodCanopyMode(cloudForestSpec)).toBe('cloud-canopy');
    expect(resolveRedwoodCanopyMode({ generator: 'terraced-garden-v1' })).toBe('mist-ravine');
    expect(resolveRedwoodCanopyMode({ generator: 'karst-towers-v1' })).toBe('mist-ravine');
    expect(resolveRedwoodCanopyMode({ generator: 'ring-v1' })).toBe('timber-ridge');
    expect(resolveRedwoodCanopyMode({ generator: 'oneill-banded-v1' })).toBe('timber-ridge');
    expect(resolveRedwoodCanopyMode({ generator: 'volcanic-caldera-v1' })).toBeNull();

    // 2. Defaulted O'Neill Option B (`oneill-banded-v1` omitted `bands` -> 3L+3W) glass bay enforces exact 0.0000 silence.
    const glassSample = buildRedwoodCanopySample({
      spec: oneillDefaultedSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 4 },
      groundH: 4,
      aglM: 2,
      heightM: 6,
      daylight: 0.3,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const glassStatus = resolveAudioDirectorRedwoodCanopyStatus(true, glassSample);
    expect(glassStatus.inOptionBWindow).toBe(true);
    expect(glassStatus.optionBSilent).toBe(true);
    expect(glassStatus.canopyDensity).toBe(0);
    expect(glassStatus.needleLevel).toBe(0);
    expect(glassStatus.trunkLevel).toBe(0);

    // Vacuum & wrecked rings enforce exact 0.0000 silence; submerged / high-AGL / deep-cave roll off cleanly.
    const vacSample = buildRedwoodCanopySample({
      spec: airlessSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      groundH: 10,
      aglM: 2,
      heightM: 12,
      daylight: 0.2,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorRedwoodCanopyStatus(true, vacSample).vacuumSilent).toBe(true);

    const wreckedSample = buildRedwoodCanopySample({
      spec: wreckedSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      groundH: 10,
      aglM: 2,
      heightM: 12,
      daylight: 0.2,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorRedwoodCanopyStatus(true, wreckedSample).vacuumSilent).toBe(true);

    const submergedSample = buildRedwoodCanopySample({
      spec: redwoodSpec,
      pos: { ts0: 0, s: 0, u: 0, h: -4 },
      groundH: -5,
      aglM: 1,
      heightM: -4,
      daylight: 0.4,
      windSpeedMps: 6,
      gain: AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(submergedSample.canopyDensity).toBe(0);

    // 3. Live controller wiring: lazy unlock -> ambience bus, weather/wind sync, dawn canopy call, cave occlusion, ring swap & fallback.
    const harness = createFakeApp(redwoodSpec);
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
    const redwoodUpdates: Array<Readonly<RedwoodCanopySampleInput>> = [];
    const dripCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    const callCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    let redwoodDest: AudioNode | null = null;
    let redwoodResets = 0;
    let redwoodStops = 0;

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
      startRedwoodCanopy: (_ctx, dest, options): RedwoodCanopyHandle => {
        redwoodDest = dest;
        const cur = mergeRedwoodCanopySample(emptyRedwoodCanopySample(), options.initialSample);
        let curTargets = computeRedwoodCanopyTargets(cur);
        redwoodUpdates.push({ ...cur });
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
              mergeRedwoodCanopySample(cur, patch);
              curTargets = computeRedwoodCanopyTargets(cur);
              redwoodUpdates.push({ ...cur });
            }
            return curTargets;
          },
          triggerNeedleDrip(strength = 0.72, pan = 0, pitchScale = 1) {
            dripCalls.push({ strength, pan, pitchScale });
          },
          triggerCanopyCall(strength = 0.74, pan = 0, pitchScale = 1) {
            callCalls.push({ strength, pan, pitchScale });
          },
          reset() {
            redwoodResets += 1;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            dripCount: dripCalls.length,
            callCount: callCalls.length,
            needleEnv: 0,
            trunkEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            redwoodStops += 1;
          },
        };
      },
    });

    expect(ctrl.redwoodCanopy).toBeNull();
    expect(ctrl.getStatus().redwoodCanopy.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.redwoodCanopy).not.toBeNull();
    expect(redwoodDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().redwoodCanopy.active).toBe(true);
    expect(ctrl.getStatus().redwoodCanopy.mode).toBe('redwood-grove');
    expect(ctrl.getStatus().redwoodCanopy.needleLevel).toBeGreaterThan(0);

    // Live weather wind updates modulate redwood canopy wind & timber sway.
    winTarget.emit('arcward:weather', {
      windSpeedMps: 14,
      stormIntensity: 0.6,
      precipKind: 'rain',
    });
    expect(ctrl.getStatus().redwoodCanopy.windSpeedMps).toBe(14);
    expect(ctrl.getStatus().redwoodCanopy.trunkLevel).toBeGreaterThan(0);

    // Earned dawn bloom inside active redwood canopy triggers a canopy call!
    expect(ctrl.triggerBloom('dawn')).toBe(true);
    expect(callCalls.length).toBe(1);

    // Entering an underground cave damps canopy density; emerging back into the redwood grove fires arrival needle drip!
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0.95,
      depthBelowM: 40,
      dripActivity: 0.8,
      caveTheme: 'root-hall',
    });
    expect(ctrl.getStatus().redwoodCanopy.canopyDensity).toBeLessThan(0.2);

    fakeNowMs += AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS + 1_000;
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0,
      depthBelowM: 0,
      dripActivity: 0,
    });
    expect(ctrl.getStatus().redwoodCanopy.canopyDensity).toBeGreaterThan(0.8);
    expect(dripCalls.length).toBe(1);

    // Reduced-motion a11y event propagates immediately to redwoodCanopy.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, { reducedMotion: true });
    expect(redwoodUpdates[redwoodUpdates.length - 1]?.reducedMotion).toBe(true);

    // Ring swap resets cleanly and switches to airless vacuum silence.
    harness.swapRing(airlessSpec);
    expect(redwoodResets).toBe(1);
    expect(ctrl.getStatus().redwoodCanopy.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().redwoodCanopy.needleLevel).toBe(0);

    ctrl.stop();
    expect(redwoodStops).toBe(1);
    expect(ctrl.redwoodCanopy).toBeNull();
    expect(ctrl.getStatus().redwoodCanopy.active).toBe(false);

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
      startRedwoodCanopy: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyRedwoodCanopySample(),
        targets: computeRedwoodCanopyTargets(emptyRedwoodCanopySample()),
        setSample: () => computeRedwoodCanopyTargets(emptyRedwoodCanopySample()),
        triggerNeedleDrip() {},
        triggerCanopyCall() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          dripCount: 0,
          callCount: 0,
          needleEnv: 0,
          trunkEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackCtrl.redwoodCanopy).toBeNull();
    expect(fallbackCtrl.getStatus().redwoodCanopy.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
