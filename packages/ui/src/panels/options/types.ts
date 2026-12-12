// Pure state, normalization, persistence, runtime syncing, and keyboard guards
// for the Bare-`/` `⚙` Options & Settings Modal (`packages/ui/src/panels/options/`,
// Paul's #5323 Item #4). Layer 6 `@arcward/ui` only; zero heavy runtime imports.
import {
  isQualityPreset,
  QUALITY_PRESET_BASE,
  type Quality,
  type QualityPreset,
  resolveQualityPreset,
} from '@arcward/core';
import type { UiApi } from '../../types.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  type A11yOneHandedPreset,
  type A11yPreferences,
  applyA11yPreferencesToHost,
  clampA11yScale,
  clampGain,
  loadA11yPreferences,
  saveA11yPreferences,
} from '../a11y-settings/types.ts';
import {
  AUDIO_CAPTIONS_CHANGE_EVENT,
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
  AUDIO_MUTE_STORAGE_KEY,
  readStoredAudioMuted,
  writeStoredAudioMuted,
} from '../audio-captions/captions.ts';

export { AUDIO_CAPTIONS_CHANGE_EVENT, AUDIO_CAPTIONS_STORAGE_KEY };

export const OPTIONS_PANEL_ID = 'options';
export const OPTIONS_STYLE_ID = 'aw-options-panel-style';
export const OPTIONS_STORAGE_KEY = 'arcward.options.v1';
export const OPTIONS_OPEN_EVENT = 'arcward:options-open';
export const OPTIONS_CHANGE_EVENT = 'arcward:options-change';
export const OPTIONS_AUDIO_GLOBAL_KEY = '__arcwardAudioDirector';

/**
 * Dispatched on `document` by the app when the corner FPS counter becomes visible or hidden
 * (`detail: { active: boolean; source: 'option' | 'hotkey' | 'flag' }`). The Options chip mirrors
 * it so an Off from any control (Drawer, chip) shows the same state everywhere (#4741).
 */
export const OPTIONS_PERF_HUD_EVENT = 'arcward:perf-hud-change';

export interface OptionsPerfHudEventDetail {
  readonly active: boolean;
  readonly source: 'option' | 'hotkey' | 'flag';
}

/** Options Drawer flag id for the same FPS counter, read for one-time migration only. */
const PERF_PROFILER_DRAWER_FLAG = 'perf-profiler';

/** Sentinel used on destroy() so detached panels never intercept Escape. */
export const OPTIONS_NO_ACTIVE_DOC: unique symbol = Symbol('aw-options-no-active-doc');

export const OPTIONS_LOOK_SENSITIVITY_MIN = 0.5;
export const OPTIONS_LOOK_SENSITIVITY_MAX = 2.0;
export const OPTIONS_UI_SCALE_CHOICES = [0.85, 1, 1.25, 1.5] as const;

export interface OptionsSettings {
  readonly quality: Quality;
  readonly qualityPreset?: QualityPreset;
  readonly uiScale: number;
  readonly reducedMotion: boolean;
  readonly highContrast: boolean;
  readonly showPerfHud: boolean;
  readonly audioMuted: boolean;
  readonly masterVolume: number;
  readonly effectsVolume: number;
  readonly monoAudio: boolean;
  readonly lookSensitivity: number;
  readonly invertY: boolean;
  readonly holdToToggleInput: boolean;
  readonly oneHandedPreset: A11yOneHandedPreset;
}

export const DEFAULT_OPTIONS_SETTINGS: OptionsSettings = Object.freeze({
  quality: 'high',
  uiScale: 1,
  reducedMotion: false,
  highContrast: false,
  showPerfHud: false,
  audioMuted: false,
  masterVolume: 0.85,
  effectsVolume: 0.85,
  monoAudio: false,
  lookSensitivity: 1,
  invertY: false,
  holdToToggleInput: false,
  oneHandedPreset: 'standard',
});

export const OPTIONS_OPEN_TOOL_EVENT = 'arcward:open-tool';

export interface OptionsOpenToolDetail {
  readonly id: string;
  readonly flag?: string;
}

export interface OptionsQuickLauncher {
  readonly id:
    | 'help'
    | 'sound-mixer'
    | 'craft'
    | 'autopilot'
    | 'dig'
    | 'draw'
    | 'build'
    | 'world-lab'
    | 'flag-hub';
  readonly toolId?: string;
  readonly label: string;
  readonly hint: string;
  readonly flag?: string;
}

export const OPTIONS_QUICK_LAUNCHERS: readonly OptionsQuickLauncher[] = Object.freeze([
  { id: 'help', label: 'Help & Controls (?)', hint: 'Open full keyboard & touch reference' },
  {
    id: 'sound-mixer',
    toolId: 'sound-mixer',
    label: 'Sound Mixer',
    hint: 'Per-bus levels, mono & ambient mix',
    flag: 'sound-mixer',
  },
  {
    id: 'craft',
    toolId: 'craft',
    label: 'Flying Craft',
    hint: 'Spawn & ride Suit, Flycycle, or Ship',
    flag: 'craft',
  },
  {
    id: 'autopilot',
    toolId: 'flight-autopilot',
    label: 'Autopilot',
    hint: 'Cruise, tour, or terrain-follow hands-free',
    flag: 'flight-autopilot',
  },
  {
    id: 'dig',
    toolId: 'digging',
    label: 'Dig',
    hint: 'Carve terrain & rock strata',
    flag: 'digging',
  },
  {
    id: 'draw',
    toolId: 'world-markings',
    label: 'Draw',
    hint: 'Stamp motifs & wayfinding marks',
    flag: 'world-markings',
  },
  {
    id: 'build',
    toolId: 'building',
    label: 'Build',
    hint: 'Place structures on the ring',
    flag: 'building',
  },
  {
    id: 'world-lab',
    toolId: 'world-lab',
    label: 'World Lab',
    hint: 'Switch ring geometry & 26 world generators',
    flag: 'world-lab',
  },
  {
    id: 'flag-hub',
    toolId: 'flag-hub',
    label: 'Flags',
    hint: 'Toggle features & showcase preset bundles',
    flag: 'flag-hub',
  },
]);

export interface OptionsAudioDirectorLike {
  readonly muted?: boolean;
  setMuted?(muted: boolean): void;
  readonly director?: {
    setMasterVolume?(volume: number): void;
    setCategoryGain?(category: string, gain: number): void;
    setMono?(mono: boolean): void;
    setMuted?(muted: boolean): void;
  };
}

const VALID_PRESETS: ReadonlySet<string> = new Set(['standard', 'left-hand', 'right-hand']);
const AUDIO_EFFECTS_CATEGORIES = ['stings', 'fauna', 'craft', 'footsteps', 'echoStones'] as const;
const AUDIO_AMBIENCE_CATEGORIES = ['ambience', 'soundscape', 'weather'] as const;
const MAX_OPTIONS_STORAGE_BYTES = 16 * 1024;
const VALID_FLAG_TOKEN = /^[a-z0-9-]+$/;

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function clampLookSensitivity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_OPTIONS_SETTINGS.lookSensitivity;
  const clamped = Math.max(
    OPTIONS_LOOK_SENSITIVITY_MIN,
    Math.min(OPTIONS_LOOK_SENSITIVITY_MAX, value),
  );
  return Math.round(clamped * 20) / 20;
}

export function normalizeOptionsSettings(
  raw: unknown,
  fallback: OptionsSettings = DEFAULT_OPTIONS_SETTINGS,
): OptionsSettings {
  const base =
    fallback && typeof fallback === 'object' && !Array.isArray(fallback)
      ? fallback
      : DEFAULT_OPTIONS_SETTINGS;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;
  const quality = ownProp(r, 'quality');
  const qualityPreset = ownProp(r, 'qualityPreset');
  const validPreset = isQualityPreset(qualityPreset)
    ? qualityPreset
    : isQualityPreset(base.qualityPreset)
      ? base.qualityPreset
      : undefined;
  const uiScale = ownProp(r, 'uiScale');
  const reducedMotion = ownProp(r, 'reducedMotion');
  const highContrast = ownProp(r, 'highContrast');
  const showPerfHud = ownProp(r, 'showPerfHud');
  // One-time migration: players who enabled "FPS & Perf HUD" from the Options Drawer (stored as
  // `flagOverrides['perf-profiler']` in this same `arcward.options.v1` object) see the chip On.
  const drawerOverrides = ownProp(r, 'flagOverrides');
  const drawerPerfHud =
    drawerOverrides && typeof drawerOverrides === 'object' && !Array.isArray(drawerOverrides)
      ? ownProp(drawerOverrides as Record<string, unknown>, PERF_PROFILER_DRAWER_FLAG)
      : undefined;
  const audioMuted = ownProp(r, 'audioMuted');
  const masterVolume = ownProp(r, 'masterVolume');
  const effectsVolume = ownProp(r, 'effectsVolume');
  const monoAudio = ownProp(r, 'monoAudio');
  const lookSensitivity = ownProp(r, 'lookSensitivity');
  const invertY = ownProp(r, 'invertY');
  const holdToToggleInput = ownProp(r, 'holdToToggleInput');
  const oneHandedPreset = ownProp(r, 'oneHandedPreset');
  return {
    quality:
      quality === 'low' || quality === 'high'
        ? quality
        : validPreset
          ? QUALITY_PRESET_BASE[validPreset]
          : base.quality,
    ...(validPreset !== undefined ? { qualityPreset: validPreset } : {}),
    uiScale: typeof uiScale === 'number' ? clampA11yScale(uiScale) : base.uiScale,
    reducedMotion: typeof reducedMotion === 'boolean' ? reducedMotion : base.reducedMotion,
    highContrast: typeof highContrast === 'boolean' ? highContrast : base.highContrast,
    showPerfHud:
      typeof showPerfHud === 'boolean'
        ? showPerfHud
        : drawerPerfHud === true
          ? true
          : base.showPerfHud,
    audioMuted: typeof audioMuted === 'boolean' ? audioMuted : base.audioMuted,
    masterVolume: typeof masterVolume === 'number' ? clampGain(masterVolume) : base.masterVolume,
    effectsVolume:
      typeof effectsVolume === 'number' ? clampGain(effectsVolume) : base.effectsVolume,
    monoAudio: typeof monoAudio === 'boolean' ? monoAudio : base.monoAudio,
    lookSensitivity:
      typeof lookSensitivity === 'number'
        ? clampLookSensitivity(lookSensitivity)
        : base.lookSensitivity,
    invertY: typeof invertY === 'boolean' ? invertY : base.invertY,
    holdToToggleInput:
      typeof holdToToggleInput === 'boolean' ? holdToToggleInput : base.holdToToggleInput,
    oneHandedPreset:
      typeof oneHandedPreset === 'string' && VALID_PRESETS.has(oneHandedPreset)
        ? (oneHandedPreset as A11yOneHandedPreset)
        : base.oneHandedPreset,
  };
}

export function loadOptionsSettings(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  fallbackQuality: Quality = 'high',
): OptionsSettings {
  const a11y = loadA11yPreferences(storage);
  const storedMuteRaw = (() => {
    try {
      return storage?.getItem?.(AUDIO_MUTE_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  })();
  const seeded: OptionsSettings = {
    ...DEFAULT_OPTIONS_SETTINGS,
    quality: fallbackQuality === 'low' || fallbackQuality === 'high' ? fallbackQuality : 'high',
    uiScale: a11y.uiScale,
    reducedMotion: a11y.reducedMotion,
    highContrast: a11y.highContrast,
    monoAudio: a11y.monoAudio,
    effectsVolume: a11y.effectsGain,
    audioMuted: storedMuteRaw !== null ? readStoredAudioMuted(storage) : false,
    holdToToggleInput: Boolean(a11y.holdToToggleInput),
    oneHandedPreset: a11y.oneHandedPreset ?? 'standard',
  };
  if (!storage) return seeded;
  try {
    const raw = storage.getItem(OPTIONS_STORAGE_KEY);
    if (!raw || raw.length > MAX_OPTIONS_STORAGE_BYTES) return seeded;
    const loaded = normalizeOptionsSettings(JSON.parse(raw), seeded);
    if (storedMuteRaw !== null) {
      const canonicalMuted = readStoredAudioMuted(storage);
      if (loaded.audioMuted !== canonicalMuted) {
        return { ...loaded, audioMuted: canonicalMuted };
      }
    }
    return loaded;
  } catch {
    return seeded;
  }
}

/** Every key this panel owns inside the shared `arcward.options.v1` object. */
const OPTIONS_SETTINGS_KEYS: readonly string[] = [
  ...Object.keys(DEFAULT_OPTIONS_SETTINGS),
  'qualityPreset',
];

/**
 * Persists settings into `arcward.options.v1` without clobbering keys owned by other writers.
 * The web Options Drawer stores `version` / `flagOverrides` in the same object, so a plain
 * overwrite silently erased the player's Drawer toggles whenever a core option changed (#4741).
 */
export function saveOptionsSettings(
  storage: (Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'getItem'>>) | null | undefined,
  settings: OptionsSettings,
): void {
  if (!storage) return;
  try {
    const merged: Record<string, unknown> = {};
    if (typeof storage.getItem === 'function') {
      try {
        const raw = storage.getItem(OPTIONS_STORAGE_KEY);
        if (raw && raw.length <= MAX_OPTIONS_STORAGE_BYTES) {
          const prev: unknown = JSON.parse(raw);
          if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
            for (const [key, value] of Object.entries(prev as Record<string, unknown>)) {
              if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
              if (OPTIONS_SETTINGS_KEYS.includes(key)) continue;
              merged[key] = value;
            }
          }
        }
      } catch {
        // Corrupt foreign data is dropped; our own settings are still written below.
      }
    }
    Object.assign(merged, settings);
    storage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Private browsing or quota full; non-fatal.
  }
}

export function toA11yPreferences(
  settings: OptionsSettings,
  base: A11yPreferences,
): A11yPreferences {
  return {
    ...base,
    uiScale: settings.uiScale,
    highContrast: settings.highContrast,
    reducedMotion: settings.reducedMotion,
    monoAudio: settings.monoAudio,
    ambienceGain: settings.masterVolume,
    effectsGain: settings.effectsVolume,
    uiGain: settings.masterVolume,
    holdToToggleInput: settings.holdToToggleInput,
    oneHandedPreset: settings.oneHandedPreset,
  };
}

export function applyOptionsAudioToDirector(
  settings: OptionsSettings,
  bridge: OptionsAudioDirectorLike | null | undefined,
): boolean {
  if (!bridge || typeof bridge !== 'object') return false;
  const master = clampGain(settings.masterVolume);
  const effects = clampGain(settings.effectsVolume);
  let applied = false;
  try {
    const dir = bridge.director;
    if (dir && typeof dir === 'object') {
      if (typeof dir.setMasterVolume === 'function') {
        dir.setMasterVolume(master);
        applied = true;
      }
      if (typeof dir.setCategoryGain === 'function') {
        for (const cat of AUDIO_AMBIENCE_CATEGORIES) {
          dir.setCategoryGain(cat, master);
        }
        for (const cat of AUDIO_EFFECTS_CATEGORIES) {
          dir.setCategoryGain(cat, effects);
        }
        dir.setCategoryGain('ui', master);
        applied = true;
      }
      if (typeof dir.setMono === 'function') {
        dir.setMono(Boolean(settings.monoAudio));
        applied = true;
      }
    }
    if (typeof bridge.setMuted === 'function') {
      bridge.setMuted(Boolean(settings.audioMuted));
      applied = true;
    } else if (typeof dir?.setMuted === 'function') {
      dir.setMuted(Boolean(settings.audioMuted));
      applied = true;
    }
  } catch {
    // Isolate audio backend exceptions from UI settings state.
  }
  return applied;
}

export function applyOptionsToRuntime(opts: {
  readonly settings: OptionsSettings;
  readonly api: UiApi;
  readonly doc: Document;
  readonly uiRoot: HTMLElement | null;
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
  readonly applyQuality?: boolean;
}): void {
  const { settings, api, doc, uiRoot, storage, applyQuality = true } = opts;
  const baseA11y = loadA11yPreferences(storage);
  const nextA11y = toA11yPreferences(settings, baseA11y);
  saveA11yPreferences(storage, nextA11y);
  applyA11yPreferencesToHost(uiRoot, nextA11y);

  if (uiRoot) {
    uiRoot.setAttribute(
      'data-aw-look-sensitivity',
      clampLookSensitivity(settings.lookSensitivity).toFixed(2),
    );
    if (settings.invertY) {
      uiRoot.setAttribute('data-aw-invert-y', 'true');
    } else {
      uiRoot.removeAttribute('data-aw-invert-y');
    }
  }

  if (applyQuality) {
    if (typeof api.setQualityPreset === 'function') {
      api.setQualityPreset(resolveQualityPreset(settings.quality, settings.qualityPreset));
    } else {
      api.setQuality?.(settings.quality);
    }
  }
  api.setCraftReducedMotion?.(settings.reducedMotion);
  api.setPerfHud?.(settings.showPerfHud);

  const win = doc.defaultView as
    | (Window & { [OPTIONS_AUDIO_GLOBAL_KEY]?: OptionsAudioDirectorLike })
    | null;
  writeStoredAudioMuted(Boolean(settings.audioMuted), storage);
  applyOptionsAudioToDirector(settings, win?.[OPTIONS_AUDIO_GLOBAL_KEY]);

  if (typeof CustomEvent === 'function') {
    try {
      doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: nextA11y }));
      doc.dispatchEvent(
        new CustomEvent(AUDIO_MUTE_CHANGE_EVENT, {
          detail: { muted: Boolean(settings.audioMuted) },
        }),
      );
      doc.dispatchEvent(new CustomEvent(OPTIONS_CHANGE_EVENT, { detail: settings }));
    } catch {
      // Non-fatal in minimal test documents.
    }
  }
}

/** Builds a clean flag-enabled path preserving the current `/r/<ring>` or `/w/<ring>` path and existing query params. */
export function buildOptionsFlagPath(
  currentPathname: string,
  currentSearch: string,
  flag: string,
): string {
  const safePath =
    typeof currentPathname === 'string' &&
    currentPathname.startsWith('/') &&
    !currentPathname.startsWith('//')
      ? currentPathname
      : '/';
  const rawSearch = typeof currentSearch === 'string' ? currentSearch : '';
  const params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);
  const cleanFlag = typeof flag === 'string' ? flag.trim().toLowerCase() : '';
  if (!cleanFlag || !VALID_FLAG_TOKEN.test(cleanFlag)) {
    const qs = params.toString();
    return qs.length > 0 ? `${safePath}?${qs}` : safePath;
  }
  const existing: string[] = [];
  for (const rawParam of params.getAll('flags')) {
    for (const part of rawParam.split(',')) {
      const token = part.trim();
      if (
        token.length === 0 ||
        token.toLowerCase() === `no-${cleanFlag}` ||
        token.toLowerCase() === `-${cleanFlag}`
      ) {
        continue;
      }
      if (!existing.includes(token)) existing.push(token);
    }
  }
  if (!existing.some((t) => t.toLowerCase() === cleanFlag)) existing.push(cleanFlag);
  params.set('flags', existing.join(','));
  const qs = params.toString();
  return qs.length > 0 ? `${safePath}?${qs}` : safePath;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (sel: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
  }
  return false;
}

export function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean, .aw-clean')) {
    return true;
  }
  return false;
}

function hasOtherOpenModal(
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
): boolean {
  if (!doc) return false;
  const selector = 'dialog[open], [aria-modal="true"]:not([hidden])';
  if (typeof doc.querySelectorAll === 'function') {
    const modals = doc.querySelectorAll(selector);
    if (modals.length === 0) return false;
    // If another modal is open (or stacked above ownDialog), yield to it.
    if (ownDialog && modals.length > 0 && modals[modals.length - 1] !== ownDialog) return true;
    for (let i = 0; i < modals.length; i += 1) {
      if (modals[i] !== ownDialog) return true;
    }
    return false;
  }
  if (typeof doc.querySelector === 'function') {
    const openModal = doc.querySelector(selector);
    return Boolean(openModal && openModal !== ownDialog);
  }
  return false;
}

/** Guarded `,` (`Comma`) hotkey toggling the bare-`/` Options modal. */
export function shouldHandleOptionsHotkey(
  ev: {
    readonly key?: string;
    readonly code?: string;
    readonly keyCode?: number;
    readonly isComposing?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly defaultPrevented?: boolean;
    readonly target?: EventTarget | null;
  },
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return false;
  if (ev.isComposing || ev.keyCode === 229) return false;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return false;
  if (ev.code !== 'Comma' && ev.key !== ',') return false;
  if (isEditableTarget(ev.target ?? null)) return false;
  if (isEditableTarget(doc?.activeElement ?? null)) return false;
  if (isCleanViewActive(doc)) return false;
  if (hasOtherOpenModal(doc, ownDialog)) return false;
  return true;
}

export function shouldCloseOptionsOnEscape(
  ev: {
    readonly key?: string;
    readonly code?: string;
    readonly keyCode?: number;
    readonly isComposing?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly defaultPrevented?: boolean;
  },
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
  ownerDoc: unknown,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return false;
  if (ev.isComposing || ev.keyCode === 229) return false;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return false;
  if (ev.key !== 'Escape' && ev.code !== 'Escape') return false;
  if (!doc || ownerDoc === OPTIONS_NO_ACTIVE_DOC || ownerDoc !== doc) return false;
  if (isCleanViewActive(doc)) return false;
  if (!ownDialog?.open) return false;
  if (hasOtherOpenModal(doc, ownDialog)) return false;
  return true;
}
