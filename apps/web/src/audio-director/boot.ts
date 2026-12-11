// Runtime integration for `?flags=audio-director` (Concept Sweep Lens 3 #1c):
// Wires `getSharedAudioDirector()` + `createAmbientMusicController()` + `AcousticCueBus` into
// `apps/web`, synchronizing RingSpec DNA, earned-moment blooms, live wind/enclosure/daylight/
// eclipse modulation, `a11y-settings` mono/gain mix, WCAG 2.2 AA directional captions, and
// a lightweight status/mute hook (`window.__arcwardAudioDirector` + `Alt+Shift+D`).
import {
  type AlpineGlacierHandle,
  type AlpineGlacierSample,
  type AlpineGlacierTargets,
  type AmbientMusicController,
  type AudioDirector,
  type AuroraChoirHandle,
  type AuroraChoirSample,
  type AuroraChoirTargets,
  type BeaconChimeParams,
  type BeaconChimesHandle,
  type BiomeAmbienceHandle,
  type BiomeAmbienceSample,
  type BiomeAmbienceTargets,
  type BuildersGateHandle,
  type BuildersGatePhase,
  type BuildersGateSample,
  type BuildersGateTargets,
  type CaveDripHandle,
  type CaveDripSample,
  type CaveDripTargets,
  type CoralLagoonHandle,
  type CoralLagoonSample,
  type CoralLagoonTargets,
  type CylinderResonanceHandle,
  type CylinderResonanceSample,
  type CylinderResonanceTargets,
  createAmbientMusicController,
  type DesertCanyonHandle,
  type DesertCanyonSample,
  type DesertCanyonTargets,
  type ExcavationBedHandle,
  type ExcavationBedSample,
  type ExcavationBedTargets,
  type ExcavationStratum,
  getSharedAudioDirector,
  type HabitatAcousticProfile,
  type HabitatAcousticsHandle,
  type HabitatAcousticsParams,
  habitatProfileFromRing,
  type MusicBloomKind,
  type MusicCaptionEvent,
  type ObsidianSteppeHandle,
  type ObsidianSteppeSample,
  type ObsidianSteppeTargets,
  type PrecipitationKind,
  type RedwoodCanopyHandle,
  type RedwoodCanopySample,
  type RedwoodCanopyTargets,
  type ShelterHearthHandle,
  type ShelterHearthSample,
  type ShelterHearthTargets,
  type ShelterMaterialKind,
  type SoaringWindHandle,
  type SoaringWindSample,
  type SoaringWindTargets,
  type StartAlpineGlacierOptions,
  type StartAuroraChoirOptions,
  type StartBeaconChimesOptions,
  type StartBiomeAmbienceOptions,
  type StartBuildersGateOptions,
  type StartCaveDripOptions,
  type StartCoralLagoonOptions,
  type StartCylinderResonanceOptions,
  type StartDesertCanyonOptions,
  type StartExcavationBedOptions,
  type StartHabitatAcousticsOptions,
  type StartObsidianSteppeOptions,
  type StartRedwoodCanopyOptions,
  type StartShelterHearthOptions,
  type StartSoaringWindOptions,
  type StartStormFrontAudioOptions,
  type StartTidalEstuaryOptions,
  type StartTransitMaglevOptions,
  type StartTraversalAudioOptions,
  type StartVolcanicGeothermalOptions,
  type StartWaterAcousticsOptions,
  type StormFrontAudioHandle,
  type TidalEstuaryHandle,
  type TidalEstuarySample,
  type TidalEstuaryTargets,
  type TransitMaglevHandle,
  type TransitMaglevLineMode,
  type TransitMaglevSample,
  type TransitMaglevTargets,
  type TraversalAudioHandle,
  type TraversalAudioParams,
  type TraversalMode,
  type TraversalSurface,
  type VolcanicGeothermalHandle,
  type VolcanicGeothermalSample,
  type VolcanicGeothermalTargets,
  type WaterAcousticsHandle,
  type WaterAcousticsSample,
  type WaterAcousticsTargets,
  type WeatherAudioParams,
} from '@arcward/audio';
import { absS, deltaPosS, type LightSample, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_A11Y_SETTINGS_EVENT,
  AUDIO_A11Y_STORAGE_KEY,
  AUDIO_CAPTIONS_CUE_EVENT,
  type AudioA11yPreferences,
  publishAudioMutePreference,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import {
  enqueueAudioPostUnlock,
  isAudioContextSettled,
  runAudioPostUnlock,
  unlockAudioContextOnGesture,
} from '../audio/gesture-unlock.ts';
import {
  claimDiscoveryMoment,
  createEarnedMomentTracker,
  evaluateEarnedMoment,
} from '../audio/moments.ts';
import {
  type AudioDirectorEngineLoaders,
  DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS,
} from './engines/loaders.ts';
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
  AUDIO_DIRECTOR_POLL_MS,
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
  type AudioDirectorController,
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
  clamp01,
  classifyTraversalMode,
  createEclipseTracker,
  deriveHabitatBiomeMix,
  detectEclipseTransition,
  EXCAVATION_ACTIVITY_DECAY_MS,
  extractStormWeatherSample,
  formatAudioDirectorAuroraChoirStatus,
  formatAudioDirectorBiomeStatus,
  formatAudioDirectorBuildersGateStatus,
  formatAudioDirectorCaveDripStatus,
  formatAudioDirectorCoralLagoonStatus,
  formatAudioDirectorCylinderStatus,
  formatAudioDirectorDesertStatus,
  formatAudioDirectorExcavationStatus,
  formatAudioDirectorGlacierStatus,
  formatAudioDirectorMaglevStatus,
  formatAudioDirectorObsidianSteppeStatus,
  formatAudioDirectorRedwoodCanopyStatus,
  formatAudioDirectorShelterStatus,
  formatAudioDirectorSoaringWindStatus,
  formatAudioDirectorTidalEstuaryStatus,
  formatAudioDirectorVolcanicStatus,
  formatAudioDirectorWaterStatus,
  isPoseInOptionBWindow,
  normalizeDigStratum,
  resolveAudioDirectorBeaconStatus,
  resolveTraversalSurfaceForPose,
  ringSpecToHabitatRing,
  ringSpecToMusicSeed,
  shouldToggleAudioDirectorMute,
  WIND_INTENSITY_FULL_MPS,
  weatherDetailToStormIntensity,
  windSpeedToIntensity,
} from './types.ts';

/** Matches `WEATHER_HUD_EVENT` in `apps/web/src/weather/boot.ts` (avoiding cross-feature import). */
const WEATHER_EVENT_NAME = 'arcward:weather';

/** Matches `WEATHER_COUPLED_EVENT` in `apps/web/src/weather-coupled/boot.ts`. */
const WEATHER_COUPLED_EVENT_NAME = 'arcward:weather-coupled';

/** Matches `WEATHER_FLASH_EVENT` in `apps/web/src/weather/boot.ts`. */
const WEATHER_FLASH_EVENT_NAME = 'arcward:weather-flash';

/** Matches `UNDERGROUND_CAVE_ACOUSTICS_EVENT` in `apps/web/src/flags/underground-caves.ts`. */
const CAVE_ACOUSTICS_EVENT_NAME = 'arcward:underground-cave-acoustics';

/** Matches `CAVES_HUD_EVENT` in `@arcward/ui` / `apps/web/src/caves-lighting/boot.ts`. */
const CAVES_HUD_EVENT_NAME = 'arcward:caves-hud';

/** Matches `BUILDING_ENCLOSURE_EVENT` in `apps/web/src/building/enclosure.ts`. */
const BUILDING_ENCLOSURE_EVENT_NAME = 'arcward:building-enclosure';

/** Matches `GEAR_BEACON_DEPLOYED_EVENT` in `apps/web/src/gear/survival-bridge.ts`. */
const GEAR_BEACON_DEPLOYED_EVENT_NAME = 'arcward:gear-beacon-deployed';

/** Matches `CRAFT_FLIGHT_ENVELOPE_EVENT` in `apps/web/src/craft/envelope-bridge.ts`. */
const CRAFT_FLIGHT_ENVELOPE_EVENT_NAME = 'arcward:craft-flight-envelope';

/** Matches `SYSTEM_SPACE_RENDER_EVENT` in `apps/web/src/system-space/`. */
const SYSTEM_SPACE_RENDER_EVENT_NAME = 'arcward:system-space-render';

/** Matches `TRANSIT_RIDE_EVENT` in `packages/ui/src/panels/transit-ride/types.ts`. */
const TRANSIT_RIDE_EVENT_NAME = 'arcward:transit-ride';

/** Matches `TRANSIT_RELAY_REPAIRED_EVENT` in `apps/web/src/transit/relay-bridge.ts`. */
const TRANSIT_RELAY_REPAIRED_EVENT_NAME = 'arcward:transit-relay-repaired';

/** Matches `DIG_SALVAGE_YIELD_EVENT` in `apps/web/src/digging/excavation-bridge.ts`. */
const DIG_SALVAGE_YIELD_EVENT_NAME = 'arcward:dig-salvage-yield';

/** Matches `DIGGING_STATE_EVENT` in `apps/web/src/digging/boot.ts`. */
const DIGGING_STATE_EVENT_NAME = 'arcward:digging-state';

export interface LightModuleLike {
  readonly createLightSample: () => LightSample;
  readonly lightAtInto: (
    spec: RingSpec,
    sM: number,
    uM: number,
    timeS: number,
    out: LightSample,
    repairedMask?: number,
  ) => unknown;
}

export interface WorldgenHeightLike {
  readonly ringContext: (spec: RingSpec) => RingContext;
  readonly heightAt: (ctx: RingContext, ts0: number, s: number, u: number) => number;
}

export interface AttachAudioDirectorOptions {
  /** Override the shared `AudioDirector` (useful in deterministic tests). */
  readonly director?: AudioDirector;
  /** Override the ambient music controller factory (useful in deterministic tests). */
  readonly createMusic?: (
    ctx: BaseAudioContext | null,
    onCaption: (ev: MusicCaptionEvent) => void,
    initialSpec: RingSpec | undefined,
  ) => AmbientMusicController;
  /** Override `window` target (defaults to `globalThis.window`). */
  readonly win?: (Window & Record<string, unknown>) | null;
  /** Override `document` target (defaults to `globalThis.document`). */
  readonly doc?: Document | null;
  /** Override `localStorage` for `a11y-settings` hydration. */
  readonly storage?: Pick<Storage, 'getItem'> | null;
  /** Override monotonic clock in milliseconds (defaults to `performance.now`). */
  readonly nowMs?: () => number;
  /** Override light poll cadence in milliseconds (defaults to `500 ms`; `0` disables interval). */
  readonly pollMs?: number;
  /** Optional injected `@arcward/light` module (defaults to lazy dynamic import). */
  readonly lightMod?: LightModuleLike | null;
  /** Optional injected `@arcward/worldgen` module (defaults to lazy dynamic import). */
  readonly worldgenMod?: WorldgenHeightLike | null;
  /** Optional injected `startHabitatAcoustics` factory (defaults to `@arcward/audio` `startHabitatAcoustics`). */
  readonly startHabitat?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartHabitatAcousticsOptions,
      ) => HabitatAcousticsHandle)
    | null;
  /** Optional injected `startTraversalAudio` factory (defaults to `@arcward/audio` `startTraversalAudio`). */
  readonly startTraversal?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartTraversalAudioOptions,
      ) => TraversalAudioHandle)
    | null;
  /** Optional injected `startStormFrontAudio` factory (defaults to `@arcward/audio` `startStormFrontAudio`). */
  readonly startStorm?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartStormFrontAudioOptions,
      ) => StormFrontAudioHandle)
    | null;
  /** Optional injected `startBiomeAmbience` factory (defaults to `@arcward/audio` `startBiomeAmbience`). */
  readonly startBiome?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartBiomeAmbienceOptions,
      ) => BiomeAmbienceHandle)
    | null;
  /** Optional injected `startBeaconChimes` factory (defaults to `@arcward/audio` `startBeaconChimes`). */
  readonly startBeacons?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartBeaconChimesOptions,
      ) => BeaconChimesHandle)
    | null;
  /** Optional custom landmark/cairn/portal candidate resolver for `beacon-chimes`. */
  readonly resolveBeaconCandidates?: (
    spec: RingSpec | null | undefined,
    pos: RingPos | null | undefined,
  ) => readonly BeaconLandmarkCandidate[];
  /** Optional injected `startWaterAcoustics` factory (defaults to `@arcward/audio` `startWaterAcoustics`). */
  readonly startWater?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartWaterAcousticsOptions,
      ) => WaterAcousticsHandle)
    | null;
  /** Optional injected `startCylinderResonance` factory (defaults to `@arcward/audio` `startCylinderResonance`). */
  readonly startCylinder?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartCylinderResonanceOptions,
      ) => CylinderResonanceHandle)
    | null;
  /** Optional injected `startVolcanicGeothermal` factory (defaults to `@arcward/audio` `startVolcanicGeothermal`). */
  readonly startVolcanic?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartVolcanicGeothermalOptions,
      ) => VolcanicGeothermalHandle)
    | null;
  /** Optional injected `startAlpineGlacier` factory (defaults to `@arcward/audio` `startAlpineGlacier`). */
  readonly startGlacier?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartAlpineGlacierOptions,
      ) => AlpineGlacierHandle)
    | null;
  /** Optional injected `startDesertCanyon` factory (defaults to `@arcward/audio` `startDesertCanyon`). */
  readonly startDesert?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartDesertCanyonOptions,
      ) => DesertCanyonHandle)
    | null;
  /** Optional injected `startShelterHearth` factory (defaults to `@arcward/audio` `startShelterHearth`). */
  readonly startShelter?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartShelterHearthOptions,
      ) => ShelterHearthHandle)
    | null;
  /** Optional injected `startBuildersGate` factory (defaults to `@arcward/audio` `startBuildersGate`). */
  readonly startBuildersGate?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartBuildersGateOptions,
      ) => BuildersGateHandle)
    | null;
  /** Optional injected `startTransitMaglev` factory (defaults to `@arcward/audio` `startTransitMaglev`). */
  readonly startMaglev?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartTransitMaglevOptions,
      ) => TransitMaglevHandle)
    | null;
  /** Optional injected `startSoaringWind` factory (defaults to `@arcward/audio` `startSoaringWind`). */
  readonly startSoaringWind?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartSoaringWindOptions,
      ) => SoaringWindHandle)
    | null;
  /** Optional injected `startExcavationBed` factory (defaults to `@arcward/audio` `startExcavationBed`). */
  readonly startExcavation?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartExcavationBedOptions,
      ) => ExcavationBedHandle)
    | null;
  /** Optional injected `startCaveDrip` factory (defaults to `@arcward/audio` `startCaveDrip`). */
  readonly startCaveDrip?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartCaveDripOptions,
      ) => CaveDripHandle)
    | null;
  /** Optional injected `startAuroraChoir` factory (defaults to `@arcward/audio` `startAuroraChoir`). */
  readonly startAuroraChoir?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartAuroraChoirOptions,
      ) => AuroraChoirHandle)
    | null;
  /** Optional injected `startTidalEstuary` factory (defaults to `@arcward/audio` `startTidalEstuary`). */
  readonly startTidalEstuary?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartTidalEstuaryOptions,
      ) => TidalEstuaryHandle)
    | null;
  /** Optional injected `startRedwoodCanopy` factory (defaults to `@arcward/audio` `startRedwoodCanopy`). */
  readonly startRedwoodCanopy?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartRedwoodCanopyOptions,
      ) => RedwoodCanopyHandle)
    | null;
  /** Optional injected `startObsidianSteppe` factory (defaults to `@arcward/audio` `startObsidianSteppe`). */
  readonly startObsidianSteppe?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartObsidianSteppeOptions,
      ) => ObsidianSteppeHandle)
    | null;
  /** Optional injected `startCoralLagoon` factory (defaults to `@arcward/audio` `startCoralLagoon`). */
  readonly startCoralLagoon?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartCoralLagoonOptions,
      ) => CoralLagoonHandle)
    | null;
  /** Optional overrides for lazy per-engine dynamic module loaders (useful in deterministic tests). */
  readonly engineLoaders?: Partial<AudioDirectorEngineLoaders>;
  /** If true, also calls `director.dispose()` on `stop()` (default `false` for shared singleton). */
  readonly disposeDirectorOnStop?: boolean;
  /** Trigger `unlock()` immediately if a user gesture already happened while lazy-loading. */
  readonly initialGestureUnlocked?: boolean;
}

function hasAudioWorkletSupport(ctx: BaseAudioContext): boolean {
  return (
    Boolean(ctx.audioWorklet) &&
    typeof ctx.audioWorklet.addModule === 'function' &&
    typeof (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode === 'function'
  );
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate listener or teardown errors.
  }
}

function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const EvCtor = typeof CustomEvent === 'function' ? CustomEvent : null;
    const ev = EvCtor ? new EvCtor(type, { detail }) : ({ type, detail } as unknown as Event);
    doc.dispatchEvent(ev);
  } catch {
    // Isolate synthetic/headless document dispatch failures.
  }
}

function syncA11yToDirector(director: AudioDirector, prefs: AudioA11yPreferences): void {
  director.setMono(prefs.monoAudio);
  director.setCategoryGain('ambience', prefs.ambienceGain);
  director.setCategoryGain('soundscape', prefs.ambienceGain);
  director.setCategoryGain('weather', prefs.ambienceGain);
  director.setCategoryGain('stings', prefs.effectsGain);
  director.setCategoryGain('fauna', prefs.effectsGain);
  director.setCategoryGain('craft', prefs.effectsGain);
  director.setCategoryGain('footsteps', prefs.effectsGain);
  director.setCategoryGain('echoStones', prefs.effectsGain);
  director.setCategoryGain('ui', prefs.uiGain);
}

/**
 * Wires the unified `AudioDirector`, ring-seeded generative ambient music (`createAmbientMusicController`),
 * and `AcousticCueBus` into `apps/web` for `?flags=audio-director`.
 */
export function attachAudioDirector(
  app: App,
  opts: AttachAudioDirectorOptions = {},
): AudioDirectorController {
  const win =
    opts.win !== undefined
      ? opts.win
      : typeof window !== 'undefined'
        ? (window as unknown as Window & Record<string, unknown>)
        : null;
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const nowMs =
    typeof opts.nowMs === 'function'
      ? opts.nowMs
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const pollMs =
    opts.pollMs !== undefined && Number.isFinite(opts.pollMs) && opts.pollMs >= 0
      ? Math.floor(opts.pollMs)
      : AUDIO_DIRECTOR_POLL_MS;

  const director = opts.director ?? getSharedAudioDirector({ nowMs });
  let disposed = false;
  let unlocked = false;
  let lastBloom: MusicBloomKind | null = null;
  let windIntensity = 0.2;
  let stormDuck = 0;
  let stormIntensity = 0;
  let enclosure = 0;
  let caveEnclosure = 0;
  let caveDepthM = 0;
  let caveWetness = 0.4;
  let caveThemeOverride: unknown = null;
  let caveKindOverride: unknown = null;
  let caveFlooded = false;
  let hasUndergroundCaveAcoustics = false;
  let lastHandledCaveAcousticsEv: Event | null = null;
  let lastHandledCavesHudEv: Event | null = null;
  let shelterEnclosure = 0;
  let shelterHearthLit = false;
  let shelterHearthWarmth = 0;
  let shelterMaterial: ShelterMaterialKind = 'timber';
  let shelterBeaconLit = false;
  let shelterPressurized = false;
  let lastHandledShelterEv: Event | null = null;
  let lastHandledBeaconEv: Event | null = null;
  let buildersGatePhase: BuildersGatePhase | null = null;
  let craftMounted = false;
  let craftRegime: string | null = null;
  let craftSpeedMps = 0;
  let craftAirDensity: number | null = null;
  let craftRcsAuthority = 0;
  let craftOrbitalHandoffReady = false;
  let buildersGateCabinPressurized = false;
  let buildersGateProximity = 0;
  let buildersGatePan = 0;
  let buildersGateRailCharge = 0;
  let buildersGateOrbitalHush = 0;
  let lastHandledCraftEnvEv: Event | null = null;
  let lastHandledSystemSpaceEv: Event | null = null;
  let maglevLineMode: TransitMaglevLineMode = 'under-floor-tube';
  let maglevSpeedMps = 0;
  let maglevBraking = 0;
  let maglevCabinPressurized = true;
  let maglevWasArrived = false;
  let maglevWasMoving = false;
  let lastHandledTransitRideEv: Event | null = null;
  let lastHandledTransitRelayEv: Event | null = null;
  let soaringThermalOverride: number | null = null;
  let soaringCloudOverride: number | null = null;
  let soaringBankOverride: number | null = null;
  let soaringWasInThermal = false;
  let soaringWasInCloud = false;
  let excavationStratum: ExcavationStratum = 'soil';
  let excavationDigIntensity = 0;
  let excavationDepthM = 0;
  let excavationLastDigMs = Number.NEGATIVE_INFINITY;
  let lastDigPanelOpen: boolean | undefined;
  let lastHandledDigYieldEv: Event | null = null;
  let lastHandledDigStateEv: Event | null = null;
  let daylight = 0.85;
  let eclipse = 0;
  let lastAglM = 2;
  let lastGroundH = 12;
  let lastHeightM = 14;
  let reducedMotion = (() => {
    try {
      const store = opts.storage !== undefined ? opts.storage : win?.localStorage;
      const raw = store?.getItem?.(AUDIO_A11Y_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (typeof parsed?.reducedMotion === 'boolean') return parsed.reducedMotion;
      }
    } catch {
      // Ignore storage read/parse failures.
    }
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  })();
  let habitatHandle: HabitatAcousticsHandle | null = null;
  let habitatActive = false;
  let habitatProfile: HabitatAcousticProfile = habitatProfileFromRing(
    ringSpecToHabitatRing(app.spec),
  );
  let traversalHandle: TraversalAudioHandle | null = null;
  let traversalActive = false;
  let traversalMode: TraversalMode = 'walk';
  let traversalSurface: TraversalSurface = 'grass';
  let traversalGrounded = true;
  let traversalSpeedMps = 0;
  let traversalVerticalMps = 0;
  let traversalBankRad = 0;
  let stormHandle: StormFrontAudioHandle | null = null;
  let stormActive = false;
  let stormPrecipitation: PrecipitationKind = 'rain';
  let stormPrecipIntensity = 0;
  let stormWindMps = 0;
  let stormCellDistM = 50_000;
  let stormAirDensity =
    typeof app.spec?.atmosphere?.density === 'number' &&
    Number.isFinite(app.spec.atmosphere.density)
      ? Math.max(0, Math.min(4, app.spec.atmosphere.density))
      : 1;
  let lastAutoThunderMs = Number.NEGATIVE_INFINITY;
  let lastHandledWeatherEv: Event | null = null;
  let lastHandledFlashEv: Event | null = null;
  let biomeHandle: BiomeAmbienceHandle | null = null;
  let biomeActive = false;
  let lastBiomeTargets: BiomeAmbienceTargets | null = null;
  let lastBiomeOptionB = false;
  let lastBiomeSubmerged = false;
  let beaconsHandle: BeaconChimesHandle | null = null;
  let beaconsActive = false;
  let lastBeaconParams: BeaconChimeParams | null = null;
  let waterHandle: WaterAcousticsHandle | null = null;
  let waterActive = false;
  let lastWaterTargets: WaterAcousticsTargets | null = null;
  let cylinderHandle: CylinderResonanceHandle | null = null;
  let cylinderActive = false;
  let lastCylinderTargets: CylinderResonanceTargets | null = null;
  let volcanicHandle: VolcanicGeothermalHandle | null = null;
  let volcanicActive = false;
  let lastVolcanicTargets: VolcanicGeothermalTargets | null = null;
  let glacierHandle: AlpineGlacierHandle | null = null;
  let glacierActive = false;
  let lastGlacierTargets: AlpineGlacierTargets | null = null;
  let desertHandle: DesertCanyonHandle | null = null;
  let desertActive = false;
  let lastDesertTargets: DesertCanyonTargets | null = null;
  let shelterHandle: ShelterHearthHandle | null = null;
  let shelterActive = false;
  let lastShelterTargets: ShelterHearthTargets | null = null;
  let buildersGateHandle: BuildersGateHandle | null = null;
  let buildersGateActive = false;
  let lastBuildersGateTargets: BuildersGateTargets | null = null;
  let maglevHandle: TransitMaglevHandle | null = null;
  let maglevActive = false;
  let lastMaglevTargets: TransitMaglevTargets | null = null;
  let soaringWindHandle: SoaringWindHandle | null = null;
  let soaringWindActive = false;
  let lastSoaringWindTargets: SoaringWindTargets | null = null;
  let excavationHandle: ExcavationBedHandle | null = null;
  let excavationActive = false;
  let lastExcavationTargets: ExcavationBedTargets | null = null;
  let caveDripHandle: CaveDripHandle | null = null;
  let caveDripActive = false;
  let lastCaveDripTargets: CaveDripTargets | null = null;
  let auroraChoirHandle: AuroraChoirHandle | null = null;
  let auroraChoirActive = false;
  let lastAuroraChoirTargets: AuroraChoirTargets | null = null;
  let auroraGateApproach01 = 0;
  let prevAuroraStrength = 0;
  let lastAuroraGlintMs = Number.NEGATIVE_INFINITY;
  let tidalEstuaryHandle: TidalEstuaryHandle | null = null;
  let tidalEstuaryActive = false;
  let lastTidalEstuaryTargets: TidalEstuaryTargets | null = null;
  let prevWetlandPresence = 0;
  let lastTidalBubbleMs = Number.NEGATIVE_INFINITY;
  let redwoodCanopyHandle: RedwoodCanopyHandle | null = null;
  let redwoodCanopyActive = false;
  let lastRedwoodCanopyTargets: RedwoodCanopyTargets | null = null;
  let prevCanopyDensity = 0;
  let lastRedwoodDripMs = Number.NEGATIVE_INFINITY;
  let obsidianSteppeHandle: ObsidianSteppeHandle | null = null;
  let obsidianSteppeActive = false;
  let lastObsidianSteppeTargets: ObsidianSteppeTargets | null = null;
  let prevSteppePresence = 0;
  let lastObsidianShardMs = Number.NEGATIVE_INFINITY;
  let coralLagoonHandle: CoralLagoonHandle | null = null;
  let coralLagoonActive = false;
  let lastCoralLagoonTargets: CoralLagoonTargets | null = null;
  let prevLagoonPresence = 0;
  let lastCoralShrimpMs = Number.NEGATIVE_INFINITY;
  let listenerVelS = 0;
  let listenerVelU = 0;
  let listenerVelH = 0;
  let lastPos: RingPos | null = (() => {
    const live = app.readLiveView?.();
    return live?.pos ?? app.readCurrentView?.()?.pos ?? null;
  })();
  let prevViewPos: RingPos | null = null;
  let prevViewYawRad: number | null = null;
  let prevViewTimeMs: number | null = null;

  let lastTimeS = (() => {
    const cur = app.readCurrentView?.();
    return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
  })();
  let hasSimTime = false;
  let repairedMask = 0;
  let listenerYawRad = (() => {
    const live = app.readLiveView?.();
    return live && Number.isFinite(live.look[0]) ? live.look[0] : 0;
  })();

  let momentTracker = createEarnedMomentTracker();
  let eclipseTracker = createEclipseTracker();

  let lightMod: LightModuleLike | null = opts.lightMod ?? null;
  let lightScratch: LightSample | null = lightMod ? lightMod.createLightSample() : null;
  let worldgenMod: WorldgenHeightLike | null = opts.worldgenMod ?? null;
  let cachedSpec: RingSpec | undefined;
  let cachedWorldCtx: RingContext | null = null;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const engineLoaders: AudioDirectorEngineLoaders = opts.engineLoaders
    ? { ...DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS, ...opts.engineLoaders }
    : DEFAULT_AUDIO_DIRECTOR_ENGINE_LOADERS;
  const loadingEngines = new Set<keyof AudioDirectorEngineLoaders>();
  const failedEngines = new Set<keyof AudioDirectorEngineLoaders>();

  const launchEngine = <K extends keyof AudioDirectorEngineLoaders>(
    key: K,
    customFactory: Awaited<ReturnType<AudioDirectorEngineLoaders[K]>> | null | undefined,
    isAlreadyStarted: () => boolean,
    shouldActivate: (() => boolean) | null,
    mount: (
      ctx: BaseAudioContext,
      factory: Awaited<ReturnType<AudioDirectorEngineLoaders[K]>>,
      isCustom: boolean,
    ) => void,
  ): void => {
    if (disposed || isAlreadyStarted() || customFactory === null) return;
    const ctx = director.context;
    if (!ctx) return;
    if (typeof customFactory === 'function') {
      mount(ctx, customFactory, true);
      return;
    }
    if (!hasAudioWorkletSupport(ctx)) return;
    if (loadingEngines.has(key) || failedEngines.has(key)) return;
    if (shouldActivate && !shouldActivate()) return;
    loadingEngines.add(key);
    const load = engineLoaders[key] as () => Promise<
      Awaited<ReturnType<AudioDirectorEngineLoaders[K]>>
    >;
    let pending: Promise<Awaited<ReturnType<AudioDirectorEngineLoaders[K]>>>;
    try {
      pending = Promise.resolve(load());
    } catch {
      loadingEngines.delete(key);
      failedEngines.add(key);
      return;
    }
    void pending
      .then((factory) => {
        loadingEngines.delete(key);
        if (disposed || isAlreadyStarted() || director.context !== ctx) return;
        mount(ctx, factory, false);
      })
      .catch(() => {
        loadingEngines.delete(key);
        failedEngines.add(key);
      });
  };

  const handleMusicCaption = (ev: MusicCaptionEvent): void => {
    if (disposed) return;
    director.emitCue({
      id: `music-${ev.kind}`,
      kind: 'chime',
      caption: ev.label,
      intensity: 0.72,
      ttlMs: 3_500,
    });
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (disposed) return;
      syncA11yToDirector(director, prefs);
      syncMusicMix(prefs);
      emitStatus();
    },
    { doc, storage: opts.storage },
  );

  const initialA11y = a11ySub.get();
  syncA11yToDirector(director, initialA11y);

  let broadcastingMute = false;
  const muteSub = subscribeAudioMutePreference(
    (muted) => {
      if (disposed || broadcastingMute) return;
      applyMutedState(muted, false);
    },
    { doc, storage: opts.storage },
  );
  if (muteSub.get() && !director.getMixState().muted) {
    director.setMuted(true);
  }

  const music: AmbientMusicController = opts.createMusic
    ? opts.createMusic(director.context, handleMusicCaption, app.spec)
    : createAmbientMusicController(director.context, {
        ring: ringSpecToMusicSeed(app.spec),
        params: {
          gain: director.getMixState().muted
            ? 0
            : AUDIO_DIRECTOR_MUSIC_BASE_GAIN * initialA11y.ambienceGain,
          daylight,
          eclipse,
          windIntensity,
          enclosure,
          duck: stormDuck,
          mono: initialA11y.monoAudio,
        },
        onCaption: handleMusicCaption,
        nowMs,
      });

  const syncHabitatParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed || !habitatHandle) return;
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_HABITAT_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    const biomeMix = deriveHabitatBiomeMix(lastGroundH, lastAglM, app.spec?.oceanFraction);
    const airDensity =
      typeof app.spec?.atmosphere?.density === 'number' &&
      Number.isFinite(app.spec.atmosphere.density)
        ? app.spec.atmosphere.density
        : 1;
    const patch: Partial<HabitatAcousticsParams> = {
      gain: effectiveGain,
      biome: biomeMix.biome,
      forestCanopy: biomeMix.forestCanopy,
      meadowOpenness: biomeMix.meadowOpenness,
      coastProximity: biomeMix.coastProximity,
      aglM: lastAglM,
      heightM: lastHeightM,
      daylight,
      stormIntensity,
      airDensity,
      reducedMotion,
      mono: mix.mono,
    };
    try {
      habitatHandle.setParams(patch);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureHabitatStarted = (): void => {
    launchEngine(
      'habitat',
      opts.startHabitat,
      () => habitatHandle !== null,
      null,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const prefs = a11ySub.get();
        const mix = director.getMixState();
        const biomeMix = deriveHabitatBiomeMix(lastGroundH, lastAglM, app.spec?.oceanFraction);
        const airDensity =
          typeof app.spec?.atmosphere?.density === 'number' &&
          Number.isFinite(app.spec.atmosphere.density)
            ? app.spec.atmosphere.density
            : 1;
        try {
          const created = factory(ctx, dest, {
            ring: ringSpecToHabitatRing(app.spec),
            initialParams: {
              gain: mix.muted
                ? 0
                : AUDIO_DIRECTOR_HABITAT_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience,
              biome: biomeMix.biome,
              forestCanopy: biomeMix.forestCanopy,
              meadowOpenness: biomeMix.meadowOpenness,
              coastProximity: biomeMix.coastProximity,
              aglM: lastAglM,
              heightM: lastHeightM,
              daylight,
              stormIntensity,
              airDensity,
              reducedMotion,
              mono: mix.mono,
            },
          });
          habitatHandle = created;
          habitatProfile = created.profile;
          habitatActive = true;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (habitatHandle === created) {
                habitatActive = true;
                syncHabitatParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load (incognito/headless/CSP).
              if (!isCustom) failedEngines.add('habitat');
              if (habitatHandle === created) {
                habitatHandle = null;
                habitatActive = false;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('habitat');
          habitatHandle = null;
          habitatActive = false;
        }
      },
    );
  };

  const syncTraversalParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed || !traversalHandle) return;
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN * prefs.effectsGain * mix.duckFactors.footsteps;
    const airDensity =
      typeof app.spec?.atmosphere?.density === 'number' &&
      Number.isFinite(app.spec.atmosphere.density)
        ? app.spec.atmosphere.density
        : 1;
    const totalSpeedMps =
      traversalMode === 'fly' || traversalMode === 'glider' || !traversalGrounded
        ? Math.hypot(traversalSpeedMps, traversalVerticalMps)
        : traversalSpeedMps;
    const patch: Partial<TraversalAudioParams> = {
      airDensity,
      mode: traversalMode,
      surface: traversalSurface,
      grounded: traversalGrounded,
      speedMps: totalSpeedMps,
      verticalSpeedMps: traversalVerticalMps,
      bankRad: traversalBankRad,
      gain: effectiveGain,
      reducedMotion,
      mono: mix.mono,
    };
    try {
      traversalHandle.setParams(patch);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureTraversalStarted = (): void => {
    launchEngine(
      'traversal',
      opts.startTraversal,
      () => traversalHandle !== null,
      null,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('footsteps') ?? director.masterOutput ?? null;
        const prefs = a11ySub.get();
        const mix = director.getMixState();
        const airDensity =
          typeof app.spec?.atmosphere?.density === 'number' &&
          Number.isFinite(app.spec.atmosphere.density)
            ? app.spec.atmosphere.density
            : 1;
        try {
          const created = factory(ctx, dest, {
            initialParams: {
              airDensity,
              mode: traversalMode,
              surface: traversalSurface,
              grounded: traversalGrounded,
              speedMps: traversalSpeedMps,
              verticalSpeedMps: traversalVerticalMps,
              bankRad: traversalBankRad,
              gain: mix.muted
                ? 0
                : AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN *
                  prefs.effectsGain *
                  mix.duckFactors.footsteps,
              reducedMotion,
              mono: mix.mono,
            },
          });
          traversalHandle = created;
          traversalActive = true;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (traversalHandle === created) {
                traversalActive = true;
                syncTraversalParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('traversal');
              if (traversalHandle === created) {
                traversalHandle = null;
                traversalActive = false;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('traversal');
          traversalHandle = null;
          traversalActive = false;
        }
      },
    );
  };

  const getSpecAirDensity = (): number => {
    const raw = app.spec?.atmosphere?.density;
    return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(4, raw)) : 1;
  };

  const shouldActivateStorm = (): boolean => {
    const specDensity = getSpecAirDensity();
    const effectiveAirDensity = specDensity <= 0.01 ? 0 : stormAirDensity;
    return (
      effectiveAirDensity > 0.01 &&
      (stormPrecipIntensity > 0 ||
        stormIntensity > 0.01 ||
        stormWindMps > 0.5 ||
        stormCellDistM < 20_000)
    );
  };

  const syncStormParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!stormHandle) {
      if (unlocked) ensureStormStarted();
      return;
    }
    const mix = director.getMixState();
    const specDensity = getSpecAirDensity();
    const effectiveAirDensity = specDensity <= 0.01 ? 0 : stormAirDensity;
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_STORM_BASE_GAIN * prefs.effectsGain * mix.duckFactors.weather;
    const patch: Partial<WeatherAudioParams> = {
      precipitation: stormPrecipitation,
      intensity: effectiveAirDensity <= 0.01 ? 0 : stormPrecipIntensity,
      windSpeedMps: stormWindMps,
      airDensity: effectiveAirDensity,
      shelter: enclosure,
      gain: effectiveGain,
      reducedMotion,
      mono: mix.mono,
    };
    try {
      stormHandle.setParams(patch);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureStormStarted = (force = false): void => {
    launchEngine(
      'storm',
      opts.startStorm,
      () => stormHandle !== null,
      force ? null : shouldActivateStorm,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('weather') ?? director.masterOutput ?? null;
        const prefs = a11ySub.get();
        const mix = director.getMixState();
        const specDensity = getSpecAirDensity();
        const effectiveAirDensity = specDensity <= 0.01 ? 0 : stormAirDensity;
        try {
          const created = factory(ctx, dest, {
            initialParams: {
              precipitation: stormPrecipitation,
              intensity: effectiveAirDensity <= 0.01 ? 0 : stormPrecipIntensity,
              windSpeedMps: stormWindMps,
              airDensity: effectiveAirDensity,
              shelter: enclosure,
              gain: mix.muted
                ? 0
                : AUDIO_DIRECTOR_STORM_BASE_GAIN * prefs.effectsGain * mix.duckFactors.weather,
              reducedMotion,
              mono: mix.mono,
            },
          });
          stormHandle = created;
          stormActive = true;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (stormHandle === created) {
                stormActive = true;
                syncStormParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('storm');
              if (stormHandle === created) {
                stormHandle = null;
                stormActive = false;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('storm');
          stormHandle = null;
          stormActive = false;
        }
      },
    );
  };

  const computeCurrentBiomeSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): BiomeAmbienceSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_BIOME_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.soundscape;
    const effectiveWindMps =
      stormWindMps > 0 ? stormWindMps : windIntensity * WIND_INTENSITY_FULL_MPS;
    return buildBiomeAmbienceSample({
      spec: app.spec,
      pos: lastPos,
      altitudeM: lastHeightM,
      groundH: lastGroundH,
      windSpeedMps: effectiveWindMps,
      daylight,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const syncBiomeParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed || !biomeHandle) return;
    const sample = computeCurrentBiomeSample(prefs);
    try {
      lastBiomeTargets = biomeHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureBiomeStarted = (): void => {
    launchEngine(
      'biome',
      opts.startBiome,
      () => biomeHandle !== null,
      null,
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('soundscape') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentBiomeSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          biomeHandle = created;
          biomeActive = true;
          lastBiomeTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (biomeHandle === created) {
                biomeActive = true;
                syncBiomeParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('biome');
              if (biomeHandle === created) {
                biomeHandle = null;
                biomeActive = false;
                lastBiomeTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('biome');
          biomeHandle = null;
          biomeActive = false;
          lastBiomeTargets = null;
        }
      },
    );
  };

  const computeCurrentBeaconParams = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): BeaconChimeParams => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_BEACON_BASE_GAIN * prefs.uiGain * mix.duckFactors.ui;
    const candidates =
      typeof opts.resolveBeaconCandidates === 'function'
        ? opts.resolveBeaconCandidates(app.spec, lastPos)
        : undefined;
    return buildBeaconChimeParams({
      spec: app.spec,
      pos: lastPos,
      listenerYawRad,
      velS: listenerVelS,
      velU: listenerVelU,
      velH: listenerVelH,
      gain: effectiveGain,
      baseRootHz: music.profile.rootHz,
      reducedMotion,
      monoAudio: mix.mono,
      candidates,
    });
  };

  const syncBeaconParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    const params = computeCurrentBeaconParams(prefs);
    lastBeaconParams = params;
    if (!beaconsHandle) {
      if (unlocked && params.airDensity > 0 && params.sources.length > 0) {
        ensureBeaconsStarted();
      }
      return;
    }
    try {
      beaconsHandle.setParams(params);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureBeaconsStarted = (): void => {
    launchEngine(
      'beacons',
      opts.startBeacons,
      () => beaconsHandle !== null,
      () => {
        const params = computeCurrentBeaconParams();
        lastBeaconParams = params;
        return params.airDensity > 0 && params.sources.length > 0;
      },
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ui') ?? director.masterOutput ?? null;
        const initialParams = computeCurrentBeaconParams();
        lastBeaconParams = initialParams;
        try {
          const created = factory(ctx, dest, { initialParams });
          beaconsHandle = created;
          beaconsActive = true;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (beaconsHandle === created) {
                beaconsActive = true;
                syncBeaconParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('beacons');
              if (beaconsHandle === created) {
                beaconsHandle = null;
                beaconsActive = false;
                lastBeaconParams = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('beacons');
          beaconsHandle = null;
          beaconsActive = false;
          lastBeaconParams = null;
        }
      },
    );
  };

  const computeCurrentWaterSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): WaterAcousticsSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_WATER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildWaterAcousticsSample({
      spec: app.spec,
      pos: lastPos,
      altitudeM: lastHeightM,
      groundH: lastGroundH,
      windIntensity,
      stormIntensity,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isWaterSampleActive = (sample: WaterAcousticsSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    (sample.submerged || sample.shoreProximity > 0 || sample.cascadeProximity > 0);

  const syncWaterParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!waterHandle) {
      if (unlocked) ensureWaterStarted();
      return;
    }
    const sample = computeCurrentWaterSample(prefs);
    try {
      lastWaterTargets = waterHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureWaterStarted = (): void => {
    launchEngine(
      'water',
      opts.startWater,
      () => waterHandle !== null,
      () => isWaterSampleActive(computeCurrentWaterSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentWaterSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          waterHandle = created;
          waterActive = true;
          lastWaterTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (waterHandle === created) {
                waterActive = true;
                syncWaterParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('water');
              if (waterHandle === created) {
                waterHandle = null;
                waterActive = false;
                lastWaterTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('water');
          waterHandle = null;
          waterActive = false;
          lastWaterTargets = null;
        }
      },
    );
  };

  const computeCurrentCylinderSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): CylinderResonanceSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_CYLINDER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildCylinderResonanceSample({
      spec: app.spec,
      pos: lastPos,
      altitudeM: lastHeightM,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isCylinderSampleActive = (sample: CylinderResonanceSample): boolean =>
    sample.ends === 'caps' && sample.airDensity > 0 && !sample.wrecked;

  const syncCylinderParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!cylinderHandle) {
      if (unlocked) ensureCylinderStarted();
      return;
    }
    const sample = computeCurrentCylinderSample(prefs);
    try {
      lastCylinderTargets = cylinderHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureCylinderStarted = (): void => {
    launchEngine(
      'cylinder',
      opts.startCylinder,
      () => cylinderHandle !== null,
      () => isCylinderSampleActive(computeCurrentCylinderSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentCylinderSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          cylinderHandle = created;
          cylinderActive = true;
          lastCylinderTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (cylinderHandle === created) {
                cylinderActive = true;
                syncCylinderParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('cylinder');
              if (cylinderHandle === created) {
                cylinderHandle = null;
                cylinderActive = false;
                lastCylinderTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('cylinder');
          cylinderHandle = null;
          cylinderActive = false;
          lastCylinderTargets = null;
        }
      },
    );
  };

  const computeCurrentVolcanicSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): VolcanicGeothermalSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildVolcanicGeothermalSample({
      spec: app.spec,
      pos: lastPos,
      altitudeM: lastHeightM,
      groundH: lastGroundH,
      windIntensity,
      stormIntensity,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isVolcanicSampleActive = (sample: VolcanicGeothermalSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.ventProximity > 0 || sample.springProximity > 0 || sample.calderaActivity > 0);

  const syncVolcanicParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!volcanicHandle) {
      if (unlocked) ensureVolcanicStarted();
      return;
    }
    const sample = computeCurrentVolcanicSample(prefs);
    try {
      lastVolcanicTargets = volcanicHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureVolcanicStarted = (): void => {
    launchEngine(
      'volcanic',
      opts.startVolcanic,
      () => volcanicHandle !== null,
      () => isVolcanicSampleActive(computeCurrentVolcanicSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentVolcanicSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          volcanicHandle = created;
          volcanicActive = true;
          lastVolcanicTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (volcanicHandle === created) {
                volcanicActive = true;
                syncVolcanicParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('volcanic');
              if (volcanicHandle === created) {
                volcanicHandle = null;
                volcanicActive = false;
                lastVolcanicTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('volcanic');
          volcanicHandle = null;
          volcanicActive = false;
          lastVolcanicTargets = null;
        }
      },
    );
  };

  const computeCurrentGlacierSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): AlpineGlacierSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_GLACIER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    const effectiveWindMps =
      stormWindMps > 0 ? stormWindMps : windIntensity * WIND_INTENSITY_FULL_MPS;
    return buildAlpineGlacierSample({
      spec: app.spec,
      pos: lastPos,
      altitudeM: lastHeightM,
      groundH: lastGroundH,
      windSpeedMps: effectiveWindMps,
      daylight,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isGlacierSampleActive = (sample: AlpineGlacierSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.iceCoverage > 0 || sample.calvingProximity > 0);

  const syncGlacierParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!glacierHandle) {
      if (unlocked) ensureGlacierStarted();
      return;
    }
    const sample = computeCurrentGlacierSample(prefs);
    try {
      lastGlacierTargets = glacierHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureGlacierStarted = (): void => {
    launchEngine(
      'glacier',
      opts.startGlacier,
      () => glacierHandle !== null,
      () => isGlacierSampleActive(computeCurrentGlacierSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentGlacierSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          glacierHandle = created;
          glacierActive = true;
          lastGlacierTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (glacierHandle === created) {
                glacierActive = true;
                syncGlacierParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('glacier');
              if (glacierHandle === created) {
                glacierHandle = null;
                glacierActive = false;
                lastGlacierTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('glacier');
          glacierHandle = null;
          glacierActive = false;
          lastGlacierTargets = null;
        }
      },
    );
  };

  const computeCurrentDesertSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): DesertCanyonSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_DESERT_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    const effectiveWindMps =
      stormWindMps > 0 ? stormWindMps : windIntensity * WIND_INTENSITY_FULL_MPS;
    return buildDesertCanyonSample({
      spec: app.spec,
      pos: lastPos,
      altitudeM: lastHeightM,
      groundH: lastGroundH,
      windSpeedMps: effectiveWindMps,
      daylight,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isDesertSampleActive = (sample: DesertCanyonSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.duneProximity > 0 || sample.slotEnclosure > 0);

  const syncDesertParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!desertHandle) {
      if (unlocked) ensureDesertStarted();
      return;
    }
    const sample = computeCurrentDesertSample(prefs);
    try {
      lastDesertTargets = desertHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureDesertStarted = (): void => {
    launchEngine(
      'desert',
      opts.startDesert,
      () => desertHandle !== null,
      () => isDesertSampleActive(computeCurrentDesertSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentDesertSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          desertHandle = created;
          desertActive = true;
          lastDesertTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (desertHandle === created) {
                desertActive = true;
                syncDesertParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('desert');
              if (desertHandle === created) {
                desertHandle = null;
                desertActive = false;
                lastDesertTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('desert');
          desertHandle = null;
          desertActive = false;
          lastDesertTargets = null;
        }
      },
    );
  };

  const computeCurrentShelterSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): ShelterHearthSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_SHELTER_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildShelterHearthSample({
      spec: app.spec,
      pos: lastPos,
      altitudeM: lastHeightM,
      enclosure: shelterEnclosure,
      hearthLit: shelterHearthLit,
      hearthWarmth: shelterHearthWarmth,
      material: shelterMaterial,
      beaconLit: shelterBeaconLit,
      pressurized: shelterPressurized,
      exteriorWindMps: Math.max(stormWindMps, windIntensity * WIND_INTENSITY_FULL_MPS),
      exteriorRain: stormPrecipIntensity,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isShelterSampleActive = (sample: ShelterHearthSample): boolean =>
    !sample.wrecked &&
    !sample.inOptionBWindow &&
    !sample.submerged &&
    (sample.enclosure > 0 || sample.hearthLit || sample.hearthWarmth > 0 || sample.beaconLit) &&
    (sample.airDensity > 0 || sample.pressurized);

  const syncShelterParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!shelterHandle) {
      if (unlocked) ensureShelterStarted();
      return;
    }
    const sample = computeCurrentShelterSample(prefs);
    try {
      lastShelterTargets = shelterHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureShelterStarted = (): void => {
    launchEngine(
      'shelter',
      opts.startShelter,
      () => shelterHandle !== null,
      () => isShelterSampleActive(computeCurrentShelterSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentShelterSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          shelterHandle = created;
          shelterActive = true;
          lastShelterTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (shelterHandle === created) {
                shelterActive = true;
                syncShelterParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('shelter');
              if (shelterHandle === created) {
                shelterHandle = null;
                shelterActive = false;
                lastShelterTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('shelter');
          shelterHandle = null;
          shelterActive = false;
          lastShelterTargets = null;
        }
      },
    );
  };

  const computeCurrentBuildersGateSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): BuildersGateSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildBuildersGateSample({
      spec: app.spec,
      altitudeM: lastHeightM,
      phase: buildersGatePhase,
      craftMounted,
      craftRegime,
      craftSpeedMps,
      craftAirDensity,
      rcsAuthority: craftRcsAuthority,
      orbitalHandoffReady: craftOrbitalHandoffReady,
      cabinPressurized: buildersGateCabinPressurized,
      gateProximity: buildersGateProximity,
      gatePan: buildersGatePan,
      railCharge: buildersGateRailCharge,
      orbitalHush: buildersGateOrbitalHush,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isBuildersGateSampleActive = (sample: BuildersGateSample): boolean =>
    sample.phase !== 'on-ring' ||
    sample.gateProximity > 0 ||
    sample.railCharge > 0 ||
    sample.orbitalHush > 0 ||
    craftMounted;

  const syncBuildersGateParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!buildersGateHandle) {
      if (unlocked) ensureBuildersGateStarted();
      return;
    }
    const sample = computeCurrentBuildersGateSample(prefs);
    try {
      lastBuildersGateTargets = buildersGateHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureBuildersGateStarted = (): void => {
    launchEngine(
      'buildersGate',
      opts.startBuildersGate,
      () => buildersGateHandle !== null,
      () => isBuildersGateSampleActive(computeCurrentBuildersGateSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentBuildersGateSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          buildersGateHandle = created;
          buildersGateActive = true;
          lastBuildersGateTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (buildersGateHandle === created) {
                buildersGateActive = true;
                syncBuildersGateParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('buildersGate');
              if (buildersGateHandle === created) {
                buildersGateHandle = null;
                buildersGateActive = false;
                lastBuildersGateTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('buildersGate');
          buildersGateHandle = null;
          buildersGateActive = false;
          lastBuildersGateTargets = null;
        }
      },
    );
  };

  const computeCurrentMaglevSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): TransitMaglevSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_MAGLEV_BASE_GAIN * prefs.effectsGain * mix.duckFactors.craft;
    return buildTransitMaglevSample({
      spec: app.spec,
      lineMode: maglevLineMode,
      speedMps: maglevSpeedMps,
      braking: maglevBraking,
      cabinPressurized: maglevCabinPressurized,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isMaglevSampleActive = (sample: TransitMaglevSample): boolean =>
    sample.speedMps > 0 || sample.braking > 0;

  const syncMaglevParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!maglevHandle) {
      if (unlocked) ensureMaglevStarted();
      return;
    }
    const sample = computeCurrentMaglevSample(prefs);
    try {
      lastMaglevTargets = maglevHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureMaglevStarted = (): void => {
    launchEngine(
      'maglev',
      opts.startMaglev,
      () => maglevHandle !== null,
      () => isMaglevSampleActive(computeCurrentMaglevSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('craft') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentMaglevSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          maglevHandle = created;
          maglevActive = true;
          lastMaglevTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (maglevHandle === created) {
                maglevActive = true;
                syncMaglevParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('maglev');
              if (maglevHandle === created) {
                maglevHandle = null;
                maglevActive = false;
                lastMaglevTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('maglev');
          maglevHandle = null;
          maglevActive = false;
          lastMaglevTargets = null;
        }
      },
    );
  };

  const computeCurrentSoaringWindSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): SoaringWindSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN * prefs.effectsGain * mix.duckFactors.craft;
    const airborne = craftMounted || (!traversalGrounded && traversalMode !== 'walk');
    const airspeedMps = craftMounted ? craftSpeedMps : airborne ? traversalSpeedMps : 0;
    const bankRad = soaringBankOverride !== null ? soaringBankOverride : traversalBankRad;
    return buildSoaringWindSample({
      spec: app.spec,
      airborne,
      airspeedMps,
      altitudeM: lastHeightM,
      craftAirDensity,
      verticalSpeedMps: traversalVerticalMps,
      daylight,
      stormIntensity,
      explicitThermalLift: soaringThermalOverride,
      explicitCloudMoisture: soaringCloudOverride,
      bankRad,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isSoaringWindSampleActive = (sample: SoaringWindSample): boolean =>
    sample.airDensity > 0 &&
    (sample.airspeedMps > 0 || sample.thermalLift > 0 || sample.cloudMoisture > 0);

  const syncSoaringWindParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!soaringWindHandle) {
      if (unlocked) ensureSoaringWindStarted();
      return;
    }
    const sample = computeCurrentSoaringWindSample(prefs);
    try {
      lastSoaringWindTargets = soaringWindHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureSoaringWindStarted = (): void => {
    launchEngine(
      'soaringWind',
      opts.startSoaringWind,
      () => soaringWindHandle !== null,
      () => isSoaringWindSampleActive(computeCurrentSoaringWindSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('craft') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentSoaringWindSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          soaringWindHandle = created;
          soaringWindActive = true;
          lastSoaringWindTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (soaringWindHandle === created) {
                soaringWindActive = true;
                syncSoaringWindParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('soaringWind');
              if (soaringWindHandle === created) {
                soaringWindHandle = null;
                soaringWindActive = false;
                lastSoaringWindTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('soaringWind');
          soaringWindHandle = null;
          soaringWindActive = false;
          lastSoaringWindTargets = null;
        }
      },
    );
  };

  const computeCurrentExcavationSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): ExcavationBedSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN * prefs.effectsGain * mix.duckFactors.footsteps;
    return buildExcavationBedSample({
      spec: app.spec,
      stratum: excavationStratum,
      digIntensity: excavationDigIntensity,
      depthM: excavationDepthM,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isExcavationSampleActive = (sample: ExcavationBedSample): boolean =>
    sample.digIntensity > 0;

  const syncExcavationParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!excavationHandle) {
      if (unlocked) ensureExcavationStarted();
      return;
    }
    const sample = computeCurrentExcavationSample(prefs);
    try {
      lastExcavationTargets = excavationHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureExcavationStarted = (force = false): void => {
    launchEngine(
      'excavation',
      opts.startExcavation,
      () => excavationHandle !== null,
      force ? null : () => isExcavationSampleActive(computeCurrentExcavationSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('footsteps') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentExcavationSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          excavationHandle = created;
          excavationActive = true;
          lastExcavationTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (excavationHandle === created) {
                excavationActive = true;
                syncExcavationParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('excavation');
              if (excavationHandle === created) {
                excavationHandle = null;
                excavationActive = false;
                lastExcavationTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('excavation');
          excavationHandle = null;
          excavationActive = false;
          lastExcavationTargets = null;
        }
      },
    );
  };

  const computeCurrentCaveDripSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): CaveDripSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildCaveDripSample({
      spec: app.spec,
      pos: lastPos,
      enclosure: caveEnclosure,
      depthM: caveDepthM,
      wetness: caveWetness,
      flooded: caveFlooded,
      caveTheme: caveThemeOverride,
      caveKind: caveKindOverride,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isCaveDripSampleActive = (sample: CaveDripSample): boolean =>
    sample.enclosure > 0 && sample.airDensity > 0 && !sample.inOptionBWindow;

  const syncCaveDripParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!caveDripHandle) {
      if (unlocked) ensureCaveDripStarted();
      return;
    }
    const sample = computeCurrentCaveDripSample(prefs);
    try {
      lastCaveDripTargets = caveDripHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
  };

  const ensureCaveDripStarted = (): void => {
    launchEngine(
      'caveDrip',
      opts.startCaveDrip,
      () => caveDripHandle !== null,
      () => isCaveDripSampleActive(computeCurrentCaveDripSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentCaveDripSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          caveDripHandle = created;
          caveDripActive = true;
          lastCaveDripTargets = created.targets;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (caveDripHandle === created) {
                caveDripActive = true;
                syncCaveDripParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('caveDrip');
              if (caveDripHandle === created) {
                caveDripHandle = null;
                caveDripActive = false;
                lastCaveDripTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('caveDrip');
          caveDripHandle = null;
          caveDripActive = false;
          lastCaveDripTargets = null;
        }
      },
    );
  };

  const computeCurrentAuroraChoirSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): AuroraChoirSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildAuroraChoirSample({
      spec: app.spec,
      pos: lastPos,
      daylight,
      eclipse,
      altitudeM: lastHeightM,
      caveEnclosure,
      buildersGateProximity: Math.max(buildersGateProximity, auroraGateApproach01),
      buildersGatePhase,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isAuroraChoirSampleActive = (sample: AuroraChoirSample): boolean =>
    sample.airDensity > 0 &&
    !sample.wrecked &&
    (sample.auroraIntensity > 0 || sample.eclipseDepth > 0);

  const syncAuroraChoirParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!auroraChoirHandle) {
      if (unlocked) ensureAuroraChoirStarted();
      return;
    }
    const sample = computeCurrentAuroraChoirSample(prefs);
    const strength = Math.max(sample.auroraIntensity, sample.eclipseDepth);
    const prev = prevAuroraStrength;
    prevAuroraStrength = strength;
    try {
      lastAuroraChoirTargets = auroraChoirHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.45 &&
      strength >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(lastAuroraGlintMs) && now < lastAuroraGlintMs) {
        lastAuroraGlintMs = now - AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS;
      }
      if (now - lastAuroraGlintMs >= AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS) {
        lastAuroraGlintMs = now;
        try {
          auroraChoirHandle.triggerCoronaGlint(reducedMotion ? 0.45 : 0.78, 0, 1);
        } catch {
          // Isolate glint port errors.
        }
      }
    }
  };

  const ensureAuroraChoirStarted = (): void => {
    launchEngine(
      'auroraChoir',
      opts.startAuroraChoir,
      () => auroraChoirHandle !== null,
      () => isAuroraChoirSampleActive(computeCurrentAuroraChoirSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentAuroraChoirSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          auroraChoirHandle = created;
          auroraChoirActive = true;
          lastAuroraChoirTargets = created.targets;
          prevAuroraStrength = Math.max(initialSample.auroraIntensity, initialSample.eclipseDepth);
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (auroraChoirHandle === created) {
                auroraChoirActive = true;
                syncAuroraChoirParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('auroraChoir');
              if (auroraChoirHandle === created) {
                auroraChoirHandle = null;
                auroraChoirActive = false;
                lastAuroraChoirTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('auroraChoir');
          auroraChoirHandle = null;
          auroraChoirActive = false;
          lastAuroraChoirTargets = null;
        }
      },
    );
  };

  const computeCurrentTidalEstuarySample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): TidalEstuarySample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildTidalEstuarySample({
      spec: app.spec,
      pos: lastPos,
      groundH: lastGroundH,
      aglM: lastAglM,
      heightM: lastHeightM,
      daylight,
      windSpeedMps: stormWindMps,
      stormIntensity,
      caveEnclosure,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isTidalEstuarySampleActive = (sample: TidalEstuarySample): boolean =>
    sample.wetlandPresence > 0 &&
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow;

  const syncTidalEstuaryParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!tidalEstuaryHandle) {
      if (unlocked) ensureTidalEstuaryStarted();
      return;
    }
    const sample = computeCurrentTidalEstuarySample(prefs);
    const prev = prevWetlandPresence;
    prevWetlandPresence = sample.wetlandPresence;
    try {
      lastTidalEstuaryTargets = tidalEstuaryHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.wetlandPresence >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(lastTidalBubbleMs) && now < lastTidalBubbleMs) {
        lastTidalBubbleMs = now - AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS;
      }
      if (now - lastTidalBubbleMs >= AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS) {
        lastTidalBubbleMs = now;
        try {
          tidalEstuaryHandle.triggerMudBubble(reducedMotion ? 0.45 : 0.75, 0, 1);
        } catch {
          // Isolate mud-bubble port errors.
        }
      }
    }
  };

  const ensureTidalEstuaryStarted = (): void => {
    launchEngine(
      'tidalEstuary',
      opts.startTidalEstuary,
      () => tidalEstuaryHandle !== null,
      () => isTidalEstuarySampleActive(computeCurrentTidalEstuarySample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentTidalEstuarySample();
        try {
          const created = factory(ctx, dest, { initialSample });
          tidalEstuaryHandle = created;
          tidalEstuaryActive = true;
          lastTidalEstuaryTargets = created.targets;
          prevWetlandPresence = initialSample.wetlandPresence;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (tidalEstuaryHandle === created) {
                tidalEstuaryActive = true;
                syncTidalEstuaryParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('tidalEstuary');
              if (tidalEstuaryHandle === created) {
                tidalEstuaryHandle = null;
                tidalEstuaryActive = false;
                lastTidalEstuaryTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('tidalEstuary');
          tidalEstuaryHandle = null;
          tidalEstuaryActive = false;
          lastTidalEstuaryTargets = null;
        }
      },
    );
  };

  const computeCurrentRedwoodCanopySample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): RedwoodCanopySample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildRedwoodCanopySample({
      spec: app.spec,
      pos: lastPos,
      groundH: lastGroundH,
      aglM: lastAglM,
      heightM: lastHeightM,
      daylight,
      windSpeedMps: stormWindMps,
      stormIntensity,
      caveEnclosure,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isRedwoodCanopySampleActive = (sample: RedwoodCanopySample): boolean =>
    sample.canopyDensity > 0 && sample.airDensity > 0 && !sample.wrecked && !sample.inOptionBWindow;

  const syncRedwoodCanopyParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!redwoodCanopyHandle) {
      if (unlocked) ensureRedwoodCanopyStarted();
      return;
    }
    const sample = computeCurrentRedwoodCanopySample(prefs);
    const prev = prevCanopyDensity;
    prevCanopyDensity = sample.canopyDensity;
    try {
      lastRedwoodCanopyTargets = redwoodCanopyHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.canopyDensity >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(lastRedwoodDripMs) && now < lastRedwoodDripMs) {
        lastRedwoodDripMs = now - AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS;
      }
      if (now - lastRedwoodDripMs >= AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS) {
        lastRedwoodDripMs = now;
        try {
          redwoodCanopyHandle.triggerNeedleDrip(reducedMotion ? 0.45 : 0.72, 0, 1);
        } catch {
          // Isolate drip port errors.
        }
      }
    }
  };

  const ensureRedwoodCanopyStarted = (): void => {
    launchEngine(
      'redwoodCanopy',
      opts.startRedwoodCanopy,
      () => redwoodCanopyHandle !== null,
      () => isRedwoodCanopySampleActive(computeCurrentRedwoodCanopySample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentRedwoodCanopySample();
        try {
          const created = factory(ctx, dest, { initialSample });
          redwoodCanopyHandle = created;
          redwoodCanopyActive = true;
          lastRedwoodCanopyTargets = created.targets;
          prevCanopyDensity = initialSample.canopyDensity;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (redwoodCanopyHandle === created) {
                redwoodCanopyActive = true;
                syncRedwoodCanopyParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('redwoodCanopy');
              if (redwoodCanopyHandle === created) {
                redwoodCanopyHandle = null;
                redwoodCanopyActive = false;
                lastRedwoodCanopyTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('redwoodCanopy');
          redwoodCanopyHandle = null;
          redwoodCanopyActive = false;
          lastRedwoodCanopyTargets = null;
        }
      },
    );
  };

  const computeCurrentObsidianSteppeSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): ObsidianSteppeSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildObsidianSteppeSample({
      spec: app.spec,
      pos: lastPos,
      groundH: lastGroundH,
      aglM: lastAglM,
      heightM: lastHeightM,
      daylight,
      windSpeedMps: stormWindMps,
      stormIntensity,
      caveEnclosure,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isObsidianSteppeSampleActive = (sample: ObsidianSteppeSample): boolean =>
    sample.steppePresence > 0 &&
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow;

  const syncObsidianSteppeParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!obsidianSteppeHandle) {
      if (unlocked) ensureObsidianSteppeStarted();
      return;
    }
    const sample = computeCurrentObsidianSteppeSample(prefs);
    const prev = prevSteppePresence;
    prevSteppePresence = sample.steppePresence;
    try {
      lastObsidianSteppeTargets = obsidianSteppeHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.steppePresence >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(lastObsidianShardMs) && now < lastObsidianShardMs) {
        lastObsidianShardMs = now - AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS;
      }
      if (now - lastObsidianShardMs >= AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS) {
        lastObsidianShardMs = now;
        try {
          obsidianSteppeHandle.triggerShardClink(reducedMotion ? 0.45 : 0.72, 0, 1);
        } catch {
          // Isolate shard-clink port errors.
        }
      }
    }
  };

  const ensureObsidianSteppeStarted = (): void => {
    launchEngine(
      'obsidianSteppe',
      opts.startObsidianSteppe,
      () => obsidianSteppeHandle !== null,
      () => isObsidianSteppeSampleActive(computeCurrentObsidianSteppeSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentObsidianSteppeSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          obsidianSteppeHandle = created;
          obsidianSteppeActive = true;
          lastObsidianSteppeTargets = created.targets;
          prevSteppePresence = initialSample.steppePresence;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (obsidianSteppeHandle === created) {
                obsidianSteppeActive = true;
                syncObsidianSteppeParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('obsidianSteppe');
              if (obsidianSteppeHandle === created) {
                obsidianSteppeHandle = null;
                obsidianSteppeActive = false;
                lastObsidianSteppeTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('obsidianSteppe');
          obsidianSteppeHandle = null;
          obsidianSteppeActive = false;
          lastObsidianSteppeTargets = null;
        }
      },
    );
  };

  const computeCurrentCoralLagoonSample = (
    prefs: AudioA11yPreferences = a11ySub.get(),
  ): CoralLagoonSample => {
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    return buildCoralLagoonSample({
      spec: app.spec,
      pos: lastPos,
      groundH: lastGroundH,
      aglM: lastAglM,
      heightM: lastHeightM,
      daylight,
      windSpeedMps: stormWindMps,
      stormIntensity,
      caveEnclosure,
      gain: effectiveGain,
      reducedMotion,
      monoAudio: mix.mono,
    });
  };

  const isCoralLagoonSampleActive = (sample: CoralLagoonSample): boolean =>
    sample.lagoonPresence > 0 &&
    sample.airDensity > 0 &&
    !sample.wrecked &&
    !sample.inOptionBWindow;

  const syncCoralLagoonParams = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    if (!coralLagoonHandle) {
      if (unlocked) ensureCoralLagoonStarted();
      return;
    }
    const sample = computeCurrentCoralLagoonSample(prefs);
    const prev = prevLagoonPresence;
    prevLagoonPresence = sample.lagoonPresence;
    try {
      lastCoralLagoonTargets = coralLagoonHandle.setSample(sample);
    } catch {
      // Isolate worklet param port errors.
    }
    if (
      prev < 0.35 &&
      sample.lagoonPresence >= 0.55 &&
      !director.getMixState().muted &&
      !sample.wrecked &&
      !sample.inOptionBWindow &&
      sample.airDensity > 0
    ) {
      const now = nowMs();
      if (Number.isFinite(lastCoralShrimpMs) && now < lastCoralShrimpMs) {
        lastCoralShrimpMs = now - AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS;
      }
      if (now - lastCoralShrimpMs >= AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS) {
        lastCoralShrimpMs = now;
        try {
          coralLagoonHandle.triggerShrimpSnap(reducedMotion ? 0.45 : 0.72, 0, 1);
        } catch {
          // Isolate shrimp-snap port errors.
        }
      }
    }
  };

  const ensureCoralLagoonStarted = (): void => {
    launchEngine(
      'coralLagoon',
      opts.startCoralLagoon,
      () => coralLagoonHandle !== null,
      () => isCoralLagoonSampleActive(computeCurrentCoralLagoonSample()),
      (ctx, factory, isCustom) => {
        const dest = director.categoryInput('ambience') ?? director.masterOutput ?? null;
        const initialSample = computeCurrentCoralLagoonSample();
        try {
          const created = factory(ctx, dest, { initialSample });
          coralLagoonHandle = created;
          coralLagoonActive = true;
          lastCoralLagoonTargets = created.targets;
          prevLagoonPresence = initialSample.lagoonPresence;
          void Promise.resolve(created.ready)
            .then(() => {
              if (disposed) {
                safeCall(() => created.stop());
                return;
              }
              if (coralLagoonHandle === created) {
                coralLagoonActive = true;
                syncCoralLagoonParams();
                emitStatus();
              }
            })
            .catch(() => {
              // Graceful fallback when AudioWorklet fails to load.
              if (!isCustom) failedEngines.add('coralLagoon');
              if (coralLagoonHandle === created) {
                coralLagoonHandle = null;
                coralLagoonActive = false;
                lastCoralLagoonTargets = null;
                emitStatus();
              }
              safeCall(() => created.stop());
            });
        } catch {
          if (!isCustom) failedEngines.add('coralLagoon');
          coralLagoonHandle = null;
          coralLagoonActive = false;
          lastCoralLagoonTargets = null;
        }
      },
    );
  };

  const syncMusicMix = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (disposed) return;
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_MUSIC_BASE_GAIN * prefs.ambienceGain * mix.duckFactors.ambience;
    music.setParams({
      gain: effectiveGain,
      mono: mix.mono,
      windIntensity,
      enclosure,
      daylight,
      eclipse,
      duck: stormDuck,
    });
    syncHabitatParams(prefs);
    syncTraversalParams(prefs);
    syncStormParams(prefs);
    syncBiomeParams(prefs);
    syncBeaconParams(prefs);
    syncWaterParams(prefs);
    syncCylinderParams(prefs);
    syncVolcanicParams(prefs);
    syncGlacierParams(prefs);
    syncDesertParams(prefs);
    syncShelterParams(prefs);
    syncBuildersGateParams(prefs);
    syncMaglevParams(prefs);
    syncSoaringWindParams(prefs);
    syncExcavationParams(prefs);
    syncCaveDripParams(prefs);
    syncAuroraChoirParams(prefs);
    syncTidalEstuaryParams(prefs);
    syncRedwoodCanopyParams(prefs);
    syncObsidianSteppeParams(prefs);
    syncCoralLagoonParams(prefs);
  };

  const getStatus = (): AudioDirectorStatus => {
    const mix = director.getMixState();
    return {
      active: !disposed,
      unlocked: unlocked && !disposed,
      muted: mix.muted,
      mono: mix.mono,
      mix,
      musicProfile: music.profile,
      lastBloom,
      windIntensity,
      enclosure,
      daylight,
      eclipse,
      habitat: {
        active: habitatActive && !disposed,
        isEnclosedCylinder: habitatProfile.isEnclosedCylinder,
        rt60S: habitatProfile.rt60S,
        aglM: lastAglM,
        stormIntensity,
        reducedMotion,
      },
      traversal: {
        active: traversalActive && !disposed,
        mode: traversalMode,
        surface: traversalSurface,
        grounded: traversalGrounded,
        speedMps: traversalSpeedMps,
        verticalSpeedMps: traversalVerticalMps,
      },
      storm: {
        active: stormActive && !disposed,
        precipitation: stormPrecipitation,
        intensity: stormAirDensity <= 0.01 ? 0 : stormPrecipIntensity,
        windSpeedMps: stormWindMps,
        stormCellDistM,
        airDensity: getSpecAirDensity() <= 0.01 ? 0 : stormAirDensity,
      },
      biome: formatAudioDirectorBiomeStatus(
        biomeActive && !disposed,
        computeCurrentBiomeSample(),
        lastBiomeTargets,
      ),
      beacons: resolveAudioDirectorBeaconStatus(
        beaconsActive && !disposed,
        lastBeaconParams ?? computeCurrentBeaconParams(),
      ),
      water: formatAudioDirectorWaterStatus(
        waterActive && !disposed,
        computeCurrentWaterSample(),
        lastWaterTargets,
      ),
      cylinder: formatAudioDirectorCylinderStatus(
        cylinderActive && !disposed,
        computeCurrentCylinderSample(),
        lastCylinderTargets,
      ),
      volcanic: formatAudioDirectorVolcanicStatus(
        volcanicActive && !disposed,
        computeCurrentVolcanicSample(),
        lastVolcanicTargets,
      ),
      glacier: formatAudioDirectorGlacierStatus(
        glacierActive && !disposed,
        computeCurrentGlacierSample(),
        lastGlacierTargets,
      ),
      desert: formatAudioDirectorDesertStatus(
        desertActive && !disposed,
        computeCurrentDesertSample(),
        lastDesertTargets,
      ),
      shelter: formatAudioDirectorShelterStatus(
        shelterActive && !disposed,
        computeCurrentShelterSample(),
        lastShelterTargets,
      ),
      buildersGate: formatAudioDirectorBuildersGateStatus(
        buildersGateActive && !disposed,
        computeCurrentBuildersGateSample(),
        lastBuildersGateTargets,
      ),
      maglev: formatAudioDirectorMaglevStatus(
        maglevActive && !disposed,
        computeCurrentMaglevSample(),
        lastMaglevTargets,
      ),
      soaringWind: formatAudioDirectorSoaringWindStatus(
        soaringWindActive && !disposed,
        computeCurrentSoaringWindSample(),
        lastSoaringWindTargets,
      ),
      excavation: formatAudioDirectorExcavationStatus(
        excavationActive && !disposed,
        computeCurrentExcavationSample(),
        lastExcavationTargets,
      ),
      caveDrip: formatAudioDirectorCaveDripStatus(
        caveDripActive && !disposed,
        computeCurrentCaveDripSample(),
        lastCaveDripTargets,
      ),
      auroraChoir: formatAudioDirectorAuroraChoirStatus(
        auroraChoirActive && !disposed,
        computeCurrentAuroraChoirSample(),
        lastAuroraChoirTargets,
      ),
      tidalEstuary: formatAudioDirectorTidalEstuaryStatus(
        tidalEstuaryActive && !disposed,
        computeCurrentTidalEstuarySample(),
        lastTidalEstuaryTargets,
      ),
      redwoodCanopy: formatAudioDirectorRedwoodCanopyStatus(
        redwoodCanopyActive && !disposed,
        computeCurrentRedwoodCanopySample(),
        lastRedwoodCanopyTargets,
      ),
      obsidianSteppe: formatAudioDirectorObsidianSteppeStatus(
        obsidianSteppeActive && !disposed,
        computeCurrentObsidianSteppeSample(),
        lastObsidianSteppeTargets,
      ),
      coralLagoon: formatAudioDirectorCoralLagoonStatus(
        coralLagoonActive && !disposed,
        computeCurrentCoralLagoonSample(),
        lastCoralLagoonTargets,
      ),
    };
  };

  const emitStatus = (): void => {
    if (disposed) return;
    dispatchDocEvent(doc, AUDIO_DIRECTOR_STATUS_EVENT, getStatus());
  };

  // Forward every AcousticCue emitted on the shared bus straight to WCAG 2.2 AA directional captions.
  const offCues = director.cues.subscribe((cue) => {
    if (disposed) return;
    const live = app.readLiveView?.();
    if (live && Number.isFinite(live.look[0])) {
      listenerYawRad = live.look[0];
    }
    const detail = acousticCueToCaptionDetail(cue, listenerYawRad);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, detail);
  });

  const triggerBloom = (kind: MusicBloomKind): boolean => {
    if (disposed) return false;
    const fired = music.triggerBloom(kind);
    if (fired) {
      lastBloom = kind;
      if (kind === 'eclipse' && !auroraChoirHandle && unlocked) {
        ensureAuroraChoirStarted();
      }
      if (kind === 'eclipse' && auroraChoirHandle && !director.getMixState().muted) {
        const curAurora = computeCurrentAuroraChoirSample();
        if (!curAurora.wrecked && curAurora.airDensity > 0) {
          try {
            auroraChoirHandle.triggerEclipseChime(reducedMotion ? 0.45 : 0.82, 0);
          } catch {
            // Isolate eclipse chime port errors.
          }
        }
      }
      if (kind === 'dawn' && tidalEstuaryHandle && !director.getMixState().muted) {
        const curTidal = computeCurrentTidalEstuarySample();
        if (
          !curTidal.wrecked &&
          !curTidal.inOptionBWindow &&
          curTidal.airDensity > 0 &&
          curTidal.wetlandPresence >= 0.25
        ) {
          try {
            tidalEstuaryHandle.triggerMarshCall(reducedMotion ? 0.45 : 0.78, 0, 1);
          } catch {
            // Isolate marsh-call port errors.
          }
        }
      }
      if (kind === 'dawn' && redwoodCanopyHandle && !director.getMixState().muted) {
        const curCanopy = computeCurrentRedwoodCanopySample();
        if (
          !curCanopy.wrecked &&
          !curCanopy.inOptionBWindow &&
          curCanopy.airDensity > 0 &&
          curCanopy.canopyDensity >= 0.25
        ) {
          try {
            redwoodCanopyHandle.triggerCanopyCall(reducedMotion ? 0.45 : 0.75, 0, 1);
          } catch {
            // Isolate canopy-call port errors.
          }
        }
      }
      if (
        (kind === 'arch-rise' || kind === 'overlook') &&
        obsidianSteppeHandle &&
        !director.getMixState().muted
      ) {
        const curSteppe = computeCurrentObsidianSteppeSample();
        if (
          !curSteppe.wrecked &&
          !curSteppe.inOptionBWindow &&
          curSteppe.airDensity > 0 &&
          curSteppe.steppePresence >= 0.25
        ) {
          try {
            obsidianSteppeHandle.triggerColumnResonance(reducedMotion ? 0.45 : 0.74, 0, 1);
          } catch {
            // Isolate column-resonance port errors.
          }
        }
      }
      if (
        (kind === 'arch-rise' || kind === 'overlook' || kind === 'dawn') &&
        coralLagoonHandle &&
        !director.getMixState().muted
      ) {
        const curLagoon = computeCurrentCoralLagoonSample();
        if (
          !curLagoon.wrecked &&
          !curLagoon.inOptionBWindow &&
          curLagoon.airDensity > 0 &&
          curLagoon.lagoonPresence >= 0.25
        ) {
          try {
            coralLagoonHandle.triggerReefBubble(reducedMotion ? 0.45 : 0.74, 0, 1);
          } catch {
            // Isolate reef-bubble port errors.
          }
        }
      }
      emitStatus();
    }
    return fired;
  };

  const runUnlockAttempt = (ev?: Event): Promise<boolean> | boolean => {
    if (disposed) return true;
    const firstUnlock = !unlocked;
    unlocked = true;
    const resumePromise = director.resume();
    const syncImmediately =
      !ev || Boolean(opts.createMusic) || typeof AudioWorkletNode !== 'function';
    const startSubsystems = () => {
      if (disposed) return;
      music.unlock();
      if (!firstUnlock) return;
      if (syncImmediately) {
        ensureHabitatStarted();
        ensureTraversalStarted();
        ensureStormStarted();
        ensureBiomeStarted();
        ensureBeaconsStarted();
        ensureWaterStarted();
        ensureCylinderStarted();
        ensureVolcanicStarted();
        ensureGlacierStarted();
        ensureDesertStarted();
        ensureShelterStarted();
        ensureBuildersGateStarted();
        ensureMaglevStarted();
        ensureSoaringWindStarted();
        ensureExcavationStarted();
        ensureCaveDripStarted();
        ensureAuroraChoirStarted();
        ensureTidalEstuaryStarted();
        ensureRedwoodCanopyStarted();
        ensureObsidianSteppeStarted();
        ensureCoralLagoonStarted();
        syncMusicMix();
        emitStatus();
        return;
      }
      const waves: ReadonlyArray<() => void> = [
        () => {
          ensureHabitatStarted();
          ensureTraversalStarted();
          ensureBiomeStarted();
          ensureBeaconsStarted();
        },
        () => {
          ensureWaterStarted();
          ensureStormStarted();
          ensureShelterStarted();
          ensureSoaringWindStarted();
        },
        () => {
          ensureCylinderStarted();
          ensureVolcanicStarted();
          ensureGlacierStarted();
          ensureDesertStarted();
        },
        () => {
          ensureBuildersGateStarted();
          ensureMaglevStarted();
          ensureExcavationStarted();
          ensureCaveDripStarted();
        },
        () => {
          ensureAuroraChoirStarted();
          ensureTidalEstuaryStarted();
          ensureRedwoodCanopyStarted();
          ensureObsidianSteppeStarted();
          ensureCoralLagoonStarted();
          syncMusicMix();
          emitStatus();
        },
      ];
      for (const runWave of waves) {
        enqueueAudioPostUnlock(runWave, { isDisposed: () => disposed });
      }
    };
    runAudioPostUnlock(ev, startSubsystems, {
      forceSync: Boolean(opts.createMusic),
      isDisposed: () => disposed,
    });
    if (director.context === null) return true;
    return resumePromise;
  };

  const syncAllEngineGains = (): void => {
    syncMusicMix();
    syncHabitatParams();
    syncBiomeParams();
    syncBeaconParams();
    syncWaterParams();
    syncCylinderParams();
    syncVolcanicParams();
    syncGlacierParams();
    syncDesertParams();
    syncShelterParams();
    syncBuildersGateParams();
    syncMaglevParams();
    syncSoaringWindParams();
    syncExcavationParams();
    syncCaveDripParams();
    syncAuroraChoirParams();
    syncTidalEstuaryParams();
    syncRedwoodCanopyParams();
    syncObsidianSteppeParams();
    syncCoralLagoonParams();
  };

  function applyMutedState(muted: boolean, broadcast: boolean): void {
    if (disposed) return;
    const next = Boolean(muted);
    director.setMuted(next);
    syncAllEngineGains();
    director.emitCue({
      id: 'audio-director-mute',
      kind: 'ambient',
      caption: next ? 'Audio muted' : 'Audio unmuted',
      intensity: 0.5,
      ttlMs: 2_200,
    });
    if (broadcast) {
      broadcastingMute = true;
      try {
        publishAudioMutePreference(next, {
          doc,
          storage:
            opts.storage === undefined
              ? undefined
              : (opts.storage as Pick<Storage, 'setItem'> | null),
        });
      } finally {
        broadcastingMute = false;
      }
    }
    emitStatus();
  }

  const setMuted = (muted: boolean): void => {
    applyMutedState(muted, true);
  };

  const toggleMute = (): boolean => {
    const next = !director.getMixState().muted;
    setMuted(next);
    return next;
  };

  const gestureUnlock = unlockAudioContextOnGesture((ev) => runUnlockAttempt(ev), {
    target: win,
    getContext: () => director.context,
    isSettled: () => director.context === null || isAudioContextSettled(director.context),
  });

  const unlock = (): void => {
    gestureUnlock.trigger();
  };

  const removeGestureListeners = (): void => {
    gestureUnlock.dispose();
  };

  const onKeyDown = (ev: Event): void => {
    if (disposed) return;
    const keyEv = ev as KeyboardEvent;
    if (!shouldToggleAudioDirectorMute(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleMute();
  };
  win?.addEventListener?.('keydown', onKeyDown);

  const onWeather = (ev: Event): void => {
    if (disposed || ev === lastHandledWeatherEv) return;
    lastHandledWeatherEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const snap = extractStormWeatherSample(detail, getSpecAirDensity());
    let changed = false;
    const nextWind = windSpeedToIntensity(snap.windSpeedMps);
    if (snap.windSpeedMps > 0 || typeof detail.windSpeedMps === 'number') {
      if (Math.abs(nextWind - windIntensity) >= 0.005) {
        windIntensity = nextWind;
        changed = true;
      }
    }
    if (typeof detail.severity === 'string') {
      const nextDuck =
        detail.severity === 'warning' || detail.severity === 'storm'
          ? 0.35
          : detail.severity === 'watch' || detail.severity === 'gale'
            ? 0.2
            : 0;
      if (nextDuck !== stormDuck) {
        stormDuck = nextDuck;
        changed = true;
      }
    } else if (snap.stormCellDistM < 8_000 && snap.intensity >= 0.35) {
      const nextDuck = snap.stormCellDistM < 4_000 ? 0.35 : 0.2;
      if (nextDuck !== stormDuck) {
        stormDuck = nextDuck;
        changed = true;
      }
    } else if (snap.intensity <= 0.01 && stormDuck !== 0) {
      stormDuck = 0;
      changed = true;
    }
    const nextStorm = weatherDetailToStormIntensity(detail) ?? snap.intensity;
    if (Math.abs(nextStorm - stormIntensity) >= 0.005) {
      stormIntensity = nextStorm;
      changed = true;
    }
    const stormChanged =
      snap.precipitation !== stormPrecipitation ||
      Math.abs(snap.intensity - stormPrecipIntensity) >= 0.005 ||
      Math.abs(snap.windSpeedMps - stormWindMps) >= 0.1 ||
      Math.abs(snap.stormCellDistM - stormCellDistM) >= 50 ||
      Math.abs(snap.airDensity - stormAirDensity) >= 0.005;
    if (stormChanged) {
      stormPrecipitation = snap.precipitation;
      stormPrecipIntensity = snap.intensity;
      stormWindMps = snap.windSpeedMps;
      stormCellDistM = snap.stormCellDistM;
      stormAirDensity = snap.airDensity;
      syncStormParams();
    }
    // Coupled storm cells (< 8 km) trigger periodic distance-delayed rolling thunder when active.
    if (
      stormHandle &&
      !director.getMixState().muted &&
      snap.airDensity > 0.01 &&
      snap.stormCellDistM < 8_000 &&
      snap.intensity >= 0.35
    ) {
      const now = nowMs();
      const cooldownMs = reducedMotion
        ? AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS * 2
        : AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS;
      if (now < lastAutoThunderMs || now - lastAutoThunderMs >= cooldownMs) {
        lastAutoThunderMs = now;
        const relAz = snap.stormAzRad !== null ? snap.stormAzRad - listenerYawRad : 0;
        const thunderStrength = clamp01(
          (0.45 + 0.55 * snap.intensity) * (reducedMotion ? 0.55 : 1),
        );
        try {
          stormHandle.triggerThunder(snap.stormCellDistM, relAz, thunderStrength);
        } catch {
          // Isolate thunder port errors.
        }
      }
    }
    if (changed) {
      music.setParams({ windIntensity, duck: stormDuck });
      syncHabitatParams();
      syncBiomeParams();
      syncWaterParams();
      syncVolcanicParams();
      syncGlacierParams();
      syncDesertParams();
      syncShelterParams();
      syncBuildersGateParams();
      syncMaglevParams();
      syncSoaringWindParams();
      syncTidalEstuaryParams();
      syncRedwoodCanopyParams();
      syncObsidianSteppeParams();
      syncCoralLagoonParams();
    }
  };

  const onWeatherFlash = (ev: Event): void => {
    if (disposed || ev === lastHandledFlashEv) return;
    lastHandledFlashEv = ev;
    if (director.getMixState().muted || getSpecAirDensity() <= 0.01 || stormAirDensity <= 0.01) {
      return;
    }
    if (!stormHandle) {
      if (unlocked) ensureStormStarted(true);
      return;
    }
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const distanceM =
      typeof detail.distanceM === 'number' && Number.isFinite(detail.distanceM)
        ? Math.max(0, detail.distanceM)
        : stormCellDistM;
    const azimuthRad =
      typeof detail.azimuthRad === 'number' && Number.isFinite(detail.azimuthRad)
        ? detail.azimuthRad
        : typeof detail.pan === 'number' && Number.isFinite(detail.pan)
          ? Math.asin(Math.max(-1, Math.min(1, detail.pan)))
          : 0;
    const rawIntensity =
      typeof detail.intensity === 'number' && Number.isFinite(detail.intensity)
        ? clamp01(detail.intensity)
        : 0.85;
    const intensity = clamp01(rawIntensity * (reducedMotion ? 0.55 : 1));
    lastAutoThunderMs = nowMs();
    try {
      stormHandle.triggerThunder(distanceM, azimuthRad, intensity);
    } catch {
      // Isolate thunder port errors.
    }
  };

  const onA11yReducedMotion = (ev: Event): void => {
    if (disposed) return;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (typeof detail.reducedMotion === 'boolean' && detail.reducedMotion !== reducedMotion) {
      reducedMotion = detail.reducedMotion;
      syncHabitatParams();
      syncTraversalParams();
      syncStormParams();
      syncBiomeParams();
      syncBeaconParams();
      syncWaterParams();
      syncCylinderParams();
      syncVolcanicParams();
      syncGlacierParams();
      syncDesertParams();
      syncShelterParams();
      syncBuildersGateParams();
      syncMaglevParams();
      syncSoaringWindParams();
      syncExcavationParams();
      syncCaveDripParams();
      syncAuroraChoirParams();
      syncTidalEstuaryParams();
      syncRedwoodCanopyParams();
      syncObsidianSteppeParams();
      syncCoralLagoonParams();
      emitStatus();
    }
  };

  const reducedMotionMql = (() => {
    try {
      return win?.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    } catch {
      return null;
    }
  })();
  const onReducedMotionMedia = (ev: MediaQueryListEvent): void => {
    if (disposed) return;
    const next = Boolean(ev?.matches);
    if (next !== reducedMotion) {
      reducedMotion = next;
      syncHabitatParams();
      syncTraversalParams();
      syncStormParams();
      syncBiomeParams();
      syncBeaconParams();
      syncWaterParams();
      syncCylinderParams();
      syncVolcanicParams();
      syncGlacierParams();
      syncDesertParams();
      syncShelterParams();
      syncBuildersGateParams();
      syncMaglevParams();
      syncSoaringWindParams();
      syncExcavationParams();
      syncCaveDripParams();
      syncAuroraChoirParams();
      syncTidalEstuaryParams();
      syncRedwoodCanopyParams();
      syncObsidianSteppeParams();
      syncCoralLagoonParams();
      emitStatus();
    }
  };
  try {
    reducedMotionMql?.addEventListener?.('change', onReducedMotionMedia);
  } catch {
    // Ignore unsupported MediaQueryList event listener APIs.
  }

  const onCaveAcoustics = (ev: Event): void => {
    if (disposed || ev === lastHandledCaveAcousticsEv) return;
    lastHandledCaveAcousticsEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    hasUndergroundCaveAcoustics = true;
    const prevFlooded = caveFlooded;
    if (typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)) {
      caveEnclosure = clamp01(detail.enclosure);
      const nextEnc = Math.max(caveEnclosure, shelterEnclosure);
      if (Math.abs(nextEnc - enclosure) >= 0.005) {
        enclosure = nextEnc;
        music.setParams({ enclosure });
        syncStormParams();
      }
    }
    if (typeof detail.depthBelowM === 'number' && Number.isFinite(detail.depthBelowM)) {
      caveDepthM = Math.max(0, Math.min(300, detail.depthBelowM));
    }
    if (typeof detail.dripActivity === 'number' && Number.isFinite(detail.dripActivity)) {
      caveWetness = clamp01(detail.dripActivity);
    }
    if (typeof detail.caveTheme === 'string' && detail.caveTheme.length > 0) {
      caveThemeOverride = detail.caveTheme;
    }
    if (typeof detail.caveKind === 'string' && detail.caveKind.length > 0) {
      caveKindOverride = detail.caveKind;
    }
    if (typeof detail.flooded === 'boolean') {
      caveFlooded = detail.flooded;
    }
    syncCaveDripParams();
    syncAuroraChoirParams();
    syncTidalEstuaryParams();
    syncRedwoodCanopyParams();
    syncObsidianSteppeParams();
    syncCoralLagoonParams();
    if (!prevFlooded && caveFlooded && caveDripHandle && !director.getMixState().muted) {
      try {
        caveDripHandle.triggerCaveDrip(reducedMotion ? 0.5 : 0.85, 0, 0.9);
      } catch {
        // Isolate drip port errors.
      }
    }
    emitStatus();
  };

  const onCavesHud = (ev: Event): void => {
    if (disposed || ev === lastHandledCavesHudEv) return;
    lastHandledCavesHudEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (detail.active === false) {
      if (!hasUndergroundCaveAcoustics) {
        caveEnclosure = 0;
        caveDepthM = 0;
        caveFlooded = false;
        const nextEnc = Math.max(caveEnclosure, shelterEnclosure);
        if (Math.abs(nextEnc - enclosure) >= 0.005) {
          enclosure = nextEnc;
          music.setParams({ enclosure });
          syncStormParams();
        }
        syncCaveDripParams();
        syncAuroraChoirParams();
        syncTidalEstuaryParams();
        syncRedwoodCanopyParams();
        syncObsidianSteppeParams();
        syncCoralLagoonParams();
        emitStatus();
      }
      return;
    }
    const prevFlooded = caveFlooded;
    if (typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)) {
      caveEnclosure = clamp01(detail.enclosure);
      const nextEnc = Math.max(caveEnclosure, shelterEnclosure);
      if (Math.abs(nextEnc - enclosure) >= 0.005) {
        enclosure = nextEnc;
        music.setParams({ enclosure });
        syncStormParams();
      }
    }
    if (typeof detail.depthBelowM === 'number' && Number.isFinite(detail.depthBelowM)) {
      caveDepthM = Math.max(0, Math.min(300, detail.depthBelowM));
    }
    if (typeof detail.flooded === 'boolean') {
      caveFlooded = detail.flooded;
    }
    if (
      !hasUndergroundCaveAcoustics &&
      typeof detail.waterDepthM === 'number' &&
      Number.isFinite(detail.waterDepthM)
    ) {
      caveWetness = clamp01(0.35 + detail.waterDepthM * 0.25);
    }
    syncCaveDripParams();
    syncAuroraChoirParams();
    syncTidalEstuaryParams();
    syncRedwoodCanopyParams();
    syncObsidianSteppeParams();
    syncCoralLagoonParams();
    if (!prevFlooded && caveFlooded && caveDripHandle && !director.getMixState().muted) {
      try {
        caveDripHandle.triggerCaveDrip(reducedMotion ? 0.5 : 0.85, 0, 0.9);
      } catch {
        // Isolate drip port errors.
      }
    }
    emitStatus();
  };

  const onBuildingEnclosure = (ev: Event): void => {
    if (disposed || ev === lastHandledShelterEv) return;
    lastHandledShelterEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const nextShelterEnc =
      typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)
        ? clamp01(detail.enclosure)
        : 0;
    const nextWarmth =
      typeof detail.hearthWarmth === 'number' && Number.isFinite(detail.hearthWarmth)
        ? clamp01(detail.hearthWarmth)
        : 0;
    const nextHearthLit =
      typeof detail.hearthLit === 'boolean'
        ? detail.hearthLit
        : nextShelterEnc > 0.02 && nextWarmth > 0.05;
    const rawMat = detail.dominantMaterial ?? detail.material;
    const nextMat: ShelterMaterialKind =
      rawMat === 'stone' || rawMat === 'composite' || rawMat === 'timber'
        ? rawMat
        : shelterMaterial;
    const nextBeaconLit =
      typeof detail.beaconLit === 'boolean' ? detail.beaconLit : shelterBeaconLit;
    const nextPressurized =
      typeof detail.pressurized === 'boolean' ? detail.pressurized : shelterPressurized;

    shelterEnclosure = nextShelterEnc;
    shelterHearthWarmth = nextWarmth;
    shelterHearthLit = nextHearthLit;
    shelterMaterial = nextMat;
    shelterBeaconLit = nextBeaconLit;
    shelterPressurized = nextPressurized;

    const nextEnc = Math.max(caveEnclosure, shelterEnclosure);
    if (Math.abs(nextEnc - enclosure) >= 0.005) {
      enclosure = nextEnc;
      music.setParams({ enclosure });
      syncStormParams();
    }
    syncShelterParams();
    emitStatus();
  };

  const onGearBeaconDeployed = (ev: Event): void => {
    if (disposed || ev === lastHandledBeaconEv) return;
    lastHandledBeaconEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    const nextLit =
      detail && typeof detail === 'object' && typeof detail.active === 'boolean'
        ? detail.active
        : true;
    if (nextLit !== shelterBeaconLit) {
      shelterBeaconLit = nextLit;
      syncShelterParams();
      emitStatus();
    }
  };

  const onCraftFlightEnvelope = (ev: Event): void => {
    if (disposed || ev === lastHandledCraftEnvEv) return;
    lastHandledCraftEnvEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const wasHandoff = craftOrbitalHandoffReady;
    if (typeof detail.mounted === 'boolean') craftMounted = detail.mounted;
    if (typeof detail.regime === 'string') craftRegime = detail.regime;
    if (typeof detail.speedMps === 'number' && Number.isFinite(detail.speedMps)) {
      craftSpeedMps = Math.max(0, detail.speedMps);
    }
    if (typeof detail.airDensity === 'number' && Number.isFinite(detail.airDensity)) {
      craftAirDensity = Math.max(0, Math.min(4, detail.airDensity));
    }
    if (typeof detail.rcsAuthority === 'number' && Number.isFinite(detail.rcsAuthority)) {
      craftRcsAuthority = clamp01(detail.rcsAuthority);
    }
    if (typeof detail.orbitalHandoffReady === 'boolean') {
      craftOrbitalHandoffReady = detail.orbitalHandoffReady;
    }
    if (typeof detail.altitudeM === 'number' && Number.isFinite(detail.altitudeM)) {
      lastHeightM = detail.altitudeM;
    }
    if (detail.mounted === false) {
      soaringThermalOverride = null;
      soaringCloudOverride = null;
      soaringBankOverride = null;
    } else {
      if (typeof detail.thermalLift === 'number' && Number.isFinite(detail.thermalLift)) {
        soaringThermalOverride = clamp01(detail.thermalLift);
      }
      if (typeof detail.cloudMoisture === 'number' && Number.isFinite(detail.cloudMoisture)) {
        soaringCloudOverride = clamp01(detail.cloudMoisture);
      }
      if (typeof detail.bankRad === 'number' && Number.isFinite(detail.bankRad)) {
        soaringBankOverride = Math.max(-1.4, Math.min(1.4, detail.bankRad));
      }
    }
    syncBuildersGateParams();
    syncSoaringWindParams();
    const soaringSample = computeCurrentSoaringWindSample();
    const soaringTargets = lastSoaringWindTargets;
    const soaringHasAir = !soaringTargets?.vacuumSilent && soaringSample.airDensity > 0.005;
    const inThermal = soaringHasAir && soaringSample.thermalLift >= 0.45;
    const inCloud = soaringHasAir && soaringSample.cloudMoisture >= 0.5;
    if (
      ((inThermal && !soaringWasInThermal) || (inCloud && !soaringWasInCloud)) &&
      soaringWindHandle &&
      !director.getMixState().muted
    ) {
      try {
        const strength = reducedMotion
          ? 0.5
          : Math.max(0.65, soaringSample.thermalLift, soaringSample.cloudMoisture);
        soaringWindHandle.triggerThermalGust(strength, soaringTargets?.bankPan ?? 0);
      } catch {
        // Isolate gust port errors.
      }
    }
    soaringWasInThermal = inThermal;
    soaringWasInCloud = inCloud;
    if (
      !wasHandoff &&
      craftOrbitalHandoffReady &&
      buildersGateHandle &&
      !director.getMixState().muted
    ) {
      try {
        buildersGateHandle.triggerHarmonicSurge(reducedMotion ? 0.55 : 0.85, buildersGatePan);
      } catch {
        // Isolate surge port errors.
      }
    }
    emitStatus();
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (disposed || ev === lastHandledSystemSpaceEv) return;
    lastHandledSystemSpaceEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const prevProx = buildersGateProximity;
    if (
      detail.phase === 'on-ring' ||
      detail.phase === 'rim-port' ||
      detail.phase === 'launching' ||
      detail.phase === 'orbital' ||
      detail.phase === 'gate-transit'
    ) {
      buildersGatePhase = detail.phase;
    }
    if (typeof detail.cabinPressurized === 'boolean') {
      buildersGateCabinPressurized = detail.cabinPressurized;
    }
    if (typeof detail.gateProximity === 'number' && Number.isFinite(detail.gateProximity)) {
      buildersGateProximity = clamp01(detail.gateProximity);
    }
    if (typeof detail.gatePan === 'number' && Number.isFinite(detail.gatePan)) {
      buildersGatePan = Math.max(-1, Math.min(1, detail.gatePan));
    }
    if (typeof detail.railCharge === 'number' && Number.isFinite(detail.railCharge)) {
      buildersGateRailCharge = clamp01(detail.railCharge);
    }
    if (typeof detail.orbitalHush === 'number' && Number.isFinite(detail.orbitalHush)) {
      buildersGateOrbitalHush = clamp01(detail.orbitalHush);
    }
    if (detail.active === false) {
      auroraGateApproach01 = 0;
    } else if (
      typeof detail.gateApproach01 === 'number' &&
      Number.isFinite(detail.gateApproach01)
    ) {
      auroraGateApproach01 = clamp01(detail.gateApproach01);
    }
    syncBuildersGateParams();
    syncAuroraChoirParams();
    if (
      prevProx < 0.65 &&
      buildersGateProximity >= 0.65 &&
      buildersGateHandle &&
      !director.getMixState().muted
    ) {
      try {
        buildersGateHandle.triggerHarmonicSurge(reducedMotion ? 0.55 : 0.9, buildersGatePan);
      } catch {
        // Isolate surge port errors.
      }
    }
    emitStatus();
  };

  const onTransitRide = (ev: Event): void => {
    if (disposed || ev === lastHandledTransitRideEv) return;
    lastHandledTransitRideEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const active = Boolean(detail.active);
    const ride =
      detail.ride && typeof detail.ride === 'object' && !Array.isArray(detail.ride)
        ? (detail.ride as Record<string, unknown>)
        : null;
    if (!active || !ride) {
      const fireArrivalOnStop = maglevWasMoving && !maglevWasArrived;
      maglevSpeedMps = 0;
      maglevBraking = 0;
      maglevWasMoving = false;
      maglevWasArrived = false;
      syncMaglevParams();
      if (fireArrivalOnStop && maglevHandle && !director.getMixState().muted) {
        try {
          maglevHandle.triggerStationDetent(reducedMotion ? 0.55 : 0.9, 0);
        } catch {
          // Isolate detent port errors.
        }
      }
      emitStatus();
      return;
    }

    const phase = typeof ride.phase === 'string' ? ride.phase.toLowerCase() : '';
    const rimWeightless = Boolean(ride.rimWeightless);
    maglevLineMode =
      rimWeightless || phase === 'rim-ascend' || phase === 'rim-cruise'
        ? 'rim-wall'
        : 'under-floor-tube';
    const rawSpeedMps =
      typeof ride.speedMps === 'number' && Number.isFinite(ride.speedMps)
        ? ride.speedMps
        : typeof ride.speedKms === 'number' && Number.isFinite(ride.speedKms)
          ? ride.speedKms * 1_000
          : 0;
    const isIdleOrBoarding = phase === 'idle' || phase === 'boarding' || phase === 'arrived';
    maglevSpeedMps = isIdleOrBoarding ? 0 : Math.max(0, rawSpeedMps);
    const progress =
      typeof ride.progress === 'number' && Number.isFinite(ride.progress)
        ? clamp01(ride.progress)
        : 0;
    const isBrakingPhase = phase === 'arriving' || phase === 'braking' || phase === 'decelerating';
    maglevBraking = isBrakingPhase ? Math.max(0.55, progress) : 0;
    maglevCabinPressurized =
      typeof ride.cabinPressurized === 'boolean' ? ride.cabinPressurized : true;

    const isArrivalPhase = phase === 'arriving' || phase === 'arrived';
    const fireOnIdleStop = phase === 'idle' && maglevWasMoving && !maglevWasArrived;
    syncMaglevParams();
    if (
      ((isArrivalPhase && !maglevWasArrived) || fireOnIdleStop) &&
      maglevHandle &&
      !director.getMixState().muted
    ) {
      try {
        maglevHandle.triggerStationDetent(reducedMotion ? 0.55 : 0.9, 0);
      } catch {
        // Isolate detent port errors.
      }
    }
    if (isArrivalPhase) {
      maglevWasArrived = true;
      maglevWasMoving = false;
    } else if (phase === 'idle' || phase === 'boarding') {
      maglevWasArrived = false;
      maglevWasMoving = false;
    } else if (maglevSpeedMps > 0.25) {
      maglevWasArrived = false;
      maglevWasMoving = true;
    }
    emitStatus();
  };

  const onTransitRelayRepaired = (ev: Event): void => {
    if (disposed || ev === lastHandledTransitRelayEv) return;
    lastHandledTransitRelayEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const status =
      typeof detail.status === 'string'
        ? detail.status.toLowerCase()
        : typeof detail.stage === 'string'
          ? detail.stage.toLowerCase()
          : 'online';
    if (status === 'damaged' || status === 'offline' || status === 'broken') return;
    if (maglevHandle && !director.getMixState().muted) {
      try {
        maglevHandle.triggerStationDetent(reducedMotion ? 0.5 : 0.78, 0);
      } catch {
        // Isolate detent port errors.
      }
    }
  };

  const onDigSalvageYield = (ev: Event): void => {
    if (disposed || ev === lastHandledDigYieldEv) return;
    lastHandledDigYieldEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    excavationStratum = normalizeDigStratum(detail.stratum);
    if (
      typeof detail.depthBelowSurfaceM === 'number' &&
      Number.isFinite(detail.depthBelowSurfaceM)
    ) {
      excavationDepthM = Math.max(0, Math.min(200, detail.depthBelowSurfaceM));
    }
    const vol =
      typeof detail.excavatedVolumeM3 === 'number' && Number.isFinite(detail.excavatedVolumeM3)
        ? Math.max(0, detail.excavatedVolumeM3)
        : 1.5;
    excavationDigIntensity = clamp01(0.35 + vol * 0.14);
    excavationLastDigMs = nowMs();
    syncExcavationParams();
    if (excavationHandle && !director.getMixState().muted) {
      try {
        const strength = reducedMotion ? 0.5 : Math.max(0.55, excavationDigIntensity);
        excavationHandle.triggerFractureBurst(excavationStratum, strength, 0);
      } catch {
        // Isolate fracture port errors.
      }
    }
    if (caveEnclosure > 0.25 && caveDripHandle && !director.getMixState().muted) {
      try {
        caveDripHandle.triggerRockfallRumble(
          reducedMotion ? 0.4 : Math.max(0.45, excavationDigIntensity * 0.75),
          0,
        );
      } catch {
        // Isolate rockfall port errors.
      }
    }
    emitStatus();
  };

  const onDiggingState = (ev: Event): void => {
    if (disposed || ev === lastHandledDigStateEv) return;
    lastHandledDigStateEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (detail.active === false) return;
    const prevPanelOpen = lastDigPanelOpen;
    const nextPanelOpen = typeof detail.panelOpen === 'boolean' ? detail.panelOpen : undefined;
    if (nextPanelOpen !== undefined) {
      lastDigPanelOpen = nextPanelOpen;
    }
    if (detail.lastReason === 'option-b-window') {
      if (
        nextPanelOpen !== undefined &&
        prevPanelOpen !== undefined &&
        nextPanelOpen !== prevPanelOpen
      ) {
        return;
      }
      if (
        typeof detail.lastMessage === 'string' &&
        detail.lastMessage.length > 0 &&
        !/glass|window/i.test(detail.lastMessage)
      ) {
        return;
      }
      if (!excavationHandle) {
        if (unlocked) ensureExcavationStarted(true);
      } else if (!director.getMixState().muted) {
        try {
          excavationHandle.triggerGlassGuardPing(reducedMotion ? 0.5 : 0.85, 0);
        } catch {
          // Isolate glass-guard port errors.
        }
      }
    }
  };

  const attachShelterListeners = (
    target: Pick<EventTarget, 'addEventListener'> | null | undefined,
  ): void => {
    target?.addEventListener?.(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure);
    target?.addEventListener?.(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed);
    target?.addEventListener?.(CRAFT_FLIGHT_ENVELOPE_EVENT_NAME, onCraftFlightEnvelope);
    target?.addEventListener?.(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
    target?.addEventListener?.(TRANSIT_RIDE_EVENT_NAME, onTransitRide);
    target?.addEventListener?.(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired);
    target?.addEventListener?.(DIG_SALVAGE_YIELD_EVENT_NAME, onDigSalvageYield);
    target?.addEventListener?.(DIGGING_STATE_EVENT_NAME, onDiggingState);
    target?.addEventListener?.(CAVE_ACOUSTICS_EVENT_NAME, onCaveAcoustics, { passive: true });
    target?.addEventListener?.(CAVES_HUD_EVENT_NAME, onCavesHud, { passive: true });
  };
  const detachShelterListeners = (
    target: Pick<EventTarget, 'removeEventListener'> | null | undefined,
  ): void => {
    safeCall(() =>
      target?.removeEventListener?.(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure),
    );
    safeCall(() =>
      target?.removeEventListener?.(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed),
    );
    safeCall(() =>
      target?.removeEventListener?.(CRAFT_FLIGHT_ENVELOPE_EVENT_NAME, onCraftFlightEnvelope),
    );
    safeCall(() =>
      target?.removeEventListener?.(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender),
    );
    safeCall(() => target?.removeEventListener?.(TRANSIT_RIDE_EVENT_NAME, onTransitRide));
    safeCall(() =>
      target?.removeEventListener?.(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired),
    );
    safeCall(() => target?.removeEventListener?.(DIG_SALVAGE_YIELD_EVENT_NAME, onDigSalvageYield));
    safeCall(() => target?.removeEventListener?.(DIGGING_STATE_EVENT_NAME, onDiggingState));
    safeCall(() => target?.removeEventListener?.(CAVE_ACOUSTICS_EVENT_NAME, onCaveAcoustics));
    safeCall(() => target?.removeEventListener?.(CAVES_HUD_EVENT_NAME, onCavesHud));
  };

  const attachWeatherListeners = (
    target: Pick<EventTarget, 'addEventListener'> | null | undefined,
  ): void => {
    target?.addEventListener?.(WEATHER_EVENT_NAME, onWeather);
    target?.addEventListener?.(WEATHER_COUPLED_EVENT_NAME, onWeather);
    target?.addEventListener?.(WEATHER_FLASH_EVENT_NAME, onWeatherFlash);
  };
  const detachWeatherListeners = (
    target: Pick<EventTarget, 'removeEventListener'> | null | undefined,
  ): void => {
    safeCall(() => target?.removeEventListener?.(WEATHER_EVENT_NAME, onWeather));
    safeCall(() => target?.removeEventListener?.(WEATHER_COUPLED_EVENT_NAME, onWeather));
    safeCall(() => target?.removeEventListener?.(WEATHER_FLASH_EVENT_NAME, onWeatherFlash));
  };

  attachWeatherListeners(win);
  attachShelterListeners(win);
  if ((doc as unknown) !== (win as unknown)) {
    attachWeatherListeners(doc);
    attachShelterListeners(doc);
  }
  doc?.addEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onA11yReducedMotion);
  doc?.addEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yReducedMotion);

  const offView = app.sim?.on('view', (m) => {
    if (disposed) return;
    if (Number.isFinite(m.timeS)) {
      lastTimeS = m.timeS;
      hasSimTime = true;
    }
    if (Array.isArray(m.look) && Number.isFinite(m.look[0])) {
      listenerYawRad = m.look[0];
    }
    if (m.pos && Number.isFinite(m.pos.h)) {
      const prevHeightM = lastHeightM;
      lastPos = m.pos;
      lastHeightM = m.pos.h;
      const now = nowMs();
      const simMode: 'walk' | 'fly' = m.mode === 'fly' ? 'fly' : 'walk';

      const refreshGroundH = (): void => {
        if (!worldgenMod || !app.spec) return;
        if (cachedSpec !== app.spec) {
          cachedSpec = app.spec;
          try {
            cachedWorldCtx = worldgenMod.ringContext(app.spec);
          } catch {
            cachedWorldCtx = null;
          }
        }
        if (cachedWorldCtx) {
          try {
            const h = worldgenMod.heightAt(cachedWorldCtx, m.pos.ts0, m.pos.s, m.pos.u);
            if (Number.isFinite(h)) lastGroundH = h;
          } catch {
            // Keep previous groundH on height query error.
          }
        }
      };

      // Always keep terrain elevation fresh (including during flight) so AGL stays exact
      // when crossing valleys, seas, or mountains (#5013).
      refreshGroundH();
      const computeAgl = () => Math.max(0, m.pos.h - lastGroundH);
      let nextAgl = computeAgl();
      const nextOptB = isPoseInOptionBWindow(app.spec, m.pos);
      const nextSubmerged = (app.spec?.oceanFraction ?? 0.4) > 0.02 && m.pos.h < -0.25;
      if (Math.abs(nextAgl - lastAglM) >= 2) {
        lastAglM = nextAgl;
        lastBiomeOptionB = nextOptB;
        lastBiomeSubmerged = nextSubmerged;
        syncHabitatParams();
        syncBiomeParams();
        syncWaterParams();
        syncCylinderParams();
        syncVolcanicParams();
        syncGlacierParams();
        syncDesertParams();
        syncShelterParams();
        syncBuildersGateParams();
        syncTidalEstuaryParams();
        syncRedwoodCanopyParams();
        syncObsidianSteppeParams();
        syncCoralLagoonParams();
      } else if (nextOptB !== lastBiomeOptionB || nextSubmerged !== lastBiomeSubmerged) {
        lastBiomeOptionB = nextOptB;
        lastBiomeSubmerged = nextSubmerged;
        syncBiomeParams();
        syncWaterParams();
        syncCylinderParams();
        syncVolcanicParams();
        syncGlacierParams();
        syncDesertParams();
        syncShelterParams();
        syncBuildersGateParams();
        syncTidalEstuaryParams();
        syncRedwoodCanopyParams();
        syncObsidianSteppeParams();
        syncCoralLagoonParams();
      } else if (Math.abs(m.pos.h - prevHeightM) >= 1) {
        syncWaterParams();
        syncCylinderParams();
        syncVolcanicParams();
        syncGlacierParams();
        syncDesertParams();
        syncShelterParams();
        syncBuildersGateParams();
        syncTidalEstuaryParams();
        syncRedwoodCanopyParams();
        syncObsidianSteppeParams();
        syncCoralLagoonParams();
      }

      // 120 Hz-safe (>= 15 ms window) traversal velocity, surface & stride/impact cadence sync.
      // EYE_HEIGHT_M is 1.65 m; 2.15 m allows +0.50 m of slope/step jitter while staying below jump apex.
      if (prevViewPos !== null && prevViewTimeMs !== null) {
        const dtS = (now - prevViewTimeMs) / 1000;
        if (dtS >= 0.015 && dtS <= 2.0) {
          refreshGroundH();
          nextAgl = computeAgl();
          const grounded = simMode !== 'fly' && nextAgl <= 2.15;
          const surface = resolveTraversalSurfaceForPose(app.spec, m.pos, lastGroundH, nextAgl);
          const circ = app.spec?.circumferenceM ?? 0;
          const ds =
            circ > 0
              ? deltaPosS(prevViewPos, m.pos, circ)
              : (m.pos.ts0 - prevViewPos.ts0) * 64 + (m.pos.s - prevViewPos.s);
          const du = m.pos.u - prevViewPos.u;
          const dh = m.pos.h - prevViewPos.h;
          const horizDist = Math.hypot(ds, du);
          // Treat instant jumps > 500 m as teleports (never spike speed or landing thuds).
          if (horizDist <= 500 && Math.abs(dh) <= 500) {
            traversalSpeedMps = horizDist / dtS;
            traversalVerticalMps = dh / dtS;
            listenerVelS = ds / dtS;
            listenerVelU = du / dtS;
            listenerVelH = dh / dtS;
            const curYaw =
              Array.isArray(m.look) && Number.isFinite(m.look[0]) ? m.look[0] : listenerYawRad;
            if (prevViewYawRad !== null) {
              const dYaw = Math.atan2(
                Math.sin(curYaw - prevViewYawRad),
                Math.cos(curYaw - prevViewYawRad),
              );
              traversalBankRad = Math.max(-1.1, Math.min(1.1, (dYaw / dtS) * 0.35));
            }
            traversalGrounded = grounded;
            traversalSurface = surface;
            traversalMode = classifyTraversalMode(
              simMode,
              grounded,
              traversalSpeedMps,
              traversalVerticalMps,
            );
            syncTraversalParams();
            syncBeaconParams();
            if (!grounded && traversalMode !== 'walk') {
              syncSoaringWindParams();
            }
            if (traversalHandle) {
              try {
                traversalHandle.advanceCadence({
                  dtS,
                  horizontalSpeedMps: traversalSpeedMps,
                  verticalSpeedMps: traversalVerticalMps,
                  grounded,
                  surface,
                });
              } catch {
                // Isolate cadence/worklet port errors.
              }
            }
          } else {
            traversalSpeedMps = 0;
            traversalVerticalMps = 0;
            traversalBankRad = 0;
            listenerVelS = 0;
            listenerVelU = 0;
            listenerVelH = 0;
            syncBeaconParams();
          }
          prevViewPos = m.pos;
          prevViewYawRad = listenerYawRad;
          prevViewTimeMs = now;
        } else if (dtS > 2.0) {
          traversalSpeedMps = 0;
          traversalVerticalMps = 0;
          traversalBankRad = 0;
          listenerVelS = 0;
          listenerVelU = 0;
          listenerVelH = 0;
          prevViewPos = m.pos;
          prevViewYawRad = listenerYawRad;
          prevViewTimeMs = now;
          syncBeaconParams();
        }
      } else {
        refreshGroundH();
        nextAgl = computeAgl();
        const grounded = simMode !== 'fly' && nextAgl <= 2.15;
        const surface = resolveTraversalSurfaceForPose(app.spec, m.pos, lastGroundH, nextAgl);
        traversalGrounded = grounded;
        traversalSurface = surface;
        traversalMode = classifyTraversalMode(simMode, grounded, 0, 0);
        prevViewPos = m.pos;
        prevViewYawRad = listenerYawRad;
        prevViewTimeMs = now;
        syncTraversalParams();
        syncBeaconParams();
      }
    }
  });

  const offRepairs = app.sim?.on('artificialRepairs', (m) => {
    if (disposed) return;
    repairedMask = m.repairedMask >>> 0;
  });

  const offDiscovery = app.sim?.on('discovery', () => {
    if (disposed) return;
    if (claimDiscoveryMoment(momentTracker, nowMs())) {
      triggerBloom('overlook');
    }
  });

  const offSurvey = app.sim?.on('survey', () => {
    if (disposed) return;
    if (claimDiscoveryMoment(momentTracker, nowMs())) {
      triggerBloom('horizon');
    }
  });

  const offRing = app.onRingChange?.((next) => {
    if (disposed) return;
    momentTracker = createEarnedMomentTracker();
    eclipseTracker = createEclipseTracker();
    lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    hasSimTime = true;
    repairedMask = 0;
    cachedSpec = undefined;
    cachedWorldCtx = null;
    prevViewPos = null;
    prevViewYawRad = null;
    prevViewTimeMs = null;
    traversalSpeedMps = 0;
    traversalVerticalMps = 0;
    traversalBankRad = 0;
    if (traversalHandle) {
      try {
        traversalHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncTraversalParams();
    }
    stormIntensity = 0;
    stormPrecipIntensity = 0;
    stormWindMps = 0;
    stormCellDistM = 50_000;
    stormDuck = 0;
    lastAutoThunderMs = Number.NEGATIVE_INFINITY;
    stormAirDensity = getSpecAirDensity();
    if (stormHandle) {
      try {
        stormHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncStormParams();
    }
    lastPos = null;
    lastAglM = 2;
    lastGroundH = 12;
    lastHeightM = 14;
    lastBiomeOptionB = false;
    lastBiomeSubmerged = false;
    listenerVelS = 0;
    listenerVelU = 0;
    listenerVelH = 0;
    lastBeaconParams = null;
    if (biomeHandle) {
      try {
        biomeHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncBiomeParams();
    }
    if (next.spec) {
      const nextProfile = music.setRing(ringSpecToMusicSeed(next.spec));
      const habitatRing = ringSpecToHabitatRing(next.spec);
      if (habitatHandle) {
        try {
          habitatProfile = habitatHandle.setRing(habitatRing);
        } catch {
          habitatProfile = habitatProfileFromRing(habitatRing);
        }
        syncHabitatParams();
      } else {
        habitatProfile = habitatProfileFromRing(habitatRing);
      }
      try {
        obs.event('audio.director.ring', {
          mode: nextProfile.modeName,
          starClass: nextProfile.starClass,
          rootHz: Math.round(nextProfile.rootHz * 10) / 10,
        });
      } catch {
        // Isolate telemetry errors.
      }
    }
    if (beaconsHandle) {
      try {
        beaconsHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncBeaconParams();
    }
    if (waterHandle) {
      lastWaterTargets = null;
      try {
        waterHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncWaterParams();
    }
    if (cylinderHandle) {
      lastCylinderTargets = null;
      try {
        cylinderHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncCylinderParams();
    }
    if (volcanicHandle) {
      lastVolcanicTargets = null;
      try {
        volcanicHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncVolcanicParams();
    }
    if (glacierHandle) {
      lastGlacierTargets = null;
      try {
        glacierHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncGlacierParams();
    }
    if (desertHandle) {
      lastDesertTargets = null;
      try {
        desertHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncDesertParams();
    }
    shelterEnclosure = 0;
    shelterHearthLit = false;
    shelterHearthWarmth = 0;
    shelterMaterial = 'timber';
    shelterBeaconLit = false;
    shelterPressurized = false;
    enclosure = caveEnclosure;
    if (shelterHandle) {
      lastShelterTargets = null;
      try {
        shelterHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncShelterParams();
    }
    buildersGatePhase = null;
    craftMounted = false;
    craftRegime = null;
    craftSpeedMps = 0;
    craftAirDensity = null;
    craftRcsAuthority = 0;
    craftOrbitalHandoffReady = false;
    buildersGateCabinPressurized = false;
    buildersGateProximity = 0;
    buildersGatePan = 0;
    buildersGateRailCharge = 0;
    buildersGateOrbitalHush = 0;
    if (buildersGateHandle) {
      lastBuildersGateTargets = null;
      try {
        buildersGateHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncBuildersGateParams();
    }
    maglevLineMode = 'under-floor-tube';
    maglevSpeedMps = 0;
    maglevBraking = 0;
    maglevCabinPressurized = true;
    maglevWasArrived = false;
    maglevWasMoving = false;
    if (maglevHandle) {
      lastMaglevTargets = null;
      try {
        maglevHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncMaglevParams();
    }
    soaringThermalOverride = null;
    soaringCloudOverride = null;
    soaringBankOverride = null;
    soaringWasInThermal = false;
    soaringWasInCloud = false;
    if (soaringWindHandle) {
      lastSoaringWindTargets = null;
      try {
        soaringWindHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncSoaringWindParams();
    }
    excavationStratum = 'soil';
    excavationDigIntensity = 0;
    excavationDepthM = 0;
    excavationLastDigMs = Number.NEGATIVE_INFINITY;
    lastDigPanelOpen = undefined;
    if (excavationHandle) {
      lastExcavationTargets = null;
      try {
        excavationHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncExcavationParams();
    }
    caveEnclosure = 0;
    caveDepthM = 0;
    caveWetness = 0.4;
    caveThemeOverride = null;
    caveKindOverride = null;
    caveFlooded = false;
    hasUndergroundCaveAcoustics = false;
    enclosure = shelterEnclosure;
    if (caveDripHandle) {
      lastCaveDripTargets = null;
      try {
        caveDripHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncCaveDripParams();
    }
    auroraGateApproach01 = 0;
    prevAuroraStrength = 0;
    lastAuroraGlintMs = Number.NEGATIVE_INFINITY;
    if (auroraChoirHandle) {
      lastAuroraChoirTargets = null;
      try {
        auroraChoirHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncAuroraChoirParams();
    }
    prevWetlandPresence = 0;
    lastTidalBubbleMs = Number.NEGATIVE_INFINITY;
    if (tidalEstuaryHandle) {
      lastTidalEstuaryTargets = null;
      try {
        tidalEstuaryHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncTidalEstuaryParams();
    }
    prevCanopyDensity = 0;
    lastRedwoodDripMs = Number.NEGATIVE_INFINITY;
    if (redwoodCanopyHandle) {
      lastRedwoodCanopyTargets = null;
      try {
        redwoodCanopyHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncRedwoodCanopyParams();
    }
    prevSteppePresence = 0;
    lastObsidianShardMs = Number.NEGATIVE_INFINITY;
    if (obsidianSteppeHandle) {
      lastObsidianSteppeTargets = null;
      try {
        obsidianSteppeHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncObsidianSteppeParams();
    }
    prevLagoonPresence = 0;
    lastCoralShrimpMs = Number.NEGATIVE_INFINITY;
    if (coralLagoonHandle) {
      lastCoralLagoonTargets = null;
      try {
        coralLagoonHandle.reset();
      } catch {
        // Isolate reset port errors.
      }
      syncCoralLagoonParams();
    }
    if (unlocked) {
      ensureWaterStarted();
      ensureCylinderStarted();
      ensureVolcanicStarted();
      ensureGlacierStarted();
      ensureDesertStarted();
      ensureAuroraChoirStarted();
      ensureTidalEstuaryStarted();
      ensureRedwoodCanopyStarted();
      ensureObsidianSteppeStarted();
      ensureCoralLagoonStarted();
      ensureBeaconsStarted();
    }
    emitStatus();
  });

  const pollWorldState = (): void => {
    if (disposed) return;
    if (
      excavationDigIntensity > 0 &&
      nowMs() - excavationLastDigMs >= EXCAVATION_ACTIVITY_DECAY_MS
    ) {
      excavationDigIntensity = 0;
      syncExcavationParams();
    }
    if (!lightMod || !lightScratch) return;
    const spec = app.spec;
    if (!spec) return;
    const live = app.readLiveView?.();
    if (
      !live ||
      !Number.isFinite(live.pos.ts0) ||
      !Number.isFinite(live.pos.s) ||
      !Number.isFinite(live.pos.u) ||
      !Number.isFinite(live.pos.h)
    ) {
      return;
    }
    if (Number.isFinite(live.look[0])) {
      listenerYawRad = live.look[0];
    }

    const curView = hasSimTime ? null : app.readCurrentView?.();
    const lightTimeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastTimeS;
    lightMod.lightAtInto(spec, absS(live.pos), live.pos.u, lightTimeS, lightScratch, repairedMask);

    const sunVis = Number.isFinite(lightScratch.sunVisible) ? clamp01(lightScratch.sunVisible) : 1;
    const skyLit = Number.isFinite(lightScratch.skyLight) ? clamp01(lightScratch.skyLight) : 1;
    daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);
    eclipse = skyLit >= ECLIPSE_SKY_MIN_FOR_PARAM ? clamp01(1 - sunVis) : 0;
    music.setParams({ daylight, eclipse });

    let groundH = 0;
    if (worldgenMod) {
      if (cachedSpec !== spec) {
        cachedSpec = spec;
        try {
          cachedWorldCtx = worldgenMod.ringContext(spec);
        } catch {
          cachedWorldCtx = null;
        }
      }
      if (cachedWorldCtx) {
        try {
          const h = worldgenMod.heightAt(cachedWorldCtx, live.pos.ts0, live.pos.s, live.pos.u);
          if (Number.isFinite(h)) groundH = h;
        } catch {
          groundH = 0;
        }
      }
    }

    const aglM = Math.max(0, live.pos.h - groundH);
    lastPos = live.pos;
    lastGroundH = groundH;
    lastHeightM = live.pos.h;
    lastAglM = aglM;
    syncHabitatParams();
    syncBiomeParams();
    syncBeaconParams();
    syncWaterParams();
    syncCylinderParams();
    syncVolcanicParams();
    syncGlacierParams();
    syncDesertParams();
    syncShelterParams();
    syncBuildersGateParams();
    syncMaglevParams();
    syncSoaringWindParams();
    syncExcavationParams();
    syncCaveDripParams();
    syncAuroraChoirParams();
    syncTidalEstuaryParams();
    syncRedwoodCanopyParams();
    syncObsidianSteppeParams();
    syncCoralLagoonParams();

    const now = nowMs();
    if (detectEclipseTransition(eclipseTracker, sunVis, skyLit, now)) {
      triggerBloom('eclipse');
      return;
    }

    const pitchRad = Number.isFinite(live.look[1]) ? live.look[1] : 0;
    const moment = evaluateEarnedMoment(momentTracker, {
      daylight,
      aglM,
      groundH,
      pitchRad,
      nowMs: now,
    });
    if (moment === 'dawn') {
      triggerBloom('dawn');
    } else if (moment === 'arch-reveal') {
      triggerBloom('arch-rise');
    }
  };

  const startPolling = (): void => {
    if (disposed) return;
    pollWorldState();
    if (pollMs > 0 && pollTimer === undefined) {
      pollTimer = setInterval(pollWorldState, pollMs);
    }
  };

  if (lightMod) {
    startPolling();
  } else if (opts.lightMod !== null) {
    void Promise.all([
      import('../shared/light-sample-shim.ts'),
      opts.worldgenMod === undefined
        ? import('./worldgen-height-shim.ts').catch(() => null)
        : Promise.resolve(opts.worldgenMod),
    ])
      .then(([l, w]) => {
        if (disposed) return;
        lightMod = l;
        lightScratch = l.createLightSample();
        worldgenMod = w;
        startPolling();
      })
      .catch((err: unknown) => {
        if (!disposed) obs.error(err, { where: 'audio-director.init' });
      });
  }

  const controller: AudioDirectorController = {
    director,
    music,
    get habitat(): HabitatAcousticsHandle | null {
      return disposed ? null : habitatHandle;
    },
    get traversal(): TraversalAudioHandle | null {
      return disposed ? null : traversalHandle;
    },
    get storm(): StormFrontAudioHandle | null {
      return disposed ? null : stormHandle;
    },
    get biome(): BiomeAmbienceHandle | null {
      return disposed ? null : biomeHandle;
    },
    get beacons(): BeaconChimesHandle | null {
      return disposed ? null : beaconsHandle;
    },
    get water(): WaterAcousticsHandle | null {
      return disposed ? null : waterHandle;
    },
    get cylinder(): CylinderResonanceHandle | null {
      return disposed ? null : cylinderHandle;
    },
    get volcanic(): VolcanicGeothermalHandle | null {
      return disposed ? null : volcanicHandle;
    },
    get glacier(): AlpineGlacierHandle | null {
      return disposed ? null : glacierHandle;
    },
    get desert(): DesertCanyonHandle | null {
      return disposed ? null : desertHandle;
    },
    get shelter(): ShelterHearthHandle | null {
      return disposed ? null : shelterHandle;
    },
    get buildersGate(): BuildersGateHandle | null {
      return disposed ? null : buildersGateHandle;
    },
    get maglev(): TransitMaglevHandle | null {
      return disposed ? null : maglevHandle;
    },
    get soaringWind(): SoaringWindHandle | null {
      return disposed ? null : soaringWindHandle;
    },
    get excavation(): ExcavationBedHandle | null {
      return disposed ? null : excavationHandle;
    },
    get caveDrip(): CaveDripHandle | null {
      return disposed ? null : caveDripHandle;
    },
    get auroraChoir(): AuroraChoirHandle | null {
      return disposed ? null : auroraChoirHandle;
    },
    get tidalEstuary(): TidalEstuaryHandle | null {
      return disposed ? null : tidalEstuaryHandle;
    },
    get redwoodCanopy(): RedwoodCanopyHandle | null {
      return disposed ? null : redwoodCanopyHandle;
    },
    get obsidianSteppe(): ObsidianSteppeHandle | null {
      return disposed ? null : obsidianSteppeHandle;
    },
    get coralLagoon(): CoralLagoonHandle | null {
      return disposed ? null : coralLagoonHandle;
    },
    get muted(): boolean {
      return director.getMixState().muted;
    },
    get unlocked(): boolean {
      return unlocked && !disposed;
    },
    getStatus,
    setMuted,
    toggleMute,
    triggerBloom,
    sampleNow: pollWorldState,
    unlock,
    stop(): void {
      if (disposed) return;
      disposed = true;
      loadingEngines.clear();
      failedEngines.clear();
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
      safeCall(offCues);
      safeCall(offRing);
      safeCall(offDiscovery);
      safeCall(offSurvey);
      safeCall(offView);
      safeCall(offRepairs);
      safeCall(() => a11ySub.stop());
      safeCall(() => muteSub.stop());
      removeGestureListeners();
      safeCall(() => win?.removeEventListener?.('keydown', onKeyDown));
      detachWeatherListeners(win);
      detachShelterListeners(win);
      if ((doc as unknown) !== (win as unknown)) {
        detachWeatherListeners(doc);
        detachShelterListeners(doc);
      }
      safeCall(() => doc?.removeEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onA11yReducedMotion));
      safeCall(() => doc?.removeEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yReducedMotion));
      safeCall(() => reducedMotionMql?.removeEventListener?.('change', onReducedMotionMedia));
      if (habitatHandle) {
        const toStop = habitatHandle;
        habitatHandle = null;
        habitatActive = false;
        safeCall(() => toStop.stop());
      }
      if (traversalHandle) {
        const toStop = traversalHandle;
        traversalHandle = null;
        traversalActive = false;
        safeCall(() => toStop.stop());
      }
      if (stormHandle) {
        const toStop = stormHandle;
        stormHandle = null;
        stormActive = false;
        safeCall(() => toStop.stop());
      }
      if (biomeHandle) {
        const toStop = biomeHandle;
        biomeHandle = null;
        biomeActive = false;
        lastBiomeTargets = null;
        safeCall(() => toStop.stop());
      }
      if (beaconsHandle) {
        const toStop = beaconsHandle;
        beaconsHandle = null;
        beaconsActive = false;
        lastBeaconParams = null;
        safeCall(() => toStop.stop());
      }
      if (waterHandle) {
        const toStop = waterHandle;
        waterHandle = null;
        waterActive = false;
        lastWaterTargets = null;
        safeCall(() => toStop.stop());
      }
      if (cylinderHandle) {
        const toStop = cylinderHandle;
        cylinderHandle = null;
        cylinderActive = false;
        lastCylinderTargets = null;
        safeCall(() => toStop.stop());
      }
      if (volcanicHandle) {
        const toStop = volcanicHandle;
        volcanicHandle = null;
        volcanicActive = false;
        lastVolcanicTargets = null;
        safeCall(() => toStop.stop());
      }
      if (glacierHandle) {
        const toStop = glacierHandle;
        glacierHandle = null;
        glacierActive = false;
        lastGlacierTargets = null;
        safeCall(() => toStop.stop());
      }
      if (desertHandle) {
        const toStop = desertHandle;
        desertHandle = null;
        desertActive = false;
        lastDesertTargets = null;
        safeCall(() => toStop.stop());
      }
      if (shelterHandle) {
        const toStop = shelterHandle;
        shelterHandle = null;
        shelterActive = false;
        lastShelterTargets = null;
        safeCall(() => toStop.stop());
      }
      if (buildersGateHandle) {
        const toStop = buildersGateHandle;
        buildersGateHandle = null;
        buildersGateActive = false;
        lastBuildersGateTargets = null;
        safeCall(() => toStop.stop());
      }
      if (maglevHandle) {
        const toStop = maglevHandle;
        maglevHandle = null;
        maglevActive = false;
        lastMaglevTargets = null;
        safeCall(() => toStop.stop());
      }
      if (soaringWindHandle) {
        const toStop = soaringWindHandle;
        soaringWindHandle = null;
        soaringWindActive = false;
        lastSoaringWindTargets = null;
        safeCall(() => toStop.stop());
      }
      if (excavationHandle) {
        const toStop = excavationHandle;
        excavationHandle = null;
        excavationActive = false;
        lastExcavationTargets = null;
        safeCall(() => toStop.stop());
      }
      if (caveDripHandle) {
        const toStop = caveDripHandle;
        caveDripHandle = null;
        caveDripActive = false;
        lastCaveDripTargets = null;
        safeCall(() => toStop.stop());
      }
      if (auroraChoirHandle) {
        const toStop = auroraChoirHandle;
        auroraChoirHandle = null;
        auroraChoirActive = false;
        lastAuroraChoirTargets = null;
        safeCall(() => toStop.stop());
      }
      if (tidalEstuaryHandle) {
        const toStop = tidalEstuaryHandle;
        tidalEstuaryHandle = null;
        tidalEstuaryActive = false;
        lastTidalEstuaryTargets = null;
        safeCall(() => toStop.stop());
      }
      if (redwoodCanopyHandle) {
        const toStop = redwoodCanopyHandle;
        redwoodCanopyHandle = null;
        redwoodCanopyActive = false;
        lastRedwoodCanopyTargets = null;
        safeCall(() => toStop.stop());
      }
      if (obsidianSteppeHandle) {
        const toStop = obsidianSteppeHandle;
        obsidianSteppeHandle = null;
        obsidianSteppeActive = false;
        lastObsidianSteppeTargets = null;
        safeCall(() => toStop.stop());
      }
      if (coralLagoonHandle) {
        const toStop = coralLagoonHandle;
        coralLagoonHandle = null;
        coralLagoonActive = false;
        lastCoralLagoonTargets = null;
        safeCall(() => toStop.stop());
      }
      cachedSpec = undefined;
      cachedWorldCtx = null;
      music.stop();
      if (opts.disposeDirectorOnStop) {
        director.dispose();
      }
      if (win && win[AUDIO_DIRECTOR_GLOBAL_KEY] === controller) {
        try {
          delete win[AUDIO_DIRECTOR_GLOBAL_KEY];
        } catch {
          win[AUDIO_DIRECTOR_GLOBAL_KEY] = undefined;
        }
      }
      dispatchDocEvent(doc, AUDIO_DIRECTOR_STATUS_EVENT, getStatus());
    },
  };

  if (win) {
    try {
      win[AUDIO_DIRECTOR_GLOBAL_KEY] = controller;
    } catch {
      // Ignore read-only window hosts.
    }
  }

  if (opts.initialGestureUnlocked) {
    unlock();
  } else {
    emitStatus();
  }

  return controller;
}

const ECLIPSE_SKY_MIN_FOR_PARAM = 0.08;
