// Zero-dependency runtime bridge synchronizing `@arcward/ui`'s Accessibility & Comfort panel
// (`?flags=a11y-settings`, `arcward.a11y.v1`) into live M2 Web Audio flags (`audio-soundscape`,
// `audio-ambience`, `audio-stings`) per `docs/design/25-audio.md` & `docs/design/30-accessibility.md`.
// Keeps `apps/web/src/flags/audio-*.ts` free of eager `@arcward/ui` bundle overhead.

/** Matches `A11Y_SETTINGS_STORAGE_KEY` in `@arcward/ui`. */
export const AUDIO_A11Y_STORAGE_KEY = 'arcward.a11y.v1';

/** Matches `A11Y_SETTINGS_EVENT` in `@arcward/ui` (initial/replayed panel hydration). */
export const AUDIO_A11Y_SETTINGS_EVENT = 'arcward:a11y-settings';

/** Matches `A11Y_SETTINGS_CHANGE_EVENT` in `@arcward/ui` (live user slider/toggle updates). */
export const AUDIO_A11Y_CHANGE_EVENT = 'arcward:a11y-settings-change';

/** Matches `AUDIO_SOUNDSCAPE_CUE_EVENT` in `@arcward/ui` (WCAG directional captions HUD). */
export const AUDIO_CAPTIONS_CUE_EVENT = 'arcward:audio-soundscape-cue';

/** Matches `AUDIO_MUTE_STORAGE_KEY` in `@arcward/ui` (`'muted'` | `'on'`). */
export const AUDIO_MUTE_STORAGE_KEY = 'arcward.audio.muted.v1';

/** Matches `AUDIO_MUTE_CHANGE_EVENT` in `@arcward/ui` (`{ detail: { muted: boolean } }`). */
export const AUDIO_MUTE_CHANGE_EVENT = 'arcward:audio-mute-change';

/** Matches `AUDIO_SOUNDSCAPE_STATE_EVENT` in `@arcward/ui` (`{ detail: { active: boolean } }`). */
export const AUDIO_SOUNDSCAPE_STATE_EVENT = 'arcward:audio-soundscape-state';

/** Matches `AUDIO_SOUNDSCAPE_ACTIVE_ATTR` in `@arcward/ui` on `document.documentElement`. */
export const AUDIO_SOUNDSCAPE_ACTIVE_ATTR = 'data-arcward-audio-soundscape';

export interface AudioA11yPreferences {
  readonly monoAudio: boolean;
  readonly ambienceGain: number;
  readonly effectsGain: number;
  readonly uiGain: number;
}

export const DEFAULT_AUDIO_A11Y_PREFERENCES: AudioA11yPreferences = {
  monoAudio: false,
  ambienceGain: 1,
  effectsGain: 1,
  uiGain: 1,
};

function clampGain(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/** Maximum persisted JSON payload length accepted from `localStorage` before `JSON.parse`. */
export const MAX_AUDIO_A11Y_PREFS_BYTES = 4_096;

/** Normalizes partial or untrusted preference payloads into clamped audio accessibility settings. */
export function normalizeAudioA11yPreferences(
  raw: unknown,
  base: AudioA11yPreferences = DEFAULT_AUDIO_A11Y_PREFERENCES,
): AudioA11yPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;
  const monoVal = Object.hasOwn(r, 'monoAudio') ? r.monoAudio : undefined;
  const ambVal = Object.hasOwn(r, 'ambienceGain') ? r.ambienceGain : undefined;
  const fxVal = Object.hasOwn(r, 'effectsGain') ? r.effectsGain : undefined;
  const uiVal = Object.hasOwn(r, 'uiGain') ? r.uiGain : undefined;
  return {
    monoAudio: typeof monoVal === 'boolean' ? monoVal : base.monoAudio,
    ambienceGain: clampGain(ambVal, base.ambienceGain),
    effectsGain: clampGain(fxVal, base.effectsGain),
    uiGain: clampGain(uiVal, base.uiGain),
  };
}

/** Returns true when every audio-relevant preference field is identical. */
export function audioA11yPrefsEqual(a: AudioA11yPreferences, b: AudioA11yPreferences): boolean {
  return (
    a.monoAudio === b.monoAudio &&
    a.ambienceGain === b.ambienceGain &&
    a.effectsGain === b.effectsGain &&
    a.uiGain === b.uiGain
  );
}

/** Reads persisted audio accessibility settings safely (never throws in SSR or private browsing). */
export function readStoredAudioA11yPreferences(
  storage?: Pick<Storage, 'getItem'> | null,
): AudioA11yPreferences {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return DEFAULT_AUDIO_A11Y_PREFERENCES;
  try {
    const raw = target.getItem(AUDIO_A11Y_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw || raw.length > MAX_AUDIO_A11Y_PREFS_BYTES) {
      return DEFAULT_AUDIO_A11Y_PREFERENCES;
    }
    return normalizeAudioA11yPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_AUDIO_A11Y_PREFERENCES;
  }
}

export interface AudioA11yEventTarget {
  addEventListener?(type: string, listener: (ev: Event) => void): void;
  removeEventListener?(type: string, listener: (ev: Event) => void): void;
  dispatchEvent?(ev: Event): boolean;
}

export interface SubscribeAudioA11yOptions {
  readonly doc?: AudioA11yEventTarget | null;
  readonly storage?: Pick<Storage, 'getItem'> | null;
}

export interface AudioA11ySubscription {
  /** Returns the latest normalized audio accessibility preferences. */
  get(): AudioA11yPreferences;
  /** Unsubscribes idempotently from document preference events. */
  stop(): void;
}

/**
 * Hydrates initial `arcward.a11y.v1` audio preferences and listens for live changes from
 * `?flags=a11y-settings` (`arcward:a11y-settings-change` and hydration `arcward:a11y-settings`).
 * Only invokes `onChange` when an audio-relevant field (`monoAudio`, `ambienceGain`, `effectsGain`,
 * `uiGain`) actually changes.
 */
export function subscribeAudioA11yPreferences(
  onChange: (prefs: AudioA11yPreferences) => void,
  opts: SubscribeAudioA11yOptions | null = {},
): AudioA11ySubscription {
  const safeOpts: SubscribeAudioA11yOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const hasDoc = Object.hasOwn(safeOpts, 'doc') && safeOpts.doc !== undefined;
  const doc: AudioA11yEventTarget | null = hasDoc
    ? (safeOpts.doc ?? null)
    : typeof document !== 'undefined'
      ? document
      : null;
  const storageOpt = Object.hasOwn(safeOpts, 'storage') ? safeOpts.storage : undefined;

  let current = readStoredAudioA11yPreferences(storageOpt);
  let stopped = false;

  const applyRaw = (raw: unknown) => {
    if (stopped) return;
    const next = normalizeAudioA11yPreferences(raw, current);
    if (audioA11yPrefsEqual(current, next)) return;
    current = next;
    try {
      onChange(current);
    } catch {
      // Isolate subscriber callback errors so preference tracking stays healthy.
    }
  };

  const onSettingsChange = (ev: Event) => {
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    applyRaw(detail);
  };

  const onSettingsHydrate = (ev: Event) => {
    const detail = (ev as CustomEvent<{ active?: boolean; preferences?: unknown }> | undefined)
      ?.detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'active') ||
      !Object.hasOwn(detail, 'preferences') ||
      !detail.active ||
      !detail.preferences ||
      Array.isArray(detail.preferences)
    ) {
      return;
    }
    applyRaw(detail.preferences);
  };

  try {
    doc?.addEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onSettingsChange);
  } catch {
    // Isolate listener registration errors so hydration listener still attaches.
  }
  try {
    doc?.addEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onSettingsHydrate);
  } catch {
    // Isolate listener registration errors.
  }

  return {
    get: () => current,
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        doc?.removeEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onSettingsChange);
      } catch {
        // Isolate teardown errors so both listeners are always removed.
      }
      try {
        doc?.removeEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onSettingsHydrate);
      } catch {
        // Isolate teardown errors on cleanup.
      }
    },
  };
}

function resolveStorage<T extends Pick<Storage, 'getItem'>>(
  storage?: T | null,
): T | Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Reads persisted procedural-audio mute preference safely (`false` by default). */
export function readStoredAudioMuted(storage?: Pick<Storage, 'getItem'> | null): boolean {
  const target = resolveStorage(storage);
  if (!target || typeof target.getItem !== 'function') return false;
  try {
    const raw = target.getItem(AUDIO_MUTE_STORAGE_KEY);
    return raw === 'muted' || raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

/** Persists procedural-audio mute preference safely (never throws in restricted storage). */
export function writeStoredAudioMuted(
  muted: boolean,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  const target = storage !== undefined ? storage : resolveStorage<Storage>(undefined);
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    target.setItem(AUDIO_MUTE_STORAGE_KEY, muted ? 'muted' : 'on');
    return true;
  } catch {
    return false;
  }
}

export interface PublishAudioMuteOptions {
  readonly doc?: AudioA11yEventTarget | null;
  readonly storage?: Pick<Storage, 'setItem'> | null;
}

/**
 * Persists global audio mute state (`arcward.audio.muted.v1`) and broadcasts
 * `arcward:audio-mute-change` so every audio runtime and HUD mute control stays in sync.
 */
export function publishAudioMutePreference(
  muted: boolean,
  opts: PublishAudioMuteOptions | null = {},
): boolean {
  const safeOpts: PublishAudioMuteOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const next = Boolean(muted);
  const storageOpt = Object.hasOwn(safeOpts, 'storage') ? safeOpts.storage : undefined;
  const persisted = writeStoredAudioMuted(next, storageOpt);
  const hasDoc = Object.hasOwn(safeOpts, 'doc') && safeOpts.doc !== undefined;
  const doc: AudioA11yEventTarget | null = hasDoc
    ? (safeOpts.doc ?? null)
    : typeof document !== 'undefined'
      ? document
      : null;
  if (doc && typeof doc.dispatchEvent === 'function') {
    try {
      const ev =
        typeof CustomEvent === 'function'
          ? new CustomEvent(AUDIO_MUTE_CHANGE_EVENT, { detail: { muted: next } })
          : ({ type: AUDIO_MUTE_CHANGE_EVENT, detail: { muted: next } } as unknown as Event);
      doc.dispatchEvent(ev);
    } catch {
      // Isolate synthetic/headless document dispatch errors cleanly.
    }
  }
  return persisted;
}

export interface AudioMuteSubscription {
  /** Returns whether procedural audio is currently muted. */
  get(): boolean;
  /** Unsubscribes idempotently from document mute change events. */
  stop(): void;
}

/**
 * Hydrates initial `arcward.audio.muted.v1` mute state and subscribes to live
 * `arcward:audio-mute-change` events from the HUD mute toggle.
 */
export function subscribeAudioMutePreference(
  onChange: (muted: boolean) => void,
  opts: SubscribeAudioA11yOptions | null = {},
): AudioMuteSubscription {
  const safeOpts: SubscribeAudioA11yOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const hasDoc = Object.hasOwn(safeOpts, 'doc') && safeOpts.doc !== undefined;
  const doc: AudioA11yEventTarget | null = hasDoc
    ? (safeOpts.doc ?? null)
    : typeof document !== 'undefined'
      ? document
      : null;
  const storageOpt = Object.hasOwn(safeOpts, 'storage') ? safeOpts.storage : undefined;

  let muted = readStoredAudioMuted(storageOpt);
  let stopped = false;

  const onMuteEvent = (ev: Event) => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ muted?: unknown }> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (!Object.hasOwn(detail, 'muted')) return;
    if (typeof detail.muted !== 'boolean' || detail.muted === muted) return;
    muted = detail.muted;
    try {
      onChange(muted);
    } catch {
      // Isolate subscriber errors cleanly.
    }
  };

  try {
    doc?.addEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onMuteEvent);
  } catch {
    // Isolate listener registration errors.
  }

  return {
    get: () => muted,
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        doc?.removeEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onMuteEvent);
      } catch {
        // Isolate teardown errors cleanly.
      }
    },
  };
}
