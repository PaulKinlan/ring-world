// Pure state, persistence, acoustic environment classification, AudioDirector bridge syncing,
// and hotkey guards for `?flags=sound-mixer`. Zero eager heavy-package runtime imports.
import type { RingSpec } from '@arcward/core';

/** LocalStorage key persisting user sound mixer settings. */
export const SOUND_MIXER_STORAGE_KEY = 'arcward.soundmixer.v1';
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
  readonly categories: readonly string[];
}

export const SOUND_MIXER_CHANNELS: readonly SoundMixerChannelDef[] = Object.freeze([
  { id: 'master', label: 'Master', categories: [] },
  { id: 'music', label: 'Ambient Music', categories: ['ambience', 'echoStones', 'stings'] },
  { id: 'habitat', label: 'Habitat & Birds', categories: ['soundscape', 'fauna'] },
  { id: 'movement', label: 'Footsteps & Craft', categories: ['footsteps', 'craft'] },
  { id: 'weather', label: 'Storms & Wind', categories: ['weather'] },
]);

export type SoundMixerPresetId = 'balanced' | 'flight' | 'storm' | 'oneill' | 'study';

export type SoundMixerPresetSelection = SoundMixerPresetId | 'custom';

export interface SoundMixerPresetDef {
  readonly id: SoundMixerPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly gains: Readonly<Record<SoundMixerChannelId, number>>;
}

export const SOUND_MIXER_PRESETS: readonly SoundMixerPresetDef[] = Object.freeze([
  {
    id: 'balanced',
    label: 'Balanced Explorer',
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
    id: 'flight',
    label: 'Scenic Flight Focus',
    shortLabel: 'Flight',
    description: 'Crisp airflow and wide horizon ambience with softened footsteps',
    gains: Object.freeze({
      master: 0.88,
      music: 0.65,
      habitat: 0.72,
      movement: 0.55,
      weather: 0.88,
    }),
  },
  {
    id: 'storm',
    label: 'Storm Immersion',
    shortLabel: 'Storm',
    description: 'Boosted Weather and Ambience buses for living storms and thunder',
    gains: Object.freeze({
      master: 0.92,
      music: 0.55,
      habitat: 0.92,
      movement: 0.75,
      weather: 1.0,
    }),
  },
  {
    id: 'oneill',
    label: "O'Neill Interior Acoustics",
    shortLabel: "O'Neill",
    description: 'Emphasized enclosed-cylinder reverb and interior resonance',
    gains: Object.freeze({ master: 0.88, music: 0.7, habitat: 1.0, movement: 0.8, weather: 0.55 }),
  },
  {
    id: 'study',
    label: 'Quiet Night Study',
    shortLabel: 'Night Study',
    description: 'Gentle reduced-volume calm ambience for focused listening',
    gains: Object.freeze({
      master: 0.45,
      music: 0.65,
      habitat: 0.55,
      movement: 0.35,
      weather: 0.4,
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

export type AcousticEnvironmentKind = 'open-ring' | 'oneill-hall' | 'vacuum';

export interface AcousticEnvironmentBadge {
  readonly kind: AcousticEnvironmentKind;
  readonly label: string;
  readonly shortLabel: string;
  readonly detail: string;
}

/** Structural bridge to `window.__arcwardAudioDirector` (avoids eager `@arcward/audio` import). */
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

export type SoundMixerEngineChipId = 'habitat' | 'traversal' | 'storm' | 'mute';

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
  return Math.max(0, Math.min(1, Math.round(v * 100) / 100));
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

/** Applies one of the 5 curated 1-click acoustic presets while preserving mono and mute toggles. */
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
    muted: current.muted,
    preset: def.id,
  };
}

/** Normalizes arbitrary persisted or patched mixer state into safe `[0, 1]` bounds. */
export function normalizeSoundMixerState(raw: unknown): SoundMixerState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SOUND_MIXER_STATE };
  }
  const r = raw as Record<string, unknown>;
  const master = clamp01(r.master, DEFAULT_SOUND_MIXER_STATE.master);
  const music = clamp01(r.music, DEFAULT_SOUND_MIXER_STATE.music);
  const habitat = clamp01(r.habitat, DEFAULT_SOUND_MIXER_STATE.habitat);
  const movement = clamp01(r.movement, DEFAULT_SOUND_MIXER_STATE.movement);
  const weather = clamp01(r.weather, DEFAULT_SOUND_MIXER_STATE.weather);
  return {
    master,
    music,
    habitat,
    movement,
    weather,
    mono: typeof r.mono === 'boolean' ? r.mono : DEFAULT_SOUND_MIXER_STATE.mono,
    muted: typeof r.muted === 'boolean' ? r.muted : DEFAULT_SOUND_MIXER_STATE.muted,
    preset: detectSoundMixerPreset({ master, music, habitat, movement, weather }),
  };
}

/** Extracts live active audio-engine status chips from AudioDirector status or bridge snapshot. */
export function extractDirectorTelemetry(
  status: Record<string, unknown> | null | undefined,
  mixerMuted: boolean,
): readonly SoundMixerEngineChip[] {
  const s = status && typeof status === 'object' ? status : null;
  const habitatObj =
    s?.habitat && typeof s.habitat === 'object' ? (s.habitat as Record<string, unknown>) : null;
  const traversalObj =
    s?.traversal && typeof s.traversal === 'object'
      ? (s.traversal as Record<string, unknown>)
      : null;
  const stormObj =
    s?.storm && typeof s.storm === 'object' ? (s.storm as Record<string, unknown>) : null;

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

  const isMuted = typeof s?.muted === 'boolean' ? s.muted || mixerMuted : mixerMuted;

  return [
    { id: 'habitat', label: 'Habitat Reverb', active: habitatActive, detail: habitatDetail },
    { id: 'traversal', label: 'Traversal', active: traversalActive, detail: traversalDetail },
    { id: 'storm', label: 'Storm Front', active: stormActive, detail: stormDetail },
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
    if (!raw) return { ...DEFAULT_SOUND_MIXER_STATE };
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

/** Classifies the active world's acoustic environment for the live mixer badge. */
export function classifyAcousticEnvironment(
  spec: Pick<RingSpec, 'ends' | 'atmosphere' | 'name'> | null | undefined,
): AcousticEnvironmentBadge {
  const density = spec?.atmosphere?.density;
  if (typeof density === 'number' && Number.isFinite(density) && density <= 0.02) {
    return {
      kind: 'vacuum',
      label: 'Vacuum Silence',
      shortLabel: 'Vacuum',
      detail: 'Airless world · atmospheric acoustics muted',
    };
  }
  if (spec?.ends === 'caps') {
    return {
      kind: 'oneill-hall',
      label: "O'Neill Enclosed FDN Hall",
      shortLabel: "O'Neill FDN",
      detail: 'Closed rotating cylinder · resonant interior reflections',
    };
  }
  return {
    kind: 'open-ring',
    label: 'Open Ringworld',
    shortLabel: 'Open Ring',
    detail: 'Open-sky atmosphere · natural horizon attenuation',
  };
}

/** Pushes live mixer gains, mono fold-down, and mute state onto a loaded AudioDirector bridge. */
export function applyMixerToDirector(
  state: SoundMixerState,
  bridge: AudioDirectorBridgeLike | null | undefined,
  opts: { readonly syncMuted?: boolean } = {},
): boolean {
  if (!bridge || typeof bridge !== 'object') return false;
  let applied = false;
  try {
    const dir = bridge.director;
    if (dir && typeof dir === 'object') {
      if (typeof dir.setMasterVolume === 'function') {
        dir.setMasterVolume(state.master);
        applied = true;
      }
      if (typeof dir.setCategoryGain === 'function') {
        for (const ch of SOUND_MIXER_CHANNELS) {
          if (ch.id === 'master') continue;
          const gain = state[ch.id];
          for (const cat of ch.categories) {
            dir.setCategoryGain(cat, gain);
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
  readonly querySelector?: (selector: string) => unknown;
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

function isEventFromEditableTarget(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  try {
    if (isEditableTarget(ev.target)) return true;
    if (typeof ev.composedPath === 'function') {
      const path = ev.composedPath();
      if (Array.isArray(path) && isEditableTarget(path[0])) return true;
    }
  } catch {
    // Isolate throwing composedPath / target getters on minimal DOM stubs.
  }
  try {
    if (isEditableTarget(doc?.activeElement)) return true;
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

/** True when Clean View (`html.aw-clean` or `.aw-ui.aw-clean`) is active. */
export function isSoundMixerCleanViewActive(doc?: GuardDocLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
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
 * (`isComposing || keyCode === 229`), editable text controls, open `<dialog>` / ARIA modals,
 * and Clean View (#2707).
 */
export function shouldCloseSoundMixerOnEscape(
  ev: GuardKeyLike,
  doc?: GuardDocLike | null,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Escape') return false;

  if (isEventFromEditableTarget(ev, doc)) return false;
  if (isSoundMixerModalOpen(doc)) return false;
  if (isSoundMixerCleanViewActive(doc)) return false;
  return true;
}
