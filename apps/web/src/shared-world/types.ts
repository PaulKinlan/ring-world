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

export type SharedWorldOpKind = 'cairn' | 'echo-stone' | 'marking' | 'craft-ghost';
export type SharedWorldAuthorKind = 'human' | 'agent';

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

export interface SharedWorldRegionHandoffEvent {
  readonly ringKey: string;
  readonly from: SharedWorldRegionCoord | null;
  readonly to: SharedWorldRegionCoord;
  readonly enteredRegions: readonly SharedWorldRegionCoord[];
  readonly activeRegions: readonly SharedWorldRegionCoord[];
  readonly handoffCount: number;
}

export interface SharedWorldSyncTelemetry {
  readonly handoffCount: number;
  readonly sentCount: number;
  readonly retryCount: number;
  readonly rejectedCount: number;
  readonly exhaustedCount: number;
  readonly evictedCount: number;
  readonly lastRetryDelayMs: number;
  readonly trackedCursors: number;
}

export interface SharedWorldSyncStatus {
  readonly active: boolean;
  readonly sharedMode: boolean;
  readonly ringKey: string;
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

function floorMod(n: number, m: number): number {
  const r = n % m;
  return r < 0 ? r + m : r;
}

/**
 * Computes wrapped longitudinal metres in `[0, circumferenceM)` safely even for extreme `ts0`,
 * avoiding `ts0 * TILE_BASE_M` float64 overflow.
 */
function wrappedAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesPerRing) || tilesPerRing <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const wrappedTile = floorMod(ts0, tilesPerRing);
  const absM = wrappedTile * TILE_BASE_M + s;
  const wrapped = floorMod(absM, circumferenceM);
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
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { rs: 0, ru: 0 };
  }
  const sWrapped = wrappedAbsS(pos, circumferenceM);
  const u = Number.isFinite(pos.u) ? pos.u : 0;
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
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return [base];
  const margin =
    Number.isFinite(borderMarginM) && borderMarginM > 0
      ? Math.min(SHARED_WORLD_REGION_EDGE_M * 0.49, borderMarginM)
      : 0;
  if (margin <= 0) return [base];

  const sWrapped = wrappedAbsS(pos, circumferenceM);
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
