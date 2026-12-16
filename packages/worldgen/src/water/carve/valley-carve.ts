// Region-set and single-point water carving entry points (`carveInSet`, `carvePoint`, `resetPointCache`).
import { floorMod, WATER_KIND_IDS } from '@arcward/core';
import { lerp } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { interiorRimU } from '../fine/sublattice.ts';
import { clearCarveSet, createPointBlockCache, POINT_BLOCK_M } from './point-cache.ts';
import { type ProvinceCarve, SEG_RIVER } from './prepare.ts';
import { gullyDepth } from './streams.ts';
import {
  combineCarveDeltas,
  cw,
  evalCoarseLake,
  evalFineLakes,
  evalSegmentsInBlock,
  fineGridBlockAt,
  resetCarveSampleState,
  segFlowDir,
} from './valley-eval.ts';
import { gatherRegion } from './valley-gather.ts';
import { type CarveSet, createCarveSet, relS, type WaterInfo } from './valley-types.ts';

function applyGullies(
  set: CarveSet,
  ctx: RingContext,
  sAbs: number,
  u: number,
  base: number,
  C: number,
): number {
  const fg = set.fineGrid;
  if (fg && fg.cols > 0 && fg.rows > 0) {
    const sw = floorMod(sAbs, C);
    const uIn = interiorRimU(u, ctx.halfWidthM);
    const p = fineGridBlockAt(fg, Math.floor(sw / fg.blockM), Math.floor(uIn / fg.blockM));
    if (p) {
      const rs = relS(p, sw, C);
      const ru = uIn - p.originU;
      const ci = Math.floor(rs / p.cellM);
      const cj = Math.floor(ru / p.cellM);
      if (ci >= 0 && cj >= 0 && ci < p.nx && cj < p.ny) {
        const cell = cj * p.nx + ci;
        const dir = p.gullyDir[cell] as number;
        if (dir !== 255) {
          const g = gullyDepth(p, cell, dir, rs, ru);
          if (g > 0) return base - g;
        }
      }
    }
    return base;
  }
  const provinces = set.provinces;
  const np = provinces.length;
  for (let pi = 0; pi < np; pi++) {
    const p = provinces[pi] as ProvinceCarve;
    const rs = relS(p, sAbs, C);
    const ru = u - p.originU;
    const ci = Math.floor(rs / p.cellM);
    const cj = Math.floor(ru / p.cellM);
    if (ci < 0 || cj < 0 || ci >= p.nx || cj >= p.ny) continue;
    const cell = cj * p.nx + ci;
    const dir = p.gullyDir[cell] as number;
    if (dir === 255) continue;
    const g = gullyDepth(p, cell, dir, rs, ru);
    if (g > 0) return base - g;
    break;
  }
  return base;
}

/**
 * The carved ground at absolute `sAbs` (= ts0 * 64 + s), `u`, given the uncarved `base`
 * height, using a set gathered for a region containing the place. Fills `info` if given
 * (the water at the place, judged against the carved ground).
 */
export function carveInSet(
  set: CarveSet,
  sAbs: number,
  u: number,
  base: number,
  gullies: boolean,
  info: WaterInfo | null,
): number {
  const ctx = set && typeof set === 'object' ? set.ctx : null;
  if (
    ctx === null ||
    !ctx.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(sAbs) ||
    !Number.isFinite(u) ||
    !Number.isFinite(base)
  ) {
    if (info) {
      info.kind = WATER_KIND_IDS.none;
      info.surfaceM = Number.NaN;
      info.flowS = 0;
      info.flowU = 0;
    }
    return base;
  }
  const C = ctx.spec.circumferenceM;
  const provinces = set.provinces;
  const np = provinces.length;
  const fg = set.fineGrid;

  if (np === 0 && !fg) {
    if (info) {
      if (base < ctx.waterLevelM) {
        info.kind = WATER_KIND_IDS.sea;
        info.surfaceM = ctx.waterLevelM;
      } else {
        info.kind = WATER_KIND_IDS.none;
        info.surfaceM = Number.NaN;
      }
      info.flowS = 0;
      info.flowU = 0;
    }
    return base;
  }

  // Gullies first: they follow the flow direction of the lattice cell the place is in.
  const b = gullies ? applyGullies(set, ctx, sAbs, u, base, C) : base;

  resetCarveSampleState();
  const wantInfo = info !== null;

  if (fg) {
    if (fg.cols > 0 && fg.rows > 0 && (fg.hasSegments || fg.hasLakes)) {
      const sw = sAbs >= 0 && sAbs < C ? sAbs : floorMod(sAbs, C);
      const blockM = fg.blockM;
      const cellM = fg.cellM;
      // Only the 1–4 leaf blocks whose 1-cell halo overlaps `(sw, u)` can contribute segments.
      if (fg.hasSegments) {
        const biMin = Math.floor((sw - cellM) / blockM);
        const biMax = Math.floor((sw + cellM) / blockM);
        const bjMin = Math.floor((u - cellM) / blockM);
        const bjMax = Math.floor((u + cellM) / blockM);
        if (biMin === biMax && bjMin === bjMax) {
          const p = fineGridBlockAt(fg, biMin, bjMin);
          if (p && p.count > 0) {
            evalSegmentsInBlock(p, relS(p, sw, C), u - p.originU, b, wantInfo);
          }
        } else {
          for (let bj = bjMin; bj <= bjMax; bj++) {
            for (let bi = biMin; bi <= biMax; bi++) {
              const p = fineGridBlockAt(fg, bi, bj);
              if (!p || p.count === 0) continue;
              evalSegmentsInBlock(p, relS(p, sw, C), u - p.originU, b, wantInfo);
            }
          }
        }
      }

      if (fg.hasLakes) {
        evalFineLakes(ctx, fg, C, sw, u, b, wantInfo);
      }
    }
  } else {
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      const rs = relS(p, sAbs, C);
      const ru = u - p.originU;
      evalSegmentsInBlock(p, rs, ru, b, wantInfo);
      evalCoarseLake(p, rs, ru, b, wantInfo);
    }
  }

  const out = combineCarveDeltas(b);
  const lakeWetLevel = cw.lakeWetLevel;
  const wb = cw.wetBlock;
  cw.wetBlock = null;
  if (info) {
    info.kind = WATER_KIND_IDS.none;
    info.surfaceM = Number.NaN;
    info.flowS = 0;
    info.flowU = 0;
    const still = out < lakeWetLevel || out < ctx.waterLevelM;
    if (cw.wetSeg >= 0 && wb !== null && !(cw.wetFaded && still)) {
      const S = lerp(wb.sa[cw.wetSeg] as number, wb.sb[cw.wetSeg] as number, cw.wetT);
      if (out < S) {
        const v = lerp(wb.va[cw.wetSeg] as number, wb.vb[cw.wetSeg] as number, cw.wetT);
        segFlowDir(wb, cw.wetSeg, cw.wetT, cw);
        info.kind =
          ((wb.flags[cw.wetSeg] as number) & SEG_RIVER) !== 0
            ? WATER_KIND_IDS.river
            : WATER_KIND_IDS.stream;
        info.surfaceM = S;
        info.flowS = cw.flowDx * v;
        info.flowU = cw.flowDy * v;
        return out;
      }
    }
    if (out < lakeWetLevel) {
      info.kind = WATER_KIND_IDS.lake;
      info.surfaceM = lakeWetLevel;
      return out;
    }
    if (out < ctx.waterLevelM) {
      info.kind = WATER_KIND_IDS.sea;
      info.surfaceM = ctx.waterLevelM;
    }
  }
  return out;
}

// ---- single places: a 4x4 (16-slot) cache of 64 m blocks, preventing seam thrash ------

const pointBlockCache = createPointBlockCache(createCarveSet, gatherRegion, clearCarveSet);

/** Carved ground at a normalised place (`ts0` whole tile, `0 <= s < 64`). */
export function carvePoint(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  base: number,
  gullies: boolean,
  info: WaterInfo | null,
): number {
  const sAbs = ts0 * POINT_BLOCK_M + s;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(sAbs) ||
    !Number.isFinite(u) ||
    !Number.isFinite(base)
  ) {
    if (info) {
      info.kind = WATER_KIND_IDS.none;
      info.surfaceM = Number.NaN;
      info.flowS = 0;
      info.flowU = 0;
    }
    return base;
  }
  const set = pointBlockCache.get(ctx, ts0, u);
  return carveInSet(set, sAbs, u, base, gullies, info);
}

/** Forget all cached 64 m blocks (tests). */
export function resetPointCache(): void {
  pointBlockCache.reset();
}
