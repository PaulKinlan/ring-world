import {
  computeShelterHearthTargets,
  createAudioDirector,
  emptyShelterHearthSample,
  mergeShelterHearthSample,
  type ShelterHearthHandle,
  type ShelterHearthSampleInput,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
  buildShelterHearthSample,
  resolveAudioDirectorShelterStatus,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M5 shelter-hearth AudioWorklet to building-enclosure, gear-beacon-deployed, weather, vacuum, Option B & teardown', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const temperateSpec = makeSpec();
    const vacuumSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });
    const oneillOddSpec = makeSpec({
      ends: 'caps',
      bands: 3,
      circumferenceM: 12_000,
    });

    // Pure sample helper sanity: pressurized dome in vacuum keeps hearth/beacon audible with 0 muffled storm.
    const vacDome = buildShelterHearthSample({
      spec: vacuumSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      altitudeM: 12,
      enclosure: 0.9,
      hearthLit: true,
      hearthWarmth: 0.85,
      material: 'composite',
      beaconLit: true,
      pressurized: true,
      exteriorWindMps: 25,
      exteriorRain: 0.9,
      gain: AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const vacStatus = resolveAudioDirectorShelterStatus(true, vacDome);
    expect(vacStatus.airDensity).toBe(0);
    expect(vacStatus.emberBed).toBeGreaterThan(0.2);
    expect(vacStatus.beaconResonance).toBeGreaterThan(0.1);
    expect(vacStatus.muffledStorm).toBe(0);

    const harness = createFakeApp(temperateSpec);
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
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let shelterDest: AudioNode | null = null;
    const shelterUpdates: Array<Readonly<ShelterHearthSampleInput>> = [];
    let shelterResets = 0;
    let shelterStops = 0;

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
      startShelter: (_ctx, destination, options): ShelterHearthHandle => {
        shelterDest = destination;
        const cur = mergeShelterHearthSample(emptyShelterHearthSample(), options.initialSample);
        let curTargets = computeShelterHearthTargets(cur);
        if (options.initialSample) shelterUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            mergeShelterHearthSample(cur, patch);
            shelterUpdates.push({ ...patch });
            curTargets = computeShelterHearthTargets(cur);
            return curTargets;
          },
          triggerEmberPop() {},
          reset() {
            shelterResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeEmbers: 0,
            emberCount: 0,
            emberEnv: 0,
            stormEnv: 0,
            creakEnv: 0,
            beaconEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            shelterStops++;
          },
        };
      },
    });

    expect(ctrl.shelter).toBeNull();
    expect(ctrl.getStatus().shelter.active).toBe(false);
    expect(ctrl.getStatus().shelter.enclosure).toBe(0);

    ctrl.unlock();
    expect(ctrl.shelter).not.toBeNull();
    expect(shelterDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().shelter.active).toBe(true);
    expect(ctrl.getStatus().shelter.emberBed).toBe(0);

    // Entering an M5 timber shelter via `arcward:building-enclosure` ignites hearth, creaks & updates director enclosure.
    docTarget.emit('arcward:building-enclosure', {
      enclosure: 0.85,
      hearthWarmth: 0.9,
      dominantMaterial: 'timber',
    });
    expect(ctrl.getStatus().enclosure).toBeCloseTo(0.85, 2);
    expect(ctrl.getStatus().shelter.enclosure).toBeCloseTo(0.85, 2);
    expect(ctrl.getStatus().shelter.hearthLit).toBe(true);
    expect(ctrl.getStatus().shelter.material).toBe('timber');
    expect(ctrl.getStatus().shelter.emberBed).toBeGreaterThan(0.4);
    expect(ctrl.getStatus().shelter.structureCreak).toBeGreaterThan(0.1);

    // Exterior storm drums softly through the shelter roof (`muffledStorm > 0`, `stormCutoffHz < 500`).
    winTarget.emit('arcward:weather', {
      windSpeedMps: 20,
      intensity: 0.8,
      precipitation: 'rain',
    });
    expect(ctrl.getStatus().shelter.muffledStorm).toBeGreaterThan(0.25);
    expect(ctrl.getStatus().shelter.stormCutoffHz).toBeLessThan(500);

    // Deploying an M5 shelter respawn beacon via `arcward:gear-beacon-deployed` lights beacon resonance.
    docTarget.emit('arcward:gear-beacon-deployed', { active: true });
    expect(ctrl.getStatus().shelter.beaconLit).toBe(true);
    expect(ctrl.getStatus().shelter.beaconResonance).toBeGreaterThan(0.1);

    // O'Neill Option B Window Strip suppresses shelter acoustics cleanly while Land Strip keeps them active.
    harness.swapRing(oneillOddSpec);
    expect(shelterResets).toBe(1);
    expect(ctrl.getStatus().shelter.enclosure).toBe(0);
    expect(ctrl.getStatus().shelter.beaconLit).toBe(false);

    docTarget.emit('arcward:building-enclosure', {
      enclosure: 0.9,
      hearthWarmth: 0.8,
      dominantMaterial: 'stone',
    });
    harness.emitSim('view', {
      pos: { ts0: 0, s: 1000, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 20,
    });
    expect(ctrl.getStatus().shelter.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().shelter.emberBed).toBeGreaterThan(0.2);

    harness.emitSim('view', {
      pos: { ts0: 0, s: 3000, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 21,
    });
    expect(ctrl.getStatus().shelter.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().shelter.emberBed).toBe(0);
    expect(ctrl.getStatus().shelter.muffledStorm).toBe(0);

    ctrl.stop();
    expect(shelterStops).toBe(1);
    expect(ctrl.shelter).toBeNull();
    expect(ctrl.getStatus().shelter.active).toBe(false);
    expect(shelterUpdates.length).toBeGreaterThan(3);

    // Rejected `ready` promise degrades gracefully without leaving stale handle.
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
      startShelter: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyShelterHearthSample(),
        targets: computeShelterHearthTargets(emptyShelterHearthSample()),
        setSample: () => computeShelterHearthTargets(emptyShelterHearthSample()),
        triggerEmberPop() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeEmbers: 0,
          emberCount: 0,
          emberEnv: 0,
          stormEnv: 0,
          creakEnv: 0,
          beaconEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.shelter).toBeNull();
      expect(fallbackCtrl.getStatus().shelter.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
