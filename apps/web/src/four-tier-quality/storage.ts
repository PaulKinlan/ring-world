import {
  isQualityPreset,
  QUALITY_PRESET_BASE,
  QUALITY_PRESET_MAX_DPR,
  type QualityPreset,
} from '@arcward/core';

/** localStorage key persisting the player's explicit 4-tier quality preset (#4603). */
export const QUALITY_PRESET_STORAGE_KEY = 'arcward.quality-preset.v1';
const LEARNED_KEY = 'arcward.quality-learned.v1';
const PROBE_AFTER_MS = 7 * 86400000;

/** Device-local hint, never an Options choice. Expire it to retry the hardware default. */
export function rememberAutomaticQuality(
  preset: QualityPreset,
  dpr?: number,
  storage?: QualityPresetStorageLike | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem?.(LEARNED_KEY, JSON.stringify({ preset, dpr, at: Date.now() }));
  } catch {
    // Storage can be blocked or full.
  }
}

export function learnedStart(storage?: QualityPresetStorageLike | null) {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem?.(LEARNED_KEY);
    if (!raw) return undefined;
    const { preset, dpr, at } = JSON.parse(raw);
    const age = Date.now() - at;
    if (
      !isQualityPreset(preset) ||
      preset === 'ultra' ||
      !Number.isFinite(at) ||
      age < 0 ||
      age >= PROBE_AFTER_MS
    )
      return undefined;
    if (
      dpr !== undefined &&
      (preset !== 'low' || !Number.isFinite(dpr) || dpr < 0.8 || dpr > QUALITY_PRESET_MAX_DPR.low)
    )
      return undefined;
    return {
      preset,
      quality: QUALITY_PRESET_BASE[preset],
      reason: 'learned' as const,
      ...(typeof dpr === 'number' ? { learnedDpr: dpr } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Storage interface accepted by `loadSavedQualityPreset` / `saveQualityPreset`. */
export interface QualityPresetStorageLike {
  getItem?(key: string): string | null;
  setItem?(key: string, value: string): void;
}

/** Loads a persisted 4-tier quality preset cleanly inside `try/catch`, or `undefined`. */
export function loadSavedQualityPreset(
  storage?: QualityPresetStorageLike | null,
): QualityPreset | undefined {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.getItem !== 'function') return undefined;
    const raw = store.getItem(QUALITY_PRESET_STORAGE_KEY)?.trim().toLowerCase();
    return isQualityPreset(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Persists a 4-tier quality preset cleanly inside `try/catch`; returns false on error. */
export function saveQualityPreset(
  preset: QualityPreset,
  storage?: QualityPresetStorageLike | null,
): boolean {
  if (!isQualityPreset(preset)) return false;
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.setItem !== 'function') return false;
    store.setItem(QUALITY_PRESET_STORAGE_KEY, preset);
    return true;
  } catch {
    return false;
  }
}
