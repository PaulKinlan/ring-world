import {
  type AlpineGlacierHandle,
  type AlpineGlacierSampleInput,
  type AuroraChoirHandle,
  type AuroraChoirSampleInput,
  type BeaconChimeParams,
  type BeaconChimesHandle,
  type BiomeAmbienceHandle,
  type BiomeAmbienceSample,
  type BuildersGateHandle,
  type BuildersGateSampleInput,
  type CaveDripHandle,
  type CaveDripSampleInput,
  AUDIO_DIRECTOR_FLAG as CORE_AUDIO_DIRECTOR_FLAG,
  type CoralLagoonHandle,
  type CoralLagoonSampleInput,
  type CylinderResonanceHandle,
  type CylinderResonanceSample,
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
  computeShelterHearthTargets,
  computeSoaringWindTargets,
  computeTidalEstuaryTargets,
  computeTransitMaglevTargets,
  computeVolcanicGeothermalTargets,
  computeWaterAcousticsTargets,
  createAudioDirector,
  type DesertCanyonHandle,
  type DesertCanyonSampleInput,
  type ExcavationBedHandle,
  type ExcavationBedSampleInput,
  type ExcavationStratum,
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
  emptyShelterHearthSample,
  emptySoaringWindSample,
  emptyTidalEstuarySample,
  emptyTransitMaglevSample,
  emptyTraversalAudioParams,
  emptyVolcanicGeothermalSample,
  emptyWaterAcousticsSample,
  emptyWeatherAudioParams,
  type HabitatAcousticsHandle,
  type HabitatAcousticsParams,
  habitatProfileFromRing,
  mergeAlpineGlacierSample,
  mergeAuroraChoirSample,
  mergeBuildersGateSample,
  mergeCaveDripSample,
  mergeCoralLagoonSample,
  mergeDesertCanyonSample,
  mergeExcavationBedSample,
  mergeObsidianSteppeSample,
  mergeRedwoodCanopySample,
  mergeShelterHearthSample,
  mergeSoaringWindSample,
  mergeTidalEstuarySample,
  mergeTransitMaglevSample,
  type ObsidianSteppeHandle,
  type ObsidianSteppeSampleInput,
  type RedwoodCanopyHandle,
  type RedwoodCanopySampleInput,
  type ShelterHearthHandle,
  type ShelterHearthSampleInput,
  type SoaringWindHandle,
  type SoaringWindSampleInput,
  type StormFrontAudioHandle,
  type TidalEstuaryHandle,
  type TidalEstuarySampleInput,
  type TransitMaglevHandle,
  type TransitMaglevSampleInput,
  type TraversalAudioHandle,
  type TraversalAudioParams,
  type TraversalCadenceInput,
  type VolcanicGeothermalHandle,
  type VolcanicGeothermalSample,
  type WaterAcousticsHandle,
  type WaterAcousticsSample,
  type WeatherAudioParams,
} from '@arcward/audio';
import type { LightSample, RingPos, RingSpec, StarClass } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import flag, { AUDIO_DIRECTOR_FLAG } from '../flags/audio-director.ts';
import { attachAudioDirector, type LightModuleLike } from './boot.ts';
import {
  AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
  AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS,
  AUDIO_DIRECTOR_BEACON_BASE_GAIN,
  AUDIO_DIRECTOR_BIOME_BASE_GAIN,
  AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
  AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
  AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
  AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS,
  AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
  AUDIO_DIRECTOR_DESERT_BASE_GAIN,
  AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
  AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
  AUDIO_DIRECTOR_GLOBAL_KEY,
  AUDIO_DIRECTOR_HABITAT_BASE_GAIN,
  AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
  AUDIO_DIRECTOR_MUSIC_BASE_GAIN,
  AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS,
  AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
  AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
  AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS,
  AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
  AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
  AUDIO_DIRECTOR_STATUS_EVENT,
  AUDIO_DIRECTOR_STORM_BASE_GAIN,
  AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS,
  AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS,
  AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
  AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN,
  AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
  AUDIO_DIRECTOR_WATER_BASE_GAIN,
  type AudioCaptionDetail,
  type AudioDirectorStatus,
  acousticCueToCaptionDetail,
  type BeaconLandmarkCandidate,
  buildAlpineGlacierSample,
  buildAuroraChoirSample,
  buildBeaconChimeParams,
  buildBiomeAmbienceSample,
  buildBuildersGateSample,
  buildCaveDripSample,
  buildCoralLagoonSample,
  buildCylinderResonanceSample,
  buildDesertCanyonSample,
  buildExcavationBedSample,
  buildObsidianSteppeSample,
  buildRedwoodCanopySample,
  buildShelterHearthSample,
  buildSoaringWindSample,
  buildTidalEstuarySample,
  buildTransitMaglevSample,
  buildVolcanicGeothermalSample,
  buildWaterAcousticsSample,
  classifyTraversalMode,
  createEclipseTracker,
  deriveHabitatBiomeMix,
  detectEclipseTransition,
  EXCAVATION_ACTIVITY_DECAY_MS,
  extractStormWeatherSample,
  generateDeterministicBeaconCandidates,
  isPoseInOptionBWindow,
  normalizeCaveAcousticTheme,
  normalizeDigStratum,
  resolveAudioDirectorAuroraChoirStatus,
  resolveAudioDirectorBuildersGateStatus,
  resolveAudioDirectorCaveDripStatus,
  resolveAudioDirectorCoralLagoonStatus,
  resolveAudioDirectorExcavationStatus,
  resolveAudioDirectorMaglevStatus,
  resolveAudioDirectorObsidianSteppeStatus,
  resolveAudioDirectorRedwoodCanopyStatus,
  resolveAudioDirectorShelterStatus,
  resolveAudioDirectorSoaringWindStatus,
  resolveAudioDirectorTidalEstuaryStatus,
  resolveAuroraChoirMode,
  resolveCoralLagoonMode,
  resolveGeneratorWaterProfile,
  resolveNearbyBeaconChimeSources,
  resolveObsidianSteppeMode,
  resolveRedwoodCanopyMode,
  resolveTidalEstuaryMode,
  resolveTraversalSurfaceForPose,
  ringSpecToHabitatRing,
  ringSpecToMusicSeed,
  shouldToggleAudioDirectorMute,
  weatherDetailToStormIntensity,
  windSpeedToIntensity,
} from './types.ts';

type Listener = (ev: Event) => void;

class FakeEventTarget {
  readonly listeners = new Map<string, Set<Listener>>();
  readonly dispatched: Array<{ type: string; detail: unknown }> = [];
  queryMatch: Record<string, object | null> = {};

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: Event): boolean {
    const detail = (ev as CustomEvent<unknown>).detail;
    this.dispatched.push({ type: ev.type, detail });
    const set = this.listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    return true;
  }

  emit(type: string, detail?: unknown): void {
    this.dispatchEvent({ type, detail } as unknown as Event);
  }

  querySelector(selector: string): object | null {
    return this.queryMatch[selector] ?? null;
  }
}

function makeSpec(overrides: Partial<RingSpec> & { starClass?: StarClass } = {}): RingSpec {
  const { starClass = 'yellow', ...rest } = overrides;
  return {
    gen: '1',
    name: 'amber-arch',
    seed: 0x1234_5678n,
    ringClass: 'orbital',
    radiusM: 3e9,
    widthM: 1_600_000,
    circumferenceM: 18_849_555_921,
    rimWallHeightM: 1_600_000,
    gravityG: 1,
    spinMps: 171_500,
    rotationS: 109_900,
    star: {
      starClass,
      luminositySun: 1,
      colorRGB: [1, 0.96, 0.9],
      angularRadiusRad: 0.0046,
    },
    light: {
      kind: 'squares',
      plates: {
        count: 12,
        plateRadiusM: 1.5e9,
        angularLength: 0.25,
        periodS: 86_400,
        phase: 0,
      },
    },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    condition: 'pristine',
    ...rest,
  };
}

function createFakeApp(initialSpec: RingSpec = makeSpec()) {
  const simHandlers = new Map<string, Set<(msg: unknown) => void>>();
  const ringHandlers = new Set<(next: AppRingUpdate) => void>();

  let currentSpec = initialSpec;
  let liveView: LiveViewPose = {
    tick: 1,
    pos: { ts0: 0, s: 100, u: 0, h: 10 },
    look: [0, 0],
  };

  const app = {
    get spec() {
      return currentSpec;
    },
    readLiveView: () => liveView,
    readCurrentView: () => ({
      pos: liveView.pos,
      look: liveView.look,
      timeS: 42,
      mode: 'walk' as const,
    }),
    sim: {
      on(type: string, fn: (msg: unknown) => void) {
        let set = simHandlers.get(type);
        if (!set) {
          set = new Set();
          simHandlers.set(type, set);
        }
        set.add(fn);
        return () => {
          simHandlers.get(type)?.delete(fn);
        };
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
    setLivePose(pos: RingPos, look: readonly [number, number] = [0, 0]) {
      liveView = { tick: liveView.tick + 1, pos, look };
    },
    emitSim(type: string, msg: unknown) {
      const set = simHandlers.get(type);
      if (!set) return;
      for (const fn of Array.from(set)) fn(msg);
    },
    swapRing(nextSpec: RingSpec) {
      currentSpec = nextSpec;
      const update = {
        spec: nextSpec,
        timeS: 0,
      } as unknown as AppRingUpdate;
      for (const fn of Array.from(ringHandlers)) fn(update);
    },
  };
}

describe('apps/web/src/audio-director', () => {
  it('connects ring-seeded music to RingSpec, updates on onRingChange, and syncs a11y + weather + caves', () => {
    const now = 10_000;
    const winTarget = new FakeEventTarget() as unknown as Window & Record<string, unknown>;
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp(
      makeSpec({ seed: 11n, starClass: 'red', ringClass: 'bishop', radiusM: 1e6 }),
    );
    const director = createAudioDirector({ context: null, nowMs: () => now });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod: null,
    });

    // Initial red-star bishop profile -> dorian mode
    expect(ctrl.music.profile.starClass).toBe('red');
    expect(ctrl.music.profile.modeName).toBe('dorian');
    expect(winTarget[AUDIO_DIRECTOR_GLOBAL_KEY]).toBe(ctrl);

    // Hot-swap to white-star great ring -> open-fifth mode & longer dissolve tail
    const prevTail = ctrl.music.profile.dissolveTailS;
    fake.swapRing(makeSpec({ seed: 99n, starClass: 'white', ringClass: 'great', radiusM: 1.5e11 }));
    expect(ctrl.music.profile.starClass).toBe('white');
    expect(ctrl.music.profile.modeName).toBe('open-fifth');
    expect(ctrl.music.profile.dissolveTailS).toBeGreaterThan(prevTail);

    // Weather event modulates windIntensity & StormSeverity ('warning' | 'watch' | 'calm') ducking
    docTarget.emit('arcward:weather', { windSpeedMps: 18, severity: 'warning' });
    expect(ctrl.music.params.windIntensity).toBeCloseTo(0.75, 2);
    expect(ctrl.music.params.duck).toBeCloseTo(0.35, 2);

    docTarget.emit('arcward:weather', { windSpeedMps: 12, severity: 'watch' });
    expect(ctrl.music.params.windIntensity).toBeCloseTo(0.5, 2);
    expect(ctrl.music.params.duck).toBeCloseTo(0.2, 2);

    docTarget.emit('arcward:weather', { windSpeedMps: 6, severity: 'calm' });
    expect(ctrl.music.params.windIntensity).toBeCloseTo(0.25, 2);
    expect(ctrl.music.params.duck).toBe(0);

    // Underground caves event modulates enclosure
    docTarget.emit('arcward:underground-cave-acoustics', { enclosure: 0.82 });
    expect(ctrl.music.params.enclosure).toBeCloseTo(0.82, 2);

    // a11y-settings updates sync mono & per-category gains into BOTH director and music
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      effectsGain: 0.4,
      uiGain: 0.25,
    });
    const mix = director.getMixState();
    expect(mix.mono).toBe(true);
    expect(mix.categories.ambience).toBeCloseTo(0.5, 2);
    expect(mix.categories.weather).toBeCloseTo(0.5, 2);
    expect(mix.categories.stings).toBeCloseTo(0.4, 2);
    expect(mix.categories.ui).toBeCloseTo(0.25, 2);
    expect(ctrl.music.params.mono).toBe(true);
    expect(ctrl.music.params.gain).toBeCloseTo(AUDIO_DIRECTOR_MUSIC_BASE_GAIN * 0.5, 3);

    ctrl.stop();
    expect(winTarget[AUDIO_DIRECTOR_GLOBAL_KEY]).toBeUndefined();
    expect(ctrl.getStatus().active).toBe(false);
    director.dispose();
  });

  it('triggers earned blooms for discovery, survey, eclipse, dawn, and arch-rise and bridges cues to WCAG captions', () => {
    let now = 5_000;
    let sunVisible = 1;
    let skyLight = 1;
    const lightMod: LightModuleLike = {
      createLightSample: () => ({ sunVisible: 1, skyLight: 1 }) as unknown as LightSample,
      lightAtInto: (_spec, _s, _u, _t, out) => {
        (out as { sunVisible: number; skyLight: number }).sunVisible = sunVisible;
        (out as { sunVisible: number; skyLight: number }).skyLight = skyLight;
      },
    };

    const winTarget = new FakeEventTarget() as unknown as Window & Record<string, unknown>;
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp();
    const director = createAudioDirector({ context: null, nowMs: () => now });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod,
      worldgenMod: null,
    });

    const captions = (): AudioCaptionDetail[] =>
      docTarget.dispatched
        .filter((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)
        .map((e) => e.detail as AudioCaptionDetail);

    // 1. Discovery -> 'overlook' bloom + WCAG caption
    fake.emitSim('discovery', { entry: { id: 'ridge-1' } });
    expect(ctrl.getStatus().lastBloom).toBe('overlook');
    expect(captions().some((c) => c.label === 'Overlook discovery motif')).toBe(true);

    // 2. Survey after cooldown -> 'horizon' bloom
    now += 10_000;
    fake.emitSim('survey', { distanceM: 500 });
    expect(ctrl.getStatus().lastBloom).toBe('horizon');
    expect(captions().some((c) => c.label === 'Distant horizon motif')).toBe(true);

    // 3. Sunlit -> shadow-square eclipse drop -> 'eclipse' bloom
    now += 10_000;
    sunVisible = 0.08;
    skyLight = 0.35;
    ctrl.sampleNow();
    expect(ctrl.getStatus().lastBloom).toBe('eclipse');
    expect(ctrl.music.params.eclipse).toBeCloseTo(0.92, 2);
    expect(captions().some((c) => c.label === 'Eclipse hushed resonance')).toBe(true);

    // 4. Sustained deep night (>= 12 s) -> sunlit dawn -> 'dawn' bloom
    sunVisible = 0;
    skyLight = 0.02;
    for (let i = 0; i < 4; i++) {
      now += 4_000;
      ctrl.sampleNow();
    }
    now += 4_000;
    sunVisible = 0.95;
    skyLight = 0.9;
    ctrl.sampleNow();
    expect(ctrl.getStatus().lastBloom).toBe('dawn');
    expect(captions().some((c) => c.label === 'Dawn ambient harmony rising')).toBe(true);

    // 5. High-ground upward arch gaze -> 'arch-rise' bloom
    now += 10_000;
    fake.setLivePose({ ts0: 0, s: 100, u: 0, h: 180 }, [0, 0.32]);
    ctrl.sampleNow();
    expect(ctrl.getStatus().lastBloom).toBe('arch-rise');
    expect(captions().some((c) => c.label === 'Arch horizon chord swelling')).toBe(true);

    // 6. Arbitrary AcousticCue emitted on director.cues projects bearing relative to listener yaw
    fake.setLivePose({ ts0: 0, s: 100, u: 0, h: 180 }, [0, 0]); // facing +s; right = +u (bearing 90°)
    director.emitCue({
      kind: 'waterfall',
      caption: 'Roaring cascade ahead-right',
      intensity: 0.8,
      bearingDeg: 90,
    });
    const lastCap = captions().at(-1);
    expect(lastCap?.kind).toBe('director-waterfall');
    expect(lastCap?.direction).toBe('right');
    expect(lastCap?.pan).toBe(1);

    ctrl.stop();
    director.dispose();
  });

  it('handles gesture unlock, Alt+Shift+D mute guards, status events, and idempotent stop()', () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp();
    const director = createAudioDirector({ context: null });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
    });

    expect(ctrl.unlocked).toBe(false);
    expect(ctrl.muted).toBe(false);

    // First pointerdown unlocks audio
    winTarget.emit('pointerdown');
    expect(ctrl.unlocked).toBe(true);

    // Plain KeyD, Ctrl+Alt+Shift+D, IME, repeat, inputs, modals, and Clean View are ignored
    expect(shouldToggleAudioDirectorMute({ code: 'KeyD' })).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({ code: 'KeyD', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({
        code: 'KeyD',
        altKey: true,
        shiftKey: true,
        isComposing: true,
      }),
    ).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({ code: 'KeyD', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({
        code: 'KeyD',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);

    docTarget.queryMatch['.aw-ui.aw-clean'] = {};
    expect(
      shouldToggleAudioDirectorMute(
        { code: 'KeyD', altKey: true, shiftKey: true },
        docTarget as unknown as Document,
      ),
    ).toBe(false);
    delete docTarget.queryMatch['.aw-ui.aw-clean'];

    // Valid Alt+Shift+D mutes both director & music and emits status event + caption
    let prevented = false;
    winTarget.dispatchEvent({
      type: 'keydown',
      code: 'KeyD',
      altKey: true,
      shiftKey: true,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as Event);
    expect(prevented).toBe(true);
    expect(ctrl.muted).toBe(true);
    expect(director.getMixState().muted).toBe(true);
    expect(ctrl.music.params.gain).toBe(0);

    const statusEvents = docTarget.dispatched
      .filter((e) => e.type === AUDIO_DIRECTOR_STATUS_EVENT)
      .map((e) => e.detail as AudioDirectorStatus);
    expect(statusEvents.at(-1)?.muted).toBe(true);

    // Toggle back unmuted
    expect(ctrl.toggleMute()).toBe(false);
    expect(ctrl.muted).toBe(false);
    expect(ctrl.music.params.gain).toBeCloseTo(AUDIO_DIRECTOR_MUSIC_BASE_GAIN, 3);

    // Idempotent stop removes all listeners and ignores post-stop cues/keys
    ctrl.stop();
    ctrl.stop();
    const countAfterStop = docTarget.dispatched.length;
    director.emitCue({ kind: 'wind', caption: 'Post-stop wind', intensity: 0.5 });
    expect(docTarget.dispatched.length).toBe(countAfterStop);
    expect(winTarget.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather')?.size ?? 0).toBe(0);
    director.dispose();
  });

  it('validates pure helper edge cases and flag cold-boot bundle hygiene', () => {
    expect(windSpeedToIntensity(-5)).toBe(0);
    expect(windSpeedToIntensity(Number.NaN)).toBe(0);
    expect(windSpeedToIntensity(48)).toBe(1);

    const tracker = createEclipseTracker();
    expect(detectEclipseTransition(tracker, 0.1, 0.3, 1_000)).toBe(false); // never sunlit yet
    expect(detectEclipseTransition(tracker, 0.8, 0.9, 2_000)).toBe(false); // sunlit
    expect(detectEclipseTransition(tracker, 0.1, 0.3, 3_000)).toBe(true); // eclipse onset!
    expect(detectEclipseTransition(tracker, 0.1, 0.3, 4_000)).toBe(false); // already in eclipse

    const leftCue = acousticCueToCaptionDetail(
      {
        id: 'c1',
        seq: 1,
        kind: 'thunder',
        caption: 'Distant thunder',
        intensity: 0.9,
        bearingDeg: 270, // -u => left when facing +s (yaw = 0)
        distM: 1200,
        pos: null,
        timestampMs: 500,
        expiresAtMs: 4000,
      },
      0,
    );
    expect(leftCue.direction).toBe('left');
    expect(leftCue.pan).toBe(-1);

    // Flag name parity & ringSpecToMusicSeed condition patina mapping
    expect(AUDIO_DIRECTOR_FLAG).toBe(CORE_AUDIO_DIRECTOR_FLAG);
    expect(flag.name).toBe('audio-director');
    const wreckedSeed = ringSpecToMusicSeed(
      makeSpec({ starClass: 'orange', condition: 'wrecked', radiusM: 6.4e6 }),
    );
    expect(wreckedSeed?.starClass).toBe('orange');
    expect(wreckedSeed?.age).toBe(0.95);
    expect(ringSpecToMusicSeed(null)).toBeNull();
  });

  it('wires live habitat-acoustics into AudioDirector with O’Neill FDN, >600 m AGL, daylight, storm, a11y, fallback & clean stop()', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const openSpec = makeSpec({ ends: 'rim', radiusM: 3e9, oceanFraction: 0.4 });
    const oneillSpec = makeSpec({
      name: 'island-three',
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      oceanFraction: 0.35,
    });
    const harness = createFakeApp(openSpec);
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    const paramUpdates: Array<Readonly<Partial<HabitatAcousticsParams>>> = [];
    const ringUpdates: Array<unknown> = [];
    let habitatStopped = 0;
    let currentProfile = habitatProfileFromRing(ringSpecToHabitatRing(openSpec));
    let connectedDest: AudioNode | null = null;

    const fakeLightMod: LightModuleLike = {
      createLightSample: () =>
        ({ sunVisible: 0.4, skyLight: 0.5, sunDir: [0, 1, 0], shade: 0 }) as unknown as LightSample,
      lightAtInto: (_spec, _s, _u, _t, out) => {
        out.sunVisible = 0.25;
        out.skyLight = 0.4;
        return out;
      },
    };

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: fakeLightMod,
      worldgenMod: null,
      startHabitat: (_ctx, dest, opts) => {
        connectedDest = dest;
        currentProfile = habitatProfileFromRing(opts.ring);
        if (opts.initialParams) paramUpdates.push({ ...opts.initialParams });
        const handle: HabitatAcousticsHandle = {
          ready: Promise.resolve(),
          get profile() {
            return currentProfile;
          },
          setParams(patch) {
            paramUpdates.push({ ...patch });
          },
          setRing(ring) {
            ringUpdates.push(ring);
            currentProfile = habitatProfileFromRing(ring);
            return currentProfile;
          },
          stats: async () => ({
            blocks: 1,
            isEnclosedCylinder: currentProfile.isEnclosedCylinder,
            rt60S: currentProfile.rt60S,
            activeChirps: 0,
            peakAbs: 0.1,
          }),
          stop() {
            habitatStopped++;
          },
        };
        return handle;
      },
    });

    // Unlock attaches habitat-acoustics to the director's ambience bus.
    ctrl.unlock();
    await Promise.resolve();
    expect(connectedDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().habitat.active).toBe(true);
    expect(ctrl.getStatus().habitat.isEnclosedCylinder).toBe(false);
    expect(ctrl.getStatus().habitat.rt60S).toBe(0);

    // Hot-swap into an enclosed O'Neill cylinder -> FDN reverb engages (`rt60S > 0`).
    harness.swapRing(oneillSpec);
    expect(ringUpdates).toHaveLength(1);
    expect(ctrl.getStatus().habitat.isEnclosedCylinder).toBe(true);
    expect(ctrl.getStatus().habitat.rt60S).toBeGreaterThan(1.2);

    // Climb above 600 m AGL & sample -> altitude whistle + twilight daylight propagate.
    harness.setLivePose({ ts0: 0, s: 100, u: 0, h: 820 }, [0, 0]);
    ctrl.sampleNow();
    const afterAltitude = paramUpdates[paramUpdates.length - 1];
    expect(afterAltitude?.aglM).toBeGreaterThan(600);
    expect(afterAltitude?.biome).toBe('alpine');
    expect(afterAltitude?.daylight).toBeCloseTo(0.75 * 0.25 + 0.25 * 0.4, 2);

    // Weather storm event propagates stormIntensity ducking cleanly.
    docTarget.emit('arcward:weather', { windSpeedMps: 20, severity: 'storm' });
    expect(ctrl.getStatus().habitat.stormIntensity).toBe(0.85);
    expect(paramUpdates[paramUpdates.length - 1]?.stormIntensity).toBe(0.85);

    // a11y mono + reducedMotion + ambienceGain + mute all sync into habitat-acoustics.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.mono).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_HABITAT_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);

    // Helper coverage
    expect(weatherDetailToStormIntensity({ stormIntensity: 0.62 })).toBe(0.62);
    expect(weatherDetailToStormIntensity({ severity: 'gale' })).toBe(0.45);
    expect(deriveHabitatBiomeMix(4, 2, 0.4).biome).toBe('coast');
    expect(deriveHabitatBiomeMix(220, 2, 0.4).biome).toBe('meadow');

    // Clean idempotent stop() tears down habitat handle & reducedMotion listeners.
    ctrl.stop();
    ctrl.stop();
    expect(habitatStopped).toBe(1);
    expect(ctrl.habitat).toBeNull();
    expect(ctrl.getStatus().habitat.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects (headless/CSP): never throws!
    const fallbackCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        profile: habitatProfileFromRing(null),
        setParams() {},
        setRing: () => habitatProfileFromRing(null),
        stats: async () => ({
          blocks: 0,
          isEnclosedCylinder: false,
          rt60S: 0,
          activeChirps: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.habitat).toBeNull();
      expect(fallbackCtrl.getStatus().habitat.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live traversal-audio into AudioDirector with 120 Hz-safe velocity, O’Neill metal mullions, glider/fly, vacuum, a11y & clean stop()', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const openSpec = makeSpec({
      ends: 'rim',
      radiusM: 3e9,
      circumferenceM: 18_849_555_921,
      oceanFraction: 0.4,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const oneillBanded = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      oceanFraction: 0.3,
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const harness = createFakeApp(openSpec);
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    const paramUpdates: Array<Readonly<Partial<TraversalAudioParams>>> = [];
    const cadenceCalls: TraversalCadenceInput[] = [];
    let connectedDest: AudioNode | null = null;
    let resetCalls = 0;
    let stopCalls = 0;
    let now = 1_000;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: (_ctx, dest, opts) => {
        connectedDest = dest;
        if (opts.initialParams) paramUpdates.push({ ...opts.initialParams });
        const handle: TraversalAudioHandle = {
          ready: Promise.resolve(),
          params: emptyTraversalAudioParams(),
          setParams(patch) {
            paramUpdates.push({ ...patch });
          },
          trigger() {},
          advanceCadence(input) {
            cadenceCalls.push(input);
            return null;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({ blocks: 1, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 }),
          stop() {
            stopCalls++;
          },
        };
        return handle;
      },
    });

    ctrl.unlock();
    await Promise.resolve();
    expect(connectedDest).toBe(director.categoryInput('footsteps'));
    expect(ctrl.getStatus().traversal.active).toBe(true);

    // 1. Prime baseline at h = 12.5 m (agl ~ 0.5 m grounded), then sprint at ~9.5 m/s across 120 Hz (8 ms) frames!
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 10, u: 0, h: 12.5 },
      look: [0, 0],
      mode: 'walk',
      timeS: 1,
    });
    for (let i = 1; i <= 4; i++) {
      now += 8;
      harness.emitSim('view', {
        type: 'view',
        pos: { ts0: 0, s: 10 + i * 0.076, u: 0, h: 12.5 },
        look: [0, 0],
        mode: 'walk',
        timeS: 1 + i * 0.008,
      });
    }
    expect(ctrl.getStatus().traversal.mode).toBe('sprint');
    expect(ctrl.getStatus().traversal.speedMps).toBeCloseTo(9.5, 0);
    expect(cadenceCalls.length).toBeGreaterThanOrEqual(2);

    // 2. Airborne glide descent -> 'glider' mode with negative verticalSpeedMps.
    now += 40;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 11.1, u: 0, h: 42 },
      look: [0.1, -0.1],
      mode: 'walk',
      timeS: 2,
    });
    now += 50;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 12.1, u: 0, h: 41.2 },
      look: [0.2, -0.15],
      mode: 'walk',
      timeS: 2.05,
    });
    expect(ctrl.getStatus().traversal.mode).toBe('glider');
    expect(ctrl.getStatus().traversal.grounded).toBe(false);
    expect(ctrl.getStatus().traversal.verticalSpeedMps).toBeLessThan(-10);

    // 3. Surface classification across O'Neill Option B metal mullions & Ringworld biomes.
    expect(
      resolveTraversalSurfaceForPose(oneillBanded, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0), // 5120 / 20480 = 0.25 -> window strip 1!
    ).toBe('metal');
    // Defaulted `oneill-banded-v1` cylinder omits `bands` (`generate.ts` omits `DEFAULT_RING_BANDS`),
    // yet must still classify window strips & mullions as `metal` and land interior as terrain (#5323).
    const oneillDefaulted = makeSpec({
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: undefined,
      circumferenceM: 20_480,
      oceanFraction: 0,
    });
    expect(
      resolveTraversalSurfaceForPose(oneillDefaulted, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0), // 5120 / 20480 = 0.25 -> window strip 1
    ).toBe('metal');
    expect(
      resolveTraversalSurfaceForPose(oneillDefaulted, { ts0: 26, s: 0, u: 0, h: 5 }, 5, 0), // 1664 / 20480 = 0.08125 -> land strip 0 center
    ).toBe('grass');
    expect(
      resolveTraversalSurfaceForPose(oneillDefaulted, { ts0: 0, s: 20, u: 0, h: 5 }, 5, 0), // frac < 0.025 -> mullion border
    ).toBe('metal');
    // Odd `bands: 3` (= 3 pairs = 6 strips) aligns strip 1 (5120 m) as window `metal` and strip 2 (8500 m) as land.
    const oneillOdd = { ...oneillDefaulted, bands: 3 };
    expect(resolveTraversalSurfaceForPose(oneillOdd, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0)).toBe(
      'metal',
    );
    expect(resolveTraversalSurfaceForPose(oneillOdd, { ts0: 0, s: 8_500, u: 0, h: 5 }, 5, 0)).toBe(
      'grass',
    );
    // Continuous Option A cylinder (`oneill-habitat-v1`) with omitted `bands` remains normal terrain.
    const oneillOptionA = makeSpec({
      ends: 'caps',
      generator: 'oneill-habitat-v1',
      bands: undefined,
      circumferenceM: 20_480,
      oceanFraction: 0,
    });
    expect(resolveTraversalSurfaceForPose(oneillOptionA, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0)).toBe(
      'grass',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 1 }, 0.8, 0.2)).toBe(
      'shallow_water',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 4 }, 4, 0)).toBe(
      'sand',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 500 }, 500, 0)).toBe(
      'snow',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 240 }, 240, 0)).toBe(
      'rock',
    );
    expect(classifyTraversalMode('walk', true, 15.0, 0)).toBe('dash');
    expect(classifyTraversalMode('fly', false, 60, 0)).toBe('fly');

    // 4. Ring swap into vacuum O'Neill cylinder resets cadence & sends airDensity = 0.
    harness.swapRing(oneillBanded);
    expect(resetCalls).toBe(1);
    expect(paramUpdates[paramUpdates.length - 1]?.airDensity).toBe(0);

    // 5. a11y-settings sync (`monoAudio`, `effectsGain`, `reducedMotion`) + mute.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      effectsGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.mono).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);

    // 6. Clean idempotent stop() tears down traversal handle.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(ctrl.traversal).toBeNull();
    expect(ctrl.getStatus().traversal.active).toBe(false);

    // 7. Graceful fallback when AudioWorklet `ready` rejects.
    const fallbackCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        params: emptyTraversalAudioParams(),
        setParams() {},
        trigger() {},
        advanceCadence: () => null,
        reset() {},
        stats: async () => ({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.traversal).toBeNull();
      expect(fallbackCtrl.getStatus().traversal.active).toBe(false);
    });
    fallbackCtrl.stop();

    // 8. Uphill walking on a 10° slope with EYE_HEIGHT_M = 1.65 m stays grounded cleanly without 500 ms polling.
    const uphillCadence: TraversalCadenceInput[] = [];
    let uphillNow = 5_000;
    const uphillCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => uphillNow,
      pollMs: 0,
      lightMod: null,
      worldgenMod: {
        ringContext: () => ({}) as unknown as import('@arcward/worldgen').RingContext,
        heightAt: (_ctx, _ts0, s) => 10 + 0.2 * s,
      },
      startHabitat: null,
      startTraversal: () => ({
        ready: Promise.resolve(),
        params: emptyTraversalAudioParams(),
        setParams() {},
        trigger() {},
        advanceCadence(input) {
          uphillCadence.push(input);
          return null;
        },
        reset() {},
        stats: async () => ({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 }),
        stop() {},
      }),
    });
    uphillCtrl.unlock();
    for (let step = 0; step <= 6; step++) {
      const sPos = step * 1.5; // Climbs +1.8 m total across 6 steps (> old 1.8 m stale margin!)
      const groundAtS = 10 + 0.2 * sPos;
      if (step > 0) uphillNow += 150;
      harness.emitSim('view', {
        type: 'view',
        pos: { ts0: 0, s: sPos, u: 0, h: groundAtS + 1.65 },
        look: [0, 0],
        mode: 'walk',
        timeS: 10 + step * 0.15,
      });
    }
    expect(uphillCadence.length).toBe(6);
    expect(uphillCadence.every((c) => c.grounded)).toBe(true);
    uphillCtrl.stop();
    director.dispose();
  });

  it('wires live storm-audio into weather bus on unlock, reacts to window/doc weather + coupled storms + flashes, enforces vacuum silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const airlessSpec = makeSpec({
      name: 'airless-storm-ring',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const earthSpec = makeSpec({
      name: 'stormy-ring',
      oceanFraction: 0.5,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const harness = createFakeApp(earthSpec);
    let closedCount = 0;
    const closeCount = () => closedCount;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    let now = 20_000;
    const director = createAudioDirector({
      context: fakeCtx,
      nowMs: () => now,
    });
    let startedDest: AudioNode | null = null;
    const paramUpdates: Array<Partial<WeatherAudioParams>> = [];
    const thunderTriggers: Array<{ distanceM: number; azimuthRad: number; intensity: number }> = [];
    let resetCalls = 0;
    let stopCalls = 0;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: null,
      startStorm: (_ctx, destination, options): StormFrontAudioHandle => {
        startedDest = destination;
        if (options.initialParams) paramUpdates.push({ ...options.initialParams });
        const cur = emptyWeatherAudioParams();
        return {
          ready: Promise.resolve(),
          params: cur,
          setParams(patch) {
            paramUpdates.push({ ...patch });
          },
          triggerThunder(distanceM, azimuthRad = 0, intensity = 1) {
            thunderTriggers.push({ distanceM, azimuthRad, intensity });
            return distanceM / 343;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeThunder: 0,
            pendingThunder: 0,
            precipEnvelope: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    // Not started before gesture unlock.
    expect(ctrl.storm).toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(false);

    // 1. Unlock connects storm-audio straight into director.categoryInput('weather').
    ctrl.unlock();
    expect(ctrl.storm).not.toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('weather'));

    // 2. Live WeatherHudSnapshot on window drives precipitation ('snow'), wind, stormCellDistM & airDensity.
    winTarget.emit('arcward:weather', {
      precipKind: 'snow',
      precipRate: 0.72,
      windSpeedMps: 19,
      stormCellDistM: 12_000,
      airDensity: 0.92,
      severity: 'watch',
    });
    const afterSnow = paramUpdates[paramUpdates.length - 1];
    expect(afterSnow?.precipitation).toBe('snow');
    expect(afterSnow?.intensity).toBeCloseTo(0.72, 2);
    expect(afterSnow?.windSpeedMps).toBeCloseTo(19, 1);
    expect(afterSnow?.airDensity).toBeCloseTo(0.92, 2);
    expect(ctrl.getStatus().storm.precipitation).toBe('snow');

    // Explicit precipKind: 'none' enforces calm silence (intensity = 0).
    expect(
      extractStormWeatherSample({ precipKind: 'none', precipRate: 0, windSpeedMps: 4 }, 1)
        .intensity,
    ).toBe(0);

    // 3. Live WeatherCoupledDetail on doc extracts dust storm wind vector & triggers distance-delayed thunder on cooldown.
    docTarget.emit('arcward:weather-coupled', {
      stormIntensity: 0.9,
      stormAzRad: Math.PI * 0.5,
      sample: {
        precipKind: 'dust',
        precipRate: 0.84,
        windS_mps: 24,
        windU_mps: 10,
        stormCellDistM: 3_430,
        airDensity: 1,
        stormAzRad: Math.PI * 0.5,
      },
    });
    const afterCoupled = paramUpdates[paramUpdates.length - 1];
    expect(afterCoupled?.precipitation).toBe('dust');
    expect(afterCoupled?.intensity).toBeCloseTo(0.84, 2);
    expect(afterCoupled?.windSpeedMps).toBeCloseTo(26, 1);
    expect(thunderTriggers.length).toBe(1);
    expect(thunderTriggers[0]?.distanceM).toBe(3_430);
    expect(thunderTriggers[0]?.azimuthRad).toBeCloseTo(Math.PI * 0.5, 2);

    // Cooldown suppresses immediate duplicate auto-thunder.
    now += 2_000;
    docTarget.emit('arcward:weather-coupled', {
      stormIntensity: 0.9,
      sample: {
        precipKind: 'dust',
        precipRate: 0.86,
        windS_mps: 24,
        windU_mps: 10,
        stormCellDistM: 3_200,
        airDensity: 1,
      },
    });
    expect(thunderTriggers.length).toBe(1);

    // After cooldown expires, next coupled storm pulse fires rolling thunder again.
    now += AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS;
    docTarget.emit('arcward:weather-coupled', {
      stormIntensity: 0.9,
      sample: {
        precipKind: 'dust',
        precipRate: 0.86,
        windS_mps: 24,
        windU_mps: 10,
        stormCellDistM: 3_200,
        airDensity: 1,
      },
    });
    expect(thunderTriggers.length).toBe(2);

    // 4. Lightning flash event on window triggers immediate thunder with exact pan->azimuth mapping (and dedupes bubbling).
    const flashEv = {
      type: 'arcward:weather-flash',
      detail: { distanceM: 1_029, pan: 0.5, intensity: 0.9 },
    } as unknown as Event;
    winTarget.dispatchEvent(flashEv);
    docTarget.dispatchEvent(flashEv);
    expect(thunderTriggers.length).toBe(3);
    expect(thunderTriggers[2]?.distanceM).toBe(1_029);
    expect(Math.sin(thunderTriggers[2]?.azimuthRad ?? 0)).toBeCloseTo(0.5, 3);

    // 5. Cave shelter muffles storm audio cleanly.
    docTarget.emit('arcward:underground-cave-acoustics', { enclosure: 0.8 });
    expect(paramUpdates[paramUpdates.length - 1]?.shelter).toBeCloseTo(0.8, 2);

    // 6. a11y-settings sync (monoAudio, effectsGain, reducedMotion) + mute.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      effectsGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.mono).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_STORM_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);
    // Flash while muted does not trigger thunder.
    winTarget.emit('arcward:weather-flash', { distanceM: 500, pan: 0, intensity: 1 });
    expect(thunderTriggers.length).toBe(3);
    ctrl.setMuted(false);

    // 7. Ring swap into airless ring resets storm handle & enforces strict vacuum silence (airDensity = 0, intensity = 0).
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(1);
    expect(paramUpdates[paramUpdates.length - 1]?.airDensity).toBe(0);
    expect(paramUpdates[paramUpdates.length - 1]?.intensity).toBe(0);
    winTarget.emit('arcward:weather', {
      precipKind: 'rain',
      precipRate: 1,
      windSpeedMps: 30,
      stormCellDistM: 1_000,
      airDensity: 1,
    });
    expect(ctrl.getStatus().storm.airDensity).toBe(0);
    expect(ctrl.getStatus().storm.intensity).toBe(0);
    winTarget.emit('arcward:weather-flash', { distanceM: 500, pan: 0, intensity: 1 });
    expect(thunderTriggers.length).toBe(3);

    // 8. Clean idempotent stop() tears down handle, detaches BOTH window and doc weather listeners, and never closes ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closeCount()).toBe(0);
    expect(ctrl.storm).toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(false);
    expect(winTarget.listeners.get('arcward:weather')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:weather-coupled')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:weather-flash')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather-coupled')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather-flash')?.size ?? 0).toBe(0);

    // 9. Graceful fallback when AudioWorklet `ready` rejects.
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
      startStorm: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        params: emptyWeatherAudioParams(),
        setParams() {},
        triggerThunder: () => -1,
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeThunder: 0,
          pendingThunder: 0,
          precipEnvelope: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.storm).toBeNull();
      expect(fallbackCtrl.getStatus().storm.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live biome-ambience into soundscape bus on unlock, reacts to coast/alpine/axial/Option-B/submerged, airless reset, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const coastalSpec = makeSpec({
      name: 'emerald-coast',
      ends: 'rim',
      oceanFraction: 0.65,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const oneillBanded = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      oceanFraction: 0.45,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      name: 'airless-biome-ring',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });

    const harness = createFakeApp(coastalSpec);
    let closedCount = 0;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let startedDest: AudioNode | null = null;
    const sampleUpdates: Array<Partial<BiomeAmbienceSample>> = [];
    let resetCalls = 0;
    let stopCalls = 0;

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
      startBiome: (_ctx, destination, options): BiomeAmbienceHandle => {
        startedDest = destination;
        const cur = { ...emptyBiomeAmbienceSample(), ...options.initialSample };
        let curTargets = computeBiomeAmbienceTargets(cur);
        if (options.initialSample) sampleUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            Object.assign(cur, patch);
            sampleUpdates.push({ ...patch });
            curTargets = computeBiomeAmbienceTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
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
            stopCalls++;
          },
        };
      },
    });

    // Not started before unlock.
    expect(ctrl.biome).toBeNull();
    expect(ctrl.getStatus().biome.active).toBe(false);

    // 1. Unlock connects biome-ambience straight into director.categoryInput('soundscape').
    ctrl.unlock();
    expect(ctrl.biome).not.toBeNull();
    expect(ctrl.getStatus().biome.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('soundscape'));

    // 2. Pure sample builder distinguishes coastal surf, high alpine wind, O'Neill axial hum, and bigint RingSpec seeds.
    const seedSampleA = buildBiomeAmbienceSample({
      spec: makeSpec({ seed: 0x1234_5678_9abc_def1n }),
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      altitudeM: 4,
      groundH: 2,
      windSpeedMps: 10,
      daylight: 0.35,
      gain: 0.7,
      reducedMotion: false,
      monoAudio: false,
    });
    const seedSampleB = buildBiomeAmbienceSample({
      spec: makeSpec({ seed: 0xfeed_face_cafe_0007n }),
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      altitudeM: 4,
      groundH: 2,
      windSpeedMps: 10,
      daylight: 0.35,
      gain: 0.7,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(seedSampleA.seed).toBe(0x9abc_def1);
    expect(seedSampleB.seed).toBe(0xcafe_0007);
    expect(seedSampleA.seed).not.toBe(seedSampleB.seed);
    const shoreTargets = computeBiomeAmbienceTargets(
      buildBiomeAmbienceSample({
        spec: coastalSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 4 },
        altitudeM: 4,
        groundH: 2,
        windSpeedMps: 10,
        daylight: 0.35,
        gain: 0.7,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(shoreTargets.coastalSurf).toBeGreaterThan(0.4);

    // 3. Climbing to alpine elevation (> 1,200 m) activates alpineWind.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: 2_600 },
      look: [0, 0],
      mode: 'fly',
      timeS: 10,
    });
    expect(ctrl.getStatus().biome.alpineWind).toBeGreaterThan(0.35);

    // 4. Diving underwater immediately flips submerged and silences aerial layers.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: -2 },
      look: [0, 0],
      mode: 'walk',
      timeS: 11,
    });
    expect(ctrl.getStatus().biome.submerged).toBe(true);
    expect(ctrl.getStatus().biome.coastalSurf).toBe(0);

    // 5. Swapping to O'Neill Option B banded cylinder: high altitude triggers axialHum; walking onto Window Strip 1 mutes coastal/canopy/chorus.
    harness.swapRing(oneillBanded);
    expect(resetCalls).toBe(1);
    const stripLen = oneillBanded.circumferenceM / 6;
    expect(isPoseInOptionBWindow(oneillBanded, { ts0: 0, s: stripLen * 0.5, u: 0, h: 4 })).toBe(
      false,
    );
    expect(isPoseInOptionBWindow(oneillBanded, { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 })).toBe(
      true,
    );
    // Odd bands: 3 represents 3 land + 3 window strips (6 total strips) matching oneill.ts.
    const oneillOddBands = { ...oneillBanded, bands: 3 };
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 0.5, u: 0, h: 4 })).toBe(
      false,
    );
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 })).toBe(
      true,
    );
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 2.5, u: 0, h: 4 })).toBe(
      false,
    );
    expect(isPoseInOptionBWindow(oneillOddBands, { ts0: 0, s: stripLen * 5.5, u: 0, h: 4 })).toBe(
      true,
    );

    // Move horizontally from Land Strip 0 to Window Strip 1 at constant altitude (instant flip without 500 ms poll).
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 6 },
      look: [0, 0],
      mode: 'walk',
      timeS: 12,
    });
    expect(ctrl.getStatus().biome.inOptionBWindow).toBe(false);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 6 },
      look: [0, 0],
      mode: 'walk',
      timeS: 13,
    });
    expect(ctrl.getStatus().biome.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().biome.coastalSurf).toBe(0);
    expect(ctrl.getStatus().biome.canopyRustle).toBe(0);
    expect(ctrl.getStatus().biome.avianChorus).toBe(0);

    // Rising toward O'Neill axial core (> 0.35 * R = 1,120 m) activates axialHum.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 2_200 },
      look: [0, 0],
      mode: 'fly',
      timeS: 14,
    });
    expect(ctrl.getStatus().biome.axialHum).toBeGreaterThan(0.5);

    // 6. a11y-settings sync (monoAudio, ambienceGain, reducedMotion) + mute.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_BIOME_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // 7. Airless ring swap resets handle & enforces airDensity = 0 vacuum silence.
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(2);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().biome.coastalSurf).toBe(0);
    expect(ctrl.getStatus().biome.axialHum).toBe(0);

    // 8. Clean idempotent stop() tears down biome handle without closing ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.biome).toBeNull();
    expect(ctrl.getStatus().biome.active).toBe(false);

    // 9. Graceful fallback when AudioWorklet `ready` rejects.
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
      startBiome: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyBiomeAmbienceSample(),
        targets: computeBiomeAmbienceTargets(emptyBiomeAmbienceSample()),
        setSample: () => computeBiomeAmbienceTargets(emptyBiomeAmbienceSample()),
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
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.biome).toBeNull();
      expect(fallbackCtrl.getStatus().biome.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live beacon-chimes into ui bus on unlock, resolves wrap-safe azimuth & flyby Doppler, Option B strip safety, airless silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const openSpec = makeSpec({
      name: 'beacon-ring',
      seed: 0x1122_3344_5566_7788n,
      ends: 'rim',
      circumferenceM: circM,
      radiusM: 3_259,
      widthM: 32_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const oneillOddSpec = makeSpec({
      name: 'oneill-beacons-3bands',
      seed: 0xdead_beef_cafe_1234n,
      ends: 'caps',
      bands: 3,
      circumferenceM: circM,
      radiusM: 3_200,
      widthM: 32_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      name: 'airless-beacons',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });

    // 1. Pure wrap-safe distance across s = 0 / circM seam, camera-relative azimuth, and flyby Doppler.
    const wrapCandidates: BeaconLandmarkCandidate[] = [
      // Across seam: listener at s = 20,440 m, beacon at s = 30 m -> ds = +70 m ahead (+s).
      { id: 101, category: 'portal', pos: { ts0: 0, s: 30, u: 0, h: 12 }, strength: 1 },
      // To the right (+u = +120 m) when facing +s (yaw = 0) -> azimuth = +pi/2.
      { id: 102, category: 'ruin', pos: { ts0: 319, s: 24, u: 120, h: 12 }, strength: 0.9 },
      // To the left (-u = -160 m) -> azimuth = -pi/2.
      { id: 103, category: 'cairn', pos: { ts0: 319, s: 24, u: -160, h: 12 }, strength: 0.8 },
      // 4th near source.
      { id: 104, category: 'station', pos: { ts0: 319, s: 24, u: 250, h: 12 }, strength: 0.8 },
      // 5th source (capped to 4 nearest).
      { id: 105, category: 'ruin', pos: { ts0: 319, s: 24, u: 350, h: 12 }, strength: 0.7 },
      // Out of range (>= 600 m).
      { id: 106, category: 'portal', pos: { ts0: 319, s: 24, u: 700, h: 12 }, strength: 1 },
    ];
    // 319 * 64 + 24 = 20,440 m (40 m before wrap seam).
    const nearSeamPos: RingPos = { ts0: 319, s: 24, u: 0, h: 12 };
    const resolved = resolveNearbyBeaconChimeSources({
      spec: openSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      velS: 45, // flying +s directly toward portal 101 -> approaching (-45 m/s)
      velU: 0,
      velH: 0,
      candidates: wrapCandidates,
    });
    expect(resolved).toHaveLength(4);
    expect(resolved[0]?.id).toBe(101);
    expect(resolved[0]?.distanceM).toBeCloseTo(70, 2);
    expect(resolved[0]?.azimuthRad).toBeCloseTo(0, 3);
    expect(resolved[0]?.radialVelocityMps).toBeCloseTo(-45, 2);
    expect(resolved[1]?.id).toBe(102);
    expect(resolved[1]?.azimuthRad).toBeCloseTo(Math.PI * 0.5, 3);
    expect(resolved[2]?.id).toBe(103);
    expect(resolved[2]?.azimuthRad).toBeCloseTo(-Math.PI * 0.5, 3);
    expect(resolved[3]?.id).toBe(104);

    // Turning yaw = +pi/2 faces +u directly, placing beacon 102 straight ahead (azimuth = 0).
    const turned = resolveNearbyBeaconChimeSources({
      spec: openSpec,
      pos: nearSeamPos,
      listenerYawRad: Math.PI * 0.5,
      velS: -45, // receding from portal 101 -> +45 m/s
      velU: 0,
      velH: 0,
      candidates: wrapCandidates,
    });
    const b102 = turned.find((s) => s.id === 102);
    const b101 = turned.find((s) => s.id === 101);
    expect(b102?.azimuthRad).toBeCloseTo(0, 3);
    expect(b101?.radialVelocityMps).toBeCloseTo(45, 2);

    // 2. Option B glass window strip exclusion on odd bands=3 (6 total strips) + axial dock allowance.
    const stripLen = circM / 6;
    const windowSurfacePos: RingPos = { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 };
    const landSurfacePos: RingPos = { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 };
    const axialDockPos: RingPos = { ts0: 0, s: stripLen * 1.5, u: 0, h: 3_200 };
    const optBSources = resolveNearbyBeaconChimeSources({
      spec: oneillOddSpec,
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 2_900 },
      listenerYawRad: 0,
      candidates: [
        { id: 201, category: 'ruin', pos: windowSurfacePos },
        { id: 202, category: 'station', pos: axialDockPos, isAxialDock: true },
      ],
    });
    expect(optBSources.map((s) => s.id)).toEqual([202]);

    // Deterministic generator never places surface beacons on Option B window strips, and emits axial docks aloft.
    const detHighAxial = generateDeterministicBeaconCandidates(oneillOddSpec, {
      ts0: 0,
      s: stripLen * 1.5,
      u: 0,
      h: 2_800,
    });
    expect(detHighAxial.some((c) => c.isAxialDock && c.category === 'station')).toBe(true);
    for (const c of detHighAxial) {
      if (!c.isAxialDock) {
        expect(isPoseInOptionBWindow(oneillOddSpec, c.pos)).toBe(false);
      }
    }
    const detLand = generateDeterministicBeaconCandidates(oneillOddSpec, landSurfacePos);
    for (const c of detLand) {
      expect(isPoseInOptionBWindow(oneillOddSpec, c.pos)).toBe(false);
    }

    // 3. Airless vacuum ring (density <= 0.02) enforces exact airDensity = 0 and empty sources.
    const airlessParams = buildBeaconChimeParams({
      spec: airlessSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      gain: 0.52,
      reducedMotion: false,
      monoAudio: false,
      candidates: wrapCandidates,
    });
    expect(airlessParams.airDensity).toBe(0);
    expect(airlessParams.sources).toEqual([]);

    // 4. BigInt RingSpec seed determinism.
    const seedParamsA = buildBeaconChimeParams({
      spec: openSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      gain: 0.5,
      reducedMotion: false,
      monoAudio: false,
      candidates: [],
    });
    const seedParamsB = buildBeaconChimeParams({
      spec: oneillOddSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      gain: 0.5,
      reducedMotion: false,
      monoAudio: false,
      candidates: [],
    });
    expect(seedParamsA.seed).toBe(0x5566_7788);
    expect(seedParamsB.seed).toBe(0xcafe_1234);

    // 5. Live attachAudioDirector integration: ui bus routing, flyby Doppler, teleport zeroing, a11y, mute, ring reset & fallback.
    let now = 1_000;
    const harness = createFakeApp(openSpec);
    let closedCount = 0;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let startedDest: AudioNode | null = null;
    const paramUpdates: Array<Partial<BeaconChimeParams>> = [];
    let resetCalls = 0;
    let stopCalls = 0;

    const liveCandidate: BeaconLandmarkCandidate[] = [
      { id: 301, category: 'portal', pos: { ts0: 0, s: 250, u: 0, h: 12 }, strength: 1 },
    ];

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: null,
      startStorm: null,
      startBiome: null,
      resolveBeaconCandidates: () => liveCandidate,
      startBeacons: (_ctx, destination, options): BeaconChimesHandle => {
        startedDest = destination;
        const cur = { ...emptyBeaconChimeParams(), ...options.initialParams };
        if (options.initialParams) paramUpdates.push({ ...options.initialParams });
        return {
          ready: Promise.resolve(),
          params: cur,
          setParams(patch) {
            Object.assign(cur, patch);
            paramUpdates.push({ ...patch });
          },
          setSources(sources) {
            cur.sources = sources;
            paramUpdates.push({ sources });
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeSources: cur.sources.length,
            ringingChimes: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.beacons).toBeNull();
    expect(ctrl.getStatus().beacons.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.beacons).not.toBeNull();
    expect(ctrl.getStatus().beacons.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ui'));

    // Fly toward portal 301 (+s at 50 m/s): approaching radial velocity < 0.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 100, u: 0, h: 12 },
      look: [0, 0],
      mode: 'fly',
      timeS: 1,
    });
    now += 1_000;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 150, u: 0, h: 12 },
      look: [0, 0],
      mode: 'fly',
      timeS: 2,
    });
    const flybyUpdate = paramUpdates[paramUpdates.length - 1];
    expect(flybyUpdate?.sources?.[0]?.id).toBe(301);
    expect(flybyUpdate?.sources?.[0]?.distanceM).toBeCloseTo(100, 1);
    expect(flybyUpdate?.sources?.[0]?.radialVelocityMps).toBeCloseTo(-50, 1);
    expect(ctrl.getStatus().beacons.activeSources).toBe(1);
    expect(ctrl.getStatus().beacons.nearestCategory).toBe('portal');

    // Teleport jump > 500 m zeroes Doppler velocity instead of spiking.
    now += 100;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 200, u: 520, h: 12 },
      look: [0, 0],
      mode: 'fly',
      timeS: 2.1,
    });
    const afterTeleport = paramUpdates[paramUpdates.length - 1];
    expect(afterTeleport?.sources?.[0]?.radialVelocityMps).toBe(0);

    // a11y-settings (monoAudio, uiGain, reducedMotion) & master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      uiGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_BEACON_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Ring swap resets beacon-chimes & enforces airless vacuum silence.
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(1);
    expect(paramUpdates[paramUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().beacons.activeSources).toBe(0);

    // Idempotent stop() tears down beacon handle without closing caller ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.beacons).toBeNull();
    expect(ctrl.getStatus().beacons.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects.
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
      startBeacons: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        params: emptyBeaconChimeParams(),
        setParams() {},
        setSources() {},
        reset() {},
        stats: async () => ({ blocks: 0, activeSources: 0, ringingChimes: 0, peakAbs: 0 }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.beacons).toBeNull();
      expect(fallbackCtrl.getStatus().beacons.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live water-acoustics into ambience bus on unlock, reacts to generator water profiles, altitude, submerged dive, Option B windows, airless silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const deltaSpec = {
      ...makeSpec({
        name: 'emerald-delta',
        seed: 0x0a0b_0c0d_1122_3344n,
        ends: 'rim',
        oceanFraction: 0.45,
        atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      }),
      generator: 'braided-delta-v1',
    } as RingSpec;
    const desertSpec = {
      ...makeSpec({
        name: 'dry-erg',
        ends: 'rim',
        oceanFraction: 0,
        atmosphere: { density: 1, tintRGB: [0.9, 0.8, 0.6], haze: 0.2 },
      }),
      generator: 'desert-dunes-v1',
    } as RingSpec;
    const oneillOddSpec = {
      ...makeSpec({
        name: 'island-three-water',
        ends: 'caps',
        bands: 3,
        circumferenceM: circM,
        radiusM: 3_200,
        widthM: 32_000,
        oceanFraction: 0.5,
        atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
      }),
      generator: 'alpine-fjord-v1',
    } as RingSpec;
    const airlessSpec = makeSpec({
      name: 'airless-water-ring',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });

    // 1. Pure generator profile & sample builder checks: delta/fjord rich vs dry desert vs high altitude vs Option B window vs airless.
    expect(resolveGeneratorWaterProfile('braided-delta-v1').cascadeBoost).toBeGreaterThan(0.7);
    expect(resolveGeneratorWaterProfile('coral-atoll-v1').shoreBoost).toBe(1);
    expect(resolveGeneratorWaterProfile('desert-dunes-v1').cascadeBoost).toBe(0);

    const deltaShore = buildWaterAcousticsSample({
      spec: deltaSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 4 },
      altitudeM: 4,
      groundH: 2,
      windIntensity: 0.4,
      stormIntensity: 0,
      gain: 0.72,
      reducedMotion: false,
      monoAudio: false,
    });
    const deltaShoreTargets = computeWaterAcousticsTargets(deltaShore);
    expect(deltaShoreTargets.waveLap).toBeGreaterThan(0.35);
    expect(deltaShoreTargets.cascadeHiss).toBeGreaterThan(0.35);
    expect(deltaShore.seed).toBe(0x1122_3344);

    // High altitude (> 200 m AGL) attenuates shore & cascade cleanly to 0.
    const deltaHigh = computeWaterAcousticsTargets(
      buildWaterAcousticsSample({
        spec: deltaSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 400 },
        altitudeM: 400,
        groundH: 2,
        windIntensity: 0.4,
        stormIntensity: 0,
        gain: 0.72,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(deltaHigh.waveLap).toBe(0);
    expect(deltaHigh.cascadeHiss).toBe(0);

    // Dry desert-dunes-v1 stays strictly silent when oceanFraction = 0.
    const desertTargets = computeWaterAcousticsTargets(
      buildWaterAcousticsSample({
        spec: desertSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 4 },
        altitudeM: 4,
        groundH: 2,
        windIntensity: 0.5,
        stormIntensity: 0,
        gain: 0.72,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(desertTargets.waveLap).toBe(0);
    expect(desertTargets.cascadeHiss).toBe(0);
    expect(desertTargets.hydrophoneRumble).toBe(0);

    // 2. Live attachAudioDirector integration: ambience bus routing, dive hydrophone, Option B odd-band suppression, a11y/mute, airless reset & fallback.
    const harness = createFakeApp(deltaSpec);
    let closedCount = 0;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let startedDest: AudioNode | null = null;
    const sampleUpdates: Array<Partial<WaterAcousticsSample>> = [];
    let resetCalls = 0;
    let stopCalls = 0;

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
      startWater: (_ctx, destination, options): WaterAcousticsHandle => {
        startedDest = destination;
        const cur = { ...emptyWaterAcousticsSample(), ...options.initialSample };
        let curTargets = computeWaterAcousticsTargets(cur);
        if (options.initialSample) sampleUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            Object.assign(cur, patch);
            sampleUpdates.push({ ...patch });
            curTargets = computeWaterAcousticsTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeBubbles: 0,
            whaleActive: false,
            hydrophoneEnv: 0,
            cascadeEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.water).toBeNull();
    expect(ctrl.getStatus().water.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.water).not.toBeNull();
    expect(ctrl.getStatus().water.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ambience'));

    // Live weather events immediately push elevated waveEnergy to waterHandle.setSample.
    const baselineWaveEnergy = sampleUpdates[sampleUpdates.length - 1]?.waveEnergy ?? 0;
    const updatesBeforeWeather = sampleUpdates.length;
    winTarget.emit('arcward:weather', {
      windSpeedMps: 24,
      intensity: 0.9,
      precipitation: 'storm',
    });
    expect(sampleUpdates.length).toBeGreaterThan(updatesBeforeWeather);
    expect(sampleUpdates[sampleUpdates.length - 1]?.waveEnergy ?? 0).toBeGreaterThan(
      baselineWaveEnergy + 0.35,
    );

    // Diving underwater activates submerged hydrophone rumble and silences above-water waveLap/cascadeHiss.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 0, u: 0, h: -6 },
      look: [0, 0],
      mode: 'walk',
      timeS: 5,
    });
    expect(ctrl.getStatus().water.submerged).toBe(true);
    expect(ctrl.getStatus().water.hydrophoneRumble).toBeGreaterThan(0.5);
    expect(ctrl.getStatus().water.waveLap).toBe(0);

    // Swapping to odd-band O'Neill Option B cylinder (bands: 3 -> 6 strips): Window Strip 1 suppresses water layers immediately.
    harness.swapRing(oneillOddSpec);
    expect(resetCalls).toBe(1);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 4 },
      look: [0, 0],
      mode: 'walk',
      timeS: 6,
    });
    expect(ctrl.getStatus().water.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().water.cascadeHiss).toBeGreaterThan(0.2);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 },
      look: [0, 0],
      mode: 'walk',
      timeS: 7,
    });
    expect(ctrl.getStatus().water.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().water.waveLap).toBe(0);
    expect(ctrl.getStatus().water.cascadeHiss).toBe(0);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_WATER_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Airless ring swap resets handle & enforces airDensity = 0 vacuum silence.
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(2);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().water.waveLap).toBe(0);
    expect(ctrl.getStatus().water.cascadeHiss).toBe(0);
    expect(ctrl.getStatus().water.hydrophoneRumble).toBe(0);

    // Clean idempotent stop() without closing caller ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.water).toBeNull();
    expect(ctrl.getStatus().water.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects.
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
      startWater: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyWaterAcousticsSample(),
        targets: computeWaterAcousticsTargets(emptyWaterAcousticsSample()),
        setSample: () => computeWaterAcousticsTargets(emptyWaterAcousticsSample()),
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeBubbles: 0,
          whaleActive: false,
          hydrophoneEnv: 0,
          cascadeEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.water).toBeNull();
      expect(fallbackCtrl.getStatus().water.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live cylinder-resonance into ambience bus on unlock, reacts to Option B even/odd glass strips, zero-G axial flight, open-ring/vacuum/wrecked silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const oneillOddSpec = makeSpec({
      name: 'island-three-banded',
      seed: 0x0102_0304_aabb_ccddn,
      ends: 'caps',
      bands: 3,
      circumferenceM: circM,
      radiusM: 3_200,
      widthM: 32_000,
      gravityG: 1,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const oneillEvenSpec = makeSpec({
      ...oneillOddSpec,
      bands: 6,
    });
    const openRingSpec = makeSpec({
      name: 'open-ring-silent-cyl',
      ends: 'rim',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessCylSpec = makeSpec({
      ...oneillOddSpec,
      name: 'airless-cylinder',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const wreckedCylSpec = makeSpec({
      ...oneillOddSpec,
      name: 'wrecked-cylinder',
      condition: 'wrecked',
    });

    // 1. Pure sample builder & target checks: even (6) & odd (3) Option B parity, axial zero-G flight, open/airless/wrecked exact silence.
    const oddLand = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: oneillOddSpec,
        pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    const evenWin = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: oneillEvenSpec,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    const oddWin = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: oneillOddSpec,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(oddLand.active).toBe(true);
    expect(oddLand.inOptionBWindow).toBe(false);
    expect(oddLand.landDampTone).toBeGreaterThan(0.5);
    expect(oddLand.windowShimmer).toBe(0);
    expect(oddWin.inOptionBWindow).toBe(true);
    expect(oddWin.windowShimmer).toBeGreaterThan(0.5);
    expect(oddWin.windowShimmer).toBeCloseTo(evenWin.windowShimmer, 5);

    const openTargets = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: openRingSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(openTargets.active).toBe(false);
    expect(openTargets.coriolisBed).toBe(0);
    expect(openTargets.windowShimmer).toBe(0);

    const wreckedTargets = computeCylinderResonanceTargets(
      buildCylinderResonanceSample({
        spec: wreckedCylSpec,
        pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
        altitudeM: 12,
        gain: AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(wreckedTargets.active).toBe(false);
    expect(wreckedTargets.coriolisBed).toBe(0);

    // 2. Live attachAudioDirector integration: ambience bus routing, Option B strip flips, zero-G axial flight, a11y/mute, ring swap & fallback.
    const harness = createFakeApp(oneillOddSpec);
    let closedCount = 0;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let startedDest: AudioNode | null = null;
    const sampleUpdates: Array<Partial<CylinderResonanceSample>> = [];
    let resetCalls = 0;
    let stopCalls = 0;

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
      startCylinder: (_ctx, destination, options): CylinderResonanceHandle => {
        startedDest = destination;
        const cur = { ...emptyCylinderResonanceSample(), ...options.initialSample };
        let curTargets = computeCylinderResonanceTargets(cur);
        if (options.initialSample) sampleUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            Object.assign(cur, patch);
            sampleUpdates.push({ ...patch });
            curTargets = computeCylinderResonanceTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            coriolisEnv: 0,
            windowEnv: 0,
            axialEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.cylinder).toBeNull();
    expect(ctrl.getStatus().cylinder.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.cylinder).not.toBeNull();
    expect(ctrl.getStatus().cylinder.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().cylinder.coriolisBed).toBeGreaterThan(0.3);

    // Flying across Option B strip 0 (Land) -> strip 1 (Window) switches landDampTone -> windowShimmer.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 10 },
      look: [0, 0],
      mode: 'walk',
      timeS: 2,
    });
    expect(ctrl.getStatus().cylinder.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().cylinder.landDampTone).toBeGreaterThan(0.5);
    expect(ctrl.getStatus().cylinder.windowShimmer).toBe(0);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 10 },
      look: [0, 0],
      mode: 'walk',
      timeS: 3,
    });
    expect(ctrl.getStatus().cylinder.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().cylinder.windowShimmer).toBeGreaterThan(0.5);

    // Climbing into zero-G axial hub (0.72 R = 2,304 m) brings in axialCavernAir smoothly.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 2_304 },
      look: [0, 0],
      mode: 'fly',
      timeS: 4,
    });
    expect(ctrl.getStatus().cylinder.axialRatio).toBeGreaterThan(0.65);
    expect(ctrl.getStatus().cylinder.axialCavernAir).toBeGreaterThan(0.4);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_CYLINDER_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Swapping to open ring silences cylinder-resonance cleanly; swapping to airless cylinder enforces airDensity = 0.
    harness.swapRing(openRingSpec);
    expect(resetCalls).toBe(1);
    expect(ctrl.getStatus().cylinder.coriolisBed).toBe(0);
    expect(ctrl.getStatus().cylinder.windowShimmer).toBe(0);
    expect(ctrl.getStatus().cylinder.axialCavernAir).toBe(0);

    harness.swapRing(airlessCylSpec);
    expect(resetCalls).toBe(2);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().cylinder.coriolisBed).toBe(0);

    // Idempotent stop() never closes caller AudioContext.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.cylinder).toBeNull();
    expect(ctrl.getStatus().cylinder.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects.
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
      startCylinder: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyCylinderResonanceSample(),
        targets: computeCylinderResonanceTargets(emptyCylinderResonanceSample()),
        setSample: () => computeCylinderResonanceTargets(emptyCylinderResonanceSample()),
        reset() {},
        stats: async () => ({
          blocks: 0,
          coriolisEnv: 0,
          windowEnv: 0,
          axialEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.cylinder).toBeNull();
      expect(fallbackCtrl.getStatus().cylinder.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live volcanic-geothermal into ambience bus on unlock, reacts to caldera/selective/non-volcanic generators, weather, altitude, Option B windows, airless/wrecked silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const calderaSpec = {
      ...makeSpec({
        name: 'obsidian-caldera',
        seed: 0x1122_3344_5566_7788n,
        ends: 'rim',
        oceanFraction: 0.15,
        atmosphere: { density: 1, tintRGB: [0.9, 0.6, 0.5], haze: 0.25 },
      }),
      generator: 'volcanic-caldera-v1',
    } as RingSpec;
    const basaltSpec = {
      ...calderaSpec,
      name: 'basalt-coast',
      generator: 'basalt-columns-v1',
    } as RingSpec;
    const glacialSpec = {
      ...calderaSpec,
      name: 'glacial-sheet',
      generator: 'glacial-icecap-v1',
    } as RingSpec;
    const temperateSpec = {
      ...calderaSpec,
      name: 'temperate-ring',
      generator: 'ring-v1',
    } as RingSpec;
    const oneillVolcanicOdd = {
      ...makeSpec({
        name: 'oneill-volcanic-banded',
        ends: 'caps',
        bands: 3,
        circumferenceM: circM,
        radiusM: 3_200,
        widthM: 32_000,
        oceanFraction: 0.2,
        atmosphere: { density: 1, tintRGB: [0.8, 0.7, 0.6], haze: 0.2 },
      }),
      generator: 'volcanic-caldera-v1',
    } as RingSpec;
    const oneillVolcanicEven = { ...oneillVolcanicOdd, bands: 6 } as RingSpec;
    const airlessSpec = {
      ...calderaSpec,
      name: 'airless-caldera',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.6, 0.6], haze: 0 },
    } as RingSpec;
    const wreckedSpec = {
      ...calderaSpec,
      name: 'wrecked-caldera',
      condition: 'wrecked' as const,
    } as RingSpec;

    // 1. Pure sample builder & target checks: caldera-rich vs basalt selective vs glacial/temperate/high/Option B/airless/wrecked silence.
    const calderaSample = buildVolcanicGeothermalSample({
      spec: calderaSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      altitudeM: 12,
      groundH: 10,
      windIntensity: 0.3,
      stormIntensity: 0.1,
      gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(calderaSample.seed).toBe(0x5566_7788);
    const calderaTargets = computeVolcanicGeothermalTargets(calderaSample);
    expect(calderaTargets.active).toBe(true);
    expect(calderaTargets.biomeMode).toBe('caldera-rich');
    expect(calderaTargets.fumaroleSteam).toBeGreaterThan(0.5);
    expect(calderaTargets.springBubbles).toBeGreaterThan(0.4);
    expect(calderaTargets.calderaTremor).toBeGreaterThan(0.5);

    const basaltTargets = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: basaltSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        altitudeM: 12,
        groundH: 10,
        windIntensity: 0.3,
        stormIntensity: 0,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(basaltTargets.active).toBe(true);
    expect(basaltTargets.biomeMode).toBe('selective');
    expect(basaltTargets.fumaroleSteam).toBeLessThan(calderaTargets.fumaroleSteam);

    for (const silentSpec of [glacialSpec, temperateSpec, airlessSpec, wreckedSpec]) {
      const t = computeVolcanicGeothermalTargets(
        buildVolcanicGeothermalSample({
          spec: silentSpec,
          pos: { ts0: 0, s: 0, u: 0, h: 12 },
          altitudeM: 12,
          groundH: 10,
          windIntensity: 0.5,
          stormIntensity: 0.5,
          gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
          reducedMotion: false,
          monoAudio: false,
        }),
      );
      expect(t.active).toBe(false);
      expect(t.fumaroleSteam).toBe(0);
      expect(t.springBubbles).toBe(0);
      expect(t.calderaTremor).toBe(0);
    }

    // High altitude (> 320 m AGL) silences geothermal layers cleanly.
    const highTargets = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: calderaSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 400 },
        altitudeM: 400,
        groundH: 10,
        windIntensity: 0.5,
        stormIntensity: 0.5,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(highTargets.active).toBe(false);

    // Even (6) & odd (3) Option B glass strips suppress volcanic layers identically.
    const oddWin = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: oneillVolcanicOdd,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        groundH: 10,
        windIntensity: 0.3,
        stormIntensity: 0,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    const evenWin = computeVolcanicGeothermalTargets(
      buildVolcanicGeothermalSample({
        spec: oneillVolcanicEven,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
        altitudeM: 12,
        groundH: 10,
        windIntensity: 0.3,
        stormIntensity: 0,
        gain: AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(oddWin.inOptionBWindow).toBe(true);
    expect(oddWin.active).toBe(false);
    expect(evenWin.inOptionBWindow).toBe(true);
    expect(evenWin.active).toBe(false);

    // 2. Live attachAudioDirector integration: ambience bus routing, weather modulation, Option B strip flips, a11y/mute, ring swap & fallback.
    const harness = createFakeApp(calderaSpec);
    let closedCount = 0;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let startedDest: AudioNode | null = null;
    const sampleUpdates: Array<Partial<VolcanicGeothermalSample>> = [];
    let resetCalls = 0;
    let stopCalls = 0;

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
      startVolcanic: (_ctx, destination, options): VolcanicGeothermalHandle => {
        startedDest = destination;
        const cur = { ...emptyVolcanicGeothermalSample(), ...options.initialSample };
        let curTargets = computeVolcanicGeothermalTargets(cur);
        if (options.initialSample) sampleUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            Object.assign(cur, patch);
            sampleUpdates.push({ ...patch });
            curTargets = computeVolcanicGeothermalTargets(cur);
            return curTargets;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeBubbles: 0,
            steamEnv: 0,
            tremorEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.volcanic).toBeNull();
    expect(ctrl.getStatus().volcanic.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.volcanic).not.toBeNull();
    expect(ctrl.getStatus().volcanic.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().volcanic.biomeMode).toBe('caldera-rich');
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBeGreaterThan(0.5);

    // Live weather event pushes elevated ventProximity/calderaActivity to volcanicHandle.
    const beforeVent = sampleUpdates[sampleUpdates.length - 1]?.ventProximity ?? 0;
    winTarget.emit('arcward:weather', {
      windSpeedMps: 24,
      intensity: 0.9,
      precipitation: 'storm',
    });
    expect(sampleUpdates[sampleUpdates.length - 1]?.ventProximity ?? 0).toBeGreaterThan(beforeVent);

    // Swapping to O'Neill Option B volcanic cylinder: Land Strip 0 active -> Window Strip 1 suppressed.
    harness.swapRing(oneillVolcanicOdd);
    expect(resetCalls).toBe(1);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 2,
    });
    expect(ctrl.getStatus().volcanic.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBeGreaterThan(0.4);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 3,
    });
    expect(ctrl.getStatus().volcanic.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBe(0);
    expect(ctrl.getStatus().volcanic.calderaTremor).toBe(0);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = sampleUpdates[sampleUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(sampleUpdates[sampleUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Ring swap to glacial-icecap-v1 & airless silences volcanic layers cleanly.
    harness.swapRing(glacialSpec);
    expect(resetCalls).toBe(2);
    expect(ctrl.getStatus().volcanic.biomeMode).toBe('inactive');
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBe(0);

    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(3);
    expect(sampleUpdates[sampleUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().volcanic.fumaroleSteam).toBe(0);

    // Idempotent stop() never closes caller AudioContext.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.volcanic).toBeNull();
    expect(ctrl.getStatus().volcanic.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects.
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
      startVolcanic: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyVolcanicGeothermalSample(),
        targets: computeVolcanicGeothermalTargets(emptyVolcanicGeothermalSample()),
        setSample: () => computeVolcanicGeothermalTargets(emptyVolcanicGeothermalSample()),
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeBubbles: 0,
          steamEnv: 0,
          tremorEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.volcanic).toBeNull();
      expect(fallbackCtrl.getStatus().volcanic.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live alpine-glacier (#3077) and desert-canyon (#3169) into ambience bus on unlock with biome/proglacial/badlands gating, Option B even/odd window suppression, vacuum/wrecked silence, weather, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const stripLen = circM / 6;

    const glacialLagoonSpec = {
      ...makeSpec({
        name: 'proglacial-lagoon',
        seed: 0x0102_0304_aabb_ccddn,
        ends: 'rim',
        oceanFraction: 0.35,
        atmosphere: { density: 1, tintRGB: [0.7, 0.85, 1], haze: 0.15 },
      }),
      generator: 'glacial-lagoons-v1',
    } as RingSpec;
    const desertDuneSpec = {
      ...glacialLagoonSpec,
      name: 'singing-dunes',
      oceanFraction: 0.01,
      generator: 'desert-dunes-v1',
    } as RingSpec;
    const badlandsSpec = {
      ...desertDuneSpec,
      name: 'painted-badlands',
      generator: 'badlands-hoodoos-v1',
    } as RingSpec;
    const saltFlatsSpec = {
      ...desertDuneSpec,
      name: 'salar-salt-flats',
      generator: 'salt-flats-v1',
    } as RingSpec;
    const oneillDesertOdd = {
      ...makeSpec({
        name: 'oneill-desert-banded',
        ends: 'caps',
        bands: 3,
        circumferenceM: circM,
        radiusM: 3_200,
        widthM: 32_000,
        oceanFraction: 0.02,
        atmosphere: { density: 1, tintRGB: [0.9, 0.8, 0.65], haze: 0.15 },
      }),
      generator: 'desert-dunes-v1',
    } as RingSpec;
    const oneillDesertEven = { ...oneillDesertOdd, bands: 6 } as RingSpec;
    const airlessSpec = {
      ...glacialLagoonSpec,
      name: 'airless-glacier',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.6, 0.6], haze: 0 },
    } as RingSpec;
    const wreckedSpec = {
      ...desertDuneSpec,
      name: 'wrecked-desert',
      condition: 'wrecked' as const,
    } as RingSpec;

    // 1. Pure sample builders & target checks across glacial-lagoons-v1, desert-dunes-v1, badlands-hoodoos-v1, salt-flats-v1, Option B even/odd, airless & wrecked.
    const glacierSample = buildAlpineGlacierSample({
      spec: glacialLagoonSpec,
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      altitudeM: 12,
      groundH: 10,
      windSpeedMps: 14,
      daylight: 0.8,
      gain: AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(glacierSample.seed).toBe(0xaabb_ccdd);
    const glacierTargets = computeAlpineGlacierTargets(glacierSample);
    expect(glacierTargets.active).toBe(true);
    expect(glacierTargets.biomeMode).toBe('glacial-rich');
    expect(glacierTargets.calvingRate).toBeGreaterThan(0.5);
    expect(glacierTargets.spindriftHiss).toBeGreaterThan(0.2);

    // Badlands hoodoos stay strictly silent for alpine-glacier even at high peaks, while activating canyon-rich desert-canyon.
    const badlandsGlacier = computeAlpineGlacierTargets(
      buildAlpineGlacierSample({
        spec: badlandsSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 420 },
        altitudeM: 420,
        groundH: 410,
        windSpeedMps: 16,
        daylight: 0.9,
        gain: AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(badlandsGlacier.active).toBe(false);
    expect(badlandsGlacier.biomeMode).toBe('inactive');

    const badlandsDesert = computeDesertCanyonTargets(
      buildDesertCanyonSample({
        spec: badlandsSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 14 },
        altitudeM: 14,
        groundH: 10,
        windSpeedMps: 16,
        daylight: 0.9,
        gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(badlandsDesert.active).toBe(true);
    expect(badlandsDesert.biomeMode).toBe('canyon-rich');
    expect(badlandsDesert.canyonWhistle).toBeGreaterThan(0.4);

    const duneDesert = computeDesertCanyonTargets(
      buildDesertCanyonSample({
        spec: desertDuneSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 14 },
        altitudeM: 14,
        groundH: 10,
        windSpeedMps: 16,
        daylight: 0.9,
        gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(duneDesert.active).toBe(true);
    expect(duneDesert.biomeMode).toBe('dune-rich');
    expect(duneDesert.singingDune).toBeGreaterThan(0.4);
    expect(duneDesert.sandSaltation).toBeGreaterThan(0.3);

    const salarDesert = computeDesertCanyonTargets(
      buildDesertCanyonSample({
        spec: saltFlatsSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 14 },
        altitudeM: 14,
        groundH: 10,
        windSpeedMps: 10,
        daylight: 0.95,
        gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
        reducedMotion: false,
        monoAudio: false,
      }),
    );
    expect(salarDesert.active).toBe(true);
    expect(salarDesert.biomeMode).toBe('salar-rich');
    expect(salarDesert.saltCrackle).toBeGreaterThan(0.5);

    // Non-arid glacial-lagoons-v1, airless, wrecked, and Option B even/odd glass windows are strictly silent for desert-canyon.
    for (const silentSpec of [glacialLagoonSpec, airlessSpec, wreckedSpec]) {
      const t = computeDesertCanyonTargets(
        buildDesertCanyonSample({
          spec: silentSpec,
          pos: { ts0: 0, s: 0, u: 0, h: 12 },
          altitudeM: 12,
          groundH: 10,
          windSpeedMps: 18,
          daylight: 0.9,
          gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
          reducedMotion: false,
          monoAudio: false,
        }),
      );
      expect(t.active).toBe(false);
      expect(t.singingDune).toBe(0);
      expect(t.canyonWhistle).toBe(0);
      expect(t.saltCrackle).toBe(0);
    }

    for (const optBSpec of [oneillDesertOdd, oneillDesertEven]) {
      const winT = computeDesertCanyonTargets(
        buildDesertCanyonSample({
          spec: optBSpec,
          pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
          altitudeM: 12,
          groundH: 10,
          windSpeedMps: 18,
          daylight: 0.9,
          gain: AUDIO_DIRECTOR_DESERT_BASE_GAIN,
          reducedMotion: false,
          monoAudio: false,
        }),
      );
      expect(winT.inOptionBWindow).toBe(true);
      expect(winT.active).toBe(false);
    }

    // 2. Live attachAudioDirector integration for both glacier & desert handles.
    const harness = createFakeApp(glacialLagoonSpec);
    let closedCount = 0;
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let glacierDest: AudioNode | null = null;
    let desertDest: AudioNode | null = null;
    const glacierUpdates: Array<Readonly<AlpineGlacierSampleInput>> = [];
    const desertUpdates: Array<Readonly<DesertCanyonSampleInput>> = [];
    let glacierResets = 0;
    let desertResets = 0;
    let glacierStops = 0;
    let desertStops = 0;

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
      startGlacier: (_ctx, destination, options): AlpineGlacierHandle => {
        glacierDest = destination;
        const cur = mergeAlpineGlacierSample(emptyAlpineGlacierSample(), options.initialSample);
        let curTargets = computeAlpineGlacierTargets(cur);
        if (options.initialSample) glacierUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            mergeAlpineGlacierSample(cur, patch);
            glacierUpdates.push({ ...patch });
            curTargets = computeAlpineGlacierTargets(cur);
            return curTargets;
          },
          triggerCalving() {},
          reset() {
            glacierResets++;
          },
          stats: async () => ({
            blocks: 0,
            calvingCount: 0,
            activeRivulets: 0,
            spindriftEnv: 0,
            creakEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            glacierStops++;
          },
        };
      },
      startDesert: (_ctx, destination, options): DesertCanyonHandle => {
        desertDest = destination;
        const cur = mergeDesertCanyonSample(emptyDesertCanyonSample(), options.initialSample);
        let curTargets = computeDesertCanyonTargets(cur);
        if (options.initialSample) desertUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          sample: cur,
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            mergeDesertCanyonSample(cur, patch);
            desertUpdates.push({ ...patch });
            curTargets = computeDesertCanyonTargets(cur);
            return curTargets;
          },
          triggerCrackle() {},
          reset() {
            desertResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeCrackles: 0,
            crackleCount: 0,
            duneEnv: 0,
            whistleEnv: 0,
            saltationEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            desertStops++;
          },
        };
      },
    });

    expect(ctrl.glacier).toBeNull();
    expect(ctrl.desert).toBeNull();
    expect(ctrl.getStatus().glacier.active).toBe(false);
    expect(ctrl.getStatus().desert.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.glacier).not.toBeNull();
    expect(ctrl.desert).not.toBeNull();
    expect(glacierDest).toBe(director.categoryInput('ambience'));
    expect(desertDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().glacier.active).toBe(true);
    expect(ctrl.getStatus().glacier.biomeMode).toBe('glacial-rich');
    expect(ctrl.getStatus().glacier.calvingRate).toBeGreaterThan(0.5);
    expect(ctrl.getStatus().desert.biomeMode).toBe('inactive');
    expect(ctrl.getStatus().desert.singingDune).toBe(0);

    // Ring swap from glacial-lagoons-v1 -> desert-dunes-v1 flips active layer cleanly.
    harness.swapRing(desertDuneSpec);
    expect(glacierResets).toBe(1);
    expect(desertResets).toBe(1);
    expect(ctrl.getStatus().glacier.biomeMode).toBe('inactive');
    expect(ctrl.getStatus().glacier.calvingRate).toBe(0);
    expect(ctrl.getStatus().desert.biomeMode).toBe('dune-rich');
    expect(ctrl.getStatus().desert.singingDune).toBeGreaterThan(0.2);

    // Live weather event pushes elevated windSpeedMps to desertHandle and swells singingDune.
    const beforeWind = desertUpdates[desertUpdates.length - 1]?.windSpeedMps ?? 0;
    winTarget.emit('arcward:weather', {
      windSpeedMps: 22,
      intensity: 0.4,
      precipitation: 'dust',
    });
    expect(desertUpdates[desertUpdates.length - 1]?.windSpeedMps ?? 0).toBeGreaterThan(beforeWind);
    expect(ctrl.getStatus().desert.singingDune).toBeGreaterThan(0.5);

    // Swapping to O'Neill Option B desert cylinder: Land Strip 0 active -> Window Strip 1 suppressed.
    harness.swapRing(oneillDesertOdd);
    expect(desertResets).toBe(2);
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 2,
    });
    expect(ctrl.getStatus().desert.inOptionBWindow).toBe(false);
    expect(ctrl.getStatus().desert.singingDune).toBeGreaterThan(0.2);

    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 },
      look: [0, 0],
      mode: 'walk',
      timeS: 3,
    });
    expect(ctrl.getStatus().desert.inOptionBWindow).toBe(true);
    expect(ctrl.getStatus().desert.singingDune).toBe(0);

    // a11y-settings (monoAudio, ambienceGain, reducedMotion) + master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const lastGlacier = glacierUpdates[glacierUpdates.length - 1];
    const lastDesert = desertUpdates[desertUpdates.length - 1];
    expect(lastGlacier?.monoAudio).toBe(true);
    expect(lastGlacier?.reducedMotion).toBe(true);
    expect(lastGlacier?.gain).toBeCloseTo(AUDIO_DIRECTOR_GLACIER_BASE_GAIN * 0.5, 2);
    expect(lastDesert?.monoAudio).toBe(true);
    expect(lastDesert?.reducedMotion).toBe(true);
    expect(lastDesert?.gain).toBeCloseTo(AUDIO_DIRECTOR_DESERT_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(glacierUpdates[glacierUpdates.length - 1]?.gain).toBe(0);
    expect(desertUpdates[desertUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Idempotent stop() never closes caller AudioContext.
    ctrl.stop();
    ctrl.stop();
    expect(glacierStops).toBe(1);
    expect(desertStops).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.glacier).toBeNull();
    expect(ctrl.desert).toBeNull();
    expect(ctrl.getStatus().glacier.active).toBe(false);
    expect(ctrl.getStatus().desert.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects.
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
      startGlacier: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyAlpineGlacierSample(),
        targets: computeAlpineGlacierTargets(emptyAlpineGlacierSample()),
        setSample: () => computeAlpineGlacierTargets(emptyAlpineGlacierSample()),
        triggerCalving() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          calvingCount: 0,
          activeRivulets: 0,
          spindriftEnv: 0,
          creakEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
      startDesert: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyDesertCanyonSample(),
        targets: computeDesertCanyonTargets(emptyDesertCanyonSample()),
        setSample: () => computeDesertCanyonTargets(emptyDesertCanyonSample()),
        triggerCrackle() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeCrackles: 0,
          crackleCount: 0,
          duneEnv: 0,
          whistleEnv: 0,
          saltationEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.glacier).toBeNull();
      expect(fallbackCtrl.desert).toBeNull();
      expect(fallbackCtrl.getStatus().glacier.active).toBe(false);
      expect(fallbackCtrl.getStatus().desert.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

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

  it('wires live M6 builders-gate AudioWorklet with craft-flight-envelope, system-space & EVA vacuum honesty', async () => {
    const temperateSpec = makeSpec();
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });
    // 1. Pure sample/status mapping: on-ring surface silent, pressurized orbital cabin hush + choir,
    //    rim launch rail rise, and unmounted EVA exterior vacuum strictly silent.
    const surfaceSample = buildBuildersGateSample({
      spec: temperateSpec,
      altitudeM: 12,
      gain: AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const surfaceStatus = resolveAudioDirectorBuildersGateStatus(true, surfaceSample);
    expect(surfaceStatus.phase).toBe('on-ring');
    expect(surfaceStatus.gateChoir).toBe(0);
    expect(surfaceStatus.orbitalCabinHush).toBe(0);
    expect(surfaceStatus.railResonance).toBe(0);

    const orbitalSample = buildBuildersGateSample({
      spec: temperateSpec,
      altitudeM: 32_000,
      craftMounted: true,
      craftRegime: 'orbital-handoff',
      craftSpeedMps: 640,
      craftAirDensity: 0,
      rcsAuthority: 0.95,
      orbitalHandoffReady: true,
      gateProximity: 0.72,
      railCharge: 0.5,
      gain: AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const orbitalStatus = resolveAudioDirectorBuildersGateStatus(true, orbitalSample);
    expect(orbitalStatus.phase).toBe('orbital');
    expect(orbitalStatus.cabinPressurized).toBe(true);
    expect(orbitalStatus.exteriorVacuumSilent).toBe(false);
    expect(orbitalStatus.orbitalCabinHush).toBeGreaterThan(0.2);
    expect(orbitalStatus.gateChoir).toBeGreaterThan(0.2);

    const evaVacuumSample = buildBuildersGateSample({
      spec: airlessSpec,
      altitudeM: 40_000,
      craftMounted: false,
      cabinPressurized: false,
      craftAirDensity: 0,
      orbitalHandoffReady: true,
      gateProximity: 0.9,
      railCharge: 0.8,
      gain: AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const evaStatus = resolveAudioDirectorBuildersGateStatus(true, evaVacuumSample);
    expect(evaStatus.exteriorVacuumSilent).toBe(true);
    expect(evaStatus.gateChoir).toBe(0);
    expect(evaStatus.orbitalCabinHush).toBe(0);
    expect(evaStatus.railResonance).toBe(0);

    // 2. Live AudioDirector controller wiring: craft-flight-envelope + system-space-render doc->win dedup,
    //    harmonic surge on orbital handoff & gate approach, ring-swap reset, teardown & rejected ready.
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
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const harness = createFakeApp(temperateSpec);

    const gateUpdates: BuildersGateSampleInput[] = [];
    const surgeCalls: Array<{ strength: number; pan: number }> = [];
    let gateDest: AudioNode | null = null;
    let gateResets = 0;
    let gateStops = 0;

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
      startBuildersGate: (_ctx, dest, opts): BuildersGateHandle => {
        gateDest = dest;
        const cur = mergeBuildersGateSample(emptyBuildersGateSample(), opts.initialSample);
        let curTargets = computeBuildersGateTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            gateUpdates.push(patch);
            mergeBuildersGateSample(cur, patch);
            curTargets = computeBuildersGateTargets(cur);
            return curTargets;
          },
          triggerHarmonicSurge(strength = 0.85, pan = 0) {
            surgeCalls.push({ strength, pan });
          },
          reset() {
            gateResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeSurges: 0,
            surgeCount: surgeCalls.length,
            choirEnv: 0,
            hushEnv: 0,
            railEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            gateStops++;
          },
        };
      },
    });

    expect(ctrl.buildersGate).toBeNull();
    expect(ctrl.getStatus().buildersGate.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.buildersGate).not.toBeNull();
    expect(gateDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().buildersGate.active).toBe(true);
    expect(ctrl.getStatus().buildersGate.phase).toBe('on-ring');

    // Bubble-deduplicated craft-flight-envelope transition into orbital handoff fires 1 harmonic surge.
    const envEv = {
      type: 'arcward:craft-flight-envelope',
      detail: {
        mounted: true,
        regime: 'orbital-handoff',
        altitudeM: 48_000,
        speedMps: 560,
        airDensity: 0,
        rcsAuthority: 0.92,
        orbitalHandoffReady: true,
      },
    } as unknown as Event;
    docTarget.dispatchEvent(envEv);
    winTarget.dispatchEvent(envEv);
    expect(ctrl.getStatus().buildersGate.phase).toBe('orbital');
    expect(ctrl.getStatus().buildersGate.cabinPressurized).toBe(true);
    expect(ctrl.getStatus().buildersGate.orbitalCabinHush).toBeGreaterThan(0.2);
    expect(surgeCalls.length).toBe(1);

    // System-space Builders' Gate approach fires gate choir + 2nd surge with pan.
    const gateEv = {
      type: 'arcward:system-space-render',
      detail: {
        phase: 'gate-transit',
        cabinPressurized: true,
        gateProximity: 0.88,
        gatePan: -0.35,
        railCharge: 0.65,
      },
    } as unknown as Event;
    docTarget.dispatchEvent(gateEv);
    winTarget.dispatchEvent(gateEv);
    expect(ctrl.getStatus().buildersGate.phase).toBe('gate-transit');
    expect(ctrl.getStatus().buildersGate.gateChoir).toBeGreaterThan(0.3);
    expect(ctrl.getStatus().buildersGate.railResonance).toBeGreaterThan(0.1);
    expect(surgeCalls.length).toBe(2);
    expect(surgeCalls[1]?.pan).toBeCloseTo(-0.35, 2);

    // Ring swap resets M6 state & buildersGate handle cleanly.
    harness.swapRing(airlessSpec);
    expect(gateResets).toBe(1);
    expect(ctrl.getStatus().buildersGate.phase).toBe('on-ring');
    expect(ctrl.getStatus().buildersGate.gateProximity).toBe(0);
    expect(ctrl.getStatus().buildersGate.cabinPressurized).toBe(false);

    ctrl.stop();
    expect(gateStops).toBe(1);
    expect(ctrl.buildersGate).toBeNull();
    expect(ctrl.getStatus().buildersGate.active).toBe(false);
    expect(gateUpdates.length).toBeGreaterThan(2);
    expect(docTarget.listeners.get('arcward:craft-flight-envelope')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:craft-flight-envelope')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:system-space-render')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:system-space-render')?.size ?? 0).toBe(0);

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
      startShelter: null,
      startBuildersGate: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyBuildersGateSample(),
        targets: computeBuildersGateTargets(emptyBuildersGateSample()),
        setSample: () => computeBuildersGateTargets(emptyBuildersGateSample()),
        triggerHarmonicSurge() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeSurges: 0,
          surgeCount: 0,
          choirEnv: 0,
          hushEnv: 0,
          railEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.buildersGate).toBeNull();
      expect(fallbackCtrl.getStatus().buildersGate.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live M4 maglev-transit AudioWorklet to arcward:transit-ride, arcward:transit-relay-repaired, vacuum & teardown', async () => {
    const temperateSpec = makeSpec();
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });

    // 1. Pure sample/status mapping: idle zero-speed silent, under-floor tube cruising active,
    //    pressurized rim-wall car in vacuum keeps coil hum with 0 exterior rim wind shear.
    const idleSample = buildTransitMaglevSample({
      spec: temperateSpec,
      speedMps: 0,
      gain: AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const idleStatus = resolveAudioDirectorMaglevStatus(true, idleSample);
    expect(idleStatus.coilHum).toBe(0);
    expect(idleStatus.tubeWhoosh).toBe(0);

    const vacRimSample = buildTransitMaglevSample({
      spec: airlessSpec,
      lineMode: 'rim-wall',
      speedMps: 450,
      braking: 0.4,
      cabinPressurized: true,
      gain: AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const vacRimStatus = resolveAudioDirectorMaglevStatus(true, vacRimSample);
    expect(vacRimStatus.airDensity).toBe(0);
    expect(vacRimStatus.coilHum).toBeGreaterThan(0.2);
    expect(vacRimStatus.brakeWhine).toBeGreaterThan(0.05);
    expect(vacRimStatus.rimWindShear).toBe(0);

    // 2. Live AudioDirector controller wiring: craft bus routing, arcward:transit-ride doc->win dedup,
    //    station arrival detent, relay-repaired online detent (ignoring damaged), ring swap & teardown.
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
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const harness = createFakeApp(temperateSpec);

    const maglevUpdates: TransitMaglevSampleInput[] = [];
    const detentCalls: Array<{ strength: number; pan: number }> = [];
    let maglevDest: AudioNode | null = null;
    let maglevResets = 0;
    let maglevStops = 0;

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
      startMaglev: (_ctx, dest, opts): TransitMaglevHandle => {
        maglevDest = dest;
        const cur = mergeTransitMaglevSample(emptyTransitMaglevSample(), opts.initialSample);
        let curTargets = computeTransitMaglevTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            maglevUpdates.push(patch);
            mergeTransitMaglevSample(cur, patch);
            curTargets = computeTransitMaglevTargets(cur);
            return curTargets;
          },
          triggerStationDetent(strength = 0.85, pan = 0) {
            detentCalls.push({ strength, pan });
          },
          reset() {
            maglevResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeDetents: 0,
            detentCount: detentCalls.length,
            coilEnv: 0,
            tubeEnv: 0,
            rimEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            maglevStops++;
          },
        };
      },
    });

    expect(ctrl.maglev).toBeNull();
    expect(ctrl.getStatus().maglev.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.maglev).not.toBeNull();
    expect(maglevDest).toBe(director.categoryInput('craft'));
    expect(ctrl.getStatus().maglev.active).toBe(true);
    expect(ctrl.getStatus().maglev.speedMps).toBe(0);

    // Cruising under-floor tube ride (`phase: 'tube-cruise'`, `speedKms: 0.35 -> 350 m/s`, doc->win deduped).
    const cruiseEv = {
      type: 'arcward:transit-ride',
      detail: {
        active: true,
        ride: {
          phase: 'tube-cruise',
          speedKms: 0.35,
          progress: 0.25,
          rimWeightless: false,
        },
      },
    } as unknown as Event;
    docTarget.dispatchEvent(cruiseEv);
    winTarget.dispatchEvent(cruiseEv);
    expect(ctrl.getStatus().maglev.lineMode).toBe('under-floor-tube');
    expect(ctrl.getStatus().maglev.speedMps).toBeCloseTo(350, 1);
    expect(ctrl.getStatus().maglev.coilHum).toBeGreaterThan(0.2);
    expect(ctrl.getStatus().maglev.tubeWhoosh).toBeGreaterThan(0.1);
    expect(detentCalls.length).toBe(0);

    // Live `rim-ascend` engages 'rim-wall' mode even before weightless cruise (`rimWeightless: false`).
    docTarget.emit('arcward:transit-ride', {
      active: true,
      ride: {
        phase: 'rim-ascend',
        speedKms: 0.42,
        progress: 0.55,
        rimWeightless: false,
      },
    });
    expect(ctrl.getStatus().maglev.lineMode).toBe('rim-wall');
    expect(ctrl.getStatus().maglev.rimWindShear).toBeGreaterThan(0.1);
    expect(detentCalls.length).toBe(0);

    // Live `rim-cruise` maintains 'rim-wall' mode.
    docTarget.emit('arcward:transit-ride', {
      active: true,
      ride: {
        phase: 'rim-cruise',
        speedKms: 0.65,
        progress: 0.72,
        rimWeightless: true,
      },
    });
    expect(ctrl.getStatus().maglev.lineMode).toBe('rim-wall');
    expect(detentCalls.length).toBe(0);

    // Live `arriving` deceleration ramps brake whine AND fires 1 station arrival detent chime (deduped).
    const arrivingEv = {
      type: 'arcward:transit-ride',
      detail: {
        active: true,
        ride: {
          phase: 'arriving',
          speedKms: 0.18,
          progress: 0.88,
          rimWeightless: true,
        },
      },
    } as unknown as Event;
    docTarget.dispatchEvent(arrivingEv);
    winTarget.dispatchEvent(arrivingEv);
    expect(ctrl.getStatus().maglev.brakeWhine).toBeGreaterThan(0.1);
    expect(detentCalls.length).toBe(1);

    // Subsequent `ride: null` completion settles speed to 0 without double-firing the arrival detent.
    docTarget.emit('arcward:transit-ride', {
      active: true,
      ride: null,
    });
    expect(ctrl.getStatus().maglev.speedMps).toBe(0);
    expect(ctrl.getStatus().maglev.brakeWhine).toBe(0);
    expect(detentCalls.length).toBe(1);

    // Transit relay repair ignores 'damaged' and fires chime detent on 'online'.
    docTarget.emit('arcward:transit-relay-repaired', { stationId: 's1', stage: 'damaged' });
    expect(detentCalls.length).toBe(1);
    const onlineEv = {
      type: 'arcward:transit-relay-repaired',
      detail: { stationId: 's1', status: 'online' },
    } as unknown as Event;
    docTarget.dispatchEvent(onlineEv);
    winTarget.dispatchEvent(onlineEv);
    expect(detentCalls.length).toBe(2);

    // Ring swap resets maglev state & handle.
    harness.swapRing(airlessSpec);
    expect(maglevResets).toBe(1);
    expect(ctrl.getStatus().maglev.lineMode).toBe('under-floor-tube');
    expect(ctrl.getStatus().maglev.speedMps).toBe(0);

    ctrl.stop();
    expect(maglevStops).toBe(1);
    expect(ctrl.maglev).toBeNull();
    expect(ctrl.getStatus().maglev.active).toBe(false);
    expect(maglevUpdates.length).toBeGreaterThan(2);
    expect(docTarget.listeners.get('arcward:transit-ride')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:transit-ride')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:transit-relay-repaired')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:transit-relay-repaired')?.size ?? 0).toBe(0);

    // Rejected `ready` degrades cleanly.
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
      startMaglev: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyTransitMaglevSample(),
        targets: computeTransitMaglevTargets(emptyTransitMaglevSample()),
        setSample: () => computeTransitMaglevTargets(emptyTransitMaglevSample()),
        triggerStationDetent() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeDetents: 0,
          detentCount: 0,
          coilEnv: 0,
          tubeEnv: 0,
          rimEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.maglev).toBeNull();
      expect(fallbackCtrl.getStatus().maglev.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

  it('wires live M2/M6 soaring-wind (14th worklet) with craft-flight-envelope, thermal gusts, stratospheric roll-off & vacuum honesty', async () => {
    const temperateSpec = makeSpec({
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 0.95], haze: 0.2 },
    });
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });

    // 1. Pure sample & status mapping: airborne soaring vs grounded walking vs stratospheric & airless vacuum.
    const soarSample = buildSoaringWindSample({
      spec: temperateSpec,
      airborne: true,
      airspeedMps: 95,
      altitudeM: 1_800,
      craftAirDensity: 0.9,
      daylight: 0.9,
      stormIntensity: 0.6,
      explicitThermalLift: 0.72,
      bankRad: 0.55,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const soarStatus = resolveAudioDirectorSoaringWindStatus(true, soarSample);
    expect(soarStatus.active).toBe(true);
    expect(soarStatus.vacuumSilent).toBe(false);
    expect(soarStatus.wingWhistle).toBeGreaterThan(0.2);
    expect(soarStatus.wingWhistleHz).toBeGreaterThan(800);
    expect(soarStatus.thermalSwell).toBeGreaterThan(0.3);
    expect(soarStatus.cloudFlutter).toBeGreaterThan(0.2);

    const groundedSample = buildSoaringWindSample({
      spec: temperateSpec,
      airborne: false,
      airspeedMps: 95,
      altitudeM: 12,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const groundedStatus = resolveAudioDirectorSoaringWindStatus(true, groundedSample);
    expect(groundedStatus.airspeedMps).toBe(0);
    expect(groundedStatus.wingWhistle).toBe(0);
    expect(groundedStatus.thermalSwell).toBe(0);
    expect(groundedStatus.cloudFlutter).toBe(0);

    const stratVacuumSample = buildSoaringWindSample({
      spec: temperateSpec,
      airborne: true,
      airspeedMps: 240,
      altitudeM: 35_000,
      craftAirDensity: 0.001,
      explicitThermalLift: 0.9,
      explicitCloudMoisture: 0.9,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const stratVacuumStatus = resolveAudioDirectorSoaringWindStatus(true, stratVacuumSample);
    expect(stratVacuumStatus.vacuumSilent).toBe(true);
    expect(stratVacuumStatus.wingWhistle).toBe(0);
    expect(stratVacuumStatus.thermalSwell).toBe(0);
    expect(stratVacuumStatus.cloudFlutter).toBe(0);

    const airlessSample = buildSoaringWindSample({
      spec: airlessSpec,
      airborne: true,
      airspeedMps: 180,
      altitudeM: 600,
      craftAirDensity: 1,
      explicitThermalLift: 0.8,
      gain: AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const airlessStatus = resolveAudioDirectorSoaringWindStatus(true, airlessSample);
    expect(airlessStatus.airDensity).toBe(0);
    expect(airlessStatus.vacuumSilent).toBe(true);
    expect(airlessStatus.wingWhistle).toBe(0);

    // 2. Live AudioDirector controller wiring: craft bus routing, craft-flight-envelope doc->win dedup,
    // thermal/cloud gust trigger, vacuum suppression, mute, ring-swap reset, and clean teardown.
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
    const director = createAudioDirector({
      createContext: () => fakeCtx,
    });
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const harness = createFakeApp(temperateSpec);

    const soaringUpdates: SoaringWindSampleInput[] = [];
    const gustCalls: Array<{ strength: number; pan: number }> = [];
    let soaringDest: AudioNode | null = null;
    let soaringResets = 0;
    let soaringStops = 0;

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
      startSoaringWind: (_ctx, dest, opts): SoaringWindHandle => {
        soaringDest = dest;
        const cur = mergeSoaringWindSample(emptySoaringWindSample(), opts.initialSample);
        let curTargets = computeSoaringWindTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            soaringUpdates.push(patch);
            mergeSoaringWindSample(cur, patch);
            curTargets = computeSoaringWindTargets(cur);
            return curTargets;
          },
          triggerThermalGust(strength = 0.72, pan = 0) {
            gustCalls.push({ strength, pan });
          },
          reset() {
            soaringResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeGusts: 0,
            gustCount: gustCalls.length,
            whistleEnv: 0,
            thermalEnv: 0,
            cloudEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            soaringStops++;
          },
        };
      },
    });

    expect(ctrl.soaringWind).toBeNull();
    expect(ctrl.getStatus().soaringWind.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.soaringWind).not.toBeNull();
    expect(soaringDest).toBe(director.categoryInput('craft'));
    expect(ctrl.getStatus().soaringWind.active).toBe(true);
    expect(ctrl.getStatus().soaringWind.wingWhistle).toBe(0);

    // Bubble-deduplicated craft-flight-envelope into atmospheric soaring + thermal updraft triggers 1 gust.
    const thermalEv = {
      type: 'arcward:craft-flight-envelope',
      detail: {
        mounted: true,
        regime: 'surface-aero',
        speedMps: 110,
        altitudeM: 1_900,
        airDensity: 0.85,
        rcsAuthority: 0,
        orbitalHandoffReady: false,
        thermalLift: 0.78,
        bankRad: 0.45,
      },
    } as unknown as Event;
    docTarget.dispatchEvent(thermalEv);
    winTarget.dispatchEvent(thermalEv);
    expect(ctrl.getStatus().soaringWind.airspeedMps).toBeCloseTo(110, 1);
    expect(ctrl.getStatus().soaringWind.wingWhistle).toBeGreaterThan(0.25);
    expect(ctrl.getStatus().soaringWind.thermalSwell).toBeGreaterThan(0.35);
    expect(ctrl.getStatus().soaringWind.vacuumSilent).toBe(false);
    expect(gustCalls.length).toBe(1);

    // Climbing into exosphere (>= 32 km) forces exact vacuum silence and suppresses gusts.
    docTarget.emit('arcward:craft-flight-envelope', {
      mounted: true,
      regime: 'exosphere-rcs',
      speedMps: 320,
      altitudeM: 38_000,
      airDensity: 0.001,
      rcsAuthority: 0.95,
      orbitalHandoffReady: true,
      thermalLift: 0.9,
      cloudMoisture: 0.9,
    });
    expect(ctrl.getStatus().soaringWind.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().soaringWind.wingWhistle).toBe(0);
    expect(gustCalls.length).toBe(1);

    // Mute drops gain to 0; dismount clears flight overrides; ring change resets cleanly.
    ctrl.setMuted(true);
    expect(soaringUpdates[soaringUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    docTarget.emit('arcward:craft-flight-envelope', {
      mounted: false,
      regime: 'surface-aero',
      speedMps: 0,
      altitudeM: 14,
      airDensity: 1,
    });
    expect(ctrl.getStatus().soaringWind.airspeedMps).toBe(0);
    expect(ctrl.getStatus().soaringWind.thermalLift).toBe(0);

    harness.swapRing(airlessSpec);
    expect(soaringResets).toBe(1);
    expect(ctrl.getStatus().soaringWind.airDensity).toBe(0);
    expect(ctrl.getStatus().soaringWind.vacuumSilent).toBe(true);

    ctrl.stop();
    expect(soaringStops).toBe(1);
    expect(ctrl.soaringWind).toBeNull();
    expect(ctrl.getStatus().soaringWind.active).toBe(false);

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
      startSoaringWind: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptySoaringWindSample(),
        targets: computeSoaringWindTargets(emptySoaringWindSample()),
        setSample: () => computeSoaringWindTargets(emptySoaringWindSample()),
        triggerThermalGust() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeGusts: 0,
          gustCount: 0,
          whistleEnv: 0,
          thermalEnv: 0,
          cloudEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.soaringWind).toBeNull();
      expect(fallbackCtrl.getStatus().soaringWind.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });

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

  it('keeps touchend/click/keydown retry listeners active when AudioDirector context stays suspended on iOS WebKit (#4781)', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp();

    let state: 'suspended' | 'running' | 'closed' = 'suspended';
    let allowUnlock = false;
    let resumeCalls = 0;
    const fakeCtx = {
      get state() {
        return state;
      },
      resume() {
        resumeCalls += 1;
        if (allowUnlock) state = 'running';
        return Promise.resolve();
      },
      close() {
        state = 'closed';
        return Promise.resolve();
      },
    } as unknown as BaseAudioContext;

    const director = createAudioDirector({ context: fakeCtx });
    let musicUnlockCalls = 0;
    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      initialGestureUnlocked: true,
      createMusic: () =>
        ({
          profile: {
            seed: 1,
            scale: 'dorian',
            rootHz: 220,
            baseIntervalS: 8,
            padWarmth: 0.5,
            brightness: 0.5,
          },
          params: {},
          unlocked: false,
          unlock: () => {
            musicUnlockCalls += 1;
          },
          setRing() {},
          setParams() {},
          setSeed() {},
          setMix() {},
          setMood() {},
          triggerBloom() {},
          setActive() {},
          stop() {},
          stats: async () => null,
        }) as unknown as ReturnType<
          NonNullable<NonNullable<Parameters<typeof attachAudioDirector>[1]>['createMusic']>
        >,
    });

    // Async initialGestureUnlocked outside user activation left context suspended -> retry listeners stay armed.
    await Promise.resolve();
    expect(resumeCalls).toBe(1);
    expect(musicUnlockCalls).toBe(1);
    expect(winTarget.listeners.get('touchend')?.size).toBe(1);
    expect(winTarget.listeners.get('click')?.size).toBe(1);

    // Subsequent pointerdown while still suspended retries without detaching.
    winTarget.emit('pointerdown');
    await Promise.resolve();
    expect(resumeCalls).toBe(2);
    expect(winTarget.listeners.get('touchend')?.size).toBe(1);

    // touchend succeeds -> state becomes 'running' and all four retry listeners detach cleanly.
    allowUnlock = true;
    winTarget.emit('touchend');
    await Promise.resolve();
    await Promise.resolve();
    expect(resumeCalls).toBe(3);
    expect(winTarget.listeners.get('pointerdown')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('touchend')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('click')?.size ?? 0).toBe(0);
    // Only the Alt+Shift+D hotkey listener remains on keydown.
    expect(winTarget.listeners.get('keydown')?.size).toBe(1);

    ctrl.stop();
    expect(winTarget.listeners.get('keydown')?.size ?? 0).toBe(0);
    director.dispose();
  });

  it('hydrates stored mute, reacts to HUD arcward:audio-mute-change, and broadcasts on setMuted (#5012)', () => {
    const fake = createFakeApp();
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const doc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        const ce = ev as CustomEvent<unknown>;
        dispatched.push({ type: ev.type, detail: ce.detail });
        for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
    } as unknown as Document;

    const storeMap = new Map<string, string>([['arcward.audio.muted.v1', 'muted']]);
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };
    const director = createAudioDirector({ context: null });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      doc,
      win: null,
      storage,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
    });
    // Hydrates muted=true from arcward.audio.muted.v1 on boot.
    expect(ctrl.muted).toBe(true);
    expect(director.getMixState().muted).toBe(true);

    // HUD unmute event unmutes AudioDirector.
    doc.dispatchEvent({
      type: 'arcward:audio-mute-change',
      detail: { muted: false },
    } as unknown as Event);
    expect(ctrl.muted).toBe(false);
    expect(director.getMixState().muted).toBe(false);

    // Calling ctrl.setMuted(true) persists canonical key & broadcasts arcward:audio-mute-change.
    dispatched.length = 0;
    ctrl.setMuted(true);
    expect(ctrl.muted).toBe(true);
    expect(storeMap.get('arcward.audio.muted.v1')).toBe('muted');
    expect(
      dispatched.some(
        (d) =>
          d.type === 'arcward:audio-mute-change' &&
          (d.detail as { muted?: unknown })?.muted === true,
      ),
    ).toBe(true);

    ctrl.stop();
    expect(listeners.get('arcward:audio-mute-change')?.size ?? 0).toBe(0);
    director.dispose();
  });

  it('refreshes groundH during flight and silences ground biome audio when flying aloft (#5013)', () => {
    const spec = makeSpec();
    const fake = createFakeApp(spec);
    const redwoodAloft = buildRedwoodCanopySample({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: 120 },
      groundH: 15,
      aglM: 105,
      heightM: 120,
      daylight: 0.5,
      windSpeedMps: 4,
      gain: 0.6,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(redwoodAloft.canopyDensity).toBe(0);

    const estuaryAloft = buildTidalEstuarySample({
      spec: { ...spec, generator: 'mangrove-deltas-v1' },
      pos: { ts0: 0, s: 0, u: 0, h: 95 },
      groundH: 5,
      aglM: 90,
      heightM: 95,
      daylight: 0.5,
      windSpeedMps: 4,
      gain: 0.6,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(estuaryAloft.wetlandPresence).toBe(0);

    const lagoonAloft = buildCoralLagoonSample({
      spec: { ...spec, generator: 'coral-atoll-v1' },
      pos: { ts0: 0, s: 0, u: 0, h: 110 },
      groundH: 10,
      aglM: 100,
      heightM: 110,
      daylight: 0.5,
      windSpeedMps: 4,
      gain: 0.6,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(lagoonAloft.lagoonPresence).toBe(0);

    // Flying from a 200 m mountain over a 0 m valley must refresh groundH even in fly mode
    // so AGL updates immediately from ~2 m to ~202 m instead of staying stale.
    let terrainH = 200;
    const director = createAudioDirector({ context: null });
    const ctrl = attachAudioDirector(fake.app, {
      director,
      doc: null,
      win: null,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: {
        ringContext: () => ({}) as never,
        heightAt: () => terrainH,
      },
    });
    fake.emitSim('view', {
      pos: { ts0: 0, s: 0, u: 0, h: 202 },
      look: [0, 0],
      timeS: 100,
      mode: 'walk',
    });
    terrainH = 0;
    fake.emitSim('view', {
      pos: { ts0: 0, s: 25, u: 0, h: 202 },
      look: [0, 0],
      timeS: 101,
      mode: 'fly',
    });
    expect(ctrl.getStatus().habitat.aglM).toBeGreaterThanOrEqual(200);
    ctrl.stop();
    director.dispose();
  });

  it('keeps director.resume() synchronous on pointerdown while staggering post-unlock waves via scheduler.yield() (#5078)', async () => {
    const fake = createFakeApp(makeSpec());
    const winListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window & Record<string, unknown>;

    let yieldCalls = 0;
    const pendingYields: Array<() => void> = [];
    vi.stubGlobal('AudioWorkletNode', function FakeAudioWorkletNode() {});
    vi.stubGlobal('scheduler', {
      yield: () => {
        yieldCalls += 1;
        return new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        });
      },
    });

    try {
      const director = createAudioDirector({ context: null });
      const resumeSpy = vi.spyOn(director, 'resume');
      const ctrl = attachAudioDirector(fake.app, {
        director,
        doc: null,
        win,
        storage: null,
        pollMs: 0,
        lightMod: null,
        worldgenMod: null,
      });

      const pointerListeners = [...(winListeners.get('pointerdown') ?? [])];
      expect(pointerListeners.length).toBeGreaterThanOrEqual(1);
      for (const fn of pointerListeners) {
        fn({ type: 'pointerdown' } as Event);
      }

      // director.resume() must remain synchronous inside the user gesture tick,
      // while subsystem/engine creation defers across scheduler.yield().
      expect(resumeSpy).toHaveBeenCalledTimes(1);
      expect(ctrl.getStatus().unlocked).toBe(true);
      expect(yieldCalls).toBe(1);

      // Flush the initial startSubsystems wave -> schedules the staggered engine waves.
      pendingYields.shift()?.();
      for (let i = 0; i < 6; i++) await Promise.resolve();
      expect(yieldCalls).toBeGreaterThanOrEqual(2);

      // Stopping mid-stagger cancels remaining queued waves without errors.
      ctrl.stop();
      while (pendingYields.length > 0) {
        pendingYields.shift()?.();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      }
      director.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps every ambient bed & cue base gain within subtle mix ceilings (#5231)', () => {
    const ambientBeds = [
      AUDIO_DIRECTOR_MUSIC_BASE_GAIN,
      AUDIO_DIRECTOR_HABITAT_BASE_GAIN,
      AUDIO_DIRECTOR_BIOME_BASE_GAIN,
      AUDIO_DIRECTOR_WATER_BASE_GAIN,
      AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
      AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
      AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
      AUDIO_DIRECTOR_DESERT_BASE_GAIN,
      AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
      AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
      AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
      AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
      AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
      AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
      AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
    ];
    for (const gain of ambientBeds) {
      expect(gain).toBeGreaterThanOrEqual(0.1);
      expect(gain).toBeLessThanOrEqual(0.2);
    }

    const interactiveCues = [
      AUDIO_DIRECTOR_BEACON_BASE_GAIN,
      AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN,
      AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
      AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
      AUDIO_DIRECTOR_STORM_BASE_GAIN,
    ];
    for (const gain of interactiveCues) {
      expect(gain).toBeGreaterThanOrEqual(0.2);
      expect(gain).toBeLessThanOrEqual(0.32);
    }
  });
});
