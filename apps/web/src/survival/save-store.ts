// Isolated per-ring Survival save & preferences storage (`arcward.survival.save.v1.*`,
// `arcward.survival.prefs.v1`) alongside Explore saves (#5967, Design 75 §9–10).
import type { RingPos } from '@arcward/core';
import type { CampWorldSnapshot, DroppedPackWorldSnapshot } from '@arcward/sim';
import { isSharedWorldPath } from '../shared-world/pathname.ts';
import {
  MAX_SURVIVAL_STORAGE_BYTES,
  SURVIVAL_PREFS_KEY,
  SURVIVAL_SAVE_PREFIX,
  type SurvivalHintId,
  type SurvivalHintsSeen,
  type SurvivalPlayMode,
  type SurvivalPreferences,
  type SurvivalSaveSnapshot,
} from './types.ts';

export type SurvivalStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8 = typeof TextEncoder === 'function' ? new TextEncoder() : null;

const DEFAULT_PREFS: SurvivalPreferences = {
  alwaysMeters: false,
  screenCuesEnabled: true,
  newRingMode: 'survival',
  hintsSeen: {
    'check-yourself': false,
    'make-camp': false,
    'danger-rating': false,
  },
};

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || BANNED_KEYS.has(key)) {
    return undefined;
  }
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function asRec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function clampFinite(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  const rec = asRec(raw);
  if (!rec) return null;
  const ts0 = own(rec, 'ts0');
  const s = own(rec, 's');
  const u = own(rec, 'u');
  const h = own(rec, 'h');
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return { ts0, s, u, h };
}

function exceedsStorageLimit(raw: string): boolean {
  if (raw.length > MAX_SURVIVAL_STORAGE_BYTES) return true;
  if (UTF8 && raw.length > Math.floor(MAX_SURVIVAL_STORAGE_BYTES / 3)) {
    return UTF8.encode(raw).byteLength > MAX_SURVIVAL_STORAGE_BYTES;
  }
  return false;
}

function hasBannedOwnKey(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  for (const k of Object.keys(raw as Record<string, unknown>)) {
    if (BANNED_KEYS.has(k)) return true;
  }
  return false;
}

export function resolveSurvivalPlayerId(explicit?: string | null): string {
  const clean = typeof explicit === 'string' ? explicit.trim() : '';
  if (clean.length > 0 && clean.length <= 64 && !BANNED_KEYS.has(clean)) {
    return clean;
  }
  return 'local-player';
}

/**
 * Builds the isolated storage scope key (`r:<ringKey>` vs `w:<ringKey>:<playerId>`) so Explore
 * saves stay completely untouched and shared worlds isolate per-player survival saves.
 */
export function buildSurvivalScopeKey(
  ringKey: string,
  pathname = '/',
  playerId?: string | null,
): string {
  const safeRing = typeof ringKey === 'string' && ringKey.length > 0 ? ringKey : 'default';
  if (isSharedWorldPath(pathname)) {
    return `w:${safeRing}:${resolveSurvivalPlayerId(playerId)}`;
  }
  return `r:${safeRing}`;
}

export function loadSurvivalPreferences(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): SurvivalPreferences {
  if (!storage) return { ...DEFAULT_PREFS, hintsSeen: { ...DEFAULT_PREFS.hintsSeen } };
  try {
    const raw = storage.getItem(SURVIVAL_PREFS_KEY);
    if (typeof raw !== 'string' || !raw || exceedsStorageLimit(raw)) {
      return { ...DEFAULT_PREFS, hintsSeen: { ...DEFAULT_PREFS.hintsSeen } };
    }
    const parsed: unknown = JSON.parse(raw);
    const rec = asRec(parsed);
    if (!rec || hasBannedOwnKey(rec)) {
      return { ...DEFAULT_PREFS, hintsSeen: { ...DEFAULT_PREFS.hintsSeen } };
    }
    const hintsRaw = asRec(own(rec, 'hintsSeen'));
    const hintsSeen: SurvivalHintsSeen = {
      'check-yourself': own(hintsRaw, 'check-yourself') === true,
      'make-camp': own(hintsRaw, 'make-camp') === true,
      'danger-rating': own(hintsRaw, 'danger-rating') === true,
    };
    const rawNewMode = own(rec, 'newRingMode');
    return {
      alwaysMeters: own(rec, 'alwaysMeters') === true,
      screenCuesEnabled: own(rec, 'screenCuesEnabled') !== false,
      newRingMode: rawNewMode === 'explore' ? 'explore' : 'survival',
      hintsSeen,
    };
  } catch {
    return { ...DEFAULT_PREFS, hintsSeen: { ...DEFAULT_PREFS.hintsSeen } };
  }
}

export function saveSurvivalPreferences(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  prefs: SurvivalPreferences,
): void {
  if (!storage) return;
  try {
    storage.setItem(SURVIVAL_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-browsing blocks cleanly.
  }
}

export function nextUnseenSurvivalHint(prefs: SurvivalPreferences): SurvivalHintId | null {
  if (!prefs.hintsSeen['check-yourself']) return 'check-yourself';
  if (!prefs.hintsSeen['make-camp']) return 'make-camp';
  if (!prefs.hintsSeen['danger-rating']) return 'danger-rating';
  return null;
}

export function loadSurvivalSave(
  scopeKey: string,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): SurvivalSaveSnapshot | null {
  if (!scopeKey || !storage) return null;
  try {
    const raw = storage.getItem(`${SURVIVAL_SAVE_PREFIX}${scopeKey}`);
    if (typeof raw !== 'string' || !raw || exceedsStorageLimit(raw)) return null;
    const parsed: unknown = JSON.parse(raw);
    const rec = asRec(parsed);
    if (!rec || hasBannedOwnKey(rec) || own(rec, 'v') !== 1) return null;
    const survRec = asRec(own(rec, 'survival'));
    const campsRec = asRec(own(rec, 'camps'));
    const deathRec = asRec(own(rec, 'death'));
    const ladderRec = asRec(own(rec, 'ladder'));
    if (!survRec || !campsRec || !deathRec || !ladderRec) return null;

    const rawStations = own(ladderRec, 'repairedStations');
    const repairedStations = Array.isArray(rawStations)
      ? rawStations.filter((s): s is string => typeof s === 'string' && !BANNED_KEYS.has(s))
      : [];
    const rawMins = own(ladderRec, 'minutesByStep');
    const minutesByStep = Array.isArray(rawMins)
      ? rawMins.slice(0, 8).map((m) => (typeof m === 'number' && Number.isFinite(m) ? m : null))
      : [];

    const activeMode: SurvivalPlayMode =
      own(rec, 'activeMode') === 'explore' ? 'explore' : 'survival';
    const rawPending = own(rec, 'pendingMode');
    const pendingMode: SurvivalPlayMode | null =
      rawPending === 'explore' || rawPending === 'survival' ? rawPending : null;

    return {
      v: 1,
      scopeKey:
        typeof own(rec, 'scopeKey') === 'string' ? (own(rec, 'scopeKey') as string) : scopeKey,
      ringKey: typeof own(rec, 'ringKey') === 'string' ? (own(rec, 'ringKey') as string) : '',
      shared: own(rec, 'shared') === true,
      ownerId: resolveSurvivalPlayerId(own(rec, 'ownerId') as string | undefined),
      activeMode,
      pendingMode,
      savedAtMs: clampFinite(own(rec, 'savedAtMs'), 0, Number.MAX_SAFE_INTEGER, 0),
      elapsedPlayS: clampFinite(own(rec, 'elapsedPlayS'), 0, 1e9, 0),
      arrivalPos: sanitizeRingPos(own(rec, 'arrivalPos')),
      playerPos: sanitizeRingPos(own(rec, 'playerPos')),
      survival: {
        hydration: clampFinite(own(survRec, 'hydration'), 0, 100, 100),
        nutrition: clampFinite(own(survRec, 'nutrition'), 0, 100, 100),
        warmth: clampFinite(own(survRec, 'warmth'), 0, 100, 100),
        air: clampFinite(own(survRec, 'air'), 0, 100, 100),
        health: clampFinite(own(survRec, 'health'), 0, 100, 100),
        wetness: clampFinite(own(survRec, 'wetness'), 0, 1, 0),
        respawnCount: Math.trunc(clampFinite(own(survRec, 'respawnCount'), 0, 1_000_000, 0)),
        needsRespawn: own(survRec, 'needsRespawn') === true,
      },
      pack: own(rec, 'pack'),
      camps: campsRec as unknown as CampWorldSnapshot,
      death: deathRec as unknown as DroppedPackWorldSnapshot,
      ladder: {
        reached: Math.trunc(clampFinite(own(ladderRec, 'reached'), 1, 6, 1)),
        arrivalGranted: own(ladderRec, 'arrivalGranted') !== false,
        everRepaired: own(ladderRec, 'everRepaired') === true,
        repairedStations,
        minutesByStep,
      },
    };
  } catch {
    return null;
  }
}

export function saveSurvivalSave(
  scopeKey: string,
  snapshot: SurvivalSaveSnapshot,
  storage: Pick<Storage, 'setItem'> | null | undefined,
): void {
  if (!scopeKey || !storage) return;
  try {
    const json = JSON.stringify(snapshot);
    if (!exceedsStorageLimit(json)) {
      storage.setItem(`${SURVIVAL_SAVE_PREFIX}${scopeKey}`, json);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions cleanly.
  }
}
