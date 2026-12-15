// Walking-scale notable feature grid (`~256 m` cells computed on demand, design 20).
// Evaluates only the cells overlapping `(pos, radiusM)` with bounded per-RingContext caching
// and combines them with sector-scale landmarks inside `radiusM`.
import {
  FEATURE_KIND_IDS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { clearCarveSet } from '../water/carve/point-cache.ts';
import { type CarveSet, createCarveSet, gatherRegion } from '../water/carve/valley.ts';
import {
  analyseStencil,
  computeNameSeed,
  evalStencilHeightsInto,
  evalVistaEye17,
  findCellWaterfall,
  normaliseRingPos,
  posToAbsS,
  SECTOR_ID_OFFSET,
  type StandableProbe,
  scoreShoreFeature,
  scoreWaterfallFeature,
  shortestDeltaS,
  WALK_CELL_M,
  WALK_ROW_STRIDE,
  type WaterfallCandidate,
} from './probe.ts';
import {
  isFeatureSpanEntirelyInOptionBWindow,
  resolveFeatureOptionBBandPairs,
} from './profiles.ts';
import { sectorBoundsFor, sectorFeatures } from './sector.ts';
import {
  getWalkCache,
  lookupQueryCache,
  scanWalkBlocksNoWrap,
  scanWalkBlocksWrapped,
  storeQueryCache,
  type WalkCache,
} from './walk-cache.ts';
import {
  getLastWalkProbeCenterH,
  isBoxRiverLakeFree,
  probeAdjacentWaterInSet,
  probeStandableInSet,
  snapToStandableNearInSet,
} from './walk-probe.ts';

const WALK_SCORE_FLOOR = 0.08;
const WALK_SPAN_M = 64;
const WALK_OCTAVES = 5;
const DEEP_SEA_SKIP_M = -140;
const INV_4096 = 1 / 4096;
const MAX_DISK_GATHER_SPAN_M = 16384;

const walkCarveSet = createCarveSet();
const diskCarveSet = createCarveSet();
const walkStencilScratch = new Float64Array(8);
const secIScratch = new Set<number>();

function compareFeaturesByScore(a: Feature, b: Feature): number {
  const ds = b.score - a.score;
  return ds !== 0 ? ds : a.id - b.id;
}

function addClampedSectorRange(secCountS: number, S: number, s0: number, s1: number): void {
  if (s1 < s0) return;
  const a = Math.min(secCountS - 1, Math.max(0, Math.floor(s0 / S)));
  const b = Math.min(secCountS - 1, Math.max(0, Math.floor(s1 / S)));
  for (let si = a; si <= b; si++) secIScratch.add(si);
}

function maxSectorJ(widthM: number, halfWidthM: number, S: number): number {
  let maxJ = Math.max(0, Math.ceil(widthM / (2 * S) + 0.5) - 1);
  while (maxJ > 0 && (maxJ - 0.5) * S >= halfWidthM) {
    maxJ--;
  }
  return maxJ;
}

function walkingFeatureId(
  ctx: RingContext,
  cache: WalkCache,
  wx: number,
  cy: number,
  absS: number,
  u: number,
): number {
  const S = cache.sectorSizeM;
  const secI = floorMod(Math.floor(absS / S), cache.sectorCountS);
  const maxSecJ = maxSectorJ(ctx.spec.widthM, ctx.halfWidthM, S);
  let secJ = clamp(Math.round(u / S), -maxSecJ, maxSecJ);
  if (secJ === 0) secJ = 0; // avoid -0
  const bounds = sectorBoundsFor(ctx.spec, secI, secJ);
  const baseCs = Math.floor(bounds.sStart / WALK_CELL_M);
  const baseCu = Math.floor(bounds.uStart / WALK_CELL_M);
  const localCs = Math.max(0, wx - baseCs);
  const localCu = Math.max(0, cy - baseCu);
  return SECTOR_ID_OFFSET + localCu * WALK_ROW_STRIDE + localCs;
}

const ALT_OFFSETS = [
  [0.18, 0.18],
  [0.82, 0.18],
  [0.18, 0.82],
  [0.82, 0.82],
] as const;

function pickCellCandidate(
  ctx: RingContext,
  cache: WalkCache,
  regionSet: CarveSet | null,
  wx: number,
  cy: number,
  sStart: number,
  uLo: number,
  uHi: number,
): StandableProbe | null {
  const h = hash2(cache.seeds.anchorSeed, wx, cy);
  const jx = 0.25 + (h & 0xfff) * INV_4096 * 0.5;
  const jy = 0.25 + ((h >>> 12) & 0xfff) * INV_4096 * 0.5;
  const uStart = cy * WALK_CELL_M;

  const s0 = sStart + jx * WALK_CELL_M;
  const u0 = clamp(uStart + jy * WALK_CELL_M, uLo, uHi);
  const direct = probeStandableInSet(ctx, regionSet, s0, u0);
  if (direct) return direct;

  // Quick check if primary point sits over deep abyss far from shore/rim (reuses centerH from probe).
  const hCenter = getLastWalkProbeCenterH();
  if (hCenter <= DEEP_SEA_SKIP_M && Math.abs(u0) < ctx.halfWidthM * 0.85) {
    return null;
  }

  // Deterministic quadrant fallback inside the same 256 m cell for coastlines and steep ridges.
  const sSafeMin = sStart + 1;
  const sSafeMax = sStart + WALK_CELL_M - 1;
  for (let k = 0; k < ALT_OFFSETS.length; k++) {
    const off = ALT_OFFSETS[k] as readonly [number, number];
    const as = sStart + off[0] * WALK_CELL_M;
    const au = clamp(uStart + off[1] * WALK_CELL_M, uLo, uHi);
    const hit = snapToStandableNearInSet(ctx, regionSet, as, au, sSafeMin, sSafeMax, uLo, uHi, 18);
    if (hit) return hit;
  }
  return null;
}

function computeWalkCellFeature(
  ctx: RingContext,
  cache: WalkCache,
  wx: number,
  cy: number,
  preSet: CarveSet | null,
  preHasWater: boolean,
): Feature | null {
  const halfSafe = ctx.halfWidthM - 2;
  const cellUMin = cy * WALK_CELL_M;
  const cellUMax = (cy + 1) * WALK_CELL_M;
  if (cellUMax <= -halfSafe || cellUMin >= halfSafe) {
    return null;
  }
  const uLo = Math.max(cellUMin + 1, -halfSafe);
  const uHi = Math.min(cellUMax - 1, halfSafe);
  if (uHi <= uLo) return null;

  const sStart = wx * WALK_CELL_M;
  const sEnd = sStart + WALK_CELL_M;
  const C = ctx.spec.circumferenceM;

  const optionBBands = resolveFeatureOptionBBandPairs(ctx.spec);
  if (optionBBands > 0 && isFeatureSpanEntirelyInOptionBWindow(sStart, sEnd, C, optionBBands)) {
    return null;
  }

  // Check O(1) CSR water-carve buckets for any steep wet waterfall reach centered in this 256 m cell.
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  let wfCand: WaterfallCandidate | null = null;
  let wfMetric = -1;
  let hasInlandWater = false;
  let activeSet: CarveSet | null = preSet;
  try {
    if (customGen === null) {
      if (activeSet === null) {
        gatherRegion(ctx, sStart + WALK_CELL_M * 0.5, WALK_CELL_M * 0.5, uLo, uHi, walkCarveSet);
        activeSet = walkCarveSet;
      } else if (preHasWater) {
        hasInlandWater = true;
      }
      if (activeSet === walkCarveSet || preHasWater) {
        for (let pIdx = 0; pIdx < activeSet.provinces.length; pIdx++) {
          const p = activeSet.provinces[pIdx];
          if (!p) continue;
          if (p.count > 0 || p.lakeLevel.length > 0) hasInlandWater = true;
          if (p.count === 0) continue;
          const hit = findCellWaterfall(p, C, sStart, sEnd, cellUMin, cellUMax);
          if (hit) {
            const m = hit.dropM * (1 + hit.dischargeM3s * 0.05);
            if (m > wfMetric) {
              wfMetric = m;
              wfCand = hit;
            }
          }
        }
      }
    }

    if (wfCand) {
      const wfProbe =
        snapToStandableNearInSet(
          ctx,
          activeSet,
          wfCand.absS,
          clamp(wfCand.u, uLo, uHi),
          sStart + 1,
          sEnd - 1,
          uLo,
          uHi,
          Math.min(110, WALK_CELL_M * 0.45),
        ) ?? pickCellCandidate(ctx, cache, activeSet, wx, cy, sStart, uLo, uHi);
      if (wfProbe) {
        const vistaScore = evalVistaEye17(ctx, wfProbe.absS, wfProbe.pos.u, wfProbe.pos.h, false);
        const score = scoreWaterfallFeature(wfCand.dropM, wfCand.dischargeM3s, vistaScore, false);
        const id = walkingFeatureId(ctx, cache, wx, cy, wfProbe.absS, wfProbe.pos.u);
        const sizeM = Math.round(clamp(28 + score * 36, 26, 68));
        const nameSeed = computeNameSeed(cache.seeds.nameSeed, wx, cy, FEATURE_KIND_IDS.waterfall);
        return {
          id,
          kind: 'waterfall',
          pos: wfProbe.pos,
          score,
          sizeM,
          nameSeed,
        };
      }
    }

    const probe = pickCellCandidate(ctx, cache, activeSet, wx, cy, sStart, uLo, uHi);
    if (!probe) {
      return null;
    }

    const ps = probe.absS;
    const pu = probe.pos.u;
    evalStencilHeightsInto(ctx, ps, pu, WALK_SPAN_M, WALK_OCTAVES, walkStencilScratch);
    const hE = walkStencilScratch[0] as number;
    const hW = walkStencilScratch[1] as number;
    const hN = walkStencilScratch[2] as number;
    const hS = walkStencilScratch[3] as number;
    const hNE = walkStencilScratch[4] as number;
    const hNW = walkStencilScratch[5] as number;
    const hSE = walkStencilScratch[6] as number;
    const hSW = walkStencilScratch[7] as number;

    const analysis = analyseStencil(
      ctx,
      probe,
      hE,
      hW,
      hN,
      hS,
      hNE,
      hNW,
      hSE,
      hSW,
      WALK_SPAN_M,
      36,
      false,
    );

    let finalKind: FeatureKind = analysis.kind;
    let finalScore = analysis.baseScore;

    // Promote coastal headlands/beaches and inland lake/river shores to 'shore'.
    let seaWetCount = 0;
    if (hE <= ctx.waterLevelM) seaWetCount++;
    if (hW <= ctx.waterLevelM) seaWetCount++;
    if (hN <= ctx.waterLevelM) seaWetCount++;
    if (hS <= ctx.waterLevelM) seaWetCount++;
    if (hNE <= ctx.waterLevelM) seaWetCount++;
    if (hNW <= ctx.waterLevelM) seaWetCount++;
    if (hSE <= ctx.waterLevelM) seaWetCount++;
    if (hSW <= ctx.waterLevelM) seaWetCount++;

    if (
      seaWetCount > 0 &&
      probe.pos.h <= ctx.waterLevelM + 95 &&
      (probe.pos.h <= ctx.waterLevelM + 35 || (seaWetCount >= 2 && analysis.vistaScore >= 0.35))
    ) {
      finalKind = 'shore';
      finalScore = scoreShoreFeature(
        ctx,
        probe,
        analysis.reliefM,
        analysis.vistaScore,
        seaWetCount,
        ctx.waterLevelM,
      );
    } else if (
      (hasInlandWater &&
        (probe.pos.h <= ctx.waterLevelM + 30 ||
          activeSet === null ||
          !isBoxRiverLakeFree(activeSet, C, ps - 28, ps + 28, pu - 28, pu + 28))) ||
      (customGen !== null && probe.pos.h <= ctx.waterLevelM + 35)
    ) {
      const adjWaterM = probeAdjacentWaterInSet(ctx, activeSet, ps, pu, 28);
      if (Number.isFinite(adjWaterM) && probe.pos.h - adjWaterM <= 30) {
        finalKind = 'shore';
        finalScore = scoreShoreFeature(
          ctx,
          probe,
          analysis.reliefM,
          analysis.vistaScore,
          2,
          adjWaterM,
        );
      }
    }

    if (finalScore < WALK_SCORE_FLOOR) {
      return null;
    }

    const id = walkingFeatureId(ctx, cache, wx, cy, ps, pu);
    const sizeM = Math.round(clamp(22 + finalScore * 28, 20, 52));
    const nameSeed = computeNameSeed(cache.seeds.nameSeed, wx, cy, FEATURE_KIND_IDS[finalKind]);

    return {
      id,
      kind: finalKind,
      pos: probe.pos,
      score: finalScore,
      sizeM,
      nameSeed,
    };
  } finally {
    if (activeSet === walkCarveSet) clearCarveSet(walkCarveSet);
  }
}

/**
 * Return all notable features (sector-scale landmarks and walking-scale cells) within
 * horizontal distance `radiusM` of `pos`, sorted best-first by `score`.
 */
export function featuresNear(ctx: RingContext, pos: RingPos, radiusM: number): Feature[] {
  if (
    !ctx?.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.spec.widthM) ||
    ctx.spec.widthM <= 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0
  ) {
    throw new RangeError('featuresNear: ctx must have valid finite positive ring bounds');
  }
  if (!Number.isFinite(radiusM) || radiusM < 0) {
    throw new RangeError(`featuresNear: radiusM (${radiusM}) must be finite and >= 0`);
  }
  if (
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    throw new RangeError(
      `featuresNear: pos (${pos?.ts0}, ${pos?.s}, ${pos?.u}, ${pos?.h}) must be finite`,
    );
  }
  const cache = getWalkCache(ctx);
  const C = ctx.spec.circumferenceM;
  const absPos = posToAbsS(normaliseRingPos(ctx, pos));
  const u = pos.u;
  if (u - radiusM > ctx.halfWidthM || u + radiusM < -ctx.halfWidthM) {
    return [];
  }
  const cachedQuery = lookupQueryCache(cache, ctx, absPos, u, radiusM);
  if (cachedQuery !== null) return cachedQuery;
  const rSq = radiusM * radiusM;

  const results: Feature[] = [];

  // 1. Sector-scale features from sector(s) overlapping [pos - radiusM, pos + radiusM],
  // splitting at actual circumference boundaries [0, C) so shorter remainder sectors still bridge to sector 0.
  // Clamp `a` as well as `b` to `secCountS - 1` so tiny negative `minRawS` on Great rings
  // (where float64 `minRawS + C === C`) still includes the last sector across the wrap seam.
  const S = cache.sectorSizeM;
  const secCountS = cache.sectorCountS;
  const minRawS = absPos - radiusM;
  const maxRawS = absPos + radiusM;
  secIScratch.clear();
  if (!Number.isFinite(radiusM * 2) || radiusM * 2 >= C) {
    for (let si = 0; si < secCountS; si++) secIScratch.add(si);
  } else if (minRawS < 0) {
    addClampedSectorRange(secCountS, S, Math.min(minRawS + C, C), C);
    addClampedSectorRange(secCountS, S, 0, maxRawS);
  } else if (maxRawS >= C) {
    addClampedSectorRange(secCountS, S, minRawS, C);
    addClampedSectorRange(secCountS, S, 0, maxRawS - C);
  } else {
    addClampedSectorRange(secCountS, S, minRawS, maxRawS);
  }

  const maxSecJ = maxSectorJ(ctx.spec.widthM, ctx.halfWidthM, S);
  const uLo = clamp(u - radiusM, -ctx.halfWidthM, ctx.halfWidthM);
  const uHi = clamp(u + radiusM, -ctx.halfWidthM, ctx.halfWidthM);
  const rawMinSecJ = Math.max(-maxSecJ, Math.ceil(uLo / S - 0.5));
  const rawHiSecJ = Math.min(maxSecJ, Math.floor(uHi / S + 0.5));
  const minSecJ = rawMinSecJ === 0 ? 0 : rawMinSecJ;
  const hiSecJ = rawHiSecJ === 0 ? 0 : rawHiSecJ;

  for (const si of secIScratch) {
    for (let sj = minSecJ; sj <= hiSecJ; sj++) {
      const sec = sectorFeatures(ctx, si, sj);
      for (let k = 0; k < sec.features.length; k++) {
        const f = sec.features[k] as Feature;
        const fAbsS = f.pos.ts0 * TILE_BASE_M + f.pos.s;
        const ds = shortestDeltaS(absPos, fAbsS, C);
        const du = f.pos.u - u;
        if (ds * ds + du * du <= rSq + 1e-6) {
          results.push(f);
        }
      }
    }
  }

  // 2. Walking-scale grid cells overlapping the search disk (dedupe by wrapped ring cell key `(wx, cy)`
  // only when the span can wrap onto the same cell). Lazy disk-wide CarveSet gather runs on first miss.
  const cellsAround = cache.cellsAroundS;
  const maxSpanCs = Math.ceil(radiusM / WALK_CELL_M);
  const fullRingWalk = !Number.isFinite(maxSpanCs) || maxSpanCs * 2 + 1 >= cellsAround;
  let minCs: number;
  let maxCs: number;
  if (fullRingWalk) {
    minCs = 0;
    maxCs = cellsAround - 1;
  } else {
    minCs = Math.floor((absPos - radiusM) / WALK_CELL_M);
    maxCs = Math.floor((absPos + radiusM) / WALK_CELL_M);
  }
  const minBoundCu = Math.floor((-ctx.halfWidthM + 2) / WALK_CELL_M);
  const maxBoundCu = Math.floor((ctx.halfWidthM - 2) / WALK_CELL_M);
  const minCu = Math.max(minBoundCu, Math.floor((u - radiusM) / WALK_CELL_M));
  const maxCu = Math.min(maxBoundCu, Math.floor((u + radiusM) / WALK_CELL_M));
  const needDedupe = fullRingWalk || maxCs - minCs >= cellsAround;

  const sSpanM = (maxCs - minCs + 1) * WALK_CELL_M;
  const halfSafe = ctx.halfWidthM - 2;
  const diskU0 = Math.max(-halfSafe, minCu * WALK_CELL_M);
  const diskU1 = Math.min(halfSafe, (maxCu + 1) * WALK_CELL_M);
  const canPreGather =
    !fullRingWalk &&
    minCs >= 0 &&
    maxCs < cellsAround &&
    sSpanM > 0 &&
    sSpanM <= MAX_DISK_GATHER_SPAN_M &&
    diskU1 > diskU0 &&
    diskU1 - diskU0 <= MAX_DISK_GATHER_SPAN_M &&
    resolveNonDefaultGenerator(ctx.spec) === null;
  let diskGathered = false;
  let diskHasWater = false;
  const ensureDiskGathered = (): void => {
    if (!canPreGather || diskGathered) return;
    const sMid = (minCs + maxCs + 1) * 0.5 * WALK_CELL_M;
    gatherRegion(
      ctx,
      sMid,
      sSpanM * 0.5 + 32,
      Math.max(-halfSafe, diskU0 - 32),
      Math.min(halfSafe, diskU1 + 32),
      diskCarveSet,
    );
    for (let pi = 0; pi < diskCarveSet.provinces.length; pi++) {
      const p = diskCarveSet.provinces[pi];
      if (p && (p.count > 0 || p.lakeLevel.length > 0)) {
        diskHasWater = true;
        break;
      }
    }
    diskGathered = true;
  };

  const noWrap = minCs >= 0 && maxCs < cellsAround;
  const tick = ++cache.tick;
  const preSet = canPreGather ? diskCarveSet : null;
  const evalWalkCell = (wx: number, cy: number): Feature | null => {
    ensureDiskGathered();
    return computeWalkCellFeature(ctx, cache, wx, cy, preSet, diskHasWater);
  };
  try {
    if (noWrap && !needDedupe) {
      scanWalkBlocksNoWrap(
        cache,
        tick,
        minCs,
        maxCs,
        minCu,
        maxCu,
        absPos,
        u,
        rSq,
        C,
        evalWalkCell,
        results,
      );
    } else {
      scanWalkBlocksWrapped(
        cache,
        tick,
        noWrap,
        fullRingWalk,
        needDedupe,
        minCs,
        maxCs,
        minCu,
        maxCu,
        absPos,
        u,
        rSq,
        C,
        evalWalkCell,
        results,
      );
    }

    if (results.length > 1) results.sort(compareFeaturesByScore);
    storeQueryCache(cache, ctx, absPos, u, radiusM, results);
    return results;
  } finally {
    if (diskGathered) clearCarveSet(diskCarveSet);
  }
}
