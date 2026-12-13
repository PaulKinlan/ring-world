import {
  type CaveDripHandle,
  type CaveDripSampleInput,
  computeCaveDripTargets,
  createAudioDirector,
  emptyCaveDripSample,
  mergeCaveDripSample,
} from '@arcward/audio';
import { describe, expect, it } from 'vitest';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
  buildCaveDripSample,
  normalizeCaveAcousticTheme,
  resolveAudioDirectorCaveDripStatus,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M3 cave-drip (16th worklet) into ambience bus on unlock, bridges underground-cave-acoustics & caves-hud, enforces Option B & vacuum silence, triggers drip/rockfall & falls back cleanly', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;
    const openSpec = makeSpec({
      name: 'karst-ring',
      generator: 'limestone-cenotes-v1',
      ends: 'rim',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const bandedSpec = makeSpec({
      name: 'oneill-cave-banded',
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: 3,
      circumferenceM: circM,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      name: 'airless-cave-ring',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });

    // 1. Pure theme normalization across live worldgen tokens & generator fallbacks.
    expect(normalizeCaveAcousticTheme('undercroft', 'cavern')).toBe('metal-vault');
    expect(normalizeCaveAcousticTheme('root-hall', 'undercroft')).toBe('metal-vault');
    expect(normalizeCaveAcousticTheme('ice-hollow')).toBe('ice-grotto');
    expect(normalizeCaveAcousticTheme('sea-cave')).toBe('karst-cenote');
    expect(normalizeCaveAcousticTheme('ember-tube')).toBe('ember-tube');
    expect(normalizeCaveAcousticTheme(null, null, 'volcanic-caldera-v1')).toBe('ember-tube');
    expect(normalizeCaveAcousticTheme(null, null, 'glacial-icecap-v1')).toBe('ice-grotto');
    expect(normalizeCaveAcousticTheme(null, null, 'mangrove-deltas-v1')).toBe('root-hall');
    expect(normalizeCaveAcousticTheme(null, null, 'oneill-banded-v1')).toBe('metal-vault');
    expect(normalizeCaveAcousticTheme(null, null, 'limestone-cenotes-v1')).toBe('karst-cenote');

    // 2. Pure Option B glass-bay & airless vacuum honesty.
    const glassSample = buildCaveDripSample({
      spec: bandedSpec,
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: -20 },
      enclosure: 0.9,
      depthM: 25,
      wetness: 0.8,
      flooded: true,
      gain: AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const glassStatus = resolveAudioDirectorCaveDripStatus(true, glassSample);
    expect(glassStatus.inOptionBWindow).toBe(true);
    expect(glassStatus.enclosure).toBe(0);
    expect(glassStatus.cavernDraft).toBe(0);
    expect(glassStatus.dripRateHz).toBe(0);

    const vacSample = buildCaveDripSample({
      spec: airlessSpec,
      pos: { ts0: 0, s: 10, u: 0, h: -30 },
      enclosure: 0.95,
      depthM: 35,
      wetness: 0.9,
      gain: AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorCaveDripStatus(true, vacSample).vacuumSilent).toBe(true);

    // 3. Live AudioDirector controller wiring.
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
    const harness = createFakeApp(openSpec);
    let caveDest: AudioNode | null = null;
    const caveUpdates: Array<Readonly<CaveDripSampleInput>> = [];
    const dripCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    const rumbleCalls: Array<{ strength: number; pan: number }> = [];
    let caveResets = 0;
    let caveStops = 0;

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
      startSoaringWind: null,
      startExcavation: null,
      startCaveDrip: (_ctx, dest, options): CaveDripHandle => {
        caveDest = dest;
        const cur = mergeCaveDripSample(emptyCaveDripSample(), options.initialSample);
        let curTargets = computeCaveDripTargets(cur);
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
              caveUpdates.push(patch);
              mergeCaveDripSample(cur, patch);
              curTargets = computeCaveDripTargets(cur);
            }
            return curTargets;
          },
          triggerCaveDrip(strength = 0.8, pan = 0, pitchScale = 1) {
            dripCalls.push({ strength, pan, pitchScale });
          },
          triggerRockfallRumble(strength = 0.7, pan = 0) {
            rumbleCalls.push({ strength, pan });
          },
          reset() {
            caveResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            dripCount: dripCalls.length,
            rumbleCount: rumbleCalls.length,
            draftEnv: 0,
            humEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            caveStops++;
          },
        };
      },
    });

    expect(ctrl.caveDrip).toBeNull();
    expect(ctrl.getStatus().caveDrip.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.caveDrip).not.toBeNull();
    expect(caveDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().caveDrip.active).toBe(true);
    expect(ctrl.getStatus().caveDrip.cavernDraft).toBe(0);

    // Live `arcward:caves-hud` activates cave acoustics even before `underground-cave-acoustics`.
    docTarget.emit('arcward:caves-hud', {
      active: true,
      enclosure: 0.68,
      depthBelowM: 18,
      flooded: false,
      waterDepthM: 0.4,
    });
    expect(ctrl.getStatus().caveDrip.enclosure).toBeCloseTo(0.68, 2);
    expect(ctrl.getStatus().caveDrip.cavernDraft).toBeGreaterThan(0);

    // Dormant `arcward:caves-hud` (`active: false`) clears enclosure when underground-caves is absent.
    docTarget.emit('arcward:caves-hud', { active: false, enclosure: 0, depthBelowM: 0 });
    expect(ctrl.getStatus().caveDrip.enclosure).toBe(0);

    // Live `arcward:underground-cave-acoustics` (doc -> win deduped) sets Builders' Undercroft & fires 1 flooded drip.
    const caveEv = {
      type: 'arcward:underground-cave-acoustics',
      detail: {
        enclosure: 0.88,
        depthBelowM: 92,
        dripActivity: 0.75,
        caveTheme: 'undercroft',
        caveKind: 'undercroft',
        flooded: true,
      },
    } as unknown as Event;
    docTarget.dispatchEvent(caveEv);
    winTarget.dispatchEvent(caveEv);
    const liveStatus = ctrl.getStatus().caveDrip;
    expect(liveStatus.theme).toBe('metal-vault');
    expect(liveStatus.undercroft).toBe(1);
    expect(liveStatus.undercroftHum).toBeGreaterThan(0.2);
    expect(liveStatus.dripRateHz).toBeGreaterThan(0.2);
    expect(dripCalls.length).toBe(1);

    // Digging inside an enclosed cave fires a subterranean rockfall rumble impulse.
    docTarget.emit('arcward:dig-salvage-yield', {
      stratum: 'basalt',
      depthBelowSurfaceM: 92,
      excavatedVolumeM3: 2.4,
    });
    expect(rumbleCalls.length).toBe(1);

    // Dormant `caves-hud` must NOT clobber active `underground-cave-acoustics`.
    docTarget.emit('arcward:caves-hud', { active: false, enclosure: 0, depthBelowM: 0 });
    expect(ctrl.getStatus().caveDrip.enclosure).toBeCloseTo(0.88, 2);

    // Mute drops gain to 0; ring swap resets cleanly and reflects airless vacuum.
    ctrl.setMuted(true);
    expect(caveUpdates[caveUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    harness.swapRing(airlessSpec);
    expect(caveResets).toBe(1);
    expect(ctrl.getStatus().caveDrip.enclosure).toBe(0);
    expect(ctrl.getStatus().caveDrip.vacuumSilent).toBe(true);

    ctrl.stop();
    expect(caveStops).toBe(1);
    expect(ctrl.caveDrip).toBeNull();
    expect(ctrl.getStatus().caveDrip.active).toBe(false);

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
      startCaveDrip: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyCaveDripSample(),
        targets: computeCaveDripTargets(emptyCaveDripSample()),
        setSample: () => computeCaveDripTargets(emptyCaveDripSample()),
        triggerCaveDrip() {},
        triggerRockfallRumble() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          dripCount: 0,
          rumbleCount: 0,
          draftEnv: 0,
          humEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackCtrl.caveDrip).toBeNull();
    expect(fallbackCtrl.getStatus().caveDrip.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
