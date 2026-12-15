// Pure state, persistence, acoustic environment classification, AudioDirector bridge syncing,
// and hotkey guards for the lazy `?flags=sound-mixer` feature.
import {
  type AudioBusCategory,
  DEFAULT_CATEGORY_GAINS,
  DEFAULT_MASTER_VOLUME,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { inheritEntry } from '@arcward/worldgen';
import { type AudioA11yPreferences, DEFAULT_AUDIO_A11Y_PREFERENCES } from '../audio/a11y-bridge.ts';

/** LocalStorage key persisting user sound mixer settings. */
export const SOUND_MIXER_STORAGE_KEY = 'arcward.soundmixer.v1';
/** Maximum persisted mixer JSON payload size accepted before `JSON.parse`. */
export const MAX_SOUND_MIXER_STORAGE_BYTES = 4_096;
/** CustomEvent name emitted on `document` whenever mixer state or open status changes. */
export const SOUND_MIXER_EVENT = 'arcward:sound-mixer';
/** A11y settings events (matching `@arcward/ui` constants without eager UI import). */
export const A11Y_SETTINGS_EVENT_NAME = 'arcward:a11y-settings';
export const A11Y_SETTINGS_CHANGE_EVENT_NAME = 'arcward:a11y-settings-change';
/** AudioDirector status event name (`apps/web/src/audio-director/types.ts`). */
export const AUDIO_DIRECTOR_STATUS_EVENT_NAME = 'arcward:audio-director-status';
/** Global window hook key exposing the live AudioDirector controller when mounted. */
export const AUDIO_DIRECTOR_GLOBAL_KEY = '__arcwardAudioDirector';

export type SoundMixerChannelId = 'master' | 'music' | 'habitat' | 'movement' | 'weather';

export interface SoundMixerChannelDef {
  readonly id: SoundMixerChannelId;
  readonly label: string;
  readonly categories: readonly Exclude<AudioBusCategory, 'ui'>[];
}

export const SOUND_MIXER_CHANNELS: readonly SoundMixerChannelDef[] = Object.freeze([
  { id: 'master', label: 'Master', categories: [] },
  { id: 'music', label: 'Ambient Music', categories: ['ambience', 'echoStones', 'stings'] },
  { id: 'habitat', label: 'Habitat & Birds', categories: ['soundscape', 'fauna'] },
  { id: 'movement', label: 'Footsteps & Craft', categories: ['footsteps', 'craft'] },
  { id: 'weather', label: 'Storms & Wind', categories: ['weather'] },
]);

export type SoundMixerPresetId =
  | 'balanced'
  | 'nature'
  | 'calm'
  | 'flight'
  | 'volcanic'
  | 'glacial'
  | 'shelter'
  | 'orbital'
  | 'silent';

export type SoundMixerPresetSelection = SoundMixerPresetId | 'custom';

export interface SoundMixerPresetDef {
  readonly id: SoundMixerPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly muted?: boolean;
  readonly gains: Readonly<Record<SoundMixerChannelId, number>>;
}

export const SOUND_MIXER_PRESETS: readonly SoundMixerPresetDef[] = Object.freeze([
  {
    id: 'balanced',
    label: 'Explorer Balanced',
    shortLabel: 'Balanced',
    description: 'Reference mix across music, habitat, traversal, and weather',
    gains: Object.freeze({
      master: 0.85,
      music: 0.75,
      habitat: 0.85,
      movement: 0.85,
      weather: 0.8,
    }),
  },
  {
    id: 'nature',
    label: 'Nature Focus',
    shortLabel: 'Nature',
    description: 'Rich habitat, birds, water, and living weather with softer music',
    gains: Object.freeze({
      master: 0.9,
      music: 0.45,
      habitat: 1.0,
      movement: 0.55,
      weather: 0.95,
    }),
  },
  {
    id: 'calm',
    label: 'Calm Ambient',
    shortLabel: 'Calm',
    description: 'Gentle reduced-volume ambience and music for quiet exploration',
    gains: Object.freeze({
      master: 0.5,
      music: 0.72,
      habitat: 0.62,
      movement: 0.3,
      weather: 0.4,
    }),
  },
  {
    id: 'flight',
    label: 'Cinematic Flight',
    shortLabel: 'Flight',
    description: 'Sweeping airflow, horizon music, and wide atmospheric presence',
    gains: Object.freeze({
      master: 0.9,
      music: 0.78,
      habitat: 0.75,
      movement: 0.62,
      weather: 0.92,
    }),
  },
  {
    id: 'volcanic',
    label: 'Volcanic Caldera',
    shortLabel: 'Volcanic',
    description: 'Deep geothermal sub-tremor, fumarole steam hiss, and dynamic weather',
    gains: Object.freeze({
      master: 0.92,
      music: 0.42,
      habitat: 1.0,
      movement: 0.65,
      weather: 0.88,
    }),
  },
  {
    id: 'glacial',
    label: 'Glacial Sanctuary',
    shortLabel: 'Glacial',
    description: 'Crystalline spindrift wind, resonant ice-shelf creaks, and serene music',
    gains: Object.freeze({
      master: 0.82,
      music: 0.7,
      habitat: 0.92,
      movement: 0.45,
      weather: 0.78,
    }),
  },
  {
    id: 'shelter',
    label: 'Shelter Hearth',
    shortLabel: 'Shelter',
    description:
      'Warm M5 timber hearth embers with softly muffled exterior storm and quiet footsteps',
    gains: Object.freeze({
      master: 0.86,
      music: 0.58,
      habitat: 0.96,
      movement: 0.52,
      weather: 0.48,
    }),
  },
  {
    id: 'orbital',
    label: 'Orbital Cabin',
    shortLabel: 'Orbital',
    description: 'Serene M6 celestial Builders Gate choir and pressurized cabin hush',
    gains: Object.freeze({
      master: 0.84,
      music: 0.94,
      habitat: 0.68,
      movement: 0.35,
      weather: 0.25,
    }),
  },
  {
    id: 'silent',
    label: 'Silent',
    shortLabel: 'Silent',
    description: 'Mutes all acoustic buses cleanly with one click',
    muted: true,
    gains: Object.freeze({
      master: 0,
      music: 0,
      habitat: 0,
      movement: 0,
      weather: 0,
    }),
  },
]);

export interface SoundMixerState {
  readonly master: number;
  readonly music: number;
  readonly habitat: number;
  readonly movement: number;
  readonly weather: number;
  readonly mono: boolean;
  readonly muted: boolean;
  readonly preset: SoundMixerPresetSelection;
}

export const DEFAULT_SOUND_MIXER_STATE: Readonly<SoundMixerState> = Object.freeze({
  master: 0.85,
  music: 0.75,
  habitat: 0.85,
  movement: 0.85,
  weather: 0.8,
  mono: false,
  muted: false,
  preset: 'balanced',
});

export type AcousticEnvironmentKind = 'open-ring' | 'oneill-hall' | 'vacuum' | 'wrecked';

export type SoundMixerAtmosphereMode = 'atmospheric' | 'vacuum' | 'wrecked';

export type SoundMixerStripKind = 'open-ring' | 'continuous-land' | 'land-strip' | 'window-strip';

export interface SoundMixerPoseLike {
  readonly ts0?: number;
  readonly s?: number;
  readonly u?: number;
  readonly h?: number;
}

export interface SoundMixerHabitatStatus {
  readonly atmosphereMode: SoundMixerAtmosphereMode;
  readonly atmosphereLabel: string;
  readonly isSilent: boolean;
  readonly isWrecked: boolean;
  readonly stripKind: SoundMixerStripKind;
  readonly stripLabel: string;
  readonly zoneStatusLabel: string;
  readonly inOptionBWindow: boolean;
  readonly bandPairs: number;
  readonly stripNumber: number;
  readonly environmentKind: AcousticEnvironmentKind;
}

export interface SoundMixerGeneratorSoundscape {
  readonly generatorId: string;
  readonly profileLabel: string;
  readonly layers: readonly string[];
  readonly mutedReason: string | null;
}

export interface SoundMixerSnapshotInput {
  readonly state: SoundMixerState;
  readonly environment: AcousticEnvironmentBadge;
  readonly habitatStatus: SoundMixerHabitatStatus;
  readonly soundscape: SoundMixerGeneratorSoundscape;
  readonly telemetry: readonly SoundMixerEngineChip[];
}

export interface AcousticEnvironmentBadge {
  readonly kind: AcousticEnvironmentKind;
  readonly label: string;
  readonly shortLabel: string;
  readonly detail: string;
}

/** Structural bridge to `window.__arcwardAudioDirector`. */
export interface AudioDirectorBridgeLike {
  readonly muted?: boolean;
  setMuted?(muted: boolean): void;
  getStatus?(): Record<string, unknown> | null;
  readonly director?: {
    setMasterVolume?(volume: number): void;
    setCategoryGain?(category: string, gain: number): void;
    setMono?(mono: boolean): void;
    setMuted?(muted: boolean): void;
  };
}

export type SoundMixerEngineChipId =
  | 'habitat'
  | 'traversal'
  | 'storm'
  | 'shelter'
  | 'builders-gate'
  | 'transit'
  | 'soaring'
  | 'excavation'
  | 'cave-drip'
  | 'aurora-choir'
  | 'tidal-estuary'
  | 'redwood-canopy'
  | 'obsidian-steppe'
  | 'coral-lagoon'
  | 'salar-saltflats'
  | 'mute';

export interface SoundMixerEngineChip {
  readonly id: SoundMixerEngineChipId;
  readonly label: string;
  readonly active: boolean;
  readonly detail: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function clamp01(v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const clamped = Math.max(0, Math.min(1, Math.round(v * 100) / 100));
  return clamped === 0 ? 0 : clamped;
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function ownRecord(
  obj: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  if (!obj || !Object.hasOwn(obj, key)) return null;
  const val = obj[key];
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

/**
 * Overflow-safe circumferential coordinate in `[0, circumferenceM)` using `TILE_BASE_M = 64`
 * so huge tile indices (`ts0 = 1e307`) never produce `Infinity`/`NaN` strip labels.
 */
export function wrapSoundMixerAbsS(
  pos: SoundMixerPoseLike | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * 64 + s;
  if (Number.isFinite(raw)) {
    const w = ((raw % circumferenceM) + circumferenceM) % circumferenceM;
    return !Number.isFinite(w) || w === 0 ? 0 : w;
  }
  const tilesPerRing = circumferenceM / 64;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? ((ts0 % tilesPerRing) + tilesPerRing) % tilesPerRing
      : 0;
  const wrappedS = ((s % circumferenceM) + circumferenceM) % circumferenceM;
  const combined =
    (((wrappedTs0 * 64 + wrappedS) % circumferenceM) + circumferenceM) % circumferenceM;
  return !Number.isFinite(combined) || combined === 0 ? 0 : combined;
}

/** Matches channel gains against curated presets (within 0.01 rounding tolerance) or returns `'custom'`. */
export function detectSoundMixerPreset(
  gains: Pick<SoundMixerState, SoundMixerChannelId>,
): SoundMixerPresetSelection {
  for (const preset of SOUND_MIXER_PRESETS) {
    const g = preset.gains;
    if (
      Math.abs(gains.master - g.master) <= 0.011 &&
      Math.abs(gains.music - g.music) <= 0.011 &&
      Math.abs(gains.habitat - g.habitat) <= 0.011 &&
      Math.abs(gains.movement - g.movement) <= 0.011 &&
      Math.abs(gains.weather - g.weather) <= 0.011
    ) {
      return preset.id;
    }
  }
  return 'custom';
}

/** Returns the preset definition for a preset ID, or `null` if unknown. */
export function getSoundMixerPreset(id: string): SoundMixerPresetDef | null {
  for (const preset of SOUND_MIXER_PRESETS) {
    if (preset.id === id) return preset;
  }
  return null;
}

/** Applies one of the 5 curated 1-click acoustic presets while preserving mono and syncing mute cleanly. */
export function applySoundMixerPreset(
  current: SoundMixerState,
  presetId: SoundMixerPresetId,
): SoundMixerState {
  const def = getSoundMixerPreset(presetId);
  if (!def) return normalizeSoundMixerState(current);
  return {
    master: def.gains.master,
    music: def.gains.music,
    habitat: def.gains.habitat,
    movement: def.gains.movement,
    weather: def.gains.weather,
    mono: current.mono,
    muted: def.muted === true,
    preset: def.id,
  };
}

/** Normalizes arbitrary persisted or patched mixer state into safe `[0, 1]` bounds. */
export function normalizeSoundMixerState(raw: unknown): SoundMixerState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SOUND_MIXER_STATE };
  }
  const r = raw as Record<string, unknown>;
  const master = clamp01(ownProp(r, 'master'), DEFAULT_SOUND_MIXER_STATE.master);
  const music = clamp01(ownProp(r, 'music'), DEFAULT_SOUND_MIXER_STATE.music);
  const habitat = clamp01(ownProp(r, 'habitat'), DEFAULT_SOUND_MIXER_STATE.habitat);
  const movement = clamp01(ownProp(r, 'movement'), DEFAULT_SOUND_MIXER_STATE.movement);
  const weather = clamp01(ownProp(r, 'weather'), DEFAULT_SOUND_MIXER_STATE.weather);
  const monoVal = ownProp(r, 'mono');
  const mutedVal = ownProp(r, 'muted');
  return {
    master,
    music,
    habitat,
    movement,
    weather,
    mono: typeof monoVal === 'boolean' ? monoVal : DEFAULT_SOUND_MIXER_STATE.mono,
    muted: typeof mutedVal === 'boolean' ? mutedVal : DEFAULT_SOUND_MIXER_STATE.muted,
    preset: detectSoundMixerPreset({ master, music, habitat, movement, weather }),
  };
}

/** Extracts live active audio-engine status chips from AudioDirector status or bridge snapshot. */
export function extractDirectorTelemetry(
  status: Record<string, unknown> | null | undefined,
  mixerMuted: boolean,
): readonly SoundMixerEngineChip[] {
  const s = status && typeof status === 'object' && !Array.isArray(status) ? status : null;
  const habitatObj = ownRecord(s, 'habitat');
  const traversalObj = ownRecord(s, 'traversal');
  const stormObj = ownRecord(s, 'storm');
  const shelterObj = ownRecord(s, 'shelter');
  const gateObj = ownRecord(s, 'buildersGate');
  const maglevObj = ownRecord(s, 'maglev');
  const soaringObj = ownRecord(s, 'soaringWind');
  const excavationObj = ownRecord(s, 'excavation');
  const caveDripObj = ownRecord(s, 'caveDrip');
  const auroraChoirObj = ownRecord(s, 'auroraChoir');
  const tidalEstuaryObj = ownRecord(s, 'tidalEstuary');
  const redwoodCanopyObj = ownRecord(s, 'redwoodCanopy');
  const obsidianSteppeObj = ownRecord(s, 'obsidianSteppe');
  const coralLagoonObj = ownRecord(s, 'coralLagoon');
  const salarSaltflatsObj = ownRecord(s, 'salarSaltflats');

  const habitatActive = habitatObj?.active === true;
  const rt60 =
    typeof habitatObj?.rt60S === 'number' && Number.isFinite(habitatObj.rt60S)
      ? habitatObj.rt60S
      : null;
  const habitatDetail = habitatActive
    ? habitatObj?.isEnclosedCylinder === true && rt60 !== null
      ? `FDN ${rt60.toFixed(1)}s`
      : 'Active'
    : 'Standby';

  const traversalActive = traversalObj?.active === true;
  const traversalMode = typeof traversalObj?.mode === 'string' ? traversalObj.mode : '';
  const traversalDetail = traversalActive ? traversalMode || 'Active' : 'Standby';

  const stormActive = stormObj?.active === true;
  const stormKind = typeof stormObj?.precipitation === 'string' ? stormObj.precipitation : '';
  const stormInt =
    typeof stormObj?.intensity === 'number' && Number.isFinite(stormObj.intensity)
      ? stormObj.intensity
      : 0;
  const stormDetail = stormActive
    ? stormInt > 0.01
      ? `${stormKind || 'rain'} ${Math.round(stormInt * 100)}%`
      : 'Calm'
    : 'Standby';

  const shelterEnc =
    typeof shelterObj?.enclosure === 'number' && Number.isFinite(shelterObj.enclosure)
      ? Math.max(0, Math.min(1, shelterObj.enclosure))
      : 0;
  const shelterActive = shelterObj?.active === true && shelterEnc > 0.02;
  const shelterHearthLit = shelterObj?.hearthLit === true;
  const shelterPressurized = shelterObj?.pressurized === true;
  const shelterDetail = shelterActive
    ? shelterHearthLit
      ? `Hearth ${Math.round(shelterEnc * 100)}%`
      : shelterPressurized
        ? `Dome ${Math.round(shelterEnc * 100)}%`
        : `Enclosed ${Math.round(shelterEnc * 100)}%`
    : 'Standby';

  const rawGateProx = gateObj?.gateProximity ?? gateObj?.proximity;
  const gateProx =
    typeof rawGateProx === 'number' && Number.isFinite(rawGateProx)
      ? Math.max(0, Math.min(1, rawGateProx))
      : 0;
  const gateHush =
    typeof gateObj?.orbitalHush === 'number' && Number.isFinite(gateObj.orbitalHush)
      ? Math.max(0, Math.min(1, gateObj.orbitalHush))
      : 0;
  const gateActive = gateObj?.active === true && (gateProx > 0.05 || gateHush > 0.05);
  const gatePhase = typeof gateObj?.phase === 'string' && gateObj.phase ? gateObj.phase : '';
  const gateDetail = gateActive
    ? gatePhase && gatePhase !== 'idle'
      ? `Gate ${gatePhase}`
      : gateHush > 0.15
        ? 'Orbital Hush'
        : `Gate ${Math.round(gateProx * 100)}%`
    : 'Standby';

  const maglevSpeed =
    typeof maglevObj?.speedMps === 'number' && Number.isFinite(maglevObj.speedMps)
      ? Math.max(0, maglevObj.speedMps)
      : 0;
  const maglevActive = maglevObj?.active === true && maglevSpeed > 0.25;
  const maglevDetail = maglevActive ? `${Math.round(maglevSpeed)} m/s` : 'Standby';

  const rawSoaringSpeed = soaringObj?.airspeedMps ?? soaringObj?.speedMps;
  const soaringSpeed =
    typeof rawSoaringSpeed === 'number' && Number.isFinite(rawSoaringSpeed)
      ? Math.max(0, rawSoaringSpeed)
      : 0;
  const soaringThermal =
    soaringObj?.inThermal === true ||
    (typeof soaringObj?.thermalLift === 'number' &&
      Number.isFinite(soaringObj.thermalLift) &&
      soaringObj.thermalLift >= 0.45);
  const soaringCloud =
    soaringObj?.inCloud === true ||
    (typeof soaringObj?.cloudMoisture === 'number' &&
      Number.isFinite(soaringObj.cloudMoisture) &&
      soaringObj.cloudMoisture >= 0.5);
  const soaringVacuumSilent = soaringObj?.vacuumSilent === true;
  const soaringActive =
    soaringObj?.active === true &&
    !soaringVacuumSilent &&
    (soaringThermal || soaringCloud || soaringSpeed > 20);
  const soaringDetail = soaringActive
    ? soaringThermal
      ? 'Thermal'
      : soaringCloud
        ? 'Cloud'
        : `${Math.round(soaringSpeed)} m/s`
    : 'Standby';

  const excIntensity =
    typeof excavationObj?.digIntensity === 'number' && Number.isFinite(excavationObj.digIntensity)
      ? Math.max(0, Math.min(1, excavationObj.digIntensity))
      : 0;
  const excActive = excavationObj?.active === true && excIntensity > 0.01;
  const excStratumRaw = typeof excavationObj?.stratum === 'string' ? excavationObj.stratum : 'soil';
  const excStratumLabel =
    excStratumRaw === 'builderAlloy' || excStratumRaw === 'builder-alloy'
      ? 'Alloy'
      : excStratumRaw === 'basalt'
        ? 'Basalt'
        : excStratumRaw === 'calcite'
          ? 'Calcite'
          : 'Soil';
  const excDetail = excActive ? `${excStratumLabel} ${Math.round(excIntensity * 100)}%` : 'Standby';

  const caveEnc =
    typeof caveDripObj?.enclosure === 'number' && Number.isFinite(caveDripObj.enclosure)
      ? Math.max(0, Math.min(1, caveDripObj.enclosure))
      : 0;
  const caveVacuumSilent = caveDripObj?.vacuumSilent === true;
  const caveInWindow = caveDripObj?.inOptionBWindow === true;
  const caveActive =
    caveDripObj?.active === true && !caveVacuumSilent && !caveInWindow && caveEnc > 0.05;
  const caveThemeRaw = typeof caveDripObj?.theme === 'string' ? caveDripObj.theme : 'karst-cenote';
  const caveUndercroft =
    typeof caveDripObj?.undercroft === 'number' &&
    Number.isFinite(caveDripObj.undercroft) &&
    caveDripObj.undercroft >= 0.6;
  const caveThemeLabel =
    caveThemeRaw === 'metal-vault' || caveUndercroft
      ? 'Undercroft'
      : caveThemeRaw === 'ice-grotto'
        ? 'Ice Grotto'
        : caveThemeRaw === 'ember-tube'
          ? 'Ember Tube'
          : caveThemeRaw === 'root-hall'
            ? 'Root Hall'
            : 'Karst';
  const caveDetail = caveActive ? `${caveThemeLabel} ${Math.round(caveEnc * 100)}%` : 'Standby';

  const auroraVacuumSilent = auroraChoirObj?.vacuumSilent === true;
  const auroraChoirLevel =
    typeof auroraChoirObj?.choirLevel === 'number' && Number.isFinite(auroraChoirObj.choirLevel)
      ? Math.max(0, auroraChoirObj.choirLevel)
      : 0;
  const auroraIntensity =
    typeof auroraChoirObj?.auroraIntensity === 'number' &&
    Number.isFinite(auroraChoirObj.auroraIntensity)
      ? Math.max(0, Math.min(1, auroraChoirObj.auroraIntensity))
      : 0;
  const auroraEclipse =
    typeof auroraChoirObj?.eclipseDepth === 'number' && Number.isFinite(auroraChoirObj.eclipseDepth)
      ? Math.max(0, Math.min(1, auroraChoirObj.eclipseDepth))
      : 0;
  const auroraActive =
    auroraChoirObj?.active === true &&
    !auroraVacuumSilent &&
    (auroraChoirLevel > 0.005 || auroraIntensity > 0.05 || auroraEclipse > 0.05);
  const auroraModeRaw =
    typeof auroraChoirObj?.mode === 'string' ? auroraChoirObj.mode : 'polar-curtain';
  const auroraModeLabel =
    auroraModeRaw === 'eclipse-corona'
      ? 'Eclipse Corona'
      : auroraModeRaw === 'relay-harmonic'
        ? 'Relay Harmonic'
        : auroraModeRaw === 'fjord-phosphor'
          ? 'Fjord Phosphor'
          : 'Polar Curtain';
  const auroraSkylight = auroraChoirObj?.inOptionBWindow === true ? ' · Skylight' : '';
  const auroraDetail = auroraActive ? `${auroraModeLabel}${auroraSkylight}` : 'Standby';

  const tidalPresence =
    typeof tidalEstuaryObj?.wetlandPresence === 'number' &&
    Number.isFinite(tidalEstuaryObj.wetlandPresence)
      ? Math.max(0, Math.min(1, tidalEstuaryObj.wetlandPresence))
      : 0;
  const tidalSilent =
    tidalEstuaryObj?.vacuumSilent === true ||
    tidalEstuaryObj?.optionBSilent === true ||
    tidalEstuaryObj?.inOptionBWindow === true;
  const tidalActive = tidalEstuaryObj?.active === true && !tidalSilent && tidalPresence > 0.05;
  const tidalModeRaw =
    typeof tidalEstuaryObj?.mode === 'string' ? tidalEstuaryObj.mode : 'mangrove-delta';
  const tidalModeLabel =
    tidalModeRaw === 'tidal-flats'
      ? 'Tidal Flats'
      : tidalModeRaw === 'salt-marsh'
        ? 'Salt Marsh'
        : tidalModeRaw === 'cenote-basin'
          ? 'Cenote Basin'
          : 'Mangrove';
  const tidalDetail = tidalActive
    ? `${tidalModeLabel} ${Math.round(tidalPresence * 100)}%`
    : 'Standby';

  const redwoodDensity =
    typeof redwoodCanopyObj?.canopyDensity === 'number' &&
    Number.isFinite(redwoodCanopyObj.canopyDensity)
      ? Math.max(0, Math.min(1, redwoodCanopyObj.canopyDensity))
      : 0;
  const redwoodSilent =
    redwoodCanopyObj?.vacuumSilent === true ||
    redwoodCanopyObj?.optionBSilent === true ||
    redwoodCanopyObj?.inOptionBWindow === true;
  const redwoodActive =
    redwoodCanopyObj?.active === true && !redwoodSilent && redwoodDensity > 0.05;
  const redwoodModeRaw =
    typeof redwoodCanopyObj?.mode === 'string' ? redwoodCanopyObj.mode : 'redwood-grove';
  const redwoodModeLabel =
    redwoodModeRaw === 'cloud-canopy'
      ? 'Cloud Canopy'
      : redwoodModeRaw === 'mist-ravine'
        ? 'Mist Ravine'
        : redwoodModeRaw === 'timber-ridge'
          ? 'Timber Ridge'
          : 'Redwood Grove';
  const redwoodDetail = redwoodActive
    ? `${redwoodModeLabel} ${Math.round(redwoodDensity * 100)}%`
    : 'Standby';

  const obsidianPresence =
    typeof obsidianSteppeObj?.steppePresence === 'number' &&
    Number.isFinite(obsidianSteppeObj.steppePresence)
      ? Math.max(0, Math.min(1, obsidianSteppeObj.steppePresence))
      : 0;
  const obsidianSilent =
    obsidianSteppeObj?.vacuumSilent === true ||
    obsidianSteppeObj?.optionBSilent === true ||
    obsidianSteppeObj?.inOptionBWindow === true;
  const obsidianActive =
    obsidianSteppeObj?.active === true && !obsidianSilent && obsidianPresence > 0.05;
  const obsidianModeRaw =
    typeof obsidianSteppeObj?.mode === 'string' ? obsidianSteppeObj.mode : 'basalt-harp';
  const obsidianModeLabel =
    obsidianModeRaw === 'obsidian-plain'
      ? 'Obsidian Plain'
      : obsidianModeRaw === 'sea-stack'
        ? 'Sea Stack'
        : obsidianModeRaw === 'mesa-rim'
          ? 'Mesa Rim'
          : 'Basalt Harp';
  const obsidianDetail = obsidianActive
    ? `${obsidianModeLabel} ${Math.round(obsidianPresence * 100)}%`
    : 'Standby';

  const coralPresence =
    typeof coralLagoonObj?.lagoonPresence === 'number' &&
    Number.isFinite(coralLagoonObj.lagoonPresence)
      ? Math.max(0, Math.min(1, coralLagoonObj.lagoonPresence))
      : 0;
  const coralSilent =
    coralLagoonObj?.vacuumSilent === true ||
    coralLagoonObj?.optionBSilent === true ||
    coralLagoonObj?.inOptionBWindow === true;
  const coralActive = coralLagoonObj?.active === true && !coralSilent && coralPresence > 0.05;
  const coralModeRaw =
    typeof coralLagoonObj?.mode === 'string' ? coralLagoonObj.mode : 'atoll-reef';
  const coralModeLabel =
    coralModeRaw === 'kelp-cove'
      ? 'Kelp Cove'
      : coralModeRaw === 'tide-pool'
        ? 'Tide Pool'
        : coralModeRaw === 'biolum-shoal'
          ? 'Biolum Shoal'
          : 'Atoll Reef';
  const coralDetail = coralActive
    ? `${coralModeLabel} ${Math.round(coralPresence * 100)}%`
    : 'Standby';

  const salarPresence =
    typeof salarSaltflatsObj?.salarPresence === 'number' &&
    Number.isFinite(salarSaltflatsObj.salarPresence)
      ? Math.max(0, Math.min(1, salarSaltflatsObj.salarPresence))
      : 0;
  const salarSilent =
    salarSaltflatsObj?.vacuumSilent === true ||
    salarSaltflatsObj?.optionBSilent === true ||
    salarSaltflatsObj?.inOptionBWindow === true;
  const salarActive = salarSaltflatsObj?.active === true && !salarSilent && salarPresence > 0.05;
  const salarModeRaw =
    typeof salarSaltflatsObj?.mode === 'string' ? salarSaltflatsObj.mode : 'mirror-basin';
  const salarModeLabel =
    salarModeRaw === 'polygon-crust'
      ? 'Polygon Crust'
      : salarModeRaw === 'brine-terrace'
        ? 'Brine Terrace'
        : salarModeRaw === 'halite-spire'
          ? 'Halite Spire'
          : 'Mirror Basin';
  const salarDetail = salarActive
    ? `${salarModeLabel} ${Math.round(salarPresence * 100)}%`
    : 'Standby';

  const mutedField = s ? ownProp(s, 'muted') : undefined;
  const isMuted = typeof mutedField === 'boolean' ? mutedField || mixerMuted : mixerMuted;

  return [
    { id: 'habitat', label: 'Habitat Reverb', active: habitatActive, detail: habitatDetail },
    { id: 'traversal', label: 'Traversal', active: traversalActive, detail: traversalDetail },
    { id: 'storm', label: 'Storm Front', active: stormActive, detail: stormDetail },
    { id: 'shelter', label: 'Shelter Hearth', active: shelterActive, detail: shelterDetail },
    { id: 'builders-gate', label: 'Builders Gate', active: gateActive, detail: gateDetail },
    { id: 'transit', label: 'Maglev Transit', active: maglevActive, detail: maglevDetail },
    { id: 'soaring', label: 'Soaring Wind', active: soaringActive, detail: soaringDetail },
    { id: 'excavation', label: 'Excavation', active: excActive, detail: excDetail },
    { id: 'cave-drip', label: 'Cavern Acoustics', active: caveActive, detail: caveDetail },
    { id: 'aurora-choir', label: 'Aurora Choir', active: auroraActive, detail: auroraDetail },
    { id: 'tidal-estuary', label: 'Tidal Estuary', active: tidalActive, detail: tidalDetail },
    { id: 'redwood-canopy', label: 'Redwood Canopy', active: redwoodActive, detail: redwoodDetail },
    {
      id: 'obsidian-steppe',
      label: 'Obsidian Steppe',
      active: obsidianActive,
      detail: obsidianDetail,
    },
    {
      id: 'coral-lagoon',
      label: 'Coral Lagoon',
      active: coralActive,
      detail: coralDetail,
    },
    {
      id: 'salar-saltflats',
      label: 'Salar Salt Flats',
      active: salarActive,
      detail: salarDetail,
    },
    {
      id: 'mute',
      label: isMuted ? 'Master Muted' : 'Master Live',
      active: isMuted,
      detail: isMuted ? 'Muted' : 'Live',
    },
  ];
}

/** Loads persisted mixer settings from `localStorage`, tolerating unavailable or malformed storage. */
export function loadSoundMixerState(storage?: StorageLike | null): SoundMixerState {
  if (!storage || typeof storage.getItem !== 'function') {
    return { ...DEFAULT_SOUND_MIXER_STATE };
  }
  try {
    const raw = storage.getItem(SOUND_MIXER_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw || raw.length > MAX_SOUND_MIXER_STORAGE_BYTES) {
      return { ...DEFAULT_SOUND_MIXER_STATE };
    }
    return normalizeSoundMixerState(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SOUND_MIXER_STATE };
  }
}

/** Persists mixer settings safely (swallows QuotaExceededError / private browsing errors). */
export function saveSoundMixerState(
  storage: StorageLike | null | undefined,
  state: SoundMixerState,
): boolean {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(SOUND_MIXER_STORAGE_KEY, JSON.stringify(normalizeSoundMixerState(state)));
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalizes O'Neill Option B band count so even (`bands: 6`), odd (`bands: 3`), AND
 * defaulted `oneill-banded-v1` (omitted `bands`) resolve identically to `3` Land + `3` Window
 * pairs (`6` alternating strips), while explicit `bands: 1` (Option A) and open rings stay `0`.
 */
export function resolveSoundMixerBandPairs(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands'> & {
        readonly generator?: string;
      })
    | null
    | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  const isDefaultedBanded =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  if (raw === undefined || raw === null || (typeof raw === 'number' && !Number.isFinite(raw))) {
    return isDefaultedBanded ? 3 : 0;
  }
  if (typeof raw !== 'number' || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? n / 2 : n;
}

/**
 * Resolves live atmospheric status (`Atmospheric`, `Airless Vacuum — Silent`, or
 * `Wrecked Hulk — Silent`) and O'Neill Option B strip status (`Land Strip k/N` vs
 * `Glass Window Strip k/N`, normalizing even `6` & odd `3` bands) for Sound Mixer v4.
 */
export function classifySoundMixerHabitatStatus(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'atmosphere' | 'name'> & {
        readonly condition?: RingSpec['condition'];
        readonly generator?: string;
      })
    | null
    | undefined,
  pos?: SoundMixerPoseLike | null,
): SoundMixerHabitatStatus {
  const density = spec?.atmosphere?.density;
  const isVacuum = typeof density === 'number' && Number.isFinite(density) && density <= 0.02;
  const isWrecked = !isVacuum && spec?.condition === 'wrecked';
  const isSilent = isVacuum || isWrecked;
  const atmosphereMode: SoundMixerAtmosphereMode = isVacuum
    ? 'vacuum'
    : isWrecked
      ? 'wrecked'
      : 'atmospheric';
  const atmosphereLabel = isVacuum
    ? 'Airless Vacuum — Silent'
    : isWrecked
      ? 'Wrecked Hulk — Silent'
      : 'Atmospheric';
  const environmentKind: AcousticEnvironmentKind = isVacuum
    ? 'vacuum'
    : isWrecked
      ? 'wrecked'
      : spec?.ends === 'caps'
        ? 'oneill-hall'
        : 'open-ring';

  if (spec?.ends !== 'caps') {
    return {
      atmosphereMode,
      atmosphereLabel,
      isSilent,
      isWrecked,
      stripKind: 'open-ring',
      stripLabel: 'Open Ring',
      zoneStatusLabel: 'Open Ring',
      inOptionBWindow: false,
      bandPairs: 0,
      stripNumber: 0,
      environmentKind,
    };
  }

  const bandPairs = resolveSoundMixerBandPairs(spec);
  if (bandPairs < 1) {
    return {
      atmosphereMode,
      atmosphereLabel,
      isSilent,
      isWrecked,
      stripKind: 'continuous-land',
      stripLabel: 'Continuous Land',
      zoneStatusLabel: 'Continuous Land',
      inOptionBWindow: false,
      bandPairs: 0,
      stripNumber: 0,
      environmentKind,
    };
  }

  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const wrappedS = wrapSoundMixerAbsS(pos, circ);
  const stripCount = bandPairs * 2;
  const stripIndex = circ > 0 ? Math.floor((wrappedS / circ) * stripCount) % stripCount : 0;
  const inOptionBWindow = stripIndex % 2 === 1;
  const stripNumber = Math.floor(stripIndex / 2) + 1;
  const stripLabel = inOptionBWindow
    ? `Glass Window Strip ${stripNumber}/${bandPairs}`
    : `Land Strip ${stripNumber}/${bandPairs}`;

  return {
    atmosphereMode,
    atmosphereLabel,
    isSilent,
    isWrecked,
    stripKind: inOptionBWindow ? 'window-strip' : 'land-strip',
    stripLabel,
    zoneStatusLabel: inOptionBWindow ? 'Glass Window · Muted' : stripLabel,
    inOptionBWindow,
    bandPairs,
    stripNumber,
    environmentKind,
  };
}

/** Procedural soundscape layer inventory across all 20 live built-in world generators. */
const ONEILL_HABITAT_SOUNDSCAPE: { readonly label: string; readonly layers: readonly string[] } = {
  label: "O'Neill Interior FDN",
  layers: ['cylinder-resonance', 'biome-bed', 'water-acoustics', 'fauna', 'beacons'],
};

const GENERATOR_SOUNDSCAPE_PROFILES: Readonly<
  Record<string, { readonly label: string; readonly layers: readonly string[] }>
> = {
  'ring-v1': {
    label: 'Open Ring Temperate',
    layers: ['biome-bed', 'water-acoustics', 'weather', 'fauna', 'beacons'],
  },
  'oneill-habitat-v1': ONEILL_HABITAT_SOUNDSCAPE,
  'topopolis-v1': inheritEntry(ONEILL_HABITAT_SOUNDSCAPE, {
    label: 'Topopolis',
  }),
  'oneill-banded-v1': {
    label: "O'Neill Banded Interior",
    layers: [
      'cylinder-resonance',
      'aurora-choir',
      'biome-bed',
      'water-acoustics',
      'weather',
      'fauna',
      'beacons',
    ],
  },
  'volcanic-caldera-v1': {
    label: 'Volcanic Geothermal',
    layers: ['volcanic-geothermal', 'biome-bed', 'weather', 'beacons'],
  },
  'glacial-icecap-v1': {
    label: 'Glacial Icecap',
    layers: ['alpine-glacier', 'aurora-choir', 'biome-bed', 'weather', 'beacons'],
  },
  'alpine-fjord-v1': {
    label: 'Alpine Fjord & Calving',
    layers: ['alpine-glacier', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'braided-delta-v1': {
    label: 'Braided Delta Rapids',
    layers: ['tidal-estuary', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'coral-atoll-v1': {
    label: 'Coral Atoll Surf',
    layers: ['coral-lagoon', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'archipelago-v1': {
    label: 'Archipelago Surf',
    layers: ['coral-lagoon', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'karst-towers-v1': {
    label: 'Karst Falls & Echoes',
    layers: ['water-acoustics', 'cave-drip', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'canyon-rift-v1': {
    label: 'Canyon Rift Reverb',
    layers: ['desert-canyon', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'cloud-forest-v1': {
    label: 'Tepui Cloud Forest',
    layers: ['redwood-canopy', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'salt-flats-v1': {
    label: 'Salar Salt-Flat Stillness',
    layers: ['salar-saltflats', 'desert-canyon', 'biome-bed', 'weather', 'beacons'],
  },
  'desert-dunes-v1': {
    label: 'Desert Dune Wind',
    layers: ['desert-canyon', 'biome-bed', 'weather', 'beacons'],
  },
  'mesa-buttes-v1': {
    label: 'Mesa Canyon Wind',
    layers: ['obsidian-steppe', 'desert-canyon', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'basalt-columns-v1': {
    label: 'Basalt Sea-Stack Surf',
    layers: ['obsidian-steppe', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'terraced-garden-v1': {
    label: 'Terraced Garden Breeze',
    layers: ['redwood-canopy', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'fist-of-god-v1': {
    label: 'High-Peak Alpine Wind',
    layers: ['alpine-glacier', 'biome-bed', 'weather', 'beacons'],
  },
  'badlands-hoodoos-v1': {
    label: 'Badlands Hoodoo Wind',
    layers: ['desert-canyon', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'glacial-lagoons-v1': {
    label: 'Glacial Lagoon & Icebergs',
    layers: ['alpine-glacier', 'aurora-choir', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'sea-stacks-v1': {
    label: 'Sea-Stack Headland Surf',
    layers: ['obsidian-steppe', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'limestone-cenotes-v1': {
    label: 'Turquoise Cenote Karst',
    layers: [
      'tidal-estuary',
      'water-acoustics',
      'cave-drip',
      'biome-bed',
      'weather',
      'fauna',
      'beacons',
    ],
  },
  'mangrove-deltas-v1': {
    label: 'Tidal Mangrove Deltas',
    layers: ['tidal-estuary', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'obsidian-steppes-v1': {
    label: 'Obsidian Basalt Steppes',
    layers: ['obsidian-steppe', 'desert-canyon', 'biome-bed', 'weather', 'beacons'],
  },
  'bioluminescent-fjords-v1': {
    label: 'Bioluminescent Fjord Surf',
    layers: [
      'coral-lagoon',
      'alpine-glacier',
      'aurora-choir',
      'water-acoustics',
      'biome-bed',
      'weather',
      'fauna',
      'beacons',
    ],
  },
  'redwood-calderas-v1': {
    label: 'Redwood Caldera Canopy',
    layers: [
      'redwood-canopy',
      'volcanic-geothermal',
      'water-acoustics',
      'biome-bed',
      'weather',
      'fauna',
      'beacons',
    ],
  },
};

/** Returns true when `generatorId` has a curated non-fallback soundscape profile. */
export function hasCuratedSoundscapeProfile(generatorId: string): boolean {
  return Object.hasOwn(GENERATOR_SOUNDSCAPE_PROFILES, generatorId);
}

/**
 * Resolves the active procedural audio layers for all 20 built-in world generators (with graceful
 * fallback for future generators), honoring airless vacuum, wrecked-hulk silence, and O'Neill
 * Option B glass window muting.
 */
export function resolveSoundMixerGeneratorSoundscape(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'atmosphere' | 'name'> & {
        readonly condition?: RingSpec['condition'];
        readonly generator?: string;
      })
    | null
    | undefined,
  habitatStatus?: SoundMixerHabitatStatus | null,
): SoundMixerGeneratorSoundscape {
  const status = habitatStatus ?? classifySoundMixerHabitatStatus(spec);
  const rawGen = typeof spec?.generator === 'string' && spec.generator.trim() ? spec.generator : '';
  const fallbackId =
    spec?.ends === 'caps'
      ? resolveSoundMixerBandPairs(spec) >= 1
        ? 'oneill-banded-v1'
        : 'oneill-habitat-v1'
      : 'ring-v1';
  const generatorId = rawGen || fallbackId;
  const entry = Object.hasOwn(GENERATOR_SOUNDSCAPE_PROFILES, generatorId)
    ? (GENERATOR_SOUNDSCAPE_PROFILES[generatorId] as {
        readonly label: string;
        readonly layers: readonly string[];
      })
    : (GENERATOR_SOUNDSCAPE_PROFILES[fallbackId] as {
        readonly label: string;
        readonly layers: readonly string[];
      });

  if (status.isSilent) {
    return {
      generatorId,
      profileLabel: entry.label,
      layers: [],
      mutedReason: status.atmosphereLabel,
    };
  }

  let layers = [...entry.layers];
  if (spec?.ends === 'caps' && !layers.includes('cylinder-resonance')) {
    layers = ['cylinder-resonance', ...layers];
  }
  if (status.inOptionBWindow) {
    const windowLayers = layers.filter(
      (l) =>
        l === 'cylinder-resonance' || l === 'aurora-choir' || l === 'weather' || l === 'beacons',
    );
    return {
      generatorId,
      profileLabel: entry.label,
      layers: windowLayers.length > 0 ? windowLayers : ['cylinder-resonance', 'beacons'],
      mutedReason: 'Glass Window · Muted',
    };
  }
  return {
    generatorId,
    profileLabel: entry.label,
    layers,
    mutedReason: null,
  };
}

/** Formats a shareable multi-line Mix Preset & Live Soundscape Snapshot for 1-click clipboard copy. */
export function formatSoundMixerSnapshotText(input: SoundMixerSnapshotInput): string {
  const presetDef = getSoundMixerPreset(input.state.preset);
  const presetLabel = presetDef ? presetDef.label : 'Custom';
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const layersText =
    input.soundscape.layers.length > 0
      ? input.soundscape.layers.join(', ')
      : `None (${input.soundscape.mutedReason ?? 'Silent'})`;
  const lines = [
    `Arcward Sound Mixer Snapshot — ${input.soundscape.profileLabel} (${input.soundscape.generatorId})`,
    `Preset: ${presetLabel} | Mix: ${input.state.mono ? 'Mono' : 'Stereo'} | Mute: ${input.state.muted ? 'Muted' : 'Live'}`,
    `Buses: Master ${pct(input.state.master)} | Music ${pct(input.state.music)} | Habitat ${pct(input.state.habitat)} | Movement ${pct(input.state.movement)} | Weather ${pct(input.state.weather)}`,
    `Environment: ${input.environment.label} | Atmosphere: ${input.habitatStatus.atmosphereLabel} | Zone: ${input.habitatStatus.zoneStatusLabel}`,
    `Procedural Layers: ${layersText}${input.soundscape.mutedReason && input.soundscape.layers.length > 0 ? ` (${input.soundscape.mutedReason})` : ''}`,
  ];
  if (input.telemetry.length > 0) {
    lines.push(
      `Director Telemetry: ${input.telemetry.map((c) => `${c.label}=${c.detail}`).join(' | ')}`,
    );
  }
  return lines.join('\n');
}

/** Classifies the active world's acoustic environment for the live mixer badge. */
export function classifyAcousticEnvironment(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'atmosphere' | 'name'> & {
        readonly condition?: RingSpec['condition'];
        readonly generator?: string;
      })
    | null
    | undefined,
  pos?: SoundMixerPoseLike | null,
): AcousticEnvironmentBadge {
  const status = classifySoundMixerHabitatStatus(spec, pos);
  if (status.atmosphereMode === 'vacuum') {
    return {
      kind: 'vacuum',
      label: 'Airless Vacuum — Silent',
      shortLabel: 'Vacuum',
      detail: 'Airless world · atmospheric acoustics muted',
    };
  }
  if (status.atmosphereMode === 'wrecked') {
    return {
      kind: 'wrecked',
      label: 'Wrecked Hulk — Silent',
      shortLabel: 'Wrecked',
      detail: 'Derelict hull · atmospheric acoustics muted',
    };
  }
  if (status.environmentKind === 'oneill-hall') {
    const detail =
      status.stripKind === 'window-strip'
        ? `${status.stripLabel} · glazing reflection · surface ambience suppressed`
        : status.stripKind === 'land-strip'
          ? `${status.stripLabel} · resonant interior reflections`
          : 'Closed rotating cylinder · resonant interior reflections';
    return {
      kind: 'oneill-hall',
      label: "O'Neill Enclosed FDN Hall",
      shortLabel: "O'Neill FDN",
      detail,
    };
  }
  return {
    kind: 'open-ring',
    label: 'Open Ring',
    shortLabel: 'Open Ring',
    detail: 'Open-sky atmosphere · natural horizon attenuation',
  };
}

/** Pushes live mixer gains, mono fold-down, and mute state onto a loaded AudioDirector bridge. */
export function applyMixerToDirector(
  state: SoundMixerState,
  bridge: AudioDirectorBridgeLike | null | undefined,
  opts: { readonly syncMuted?: boolean; readonly a11y?: AudioA11yPreferences } = {},
): boolean {
  if (!bridge || typeof bridge !== 'object') return false;
  let applied = false;
  try {
    const dir = bridge.director;
    if (dir && typeof dir === 'object') {
      if (typeof dir.setMasterVolume === 'function') {
        dir.setMasterVolume(state.master * DEFAULT_MASTER_VOLUME);
        applied = true;
      }
      if (typeof dir.setCategoryGain === 'function') {
        const prefs = opts.a11y ?? DEFAULT_AUDIO_A11Y_PREFERENCES;
        for (const ch of SOUND_MIXER_CHANNELS) {
          if (ch.id === 'master') continue;
          for (const cat of ch.categories) {
            // Match syncA11yToDirector per bus: both Music and Habitat span two groups.
            const scale =
              cat === 'ambience' || cat === 'soundscape' || cat === 'weather'
                ? prefs.ambienceGain
                : prefs.effectsGain;
            dir.setCategoryGain(cat, state[ch.id] * DEFAULT_CATEGORY_GAINS[cat] * scale);
          }
        }
        applied = true;
      }
      if (typeof dir.setMono === 'function') {
        dir.setMono(state.mono);
        applied = true;
      }
    }
    const shouldSyncMute =
      opts.syncMuted !== false &&
      (typeof bridge.muted !== 'boolean' || bridge.muted !== state.muted);
    if (shouldSyncMute) {
      if (typeof bridge.setMuted === 'function') {
        bridge.setMuted(state.muted);
        applied = true;
      } else if (typeof dir?.setMuted === 'function') {
        dir.setMuted(state.muted);
        applied = true;
      }
    }
  } catch {
    // Isolate audio backend exceptions from UI state.
  }
  return applied;
}

interface GuardKeyLike {
  readonly code?: string;
  readonly key?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  readonly composedPath?: () => readonly unknown[];
}

interface GuardDocLike {
  readonly activeElement?: unknown;
  readonly documentElement?: { readonly classList?: { contains(c: string): boolean } };
  readonly body?: { readonly classList?: { contains(c: string): boolean } };
  readonly querySelector?: (selector: string) => unknown;
}

interface GuardContainerLike {
  readonly contains?: (node: never) => boolean;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox']);

function isEditableTarget(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  try {
    const raw = el as {
      nodeType?: unknown;
      parentElement?: unknown;
      tagName?: unknown;
      type?: unknown;
      isContentEditable?: unknown;
      contentEditable?: unknown;
      getAttribute?: (name: string) => string | null;
    };
    const node =
      raw.nodeType === 3 && raw.parentElement && typeof raw.parentElement === 'object'
        ? (raw.parentElement as typeof raw)
        : raw;

    if (node.isContentEditable === true) return true;
    if (node.isContentEditable !== false && typeof node.contentEditable === 'string') {
      const mode = node.contentEditable.trim().toLowerCase();
      if (mode === 'true' || mode === '' || mode === 'plaintext-only') return true;
    }

    if (typeof node.getAttribute === 'function') {
      const role = node.getAttribute('role');
      if (typeof role === 'string' && EDITABLE_ARIA_ROLES.has(role.trim().toLowerCase())) {
        return true;
      }
    }

    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    const inputType = typeof node.type === 'string' ? node.type.trim().toLowerCase() : 'text';
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  } catch {
    return false;
  }
}

function isEventFromEditableTarget(
  ev: GuardKeyLike,
  doc?: GuardDocLike | null,
  ownRoot?: GuardContainerLike | null,
): boolean {
  try {
    if (isEditableTarget(ev.target)) return true;
    if (typeof ev.composedPath === 'function') {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableTarget(path[i])) return true;
        }
      }
    }
  } catch {
    // Isolate throwing composedPath / target getters on minimal DOM stubs.
  }
  try {
    const active = doc?.activeElement;
    if (isEditableTarget(active)) {
      if (!ownRoot || typeof ownRoot.contains !== 'function') return true;
      try {
        if ((ownRoot.contains as (n: unknown) => boolean)(active)) return true;
      } catch {
        // Isolate throwing contains() on minimal DOM stubs.
      }
    }
  } catch {
    // Isolate throwing activeElement getters on minimal DOM stubs.
  }
  return false;
}

/** True when any native `<dialog open>` or visible `[aria-modal="true"]` modal is open. */
export function isSoundMixerModalOpen(doc?: GuardDocLike | null): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return (
      doc.querySelector('dialog[open]') != null ||
      doc.querySelector('[aria-modal="true"]:not([hidden])') != null
    );
  } catch {
    return false;
  }
}

/** True when Clean View (`html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`) is active. */
export function isSoundMixerCleanViewActive(doc?: GuardDocLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Tolerate stub documents.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Tolerate stub documents.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Tolerate stub documents.
    }
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+4` (`Digit4`) against bare `Digit4` (ring class switch),
 * `Shift+4`, other modifiers, IME (`isComposing || keyCode === 229`), repeat, editable inputs
 * (allowing non-text `<input type="range">` mixer sliders), open modals, and Clean View (#2707).
 */
export function shouldToggleSoundMixer(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Digit4') return false;

  if (isEventFromEditableTarget(ev, doc)) return false;
  if (isSoundMixerCleanViewActive(doc)) return false;
  if (isSoundMixerModalOpen(doc)) return false;
  return true;
}

/**
 * Guards capture-phase `Escape` against `defaultPrevented`, `repeat`, modifiers, IME
 * (`isComposing || keyCode === 229`), editable text controls (isolated to `ownRoot` when provided
 * so background inputs never trap Escape), open `<dialog>` / ARIA modals, and Clean View (#2707).
 */
export function shouldCloseSoundMixerOnEscape(
  ev: GuardKeyLike,
  doc?: GuardDocLike | null,
  ownRoot?: GuardContainerLike | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;

  if (isEventFromEditableTarget(ev, doc, ownRoot)) return false;
  if (isSoundMixerModalOpen(doc)) return false;
  if (isSoundMixerCleanViewActive(doc)) return false;
  return true;
}
