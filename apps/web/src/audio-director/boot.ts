// Runtime integration for `?flags=audio-director` (Concept Sweep Lens 3 #1c):
// Wires `getSharedAudioDirector()` + `createAmbientMusicController()` + `AcousticCueBus` into
// `apps/web`, synchronizing RingSpec DNA, earned-moment blooms, live wind/enclosure/daylight/
// eclipse modulation, `a11y-settings` mono/gain mix, WCAG 2.2 AA directional captions, and
// a lightweight status/mute hook (`window.__arcwardAudioDirector` + `Alt+Shift+D`).
import {
  type AlpineGlacierHandle,
  type AmbientMusicController,
  type AudioDirector,
  type AuroraChoirHandle,
  acquireSharedAudioContext,
  type BeaconChimesHandle,
  type BiomeAmbienceHandle,
  type BuildersGateHandle,
  type CaveDripHandle,
  type CoralLagoonHandle,
  type CylinderResonanceHandle,
  createAmbientMusicController,
  DEFAULT_CATEGORY_GAINS,
  type DesertCanyonHandle,
  type ExcavationBedHandle,
  getSharedAudioDirector,
  type HabitatAcousticsHandle,
  habitatProfileFromRing,
  type MusicBloomKind,
  type MusicCaptionEvent,
  type ObsidianSteppeHandle,
  type RedwoodCanopyHandle,
  type SalarSaltflatsHandle,
  type ShelterHearthHandle,
  type ShelterMaterialKind,
  type SoaringWindHandle,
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
  type StartSalarSaltflatsOptions,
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
  type TransitMaglevHandle,
  type TraversalAudioHandle,
  type VolcanicGeothermalHandle,
  type WaterAcousticsHandle,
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
  AUDIO_SOUNDSCAPE_ACTIVE_ATTR,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
  type AudioA11yPreferences,
  publishAudioMutePreference,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import {
  adoptSharedAudioGestureContext,
  borrowSharedAudioGestureContext,
  enqueueAudioPostUnlock,
  isAudioContextSettled,
  peekSharedAudioGestureContext,
  runAudioPostUnlock,
  unlockAudioContextOnGesture,
} from '../audio/gesture-unlock.ts';
import {
  claimDiscoveryMoment,
  createEarnedMomentTracker,
  evaluateEarnedMoment,
} from '../audio/moments.ts';
import type { AudioDirectorEngineLoaders } from './engines/loaders.ts';
import { createAuroraChoirEngine } from './runtime/aurora-choir.ts';
import { createBeaconsEngine } from './runtime/beacons.ts';
import { createBiomeEngine } from './runtime/biome.ts';
import { createBuildersGateEngine } from './runtime/builders-gate.ts';
import { createCaveDripEngine } from './runtime/cave-drip.ts';
import {
  createEngineLauncher,
  type EngineContext,
  type EngineInputs,
  safeCall,
} from './runtime/context.ts';
import { createCoralLagoonEngine } from './runtime/coral-lagoon.ts';
import { createCylinderEngine } from './runtime/cylinder.ts';
import { createDesertEngine } from './runtime/desert.ts';
import { createExcavationEngine } from './runtime/excavation.ts';
import { createGlacierEngine } from './runtime/glacier.ts';
import { createHabitatEngine } from './runtime/habitat.ts';
import { createMaglevEngine } from './runtime/maglev.ts';
import { createObsidianSteppeEngine } from './runtime/obsidian-steppe.ts';
import { createRedwoodCanopyEngine } from './runtime/redwood-canopy.ts';
import { createSalarSaltflatsEngine } from './runtime/salar-saltflats.ts';
import { createShelterEngine } from './runtime/shelter.ts';
import { createSoaringWindEngine } from './runtime/soaring-wind.ts';
import { createStormEngine } from './runtime/storm.ts';
import { createTidalEstuaryEngine } from './runtime/tidal-estuary.ts';
import { createTraversalEngine } from './runtime/traversal.ts';
import { createVolcanicEngine } from './runtime/volcanic.ts';
import { createWaterEngine } from './runtime/water.ts';
import {
  AUDIO_DIRECTOR_GLOBAL_KEY,
  AUDIO_DIRECTOR_MUSIC_BASE_GAIN,
  AUDIO_DIRECTOR_POLL_MS,
  AUDIO_DIRECTOR_STATUS_EVENT,
  AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS,
  type AudioDirectorController,
  type AudioDirectorStatus,
  acousticCueToCaptionDetail,
  type BeaconLandmarkCandidate,
  clamp01,
  classifyTraversalMode,
  createEclipseTracker,
  detectEclipseTransition,
  EXCAVATION_ACTIVITY_DECAY_MS,
  extractStormWeatherSample,
  isPoseInOptionBWindow,
  normalizeDigStratum,
  resolveTraversalSurfaceForPose,
  ringSpecToHabitatRing,
  ringSpecToMusicSeed,
  shouldToggleAudioDirectorMute,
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

/** Coordinated `-40%` cross-duck scale applied to `audio-director` ambient beds when `audio-soundscape` is active (#6305). */
export const AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK = 0.6;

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
  /** Optional injected `startSalarSaltflats` factory (defaults to `@arcward/audio` `startSalarSaltflats`). */
  readonly startSalarSaltflats?:
    | ((
        ctx: BaseAudioContext,
        destination: AudioNode | null,
        options: StartSalarSaltflatsOptions,
      ) => SalarSaltflatsHandle)
    | null;
  /** Optional overrides for lazy per-engine dynamic module loaders (useful in deterministic tests). */
  readonly engineLoaders?: Partial<AudioDirectorEngineLoaders>;
  /** If true, also calls `director.dispose()` on `stop()` (default `false` for shared singleton). */
  readonly disposeDirectorOnStop?: boolean;
  /** Trigger `unlock()` immediately if a user gesture already happened while lazy-loading. */
  readonly initialGestureUnlocked?: boolean;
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
  director.setCategoryGain('ambience', prefs.ambienceGain * DEFAULT_CATEGORY_GAINS.ambience);
  director.setCategoryGain('soundscape', prefs.ambienceGain * DEFAULT_CATEGORY_GAINS.soundscape);
  director.setCategoryGain('weather', prefs.ambienceGain * DEFAULT_CATEGORY_GAINS.weather);
  director.setCategoryGain('stings', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.stings);
  director.setCategoryGain('fauna', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.fauna);
  director.setCategoryGain('craft', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.craft);
  director.setCategoryGain('footsteps', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.footsteps);
  director.setCategoryGain('echoStones', prefs.effectsGain * DEFAULT_CATEGORY_GAINS.echoStones);
  director.setCategoryGain('ui', prefs.uiGain * DEFAULT_CATEGORY_GAINS.ui);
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

  let director: AudioDirector;
  let releaseSharedContextBorrow: (() => void) | null = null;
  if (opts.director) {
    director = opts.director;
  } else {
    const existingGestureCtx = peekSharedAudioGestureContext();
    if (existingGestureCtx && existingGestureCtx.state !== 'closed') {
      acquireSharedAudioContext(() => existingGestureCtx);
    }
    director = getSharedAudioDirector({ nowMs });
    const dirCtx = director.context as AudioContext | null;
    if (dirCtx && dirCtx.state !== 'closed') {
      releaseSharedContextBorrow =
        existingGestureCtx && dirCtx === existingGestureCtx
          ? borrowSharedAudioGestureContext()
          : adoptSharedAudioGestureContext(dirCtx, Boolean(opts.initialGestureUnlocked));
    }
  }
  const inputs: EngineInputs = {
    disposed: false,
    unlocked: false,
    windIntensity: 0.2,
    stormIntensity: 0,
    enclosure: 0,
    caveEnclosure: 0,
    caveDepthM: 0,
    caveWetness: 0.4,
    caveThemeOverride: null,
    caveKindOverride: null,
    caveFlooded: false,
    shelterEnclosure: 0,
    shelterHearthLit: false,
    shelterHearthWarmth: 0,
    shelterMaterial: 'timber',
    shelterBeaconLit: false,
    shelterPressurized: false,
    buildersGatePhase: null,
    craftMounted: false,
    craftRegime: null,
    craftSpeedMps: 0,
    craftAirDensity: null,
    craftRcsAuthority: 0,
    craftOrbitalHandoffReady: false,
    buildersGateCabinPressurized: false,
    buildersGateProximity: 0,
    buildersGatePan: 0,
    buildersGateRailCharge: 0,
    buildersGateOrbitalHush: 0,
    maglevLineMode: 'under-floor-tube',
    maglevSpeedMps: 0,
    maglevBraking: 0,
    maglevCabinPressurized: true,
    soaringThermalOverride: null,
    soaringCloudOverride: null,
    soaringBankOverride: null,
    excavationStratum: 'soil',
    excavationDigIntensity: 0,
    excavationDepthM: 0,
    daylight: 0.85,
    eclipse: 0,
    lastAglM: 2,
    lastGroundH: 12,
    lastHeightM: 14,
    reducedMotion: (() => {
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
    })(),
    habitatProfile: habitatProfileFromRing(ringSpecToHabitatRing(app.spec)),
    traversalMode: 'walk',
    traversalSurface: 'grass',
    traversalGrounded: true,
    traversalSpeedMps: 0,
    traversalVerticalMps: 0,
    traversalBankRad: 0,
    stormPrecipitation: 'rain',
    stormPrecipIntensity: 0,
    stormWindMps: 0,
    stormCellDistM: 50_000,
    stormAirDensity:
      typeof app.spec?.atmosphere?.density === 'number' &&
      Number.isFinite(app.spec.atmosphere.density)
        ? Math.max(0, Math.min(4, app.spec.atmosphere.density))
        : 1,
    auroraGateApproach01: 0,
    prevAuroraStrength: 0,
    lastAuroraGlintMs: Number.NEGATIVE_INFINITY,
    prevWetlandPresence: 0,
    lastTidalBubbleMs: Number.NEGATIVE_INFINITY,
    prevCanopyDensity: 0,
    lastRedwoodDripMs: Number.NEGATIVE_INFINITY,
    prevSteppePresence: 0,
    lastObsidianShardMs: Number.NEGATIVE_INFINITY,
    prevLagoonPresence: 0,
    lastCoralShrimpMs: Number.NEGATIVE_INFINITY,
    prevSalarPresence: 0,
    lastSalarCrackleMs: Number.NEGATIVE_INFINITY,
    listenerVelS: 0,
    listenerVelU: 0,
    listenerVelH: 0,
    lastPos: (() => {
      const live = app.readLiveView?.();
      return live?.pos ?? app.readCurrentView?.()?.pos ?? null;
    })(),
    listenerYawRad: 0,
  };
  let lastBloom: MusicBloomKind | null = null;
  let stormDuck = 0;
  let hasUndergroundCaveAcoustics = false;
  let lastHandledCaveAcousticsEv: Event | null = null;
  let lastHandledCavesHudEv: Event | null = null;
  let lastHandledShelterEv: Event | null = null;
  let lastHandledBeaconEv: Event | null = null;
  let lastHandledCraftEnvEv: Event | null = null;
  let lastHandledSystemSpaceEv: Event | null = null;
  let maglevWasArrived = false;
  let maglevWasMoving = false;
  let lastHandledTransitRideEv: Event | null = null;
  let lastHandledTransitRelayEv: Event | null = null;
  let soaringWasInThermal = false;
  let soaringWasInCloud = false;
  let excavationLastDigMs = Number.NEGATIVE_INFINITY;
  let lastDigPanelOpen: boolean | undefined;
  let lastHandledDigYieldEv: Event | null = null;
  let lastHandledDigStateEv: Event | null = null;
  let lastAutoThunderMs = Number.NEGATIVE_INFINITY;
  let lastHandledWeatherEv: Event | null = null;
  let lastHandledFlashEv: Event | null = null;
  let lastBiomeOptionB = false;
  let lastBiomeSubmerged = false;
  let prevViewPos: RingPos | null = null;
  let prevViewYawRad: number | null = null;
  let prevViewTimeMs: number | null = null;
  let lastTimeS = (() => {
    const cur = app.readCurrentView?.();
    return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
  })();
  inputs.listenerYawRad = (() => {
    const live = app.readLiveView?.();
    return live && Number.isFinite(live.look[0]) ? live.look[0] : 0;
  })();
  let hasSimTime = false;
  let repairedMask = 0;
  let momentTracker = createEarnedMomentTracker();
  let eclipseTracker = createEclipseTracker();

  let lightMod: LightModuleLike | null = opts.lightMod ?? null;
  let lightScratch: LightSample | null = lightMod ? lightMod.createLightSample() : null;
  let worldgenMod: WorldgenHeightLike | null = opts.worldgenMod ?? null;
  let cachedSpec: RingSpec | undefined;
  let cachedWorldCtx: RingContext | null = null;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const { launchEngine, loadingEngines, failedEngines } = createEngineLauncher(
    opts,
    director,
    inputs,
  );
  const handleMusicCaption = (ev: MusicCaptionEvent): void => {
    if (inputs.disposed) return;
    director.emitCue({
      id: `music-${ev.kind}`,
      kind: 'chime',
      caption: ev.label,
      intensity: 0.72,
      ttlMs: 3_500,
    });
  };

  const hasSoundscapeFlag = Array.isArray(app?.flags) && app.flags.includes('audio-soundscape');
  const readSoundscapeActive = (): boolean => {
    if (hasSoundscapeFlag) return true;
    try {
      return doc?.documentElement?.getAttribute?.(AUDIO_SOUNDSCAPE_ACTIVE_ATTR) === 'on';
    } catch {
      return false;
    }
  };
  let soundscapeActive = readSoundscapeActive();
  const effectiveA11y = (prefs: AudioA11yPreferences = a11ySub.get()): AudioA11yPreferences =>
    soundscapeActive
      ? { ...prefs, ambienceGain: prefs.ambienceGain * AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK }
      : prefs;
  const effectiveA11ySub = {
    get: () => effectiveA11y(),
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (inputs.disposed) return;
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
      if (inputs.disposed || broadcastingMute) return;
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
            : AUDIO_DIRECTOR_MUSIC_BASE_GAIN * effectiveA11y(initialA11y).ambienceGain,
          daylight: inputs.daylight,
          eclipse: inputs.eclipse,
          windIntensity: inputs.windIntensity,
          enclosure: inputs.enclosure,
          duck: stormDuck,
          mono: initialA11y.monoAudio,
        },
        onCaption: handleMusicCaption,
        nowMs,
      });

  const engineContext: EngineContext = {
    app,
    opts,
    inputs,
    director,
    nowMs,
    a11ySub: effectiveA11ySub,
    music,
    failedEngines,
    launchEngine,
    emitStatus: () => emitStatus(),
  };
  // Construct only per-attachment controllers here; worklet imports wait for launchEngine.
  // Insertion order preserves the original synchronous unlock, sync and teardown sequence.
  const engines = {
    habitat: createHabitatEngine(engineContext),
    traversal: createTraversalEngine(engineContext),
    storm: createStormEngine(engineContext),
    biome: createBiomeEngine(engineContext),
    beacons: createBeaconsEngine(engineContext),
    water: createWaterEngine(engineContext),
    cylinder: createCylinderEngine(engineContext),
    volcanic: createVolcanicEngine(engineContext),
    glacier: createGlacierEngine(engineContext),
    desert: createDesertEngine(engineContext),
    shelter: createShelterEngine(engineContext),
    buildersGate: createBuildersGateEngine(engineContext),
    maglev: createMaglevEngine(engineContext),
    soaringWind: createSoaringWindEngine(engineContext),
    excavation: createExcavationEngine(engineContext),
    caveDrip: createCaveDripEngine(engineContext),
    auroraChoir: createAuroraChoirEngine(engineContext),
    tidalEstuary: createTidalEstuaryEngine(engineContext),
    redwoodCanopy: createRedwoodCanopyEngine(engineContext),
    obsidianSteppe: createObsidianSteppeEngine(engineContext),
    coralLagoon: createCoralLagoonEngine(engineContext),
    salarSaltflats: createSalarSaltflatsEngine(engineContext),
  } satisfies Record<keyof AudioDirectorEngineLoaders, unknown>;
  const allEngines = Object.values(engines);

  const syncMusicMix = (prefs: AudioA11yPreferences = a11ySub.get()): void => {
    if (inputs.disposed) return;
    const coordinated = effectiveA11y(prefs);
    const mix = director.getMixState();
    const effectiveGain = mix.muted
      ? 0
      : AUDIO_DIRECTOR_MUSIC_BASE_GAIN * coordinated.ambienceGain * mix.duckFactors.ambience;
    music.setParams({
      gain: effectiveGain,
      mono: mix.mono,
      windIntensity: inputs.windIntensity,
      enclosure: inputs.enclosure,
      daylight: inputs.daylight,
      eclipse: inputs.eclipse,
      duck: stormDuck,
    });
    for (const engine of allEngines) engine.sync(coordinated);
  };
  const onSoundscapeState = (ev: Event): void => {
    if (inputs.disposed) return;
    const detail = (ev as CustomEvent<{ active?: unknown }> | undefined)?.detail;
    const next =
      hasSoundscapeFlag ||
      (detail && typeof detail === 'object' && Object.hasOwn(detail, 'active')
        ? detail.active === true
        : readSoundscapeActive());
    if (next === soundscapeActive) return;
    soundscapeActive = next;
    syncMusicMix();
    emitStatus();
  };
  doc?.addEventListener?.(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState);

  const getStatus = (): AudioDirectorStatus => {
    const mix = director.getMixState();
    return {
      active: !inputs.disposed,
      unlocked: inputs.unlocked && !inputs.disposed,
      muted: mix.muted,
      mono: mix.mono,
      mix,
      musicProfile: music.profile,
      lastBloom,
      windIntensity: inputs.windIntensity,
      enclosure: inputs.enclosure,
      daylight: inputs.daylight,
      eclipse: inputs.eclipse,
      habitat: engines.habitat.status(),
      traversal: engines.traversal.status(),
      storm: engines.storm.status(),
      biome: engines.biome.status(),
      beacons: engines.beacons.status(),
      water: engines.water.status(),
      cylinder: engines.cylinder.status(),
      volcanic: engines.volcanic.status(),
      glacier: engines.glacier.status(),
      desert: engines.desert.status(),
      shelter: engines.shelter.status(),
      buildersGate: engines.buildersGate.status(),
      maglev: engines.maglev.status(),
      soaringWind: engines.soaringWind.status(),
      excavation: engines.excavation.status(),
      caveDrip: engines.caveDrip.status(),
      auroraChoir: engines.auroraChoir.status(),
      tidalEstuary: engines.tidalEstuary.status(),
      redwoodCanopy: engines.redwoodCanopy.status(),
      obsidianSteppe: engines.obsidianSteppe.status(),
      coralLagoon: engines.coralLagoon.status(),
      salarSaltflats: engines.salarSaltflats.status(),
    };
  };

  const emitStatus = (): void => {
    if (inputs.disposed) return;
    dispatchDocEvent(doc, AUDIO_DIRECTOR_STATUS_EVENT, getStatus());
  };

  // Forward every AcousticCue emitted on the shared bus straight to WCAG 2.2 AA directional captions.
  const offCues = director.cues.subscribe((cue) => {
    if (inputs.disposed) return;
    const live = app.readLiveView?.();
    if (live && Number.isFinite(live.look[0])) {
      inputs.listenerYawRad = live.look[0];
    }
    const detail = acousticCueToCaptionDetail(cue, inputs.listenerYawRad);
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, detail);
  });

  const triggerBloom = (kind: MusicBloomKind): boolean => {
    if (inputs.disposed) return false;
    const fired = music.triggerBloom(kind);
    if (fired) {
      lastBloom = kind;
      if (kind === 'eclipse' && !engines.auroraChoir.handle && inputs.unlocked) {
        engines.auroraChoir.ensureStarted();
      }
      if (kind === 'eclipse' && engines.auroraChoir.handle && !director.getMixState().muted) {
        const curAurora = engines.auroraChoir.sample();
        if (!curAurora.wrecked && curAurora.airDensity > 0) {
          try {
            engines.auroraChoir.handle.triggerEclipseChime(inputs.reducedMotion ? 0.45 : 0.82, 0);
          } catch {
            // Isolate eclipse chime port errors.
          }
        }
      }
      if (kind === 'dawn' && engines.tidalEstuary.handle && !director.getMixState().muted) {
        const curTidal = engines.tidalEstuary.sample();
        if (
          !curTidal.wrecked &&
          !curTidal.inOptionBWindow &&
          curTidal.airDensity > 0 &&
          curTidal.wetlandPresence >= 0.25
        ) {
          try {
            engines.tidalEstuary.handle.triggerMarshCall(inputs.reducedMotion ? 0.45 : 0.78, 0, 1);
          } catch {
            // Isolate marsh-call port errors.
          }
        }
      }
      if (kind === 'dawn' && engines.redwoodCanopy.handle && !director.getMixState().muted) {
        const curCanopy = engines.redwoodCanopy.sample();
        if (
          !curCanopy.wrecked &&
          !curCanopy.inOptionBWindow &&
          curCanopy.airDensity > 0 &&
          curCanopy.canopyDensity >= 0.25
        ) {
          try {
            engines.redwoodCanopy.handle.triggerCanopyCall(
              inputs.reducedMotion ? 0.45 : 0.75,
              0,
              1,
            );
          } catch {
            // Isolate canopy-call port errors.
          }
        }
      }
      if (
        (kind === 'arch-rise' || kind === 'overlook') &&
        engines.obsidianSteppe.handle &&
        !director.getMixState().muted
      ) {
        const curSteppe = engines.obsidianSteppe.sample();
        if (
          !curSteppe.wrecked &&
          !curSteppe.inOptionBWindow &&
          curSteppe.airDensity > 0 &&
          curSteppe.steppePresence >= 0.25
        ) {
          try {
            engines.obsidianSteppe.handle.triggerColumnResonance(
              inputs.reducedMotion ? 0.45 : 0.74,
              0,
              1,
            );
          } catch {
            // Isolate column-resonance port errors.
          }
        }
      }
      if (
        (kind === 'arch-rise' || kind === 'overlook' || kind === 'dawn') &&
        engines.coralLagoon.handle &&
        !director.getMixState().muted
      ) {
        const curLagoon = engines.coralLagoon.sample();
        if (
          !curLagoon.wrecked &&
          !curLagoon.inOptionBWindow &&
          curLagoon.airDensity > 0 &&
          curLagoon.lagoonPresence >= 0.25
        ) {
          try {
            engines.coralLagoon.handle.triggerReefBubble(inputs.reducedMotion ? 0.45 : 0.74, 0, 1);
          } catch {
            // Isolate reef-bubble port errors.
          }
        }
      }
      if (
        (kind === 'arch-rise' || kind === 'overlook' || kind === 'dawn') &&
        engines.salarSaltflats.handle &&
        !director.getMixState().muted
      ) {
        const curSalar = engines.salarSaltflats.sample();
        if (
          !curSalar.wrecked &&
          !curSalar.inOptionBWindow &&
          curSalar.airDensity > 0 &&
          curSalar.salarPresence >= 0.25
        ) {
          try {
            engines.salarSaltflats.handle.triggerBrineChime(
              inputs.reducedMotion ? 0.45 : 0.74,
              0,
              1,
            );
          } catch {
            // Isolate brine-chime port errors.
          }
        }
      }
      emitStatus();
    }
    return fired;
  };

  const runUnlockAttempt = (ev?: Event): Promise<boolean> | boolean => {
    if (inputs.disposed) return true;
    const firstUnlock = !inputs.unlocked;
    inputs.unlocked = true;
    const resumePromise = director.resume();
    const syncImmediately =
      !ev || Boolean(opts.createMusic) || typeof AudioWorkletNode !== 'function';
    const startSubsystems = () => {
      if (inputs.disposed) return;
      music.unlock();
      if (!firstUnlock) return;
      if (syncImmediately) {
        for (const engine of allEngines) engine.ensureStarted();
        syncMusicMix();
        emitStatus();
        return;
      }
      const waves: ReadonlyArray<() => void> = [
        () => {
          engines.habitat.ensureStarted();
          engines.traversal.ensureStarted();
        },
        () => {
          engines.biome.ensureStarted();
          engines.beacons.ensureStarted();
        },
        () => {
          engines.water.ensureStarted();
          engines.storm.ensureStarted();
        },
        () => {
          engines.shelter.ensureStarted();
          engines.soaringWind.ensureStarted();
        },
        () => {
          engines.cylinder.ensureStarted();
          engines.volcanic.ensureStarted();
        },
        () => {
          engines.glacier.ensureStarted();
          engines.desert.ensureStarted();
        },
        () => {
          engines.buildersGate.ensureStarted();
          engines.maglev.ensureStarted();
        },
        () => {
          engines.excavation.ensureStarted();
          engines.caveDrip.ensureStarted();
        },
        () => {
          engines.auroraChoir.ensureStarted();
          engines.tidalEstuary.ensureStarted();
        },
        () => {
          engines.redwoodCanopy.ensureStarted();
          engines.obsidianSteppe.ensureStarted();
        },
        () => {
          engines.coralLagoon.ensureStarted();
          engines.salarSaltflats.ensureStarted();
          syncMusicMix();
          emitStatus();
        },
      ];
      for (const runWave of waves) {
        enqueueAudioPostUnlock(runWave, { isDisposed: () => inputs.disposed });
      }
    };
    runAudioPostUnlock(ev, startSubsystems, {
      forceSync: Boolean(opts.createMusic),
      isDisposed: () => inputs.disposed,
    });
    if (director.context === null) return true;
    return resumePromise;
  };

  const syncAllEngineGains = (): void => {
    syncMusicMix();
    engines.habitat.sync();
    engines.biome.sync();
    engines.beacons.sync();
    engines.water.sync();
    engines.cylinder.sync();
    engines.volcanic.sync();
    engines.glacier.sync();
    engines.desert.sync();
    engines.shelter.sync();
    engines.buildersGate.sync();
    engines.maglev.sync();
    engines.soaringWind.sync();
    engines.excavation.sync();
    engines.caveDrip.sync();
    engines.auroraChoir.sync();
    engines.tidalEstuary.sync();
    engines.redwoodCanopy.sync();
    engines.obsidianSteppe.sync();
    engines.coralLagoon.sync();
    engines.salarSaltflats.sync();
  };

  function applyMutedState(muted: boolean, broadcast: boolean): void {
    if (inputs.disposed) return;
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
    if (inputs.disposed) return;
    const keyEv = ev as KeyboardEvent;
    if (!shouldToggleAudioDirectorMute(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleMute();
  };
  win?.addEventListener?.('keydown', onKeyDown);

  const onWeather = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledWeatherEv) return;
    lastHandledWeatherEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const snap = extractStormWeatherSample(detail, engines.storm.getSpecAirDensity());
    let changed = false;
    const nextWind = windSpeedToIntensity(snap.windSpeedMps);
    if (snap.windSpeedMps > 0 || typeof detail.windSpeedMps === 'number') {
      if (Math.abs(nextWind - inputs.windIntensity) >= 0.005) {
        inputs.windIntensity = nextWind;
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
    if (Math.abs(nextStorm - inputs.stormIntensity) >= 0.005) {
      inputs.stormIntensity = nextStorm;
      changed = true;
    }
    const stormChanged =
      snap.precipitation !== inputs.stormPrecipitation ||
      Math.abs(snap.intensity - inputs.stormPrecipIntensity) >= 0.005 ||
      Math.abs(snap.windSpeedMps - inputs.stormWindMps) >= 0.1 ||
      Math.abs(snap.stormCellDistM - inputs.stormCellDistM) >= 50 ||
      Math.abs(snap.airDensity - inputs.stormAirDensity) >= 0.005;
    if (stormChanged) {
      inputs.stormPrecipitation = snap.precipitation;
      inputs.stormPrecipIntensity = snap.intensity;
      inputs.stormWindMps = snap.windSpeedMps;
      inputs.stormCellDistM = snap.stormCellDistM;
      inputs.stormAirDensity = snap.airDensity;
      engines.storm.sync();
    }
    // Coupled storm cells (< 8 km) trigger periodic distance-delayed rolling thunder when active.
    if (
      engines.storm.handle &&
      !director.getMixState().muted &&
      snap.airDensity > 0.01 &&
      snap.stormCellDistM < 8_000 &&
      snap.intensity >= 0.35
    ) {
      const now = nowMs();
      const cooldownMs = inputs.reducedMotion
        ? AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS * 2
        : AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS;
      if (now < lastAutoThunderMs || now - lastAutoThunderMs >= cooldownMs) {
        lastAutoThunderMs = now;
        const relAz = snap.stormAzRad !== null ? snap.stormAzRad - inputs.listenerYawRad : 0;
        const thunderStrength = clamp01(
          (0.45 + 0.55 * snap.intensity) * (inputs.reducedMotion ? 0.55 : 1),
        );
        try {
          engines.storm.handle.triggerThunder(snap.stormCellDistM, relAz, thunderStrength);
        } catch {
          // Isolate thunder port errors.
        }
      }
    }
    if (changed) {
      music.setParams({ windIntensity: inputs.windIntensity, duck: stormDuck });
      engines.habitat.sync();
      engines.biome.sync();
      engines.water.sync();
      engines.volcanic.sync();
      engines.glacier.sync();
      engines.desert.sync();
      engines.shelter.sync();
      engines.buildersGate.sync();
      engines.maglev.sync();
      engines.soaringWind.sync();
      engines.tidalEstuary.sync();
      engines.redwoodCanopy.sync();
      engines.obsidianSteppe.sync();
      engines.coralLagoon.sync();
      engines.salarSaltflats.sync();
    }
  };

  const onWeatherFlash = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledFlashEv) return;
    lastHandledFlashEv = ev;
    if (
      director.getMixState().muted ||
      engines.storm.getSpecAirDensity() <= 0.01 ||
      inputs.stormAirDensity <= 0.01
    ) {
      return;
    }
    if (!engines.storm.handle) {
      if (inputs.unlocked) engines.storm.ensureStarted(true);
      return;
    }
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const distanceM =
      typeof detail.distanceM === 'number' && Number.isFinite(detail.distanceM)
        ? Math.max(0, detail.distanceM)
        : inputs.stormCellDistM;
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
    const intensity = clamp01(rawIntensity * (inputs.reducedMotion ? 0.55 : 1));
    lastAutoThunderMs = nowMs();
    try {
      engines.storm.handle.triggerThunder(distanceM, azimuthRad, intensity);
    } catch {
      // Isolate thunder port errors.
    }
  };

  const onA11yReducedMotion = (ev: Event): void => {
    if (inputs.disposed) return;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (
      typeof detail.reducedMotion === 'boolean' &&
      detail.reducedMotion !== inputs.reducedMotion
    ) {
      inputs.reducedMotion = detail.reducedMotion;
      for (const engine of allEngines) engine.sync();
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
    if (inputs.disposed) return;
    const next = Boolean(ev?.matches);
    if (next !== inputs.reducedMotion) {
      inputs.reducedMotion = next;
      for (const engine of allEngines) engine.sync();
      emitStatus();
    }
  };
  try {
    reducedMotionMql?.addEventListener?.('change', onReducedMotionMedia);
  } catch {
    // Ignore unsupported MediaQueryList event listener APIs.
  }

  const onCaveAcoustics = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledCaveAcousticsEv) return;
    lastHandledCaveAcousticsEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    hasUndergroundCaveAcoustics = true;
    const prevFlooded = inputs.caveFlooded;
    if (typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)) {
      inputs.caveEnclosure = clamp01(detail.enclosure);
      const nextEnc = Math.max(inputs.caveEnclosure, inputs.shelterEnclosure);
      if (Math.abs(nextEnc - inputs.enclosure) >= 0.005) {
        inputs.enclosure = nextEnc;
        music.setParams({ enclosure: inputs.enclosure });
        engines.storm.sync();
      }
    }
    if (typeof detail.depthBelowM === 'number' && Number.isFinite(detail.depthBelowM)) {
      inputs.caveDepthM = Math.max(0, Math.min(300, detail.depthBelowM));
    }
    if (typeof detail.dripActivity === 'number' && Number.isFinite(detail.dripActivity)) {
      inputs.caveWetness = clamp01(detail.dripActivity);
    }
    if (typeof detail.caveTheme === 'string' && detail.caveTheme.length > 0) {
      inputs.caveThemeOverride = detail.caveTheme;
    }
    if (typeof detail.caveKind === 'string' && detail.caveKind.length > 0) {
      inputs.caveKindOverride = detail.caveKind;
    }
    if (typeof detail.flooded === 'boolean') {
      inputs.caveFlooded = detail.flooded;
    }
    engines.caveDrip.sync();
    engines.auroraChoir.sync();
    engines.tidalEstuary.sync();
    engines.redwoodCanopy.sync();
    engines.obsidianSteppe.sync();
    engines.coralLagoon.sync();
    engines.salarSaltflats.sync();
    if (
      !prevFlooded &&
      inputs.caveFlooded &&
      engines.caveDrip.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.caveDrip.handle.triggerCaveDrip(inputs.reducedMotion ? 0.5 : 0.85, 0, 0.9);
      } catch {
        // Isolate drip port errors.
      }
    }
    emitStatus();
  };

  const onCavesHud = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledCavesHudEv) return;
    lastHandledCavesHudEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (detail.active === false) {
      if (!hasUndergroundCaveAcoustics) {
        inputs.caveEnclosure = 0;
        inputs.caveDepthM = 0;
        inputs.caveFlooded = false;
        const nextEnc = Math.max(inputs.caveEnclosure, inputs.shelterEnclosure);
        if (Math.abs(nextEnc - inputs.enclosure) >= 0.005) {
          inputs.enclosure = nextEnc;
          music.setParams({ enclosure: inputs.enclosure });
          engines.storm.sync();
        }
        engines.caveDrip.sync();
        engines.auroraChoir.sync();
        engines.tidalEstuary.sync();
        engines.redwoodCanopy.sync();
        engines.obsidianSteppe.sync();
        engines.coralLagoon.sync();
        engines.salarSaltflats.sync();
        emitStatus();
      }
      return;
    }
    const prevFlooded = inputs.caveFlooded;
    if (typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)) {
      inputs.caveEnclosure = clamp01(detail.enclosure);
      const nextEnc = Math.max(inputs.caveEnclosure, inputs.shelterEnclosure);
      if (Math.abs(nextEnc - inputs.enclosure) >= 0.005) {
        inputs.enclosure = nextEnc;
        music.setParams({ enclosure: inputs.enclosure });
        engines.storm.sync();
      }
    }
    if (typeof detail.depthBelowM === 'number' && Number.isFinite(detail.depthBelowM)) {
      inputs.caveDepthM = Math.max(0, Math.min(300, detail.depthBelowM));
    }
    if (typeof detail.flooded === 'boolean') {
      inputs.caveFlooded = detail.flooded;
    }
    if (
      !hasUndergroundCaveAcoustics &&
      typeof detail.waterDepthM === 'number' &&
      Number.isFinite(detail.waterDepthM)
    ) {
      inputs.caveWetness = clamp01(0.35 + detail.waterDepthM * 0.25);
    }
    engines.caveDrip.sync();
    engines.auroraChoir.sync();
    engines.tidalEstuary.sync();
    engines.redwoodCanopy.sync();
    engines.obsidianSteppe.sync();
    engines.coralLagoon.sync();
    engines.salarSaltflats.sync();
    if (
      !prevFlooded &&
      inputs.caveFlooded &&
      engines.caveDrip.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.caveDrip.handle.triggerCaveDrip(inputs.reducedMotion ? 0.5 : 0.85, 0, 0.9);
      } catch {
        // Isolate drip port errors.
      }
    }
    emitStatus();
  };

  const onBuildingEnclosure = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledShelterEv) return;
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
        : inputs.shelterMaterial;
    const nextBeaconLit =
      typeof detail.beaconLit === 'boolean' ? detail.beaconLit : inputs.shelterBeaconLit;
    const nextPressurized =
      typeof detail.pressurized === 'boolean' ? detail.pressurized : inputs.shelterPressurized;

    inputs.shelterEnclosure = nextShelterEnc;
    inputs.shelterHearthWarmth = nextWarmth;
    inputs.shelterHearthLit = nextHearthLit;
    inputs.shelterMaterial = nextMat;
    inputs.shelterBeaconLit = nextBeaconLit;
    inputs.shelterPressurized = nextPressurized;

    const nextEnc = Math.max(inputs.caveEnclosure, inputs.shelterEnclosure);
    if (Math.abs(nextEnc - inputs.enclosure) >= 0.005) {
      inputs.enclosure = nextEnc;
      music.setParams({ enclosure: inputs.enclosure });
      engines.storm.sync();
    }
    engines.shelter.sync();
    emitStatus();
  };

  const onGearBeaconDeployed = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledBeaconEv) return;
    lastHandledBeaconEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    const nextLit =
      detail && typeof detail === 'object' && typeof detail.active === 'boolean'
        ? detail.active
        : true;
    if (nextLit !== inputs.shelterBeaconLit) {
      inputs.shelterBeaconLit = nextLit;
      engines.shelter.sync();
      emitStatus();
    }
  };

  const onCraftFlightEnvelope = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledCraftEnvEv) return;
    lastHandledCraftEnvEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const wasHandoff = inputs.craftOrbitalHandoffReady;
    if (typeof detail.mounted === 'boolean') inputs.craftMounted = detail.mounted;
    if (typeof detail.regime === 'string') inputs.craftRegime = detail.regime;
    if (typeof detail.speedMps === 'number' && Number.isFinite(detail.speedMps)) {
      inputs.craftSpeedMps = Math.max(0, detail.speedMps);
    }
    if (typeof detail.airDensity === 'number' && Number.isFinite(detail.airDensity)) {
      inputs.craftAirDensity = Math.max(0, Math.min(4, detail.airDensity));
    }
    if (typeof detail.rcsAuthority === 'number' && Number.isFinite(detail.rcsAuthority)) {
      inputs.craftRcsAuthority = clamp01(detail.rcsAuthority);
    }
    if (typeof detail.orbitalHandoffReady === 'boolean') {
      inputs.craftOrbitalHandoffReady = detail.orbitalHandoffReady;
    }
    if (typeof detail.altitudeM === 'number' && Number.isFinite(detail.altitudeM)) {
      inputs.lastHeightM = detail.altitudeM;
    }
    if (detail.mounted === false) {
      inputs.soaringThermalOverride = null;
      inputs.soaringCloudOverride = null;
      inputs.soaringBankOverride = null;
    } else {
      if (typeof detail.thermalLift === 'number' && Number.isFinite(detail.thermalLift)) {
        inputs.soaringThermalOverride = clamp01(detail.thermalLift);
      }
      if (typeof detail.cloudMoisture === 'number' && Number.isFinite(detail.cloudMoisture)) {
        inputs.soaringCloudOverride = clamp01(detail.cloudMoisture);
      }
      if (typeof detail.bankRad === 'number' && Number.isFinite(detail.bankRad)) {
        inputs.soaringBankOverride = Math.max(-1.4, Math.min(1.4, detail.bankRad));
      }
    }
    engines.buildersGate.sync();
    engines.soaringWind.sync();
    const soaringSample = engines.soaringWind.sample();
    const soaringTargets = engines.soaringWind.targets;
    const soaringHasAir = !soaringTargets?.vacuumSilent && soaringSample.airDensity > 0.005;
    const inThermal = soaringHasAir && soaringSample.thermalLift >= 0.45;
    const inCloud = soaringHasAir && soaringSample.cloudMoisture >= 0.5;
    if (
      ((inThermal && !soaringWasInThermal) || (inCloud && !soaringWasInCloud)) &&
      engines.soaringWind.handle &&
      !director.getMixState().muted
    ) {
      try {
        const strength = inputs.reducedMotion
          ? 0.5
          : Math.max(0.65, soaringSample.thermalLift, soaringSample.cloudMoisture);
        engines.soaringWind.handle.triggerThermalGust(strength, soaringTargets?.bankPan ?? 0);
      } catch {
        // Isolate gust port errors.
      }
    }
    soaringWasInThermal = inThermal;
    soaringWasInCloud = inCloud;
    if (
      !wasHandoff &&
      inputs.craftOrbitalHandoffReady &&
      engines.buildersGate.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.buildersGate.handle.triggerHarmonicSurge(
          inputs.reducedMotion ? 0.55 : 0.85,
          inputs.buildersGatePan,
        );
      } catch {
        // Isolate surge port errors.
      }
    }
    emitStatus();
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledSystemSpaceEv) return;
    lastHandledSystemSpaceEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const prevProx = inputs.buildersGateProximity;
    if (
      detail.phase === 'on-ring' ||
      detail.phase === 'rim-port' ||
      detail.phase === 'launching' ||
      detail.phase === 'orbital' ||
      detail.phase === 'gate-transit'
    ) {
      inputs.buildersGatePhase = detail.phase;
    }
    if (typeof detail.cabinPressurized === 'boolean') {
      inputs.buildersGateCabinPressurized = detail.cabinPressurized;
    }
    if (typeof detail.gateProximity === 'number' && Number.isFinite(detail.gateProximity)) {
      inputs.buildersGateProximity = clamp01(detail.gateProximity);
    }
    if (typeof detail.gatePan === 'number' && Number.isFinite(detail.gatePan)) {
      inputs.buildersGatePan = Math.max(-1, Math.min(1, detail.gatePan));
    }
    if (typeof detail.railCharge === 'number' && Number.isFinite(detail.railCharge)) {
      inputs.buildersGateRailCharge = clamp01(detail.railCharge);
    }
    if (typeof detail.orbitalHush === 'number' && Number.isFinite(detail.orbitalHush)) {
      inputs.buildersGateOrbitalHush = clamp01(detail.orbitalHush);
    }
    if (detail.active === false) {
      inputs.auroraGateApproach01 = 0;
    } else if (
      typeof detail.gateApproach01 === 'number' &&
      Number.isFinite(detail.gateApproach01)
    ) {
      inputs.auroraGateApproach01 = clamp01(detail.gateApproach01);
    }
    engines.buildersGate.sync();
    engines.auroraChoir.sync();
    if (
      prevProx < 0.65 &&
      inputs.buildersGateProximity >= 0.65 &&
      engines.buildersGate.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.buildersGate.handle.triggerHarmonicSurge(
          inputs.reducedMotion ? 0.55 : 0.9,
          inputs.buildersGatePan,
        );
      } catch {
        // Isolate surge port errors.
      }
    }
    emitStatus();
  };

  const onTransitRide = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledTransitRideEv) return;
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
      inputs.maglevSpeedMps = 0;
      inputs.maglevBraking = 0;
      maglevWasMoving = false;
      maglevWasArrived = false;
      engines.maglev.sync();
      if (fireArrivalOnStop && engines.maglev.handle && !director.getMixState().muted) {
        try {
          engines.maglev.handle.triggerStationDetent(inputs.reducedMotion ? 0.55 : 0.9, 0);
        } catch {
          // Isolate detent port errors.
        }
      }
      emitStatus();
      return;
    }

    const phase = typeof ride.phase === 'string' ? ride.phase.toLowerCase() : '';
    const rimWeightless = Boolean(ride.rimWeightless);
    inputs.maglevLineMode =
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
    inputs.maglevSpeedMps = isIdleOrBoarding ? 0 : Math.max(0, rawSpeedMps);
    const progress =
      typeof ride.progress === 'number' && Number.isFinite(ride.progress)
        ? clamp01(ride.progress)
        : 0;
    const isBrakingPhase = phase === 'arriving' || phase === 'braking' || phase === 'decelerating';
    inputs.maglevBraking = isBrakingPhase ? Math.max(0.55, progress) : 0;
    inputs.maglevCabinPressurized =
      typeof ride.cabinPressurized === 'boolean' ? ride.cabinPressurized : true;

    const isArrivalPhase = phase === 'arriving' || phase === 'arrived';
    const fireOnIdleStop = phase === 'idle' && maglevWasMoving && !maglevWasArrived;
    engines.maglev.sync();
    if (
      ((isArrivalPhase && !maglevWasArrived) || fireOnIdleStop) &&
      engines.maglev.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.maglev.handle.triggerStationDetent(inputs.reducedMotion ? 0.55 : 0.9, 0);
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
    } else if (inputs.maglevSpeedMps > 0.25) {
      maglevWasArrived = false;
      maglevWasMoving = true;
    }
    emitStatus();
  };

  const onTransitRelayRepaired = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledTransitRelayEv) return;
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
    if (engines.maglev.handle && !director.getMixState().muted) {
      try {
        engines.maglev.handle.triggerStationDetent(inputs.reducedMotion ? 0.5 : 0.78, 0);
      } catch {
        // Isolate detent port errors.
      }
    }
  };

  const onDigSalvageYield = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledDigYieldEv) return;
    lastHandledDigYieldEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    inputs.excavationStratum = normalizeDigStratum(detail.stratum);
    if (
      typeof detail.depthBelowSurfaceM === 'number' &&
      Number.isFinite(detail.depthBelowSurfaceM)
    ) {
      inputs.excavationDepthM = Math.max(0, Math.min(200, detail.depthBelowSurfaceM));
    }
    const vol =
      typeof detail.excavatedVolumeM3 === 'number' && Number.isFinite(detail.excavatedVolumeM3)
        ? Math.max(0, detail.excavatedVolumeM3)
        : 1.5;
    inputs.excavationDigIntensity = clamp01(0.35 + vol * 0.14);
    excavationLastDigMs = nowMs();
    engines.excavation.sync();
    if (engines.excavation.handle && !director.getMixState().muted) {
      try {
        const strength = inputs.reducedMotion ? 0.5 : Math.max(0.55, inputs.excavationDigIntensity);
        engines.excavation.handle.triggerFractureBurst(inputs.excavationStratum, strength, 0);
      } catch {
        // Isolate fracture port errors.
      }
    }
    if (inputs.caveEnclosure > 0.25 && engines.caveDrip.handle && !director.getMixState().muted) {
      try {
        engines.caveDrip.handle.triggerRockfallRumble(
          inputs.reducedMotion ? 0.4 : Math.max(0.45, inputs.excavationDigIntensity * 0.75),
          0,
        );
      } catch {
        // Isolate rockfall port errors.
      }
    }
    emitStatus();
  };

  const onDiggingState = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledDigStateEv) return;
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
      if (!engines.excavation.handle) {
        if (inputs.unlocked) engines.excavation.ensureStarted(true);
      } else if (!director.getMixState().muted) {
        try {
          engines.excavation.handle.triggerGlassGuardPing(inputs.reducedMotion ? 0.5 : 0.85, 0);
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
    if (inputs.disposed) return;
    if (Number.isFinite(m.timeS)) {
      lastTimeS = m.timeS;
      hasSimTime = true;
    }
    if (Array.isArray(m.look) && Number.isFinite(m.look[0])) {
      inputs.listenerYawRad = m.look[0];
    }
    if (m.pos && Number.isFinite(m.pos.h)) {
      const prevHeightM = inputs.lastHeightM;
      inputs.lastPos = m.pos;
      inputs.lastHeightM = m.pos.h;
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
            if (Number.isFinite(h)) inputs.lastGroundH = h;
          } catch {
            // Keep previous groundH on height query error.
          }
        }
      };

      // Always keep terrain elevation fresh (including during flight) so AGL stays exact
      // when crossing valleys, seas, or mountains (#5013).
      refreshGroundH();
      const computeAgl = () => Math.max(0, m.pos.h - inputs.lastGroundH);
      let nextAgl = computeAgl();
      const nextOptB = isPoseInOptionBWindow(app.spec, m.pos);
      const nextSubmerged = (app.spec?.oceanFraction ?? 0.4) > 0.02 && m.pos.h < -0.25;
      if (Math.abs(nextAgl - inputs.lastAglM) >= 2) {
        inputs.lastAglM = nextAgl;
        lastBiomeOptionB = nextOptB;
        lastBiomeSubmerged = nextSubmerged;
        engines.habitat.sync();
        engines.biome.sync();
        engines.water.sync();
        engines.cylinder.sync();
        engines.volcanic.sync();
        engines.glacier.sync();
        engines.desert.sync();
        engines.shelter.sync();
        engines.buildersGate.sync();
        engines.tidalEstuary.sync();
        engines.redwoodCanopy.sync();
        engines.obsidianSteppe.sync();
        engines.coralLagoon.sync();
        engines.salarSaltflats.sync();
      } else if (nextOptB !== lastBiomeOptionB || nextSubmerged !== lastBiomeSubmerged) {
        lastBiomeOptionB = nextOptB;
        lastBiomeSubmerged = nextSubmerged;
        engines.biome.sync();
        engines.water.sync();
        engines.cylinder.sync();
        engines.volcanic.sync();
        engines.glacier.sync();
        engines.desert.sync();
        engines.shelter.sync();
        engines.buildersGate.sync();
        engines.tidalEstuary.sync();
        engines.redwoodCanopy.sync();
        engines.obsidianSteppe.sync();
        engines.coralLagoon.sync();
        engines.salarSaltflats.sync();
      } else if (Math.abs(m.pos.h - prevHeightM) >= 1) {
        engines.water.sync();
        engines.cylinder.sync();
        engines.volcanic.sync();
        engines.glacier.sync();
        engines.desert.sync();
        engines.shelter.sync();
        engines.buildersGate.sync();
        engines.tidalEstuary.sync();
        engines.redwoodCanopy.sync();
        engines.obsidianSteppe.sync();
        engines.coralLagoon.sync();
        engines.salarSaltflats.sync();
      }

      // 120 Hz-safe (>= 15 ms window) traversal velocity, surface & stride/impact cadence sync.
      // EYE_HEIGHT_M is 1.65 m; 2.15 m allows +0.50 m of slope/step jitter while staying below jump apex.
      if (prevViewPos !== null && prevViewTimeMs !== null) {
        const dtS = (now - prevViewTimeMs) / 1000;
        if (dtS >= 0.015 && dtS <= 2.0) {
          refreshGroundH();
          nextAgl = computeAgl();
          const grounded = simMode !== 'fly' && nextAgl <= 2.15;
          const surface = resolveTraversalSurfaceForPose(
            app.spec,
            m.pos,
            inputs.lastGroundH,
            nextAgl,
          );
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
            inputs.traversalSpeedMps = horizDist / dtS;
            inputs.traversalVerticalMps = dh / dtS;
            inputs.listenerVelS = ds / dtS;
            inputs.listenerVelU = du / dtS;
            inputs.listenerVelH = dh / dtS;
            const curYaw =
              Array.isArray(m.look) && Number.isFinite(m.look[0])
                ? m.look[0]
                : inputs.listenerYawRad;
            if (prevViewYawRad !== null) {
              const dYaw = Math.atan2(
                Math.sin(curYaw - prevViewYawRad),
                Math.cos(curYaw - prevViewYawRad),
              );
              inputs.traversalBankRad = Math.max(-1.1, Math.min(1.1, (dYaw / dtS) * 0.35));
            }
            inputs.traversalGrounded = grounded;
            inputs.traversalSurface = surface;
            inputs.traversalMode = classifyTraversalMode(
              simMode,
              grounded,
              inputs.traversalSpeedMps,
              inputs.traversalVerticalMps,
            );
            engines.traversal.sync();
            engines.beacons.sync();
            if (!grounded && inputs.traversalMode !== 'walk') {
              engines.soaringWind.sync();
            }
            if (engines.traversal.handle) {
              try {
                engines.traversal.handle.advanceCadence({
                  dtS,
                  horizontalSpeedMps: inputs.traversalSpeedMps,
                  verticalSpeedMps: inputs.traversalVerticalMps,
                  grounded,
                  surface,
                });
              } catch {
                // Isolate cadence/worklet port errors.
              }
            }
          } else {
            inputs.traversalSpeedMps = 0;
            inputs.traversalVerticalMps = 0;
            inputs.traversalBankRad = 0;
            inputs.listenerVelS = 0;
            inputs.listenerVelU = 0;
            inputs.listenerVelH = 0;
            engines.beacons.sync();
          }
          prevViewPos = m.pos;
          prevViewYawRad = inputs.listenerYawRad;
          prevViewTimeMs = now;
        } else if (dtS > 2.0) {
          inputs.traversalSpeedMps = 0;
          inputs.traversalVerticalMps = 0;
          inputs.traversalBankRad = 0;
          inputs.listenerVelS = 0;
          inputs.listenerVelU = 0;
          inputs.listenerVelH = 0;
          prevViewPos = m.pos;
          prevViewYawRad = inputs.listenerYawRad;
          prevViewTimeMs = now;
          engines.beacons.sync();
        }
      } else {
        refreshGroundH();
        nextAgl = computeAgl();
        const grounded = simMode !== 'fly' && nextAgl <= 2.15;
        const surface = resolveTraversalSurfaceForPose(
          app.spec,
          m.pos,
          inputs.lastGroundH,
          nextAgl,
        );
        inputs.traversalGrounded = grounded;
        inputs.traversalSurface = surface;
        inputs.traversalMode = classifyTraversalMode(simMode, grounded, 0, 0);
        prevViewPos = m.pos;
        prevViewYawRad = inputs.listenerYawRad;
        prevViewTimeMs = now;
        engines.traversal.sync();
        engines.beacons.sync();
      }
    }
  });

  const offRepairs = app.sim?.on('artificialRepairs', (m) => {
    if (inputs.disposed) return;
    repairedMask = m.repairedMask >>> 0;
  });

  const offDiscovery = app.sim?.on('discovery', () => {
    if (inputs.disposed) return;
    if (claimDiscoveryMoment(momentTracker, nowMs())) {
      triggerBloom('overlook');
    }
  });

  const offSurvey = app.sim?.on('survey', () => {
    if (inputs.disposed) return;
    if (claimDiscoveryMoment(momentTracker, nowMs())) {
      triggerBloom('horizon');
    }
  });

  const offRing = app.onRingChange?.((next) => {
    if (inputs.disposed) return;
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
    inputs.traversalSpeedMps = 0;
    inputs.traversalVerticalMps = 0;
    inputs.traversalBankRad = 0;
    engines.traversal.reset();
    inputs.stormIntensity = 0;
    inputs.stormPrecipIntensity = 0;
    inputs.stormWindMps = 0;
    inputs.stormCellDistM = 50_000;
    stormDuck = 0;
    lastAutoThunderMs = Number.NEGATIVE_INFINITY;
    inputs.stormAirDensity = engines.storm.getSpecAirDensity();
    engines.storm.reset();
    inputs.lastPos = null;
    inputs.lastAglM = 2;
    inputs.lastGroundH = 12;
    inputs.lastHeightM = 14;
    lastBiomeOptionB = false;
    lastBiomeSubmerged = false;
    inputs.listenerVelS = 0;
    inputs.listenerVelU = 0;
    inputs.listenerVelH = 0;
    engines.beacons.clearParams();
    engines.biome.reset();
    if (next.spec) {
      const nextProfile = music.setRing(ringSpecToMusicSeed(next.spec));
      const habitatRing = ringSpecToHabitatRing(next.spec);
      if (engines.habitat.handle) {
        try {
          inputs.habitatProfile = engines.habitat.handle.setRing(habitatRing);
        } catch {
          inputs.habitatProfile = habitatProfileFromRing(habitatRing);
        }
        engines.habitat.sync();
      } else {
        inputs.habitatProfile = habitatProfileFromRing(habitatRing);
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
    engines.beacons.reset();
    engines.water.reset();
    engines.cylinder.reset();
    engines.volcanic.reset();
    engines.glacier.reset();
    engines.desert.reset();
    inputs.shelterEnclosure = 0;
    inputs.shelterHearthLit = false;
    inputs.shelterHearthWarmth = 0;
    inputs.shelterMaterial = 'timber';
    inputs.shelterBeaconLit = false;
    inputs.shelterPressurized = false;
    inputs.enclosure = inputs.caveEnclosure;
    engines.shelter.reset();
    inputs.buildersGatePhase = null;
    inputs.craftMounted = false;
    inputs.craftRegime = null;
    inputs.craftSpeedMps = 0;
    inputs.craftAirDensity = null;
    inputs.craftRcsAuthority = 0;
    inputs.craftOrbitalHandoffReady = false;
    inputs.buildersGateCabinPressurized = false;
    inputs.buildersGateProximity = 0;
    inputs.buildersGatePan = 0;
    inputs.buildersGateRailCharge = 0;
    inputs.buildersGateOrbitalHush = 0;
    engines.buildersGate.reset();
    inputs.maglevLineMode = 'under-floor-tube';
    inputs.maglevSpeedMps = 0;
    inputs.maglevBraking = 0;
    inputs.maglevCabinPressurized = true;
    maglevWasArrived = false;
    maglevWasMoving = false;
    engines.maglev.reset();
    inputs.soaringThermalOverride = null;
    inputs.soaringCloudOverride = null;
    inputs.soaringBankOverride = null;
    soaringWasInThermal = false;
    soaringWasInCloud = false;
    engines.soaringWind.reset();
    inputs.excavationStratum = 'soil';
    inputs.excavationDigIntensity = 0;
    inputs.excavationDepthM = 0;
    excavationLastDigMs = Number.NEGATIVE_INFINITY;
    lastDigPanelOpen = undefined;
    engines.excavation.reset();
    inputs.caveEnclosure = 0;
    inputs.caveDepthM = 0;
    inputs.caveWetness = 0.4;
    inputs.caveThemeOverride = null;
    inputs.caveKindOverride = null;
    inputs.caveFlooded = false;
    hasUndergroundCaveAcoustics = false;
    inputs.enclosure = inputs.shelterEnclosure;
    engines.caveDrip.reset();
    inputs.auroraGateApproach01 = 0;
    inputs.prevAuroraStrength = 0;
    inputs.lastAuroraGlintMs = Number.NEGATIVE_INFINITY;
    engines.auroraChoir.reset();
    inputs.prevWetlandPresence = 0;
    inputs.lastTidalBubbleMs = Number.NEGATIVE_INFINITY;
    engines.tidalEstuary.reset();
    inputs.prevCanopyDensity = 0;
    inputs.lastRedwoodDripMs = Number.NEGATIVE_INFINITY;
    engines.redwoodCanopy.reset();
    inputs.prevSteppePresence = 0;
    inputs.lastObsidianShardMs = Number.NEGATIVE_INFINITY;
    engines.obsidianSteppe.reset();
    inputs.prevLagoonPresence = 0;
    inputs.lastCoralShrimpMs = Number.NEGATIVE_INFINITY;
    engines.coralLagoon.reset();
    inputs.prevSalarPresence = 0;
    inputs.lastSalarCrackleMs = Number.NEGATIVE_INFINITY;
    engines.salarSaltflats.reset();
    if (inputs.unlocked) {
      engines.water.ensureStarted();
      engines.cylinder.ensureStarted();
      engines.volcanic.ensureStarted();
      engines.glacier.ensureStarted();
      engines.desert.ensureStarted();
      engines.auroraChoir.ensureStarted();
      engines.tidalEstuary.ensureStarted();
      engines.redwoodCanopy.ensureStarted();
      engines.obsidianSteppe.ensureStarted();
      engines.coralLagoon.ensureStarted();
      engines.salarSaltflats.ensureStarted();
      engines.beacons.ensureStarted();
    }
    emitStatus();
  });

  const pollWorldState = (): void => {
    if (inputs.disposed) return;
    if (
      inputs.excavationDigIntensity > 0 &&
      nowMs() - excavationLastDigMs >= EXCAVATION_ACTIVITY_DECAY_MS
    ) {
      inputs.excavationDigIntensity = 0;
      engines.excavation.sync();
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
      inputs.listenerYawRad = live.look[0];
    }

    const curView = hasSimTime ? null : app.readCurrentView?.();
    const lightTimeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastTimeS;
    lightMod.lightAtInto(spec, absS(live.pos), live.pos.u, lightTimeS, lightScratch, repairedMask);

    const sunVis = Number.isFinite(lightScratch.sunVisible) ? clamp01(lightScratch.sunVisible) : 1;
    const skyLit = Number.isFinite(lightScratch.skyLight) ? clamp01(lightScratch.skyLight) : 1;
    inputs.daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);
    inputs.eclipse = skyLit >= ECLIPSE_SKY_MIN_FOR_PARAM ? clamp01(1 - sunVis) : 0;
    music.setParams({ daylight: inputs.daylight, eclipse: inputs.eclipse });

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
    inputs.lastPos = live.pos;
    inputs.lastGroundH = groundH;
    inputs.lastHeightM = live.pos.h;
    inputs.lastAglM = aglM;
    engines.habitat.sync();
    engines.biome.sync();
    engines.beacons.sync();
    engines.water.sync();
    engines.cylinder.sync();
    engines.volcanic.sync();
    engines.glacier.sync();
    engines.desert.sync();
    engines.shelter.sync();
    engines.buildersGate.sync();
    engines.maglev.sync();
    engines.soaringWind.sync();
    engines.excavation.sync();
    engines.caveDrip.sync();
    engines.auroraChoir.sync();
    engines.tidalEstuary.sync();
    engines.redwoodCanopy.sync();
    engines.obsidianSteppe.sync();
    engines.coralLagoon.sync();
    engines.salarSaltflats.sync();

    const now = nowMs();
    if (detectEclipseTransition(eclipseTracker, sunVis, skyLit, now)) {
      triggerBloom('eclipse');
      return;
    }

    const pitchRad = Number.isFinite(live.look[1]) ? live.look[1] : 0;
    const moment = evaluateEarnedMoment(momentTracker, {
      daylight: inputs.daylight,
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
    if (inputs.disposed) return;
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
        if (inputs.disposed) return;
        lightMod = l;
        lightScratch = l.createLightSample();
        worldgenMod = w;
        startPolling();
      })
      .catch((err: unknown) => {
        if (!inputs.disposed) obs.error(err, { where: 'audio-director.init' });
      });
  }

  const controller: AudioDirectorController = {
    director,
    music,
    get habitat(): HabitatAcousticsHandle | null {
      return inputs.disposed ? null : engines.habitat.handle;
    },
    get traversal(): TraversalAudioHandle | null {
      return inputs.disposed ? null : engines.traversal.handle;
    },
    get storm(): StormFrontAudioHandle | null {
      return inputs.disposed ? null : engines.storm.handle;
    },
    get biome(): BiomeAmbienceHandle | null {
      return inputs.disposed ? null : engines.biome.handle;
    },
    get beacons(): BeaconChimesHandle | null {
      return inputs.disposed ? null : engines.beacons.handle;
    },
    get water(): WaterAcousticsHandle | null {
      return inputs.disposed ? null : engines.water.handle;
    },
    get cylinder(): CylinderResonanceHandle | null {
      return inputs.disposed ? null : engines.cylinder.handle;
    },
    get volcanic(): VolcanicGeothermalHandle | null {
      return inputs.disposed ? null : engines.volcanic.handle;
    },
    get glacier(): AlpineGlacierHandle | null {
      return inputs.disposed ? null : engines.glacier.handle;
    },
    get desert(): DesertCanyonHandle | null {
      return inputs.disposed ? null : engines.desert.handle;
    },
    get shelter(): ShelterHearthHandle | null {
      return inputs.disposed ? null : engines.shelter.handle;
    },
    get buildersGate(): BuildersGateHandle | null {
      return inputs.disposed ? null : engines.buildersGate.handle;
    },
    get maglev(): TransitMaglevHandle | null {
      return inputs.disposed ? null : engines.maglev.handle;
    },
    get soaringWind(): SoaringWindHandle | null {
      return inputs.disposed ? null : engines.soaringWind.handle;
    },
    get excavation(): ExcavationBedHandle | null {
      return inputs.disposed ? null : engines.excavation.handle;
    },
    get caveDrip(): CaveDripHandle | null {
      return inputs.disposed ? null : engines.caveDrip.handle;
    },
    get auroraChoir(): AuroraChoirHandle | null {
      return inputs.disposed ? null : engines.auroraChoir.handle;
    },
    get tidalEstuary(): TidalEstuaryHandle | null {
      return inputs.disposed ? null : engines.tidalEstuary.handle;
    },
    get redwoodCanopy(): RedwoodCanopyHandle | null {
      return inputs.disposed ? null : engines.redwoodCanopy.handle;
    },
    get obsidianSteppe(): ObsidianSteppeHandle | null {
      return inputs.disposed ? null : engines.obsidianSteppe.handle;
    },
    get coralLagoon(): CoralLagoonHandle | null {
      return inputs.disposed ? null : engines.coralLagoon.handle;
    },
    get salarSaltflats(): SalarSaltflatsHandle | null {
      return inputs.disposed ? null : engines.salarSaltflats.handle;
    },
    get muted(): boolean {
      return director.getMixState().muted;
    },
    get unlocked(): boolean {
      return inputs.unlocked && !inputs.disposed;
    },
    getStatus,
    setMuted,
    toggleMute,
    triggerBloom,
    sampleNow: pollWorldState,
    unlock,
    stop(): void {
      if (inputs.disposed) return;
      inputs.disposed = true;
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
      safeCall(() => doc?.removeEventListener?.(AUDIO_SOUNDSCAPE_STATE_EVENT, onSoundscapeState));
      safeCall(() => reducedMotionMql?.removeEventListener?.('change', onReducedMotionMedia));
      for (const engine of allEngines) engine.stop();
      cachedSpec = undefined;
      cachedWorldCtx = null;
      music.stop();
      if (opts.disposeDirectorOnStop) {
        director.dispose();
      }
      safeCall(() => {
        releaseSharedContextBorrow?.();
        releaseSharedContextBorrow = null;
      });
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
