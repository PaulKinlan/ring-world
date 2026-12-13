// Safe persistence & normalization for `arcward.options.v1` preferences.
// Extracted from `preferences.ts` to keep every source module strictly modular and bounded.
import type { LifeDensityMode } from './life-density.ts';

export const OPTIONS_STORAGE_KEY = 'arcward.options.v1';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_FLAG_RE = /^[a-z0-9-]+$/;

export const DEFAULT_CAMERA_FOV_DEG = 80;
export const MIN_CAMERA_FOV_DEG = 50;
export const MAX_CAMERA_FOV_DEG = 110;
export const CAMERA_FOV_CHANGE_EVENT = 'arcward:camera-fov';

/** Clamps a horizontal camera field of view (degrees) into `[50, 110]` (fallback `80`). */
export function clampCameraFovDeg(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_CAMERA_FOV_DEG;
  return Math.round(Math.min(MAX_CAMERA_FOV_DEG, Math.max(MIN_CAMERA_FOV_DEG, raw)));
}

export interface OptionsPreferences {
  readonly version: 1;
  /** Per-flag user overrides (`true` = enabled by user, `false` = disabled by user). */
  readonly flagOverrides: Readonly<Record<string, boolean>>;
  /** Quick master audio mute managed alongside `arcward.a11y.v1` gain sliders. */
  readonly audioMuted: boolean;
  /** Resting horizontal camera FOV in degrees at 16:9 (`50..110`, default `80`, #4857). */
  readonly fovDeg: number;
  readonly lifeDensity?: LifeDensityMode;
}

export const DEFAULT_OPTIONS_PREFERENCES: OptionsPreferences = Object.freeze({
  version: 1,
  flagOverrides: Object.freeze({}),
  audioMuted: false,
  fovDeg: DEFAULT_CAMERA_FOV_DEG,
  lifeDensity: 'serene',
});

/** Normalizes untrusted or partial stored preferences safely (zero prototype pollution). */
export function normalizeOptionsPreferences(raw: unknown): OptionsPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_OPTIONS_PREFERENCES;
  }
  const obj = raw as Record<string, unknown>;
  const flagOverrides: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
  const rawOverrides = Object.hasOwn(obj, 'flagOverrides') ? obj.flagOverrides : undefined;
  if (rawOverrides && typeof rawOverrides === 'object' && !Array.isArray(rawOverrides)) {
    for (const [key, val] of Object.entries(rawOverrides as Record<string, unknown>)) {
      const clean = key.trim().toLowerCase();
      if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(clean)) continue;
      if (!VALID_FLAG_RE.test(clean) || typeof val !== 'boolean') continue;
      flagOverrides[clean] = val;
    }
  }
  const plainOverrides: Record<string, boolean> = {};
  for (const k of Object.keys(flagOverrides).sort()) {
    plainOverrides[k] = Boolean(flagOverrides[k]);
  }
  const rawAudioMuted = Object.hasOwn(obj, 'audioMuted') ? obj.audioMuted : undefined;
  const density = Object.hasOwn(obj, 'lifeDensity') ? obj.lifeDensity : undefined;
  const rawFovDeg = Object.hasOwn(obj, 'fovDeg') ? obj.fovDeg : undefined;
  return Object.freeze({
    version: 1,
    flagOverrides: Object.freeze(plainOverrides),
    audioMuted: rawAudioMuted === true,
    fovDeg: clampCameraFovDeg(rawFovDeg),
    lifeDensity: density === 'minimal' || density === 'rich' ? density : 'serene',
  });
}

/** Reads persisted `arcward.options.v1` preferences safely (never throws in SSR / private browsing). */
export function loadOptionsPreferences(
  storage?: Pick<Storage, 'getItem'> | null,
): OptionsPreferences {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return DEFAULT_OPTIONS_PREFERENCES;
  try {
    const raw = target.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_OPTIONS_PREFERENCES;
    return normalizeOptionsPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_OPTIONS_PREFERENCES;
  }
}

/** Keys the Drawer owns inside the shared `arcward.options.v1` object. */
const DRAWER_PREFERENCE_KEYS: ReadonlySet<string> = new Set([
  'version',
  'flagOverrides',
  'audioMuted',
  'fovDeg',
  'lifeDensity',
]);
/** Same cap as the ⚙ Options panel uses for this key; larger blobs are treated as corrupt. */
const MAX_SHARED_OPTIONS_BYTES = 16 * 1024;

/**
 * Keys other writers keep in `arcward.options.v1` (the ⚙ Options panel stores quality, UI
 * scale, FPS counter and audio there). Read back so a Drawer save never erases them (#4741).
 */
function readForeignOptionKeys(target: Partial<Pick<Storage, 'getItem'>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof target.getItem !== 'function') return out;
  try {
    const raw = target.getItem(OPTIONS_STORAGE_KEY);
    if (!raw || raw.length > MAX_SHARED_OPTIONS_BYTES) return out;
    const prev: unknown = JSON.parse(raw);
    if (!prev || typeof prev !== 'object' || Array.isArray(prev)) return out;
    for (const [key, value] of Object.entries(prev as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key) || DRAWER_PREFERENCE_KEYS.has(key)) continue;
      out[key] = value;
    }
  } catch {
    // Corrupt shared data: drop it and write the Drawer's own keys only.
  }
  return out;
}

/**
 * Writes normalized preferences safely to storage, keeping keys owned by the ⚙ Options panel.
 * Returns false if storage rejects.
 */
export function saveOptionsPreferences(
  prefs: OptionsPreferences,
  storage?: (Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'getItem'>>) | null,
): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    const merged = Object.assign(readForeignOptionKeys(target), normalizeOptionsPreferences(prefs));
    target.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(merged));
    return true;
  } catch {
    return false;
  }
}
