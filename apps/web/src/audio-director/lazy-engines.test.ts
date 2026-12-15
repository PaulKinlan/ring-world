// Tests for lazy per-engine loading, bare-`/` dormancy, on-demand wakeups, deduplication,
// mid-load disposal safety, failure isolation, and threshold parity in `audio-director` (#4765).
import {
  ALPINE_GLACIER_VACUUM_DENSITY,
  AURORA_CHOIR_VACUUM_DENSITY,
  BEACON_CHIMES_MAX_DISTANCE_M,
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_VACUUM_DENSITY,
  BUILDERS_GATE_VACUUM_DENSITY,
  CAVE_DRIP_VACUUM_DENSITY,
  CORAL_LAGOON_VACUUM_DENSITY,
  CYLINDER_RESONANCE_VACUUM_DENSITY,
  computeAlpineGlacierTargets,
  computeAuroraChoirTargets,
  computeBiomeAmbienceTargets,
  computeBuildersGateTargets,
  computeCaveDripTargets,
  computeCoralLagoonTargets,
  computeCylinderResonanceTargets,
  computeDesertCanyonTargets,
  computeExcavationBedTargets,
  computeObsidianSteppeTargets,
  computeRedwoodCanopyTargets,
  computeSalarSaltflatsTargets,
  computeShelterHearthTargets,
  computeSoaringWindTargets,
  computeTidalEstuaryTargets,
  computeTransitMaglevTargets,
  computeVolcanicGeothermalTargets,
  computeWaterAcousticsTargets,
  createAudioDirector,
  DESERT_CANYON_VACUUM_DENSITY,
  EXCAVATION_BED_VACUUM_DENSITY,
  emptyAlpineGlacierSample,
  emptyAuroraChoirSample,
  emptyBeaconChimeParams,
  emptyBiomeAmbienceSample,
  emptyBuildersGateSample,
  emptyCaveDripSample,
  emptyCoralLagoonSample,
  emptyCylinderResonanceSample,
  emptyDesertCanyonSample,
  emptyExcavationBedSample,
  emptyObsidianSteppeSample,
  emptyRedwoodCanopySample,
  emptySalarSaltflatsSample,
  emptyShelterHearthSample,
  emptySoaringWindSample,
  emptyTidalEstuarySample,
  emptyTransitMaglevSample,
  emptyTraversalAudioParams,
  emptyVolcanicGeothermalSample,
  emptyWaterAcousticsSample,
  emptyWeatherAudioParams,
  habitatProfileFromRing,
  OBSIDIAN_STEPPE_VACUUM_DENSITY,
  REDWOOD_CANOPY_VACUUM_DENSITY,
  SALAR_SALTFLATS_VACUUM_DENSITY,
  SHELTER_HEARTH_VACUUM_DENSITY,
  SOARING_WIND_VACUUM_DENSITY,
  TIDAL_ESTUARY_VACUUM_DENSITY,
  TRANSIT_MAGLEV_VACUUM_DENSITY,
  VOLCANIC_GEOTHERMAL_VACUUM_DENSITY,
  WATER_ACOUSTICS_SUBMERGED_ALT_M,
  WATER_ACOUSTICS_VACUUM_DENSITY,
} from '@arcward/audio';
import type { LightSample, RingPos, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import { attachAudioDirector, type LightModuleLike } from './boot.ts';
import {
  type AudioDirectorEngineLoaders,
  DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS,
} from './engines/loaders.ts';
import { AUDIO_DIRECTOR_THRESHOLD_MIRRORS, type BeaconLandmarkCandidate } from './types.ts';

class FakeEventTarget {
  private readonly map = new Map<string, Set<(ev: Event) => void>>();
  addEventListener(type: string, fn: (ev: Event) => void): void {
    let set = this.map.get(type);
    if (!set) {
      set = new Set();
      this.map.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: Event) => void): void {
    this.map.get(type)?.delete(fn);
  }
  dispatchEvent(ev: Event): boolean {
    const set = this.map.get(ev.type);
    if (set) {
      for (const fn of [...set]) fn(ev);
    }
    return true;
  }
  emit(type: string, detail?: unknown): void {
    this.dispatchEvent({ type, detail } as unknown as Event);
  }
}

function makeFakeAudioContext(): BaseAudioContext {
  const mkGain = () => ({
    gain: {
      value: 1,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      setTargetAtTime() {},
      cancelScheduledValues() {},
    },
    connect() {},
    disconnect() {},
  });
  return {
    state: 'running',
    currentTime: 0,
    sampleRate: 48_000,
    destination: { channelCount: 2 } as unknown as AudioDestinationNode,
    audioWorklet: {
      addModule: () => Promise.resolve(),
    },
    createGain: mkGain,
    createDynamicsCompressor: () => ({
      threshold: { value: -12, setValueAtTime() {} },
      knee: { value: 24, setValueAtTime() {} },
      ratio: { value: 4, setValueAtTime() {} },
      attack: { value: 0.005, setValueAtTime() {} },
      release: { value: 0.15, setValueAtTime() {} },
      connect() {},
      disconnect() {},
    }),
    createStereoPanner: () => ({
      pan: { value: 0, setValueAtTime() {} },
      connect() {},
      disconnect() {},
    }),
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
  } as unknown as BaseAudioContext;
}

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    id: 'tessaly-dawn',
    name: 'Tessaly Dawn',
    ringClass: 'great',
    generator: 'ring-v1',
    seed: 42n,
    radiusM: 3e9,
    circumferenceM: 2 * Math.PI * 3e9,
    widthM: 600_000,
    rimHeightM: 20_000,
    ends: 'rim',
    gravityG: 1,
    spinRadPerS: 0.0001,
    dayPeriodS: 86_400,
    oceanFraction: 0.4,
    atmosphere: { density: 1, composition: 'nitrogen-oxygen' },
    star: { class: 'G', tempK: 5778, radiusM: 6.96e8, luminosityW: 3.83e26 },
    condition: 'intact',
    ...overrides,
  } as RingSpec;
}

function makeHarness(initialSpec: RingSpec) {
  let spec = initialSpec;
  let livePos: RingPos = { ts0: 0, s: 100, u: 0, h: 14 };
  const ringHandlers = new Set<(next: AppRingUpdate) => void>();
  const app = {
    get spec() {
      return spec;
    },
    readLiveView(): LiveViewPose {
      return { pos: livePos, look: [0, 0], tick: 1 };
    },
    readCurrentView() {
      return {
        pos: livePos,
        look: [0, 0] as [number, number],
        timeS: 43_200,
        mode: 'walk' as const,
      };
    },
    sim: {
      on() {
        return () => {};
      },
    },
    onRingChange(fn: (next: AppRingUpdate) => void) {
      ringHandlers.add(fn);
      return () => {
        ringHandlers.delete(fn);
      };
    },
  } as unknown as App;

  return {
    app,
    setPos(pos: RingPos) {
      livePos = pos;
    },
    swapRing(nextSpec: RingSpec) {
      spec = nextSpec;
      for (const fn of [...ringHandlers]) {
        fn({
          spec: nextSpec,
          timeS: 43_200,
          fromClass: 'great',
          toClass: nextSpec.ringClass ?? 'great',
          keepView: false,
          mode: 'walk',
        } as unknown as AppRingUpdate);
      }
    },
  };
}

function makeLightMod(
  sunVisible = 1,
  skyLight = 1,
): {
  mod: LightModuleLike;
  setLight: (sun: number, sky: number) => void;
} {
  let sun = sunVisible;
  let sky = skyLight;
  return {
    setLight(nextSun: number, nextSky: number) {
      sun = nextSun;
      sky = nextSky;
    },
    mod: {
      createLightSample: () =>
        ({
          sunVisible: sun,
          skyLight: sky,
          sunDir: [0, 1, 0],
          sunColor: [1, 1, 1],
          ambientColor: [0.5, 0.5, 0.5],
          shadowFactor: 1,
        }) as unknown as LightSample,
      lightAtInto(_spec, _s, _u, _t, out) {
        (out as { sunVisible: number }).sunVisible = sun;
        (out as { skyLight: number }).skyLight = sky;
      },
    },
  };
}

type EngineKey = keyof AudioDirectorEngineLoaders;

function makeSpyLoaders(): {
  loaders: AudioDirectorEngineLoaders;
  loadCounts: Record<EngineKey, number>;
  mountCounts: Record<EngineKey, number>;
  stopCounts: Record<EngineKey, number>;
  loadedKeys: () => EngineKey[];
} {
  const keys = Object.keys(DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS) as EngineKey[];
  const loadCounts = Object.fromEntries(keys.map((k) => [k, 0])) as Record<EngineKey, number>;
  const mountCounts = Object.fromEntries(keys.map((k) => [k, 0])) as Record<EngineKey, number>;
  const stopCounts = Object.fromEntries(keys.map((k) => [k, 0])) as Record<EngineKey, number>;

  const makeSampleHandle = <TSample, TTargets>(
    key: EngineKey,
    empty: () => TSample,
    compute: (s: TSample) => TTargets,
    extra: Record<string, unknown> = {},
  ) => {
    mountCounts[key]++;
    let cur = empty();
    return {
      ready: Promise.resolve(),
      get sample() {
        return cur;
      },
      get targets() {
        return compute(cur);
      },
      setSample(s: TSample) {
        cur = s;
        return compute(cur);
      },
      reset() {},
      stats: async () => ({ blocks: 0 }),
      stop() {
        stopCounts[key]++;
      },
      ...extra,
    };
  };

  const loaders: AudioDirectorEngineLoaders = {
    habitat: async () => {
      loadCounts.habitat++;
      return (_ctx, _dest, opts) => {
        mountCounts.habitat++;
        const profile = habitatProfileFromRing(opts.ring);
        return {
          ready: Promise.resolve(),
          profile,
          setRing: (r: Parameters<typeof habitatProfileFromRing>[0]) => habitatProfileFromRing(r),
          setParams() {},
          stats: async () => ({ blocks: 0, peakAbs: 0, bedRms: 0 }),
          stop() {
            stopCounts.habitat++;
          },
        } as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['habitat']>>>;
      };
    },
    traversal: async () => {
      loadCounts.traversal++;
      return () => {
        mountCounts.traversal++;
        return {
          ready: Promise.resolve(),
          params: emptyTraversalAudioParams(),
          setParams() {},
          advanceCadence() {},
          reset() {},
          stats: async () => ({ blocks: 0, peakAbs: 0 }),
          stop() {
            stopCounts.traversal++;
          },
        } as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['traversal']>>>;
      };
    },
    storm: async () => {
      loadCounts.storm++;
      return () => {
        mountCounts.storm++;
        return {
          ready: Promise.resolve(),
          params: emptyWeatherAudioParams(),
          setParams() {},
          triggerThunder() {},
          reset() {},
          stats: async () => ({ blocks: 0, peakAbs: 0 }),
          stop() {
            stopCounts.storm++;
          },
        } as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['storm']>>>;
      };
    },
    biome: async () => {
      loadCounts.biome++;
      return () =>
        makeSampleHandle(
          'biome',
          emptyBiomeAmbienceSample,
          computeBiomeAmbienceTargets,
        ) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['biome']>>>;
    },
    beacons: async () => {
      loadCounts.beacons++;
      return () => {
        mountCounts.beacons++;
        return {
          ready: Promise.resolve(),
          params: emptyBeaconChimeParams(),
          setParams() {},
          reset() {},
          stats: async () => ({ blocks: 0, peakAbs: 0 }),
          stop() {
            stopCounts.beacons++;
          },
        } as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['beacons']>>>;
      };
    },
    water: async () => {
      loadCounts.water++;
      return () =>
        makeSampleHandle(
          'water',
          emptyWaterAcousticsSample,
          computeWaterAcousticsTargets,
        ) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['water']>>>;
    },
    cylinder: async () => {
      loadCounts.cylinder++;
      return () =>
        makeSampleHandle(
          'cylinder',
          emptyCylinderResonanceSample,
          computeCylinderResonanceTargets,
        ) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['cylinder']>>>;
    },
    volcanic: async () => {
      loadCounts.volcanic++;
      return () =>
        makeSampleHandle(
          'volcanic',
          emptyVolcanicGeothermalSample,
          computeVolcanicGeothermalTargets,
        ) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['volcanic']>>>;
    },
    glacier: async () => {
      loadCounts.glacier++;
      return () =>
        makeSampleHandle(
          'glacier',
          emptyAlpineGlacierSample,
          computeAlpineGlacierTargets,
        ) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['glacier']>>>;
    },
    desert: async () => {
      loadCounts.desert++;
      return () =>
        makeSampleHandle(
          'desert',
          emptyDesertCanyonSample,
          computeDesertCanyonTargets,
        ) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['desert']>>>;
    },
    shelter: async () => {
      loadCounts.shelter++;
      return () =>
        makeSampleHandle(
          'shelter',
          emptyShelterHearthSample,
          computeShelterHearthTargets,
        ) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['shelter']>>>;
    },
    buildersGate: async () => {
      loadCounts.buildersGate++;
      return () =>
        makeSampleHandle('buildersGate', emptyBuildersGateSample, computeBuildersGateTargets, {
          triggerHarmonicSurge() {},
        }) as unknown as ReturnType<
          Awaited<ReturnType<AudioDirectorEngineLoaders['buildersGate']>>
        >;
    },
    maglev: async () => {
      loadCounts.maglev++;
      return () =>
        makeSampleHandle('maglev', emptyTransitMaglevSample, computeTransitMaglevTargets, {
          triggerStationDetent() {},
        }) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['maglev']>>>;
    },
    soaringWind: async () => {
      loadCounts.soaringWind++;
      return () =>
        makeSampleHandle('soaringWind', emptySoaringWindSample, computeSoaringWindTargets, {
          triggerThermalGust() {},
        }) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['soaringWind']>>>;
    },
    excavation: async () => {
      loadCounts.excavation++;
      return () =>
        makeSampleHandle('excavation', emptyExcavationBedSample, computeExcavationBedTargets, {
          triggerFractureBurst() {},
          triggerGlassGuardPing() {},
        }) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['excavation']>>>;
    },
    caveDrip: async () => {
      loadCounts.caveDrip++;
      return () =>
        makeSampleHandle('caveDrip', emptyCaveDripSample, computeCaveDripTargets, {
          triggerCaveDrip() {},
          triggerRockfallRumble() {},
        }) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['caveDrip']>>>;
    },
    auroraChoir: async () => {
      loadCounts.auroraChoir++;
      return () =>
        makeSampleHandle('auroraChoir', emptyAuroraChoirSample, computeAuroraChoirTargets, {
          triggerCoronaGlint() {},
          triggerEclipseChime() {},
        }) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['auroraChoir']>>>;
    },
    tidalEstuary: async () => {
      loadCounts.tidalEstuary++;
      return () =>
        makeSampleHandle('tidalEstuary', emptyTidalEstuarySample, computeTidalEstuaryTargets, {
          triggerMudBubble() {},
          triggerMarshCall() {},
        }) as unknown as ReturnType<
          Awaited<ReturnType<AudioDirectorEngineLoaders['tidalEstuary']>>
        >;
    },
    redwoodCanopy: async () => {
      loadCounts.redwoodCanopy++;
      return () =>
        makeSampleHandle('redwoodCanopy', emptyRedwoodCanopySample, computeRedwoodCanopyTargets, {
          triggerNeedleDrip() {},
          triggerCanopyCall() {},
        }) as unknown as ReturnType<
          Awaited<ReturnType<AudioDirectorEngineLoaders['redwoodCanopy']>>
        >;
    },
    obsidianSteppe: async () => {
      loadCounts.obsidianSteppe++;
      return () =>
        makeSampleHandle(
          'obsidianSteppe',
          emptyObsidianSteppeSample,
          computeObsidianSteppeTargets,
          {
            triggerShardClink() {},
            triggerColumnResonance() {},
          },
        ) as unknown as ReturnType<
          Awaited<ReturnType<AudioDirectorEngineLoaders['obsidianSteppe']>>
        >;
    },
    coralLagoon: async () => {
      loadCounts.coralLagoon++;
      return () =>
        makeSampleHandle('coralLagoon', emptyCoralLagoonSample, computeCoralLagoonTargets, {
          triggerShrimpSnap() {},
          triggerReefBubble() {},
        }) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['coralLagoon']>>>;
    },
    salarSaltflats: async () => {
      loadCounts.salarSaltflats++;
      return () =>
        makeSampleHandle(
          'salarSaltflats',
          emptySalarSaltflatsSample,
          computeSalarSaltflatsTargets,
          {
            triggerCrustCrackle() {},
            triggerBrineChime() {},
          },
        ) as unknown as ReturnType<
          Awaited<ReturnType<AudioDirectorEngineLoaders['salarSaltflats']>>
        >;
    },
  };

  return {
    loaders,
    loadCounts,
    mountCounts,
    stopCounts,
    loadedKeys: () => keys.filter((k) => loadCounts[k] > 0).sort(),
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe('audio-director lazy per-biome engines & narrow shims (#4765)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps static start* imports and bare workspace dynamic imports out of director boot', () => {
    const sources = import.meta.glob<string>(
      ['./boot.ts', './types.ts', './runtime/*.ts', './model/*.ts'],
      {
        eager: true,
        query: '?raw',
        import: 'default',
      },
    );
    const bootSrc = sources['./boot.ts'];
    expect(bootSrc).toBeDefined();
    const stripped = (bootSrc ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    expect(stripped).toMatch(/\bimport\s*\(\s*['"]\.\.\/shared\/light-sample-shim\.ts['"]\s*\)/);
    expect(stripped).toMatch(/\bimport\s*\(\s*['"]\.\/worldgen-height-shim\.ts['"]\s*\)/);

    expect(stripped).toMatch(/import\s*\{[^}]*\}\s*from\s*['"]@arcward\/audio['"]/);
    for (const [file, source] of Object.entries(sources)) {
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(code, file).not.toMatch(
        /\bimport\s*\(\s*['"]@arcward\/(?:audio|light|worldgen)['"]\s*\)/,
      );
      for (const match of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@arcward\/audio['"]/g)) {
        expect(match[1], file).not.toMatch(/(?:^|,)\s*start[A-Z]/);
      }
    }
    expect(Object.keys(DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS)).toHaveLength(22);
  });

  it('keeps inlined scalar threshold mirrors strictly equal to canonical @arcward/audio exports', () => {
    expect(AUDIO_DIRECTOR_THRESHOLD_MIRRORS).toEqual({
      ALPINE_GLACIER_VACUUM_DENSITY,
      AURORA_CHOIR_VACUUM_DENSITY,
      BEACON_CHIMES_MAX_DISTANCE_M,
      BEACON_CHIMES_MAX_SOURCES,
      BEACON_CHIMES_VACUUM_DENSITY,
      BUILDERS_GATE_VACUUM_DENSITY,
      CAVE_DRIP_VACUUM_DENSITY,
      CORAL_LAGOON_VACUUM_DENSITY,
      CYLINDER_RESONANCE_VACUUM_DENSITY,
      DESERT_CANYON_VACUUM_DENSITY,
      EXCAVATION_BED_VACUUM_DENSITY,
      OBSIDIAN_STEPPE_VACUUM_DENSITY,
      REDWOOD_CANOPY_VACUUM_DENSITY,
      SALAR_SALTFLATS_VACUUM_DENSITY,
      SHELTER_HEARTH_VACUUM_DENSITY,
      SOARING_WIND_VACUUM_DENSITY,
      TIDAL_ESTUARY_VACUUM_DENSITY,
      TRANSIT_MAGLEV_VACUUM_DENSITY,
      VOLCANIC_GEOTHERMAL_VACUUM_DENSITY,
      WATER_ACOUSTICS_SUBMERGED_ALT_M,
      WATER_ACOUSTICS_VACUUM_DENSITY,
    });
  });

  it('keeps 17 dormant situational/biome engines unloaded on bare / unlock and wakes each on demand', async () => {
    vi.stubGlobal('AudioWorkletNode', class FakeAudioWorkletNode {});
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const ctx = makeFakeAudioContext();
    const director = createAudioDirector({ context: ctx });
    const harness = makeHarness(makeSpec());
    const { mod: lightMod, setLight } = makeLightMod(1, 1);
    let beaconCandidates: BeaconLandmarkCandidate[] = [];
    const spies = makeSpyLoaders();

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod,
      worldgenMod: {
        ringContext: () => ({}) as never,
        heightAt: () => 12,
      },
      resolveBeaconCandidates: () => beaconCandidates,
      engineLoaders: spies.loaders,
    });

    // Zero engines load prior to user gesture unlock.
    expect(spies.loadedKeys()).toEqual([]);

    ctrl.unlock();
    ctrl.sampleNow();
    await flushMicrotasks();
    expect(ctrl.getStatus().habitat.active).toBe(true);
    expect(ctrl.getStatus().traversal.active).toBe(true);
    expect(ctrl.getStatus().biome.active).toBe(true);
    expect(ctrl.getStatus().water.active).toBe(true);
    expect(ctrl.getStatus().redwoodCanopy.active).toBe(true);

    // Bare `/` midday inland walk loads ONLY the 5 active engines — all 17 dormant engines stay unloaded!
    expect(spies.loadedKeys()).toEqual(['biome', 'habitat', 'redwoodCanopy', 'traversal', 'water']);
    expect(ctrl.getStatus().cylinder.active).toBe(false);
    expect(ctrl.getStatus().volcanic.active).toBe(false);
    expect(ctrl.getStatus().desert.active).toBe(false);
    expect(ctrl.getStatus().storm.active).toBe(false);

    // 1. Storm wakes on rain weather event.
    winTarget.emit('arcward:weather', { precipitation: 'rain', intensity: 0.6, windSpeedMps: 12 });
    await flushMicrotasks();
    expect(ctrl.getStatus().storm.active).toBe(true);
    expect(spies.loadCounts.storm).toBe(1);

    // 2. Shelter wakes on building enclosure event.
    winTarget.emit('arcward:building-enclosure', {
      enclosure: 0.8,
      hearthLit: true,
      hearthWarmth: 0.7,
    });
    await flushMicrotasks();
    expect(ctrl.getStatus().shelter.active).toBe(true);
    expect(spies.loadCounts.shelter).toBe(1);

    // 3. Maglev wakes on moving transit ride.
    winTarget.emit('arcward:transit-ride', {
      active: true,
      ride: { phase: 'cruise', speedMps: 120 },
    });
    await flushMicrotasks();
    expect(ctrl.getStatus().maglev.active).toBe(true);
    expect(spies.loadCounts.maglev).toBe(1);

    // 4. Builders' Gate & Soaring Wind wake on mounted airborne flight envelope.
    winTarget.emit('arcward:craft-flight-envelope', {
      mounted: true,
      regime: 'troposphere',
      speedMps: 90,
      altitudeM: 600,
    });
    await flushMicrotasks();
    expect(ctrl.getStatus().buildersGate.active).toBe(true);
    expect(ctrl.getStatus().soaringWind.active).toBe(true);

    // 5. Excavation wakes on dig salvage yield.
    winTarget.emit('arcward:dig-salvage-yield', {
      stratum: 'basalt',
      depthBelowSurfaceM: 4,
      excavatedVolumeM3: 2,
    });
    await flushMicrotasks();
    expect(ctrl.getStatus().excavation.active).toBe(true);

    // 6. Cave drip wakes on cave acoustics enclosure.
    winTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0.75,
      depthM: 25,
      wetness: 0.6,
    });
    await flushMicrotasks();
    expect(ctrl.getStatus().caveDrip.active).toBe(true);

    // 7. Aurora choir wakes on night / eclipse light sample.
    setLight(0.1, 0.25);
    ctrl.sampleNow();
    await flushMicrotasks();
    expect(ctrl.getStatus().auroraChoir.active).toBe(true);

    // 8. Beacons wake when a landmark candidate enters audible range.
    beaconCandidates = [
      { id: 1, category: 'cairn', pos: { ts0: 0, s: 140, u: 0, h: 14 }, seed: 7 },
    ];
    ctrl.sampleNow();
    await flushMicrotasks();
    expect(ctrl.getStatus().beacons.active).toBe(true);

    // 9. Ring swaps wake biome & closed-cylinder engines immediately on `onRingChange`.
    harness.swapRing(makeSpec({ ends: 'caps', radiusM: 3_200, circumferenceM: 20_106 }));
    await flushMicrotasks();
    expect(ctrl.getStatus().cylinder.active).toBe(true);

    harness.swapRing(makeSpec({ generator: 'volcanic-caldera-v1' }));
    await flushMicrotasks();
    expect(ctrl.getStatus().volcanic.active).toBe(true);

    harness.swapRing(makeSpec({ generator: 'glacial-icecap-v1' }));
    await flushMicrotasks();
    expect(ctrl.getStatus().glacier.active).toBe(true);

    harness.swapRing(makeSpec({ generator: 'desert-dunes-v1' }));
    await flushMicrotasks();
    expect(ctrl.getStatus().desert.active).toBe(true);

    harness.swapRing(makeSpec({ generator: 'mangrove-deltas-v1' }));
    await flushMicrotasks();
    expect(ctrl.getStatus().tidalEstuary.active).toBe(true);

    harness.swapRing(makeSpec({ generator: 'obsidian-steppes-v1' }));
    await flushMicrotasks();
    expect(ctrl.getStatus().obsidianSteppe.active).toBe(true);

    harness.swapRing(makeSpec({ generator: 'coral-atoll-v1' }));
    await flushMicrotasks();
    expect(ctrl.getStatus().coralLagoon.active).toBe(true);

    harness.swapRing(makeSpec({ generator: 'salt-flats-v1' }));
    await flushMicrotasks();
    expect(ctrl.getStatus().salarSaltflats.active).toBe(true);

    // Every engine loaded at most once.
    for (const [k, count] of Object.entries(spies.loadCounts)) {
      expect(count, `engine ${k} load count`).toBe(1);
    }

    ctrl.stop();
    director.dispose();
  });

  it('wakes dormant storm on lightning flash and dormant excavation on option-b-window guard ping', async () => {
    vi.stubGlobal('AudioWorkletNode', class FakeAudioWorkletNode {});
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const ctx = makeFakeAudioContext();
    const director = createAudioDirector({ context: ctx });
    const harness = makeHarness(makeSpec());
    const { mod: lightMod } = makeLightMod(1, 1);
    const spies = makeSpyLoaders();

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod,
      worldgenMod: null,
      engineLoaders: spies.loaders,
    });

    ctrl.unlock();
    await flushMicrotasks();
    expect(spies.loadCounts.storm).toBe(0);
    expect(spies.loadCounts.excavation).toBe(0);

    winTarget.emit('arcward:weather-flash', { distanceM: 2_500, intensity: 0.9 });
    winTarget.emit('arcward:digging-state', {
      active: true,
      lastReason: 'option-b-window',
      lastMessage: 'Protected Option B window glass',
    });
    await flushMicrotasks();
    expect(spies.loadCounts.storm).toBe(1);
    expect(ctrl.getStatus().storm.active).toBe(true);
    expect(spies.loadCounts.excavation).toBe(1);
    expect(ctrl.getStatus().excavation.active).toBe(true);

    ctrl.stop();
    director.dispose();
  });

  it('deduplicates concurrent loads, prevents mid-load disposal leaks, and isolates load/ready failures', async () => {
    vi.stubGlobal('AudioWorkletNode', class FakeAudioWorkletNode {});
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const ctx = makeFakeAudioContext();
    const director = createAudioDirector({ context: ctx });
    const harness = makeHarness(makeSpec({ generator: 'volcanic-caldera-v1' }));
    const { mod: lightMod } = makeLightMod(1, 1);

    let resolveVolcanic!: (fn: Awaited<ReturnType<AudioDirectorEngineLoaders['volcanic']>>) => void;
    let volcanicLoadCalls = 0;
    let volcanicMountCalls = 0;
    let stormFailCalls = 0;
    let glacierReadyFailCalls = 0;
    let glacierStopCalls = 0;

    const spies = makeSpyLoaders();
    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod,
      worldgenMod: null,
      engineLoaders: {
        ...spies.loaders,
        volcanic: () => {
          volcanicLoadCalls++;
          return new Promise((res) => {
            resolveVolcanic = res;
          });
        },
        storm: async () => {
          stormFailCalls++;
          throw new Error('chunk 404');
        },
        glacier: async () => {
          glacierReadyFailCalls++;
          return () =>
            ({
              ready: Promise.reject(new Error('CSP blocked addModule')),
              sample: emptyAlpineGlacierSample(),
              targets: computeAlpineGlacierTargets(emptyAlpineGlacierSample()),
              setSample: () => computeAlpineGlacierTargets(emptyAlpineGlacierSample()),
              reset() {},
              stats: async () => ({ blocks: 0 }),
              stop() {
                glacierStopCalls++;
              },
            }) as unknown as ReturnType<Awaited<ReturnType<AudioDirectorEngineLoaders['glacier']>>>;
        },
      },
    });

    ctrl.unlock();
    // Repeated polls while volcanic import is pending must not trigger duplicate loads.
    for (let i = 0; i < 6; i++) ctrl.sampleNow();
    expect(volcanicLoadCalls).toBe(1);

    // Failed storm chunk load does not crash or retry on repeated weather events.
    winTarget.emit('arcward:weather', { precipitation: 'rain', intensity: 0.7, windSpeedMps: 15 });
    await flushMicrotasks();
    expect(stormFailCalls).toBe(1);
    winTarget.emit('arcward:weather', { precipitation: 'rain', intensity: 0.8, windSpeedMps: 18 });
    ctrl.sampleNow();
    await flushMicrotasks();
    expect(stormFailCalls).toBe(1);
    expect(ctrl.getStatus().storm.active).toBe(false);

    // Failed ready (CSP/incognito) cleans up once and does not spam retries on subsequent polls.
    harness.swapRing(makeSpec({ generator: 'glacial-icecap-v1' }));
    await flushMicrotasks();
    expect(glacierStopCalls).toBe(1);
    ctrl.sampleNow();
    ctrl.sampleNow();
    await flushMicrotasks();
    expect(glacierReadyFailCalls).toBe(1);
    expect(ctrl.getStatus().glacier.active).toBe(false);

    // Dispose BEFORE volcanic dynamic import resolves -> late resolution must NOT mount or leak.
    ctrl.stop();
    resolveVolcanic(() => {
      volcanicMountCalls++;
      throw new Error('must not mount after stop()');
    });
    await flushMicrotasks();
    expect(volcanicMountCalls).toBe(0);
    expect(ctrl.volcanic).toBeNull();

    director.dispose();
  });
});
