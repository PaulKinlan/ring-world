// Fast zero-tuple jitter math, monomorphic packed numeric entrance cache,
// colocated cylinder probe, and exact sub-cell radial pre-culling (0-ULP).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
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
const TWO_POW_32 = 0x1_0000_0000;
const IU_PACK_BIAS = 0x10_0000; // exact f64 keys for |iu| < 1,048,576 (> 500M m wide rings)

const scratchBlend = createProvinceBlend();
const scratchCell: [number, number] = [0, 0];
const scratchNextTS: [number, number] = [0, 0];
const scratchPrePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface EntranceHit {
  readonly entrance: CaveEntrance;
  readonly distHoriz: number;
}

export interface GridEntranceScratchHit {
  entrance: CaveEntrance | null;
  ds: number;
  du: number;
  distSq: number;
}

export interface EntranceHitPool {
  readonly items: GridEntranceScratchHit[];
  count: number;
}

export function createEntranceHitPool(): EntranceHitPool {
  return { items: [], count: 0 };
}

function pushHit(
  pool: EntranceHitPool,
  entrance: CaveEntrance,
  ds: number,
  du: number,
  distSq: number,
): void {
  const idx = pool.count;
  pool.count = idx + 1;
  const existing = pool.items[idx];
  if (existing) {
    existing.entrance = entrance;
    existing.ds = ds;
    existing.du = du;
    existing.distSq = distSq;
  } else {
    pool.items.push({ entrance, ds, du, distSq });
  }
}

function hashCell2U32(seed: number, ix: number, iu: number, salt = 0): number {
  const ixLo = ix | 0;
  const ixHi = Math.floor(ix / TWO_POW_32) | 0;
  const s = ixHi === 0 ? (seed ^ salt) | 0 : (seed ^ salt ^ Math.imul(ixHi, 0x9e37_79b1)) | 0;
  return hash2(s, ixLo, iu | 0) >>> 0;
}

function entranceIdFromCell(seed: number, ix: number, iu: number, salt: number): number {
  return hashCell2U32(seed, ix, iu, salt) & 0x7fff_ffff || 1;
}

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

function packCellKey(ix: number, iu: number): number {
  if (
    ix >= 0 &&
    ix < TWO_POW_32 &&
    Number.isInteger(ix) &&
    iu >= -IU_PACK_BIAS &&
    iu < IU_PACK_BIAS &&
    Number.isInteger(iu)
  ) {
    return (iu + IU_PACK_BIAS) * TWO_POW_32 + ix;
  }
  return -1;
}

function getCachedCell(
  numCache: Map<number, CaveEntrance | null>,
  strCache: Map<string, CaveEntrance | null>,
  packedKey: number,
  ix: number,
  iu: number,
): CaveEntrance | null | undefined {
  if (packedKey >= 0) return numCache.get(packedKey);
  return strCache.get(`${ix},${iu}`);
}

function setCachedCell(
  numCache: Map<number, CaveEntrance | null>,
  strCache: Map<string, CaveEntrance | null>,
  packedKey: number,
  ix: number,
  iu: number,
  val: CaveEntrance | null,
): void {
  if (packedKey >= 0) {
    if (numCache.size >= MAX_CACHE_ENTRIES) numCache.clear();
    numCache.set(packedKey, val);
    return;
  }
  if (strCache.size >= MAX_CACHE_ENTRIES) strCache.clear();
  strCache.set(`${ix},${iu}`, val);
}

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

export function buildSinkholeCell(
  ctx: RingContext,
  cctx: CaveContext,
  ix: number,
  iu: number,
  packedKey: number,
  hProb: number,
  ts0: number,
  localS: number,
  u: number,
): CaveEntrance | null {
  let sNorm = (ts0 + localS * INV_TILE_BASE) * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;

  const winMargin =
    ONEILL_CAVE_WINDOW_MARGIN_FRAC +
    Math.min(0.1, (MAX_ENTRANCE_RADIUS_M + 4) / Math.max(1, ctx.spec.circumferenceM));
  if (isCavePosInOneillWindow(ctx.spec, ts0, localS, winMargin)) {
    setCachedCell(cctx.entranceCache, cctx.entranceOverflowCache, packedKey, ix, iu, null);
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
    setCachedCell(cctx.entranceCache, cctx.entranceOverflowCache, packedKey, ix, iu, null);
    return null;
  }

  const surfH = heightAt(ctx, ts0, localS, u);
  const foundH = baseFoundationHeightAt(ctx, ts0, localS, u, surfH);
  const floorH = foundH + FOUNDATION_SHELL_MARGIN_M;
  const cover = surfH - floorH;
  if (surfH <= ctx.waterLevelM + 2 || cover < 20) {
    setCachedCell(cctx.entranceCache, cctx.entranceOverflowCache, packedKey, ix, iu, null);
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
  setCachedCell(cctx.entranceCache, cctx.entranceOverflowCache, packedKey, ix, iu, built);
  return built;
}

export function buildStarwellCell(
  ctx: RingContext,
  cctx: CaveContext,
  ix: number,
  iu: number,
  packedKey: number,
  _hProb: number,
  ts0: number,
  localS: number,
  u: number,
): CaveEntrance | null {
  const winMargin =
    ONEILL_CAVE_WINDOW_MARGIN_FRAC +
    Math.min(0.1, (MAX_ENTRANCE_RADIUS_M + 4) / Math.max(1, ctx.spec.circumferenceM));
  if (isCavePosInOneillWindow(ctx.spec, ts0, localS, winMargin)) {
    setCachedCell(cctx.starwellCache, cctx.starwellOverflowCache, packedKey, ix, iu, null);
    return null;
  }

  const surfH = heightAt(ctx, ts0, localS, u);
  const foundH = baseFoundationHeightAt(ctx, ts0, localS, u, surfH);
  const floorH = foundH + FOUNDATION_SHELL_MARGIN_M;
  if (surfH <= ctx.waterLevelM + 2 || surfH - floorH < 20) {
    setCachedCell(cctx.starwellCache, cctx.starwellOverflowCache, packedKey, ix, iu, null);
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
  setCachedCell(cctx.starwellCache, cctx.starwellOverflowCache, packedKey, ix, iu, built);
  return built;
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

  const packedKey = packCellKey(ix, iu);
  const cached = getCachedCell(cctx.entranceCache, cctx.entranceOverflowCache, packedKey, ix, iu);
  if (cached !== undefined) return cached;

  const jitter = hashCell2U32(cctx.entranceSeed, ix, iu, 0x51f2_1a11);
  cellCenterToTS(
    ctx.tilesAround0,
    ix,
    ENTRANCE_TILES_PER_CELL,
    0.25 + 0.5 * ((jitter & 0xffff) / 65_535),
    scratchNextTS,
  );
  const u = (iu + 0.25 + 0.5 * (((jitter >>> 16) & 0xffff) / 65_535)) * ENTRANCE_CELL_M;
  return buildSinkholeCell(
    ctx,
    cctx,
    ix,
    iu,
    packedKey,
    hProb,
    scratchNextTS[0],
    scratchNextTS[1],
    u,
  );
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

  const packedKey = packCellKey(ix, iu);
  const cached = getCachedCell(cctx.starwellCache, cctx.starwellOverflowCache, packedKey, ix, iu);
  if (cached !== undefined) return cached;

  const jitter = hashCell2U32(cctx.starwellSeed, ix, iu, 0x71e3_44a1);
  cellCenterToTS(
    ctx.tilesAround0,
    ix,
    STARWELL_TILES_PER_CELL,
    0.25 + 0.5 * ((jitter & 0xffff) / 65_535),
    scratchNextTS,
  );
  const u = (iu + 0.25 + 0.5 * (((jitter >>> 16) & 0xffff) / 65_535)) * STARWELL_CELL_M;
  return buildStarwellCell(
    ctx,
    cctx,
    ix,
    iu,
    packedKey,
    hProb,
    scratchNextTS[0],
    scratchNextTS[1],
    u,
  );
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
    const dx = (sfx - (0.25 + 0.5 * ((sj & 0xffff) / 65_535))) * STARWELL_CELL_M;
    const du = (sfu - (0.25 + 0.5 * (((sj >>> 16) & 0xffff) / 65_535))) * STARWELL_CELL_M;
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
    const dx = (fx - (0.25 + 0.5 * ((jitter & 0xffff) / 65_535))) * ENTRANCE_CELL_M;
    const du = (fu - (0.25 + 0.5 * (((jitter >>> 16) & 0xffff) / 65_535))) * ENTRANCE_CELL_M;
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

/**
 * Collects entrances from one spatial grid (`512 m` sinkholes or `16,384 m` starwells) with
 * `iu` outer-loop hoisting, monomorphic packed numeric cache, and miss-only jitter pre-culling.
 */
export function collectFilteredGridEntrances(
  ctx: RingContext,
  cctx: CaveContext,
  centre: RingPos,
  nTs0: number,
  nS: number,
  effectiveR: number,
  cellM: number,
  invCellM: number,
  tilesPerCell: number,
  periodS: number,
  seed: number,
  maxProbU32: number,
  jitterSalt: number,
  uBandFrac: number,
  numCache: Map<number, CaveEntrance | null>,
  strCache: Map<string, CaveEntrance | null>,
  evalCellFromMiss: (
    ctx: RingContext,
    cctx: CaveContext,
    ix: number,
    iu: number,
    packedKey: number,
    hProb: number,
    ts0: number,
    localS: number,
    u: number,
  ) => CaveEntrance | null,
  hitPool: EntranceHitPool,
): void {
  wrapCellCoord(nTs0, nS, ctx.tilesAround0, cellM, periodS, scratchCell);
  const centerIx = scratchCell[0];
  const centerFx = scratchCell[1];
  const maxCenterDist = effectiveR + MAX_ENTRANCE_RADIUS_M;
  const maxCenterDistSq = maxCenterDist * maxCenterDist;

  const uHalfMax = ctx.halfWidthM * uBandFrac;
  let effMinIu = Math.max(
    Math.ceil(-uHalfMax * invCellM - 0.5 - 1e-9),
    Math.floor((centre.u - maxCenterDist) * invCellM - 0.75 - 1e-9),
  );
  let effMaxIu = Math.min(
    Math.floor(uHalfMax * invCellM - 0.5 + 1e-9),
    Math.floor((centre.u + maxCenterDist) * invCellM - 0.25 + 1e-9),
  );
  while (effMinIu <= effMaxIu && Math.abs((effMinIu + 0.5) * cellM) > uHalfMax) effMinIu++;
  while (effMaxIu >= effMinIu && Math.abs((effMaxIu + 0.5) * cellM) > uHalfMax) effMaxIu--;
  if (effMinIu > effMaxIu) return;

  const reachCells = Math.ceil(maxCenterDist * invCellM);
  const fullWrap = reachCells * 2 + 1 >= periodS;
  const circM = ctx.spec.circumferenceM;
  const tilesAround0 = ctx.tilesAround0;

  let startOffset: number;
  let endOffset: number;
  if (fullWrap) {
    startOffset = 0;
    endOffset = periodS - 1;
  } else {
    const minDx = Math.floor(centerFx - maxCenterDist * invCellM - 0.75 - 1e-9);
    const maxDx = Math.floor(centerFx + maxCenterDist * invCellM - 0.25 + 1e-9);
    startOffset = Math.max(-reachCells, minDx);
    endOffset = Math.min(reachCells, maxDx);
  }

  const centreU = centre.u;
  for (let dx = startOffset; dx <= endOffset; dx++) {
    const ix = floorMod(centerIx + dx, periodS);
    const validIxPack = ix >= 0 && ix < TWO_POW_32 && Number.isInteger(ix);
    for (let iu = effMinIu; iu <= effMaxIu; iu++) {
      const hProb = hashCell2U32(seed, ix, iu, 0);
      if (hProb >= maxProbU32) continue;

      const packedKey =
        validIxPack && iu >= -IU_PACK_BIAS && iu < IU_PACK_BIAS && Number.isInteger(iu)
          ? (iu + IU_PACK_BIAS) * TWO_POW_32 + ix
          : -1;
      const cached = packedKey >= 0 ? numCache.get(packedKey) : strCache.get(`${ix},${iu}`);

      let ent: CaveEntrance | null;
      let ds: number;
      let du: number;
      let distSq: number;
      if (cached !== undefined) {
        if (cached === null) continue;
        ent = cached;
        ds = deltaPosS(centre, ent.pos, circM);
        du = ent.pos.u - centreU;
        distSq = ds * ds + du * du;
      } else {
        const jitter = hashCell2U32(seed, ix, iu, jitterSalt);
        const cxNorm = 0.25 + 0.5 * ((jitter & 0xffff) / 65_535);
        const cuNorm = 0.25 + 0.5 * (((jitter >>> 16) & 0xffff) / 65_535);
        const u = (iu + cuNorm) * cellM;
        du = u - centreU;
        if (du * du > maxCenterDistSq) continue;

        const tileOffset = cxNorm * tilesPerCell;
        const subTile = Math.floor(tileOffset);
        const rawLocalS = (tileOffset - subTile) * TILE_BASE_M;
        const ts0 = floorMod(ix * tilesPerCell + subTile, tilesAround0);
        const localS = rawLocalS >= TILE_BASE_M ? TILE_BASE_M - 1e-6 : Math.max(rawLocalS, 0);

        scratchPrePos.ts0 = ts0;
        scratchPrePos.s = localS;
        scratchPrePos.u = u;
        ds = deltaPosS(centre, scratchPrePos, circM);
        distSq = ds * ds + du * du;
        if (distSq > maxCenterDistSq) continue;

        ent = evalCellFromMiss(ctx, cctx, ix, iu, packedKey, hProb, ts0, localS, u);
        if (!ent) continue;
      }

      const maxD = effectiveR + ent.radiusM;
      if (distSq <= maxD * maxD) {
        pushHit(hitPool, ent, ds, du, distSq);
      }
    }
  }
}
