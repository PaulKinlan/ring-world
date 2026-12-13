import {
  computeTidalEstuaryTargets,
  createAudioDirector,
  emptyTidalEstuarySample,
  mergeTidalEstuarySample,
  type TidalEstuaryHandle,
  type TidalEstuarySampleInput,
} from '@arcward/audio';
import { describe, expect, it } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS,
  AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
  buildTidalEstuarySample,
  resolveAudioDirectorTidalEstuaryStatus,
  resolveTidalEstuaryMode,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M3 tidal-estuary (18th worklet) into ambience bus on unlock, enforces Option B glass-bay & vacuum/wrecked silence, fires dawn marsh call & arrival bubble, obeys reducedMotion & falls back cleanly', async () => {
    const mangroveSpec = makeSpec({
      generator: 'mangrove-deltas-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const cenoteSpec = makeSpec({
      generator: 'limestone-cenotes-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const oneillDefaultedSpec = makeSpec({
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: undefined,
      circumferenceM: 12_000,
      oceanFraction: 0.45,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      generator: 'mangrove-deltas-v1',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const wreckedSpec = makeSpec({
      generator: 'mangrove-deltas-v1',
      condition: 'wrecked',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });

    // 1. Mode mapping across curated wetland generators and non-wetland generators.
    expect(resolveTidalEstuaryMode(mangroveSpec)).toBe('mangrove-delta');
    expect(resolveTidalEstuaryMode(cenoteSpec)).toBe('cenote-basin');
    expect(resolveTidalEstuaryMode({ generator: 'braided-delta-v1' })).toBe('tidal-flats');
    expect(resolveTidalEstuaryMode({ generator: 'coral-atoll-v1' })).toBe('salt-marsh');
    expect(resolveTidalEstuaryMode({ generator: 'volcanic-caldera-v1' })).toBeNull();

    // 2. Defaulted O'Neill Option B (`oneill-banded-v1` omitted `bands` -> 3L+3W) glass bay enforces exact 0.0000 silence.
    const glassSample = buildTidalEstuarySample({
      spec: oneillDefaultedSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 4 },
      groundH: 4,
      aglM: 2,
      heightM: 6,
      daylight: 0.3,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const glassStatus = resolveAudioDirectorTidalEstuaryStatus(true, glassSample);
    expect(glassStatus.inOptionBWindow).toBe(true);
    expect(glassStatus.optionBSilent).toBe(true);
    expect(glassStatus.wetlandPresence).toBe(0);
    expect(glassStatus.tideLevel).toBe(0);

    // Vacuum & wrecked rings enforce exact 0.0000 silence; submerged / high-AGL / deep-cave roll off cleanly.
    const vacSample = buildTidalEstuarySample({
      spec: airlessSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.2,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorTidalEstuaryStatus(true, vacSample).vacuumSilent).toBe(true);

    const wreckedSample = buildTidalEstuarySample({
      spec: wreckedSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.2,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorTidalEstuaryStatus(true, wreckedSample).vacuumSilent).toBe(true);

    const submergedSample = buildTidalEstuarySample({
      spec: mangroveSpec,
      pos: { ts0: 0, s: 0, u: 0, h: -4 },
      groundH: -5,
      aglM: 1,
      heightM: -4,
      daylight: 0.4,
      windSpeedMps: 6,
      gain: AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(submergedSample.wetlandPresence).toBe(0);

    // 3. Live controller wiring: lazy unlock -> ambience bus, weather/wind sync, dawn marsh call, cave occlusion, ring swap & fallback.
    const harness = createFakeApp(mangroveSpec);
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
    const tidalUpdates: Array<Readonly<TidalEstuarySampleInput>> = [];
    const bubbleCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    const callCalls: Array<{ strength: number; pan: number; pitchScale: number }> = [];
    let tidalDest: AudioNode | null = null;
    let tidalResets = 0;
    let tidalStops = 0;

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
      startTidalEstuary: (_ctx, dest, options): TidalEstuaryHandle => {
        tidalDest = dest;
        const cur = mergeTidalEstuarySample(emptyTidalEstuarySample(), options.initialSample);
        let curTargets = computeTidalEstuaryTargets(cur);
        tidalUpdates.push({ ...cur });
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
              mergeTidalEstuarySample(cur, patch);
              curTargets = computeTidalEstuaryTargets(cur);
              tidalUpdates.push({ ...cur });
            }
            return curTargets;
          },
          triggerMudBubble(strength = 0.75, pan = 0, pitchScale = 1) {
            bubbleCalls.push({ strength, pan, pitchScale });
          },
          triggerMarshCall(strength = 0.7, pan = 0, pitchScale = 1) {
            callCalls.push({ strength, pan, pitchScale });
          },
          reset() {
            tidalResets += 1;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            bubbleCount: bubbleCalls.length,
            callCount: callCalls.length,
            tideEnv: 0,
            reedEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            tidalStops += 1;
          },
        };
      },
    });

    expect(ctrl.tidalEstuary).toBeNull();
    expect(ctrl.getStatus().tidalEstuary.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.tidalEstuary).not.toBeNull();
    expect(tidalDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().tidalEstuary.active).toBe(true);
    expect(ctrl.getStatus().tidalEstuary.mode).toBe('mangrove-delta');
    expect(ctrl.getStatus().tidalEstuary.tideLevel).toBeGreaterThan(0);

    // Live weather wind updates modulate tidal-estuary reed wind & surge.
    winTarget.emit('arcward:weather', {
      windSpeedMps: 14,
      stormIntensity: 0.6,
      precipKind: 'rain',
    });
    expect(ctrl.getStatus().tidalEstuary.windSpeedMps).toBe(14);
    expect(ctrl.getStatus().tidalEstuary.reedLevel).toBeGreaterThan(0);

    // Earned dawn bloom inside active wetland triggers a marsh call!
    expect(ctrl.triggerBloom('dawn')).toBe(true);
    expect(callCalls.length).toBe(1);

    // Entering an underground cave damps wetland presence; emerging back onto the mangrove shoreline fires arrival mud bubble!
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0.95,
      depthBelowM: 40,
      dripActivity: 0.8,
      caveTheme: 'root-hall',
    });
    expect(ctrl.getStatus().tidalEstuary.wetlandPresence).toBeLessThan(0.2);

    fakeNowMs += AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS + 1_000;
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0,
      depthBelowM: 0,
      dripActivity: 0,
    });
    expect(ctrl.getStatus().tidalEstuary.wetlandPresence).toBeGreaterThan(0.8);
    expect(bubbleCalls.length).toBe(1);

    // Reduced-motion a11y event propagates immediately to tidalEstuary.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, { reducedMotion: true });
    expect(tidalUpdates[tidalUpdates.length - 1]?.reducedMotion).toBe(true);

    // Ring swap resets cleanly and switches to airless vacuum silence.
    harness.swapRing(airlessSpec);
    expect(tidalResets).toBe(1);
    expect(ctrl.getStatus().tidalEstuary.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().tidalEstuary.tideLevel).toBe(0);

    ctrl.stop();
    expect(tidalStops).toBe(1);
    expect(ctrl.tidalEstuary).toBeNull();
    expect(ctrl.getStatus().tidalEstuary.active).toBe(false);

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
      startTidalEstuary: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyTidalEstuarySample(),
        targets: computeTidalEstuaryTargets(emptyTidalEstuarySample()),
        setSample: () => computeTidalEstuaryTargets(emptyTidalEstuarySample()),
        triggerMudBubble() {},
        triggerMarshCall() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          bubbleCount: 0,
          callCount: 0,
          tideEnv: 0,
          reedEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackCtrl.tidalEstuary).toBeNull();
    expect(fallbackCtrl.getStatus().tidalEstuary.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
