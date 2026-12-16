import {
  deltaPosS,
  floorMod,
  normalisePos,
  type RingOverrides,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import { addressPath, isSharedRoutePath } from '../../base-path.ts';
import { sectorOf } from '../../world.ts';
import {
  FAST_TRAVEL_MAX_BOOKMARKS_PER_RING,
  FAST_TRAVEL_MAX_HISTORY,
  FAST_TRAVEL_MAX_NAME_LEN,
  FAST_TRAVEL_STORAGE_KEY,
  type FastTravelBookmark,
  type FastTravelHistoryEntry,
  type FastTravelPose,
  MAX_FAST_TRAVEL_STORAGE_BYTES,
  MAX_FAST_TRAVEL_STORED_RINGS,
} from './types.ts';

/** Sanitizes a user bookmark label into safe trimmed plain text. */
export function sanitizeBookmarkName(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += code < 32 || code === 127 ? ' ' : raw[i];
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, FAST_TRAVEL_MAX_NAME_LEN);
}

const SHARED_FT_TEXT_ENCODER = new TextEncoder();

function exceedsFastTravelStorageBytes(raw: string): boolean {
  if (raw.length > MAX_FAST_TRAVEL_STORAGE_BYTES) return true;
  if (raw.length * 3 <= MAX_FAST_TRAVEL_STORAGE_BYTES) return false;
  return SHARED_FT_TEXT_ENCODER.encode(raw).byteLength > MAX_FAST_TRAVEL_STORAGE_BYTES;
}

function isSafeStorageRingKey(ringKey: string): boolean {
  return (
    typeof ringKey === 'string' &&
    ringKey.length > 0 &&
    ringKey.length <= 128 &&
    ringKey !== '__proto__' &&
    ringKey !== 'constructor' &&
    ringKey !== 'prototype'
  );
}

function isValidBookmark(v: unknown): v is FastTravelBookmark {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const b = v as Record<string, unknown>;
  if (
    !Object.hasOwn(b, 'id') ||
    !Object.hasOwn(b, 'name') ||
    !Object.hasOwn(b, 'ringKey') ||
    !Object.hasOwn(b, 'mode') ||
    !Object.hasOwn(b, 'savedAtMs') ||
    !Object.hasOwn(b, 'pos') ||
    !Object.hasOwn(b, 'look') ||
    typeof b.id !== 'string' ||
    b.id.length === 0 ||
    typeof b.name !== 'string' ||
    b.name.length === 0 ||
    typeof b.ringKey !== 'string' ||
    b.ringKey.length === 0 ||
    (b.mode !== 'walk' && b.mode !== 'fly') ||
    typeof b.savedAtMs !== 'number' ||
    !Number.isFinite(b.savedAtMs)
  ) {
    return false;
  }
  const pos = b.pos as Record<string, unknown> | undefined;
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Object.hasOwn(pos, 'ts0') ||
    !Object.hasOwn(pos, 's') ||
    !Object.hasOwn(pos, 'u') ||
    !Object.hasOwn(pos, 'h') ||
    typeof pos.ts0 !== 'number' ||
    !Number.isFinite(pos.ts0) ||
    typeof pos.s !== 'number' ||
    !Number.isFinite(pos.s) ||
    typeof pos.u !== 'number' ||
    !Number.isFinite(pos.u) ||
    typeof pos.h !== 'number' ||
    !Number.isFinite(pos.h)
  ) {
    return false;
  }
  const look = b.look;
  if (
    !Array.isArray(look) ||
    look.length !== 2 ||
    typeof look[0] !== 'number' ||
    !Number.isFinite(look[0]) ||
    typeof look[1] !== 'number' ||
    !Number.isFinite(look[1])
  ) {
    return false;
  }
  return true;
}

/** Loads persisted bookmarks for `ringKey` from `storage` safely (resilient to malformed/oversized JSON). */
export function loadFastTravelBookmarks(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  ringKey: string,
): readonly FastTravelBookmark[] {
  if (!storage || !isSafeStorageRingKey(ringKey)) return [];
  try {
    const raw = storage.getItem(FAST_TRAVEL_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || exceedsFastTravelStorageBytes(raw)) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const rec = parsed as Record<string, unknown>;
    if (!Object.hasOwn(rec, ringKey)) return [];
    const list = rec[ringKey];
    if (!Array.isArray(list)) return [];
    return list.filter(isValidBookmark).slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
  } catch {
    return [];
  }
}

/** Saves `bookmarks` for `ringKey` without clobbering other rings stored in `arcward.fasttravel.v1`. */
export function saveFastTravelBookmarks(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  ringKey: string,
  bookmarks: readonly FastTravelBookmark[],
): boolean {
  if (!storage || !isSafeStorageRingKey(ringKey)) return false;
  try {
    const map = Object.create(null) as Record<string, FastTravelBookmark[]>;
    const existing = storage.getItem(FAST_TRAVEL_STORAGE_KEY);
    if (
      typeof existing === 'string' &&
      existing.length > 0 &&
      !exceedsFastTravelStorageBytes(existing)
    ) {
      const parsed: unknown = JSON.parse(existing);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        let keptRings = 0;
        for (const k of Object.keys(rec)) {
          if (k === ringKey || !isSafeStorageRingKey(k)) continue;
          if (keptRings >= MAX_FAST_TRAVEL_STORED_RINGS - 1) break;
          const v = rec[k];
          if (Array.isArray(v)) {
            map[k] = v.filter(isValidBookmark).slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
            keptRings++;
          }
        }
      }
    }
    map[ringKey] = bookmarks.slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
    storage.setItem(FAST_TRAVEL_STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

/** Adds a new bookmark at `pose` for `ringKey` and returns the updated capped list. */
export function addFastTravelBookmark(
  existing: readonly FastTravelBookmark[],
  ringKey: string,
  rawName: string,
  pose: FastTravelPose,
  circumferenceM: number,
  nowMs: number,
): readonly FastTravelBookmark[] {
  const name = sanitizeBookmarkName(rawName) || `Spot ${existing.length + 1}`;
  const id = `bm-${Math.trunc(nowMs).toString(36)}-${existing.length}`;
  const entry: FastTravelBookmark = {
    id,
    name,
    ringKey,
    pos: normalisePos(pose.pos, Math.max(TILE_BASE_M, circumferenceM)),
    look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
    mode: pose.mode,
    savedAtMs: nowMs,
  };
  return [entry, ...existing].slice(0, FAST_TRAVEL_MAX_BOOKMARKS_PER_RING);
}

/** Removes bookmark `id` cleanly from `existing`. */
export function removeFastTravelBookmark(
  existing: readonly FastTravelBookmark[],
  id: string,
): readonly FastTravelBookmark[] {
  return existing.filter((b) => b.id !== id);
}

export interface BookmarkShareUrlOptions {
  readonly overrides?: RingOverrides;
  readonly flags?: readonly string[];
  readonly gen?: string;
}

/** Prepends a departure stop onto session warp history, deduping near-identical stops and capping at 6. */
export function pushWarpHistory(
  existing: readonly FastTravelHistoryEntry[],
  label: string,
  pose: FastTravelPose,
  circumferenceM: number,
  nowMs: number,
): readonly FastTravelHistoryEntry[] {
  const C = Math.max(TILE_BASE_M, Number.isFinite(circumferenceM) ? circumferenceM : 262_144);
  const normPos = normalisePos(pose.pos, C);
  const top = existing[0];
  if (top) {
    const d = dhypot(
      dhypot(deltaPosS(top.pos, normPos, C), top.pos.u - normPos.u),
      top.pos.h - normPos.h,
    );
    if (d < 5 && top.mode === pose.mode) return existing;
  }
  const safeLabel = sanitizeBookmarkName(label) || 'Previous Spot';
  const entry: FastTravelHistoryEntry = {
    id: `hist-${Math.trunc(nowMs).toString(36)}-${existing.length}`,
    label: safeLabel,
    pos: normPos,
    look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
    mode: pose.mode,
    visitedAtMs: nowMs,
  };
  return [entry, ...existing].slice(0, FAST_TRAVEL_MAX_HISTORY);
}

const RAD_TO_DEG = 180 / Math.PI;

function roundKm(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1_000) / 1_000 : 0;
}

/**
 * Builds a canonical `@arcward/address` shareable link (`/r/<ring>/<sector>/<x>,<y>` or
 * `/w/<ring>/<sector>/<x>,<y>`) that round-trips cleanly through `parseAddress` & `placeFromAddress`.
 */
export function buildBookmarkShareUrl(
  pathname: string,
  ringName: string,
  bookmark: Pick<FastTravelBookmark, 'pos' | 'mode'> & {
    readonly look?: readonly [number, number];
  },
  specOrCircumference: RingSpec | number,
  options?: BookmarkShareUrlOptions,
): string {
  const shared = isSharedRoutePath(pathname);
  const safeRing = ringName.replace(/[^a-zA-Z0-9_-]/g, '') || 'amber-hollow';
  const spec: RingSpec =
    typeof specOrCircumference === 'number'
      ? ({
          name: safeRing,
          circumferenceM: Math.max(
            TILE_BASE_M,
            Number.isFinite(specOrCircumference) ? specOrCircumference : 262_144,
          ),
          widthM: 64_000,
          ringClass: 'bishop',
          radiusM: 1_000_000,
        } as RingSpec)
      : specOrCircumference;

  const normPos = normalisePos(bookmark.pos, Math.max(TILE_BASE_M, spec.circumferenceM));
  const sec = sectorOf(spec, normPos);

  const overrides: RingOverrides = options?.overrides
    ? { ...options.overrides }
    : spec.ringClass && spec.ringClass !== 'great'
      ? { ringClass: spec.ringClass }
      : {};
  const flags = options?.flags ? [...options.flags] : [];
  const addr: WorldAddress = {
    ring: safeRing,
    shared,
    sector: sec.sector,
    x: roundKm(sec.x),
    y: roundKm(sec.y),
    overrides,
    flags,
  };
  if (bookmark.mode === 'fly' && Number.isFinite(normPos.h) && normPos.h > 0) {
    addr.alt = Math.round(normPos.h);
  }
  if (
    Array.isArray(bookmark.look) &&
    bookmark.look.length >= 2 &&
    Number.isFinite(bookmark.look[0]) &&
    Number.isFinite(bookmark.look[1])
  ) {
    addr.look = [
      floorMod(bookmark.look[0] * RAD_TO_DEG, 360),
      clamp(bookmark.look[1] * RAD_TO_DEG, -90, 90),
    ];
  }
  if (options?.gen) addr.gen = options.gen;
  return addressPath(addr);
}
