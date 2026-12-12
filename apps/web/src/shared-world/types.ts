// Shared types and exact Level-5 (`2,048 m`) region geometry for Phase-1 shared-world
// async persistence (`/_/w/:ringKey/region/:rs/:ru` and `/_/w/:ringKey/ops`).
import { type RingPos, TILE_BASE_M } from '@arcward/core';

/** Feature flag enabling Phase-1 shared-world async sync (`?flags=shared-world-sync`). */
export const SHARED_WORLD_SYNC_FLAG = 'shared-world-sync';

/** Collector HTTP route prefix for shared-world endpoints (matches `@arcward/collector`). */
export const SHARED_WORLD_ENDPOINT_PREFIX = '/_/w/';

/** Exact Level-5 terrain tile edge (`tileEdgeM(5) = 2,048 m`), dividing `CIRC_QUANTUM_M` cleanly. */
export const SHARED_WORLD_REGION_EDGE_M = 2048;

/** Distance from a region edge within which border-adjacent regions are also synced, metres. */
export const SHARED_WORLD_BORDER_MARGIN_M = 256;

/** Inclusive magnitude limit for integer region coordinates (`rs`, `ru`), matching collector `WORLD_MAX_REGION_COORD`. */
export const SHARED_WORLD_MAX_REGION_COORD = 1_000_000_000;

export function isBoundedRegionCoord(n: unknown): n is number {
  return (
    typeof n === 'number' && Number.isSafeInteger(n) && Math.abs(n) <= SHARED_WORLD_MAX_REGION_COORD
  );
}

export type SharedWorldOpKind = 'cairn' | 'echo-stone' | 'marking' | 'craft-ghost';
export type SharedWorldAuthorKind = 'human' | 'agent';
export type SharedWorldStripSurface =
  | 'open-ring'
  | 'option-a-cylinder'
  | 'land-strip'
  | 'window-strip';

export interface SharedWorldHabitatSpec {
  readonly generator?: string;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly circumferenceM: number;
}

export interface SharedWorldHabitatMetadata {
  readonly generator: string;
  readonly ends: 'rim' | 'caps';
  readonly optionBPairCount: number;
}

export interface SharedWorldStripClassification {
  readonly surface: SharedWorldStripSurface;
  readonly onWindow: boolean;
  readonly stripIndex: number;
  readonly pairCount: number;
}

export interface SharedWorldRegionCoord {
  readonly rs: number;
  readonly ru: number;
}

export interface SharedWorldOpSubmission {
  readonly rs: number;
  readonly ru: number;
  readonly kind: SharedWorldOpKind;
  readonly action: string;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: SharedWorldAuthorKind;
  readonly simTimeS: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface SharedWorldOpRecord extends SharedWorldOpSubmission {
  readonly seq: number;
  readonly ringKey: string;
  readonly createdAt: number;
}

export interface SharedWorldRegionPage {
  readonly ringKey: string;
  readonly region: {
    readonly rs: number;
    readonly ru: number;
    readonly edgeM: number;
  };
  readonly since: number;
  readonly nextSeq: number;
  readonly hasMore: boolean;
  readonly ops: readonly SharedWorldOpRecord[];
}

export type SharedWorldRejectionKind = 'permanent' | 'exhausted' | 'evicted';

/** Upper bound on `SharedWorldSyncClientOptions.maxPendingOps` (`1..1024`). */
export const SHARED_WORLD_MAX_PENDING_OPS_LIMIT = 1024;
const MIN_TRACKED_OPTIMISTIC_OPS = 256;

export interface SharedWorldRejectedOp {
  readonly op: SharedWorldOpSubmission;
  readonly status: number;
  readonly reason: string;
  readonly kind?: SharedWorldRejectionKind;
}

export interface SharedWorldAckOp {
  readonly ringKey: string;
  readonly op: SharedWorldOpSubmission;
  readonly duplicate: boolean;
}

/** Derives the optimistic rollback tracking floor from a client's `maxPendingOps` (#5352). */
export function resolveMaxTrackedOptimisticOps(rawMaxPending: unknown): number {
  return Math.max(
    MIN_TRACKED_OPTIMISTIC_OPS,
    typeof rawMaxPending === 'number' && Number.isFinite(rawMaxPending) && rawMaxPending > 0
      ? Math.floor(rawMaxPending)
      : SHARED_WORLD_MAX_PENDING_OPS_LIMIT,
  );
}

/** Trims tracked optimistic rollback records once queue depth settles beyond the active pending cap (#5352). */
export function trimOptimisticRollbackMap(
  optimistic: Map<string, SharedWorldOpSubmission>,
  maxTrackedOptimisticOps: number,
  pendingCount: unknown,
): void {
  if (optimistic.size <= maxTrackedOptimisticOps) return;
  const cap = Math.max(
    maxTrackedOptimisticOps,
    typeof pendingCount === 'number' && Number.isFinite(pendingCount) && pendingCount > 0
      ? Math.min(maxTrackedOptimisticOps * 2, Math.floor(pendingCount))
      : 0,
  );
  while (optimistic.size > cap) {
    const oldest = optimistic.keys().next().value;
    if (oldest === undefined) break;
    optimistic.delete(oldest);
  }
}

const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

/** Inserts `value` into a bounded FIFO `Set`, evicting the oldest entry once `maxSize` is reached. */
export function addBoundedSet<T>(set: Set<T>, value: T, maxSize: number): void {
  if (set.has(value)) return;
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(value);
}

/** Validates an untrusted remote `RingPos` payload before applying it to local op-logs. */
export function isValidSharedWorldPos(raw: unknown): raw is RingPos {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  const ts0 = Object.hasOwn(p, 'ts0') ? p.ts0 : undefined;
  const s = Object.hasOwn(p, 's') ? p.s : undefined;
  const u = Object.hasOwn(p, 'u') ? p.u : undefined;
  const h = Object.hasOwn(p, 'h') ? p.h : undefined;
  return (
    typeof ts0 === 'number' &&
    Number.isSafeInteger(ts0) &&
    ts0 >= INT32_MIN &&
    ts0 <= INT32_MAX &&
    typeof s === 'number' &&
    Number.isFinite(s) &&
    Math.abs(s) <= 1e6 &&
    typeof u === 'number' &&
    Number.isFinite(u) &&
    Math.abs(u) <= 1e10 &&
    typeof h === 'number' &&
    Number.isFinite(h) &&
    Math.abs(h) <= 1e7
  );
}

export interface SharedWorldRegionHandoffEvent {
  readonly ringKey: string;
  readonly from: SharedWorldRegionCoord | null;
  readonly to: SharedWorldRegionCoord;
  readonly enteredRegions: readonly SharedWorldRegionCoord[];
  readonly activeRegions: readonly SharedWorldRegionCoord[];
  readonly handoffCount: number;
  readonly generator: string;
  readonly optionBPairCount: number;
  readonly stripSurface: SharedWorldStripSurface;
}

export interface SharedWorldSyncTelemetry {
  readonly handoffCount: number;
  readonly sentCount: number;
  readonly retryCount: number;
  readonly rejectedCount: number;
  readonly exhaustedCount: number;
  readonly evictedCount: number;
  readonly lastRetryDelayMs: number;
  readonly pullRetryCount: number;
  readonly lastPullBackoffMs: number;
  readonly nextPullAllowedMs: number;
  readonly trackedCursors: number;
}

export interface SharedWorldSyncStatus {
  readonly active: boolean;
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly generator: string;
  readonly habitatEnds: 'rim' | 'caps';
  readonly optionBPairCount: number;
  readonly stripSurface: SharedWorldStripSurface;
  readonly region: SharedWorldRegionCoord | null;
  readonly activeRegions: readonly SharedWorldRegionCoord[];
  readonly hideAgents: boolean;
  readonly pendingCount: number;
  readonly appliedCount: number;
  readonly handoffCount: number;
  readonly retryCount: number;
  readonly rejectedCount: number;
  readonly evictedCount: number;
  readonly online: boolean;
  readonly lastError: string | null;
}

/** True iff `pathname` addresses a canonical shared world (`/w/<ring>...`), never `/r/`. */
export function isSharedWorldPathname(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  return pathname === '/w' || pathname.startsWith('/w/');
}

/** Normalizes any built-in (`>= 24`) or future worldgen generator slug, defaulting to `'ring-v1'`. */
export function normalizeSharedWorldGenerator(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return 'ring-v1';
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : 'ring-v1';
}

/**
 * Resolves O'Neill Option B Land/Window pair count (`3` for `3L+3W`), normalizing even (`bands: 6`),
 * odd (`bands: 3`), and defaulted `generator: 'oneill-banded-v1'` (when `bands` is omitted).
 * Returns `0` for Open Rings (`ends !== 'caps'`) and Option A continuous cylinders (`bands: 1`).
 */
export function resolveSharedWorldOptionBPairCount(
  spec: Pick<SharedWorldHabitatSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, n / 2) : Math.min(12, n);
  }
  return normalizeSharedWorldGenerator(spec.generator) === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Classifies whether `pos` lies on an Open Ring, Option A continuous cylinder, Option B solid
 * Land Strip, or Option B structural glass Window Strip using wrap-safe multi-tile `absS`.
 */
export function classifySharedWorldStrip(
  pos: Readonly<RingPos> | null | undefined,
  spec: SharedWorldHabitatSpec | null | undefined,
): SharedWorldStripClassification {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') {
    return { surface: 'open-ring', onWindow: false, stripIndex: 0, pairCount: 0 };
  }
  const pairCount = resolveSharedWorldOptionBPairCount(spec);
  if (pairCount <= 0) {
    return { surface: 'option-a-cylinder', onWindow: false, stripIndex: 0, pairCount: 0 };
  }
  const circ = spec.circumferenceM;
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circ) ||
    circ <= 0
  ) {
    return { surface: 'land-strip', onWindow: false, stripIndex: 1, pairCount };
  }
  const stripCount = pairCount * 2;
  const sWrapped = wrapSharedWorldAbsS(pos, circ);
  const stripIdx = floorMod(Math.floor((sWrapped / circ) * stripCount), stripCount);
  const onWindow = stripIdx % 2 === 1;
  return {
    surface: onWindow ? 'window-strip' : 'land-strip',
    onWindow,
    stripIndex: Math.floor(stripIdx / 2) + 1,
    pairCount,
  };
}

function floorMod(n: number, m: number): number {
  const r = n % m;
  return r < 0 ? r + m : r === 0 ? 0 : r;
}

/**
 * Computes wrapped longitudinal metres in `[0, circumferenceM)` safely even for extreme `ts0`/`s`,
 * avoiding `ts0 * TILE_BASE_M` float64 overflow or precision swallow.
 */
export function wrapSharedWorldAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  if (Math.abs(ts0) <= 1e13 && Math.abs(s) <= 1e15) {
    const direct = ts0 * TILE_BASE_M + s;
    if (Number.isFinite(direct)) {
      const w = floorMod(direct, circumferenceM);
      return w >= circumferenceM ? 0 : w;
    }
  }
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const baseMod =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 && Number.isInteger(tilesPerRing)
      ? floorMod(floorMod(ts0, tilesPerRing) * TILE_BASE_M, circumferenceM)
      : floorMod(floorMod(ts0, circumferenceM) * TILE_BASE_M, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const combined = baseMod + sMod;
  if (!Number.isFinite(combined)) return 0;
  const wrapped = floorMod(combined, circumferenceM);
  return wrapped >= circumferenceM ? 0 : wrapped;
}

/** Stable string key for a `(rs, ru)` region coordinate pair. */
export function regionKey(coord: Readonly<SharedWorldRegionCoord>): string {
  return `${coord.rs}:${coord.ru}`;
}

/**
 * Maps a `RingPos` to its exact Level-5 (`2,048 m`) shared-world region `(rs, ru)`,
 * wrapping `rs` cleanly around `circumferenceM` with zero seam at `s = 0 / C`.
 */
export function regionCoordForPos(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): SharedWorldRegionCoord {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return { rs: 0, ru: 0 };
  }
  const sWrapped = wrapSharedWorldAbsS(pos, circumferenceM);
  const u = typeof pos.u === 'number' && Number.isFinite(pos.u) ? pos.u : 0;
  const regionsPerRing = Math.max(1, Math.round(circumferenceM / SHARED_WORLD_REGION_EDGE_M));
  const rawRs = Math.floor(sWrapped / SHARED_WORLD_REGION_EDGE_M);
  const rs = floorMod(rawRs, regionsPerRing);
  const ru = Math.floor(u / SHARED_WORLD_REGION_EDGE_M);
  return { rs: rs === 0 ? 0 : rs, ru: ru === 0 ? 0 : ru };
}

/**
 * Returns the standing region plus up to 3 border-adjacent regions when within `borderMarginM`
 * of a `2,048 m` region boundary (wrapping `rs` cleanly across the `s = 0 / C` seam).
 */
export function neighborRegionCoords(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
  borderMarginM = SHARED_WORLD_BORDER_MARGIN_M,
): SharedWorldRegionCoord[] {
  const base = regionCoordForPos(pos, circumferenceM);
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return [base];
  }
  const margin =
    typeof borderMarginM === 'number' && Number.isFinite(borderMarginM) && borderMarginM > 0
      ? Math.min(SHARED_WORLD_REGION_EDGE_M * 0.49, borderMarginM)
      : 0;
  if (margin <= 0) return [base];

  const sWrapped = wrapSharedWorldAbsS(pos, circumferenceM);
  const u = Number.isFinite(pos.u) ? pos.u : 0;
  const regionsPerRing = Math.max(1, Math.round(circumferenceM / SHARED_WORLD_REGION_EDGE_M));
  const localS = sWrapped - base.rs * SHARED_WORLD_REGION_EDGE_M;
  const localU = u - base.ru * SHARED_WORLD_REGION_EDGE_M;

  const dsList: number[] = [0];
  if (regionsPerRing > 1) {
    if (localS < margin) dsList.push(-1);
    else if (localS > SHARED_WORLD_REGION_EDGE_M - margin) dsList.push(1);
  }
  const duList: number[] = [0];
  if (localU < margin) duList.push(-1);
  else if (localU > SHARED_WORLD_REGION_EDGE_M - margin) duList.push(1);

  const out: SharedWorldRegionCoord[] = [];
  const seen = new Set<string>();
  for (const ds of dsList) {
    for (const du of duList) {
      const rs = floorMod(base.rs + ds, regionsPerRing);
      const ru = base.ru + du;
      const coord: SharedWorldRegionCoord = { rs: rs === 0 ? 0 : rs, ru: ru === 0 ? 0 : ru };
      const k = regionKey(coord);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(coord);
      }
    }
  }
  return out;
}
