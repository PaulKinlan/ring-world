// Pure types, constants, and deterministic helpers for `?flags=audio-director`
// (`apps/web/src/audio-director/`, Concept Sweep Lens 3 #1c).
import type {
  AcousticCue,
  CaveAcousticTheme,
  CaveDripSample,
  RingMusicSeedInput,
} from '@arcward/audio';
import type { Condition, RingSpec } from '@arcward/core';
import type { BuildCaveDripSampleInput } from './model/cave-drip.ts';
import { clamp01, isPoseInOptionBWindow, ringSpecSeedUint32 } from './model/shared.ts';
import { CAVE_DRIP_VACUUM_DENSITY } from './model/thresholds.ts';

export {
  AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
  AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS,
  type AudioDirectorAuroraChoirStatus,
  type BuildAuroraChoirSampleInput,
  buildAuroraChoirSample,
  formatAudioDirectorAuroraChoirStatus,
  resolveAudioDirectorAuroraChoirStatus,
  resolveAuroraChoirMode,
} from './model/aurora-choir.ts';
export {
  AUDIO_DIRECTOR_BEACON_BASE_GAIN,
  AUDIO_DIRECTOR_BEACON_CELL_M,
  type AudioDirectorBeaconStatus,
  type BeaconLandmarkCandidate,
  type BuildBeaconChimeParamsInput,
  buildBeaconChimeParams,
  generateDeterministicBeaconCandidates,
  resolveAudioDirectorBeaconStatus,
  resolveNearbyBeaconChimeSources,
} from './model/beacons.ts';
export {
  AUDIO_DIRECTOR_BIOME_BASE_GAIN,
  type AudioDirectorBiomeStatus,
  type BuildBiomeAmbienceInput,
  buildBiomeAmbienceSample,
  formatAudioDirectorBiomeStatus,
  resolveAudioDirectorBiomeStatus,
} from './model/biome.ts';
export {
  AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
  type AudioDirectorBuildersGateStatus,
  type BuildBuildersGateInput,
  buildBuildersGateSample,
  formatAudioDirectorBuildersGateStatus,
  resolveAudioDirectorBuildersGateStatus,
} from './model/builders-gate.ts';
export {
  AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
  type AudioDirectorCaveDripStatus,
  type BuildCaveDripSampleInput,
  formatAudioDirectorCaveDripStatus,
  resolveAudioDirectorCaveDripStatus,
} from './model/cave-drip.ts';
export {
  AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
  AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS,
  type AudioDirectorCoralLagoonStatus,
  type BuildCoralLagoonSampleInput,
  buildCoralLagoonSample,
  formatAudioDirectorCoralLagoonStatus,
  resolveAudioDirectorCoralLagoonStatus,
  resolveCoralLagoonMode,
} from './model/coral-lagoon.ts';
export {
  AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
  type AudioDirectorCylinderStatus,
  type BuildCylinderResonanceInput,
  buildCylinderResonanceSample,
  formatAudioDirectorCylinderStatus,
  resolveAudioDirectorCylinderStatus,
} from './model/cylinder.ts';
export {
  AUDIO_DIRECTOR_DESERT_BASE_GAIN,
  type AudioDirectorDesertStatus,
  type BuildDesertCanyonInput,
  buildDesertCanyonSample,
  formatAudioDirectorDesertStatus,
  resolveAudioDirectorDesertStatus,
} from './model/desert.ts';
export type { AudioDirectorController, AudioDirectorStatus } from './model/director.ts';
export {
  AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
  type AudioDirectorExcavationStatus,
  type BuildExcavationBedSampleInput,
  buildExcavationBedSample,
  EXCAVATION_ACTIVITY_DECAY_MS,
  formatAudioDirectorExcavationStatus,
  normalizeDigStratum,
  resolveAudioDirectorExcavationStatus,
} from './model/excavation.ts';
export {
  AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
  type AudioDirectorGlacierStatus,
  type BuildAlpineGlacierInput,
  buildAlpineGlacierSample,
  formatAudioDirectorGlacierStatus,
  resolveAudioDirectorGlacierStatus,
} from './model/glacier.ts';
export {
  AUDIO_DIRECTOR_HABITAT_BASE_GAIN,
  type AudioDirectorHabitatStatus,
  deriveHabitatBiomeMix,
  ringSpecToHabitatRing,
} from './model/habitat.ts';
export {
  AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
  type AudioDirectorMaglevStatus,
  type BuildTransitMaglevInput,
  buildTransitMaglevSample,
  formatAudioDirectorMaglevStatus,
  resolveAudioDirectorMaglevStatus,
} from './model/maglev.ts';
export {
  AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS,
  AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
  type AudioDirectorObsidianSteppeStatus,
  type BuildObsidianSteppeSampleInput,
  buildObsidianSteppeSample,
  formatAudioDirectorObsidianSteppeStatus,
  resolveAudioDirectorObsidianSteppeStatus,
  resolveObsidianSteppeMode,
} from './model/obsidian-steppe.ts';
export {
  AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
  AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS,
  type AudioDirectorRedwoodCanopyStatus,
  type BuildRedwoodCanopySampleInput,
  buildRedwoodCanopySample,
  formatAudioDirectorRedwoodCanopyStatus,
  resolveAudioDirectorRedwoodCanopyStatus,
  resolveRedwoodCanopyMode,
} from './model/redwood-canopy.ts';
export {
  AUDIO_DIRECTOR_SALAR_CRACKLE_COOLDOWN_MS,
  AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
  type AudioDirectorSalarSaltflatsStatus,
  type BuildSalarSaltflatsSampleInput,
  buildSalarSaltflatsSample,
  formatAudioDirectorSalarSaltflatsStatus,
  resolveAudioDirectorSalarSaltflatsStatus,
  resolveSalarSaltflatsMode,
} from './model/salar-saltflats.ts';
export { clamp01, isPoseInOptionBWindow, isWorldSInOptionBWindow } from './model/shared.ts';
export {
  AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
  type AudioDirectorShelterStatus,
  type BuildShelterHearthInput,
  buildShelterHearthSample,
  formatAudioDirectorShelterStatus,
  resolveAudioDirectorShelterStatus,
} from './model/shelter.ts';
export {
  AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
  type AudioDirectorSoaringWindStatus,
  type BuildSoaringWindSampleInput,
  buildSoaringWindSample,
  formatAudioDirectorSoaringWindStatus,
  resolveAudioDirectorSoaringWindStatus,
} from './model/soaring-wind.ts';
export {
  AUDIO_DIRECTOR_STORM_BASE_GAIN,
  AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS,
  type AudioDirectorStormStatus,
  extractStormWeatherSample,
  type StormWeatherSnapshot,
  weatherDetailToStormIntensity,
} from './model/storm.ts';
export { AUDIO_DIRECTOR_THRESHOLD_MIRRORS } from './model/thresholds.ts';
export {
  AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS,
  AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
  type AudioDirectorTidalEstuaryStatus,
  type BuildTidalEstuarySampleInput,
  buildTidalEstuarySample,
  formatAudioDirectorTidalEstuaryStatus,
  resolveAudioDirectorTidalEstuaryStatus,
  resolveTidalEstuaryMode,
} from './model/tidal-estuary.ts';
export {
  AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN,
  type AudioDirectorTraversalStatus,
  classifyTraversalMode,
  resolveTraversalSurfaceForPose,
} from './model/traversal.ts';
export {
  AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
  type AudioDirectorVolcanicStatus,
  type BuildVolcanicGeothermalInput,
  buildVolcanicGeothermalSample,
  formatAudioDirectorVolcanicStatus,
  resolveAudioDirectorVolcanicStatus,
} from './model/volcanic.ts';
export {
  AUDIO_DIRECTOR_WATER_BASE_GAIN,
  type AudioDirectorWaterStatus,
  type BuildWaterAcousticsInput,
  buildWaterAcousticsSample,
  formatAudioDirectorWaterStatus,
  type GeneratorWaterProfile,
  resolveAudioDirectorWaterStatus,
  resolveGeneratorWaterProfile,
} from './model/water.ts';

function isCaveAcousticTheme(v: unknown): v is CaveAcousticTheme {
  return (
    v === 'karst-cenote' ||
    v === 'root-hall' ||
    v === 'ember-tube' ||
    v === 'ice-grotto' ||
    v === 'metal-vault'
  );
}

/** Canonical query flag name matching `AUDIO_DIRECTOR_FLAG` in `@arcward/audio`. */
export const AUDIO_DIRECTOR_WEB_FLAG = 'audio-director';

/** DOM CustomEvent dispatched on `document` whenever director status (mute, unlock, ring, mix) changes. */
export const AUDIO_DIRECTOR_STATUS_EVENT = 'arcward:audio-director-status';

/** Global window hook key exposing read-only status & mute controls for tools/console/WebMCP. */
export const AUDIO_DIRECTOR_GLOBAL_KEY = '__arcwardAudioDirector';

/** Collision-free keyboard shortcut (`Alt+Shift+D`) toggling master audio mute. */
export const AUDIO_DIRECTOR_MUTE_HOTKEY_CODE = 'KeyD';

/** Default light/world poll cadence in milliseconds (2 Hz, zero per-frame rAF cost). */
export const AUDIO_DIRECTOR_POLL_MS = 500;

/** Default base gain for the generative ambient music layer (scaled by `a11y.ambienceGain`). */
export const AUDIO_DIRECTOR_MUSIC_BASE_GAIN = 0.14;

/** Reference wind speed (m/s) mapping to normalized `windIntensity = 1`. */
export const WIND_INTENSITY_FULL_MPS = 24;

/** Thresholds for detecting a shadow-square eclipse onset bloom (`'eclipse'`). */
export const ECLIPSE_SUNLIT_MIN = 0.55;
export const ECLIPSE_ONSET_SUN_MAX = 0.18;
export const ECLIPSE_SKY_MIN = 0.08;
export const ECLIPSE_BLOOM_COOLDOWN_MS = 120_000;

/** Directional caption payload matching `@arcward/ui`'s `AudioCaptionCue` contract. */
export interface AudioCaptionDetail {
  readonly kind: string;
  readonly label: string;
  readonly direction: 'left' | 'center' | 'right';
  readonly pan: number;
  readonly intensity: number;
  readonly tsMs: number;
}

/** Deterministic tracker for detecting sunlit -> shadow-square eclipse onset transitions. */
export interface EclipseTracker {
  wasSunlit: boolean;
  inEclipse: boolean;
  lastEclipseBloomMs: number;
}

export function createEclipseTracker(): EclipseTracker {
  return {
    wasSunlit: false,
    inEclipse: false,
    lastEclipseBloomMs: Number.NEGATIVE_INFINITY,
  };
}

const CONDITION_AGE: Readonly<Record<Condition, number>> = {
  pristine: 0.15,
  weathered: 0.45,
  failing: 0.75,
  wrecked: 0.95,
};

/** Extracts `@arcward/audio` `RingMusicSeedInput` from a live `RingSpec` (mapping nested `star.starClass` & `condition` patina). */
export function ringSpecToMusicSeed(spec: RingSpec | null | undefined): RingMusicSeedInput | null {
  if (!spec || typeof spec !== 'object') return null;
  const age =
    typeof spec.condition === 'string' && Object.hasOwn(CONDITION_AGE, spec.condition)
      ? CONDITION_AGE[spec.condition]
      : undefined;
  return {
    seed: spec.seed,
    starClass: spec.star?.starClass,
    ringClass: spec.ringClass,
    radiusM: spec.radiusM,
    age,
  };
}

/** Maps live wind speed (m/s) to normalized `[0, 1]` ambient music wind intensity. */
export function windSpeedToIntensity(windSpeedMps: number): number {
  if (!Number.isFinite(windSpeedMps) || windSpeedMps <= 0) return 0;
  return clamp01(windSpeedMps / WIND_INTENSITY_FULL_MPS);
}

/**
 * Normalizes live `@arcward/worldgen` `CaveTheme` / `CaveKind` tokens and generator slugs
 * into `CaveAcousticTheme` (`'karst-cenote'`, `'root-hall'`, `'ember-tube'`, `'ice-grotto'`, `'metal-vault'`).
 */
export function normalizeCaveAcousticTheme(
  rawTheme: unknown,
  rawKind?: unknown,
  generatorId?: unknown,
): CaveAcousticTheme {
  if (rawKind === 'undercroft') return 'metal-vault';
  if (isCaveAcousticTheme(rawTheme)) return rawTheme;
  if (typeof rawTheme === 'string') {
    const token = rawTheme.trim().toLowerCase();
    if (token === 'undercroft' || token === 'metal-vault' || token === 'builders-undercroft') {
      return 'metal-vault';
    }
    if (token === 'ember-tube' || token === 'lava-tube') return 'ember-tube';
    if (token === 'ice-hollow' || token === 'ice-grotto' || token === 'glacier-cave') {
      return 'ice-grotto';
    }
    if (token === 'root-hall') return 'root-hall';
    if (token === 'sea-cave' || token === 'karst-cenote' || token === 'slot-cave') {
      return 'karst-cenote';
    }
  }
  if (typeof generatorId === 'string') {
    const gen = generatorId.trim().toLowerCase();
    if (
      gen === 'volcanic-caldera-v1' ||
      gen === 'obsidian-steppes-v1' ||
      gen === 'redwood-calderas-v1'
    ) {
      return 'ember-tube';
    }
    if (
      gen === 'glacial-icecap-v1' ||
      gen === 'glacial-lagoons-v1' ||
      gen === 'alpine-fjord-v1' ||
      gen === 'fist-of-god-v1'
    ) {
      return 'ice-grotto';
    }
    if (gen === 'mangrove-deltas-v1' || gen === 'cloud-forest-v1' || gen === 'terraced-garden-v1') {
      return 'root-hall';
    }
    if (gen === 'oneill-habitat-v1' || gen === 'oneill-banded-v1') {
      return 'metal-vault';
    }
  }
  return 'karst-cenote';
}

/**
 * Maps live RingSpec, pose, subterranean enclosure, depth, wetness & cave theme into an
 * Option-B-honest, vacuum-honest `CaveDripSample` (exact `0.0000` outdoors, over O'Neill Option B
 * glass bays, in airless vacuum, or on wrecked hulks).
 */
export function buildCaveDripSample(input: BuildCaveDripSampleInput): CaveDripSample {
  const spec = input.spec;
  const isWrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = isWrecked || specAirDensity <= CAVE_DRIP_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const enclosure =
    typeof input.enclosure === 'number' && Number.isFinite(input.enclosure)
      ? clamp01(input.enclosure)
      : 0;
  const depthM =
    typeof input.depthM === 'number' && Number.isFinite(input.depthM)
      ? Math.max(0, Math.min(300, input.depthM))
      : 0;
  const baseWetness =
    typeof input.wetness === 'number' && Number.isFinite(input.wetness)
      ? clamp01(input.wetness)
      : 0.4;
  const wetness = input.flooded === true ? Math.max(baseWetness, 0.85) : baseWetness;
  const theme = normalizeCaveAcousticTheme(input.caveTheme, input.caveKind, spec?.generator);
  const undercroft =
    input.caveKind === 'undercroft' || input.caveTheme === 'undercroft' || theme === 'metal-vault'
      ? 1
      : clamp01((depthM - 60) / 140);

  return {
    theme,
    enclosure: inOptionBWindow || airDensity <= 0 ? 0 : enclosure,
    wetness,
    depthM,
    undercroft,
    airDensity,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x6c4a_2e91),
  };
}

/**
 * Detects an earned shadow-square eclipse transition: the listener was previously in daylight
 * (`sunVisible >= 0.55`) and enters an eclipse (`sunVisible <= 0.18` while twilight/arch sky light
 * remains above `0.08`), guarded by a 2-minute cooldown.
 */
export function detectEclipseTransition(
  tracker: EclipseTracker,
  sunVisible: number,
  skyLight: number,
  nowMs: number,
): boolean {
  if (!tracker || typeof tracker !== 'object') return false;
  const sun = clamp01(sunVisible);
  const sky = clamp01(skyLight);
  const now = Number.isFinite(nowMs) ? nowMs : 0;

  if (Number.isFinite(tracker.lastEclipseBloomMs) && now < tracker.lastEclipseBloomMs) {
    tracker.lastEclipseBloomMs = now - ECLIPSE_BLOOM_COOLDOWN_MS;
  }

  if (sun >= ECLIPSE_SUNLIT_MIN) {
    tracker.wasSunlit = true;
    tracker.inEclipse = false;
    return false;
  }

  if (
    tracker.wasSunlit &&
    !tracker.inEclipse &&
    sun <= ECLIPSE_ONSET_SUN_MAX &&
    sky >= ECLIPSE_SKY_MIN
  ) {
    tracker.inEclipse = true;
    if (now - tracker.lastEclipseBloomMs >= ECLIPSE_BLOOM_COOLDOWN_MS) {
      tracker.lastEclipseBloomMs = now;
      return true;
    }
  }

  return false;
}

/**
 * Projects an `AcousticCue` into `@arcward/ui`'s `AUDIO_SOUNDSCAPE_CUE_EVENT` directional caption
 * format (`left` / `center` / `right`) relative to the listener's live camera yaw (`0 = +s`, `+90° = +u`).
 */
export function acousticCueToCaptionDetail(
  cue: AcousticCue,
  listenerYawRad = 0,
): AudioCaptionDetail {
  let pan = 0;
  if (typeof cue.bearingDeg === 'number' && Number.isFinite(cue.bearingDeg)) {
    const bearingRad = (cue.bearingDeg * Math.PI) / 180;
    const yaw = Number.isFinite(listenerYawRad) ? listenerYawRad : 0;
    // Camera right axis in ring-local (s, u) matches `projectDirectionPan`: (-sin(yaw), cos(yaw)).
    const ds = Math.cos(bearingRad);
    const du = Math.sin(bearingRad);
    const rawPan = -Math.sin(yaw) * ds + Math.cos(yaw) * du;
    if (Number.isFinite(rawPan)) {
      const clamped = Math.max(-1, Math.min(1, rawPan));
      pan = Math.abs(clamped) < 1e-4 ? 0 : Math.round(clamped * 100) / 100;
    }
  }

  const direction: 'left' | 'center' | 'right' =
    pan <= -0.25 ? 'left' : pan >= 0.25 ? 'right' : 'center';

  return {
    kind: `director-${cue.kind}`,
    label: cue.caption,
    direction,
    pan,
    intensity: clamp01(cue.intensity),
    tsMs: Number.isFinite(cue.timestampMs) ? cue.timestampMs : 0,
  };
}

interface KeyLikeEvent {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  composedPath?: () => unknown[];
}

function isEditableElement(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    const ce = el.getAttribute('contenteditable');
    if (ce !== null && ce !== 'false') return true;
  }
  return false;
}

function hasBlockingUiState(doc: Pick<Document, 'querySelector'> | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
    if (doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null) return true;
  } catch {
    return false;
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+D` master mute toggle against IME composition, key repeat,
 * Ctrl/Meta combos, editable controls (including Shadow DOM `composedPath()`), open modals,
 * and Clean View (`.aw-ui.aw-clean`).
 */
export function shouldToggleAudioDirectorMute(
  ev: KeyLikeEvent,
  doc?: Pick<Document, 'querySelector'> | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== AUDIO_DIRECTOR_MUTE_HOTKEY_CODE) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;

  if (isEditableElement(ev.target)) return false;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isEditableElement(path[i])) return false;
      }
    } catch {
      // Ignore synthetic event path failures.
    }
  }
  if (hasBlockingUiState(doc)) return false;
  return true;
}
