import {
  computeExcavationBedTargets,
  createAudioDirector,
  type ExcavationBedHandle,
  type ExcavationBedSampleInput,
  type ExcavationStratum,
  emptyExcavationBedSample,
  mergeExcavationBedSample,
} from '@arcward/audio';
import { describe, expect, it } from 'vitest';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
  buildExcavationBedSample,
  EXCAVATION_ACTIVITY_DECAY_MS,
  normalizeDigStratum,
  resolveAudioDirectorExcavationStatus,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M5 excavation-bed (15th worklet) to arcward:dig-salvage-yield, Option B glass guard, idle decay & vacuum honesty', async () => {
    const temperateSpec = makeSpec({
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 0.95], haze: 0.2 },
    });
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });

    // 1. Live kebab-case stratum normalization & pure vacuum-honest sample/status mapping.
    expect(normalizeDigStratum('builder-alloy')).toBe('builderAlloy');
    expect(normalizeDigStratum('builderAlloy')).toBe('builderAlloy');
    expect(normalizeDigStratum('basalt')).toBe('basalt');
    expect(normalizeDigStratum('calcite')).toBe('calcite');
    expect(normalizeDigStratum('unknown')).toBe('soil');

    const alloySample = buildExcavationBedSample({
      spec: temperateSpec,
      stratum: 'builder-alloy',
      digIntensity: 0.85,
      depthM: 22,
      gain: AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const alloyStatus = resolveAudioDirectorExcavationStatus(true, alloySample);
    expect(alloyStatus.stratum).toBe('builderAlloy');
    expect(alloyStatus.inVacuum).toBe(false);
    expect(alloyStatus.surfaceCrunch).toBeGreaterThan(0.3);
    expect(alloyStatus.airborneDust).toBeGreaterThan(0.05);
    expect(alloyStatus.alloyShimmer).toBeGreaterThan(0.3);

    const vacSample = buildExcavationBedSample({
      spec: airlessSpec,
      stratum: 'builder-alloy',
      digIntensity: 0.85,
      depthM: 22,
      gain: AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const vacStatus = resolveAudioDirectorExcavationStatus(true, vacSample);
    expect(vacStatus.inVacuum).toBe(true);
    expect(vacStatus.airborneDust).toBe(0);
    expect(vacStatus.solidConduct).toBeGreaterThan(0.1);
    expect(vacStatus.alloyShimmer).toBeGreaterThan(0.1);

    // 2. Live AudioDirector wiring: footsteps bus routing, arcward:dig-salvage-yield doc->win dedup,
    // Option B glass-guard ping, idle decay on sampleNow(), mute, ring swap & clean teardown.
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
    let fakeNow = 10_000;
    const director = createAudioDirector({
      createContext: () => fakeCtx,
      nowMs: () => fakeNow,
    });
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const harness = createFakeApp(temperateSpec);

    const excUpdates: ExcavationBedSampleInput[] = [];
    const burstCalls: Array<{ stratum: ExcavationStratum; strength: number; pan: number }> = [];
    const glassCalls: Array<{ strength: number; pan: number }> = [];
    let excDest: AudioNode | null = null;
    let excResets = 0;
    let excStops = 0;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => fakeNow,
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
      startExcavation: (_ctx, dest, opts): ExcavationBedHandle => {
        excDest = dest;
        const cur = mergeExcavationBedSample(emptyExcavationBedSample(), opts.initialSample);
        let curTargets = computeExcavationBedTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            excUpdates.push(patch);
            mergeExcavationBedSample(cur, patch);
            curTargets = computeExcavationBedTargets(cur);
            return curTargets;
          },
          triggerFractureBurst(stratum = 'soil', strength = 0.78, pan = 0) {
            burstCalls.push({ stratum, strength, pan });
          },
          triggerGlassGuardPing(strength = 0.85, pan = 0) {
            glassCalls.push({ strength, pan });
          },
          reset() {
            excResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            burstCount: burstCalls.length,
            glassGuardCount: glassCalls.length,
            crunchEnv: 0,
            dustEnv: 0,
            alloyEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            excStops++;
          },
        };
      },
    });

    expect(ctrl.excavation).toBeNull();
    expect(ctrl.getStatus().excavation.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.excavation).not.toBeNull();
    expect(excDest).toBe(director.categoryInput('footsteps'));
    expect(ctrl.getStatus().excavation.active).toBe(true);
    expect(ctrl.getStatus().excavation.digIntensity).toBe(0);

    // Live kebab-case `builder-alloy` dig yield (doc -> win deduplicated) fires 1 fracture burst.
    const yieldEv = {
      type: 'arcward:dig-salvage-yield',
      detail: {
        ringKey: 'test-ring',
        stratum: 'builder-alloy',
        depthBelowSurfaceM: 21.5,
        excavatedVolumeM3: 3.2,
        soil: 0,
        basalt: 1,
        calcite: 0,
        builderAlloy: 2,
        pos: { ts0: 0, s: 10, u: 0, h: -21.5 },
      },
    } as unknown as Event;
    docTarget.dispatchEvent(yieldEv);
    winTarget.dispatchEvent(yieldEv);
    expect(ctrl.getStatus().excavation.stratum).toBe('builderAlloy');
    expect(ctrl.getStatus().excavation.depthM).toBeCloseTo(21.5, 1);
    expect(ctrl.getStatus().excavation.digIntensity).toBeGreaterThan(0.7);
    expect(ctrl.getStatus().excavation.alloyShimmer).toBeGreaterThan(0.2);
    expect(burstCalls.length).toBe(1);
    expect(burstCalls[0]?.stratum).toBe('builderAlloy');

    // Live Option B glass-bay refusal (`lastReason: 'option-b-window'`, doc -> win deduped) fires 1 glass-guard ping.
    const glassEv = {
      type: 'arcward:digging-state',
      detail: {
        active: true,
        panelOpen: true,
        lastReason: 'option-b-window',
        lastMessage: 'Hull Glass Protected',
      },
    } as unknown as Event;
    docTarget.dispatchEvent(glassEv);
    winTarget.dispatchEvent(glassEv);
    expect(glassCalls.length).toBe(1);

    // Sticky `lastReason: 'option-b-window'` UI updates (HUD panelOpen toggle, tool switch, inactive) must NOT spuriously ping.
    docTarget.emit('arcward:digging-state', {
      active: true,
      panelOpen: false,
      lastReason: 'option-b-window',
      lastMessage: 'Hull Glass Protected',
    });
    docTarget.emit('arcward:digging-state', {
      active: true,
      panelOpen: false,
      lastReason: 'option-b-window',
      lastMessage: 'Tool: scoop',
    });
    docTarget.emit('arcward:digging-state', {
      active: false,
      panelOpen: false,
      lastReason: 'option-b-window',
      lastMessage: 'Hull Glass Protected',
    });
    expect(glassCalls.length).toBe(1);

    // A genuine repeated Q-key glass-bay refusal (panelOpen unchanged, glass message) DOES ping again.
    docTarget.emit('arcward:digging-state', {
      active: true,
      panelOpen: false,
      lastReason: 'option-b-window',
      lastMessage: 'Hull Glass Protected — Option B window bay',
    });
    expect(glassCalls.length).toBe(2);

    // Non-glass digging state reasons must NOT fire a glass-guard ping.
    docTarget.emit('arcward:digging-state', {
      active: true,
      panelOpen: false,
      lastReason: 'cadence',
    });
    expect(glassCalls.length).toBe(2);

    // Idle decay after EXCAVATION_ACTIVITY_DECAY_MS settles digIntensity back to 0.
    fakeNow += EXCAVATION_ACTIVITY_DECAY_MS + 100;
    ctrl.sampleNow();
    expect(ctrl.getStatus().excavation.digIntensity).toBe(0);
    expect(ctrl.getStatus().excavation.surfaceCrunch).toBe(0);

    // Mute drops gain to 0; ring swap resets cleanly and reflects airless vacuum.
    ctrl.setMuted(true);
    expect(excUpdates[excUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    harness.swapRing(airlessSpec);
    expect(excResets).toBe(1);
    expect(ctrl.getStatus().excavation.airDensity).toBe(0);
    expect(ctrl.getStatus().excavation.inVacuum).toBe(true);

    ctrl.stop();
    expect(excStops).toBe(1);
    expect(ctrl.excavation).toBeNull();
    expect(ctrl.getStatus().excavation.active).toBe(false);

    // Rejected AudioWorklet ready falls back gracefully.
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
      startExcavation: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyExcavationBedSample(),
        targets: computeExcavationBedTargets(emptyExcavationBedSample()),
        setSample: () => computeExcavationBedTargets(emptyExcavationBedSample()),
        triggerFractureBurst() {},
        triggerGlassGuardPing() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          burstCount: 0,
          glassGuardCount: 0,
          crunchEnv: 0,
          dustEnv: 0,
          alloyEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await new Promise((r) => setTimeout(r, 10));
    expect(fallbackCtrl.excavation).toBeNull();
    expect(fallbackCtrl.getStatus().excavation.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
