// Curated sound mixer presets, state normalization, and safe localStorage persistence.
import type { SoundMixerChannelId } from '../channels.ts';
import {
  DEFAULT_SOUND_MIXER_STATE,
  MAX_SOUND_MIXER_STORAGE_BYTES,
  SOUND_MIXER_STORAGE_KEY,
  type SoundMixerPresetDef,
  type SoundMixerPresetId,
  type SoundMixerPresetSelection,
  type SoundMixerState,
  type StorageLike,
} from './types.ts';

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

function clamp01(v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const clamped = Math.max(0, Math.min(1, Math.round(v * 100) / 100));
  return clamped === 0 ? 0 : clamped;
}

export function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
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
