// Deterministic fake-timer tests for shared audio-director idle-stop grace teardown (#6444).
import {
  type BeaconChimesHandle,
  type BiomeAmbienceHandle,
  computeBiomeAmbienceTargets,
  computeShelterHearthTargets,
  createAudioDirector,
  emptyBeaconChimeParams,
  emptyBiomeAmbienceSample,
  emptyShelterHearthSample,
  emptyTraversalAudioParams,
  emptyWeatherAudioParams,
  type HabitatAcousticsHandle,
  habitatProfileFromRing,
  mergeBiomeAmbienceSample,
  mergeShelterHearthSample,
  type ShelterHearthHandle,
  type StormFrontAudioHandle,
  type TraversalAudioHandle,
} from '@arcward/audio';
import type { LightSample } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachAudioDirector, type LightModuleLike } from './boot.ts';
import { AUDIO_DIRECTOR_IDLE_STOP_MS, createEngineIdleStopGuard } from './runtime/context.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';

function makeFakeLightMod(): LightModuleLike {
  return {
    createLightSample: () =>
      ({ sunVisible: 0.9, skyLight: 0.9, sunDir: [0, 1, 0], shade: 0 }) as unknown as LightSample,
    lightAtInto: (_spec, _s, _u, _t, out) => {
      out.sunVisible = 0.9;
      out.skyLight = 0.9;
      return out;
    },
  };
}

function makeFakeAudioContext(): BaseAudioContext {
  return {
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
}

describe('audio-director runtime idle-stop grace period (#6444)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('createEngineIdleStopGuard schedules stop once after grace delay, cancels on re-entry, and supports defer()', () => {
    vi.useFakeTimers();
    let disposed = false;
    let running = true;
    let stopCount = 0;

    const guard = createEngineIdleStopGuard({
      isDisposed: () => disposed,
      isRunning: () => running,
      onIdleStop: () => {
        running = false;
        stopCount++;
      },
    });

    // Active state never arms countdown.
    guard.syncActive(true);
    vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS * 2);
    expect(stopCount).toBe(0);
    expect(guard.isPending()).toBe(false);

    // Repeated inactive polls do not push out the grace deadline.
    guard.syncActive(false);
    expect(guard.isPending()).toBe(true);
    vi.advanceTimersByTime(3_000);
    guard.syncActive(false);
    vi.advanceTimersByTime(1_999);
    expect(stopCount).toBe(0);

    // Re-entering before 5,000 ms cancels the armed teardown cleanly.
    guard.syncActive(true);
    expect(guard.isPending()).toBe(false);
    vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS);
    expect(stopCount).toBe(0);

    // Going inactive then deferring resets the full grace window once.
    guard.syncActive(false);
    vi.advanceTimersByTime(4_000);
    guard.defer();
    vi.advanceTimersByTime(4_999);
    expect(stopCount).toBe(0);
    vi.advanceTimersByTime(1);
    expect(stopCount).toBe(1);
    expect(guard.isPending()).toBe(false);

    // Disposed or stopped guard ignores future syncActive calls.
    disposed = true;
    guard.syncActive(false);
    expect(guard.isPending()).toBe(false);
  });

  it('stops inactive shelter, storm, and beacons after 5,000 ms fade-out grace, cancels on re-entry, restarts cleanly, and leaks 0 timers on stop()', async () => {
    vi.useFakeTimers();
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const earthSpec = makeSpec({
      name: 'idle-stop-earth',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const harness = createFakeApp(earthSpec);
    const director = createAudioDirector({ context: makeFakeAudioContext() });

    let shelterStarts = 0;
    let shelterStops = 0;
    let lastShelterSample = emptyShelterHearthSample();
    let stormStarts = 0;
    let stormStops = 0;
    let stormThunders = 0;
    let beaconStarts = 0;
    let beaconStops = 0;
    let beaconCandidates: Array<{
      id: number;
      category: 'portal';
      pos: { ts0: number; s: number; u: number; h: number };
    }> = [{ id: 1, category: 'portal', pos: { ts0: 0, s: 120, u: 0, h: 10 } }];

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: makeFakeLightMod(),
      worldgenMod: null,
      startHabitat: null,
      startTraversal: null,
      startBiome: null,
      resolveBeaconCandidates: () => beaconCandidates,
      startShelter: (_ctx, _dest, opts): ShelterHearthHandle => {
        shelterStarts++;
        lastShelterSample = mergeShelterHearthSample(
          emptyShelterHearthSample(),
          opts.initialSample,
        );
        let targets = computeShelterHearthTargets(lastShelterSample);
        return {
          ready: Promise.resolve(),
          get sample() {
            return lastShelterSample;
          },
          get targets() {
            return targets;
          },
          setSample(patch) {
            lastShelterSample = mergeShelterHearthSample(lastShelterSample, patch);
            targets = computeShelterHearthTargets(lastShelterSample);
            return targets;
          },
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
          stop() {
            shelterStops++;
          },
        };
      },
      startStorm: (_ctx, _dest, opts): StormFrontAudioHandle => {
        stormStarts++;
        const cur = { ...emptyWeatherAudioParams(), ...opts.initialParams };
        return {
          ready: Promise.resolve(),
          params: cur,
          setParams(patch) {
            Object.assign(cur, patch);
          },
          triggerThunder() {
            stormThunders++;
            return 1;
          },
          reset() {},
          stats: async () => ({
            blocks: 0,
            activeThunder: 0,
            pendingThunder: 0,
            precipEnvelope: 0,
            peakAbs: 0,
          }),
          stop() {
            stormStops++;
          },
        };
      },
      startBeacons: (_ctx, _dest, opts): BeaconChimesHandle => {
        beaconStarts++;
        const cur = { ...emptyBeaconChimeParams(), ...opts.initialParams };
        return {
          ready: Promise.resolve(),
          params: cur,
          setParams(patch) {
            Object.assign(cur, patch);
          },
          setSources(sources) {
            cur.sources = sources;
          },
          reset() {},
          stats: async () => ({
            blocks: 0,
            activeSources: cur.sources.length,
            ringingChimes: 0,
            peakAbs: 0,
          }),
          stop() {
            beaconStops++;
          },
        };
      },
    });

    ctrl.unlock();
    await Promise.resolve();

    expect(shelterStarts).toBe(1);
    expect(stormStarts).toBe(1);
    expect(beaconStarts).toBe(1);

    // Activate shelter and storm so they stay alive while active during the first 4,000 ms.
    winTarget.emit('arcward:building-enclosure', {
      enclosure: 0.8,
      hearthLit: true,
      hearthWarmth: 0.9,
      material: 'stone',
    });
    winTarget.emit('arcward:weather', {
      precipKind: 'rain',
      precipRate: 0.6,
      windSpeedMps: 18,
      stormCellDistM: 25_000,
      airDensity: 1,
    });
    vi.advanceTimersByTime(4_000);
    expect(shelterStops).toBe(0);
    expect(stormStops).toBe(0);
    expect(beaconStops).toBe(0);

    // Sync storm (clear) & beacons (no candidates) -> starts 5,000 ms grace countdown.
    beaconCandidates = [];
    winTarget.emit('arcward:weather', {
      precipKind: 'none',
      precipRate: 0,
      windSpeedMps: 0,
      stormCellDistM: 50_000,
      airDensity: 1,
    });
    ctrl.sampleNow();

    // At 4,999 ms: still fading out cleanly, zero stop() calls yet.
    vi.advanceTimersByTime(4_999);
    expect(stormStops).toBe(0);
    expect(beaconStops).toBe(0);

    // At 5,000 ms: both clear storm and out-of-range beacons stop cleanly.
    vi.advanceTimersByTime(1);
    expect(beaconStops).toBe(1);
    expect(ctrl.beacons).toBeNull();
    expect(ctrl.getStatus().beacons.active).toBe(false);
    expect(stormStops).toBe(1);
    expect(ctrl.storm).toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(false);

    // Flash thunder while storm is stopped -> restarts with force=true, rings out for 5,000 ms, then stops again!
    winTarget.emit('arcward:weather-flash', { distanceM: 600, pan: 0, intensity: 0.9 });
    await Promise.resolve();
    expect(stormStarts).toBe(2);
    expect(ctrl.storm).not.toBeNull();
    vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS);
    expect(stormStops).toBe(2);
    expect(ctrl.storm).toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(false);

    // Shelter: leave shelter -> sends 0 enclosure immediately, stops after 5,000 ms, restarts on re-entry.
    winTarget.emit('arcward:building-enclosure', {
      enclosure: 0,
      hearthLit: false,
      hearthWarmth: 0,
    });
    expect(lastShelterSample.enclosure).toBe(0);
    expect(shelterStops).toBe(0);

    vi.advanceTimersByTime(3_000);
    // Re-enter briefly before grace expires -> cancels idle-stop!
    winTarget.emit('arcward:building-enclosure', {
      enclosure: 0.7,
      hearthLit: false,
      hearthWarmth: 0,
    });
    vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS);
    expect(shelterStops).toBe(0);
    expect(shelterStarts).toBe(1);

    // Leave shelter permanently -> stops after 5,000 ms.
    winTarget.emit('arcward:building-enclosure', {
      enclosure: 0,
      hearthLit: false,
      hearthWarmth: 0,
    });
    vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS);
    expect(shelterStops).toBe(1);
    expect(ctrl.shelter).toBeNull();
    expect(ctrl.getStatus().shelter.active).toBe(false);

    // Re-entering shelter & landmarks restarts cleanly!
    beaconCandidates = [{ id: 2, category: 'portal', pos: { ts0: 0, s: 120, u: 0, h: 10 } }];
    winTarget.emit('arcward:building-enclosure', {
      enclosure: 0.9,
      hearthLit: true,
      hearthWarmth: 1,
    });
    ctrl.sampleNow();
    expect(shelterStarts).toBe(2);
    expect(ctrl.shelter).not.toBeNull();
    expect(beaconStarts).toBe(2);
    expect(ctrl.beacons).not.toBeNull();

    // Leave shelter (arms 5s grace timer) then tear down director before timer fires -> 0 leaked timers!
    winTarget.emit('arcward:building-enclosure', {
      enclosure: 0,
      hearthLit: false,
      hearthWarmth: 0,
    });
    vi.advanceTimersByTime(2_000);
    ctrl.stop();
    expect(shelterStops).toBe(2);
    expect(beaconStops).toBe(2);
    expect(stormStops).toBe(stormStarts);
    expect(ctrl.shelter).toBeNull();
    expect(ctrl.beacons).toBeNull();
    expect(ctrl.storm).toBeNull();

    // Advancing timers post-stop triggers zero duplicate stops.
    vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS * 2);
    expect(shelterStops).toBe(2);
    expect(beaconStops).toBe(2);
    expect(stormStops).toBe(stormStarts);
    expect(stormThunders).toBe(0);
    director.dispose();
  });

  it('does not re-load inactive production engineLoaders until re-entry and tears down cleanly after grace delay', async () => {
    vi.useFakeTimers();
    const origAWN = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class FakeAudioWorkletNode {};
    try {
      const winTarget = new FakeEventTarget();
      const docTarget = new FakeEventTarget();
      const harness = createFakeApp(makeSpec());
      const fakeCtx = {
        ...makeFakeAudioContext(),
        audioWorklet: { addModule: async () => {} },
      } as unknown as BaseAudioContext;
      const director = createAudioDirector({ context: fakeCtx });

      let shelterLoads = 0;
      let shelterStarts = 0;
      let shelterStops = 0;

      const ctrl = attachAudioDirector(harness.app, {
        director,
        win: winTarget as unknown as Window & Record<string, unknown>,
        doc: docTarget as unknown as Document,
        storage: null,
        pollMs: 0,
        lightMod: makeFakeLightMod(),
        worldgenMod: null,
        engineLoaders: {
          shelter: async () => {
            shelterLoads++;
            return (_ctx, _dest, opts) => {
              shelterStarts++;
              let sample = mergeShelterHearthSample(emptyShelterHearthSample(), opts.initialSample);
              let targets = computeShelterHearthTargets(sample);
              return {
                ready: Promise.resolve(),
                get sample() {
                  return sample;
                },
                get targets() {
                  return targets;
                },
                setSample(patch) {
                  sample = mergeShelterHearthSample(sample, patch);
                  targets = computeShelterHearthTargets(sample);
                  return targets;
                },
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
                stop() {
                  shelterStops++;
                },
              };
            };
          },
        },
      });

      ctrl.unlock();
      await Promise.resolve();
      await Promise.resolve();
      // Inactive on unlock -> loader never even called.
      expect(shelterLoads).toBe(0);
      expect(shelterStarts).toBe(0);

      // Entering shelter loads and starts once.
      winTarget.emit('arcward:building-enclosure', {
        enclosure: 0.85,
        hearthLit: true,
        hearthWarmth: 0.7,
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(shelterLoads).toBe(1);
      expect(shelterStarts).toBe(1);

      // Leaving shelter -> stops at 5,000 ms; idle world polls must NOT reload while still inactive.
      winTarget.emit('arcward:building-enclosure', {
        enclosure: 0,
        hearthLit: false,
        hearthWarmth: 0,
      });
      vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS);
      expect(shelterStops).toBe(1);
      expect(ctrl.shelter).toBeNull();

      ctrl.sampleNow();
      await Promise.resolve();
      expect(shelterLoads).toBe(1);
      expect(shelterStarts).toBe(1);

      // Re-entering shelter loads & starts cleanly again.
      winTarget.emit('arcward:building-enclosure', {
        enclosure: 0.9,
        hearthLit: false,
        hearthWarmth: 0,
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(shelterLoads).toBe(2);
      expect(shelterStarts).toBe(2);

      ctrl.stop();
      expect(shelterStops).toBe(2);
      director.dispose();
    } finally {
      if (origAWN === undefined) {
        delete (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
      } else {
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = origAWN;
      }
    }
  });

  it('stops habitat, biome, and traversal cleanly after 5,000 ms in airless vacuum and restarts on atmospheric ring return', async () => {
    vi.useFakeTimers();
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const earthSpec = makeSpec({
      name: 'earth-ring',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const vacuumSpec = makeSpec({
      name: 'vacuum-ring',
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });
    const harness = createFakeApp(earthSpec);
    const director = createAudioDirector({ context: makeFakeAudioContext() });

    let habitatStarts = 0;
    let habitatStops = 0;
    let biomeStarts = 0;
    let biomeStops = 0;
    let traversalStarts = 0;
    let traversalStops = 0;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: makeFakeLightMod(),
      worldgenMod: null,
      startStorm: null,
      startBeacons: null,
      startHabitat: (_ctx, _dest, opts): HabitatAcousticsHandle => {
        habitatStarts++;
        let profile = habitatProfileFromRing(opts.ring);
        return {
          ready: Promise.resolve(),
          get profile() {
            return profile;
          },
          setParams() {},
          setRing(ring) {
            profile = habitatProfileFromRing(ring);
            return profile;
          },
          stats: async () => ({
            blocks: 0,
            isEnclosedCylinder: profile.isEnclosedCylinder,
            rt60S: profile.rt60S,
            activeChirps: 0,
            peakAbs: 0,
          }),
          stop() {
            habitatStops++;
          },
        };
      },
      startBiome: (_ctx, _dest, opts): BiomeAmbienceHandle => {
        biomeStarts++;
        let cur = mergeBiomeAmbienceSample(emptyBiomeAmbienceSample(), opts.initialSample);
        let targets = computeBiomeAmbienceTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return targets;
          },
          setSample(patch) {
            cur = mergeBiomeAmbienceSample(cur, patch);
            targets = computeBiomeAmbienceTargets(cur);
            return targets;
          },
          reset() {},
          stats: async () => ({
            blocks: 0,
            activeChirps: 0,
            coastalEnv: 0,
            canopyEnv: 0,
            alpineEnv: 0,
            axialEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            biomeStops++;
          },
        };
      },
      startTraversal: (): TraversalAudioHandle => {
        traversalStarts++;
        return {
          ready: Promise.resolve(),
          params: emptyTraversalAudioParams(),
          setParams() {},
          trigger() {},
          advanceCadence: () => null,
          reset() {},
          stats: async () => ({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 }),
          stop() {
            traversalStops++;
          },
        };
      },
    });

    ctrl.unlock();
    await Promise.resolve();
    expect(habitatStarts).toBe(1);
    expect(biomeStarts).toBe(1);
    expect(traversalStarts).toBe(1);

    // Swap onto airless ring -> syncs airDensity=0 immediately, keeps handles during 4,999 ms fade-out, stops at 5,000 ms.
    harness.swapRing(vacuumSpec);
    vi.advanceTimersByTime(4_999);
    expect(habitatStops).toBe(0);
    expect(biomeStops).toBe(0);
    expect(traversalStops).toBe(0);

    vi.advanceTimersByTime(1);
    expect(habitatStops).toBe(1);
    expect(biomeStops).toBe(1);
    expect(traversalStops).toBe(1);
    expect(ctrl.habitat).toBeNull();
    expect(ctrl.biome).toBeNull();
    expect(ctrl.traversal).toBeNull();

    // Swap back to atmospheric ring -> next world poll/sample + view tick restarts all 3 cleanly.
    harness.swapRing(earthSpec);
    ctrl.sampleNow();
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 100, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 43,
    });
    await Promise.resolve();
    expect(habitatStarts).toBe(2);
    expect(biomeStarts).toBe(2);
    expect(traversalStarts).toBe(2);
    expect(ctrl.habitat).not.toBeNull();
    expect(ctrl.biome).not.toBeNull();
    expect(ctrl.traversal).not.toBeNull();

    ctrl.stop();
    expect(habitatStops).toBe(2);
    expect(biomeStops).toBe(2);
    expect(traversalStops).toBe(2);
    director.dispose();
  });
});
