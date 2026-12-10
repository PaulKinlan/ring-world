// Parent-owned surface cave entrances (sinkholes, hillside mouths) and builder starwell shafts.
// Uses bounded two-tier spatial cells (512 m entrances, 16,384 m starwells) with pure arithmetic
// pre-filtering so non-entrance terrain queries incur zero heap allocations and zero terrain probes.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, datan2, dhypot, dsqrt } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  ringContext,
  sampleProvinceInto,
} from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { baseFoundationHeightAt, FOUNDATION_SHELL_MARGIN_M } from '../volume/foundation.ts';
import { isCavePosInOneillWindow, ONEILL_CAVE_WINDOW_MARGIN_FRAC } from './profiles.ts';
import {
  type CaveContext,
  type CaveEntrance,
  type CaveEntranceKind,
  type CaveTheme,
  ENTRANCE_CELL_M,
  getCaveContext,
  MAX_ENTRANCE_RADIUS_M,
  normaliseCaveTS,
  type ProvinceCaveProfile,
  STARWELL_CELL_M,
  STARWELL_MAX_RADIUS_M,
  STARWELL_MIN_RADIUS_M,
  wrapCellCoord,
} from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_ENTRANCE_CELL = 1 / ENTRANCE_CELL_M;
const INV_STARWELL_CELL = 1 / STARWELL_CELL_M;
const MAX_CACHE_ENTRIES = 2048;
const STARWELL_PROB = 0.93;
const MAX_STARWELL_U32 = Math.floor(STARWELL_PROB * 0xffff_ffff);
const MAX_RADIUS_SQ = MAX_ENTRANCE_RADIUS_M * MAX_ENTRANCE_RADIUS_M;
const ENTRANCE_TILES_PER_CELL = ENTRANCE_CELL_M / TILE_BASE_M; // 8
const STARWELL_TILES_PER_CELL = STARWELL_CELL_M / TILE_BASE_M; // 256

const scratchBlend = createProvinceBlend();
const scratchTS: [number, number] = [0, 0];
const scratchCell: [number, number] = [0, 0];
const scratchNextTS: [number, number] = [0, 0];

export interface EntranceHit {
  readonly entrance: CaveEntrance;
  readonly distHoriz: number;
}

/** Deterministic uint32 cell hash folding high 32 bits of `ix` so great-ring indices stay collision-free. */
function hashCell2U32(seed: number, ix: number, iu: number, salt = 0): number {
  const ixLo = ix | 0;
  const ixHi = Math.floor(ix / 0x1_0000_0000) | 0;
  const s = ixHi === 0 ? (seed ^ salt) | 0 : (seed ^ salt ^ Math.imul(ixHi, 0x9e37_79b1)) | 0;
  return hash2(s, ixLo, iu | 0) >>> 0;
}

/** Stable 31-bit entrance ID from cell coordinates and salt. */
function entranceIdFromCell(seed: number, ix: number, iu: number, salt: number): number {
  return hashCell2U32(seed, ix, iu, salt) & 0x7fff_ffff || 1;
}

function cacheSetBounded(
  cache: Map<string, CaveEntrance | null>,
  key: string,
  val: CaveEntrance | null,
): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    cache.clear();
  }
  cache.set(key, val);
}

/** Converts `(ix, fxNorm)` on a tile-multiple grid back to canonical `(ts0, s)` in `[0, tilesAround0) x [0, 64)`. */
function cellCenterToTS(
  tilesAround0: number,
  ix: number,
  tilesPerCell: number,
  fxNorm: number,
  outTS: [number, number],
): void {
  const tileOffset = fxNorm * tilesPerCell;
  const subTile = Math.floor(tileOffset);
  const localS = (tileOffset - subTile) * TILE_BASE_M;
  const ts0 = floorMod(ix * tilesPerCell + subTile, tilesAround0);
  outTS[0] = ts0;
  outTS[1] = localS >= TILE_BASE_M ? TILE_BASE_M - 1e-6 : Math.max(localS, 0);
}

/** Reads jittered `[0.25, 0.75]` normalised cell offset from a single uint32 hash. */
function jitterCenterNorm(h: number): readonly [number, number] {
  const u16 = h & 0xffff;
  const v16 = (h >>> 16) & 0xffff;
  return [0.25 + 0.5 * (u16 / 65535), 0.25 + 0.5 * (v16 / 65535)];
}

/** Evaluates terrain slope (rise/run) using 4 m forward differences along s and u. */
function surfaceSlopeAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  surfH: number,
): number {
  normaliseCaveTS(ctx.tilesAround0, ts0, s + 4, scratchNextTS);
  const hs = heightAt(ctx, scratchNextTS[0], scratchNextTS[1], u);
  const hu = heightAt(ctx, ts0, s, u + 4);
  const ds = (hs - surfH) * 0.25;
  const du = (hu - surfH) * 0.25;
  return dsqrt(ds * ds + du * du);
}

function evaluateSinkholeCell(
  ctx: RingContext,
  cctx: CaveContext,
  ix: number,
  iu: number,
): CaveEntrance | null {
  const uRough = (iu + 0.5) * ENTRANCE_CELL_M;
  if (Math.abs(uRough) > ctx.halfWidthM * 0.92) return null;

  const hProb = hashCell2U32(cctx.entranceSeed, ix, iu, 0);
  if (hProb >= cctx.maxSinkholeU32) return null;

  const key = `${ix},${iu}`;
  const cached = cctx.entranceCache.get(key);
  if (cached !== undefined) return cached;

  const jitter = hashCell2U32(cctx.entranceSeed, ix, iu, 0x51f2_1a11);
  const [cxNorm, cuNorm] = jitterCenterNorm(jitter);
  cellCenterToTS(ctx.tilesAround0, ix, ENTRANCE_TILES_PER_CELL, cxNorm, scratchNextTS);
  const ts0 = scratchNextTS[0];
  const localS = scratchNextTS[1];
  const u = (iu + cuNorm) * ENTRANCE_CELL_M;

  let sNorm = (ts0 + localS * INV_TILE_BASE) * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;

  // Never carve sinkholes or cave mouths into O'Neill Option B recessed -8 m glass window strips.
  const winMargin =
    ONEILL_CAVE_WINDOW_MARGIN_FRAC +
    Math.min(0.1, (MAX_ENTRANCE_RADIUS_M + 4) / Math.max(1, ctx.spec.circumferenceM));
  if (isCavePosInOneillWindow(ctx.spec, ts0, localS, winMargin)) {
    cacheSetBounded(cctx.entranceCache, key, null);
    return null;
  }

  sampleProvinceInto(ctx, sNorm, u * ctx.invHalfWidthM, scratchBlend);

  let sinkBias = 0;
  let bestW = -1;
  let theme: CaveTheme = 'root-hall';
  for (let i = 0; i < scratchBlend.count; i++) {
    const w = scratchBlend.weights[i] as number;
    const prof = cctx.provinceProfiles[
      scratchBlend.styleIndices[i] as number
    ] as ProvinceCaveProfile;
    sinkBias += w * prof.sinkholeBias;
    if (w > bestW) {
      bestW = w;
      theme = prof.theme;
    }
  }

  const genProf = cctx.generatorProfile;
  if (genProf.themeOverride !== null) {
    theme = genProf.themeOverride;
  }
  const probThreshold = Math.min(1, 0.24 * sinkBias * genProf.sinkholeScale);
  if (toUnit(hProb) >= probThreshold) {
    cacheSetBounded(cctx.entranceCache, key, null);
    return null;
  }

  const surfH = heightAt(ctx, ts0, localS, u);
  const foundH = baseFoundationHeightAt(ctx, ts0, localS, u, surfH);
  const floorH = foundH + FOUNDATION_SHELL_MARGIN_M;
  const cover = surfH - floorH;
  if (surfH <= ctx.waterLevelM + 2 || cover < 20) {
    cacheSetBounded(cctx.entranceCache, key, null);
    return null;
  }

  const slope = surfaceSlopeAt(ctx, ts0, localS, u, surfH);
  const kind: CaveEntranceKind = slope < 0.35 ? 'sinkhole' : 'mouth';
  const rRand = toUnit(hashCell2U32(cctx.entranceSeed, ix, iu, 0x3a4b_5c6d));
  const radiusM = kind === 'sinkhole' ? 8 + 14 * rRand : 6 + 10 * rRand;
  const topHM = surfH + (kind === 'mouth' ? Math.min(8, slope * radiusM * 0.7 + 1.5) : 1.5);
  const bottomHM = Math.max(floorH + 2, foundH + 4);
  const depthM = Math.max(0, topHM - bottomHM);

  const built: CaveEntrance = {
    id: entranceIdFromCell(cctx.nameSeed, ix, iu, 0x1111_2223),
    kind,
    theme,
    pos: { ts0, s: localS, u, h: surfH },
    radiusM,
    topHM,
    bottomHM,
    depthM,
  };
  cacheSetBounded(cctx.entranceCache, key, built);
  return built;
}

function evaluateStarwellCell(
  ctx: RingContext,
  cctx: CaveContext,
  ix: number,
  iu: number,
): CaveEntrance | null {
  const uRough = (iu + 0.5) * STARWELL_CELL_M;
  if (Math.abs(uRough) > ctx.halfWidthM * 0.9) return null;

  const hProb = hashCell2U32(cctx.starwellSeed, ix, iu, 0);
  if (hProb >= MAX_STARWELL_U32) return null;

  const key = `${ix},${iu}`;
  const cached = cctx.starwellCache.get(key);
  if (cached !== undefined) return cached;

  const jitter = hashCell2U32(cctx.starwellSeed, ix, iu, 0x71e3_44a1);
  const [cxNorm, cuNorm] = jitterCenterNorm(jitter);
  cellCenterToTS(ctx.tilesAround0, ix, STARWELL_TILES_PER_CELL, cxNorm, scratchNextTS);
  const ts0 = scratchNextTS[0];
  const localS = scratchNextTS[1];
  const u = (iu + cuNorm) * STARWELL_CELL_M;

  let sNorm = (ts0 + localS * INV_TILE_BASE) * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  const winMargin =
    ONEILL_CAVE_WINDOW_MARGIN_FRAC +
    Math.min(0.1, (MAX_ENTRANCE_RADIUS_M + 4) / Math.max(1, ctx.spec.circumferenceM));
  if (isCavePosInOneillWindow(ctx.spec, ts0, localS, winMargin)) {
    cacheSetBounded(cctx.starwellCache, key, null);
    return null;
  }

  const surfH = heightAt(ctx, ts0, localS, u);
  const foundH = baseFoundationHeightAt(ctx, ts0, localS, u, surfH);
  const floorH = foundH + FOUNDATION_SHELL_MARGIN_M;
  if (surfH <= ctx.waterLevelM + 2 || surfH - floorH < 20) {
    cacheSetBounded(cctx.starwellCache, key, null);
    return null;
  }

  const rRand = toUnit(hashCell2U32(cctx.starwellSeed, ix, iu, 0x2b8d_9c17));
  const rawRadiusM =
    STARWELL_MIN_RADIUS_M + (STARWELL_MAX_RADIUS_M - STARWELL_MIN_RADIUS_M) * rRand;
  const rScale = cctx.generatorProfile.starwellRadiusScale;
  const radiusM =
    rScale === 1
      ? rawRadiusM
      : clamp(rawRadiusM * rScale, STARWELL_MIN_RADIUS_M * 0.8, MAX_ENTRANCE_RADIUS_M);
  const topHM = surfH + 1.5;
  const bottomHM = floorH;
  const built: CaveEntrance = {
    id: entranceIdFromCell(cctx.nameSeed, ix, iu, 0x4444_8889),
    kind: 'starwell',
    theme: 'undercroft',
    pos: { ts0, s: localS, u, h: surfH },
    radiusM,
    topHM,
    bottomHM,
    depthM: Math.max(0, topHM - bottomHM),
  };
  cacheSetBounded(cctx.starwellCache, key, built);
  return built;
}

/**
 * Fast point-in-entrance lookup at normalised `(nTs0, nS, u)` using pure-arithmetic cylinder
 * pre-rejection before touching caches or surface terrain lookups.
 */
export function sampleEntranceCylinderAt(
  ctx: RingContext,
  cctx: CaveContext,
  nTs0: number,
  nS: number,
  u: number,
): EntranceHit | null {
  if (Math.abs(u) > ctx.halfWidthM + STARWELL_CELL_M) return null;

  // 1. Check 16,384 m starwell cell (99.999% reject via 1 hash + radius^2 check).
  wrapCellCoord(nTs0, nS, ctx.tilesAround0, STARWELL_CELL_M, cctx.starwellPeriodS, scratchCell);
  const six = scratchCell[0];
  const sfx = scratchCell[1];
  const siu = Math.floor(u * INV_STARWELL_CELL);
  const sfu = u * INV_STARWELL_CELL - siu;
  if (hashCell2U32(cctx.starwellSeed, six, siu, 0) < MAX_STARWELL_U32) {
    const sj = hashCell2U32(cctx.starwellSeed, six, siu, 0x71e3_44a1);
    const [cx, cu] = jitterCenterNorm(sj);
    const dx = (sfx - cx) * STARWELL_CELL_M;
    const du = (sfu - cu) * STARWELL_CELL_M;
    const dSq = dx * dx + du * du;
    if (dSq <= MAX_RADIUS_SQ) {
      const starwell = evaluateStarwellCell(ctx, cctx, six, siu);
      if (starwell !== null) {
        const d = dsqrt(dSq);
        if (d <= starwell.radiusM) {
          return { entrance: starwell, distHoriz: d };
        }
      }
    }
  }

  // 2. Check 512 m sinkhole / cave-mouth cell.
  wrapCellCoord(nTs0, nS, ctx.tilesAround0, ENTRANCE_CELL_M, cctx.entrancePeriodS, scratchCell);
  const ix = scratchCell[0];
  const fx = scratchCell[1];
  const iu = Math.floor(u * INV_ENTRANCE_CELL);
  const fu = u * INV_ENTRANCE_CELL - iu;
  if (hashCell2U32(cctx.entranceSeed, ix, iu, 0) < cctx.maxSinkholeU32) {
    const jitter = hashCell2U32(cctx.entranceSeed, ix, iu, 0x51f2_1a11);
    const [cx, cu] = jitterCenterNorm(jitter);
    const dx = (fx - cx) * ENTRANCE_CELL_M;
    const du = (fu - cu) * ENTRANCE_CELL_M;
    const dSq = dx * dx + du * du;
    if (dSq <= MAX_RADIUS_SQ) {
      const ent = evaluateSinkholeCell(ctx, cctx, ix, iu);
      if (ent !== null) {
        const d = dsqrt(dSq);
        if (d <= ent.radiusM) {
          return { entrance: ent, distHoriz: d };
        }
      }
    }
  }

  return null;
}

function collectGridEntrances(
  ctx: RingContext,
  cctx: CaveContext,
  centre: RingPos,
  nTs0: number,
  nS: number,
  effectiveR: number,
  cellM: number,
  invCellM: number,
  periodS: number,
  evalCell: (ctx: RingContext, cctx: CaveContext, ix: number, iu: number) => CaveEntrance | null,
  outHits: Array<{ entrance: CaveEntrance; distSq: number }>,
): void {
  wrapCellCoord(nTs0, nS, ctx.tilesAround0, cellM, periodS, scratchCell);
  const centerIx = scratchCell[0];
  const reachCells = Math.ceil((effectiveR + MAX_ENTRANCE_RADIUS_M) * invCellM);
  const fullWrap = reachCells * 2 + 1 >= periodS;
  const uLimit = ctx.halfWidthM + cellM + MAX_ENTRANCE_RADIUS_M;
  const bandMinIu = Math.floor(-uLimit * invCellM);
  const bandMaxIu = Math.floor(uLimit * invCellM);
  const minIu = Math.max(
    bandMinIu,
    Math.floor((centre.u - effectiveR - MAX_ENTRANCE_RADIUS_M) * invCellM),
  );
  const maxIu = Math.min(
    bandMaxIu,
    Math.floor((centre.u + effectiveR + MAX_ENTRANCE_RADIUS_M) * invCellM),
  );
  if (minIu > maxIu) return;
  const circM = ctx.spec.circumferenceM;

  const startOffset = fullWrap ? 0 : -reachCells;
  const endOffset = fullWrap ? periodS - 1 : reachCells;

  for (let dx = startOffset; dx <= endOffset; dx++) {
    const ix = floorMod(centerIx + dx, periodS);
    for (let iu = minIu; iu <= maxIu; iu++) {
      const ent = evalCell(ctx, cctx, ix, iu);
      if (!ent) continue;
      const ds = deltaPosS(centre, ent.pos, circM);
      const du = centre.u - ent.pos.u;
      const distSq = ds * ds + du * du;
      const maxD = effectiveR + ent.radiusM;
      if (distSq <= maxD * maxD) {
        outHits.push({ entrance: ent, distSq });
      }
    }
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
  const hits: Array<{ entrance: CaveEntrance; distSq: number }> = [];

  collectGridEntrances(
    ctx,
    cctx,
    centre,
    nTs0,
    nS,
    effectiveR,
    ENTRANCE_CELL_M,
    INV_ENTRANCE_CELL,
    cctx.entrancePeriodS,
    evaluateSinkholeCell,
    hits,
  );
  collectGridEntrances(
    ctx,
    cctx,
    centre,
    nTs0,
    nS,
    effectiveR,
    STARWELL_CELL_M,
    INV_STARWELL_CELL,
    cctx.starwellPeriodS,
    evaluateStarwellCell,
    hits,
  );

  hits.sort((a, b) => a.distSq - b.distSq || a.entrance.id - b.entrance.id);
  return hits.map((h) => h.entrance);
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
const scratchQueryHits: Array<{ entrance: CaveEntrance; distSq: number }> = [];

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

  scratchQueryHits.length = 0;
  collectGridEntrances(
    ctx,
    cctx,
    pos,
    nTs0,
    nS,
    effectiveR,
    ENTRANCE_CELL_M,
    INV_ENTRANCE_CELL,
    cctx.entrancePeriodS,
    evaluateSinkholeCell,
    scratchQueryHits,
  );
  collectGridEntrances(
    ctx,
    cctx,
    pos,
    nTs0,
    nS,
    effectiveR,
    STARWELL_CELL_M,
    INV_STARWELL_CELL,
    cctx.starwellPeriodS,
    evaluateStarwellCell,
    scratchQueryHits,
  );

  scratchQueryHits.sort((a, b) => a.distSq - b.distSq || a.entrance.id - b.entrance.id);
  const count = scratchQueryHits.length;
  for (let i = 0; i < count; i++) {
    const hit = scratchQueryHits[i];
    if (!hit) continue;
    const entrance = hit.entrance;
    const ds = deltaPosS(pos, entrance.pos, circM);
    const du = entrance.pos.u - pos.u;
    const distM = dhypot(ds, du);
    const bearingRad = datan2(du, ds);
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
