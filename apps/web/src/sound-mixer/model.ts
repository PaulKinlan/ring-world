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

export interface SoundMixerState {
  readonly master: number;
  readonly music: number;
  readonly habitat: number;
  readonly movement: number;
  readonly weather: number;
  readonly mono: boolean;
  readonly muted: boolean;
}

export const DEFAULT_SOUND_MIXER_STATE: Readonly<SoundMixerState> = Object.freeze({
  master: 0.85,
  music: 0.75,
  habitat: 0.85,
  movement: 0.85,
  weather: 0.8,
  mono: false,
  muted: false,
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
  readonly director?: {
    setMasterVolume?(volume: number): void;
    setCategoryGain?(category: string, gain: number): void;
    setMono?(mono: boolean): void;
    setMuted?(muted: boolean): void;
  };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function clamp01(v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(1, Math.round(v * 100) / 100));
}

/** Normalizes arbitrary persisted or patched mixer state into safe `[0, 1]` bounds. */
export function normalizeSoundMixerState(raw: unknown): SoundMixerState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SOUND_MIXER_STATE };
  }
  const r = raw as Record<string, unknown>;
  return {
    master: clamp01(r.master, DEFAULT_SOUND_MIXER_STATE.master),
    music: clamp01(r.music, DEFAULT_SOUND_MIXER_STATE.music),
    habitat: clamp01(r.habitat, DEFAULT_SOUND_MIXER_STATE.habitat),
    movement: clamp01(r.movement, DEFAULT_SOUND_MIXER_STATE.movement),
    weather: clamp01(r.weather, DEFAULT_SOUND_MIXER_STATE.weather),
    mono: typeof r.mono === 'boolean' ? r.mono : DEFAULT_SOUND_MIXER_STATE.mono,
    muted: typeof r.muted === 'boolean' ? r.muted : DEFAULT_SOUND_MIXER_STATE.muted,
  };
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
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  readonly composedPath?: () => readonly unknown[];
}

interface GuardDocLike {
  readonly activeElement?: unknown;
  readonly documentElement?: { readonly classList?: { contains(c: string): boolean } };
  readonly querySelector?: (selector: string) => unknown;
}

function isEditableTarget(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as { tagName?: string; isContentEditable?: boolean };
  if (node.isContentEditable) return true;
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Guards collision-free `Alt+Shift+4` (`Digit4`) against bare `Digit4` (ring class switch),
 * `Shift+4`, other modifiers, IME, repeat, editable inputs, open modals, and Clean View.
 */
export function shouldToggleSoundMixer(ev: GuardKeyLike, doc?: GuardDocLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Digit4') return false;

  const target =
    typeof ev.composedPath === 'function' ? (ev.composedPath()[0] ?? ev.target) : ev.target;
  if (isEditableTarget(target) || isEditableTarget(doc?.activeElement)) return false;

  if (doc?.documentElement?.classList?.contains('aw-clean')) return false;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('dialog[open]') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null
      ) {
        return false;
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  return true;
}
