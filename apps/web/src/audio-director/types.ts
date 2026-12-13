// Pure types, constants, and deterministic helpers for `?flags=audio-director`
// (`apps/web/src/audio-director/`, Concept Sweep Lens 3 #1c).
import type {
  AcousticCue,
  AlpineGlacierHandle,
  AmbientMusicController,
  AudioDirector,
  AudioMixState,
  AuroraChoirHandle,
  BeaconChimesHandle,
  BiomeAmbienceHandle,
  BuildersGateHandle,
  CaveAcousticTheme,
  CaveDripHandle,
  CaveDripSample,
  CoralLagoonHandle,
  CylinderResonanceHandle,
  DesertCanyonHandle,
  ExcavationBedHandle,
  HabitatAcousticsHandle,
  MusicBloomKind,
  ObsidianSteppeHandle,
  RedwoodCanopyHandle,
  RingMusicProfile,
  RingMusicSeedInput,
  ShelterHearthHandle,
  SoaringWindHandle,
  StormFrontAudioHandle,
  TidalEstuaryHandle,
  TransitMaglevHandle,
  TraversalAudioHandle,
  VolcanicGeothermalHandle,
  WaterAcousticsHandle,
} from '@arcward/audio';
import type { Condition, RingSpec } from '@arcward/core';
import type { AudioDirectorAuroraChoirStatus } from './model/aurora-choir.ts';
import type { AudioDirectorBeaconStatus } from './model/beacons.ts';
import type { AudioDirectorBiomeStatus } from './model/biome.ts';
import type { AudioDirectorBuildersGateStatus } from './model/builders-gate.ts';
import type { AudioDirectorCaveDripStatus, BuildCaveDripSampleInput } from './model/cave-drip.ts';
import type { AudioDirectorCoralLagoonStatus } from './model/coral-lagoon.ts';
import type { AudioDirectorCylinderStatus } from './model/cylinder.ts';
import type { AudioDirectorDesertStatus } from './model/desert.ts';
import type { AudioDirectorExcavationStatus } from './model/excavation.ts';
import type { AudioDirectorGlacierStatus } from './model/glacier.ts';
import type { AudioDirectorHabitatStatus } from './model/habitat.ts';
import type { AudioDirectorMaglevStatus } from './model/maglev.ts';
import type { AudioDirectorObsidianSteppeStatus } from './model/obsidian-steppe.ts';
import type { AudioDirectorRedwoodCanopyStatus } from './model/redwood-canopy.ts';
import { clamp01, isPoseInOptionBWindow, ringSpecSeedUint32 } from './model/shared.ts';
import type { AudioDirectorShelterStatus } from './model/shelter.ts';
import type { AudioDirectorSoaringWindStatus } from './model/soaring-wind.ts';
import type { AudioDirectorStormStatus } from './model/storm.ts';
import { CAVE_DRIP_VACUUM_DENSITY } from './model/thresholds.ts';
import type { AudioDirectorTidalEstuaryStatus } from './model/tidal-estuary.ts';
import type { AudioDirectorTraversalStatus } from './model/traversal.ts';
import type { AudioDirectorVolcanicStatus } from './model/volcanic.ts';
import type { AudioDirectorWaterStatus } from './model/water.ts';

export * from './model/aurora-choir.ts';
export * from './model/beacons.ts';
export * from './model/biome.ts';
export * from './model/builders-gate.ts';
export * from './model/cave-drip.ts';
export * from './model/coral-lagoon.ts';
export * from './model/cylinder.ts';
export * from './model/desert.ts';
export * from './model/excavation.ts';
export * from './model/glacier.ts';
export * from './model/habitat.ts';
export * from './model/maglev.ts';
export * from './model/obsidian-steppe.ts';
export * from './model/redwood-canopy.ts';
export { clamp01, isPoseInOptionBWindow, isWorldSInOptionBWindow } from './model/shared.ts';
export * from './model/shelter.ts';
export * from './model/soaring-wind.ts';
export * from './model/storm.ts';
export { AUDIO_DIRECTOR_THRESHOLD_MIRRORS } from './model/thresholds.ts';
export * from './model/tidal-estuary.ts';
export * from './model/traversal.ts';
export * from './model/volcanic.ts';
export * from './model/water.ts';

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

/** Read-only status snapshot exposed on `AudioDirectorController.getStatus()` and status events. */
export interface AudioDirectorStatus {
  readonly active: boolean;
  readonly unlocked: boolean;
  readonly muted: boolean;
  readonly mono: boolean;
  readonly mix: AudioMixState;
  readonly musicProfile: RingMusicProfile;
  readonly lastBloom: MusicBloomKind | null;
  readonly windIntensity: number;
  readonly enclosure: number;
  readonly daylight: number;
  readonly eclipse: number;
  readonly habitat: AudioDirectorHabitatStatus;
  readonly traversal: AudioDirectorTraversalStatus;
  readonly storm: AudioDirectorStormStatus;
  readonly biome: AudioDirectorBiomeStatus;
  readonly beacons: AudioDirectorBeaconStatus;
  readonly water: AudioDirectorWaterStatus;
  readonly cylinder: AudioDirectorCylinderStatus;
  readonly volcanic: AudioDirectorVolcanicStatus;
  readonly glacier: AudioDirectorGlacierStatus;
  readonly desert: AudioDirectorDesertStatus;
  readonly shelter: AudioDirectorShelterStatus;
  readonly buildersGate: AudioDirectorBuildersGateStatus;
  readonly maglev: AudioDirectorMaglevStatus;
  readonly soaringWind: AudioDirectorSoaringWindStatus;
  readonly excavation: AudioDirectorExcavationStatus;
  readonly caveDrip: AudioDirectorCaveDripStatus;
  readonly auroraChoir: AudioDirectorAuroraChoirStatus;
  readonly tidalEstuary: AudioDirectorTidalEstuaryStatus;
  readonly redwoodCanopy: AudioDirectorRedwoodCanopyStatus;
  readonly obsidianSteppe: AudioDirectorObsidianSteppeStatus;
  readonly coralLagoon: AudioDirectorCoralLagoonStatus;
}

/** Public handle returned by `attachAudioDirector()` and registered on `window.__arcwardAudioDirector`. */
export interface AudioDirectorController {
  readonly director: AudioDirector;
  readonly music: AmbientMusicController;
  readonly habitat: HabitatAcousticsHandle | null;
  readonly traversal: TraversalAudioHandle | null;
  readonly storm: StormFrontAudioHandle | null;
  readonly biome: BiomeAmbienceHandle | null;
  readonly beacons: BeaconChimesHandle | null;
  readonly water: WaterAcousticsHandle | null;
  readonly cylinder: CylinderResonanceHandle | null;
  readonly volcanic: VolcanicGeothermalHandle | null;
  readonly glacier: AlpineGlacierHandle | null;
  readonly desert: DesertCanyonHandle | null;
  readonly shelter: ShelterHearthHandle | null;
  readonly buildersGate: BuildersGateHandle | null;
  readonly maglev: TransitMaglevHandle | null;
  readonly soaringWind: SoaringWindHandle | null;
  readonly excavation: ExcavationBedHandle | null;
  readonly caveDrip: CaveDripHandle | null;
  readonly auroraChoir: AuroraChoirHandle | null;
  readonly tidalEstuary: TidalEstuaryHandle | null;
  readonly redwoodCanopy: RedwoodCanopyHandle | null;
  readonly obsidianSteppe: ObsidianSteppeHandle | null;
  readonly coralLagoon: CoralLagoonHandle | null;
  readonly muted: boolean;
  readonly unlocked: boolean;
  getStatus(): AudioDirectorStatus;
  setMuted(muted: boolean): void;
  toggleMute(): boolean;
  triggerBloom(kind: MusicBloomKind): boolean;
  sampleNow(): void;
  unlock(): void;
  stop(): void;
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
