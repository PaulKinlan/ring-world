// Parent-owned surface cave entrances (sinkholes, hillside mouths) and builder starwell shafts.
// Uses bounded two-tier spatial cells (512 m entrances, 16,384 m starwells) with pure arithmetic
// pre-filtering so non-entrance terrain queries incur zero heap allocations and zero terrain probes.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, datan2, dhypot } from '@arcward/detmath';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import {
  buildSinkholeCell,
  buildStarwellCell,
  collectFilteredGridEntrances,
  createEntranceHitPool,
  type EntranceHit,
  type EntranceHitPool,
  sampleEntranceCylinderAt,
} from './entrance-cache.ts';
import {
  type CaveEntrance,
  ENTRANCE_CELL_M,
  getCaveContext,
  normaliseCaveTS,
  STARWELL_CELL_M,
} from './types.ts';

const INV_ENTRANCE_CELL = 1 / ENTRANCE_CELL_M;
const INV_STARWELL_CELL = 1 / STARWELL_CELL_M;
const STARWELL_PROB = 0.93;
const MAX_STARWELL_U32 = Math.floor(STARWELL_PROB * 0xffff_ffff);
const ENTRANCE_TILES_PER_CELL = ENTRANCE_CELL_M / TILE_BASE_M; // 8
const STARWELL_TILES_PER_CELL = STARWELL_CELL_M / TILE_BASE_M; // 256

const scratchTS: [number, number] = [0, 0];
const nearHitPool = createEntranceHitPool();
const queryHitPool = createEntranceHitPool();

export type { EntranceHit };
export { sampleEntranceCylinderAt };

/** In-place deterministic sort of `pool.items[0..pool.count)` (allocation-free insertion sort for small counts). */
function sortEntranceHitPool(pool: EntranceHitPool): void {
  const n = pool.count;
  if (n <= 1) return;
  const items = pool.items;
  if (n <= 24) {
    for (let i = 1; i < n; i++) {
      const cur = items[i];
      if (!cur?.entrance) continue;
      const curDist = cur.distSq;
      const curId = cur.entrance.id;
      let j = i - 1;
      while (j >= 0) {
        const prev = items[j];
        if (
          !prev?.entrance ||
          prev.distSq < curDist ||
          (prev.distSq === curDist && prev.entrance.id <= curId)
        ) {
          break;
        }
        items[j + 1] = prev;
        j--;
      }
      items[j + 1] = cur;
    }
    return;
  }
  const active = items.slice(0, n);
  active.sort((a, b) => a.distSq - b.distSq || (a.entrance?.id ?? 0) - (b.entrance?.id ?? 0));
  for (let i = 0; i < n; i++) {
    const slot = active[i];
    if (slot) items[i] = slot;
  }
}

/**
 * Queries deterministic parent-owned sinkholes, cave mouths, and starwell shafts
 * within horizontal `radiusM` of `centre`, handling `s = 0` ring wrap seamlessly.
 */
export function caveEntrancesNear(
  ctx: RingContext,
  centre: RingPos,
  radiusM: number,
): CaveEntrance[] {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec) ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !centre ||
    typeof centre !== 'object' ||
    Array.isArray(centre) ||
    !Number.isFinite(centre.ts0) ||
    !Number.isFinite(centre.s) ||
    !Number.isFinite(centre.u) ||
    !Number.isFinite(centre.h) ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return [];
  }

  const cctx = getCaveContext(ctx);
  normaliseCaveTS(ctx.tilesAround0, centre.ts0, centre.s, scratchTS);
  const nTs0 = scratchTS[0];
  const nS = scratchTS[1];
  const effectiveR = clamp(radiusM, 0, Math.min(ctx.spec.circumferenceM * 0.45, 100_000));
  nearHitPool.count = 0;

  collectFilteredGridEntrances(
    ctx,
    cctx,
    centre,
    nTs0,
    nS,
    effectiveR,
    ENTRANCE_CELL_M,
    INV_ENTRANCE_CELL,
    ENTRANCE_TILES_PER_CELL,
    cctx.entrancePeriodS,
    cctx.entranceSeed,
    cctx.maxSinkholeU32,
    0x51f2_1a11,
    0.92,
    cctx.entranceCache,
    cctx.entranceOverflowCache,
    buildSinkholeCell,
    nearHitPool,
  );
  collectFilteredGridEntrances(
    ctx,
    cctx,
    centre,
    nTs0,
    nS,
    effectiveR,
    STARWELL_CELL_M,
    INV_STARWELL_CELL,
    STARWELL_TILES_PER_CELL,
    cctx.starwellPeriodS,
    cctx.starwellSeed,
    MAX_STARWELL_U32,
    0x71e3_44a1,
    0.9,
    cctx.starwellCache,
    cctx.starwellOverflowCache,
    buildStarwellCell,
    nearHitPool,
  );

  sortEntranceHitPool(nearHitPool);
  const count = nearHitPool.count;
  const out: CaveEntrance[] = [];
  for (let i = 0; i < count; i++) {
    const ent = nearHitPool.items[i]?.entrance;
    if (ent) out.push(ent);
  }
  return out;
}

/** Compact wrap-safe discovery hit returned by `queryNearbyCaveEntrances`. */
export interface NearbyCaveEntrance {
  entrance: CaveEntrance;
  /** Horizontal distance from queried `pos` wrapped cleanly across `s = 0 / C`, metres. */
  distanceM: number;
  /** Compass bearing from `pos` toward entrance in `[-pi, pi)` (`0 = +s`, `+pi/2 = +u`). */
  bearingRad: number;
  /** Vertical delta `entrance.pos.h - pos.h`, metres. */
  verticalDeltaM: number;
}

const ringContextBySpec = new WeakMap<RingSpec, RingContext>();

function isRingContextObj(v: RingSpec | RingContext): v is RingContext {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.hasOwn(v, 'spec') &&
    Object.hasOwn(v, 'tilesAround0')
  );
}

function resolveCaveQueryContext(ring: RingSpec | RingContext): RingContext | null {
  if (isRingContextObj(ring)) {
    if (
      !ring.spec ||
      typeof ring.spec !== 'object' ||
      Array.isArray(ring.spec) ||
      !Number.isFinite(ring.tilesAround0) ||
      ring.tilesAround0 <= 0 ||
      !Number.isFinite(ring.halfWidthM) ||
      ring.halfWidthM <= 0
    ) {
      return null;
    }
    return ring;
  }
  let ctx = ringContextBySpec.get(ring);
  if (!ctx) {
    try {
      ctx = ringContext(ring);
    } catch {
      return null;
    }
    ringContextBySpec.set(ring, ctx);
  }
  return ctx;
}

/**
 * Fast wrap-safe discovery of nearby sinkholes, cave mouths, and Builders' Starwells around `pos`
 * within `radiusM`. Accepts either a `RingSpec` (cached internally) or a `RingContext`, reuses
 * optional `out` array & slot objects in place for zero-allocation warm-frame hot paths, and uses
 * `@arcward/detmath` exclusively (`dhypot`, `datan2`).
 */
export function queryNearbyCaveEntrances(
  ring: RingSpec | RingContext,
  pos: Readonly<RingPos>,
  radiusM: number,
  out?: NearbyCaveEntrance[],
): NearbyCaveEntrance[] {
  const target: NearbyCaveEntrance[] = Array.isArray(out) ? out : [];
  if (
    !ring ||
    typeof ring !== 'object' ||
    Array.isArray(ring) ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h) ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    target.length = 0;
    return target;
  }

  const ctx = resolveCaveQueryContext(ring);
  if (!ctx) {
    target.length = 0;
    return target;
  }
  const circM = ctx.spec.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) {
    target.length = 0;
    return target;
  }

  const cctx = getCaveContext(ctx);
  normaliseCaveTS(ctx.tilesAround0, pos.ts0, pos.s, scratchTS);
  const nTs0 = scratchTS[0];
  const nS = scratchTS[1];
  const effectiveR = clamp(radiusM, 0, Math.min(circM * 0.45, 100_000));

  queryHitPool.count = 0;
  collectFilteredGridEntrances(
    ctx,
    cctx,
    pos,
    nTs0,
    nS,
    effectiveR,
    ENTRANCE_CELL_M,
    INV_ENTRANCE_CELL,
    ENTRANCE_TILES_PER_CELL,
    cctx.entrancePeriodS,
    cctx.entranceSeed,
    cctx.maxSinkholeU32,
    0x51f2_1a11,
    0.92,
    cctx.entranceCache,
    cctx.entranceOverflowCache,
    buildSinkholeCell,
    queryHitPool,
  );
  collectFilteredGridEntrances(
    ctx,
    cctx,
    pos,
    nTs0,
    nS,
    effectiveR,
    STARWELL_CELL_M,
    INV_STARWELL_CELL,
    STARWELL_TILES_PER_CELL,
    cctx.starwellPeriodS,
    cctx.starwellSeed,
    MAX_STARWELL_U32,
    0x71e3_44a1,
    0.9,
    cctx.starwellCache,
    cctx.starwellOverflowCache,
    buildStarwellCell,
    queryHitPool,
  );

  sortEntranceHitPool(queryHitPool);
  const count = queryHitPool.count;
  for (let i = 0; i < count; i++) {
    const hit = queryHitPool.items[i];
    const entrance = hit?.entrance;
    if (!hit || !entrance) continue;
    const distM = dhypot(hit.ds, hit.du);
    const bearingRad = datan2(hit.du, hit.ds);
    const verticalDeltaM = entrance.pos.h - pos.h;
    const existing = target[i];
    if (existing) {
      existing.entrance = entrance;
      existing.distanceM = distM;
      existing.bearingRad = bearingRad;
      existing.verticalDeltaM = verticalDeltaM;
    } else {
      target.push({ entrance, distanceM: distM, bearingRad, verticalDeltaM });
    }
  }
  target.length = count;
  return target;
}
