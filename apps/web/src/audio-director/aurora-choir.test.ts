import {
  type AuroraChoirHandle,
  type AuroraChoirSampleInput,
  computeAuroraChoirTargets,
  createAudioDirector,
  emptyAuroraChoirSample,
  mergeAuroraChoirSample,
} from '@arcward/audio';
import type { LightSample } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { attachAudioDirector, type LightModuleLike } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
  AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS,
  buildAuroraChoirSample,
  resolveAudioDirectorAuroraChoirStatus,
  resolveAuroraChoirMode,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M3/M6 aurora-choir (17th worklet) into ambience bus on unlock, transmits through Option B skylights, fires eclipse chime & corona glint, obeys vacuum/wrecked silence & falls back cleanly', async () => {
    const fjordSpec = makeSpec({
      generator: 'bioluminescent-fjords-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      widthM: 20_000,
    });
    const oneillDefaultedSpec = makeSpec({
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: undefined,
      circumferenceM: 12_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const wreckedSpec = makeSpec({
      condition: 'wrecked',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });

    // Mode classification across eclipse, Builders' Gate / orbital, bioluminescent fjords & polar curtain.
    expect(resolveAuroraChoirMode({ spec: fjordSpec, eclipseDepth: 0.6 })).toBe('eclipse-corona');
    expect(
      resolveAuroraChoirMode({ spec: fjordSpec, eclipseDepth: 0, buildersGateProximity: 0.5 }),
    ).toBe('relay-harmonic');
    expect(resolveAuroraChoirMode({ spec: fjordSpec, eclipseDepth: 0 })).toBe('fjord-phosphor');
    expect(resolveAuroraChoirMode({ spec: oneillDefaultedSpec, eclipseDepth: 0 })).toBe(
      'polar-curtain',
    );

    // Defaulted O'Neill Option B (`oneill-banded-v1` omitted `bands` -> 3L+3W): skylight bay transmits sky choir (1.15x).
    const skylightSample = buildAuroraChoirSample({
      spec: oneillDefaultedSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 10 },
      daylight: 0.1,
      eclipse: 0,
      altitudeM: 10,
      gain: AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const skylightStatus = resolveAudioDirectorAuroraChoirStatus(true, skylightSample);
    expect(skylightStatus.inOptionBWindow).toBe(true);
    expect(skylightStatus.windowTransmission).toBeCloseTo(1.15, 2);
    expect(skylightStatus.choirLevel).toBeGreaterThan(0);

    // Land strip under the same O'Neill ring uses 1.0x transmission.
    const landStripSample = buildAuroraChoirSample({
      spec: oneillDefaultedSpec,
      pos: { ts0: 0, s: 500, u: 0, h: 10 },
      daylight: 0.1,
      eclipse: 0,
      altitudeM: 10,
      gain: AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorAuroraChoirStatus(true, landStripSample).inOptionBWindow).toBe(
      false,
    );
    expect(resolveAudioDirectorAuroraChoirStatus(true, landStripSample).windowTransmission).toBe(1);

    // Serene midday stays silent; vacuum & wrecked rings enforce exact 0.0000 silence.
    const middaySample = buildAuroraChoirSample({
      spec: fjordSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      daylight: 1,
      eclipse: 0,
      altitudeM: 10,
      gain: AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(middaySample.auroraIntensity).toBe(0);
    expect(resolveAudioDirectorAuroraChoirStatus(true, middaySample).choirLevel).toBe(0);

    const vacSample = buildAuroraChoirSample({
      spec: airlessSpec,
      pos: { ts0: 0, s: 0, u: 8_000, h: 100 },
      daylight: 0,
      eclipse: 0.9,
      altitudeM: 100,
      gain: AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorAuroraChoirStatus(true, vacSample).vacuumSilent).toBe(true);
    expect(resolveAudioDirectorAuroraChoirStatus(true, vacSample).choirLevel).toBe(0);

    const wreckedSample = buildAuroraChoirSample({
      spec: wreckedSpec,
      pos: { ts0: 0, s: 0, u: 8_000, h: 100 },
      daylight: 0,
      eclipse: 0.9,
      altitudeM: 100,
      gain: AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorAuroraChoirStatus(true, wreckedSample).vacuumSilent).toBe(true);
    expect(resolveAudioDirectorAuroraChoirStatus(true, wreckedSample).choirLevel).toBe(0);

    // Live controller integration: lazy unlock, ambience bus, eclipse chime, corona glint, gate & cave occlusion.
    const harness = createFakeApp(fjordSpec);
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
    let fakeSunVis = 1;
    let fakeSkyLit = 1;
    const fakeLight: LightModuleLike = {
      createLightSample: () =>
        ({
          sunVisible: 1,
          skyLight: 1,
          sunDir: [0, 1, 0],
          sunColor: [1, 1, 1],
          ambientColor: [0.2, 0.2, 0.3],
        }) as unknown as LightSample,
      lightAtInto: (_spec, _s, _u, _t, out) => {
        out.sunVisible = fakeSunVis;
        out.skyLight = fakeSkyLit;
        return out;
      },
    };

    const auroraUpdates: Array<Readonly<AuroraChoirSampleInput>> = [];
    const glintCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    const chimeCalls: Array<{ strength: number; pan: number }> = [];
    let auroraDest: AudioNode | null = null;
    let auroraResets = 0;
    let auroraStops = 0;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => fakeNowMs,
      pollMs: 0,
      lightMod: fakeLight,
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
      startAuroraChoir: (_ctx, dest, options): AuroraChoirHandle => {
        auroraDest = dest;
        const cur = mergeAuroraChoirSample(emptyAuroraChoirSample(), options.initialSample);
        let curTargets = computeAuroraChoirTargets(cur);
        auroraUpdates.push({ ...cur });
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
              mergeAuroraChoirSample(cur, patch);
              curTargets = computeAuroraChoirTargets(cur);
              auroraUpdates.push({ ...cur });
            }
            return curTargets;
          },
          triggerCoronaGlint(strength = 0.75, pan = 0, pitchScale = 1) {
            glintCalls.push({ strength, pan, pitchScale });
          },
          triggerEclipseChime(strength = 0.85, pan = 0) {
            chimeCalls.push({ strength, pan });
          },
          reset() {
            auroraResets += 1;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            glintCount: glintCalls.length,
            chimeCount: chimeCalls.length,
            choirEnv: 0,
            whisperEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            auroraStops += 1;
          },
        };
      },
    });

    // Not started before gesture unlock.
    expect(ctrl.auroraChoir).toBeNull();
    expect(ctrl.getStatus().auroraChoir.active).toBe(false);

    // Unlock lazily starts aurora-choir routed into ambience bus; midday stays quiet.
    ctrl.unlock();
    expect(ctrl.auroraChoir).not.toBeNull();
    expect(auroraDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().auroraChoir.active).toBe(true);
    expect(ctrl.getStatus().auroraChoir.choirLevel).toBe(0);

    // Sunlit -> shadow-square eclipse transition switches to `eclipse-corona`, fires glint + eclipse chime!
    fakeNowMs += AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS + 1_000;
    fakeSunVis = 0.05;
    fakeSkyLit = 0.35;
    ctrl.sampleNow();
    expect(ctrl.getStatus().auroraChoir.mode).toBe('eclipse-corona');
    expect(ctrl.getStatus().auroraChoir.eclipseDepth).toBeGreaterThan(0.8);
    expect(ctrl.getStatus().auroraChoir.choirLevel).toBeGreaterThan(0);
    expect(chimeCalls.length).toBe(1);
    expect(glintCalls.length).toBe(1);

    // Cooldown prevents spamming corona glint on rapid subsequent polls.
    fakeNowMs += 2_000;
    ctrl.sampleNow();
    expect(glintCalls.length).toBe(1);

    // Deep underground cave occlusion damps skyward aurora intensity.
    const openAuroraIntensity = ctrl.getStatus().auroraChoir.auroraIntensity;
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0.95,
      depthBelowM: 90,
      dripActivity: 0.7,
      caveTheme: 'root-hall',
    });
    expect(ctrl.getStatus().auroraChoir.auroraIntensity).toBeLessThan(openAuroraIntensity * 0.25);

    // Emerge back to night surface + Builders' Gate approach switches to `relay-harmonic` when eclipse clears.
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0,
      depthBelowM: 0,
      dripActivity: 0,
    });
    fakeSunVis = 0.2;
    fakeSkyLit = 0.04;
    ctrl.sampleNow();
    docTarget.emit('arcward:system-space-render', {
      active: true,
      gateApproach01: 0.72,
    });
    expect(ctrl.getStatus().auroraChoir.mode).toBe('relay-harmonic');

    // Dormant system-space clears `gateApproach01`, returning to `fjord-phosphor`.
    docTarget.emit('arcward:system-space-render', { active: false });
    expect(ctrl.getStatus().auroraChoir.mode).toBe('fjord-phosphor');

    // Mute drops gain to 0; ring swap resets and reflects vacuum silence.
    ctrl.setMuted(true);
    expect(auroraUpdates[auroraUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    harness.swapRing(airlessSpec);
    expect(auroraResets).toBe(1);
    expect(ctrl.getStatus().auroraChoir.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().auroraChoir.choirLevel).toBe(0);

    ctrl.stop();
    expect(auroraStops).toBe(1);
    expect(ctrl.auroraChoir).toBeNull();
    expect(ctrl.getStatus().auroraChoir.active).toBe(false);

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
      startAuroraChoir: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyAuroraChoirSample(),
        targets: computeAuroraChoirTargets(emptyAuroraChoirSample()),
        setSample: () => computeAuroraChoirTargets(emptyAuroraChoirSample()),
        triggerCoronaGlint() {},
        triggerEclipseChime() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          glintCount: 0,
          chimeCount: 0,
          choirEnv: 0,
          whisperEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackCtrl.auroraChoir).toBeNull();
    expect(fallbackCtrl.getStatus().auroraChoir.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
