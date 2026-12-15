// Region-scoped standable terrain probing for walking-scale feature queries.
// Shares a pre-gathered CarveSet across walk cells in a featuresNear() disk so every
// standable probe avoids repeated pointBlockCache / gatherRegion / fineCarveBlockAt lookups
// while matching probeStandableAbs() and snapToStandableNear() 0-ULP bit-for-bit.
import { floorMod, TILE_BASE_M, WATER_KIND_IDS } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import {
  classifyMaterial,
  evalBaseHeightNormalised,
  groundAndWaterAt,
  heightAt,
} from '../terrain/layers.ts';
import type { ProvinceCarve } from '../water/carve/prepare.ts';
import { gullyDepth } from '../water/carve/streams.ts';
import {
  type CarveSet,
  carveInSet,
  emptyWaterInfo,
  type WaterInfo,
} from '../water/carve/valley.ts';
import {
  MAX_STANDABLE_SLOPE,
  makeNormPos,
  posToAbsS,
  probeAdjacentWaterM,
  probeStandableAbs,
  type StandableProbe,
  snapToStandableNear,
  snapToStandableNearTs,
} from './probe.ts';
import { isFeatureInOneillOptionBWindow, resolveFeatureOptionBBandPairs } from './profiles.ts';
import { snapFindBaseCandidateWasm } from './wasm/runtime.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const SLOPE_EPS_M = 0.5;
const INV_TWO_SLOPE_EPS = 1 / (2 * SLOPE_EPS_M);
const DRY_CLEARANCE_M = 0.08;
const MAX_U_MARGIN_M = 2.0;

const scratchWater: WaterInfo = emptyWaterInfo();
const scratchBlend = createProvinceBlend();
const snapCoordsScratch = new Float64Array(7);
const normOut = { ts0: 0, s: 0 };

let lastCenterH = Number.NaN;

function relSProvince(sAbs: number, originS: number, spanS: number, C: number): number {
  let r = sAbs - originS;
  if (r > (spanS + C) * 0.5) r -= C;
  else if (r < (spanS - C) * 0.5) r += C;
  return r;
}

/**
 * Returns `true` only when no river segment or lake in `regionSet` can affect any point
 * in `[sMin, sMax] x [uMin, uMax]` (ignores gullies, which never create water surfaces above sea).
 * Conservative: returns `false` on fine grids or seam wraps.
 */
export function isBoxRiverLakeFree(
  regionSet: CarveSet,
  C: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
): boolean {
  const provinces = regionSet.provinces;
  const np = provinces.length;
  if (np === 0 && !regionSet.fineGrid) return true;
  if (regionSet.fineGrid || sMin < 0 || sMax >= C) return false;
  for (let pi = 0; pi < np; pi++) {
    const p = provinces[pi] as ProvinceCarve;
    if (p.count === 0 && p.lakeLevel.length === 0) continue;
    const cellM = p.cellM;
    const rs0 = relSProvince(sMin, p.originS, p.spanS, C);
    const rs1 = relSProvince(sMax, p.originS, p.spanS, C);
    if (rs1 < rs0) return false;
    const ru0 = uMin - p.originU;
    const ru1 = uMax - p.originU;
    const nx = p.nx;
    const ny = p.ny;
    if (p.count > 0) {
      const pad = p.bucketPad ?? 0;
      const bnx = nx + 2 * pad;
      const bny = ny + 2 * pad;
      const bci0 = Math.max(Math.floor(rs0 / cellM) + pad, 0);
      const bci1 = Math.min(Math.floor(rs1 / cellM) + pad, bnx - 1);
      const bcj0 = Math.max(Math.floor(ru0 / cellM) + pad, 0);
      const bcj1 = Math.min(Math.floor(ru1 / cellM) + pad, bny - 1);
      for (let bcj = bcj0; bcj <= bcj1; bcj++) {
        const brow = bcj * bnx;
        for (let bci = bci0; bci <= bci1; bci++) {
          const bcell = brow + bci;
          if (p.bucketStart[bcell] !== p.bucketStart[bcell + 1]) return false;
        }
      }
    }
    if (p.lakeLevel.length > 0) {
      const li0 = Math.floor(rs0 / cellM - 0.5);
      const li1 = Math.floor(rs1 / cellM - 0.5);
      const lj0 = Math.floor(ru0 / cellM - 0.5);
      const lj1 = Math.floor(ru1 / cellM - 0.5);
      if (li1 >= -1 && lj1 >= -1 && li0 < nx && lj0 < ny) {
        if (li0 < 0 || lj0 < 0) return false;
        const lci1 = Math.min(li1, nx - 1);
        const lcj1 = Math.min(lj1, ny - 1);
        for (let lj = lj0; lj <= lcj1; lj++) {
          const row = lj * nx;
          for (let li = li0; li <= lci1; li++) {
            if (p.lakeNear[row + li] !== 0) return false;
          }
        }
      }
    }
  }
  return true;
}

function hasGullyAt(
  provinces: readonly ProvinceCarve[],
  C: number,
  sAbs: number,
  u: number,
): boolean {
  for (let pi = 0; pi < provinces.length; pi++) {
    const p = provinces[pi] as ProvinceCarve;
    const rs = relSProvince(sAbs, p.originS, p.spanS, C);
    const ru = u - p.originU;
    const ci = Math.floor(rs / p.cellM);
    const cj = Math.floor(ru / p.cellM);
    if (ci < 0 || cj < 0 || ci >= p.nx || cj >= p.ny) continue;
    const cell = cj * p.nx + ci;
    const dir = p.gullyDir[cell] as number;
    if (dir === 255) continue;
    return gullyDepth(p, cell, dir, rs, ru) > 0;
  }
  return false;
}

/**
 * Returns `true` only when neither `(s, u)` nor its 4 `±0.5 m` slope-stencil neighbours are
 * altered by any river, lake, or gully in `regionSet` (allowing direct WASM base-terrain reuse).
 */
function isStencilCarveFree(regionSet: CarveSet, C: number, s: number, u: number): boolean {
  const sLo = s - SLOPE_EPS_M;
  const sHi = s + SLOPE_EPS_M;
  const uLo = u - SLOPE_EPS_M;
  const uHi = u + SLOPE_EPS_M;
  if (!isBoxRiverLakeFree(regionSet, C, sLo, sHi, uLo, uHi)) return false;
  const provinces = regionSet.provinces;
  if (provinces.length === 0) return true;
  return (
    !hasGullyAt(provinces, C, s, u) &&
    !hasGullyAt(provinces, C, sHi, u) &&
    !hasGullyAt(provinces, C, sLo, u) &&
    !hasGullyAt(provinces, C, s, uHi) &&
    !hasGullyAt(provinces, C, s, uLo)
  );
}

function buildProbeFromWasmScratch(
  ctx: RingContext,
  cs: number,
  cu: number,
): StandableProbe | null {
  const h = snapCoordsScratch[2] as number;
  const dhds = snapCoordsScratch[3] as number;
  const dhdu = snapCoordsScratch[4] as number;
  const maxAmpM = snapCoordsScratch[5] as number;
  const ridgeWeight = snapCoordsScratch[6] as number;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  const uAbs = (cu < 0 ? -cu : cu) * ctx.invHalfWidthM;
  const matId = classifyMaterial(ctx, h, slope, uAbs, Number.NaN);
  lastCenterH = h;
  if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return null;
  const pos = makeNormPos(ctx, cs, cu, h);
  return { pos, absS: posToAbsS(pos), slope, matId, maxAmpM, ridgeWeight };
}

/** Last centre ground height evaluated by `probeStandableInSet` (for deep-sea skip reuse). */
export function getLastWalkProbeCenterH(): number {
  return lastCenterH;
}

function normaliseTsSInto(ctx: RingContext, ts0: number, s: number): void {
  const tilesAround0 = ctx.tilesAround0;
  let nTs0 = Number.isFinite(ts0) ? ts0 : 0;
  let nS = Number.isFinite(s) ? s : 0;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS / TILE_BASE_M);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    if (carry < 0 || carry >= tilesAround0) {
      carry = floorMod(carry, tilesAround0);
    }
    if (nTs0 < 0 || nTs0 >= tilesAround0) {
      nTs0 = floorMod(nTs0, tilesAround0);
    }
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= tilesAround0) {
    nTs0 = floorMod(nTs0, tilesAround0);
  }
  normOut.ts0 = nTs0;
  normOut.s = nS;
}

function evalCarvedInSetAt(
  ctx: RingContext,
  regionSet: CarveSet,
  ts0: number,
  s: number,
  u: number,
  info: WaterInfo | null,
): number {
  normaliseTsSInto(ctx, ts0, s);
  const nTs0 = normOut.ts0;
  const nS = normOut.s;
  const uSafe = Number.isFinite(u) ? u : 0;
  const base = evalBaseHeightNormalised(ctx, nTs0, nS, uSafe, TERRAIN_OCTAVES);
  if (regionSet.provinces.length === 0 && !regionSet.fineGrid) {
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
  return carveInSet(regionSet, nTs0 * TILE_BASE_M + nS, uSafe, base, true, info);
}

/**
 * Region-set variant of `probeStandableAbs`: evaluates ground height, 0.5 m central-difference
 * slope, material, and province blend against a pre-gathered `CarveSet` covering `(absS, u)`.
 * Records centre height in `getLastWalkProbeCenterH()`.
 */
export function probeStandableInSet(
  ctx: RingContext,
  regionSet: CarveSet | null,
  absS: number,
  u: number,
): StandableProbe | null {
  lastCenterH = Number.NaN;
  if (regionSet === null) {
    if (
      !Number.isFinite(absS) ||
      !Number.isFinite(u) ||
      Math.abs(u) > ctx.halfWidthM - MAX_U_MARGIN_M
    ) {
      return null;
    }
    if (ctx.spec.ends === 'caps' && isFeatureInOneillOptionBWindow(ctx.spec, absS)) {
      return null;
    }
    const pos = makeNormPos(ctx, absS, u, 0);
    const customGen = resolveNonDefaultGenerator(ctx.spec);
    const h = customGen
      ? customGen.heightAt(ctx, pos.ts0, pos.s, pos.u)
      : groundAndWaterAt(ctx, pos.ts0, pos.s, pos.u, scratchWater);
    lastCenterH = h;
    if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
    if (customGen === null && scratchWater.kind !== 0 && scratchWater.surfaceM > h + 0.01) {
      return null;
    }
    return probeStandableAbs(ctx, absS, u);
  }

  if (
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    Math.abs(u) > ctx.halfWidthM - MAX_U_MARGIN_M
  ) {
    return null;
  }
  if (ctx.spec.ends === 'caps' && isFeatureInOneillOptionBWindow(ctx.spec, absS)) {
    return null;
  }

  const pos = makeNormPos(ctx, absS, u, 0);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  if (customGen !== null) {
    const h = customGen.heightAt(ctx, pos.ts0, pos.s, pos.u);
    lastCenterH = h;
    if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
    const hPS = heightAt(ctx, pos.ts0, pos.s + SLOPE_EPS_M, pos.u);
    const hMS = heightAt(ctx, pos.ts0, pos.s - SLOPE_EPS_M, pos.u);
    const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
    if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
      return null;
    }
    const hPU = heightAt(ctx, pos.ts0, pos.s, pos.u + SLOPE_EPS_M);
    const hMU = heightAt(ctx, pos.ts0, pos.s, pos.u - SLOPE_EPS_M);
    const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
    const slopeSq = dhds * dhds + dhdu * dhdu;
    if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE) {
      return null;
    }
    const slope = Math.sqrt(slopeSq);
    const matId = customGen.materialAt(ctx, pos.ts0, pos.s, pos.u, h);
    if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return null;
    let sNorm = (pos.ts0 + pos.s * INV_TILE_BASE) * ctx.invTilesAround0;
    if (sNorm >= 1) sNorm = 0;
    sampleProvinceInto(ctx, sNorm, u * ctx.invHalfWidthM, scratchBlend);
    return {
      pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h },
      absS: posToAbsS(pos),
      slope,
      matId,
      maxAmpM: scratchBlend.heightAmplitudeM,
      ridgeWeight: scratchBlend.ridgeWeight,
    };
  }

  const normAbsS = pos.ts0 * TILE_BASE_M + pos.s;
  if (isStencilCarveFree(regionSet, ctx.spec.circumferenceM, normAbsS, u)) {
    const foundK = snapFindBaseCandidateWasm(
      ctx,
      0,
      absS,
      u,
      absS,
      absS,
      u,
      u,
      0,
      snapCoordsScratch,
    );
    if (foundK !== null) {
      if (foundK < 0) {
        lastCenterH = snapCoordsScratch[2] as number;
        return null;
      }
      return buildProbeFromWasmScratch(
        ctx,
        snapCoordsScratch[0] as number,
        snapCoordsScratch[1] as number,
      );
    }
  }

  const h = evalCarvedInSetAt(ctx, regionSet, pos.ts0, pos.s, pos.u, scratchWater);
  lastCenterH = h;
  if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
  if (scratchWater.kind !== 0 && scratchWater.surfaceM > h + 0.01) return null;

  const hPS = evalCarvedInSetAt(ctx, regionSet, pos.ts0, pos.s + SLOPE_EPS_M, pos.u, null);
  const hMS = evalCarvedInSetAt(ctx, regionSet, pos.ts0, pos.s - SLOPE_EPS_M, pos.u, null);
  const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
  if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
    return null;
  }

  const hPU = evalCarvedInSetAt(ctx, regionSet, pos.ts0, pos.s, pos.u + SLOPE_EPS_M, null);
  const hMU = evalCarvedInSetAt(ctx, regionSet, pos.ts0, pos.s, pos.u - SLOPE_EPS_M, null);
  const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  let sNorm = (pos.ts0 + pos.s * INV_TILE_BASE) * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  sampleProvinceInto(ctx, sNorm, u * ctx.invHalfWidthM, scratchBlend);
  const maxAmpM = scratchBlend.heightAmplitudeM;
  const ridgeWeight = scratchBlend.ridgeWeight;

  const slopeSq = dhds * dhds + dhdu * dhdu;
  if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE) return null;

  const slope = Math.sqrt(slopeSq);
  const uAbs = (u < 0 ? -u : u) * ctx.invHalfWidthM;
  const surfaceM = scratchWater.kind !== 0 ? scratchWater.surfaceM : Number.NaN;
  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return null;

  return {
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h },
    absS: posToAbsS(pos),
    slope,
    matId,
    maxAmpM,
    ridgeWeight,
  };
}

/**
 * Region-set variant of `snapToStandableNear`: scans WASM base-walkable radial candidates
 * and confirms standability against `regionSet` without re-invoking `gatherRegion`.
 */
export function snapToStandableNearInSet(
  ctx: RingContext,
  regionSet: CarveSet | null,
  absS: number,
  u: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  radiusM: number,
): StandableProbe | null {
  if (regionSet === null) {
    return snapToStandableNear(ctx, absS, u, sMin, sMax, uMin, uMax, radiusM);
  }
  if (
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(radiusM) ||
    radiusM < 0 ||
    sMax < sMin ||
    uMax < uMin
  ) {
    return null;
  }
  const sPad = Math.min(0.5, (sMax - sMin) * 0.5);
  const uPad = Math.min(0.5, (uMax - uMin) * 0.5);
  const sLo = sMin + sPad;
  const sHi = sMax - sPad;
  const uLo = uMin + uPad;
  const uHi = uMax - uPad;
  const sSafe = clamp(absS, sLo, sHi);
  const uSafe = clamp(u, uLo, uHi);

  if (
    resolveNonDefaultGenerator(ctx.spec) === null &&
    resolveFeatureOptionBBandPairs(ctx.spec) === 0
  ) {
    const noWaterCarve = regionSet.provinces.length === 0 && !regionSet.fineGrid;
    let k = 0;
    let usedWasm = false;
    while (k <= 24) {
      const foundK = snapFindBaseCandidateWasm(
        ctx,
        k,
        sSafe,
        uSafe,
        sLo,
        sHi,
        uLo,
        uHi,
        radiusM,
        snapCoordsScratch,
      );
      if (foundK === null) break;
      usedWasm = true;
      if (foundK < 0) return null;
      const cs = snapCoordsScratch[0] as number;
      const cu = snapCoordsScratch[1] as number;
      if (
        Math.abs(cu) <= ctx.halfWidthM - MAX_U_MARGIN_M &&
        (noWaterCarve || isStencilCarveFree(regionSet, ctx.spec.circumferenceM, cs, cu))
      ) {
        const hit = buildProbeFromWasmScratch(ctx, cs, cu);
        if (hit) return hit;
        k = foundK + 1;
        continue;
      }
      const hit = probeStandableInSet(ctx, regionSet, cs, cu);
      if (hit) return hit;
      k = foundK + 1;
    }
    if (usedWasm) return null;
  }

  return snapToStandableNearTs(ctx, absS, u, sMin, sMax, uMin, uMax, radiusM);
}

const DIR4_COS = [1, 0, -1, 0] as const;
const DIR4_SIN = [0, 1, 0, -1] as const;
const adjWaterScratch: WaterInfo = emptyWaterInfo();

/** Region-set variant of `probeAdjacentWaterM` avoiding redundant `carvePoint` gathers. */
export function probeAdjacentWaterInSet(
  ctx: RingContext,
  regionSet: CarveSet | null,
  absS: number,
  u: number,
  spanM: number,
): number {
  if (regionSet === null || resolveNonDefaultGenerator(ctx.spec) !== null) {
    return probeAdjacentWaterM(ctx, absS, u, spanM);
  }
  if (
    !ctx ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(spanM) ||
    spanM < 0 ||
    !Number.isFinite(ctx.halfWidthM)
  ) {
    return Number.NaN;
  }
  for (let dIdx = 0; dIdx < DIR4_COS.length; dIdx++) {
    const nu = u + (DIR4_SIN[dIdx] as number) * spanM;
    if (Math.abs(nu) > ctx.halfWidthM) continue;
    const np = makeNormPos(ctx, absS + (DIR4_COS[dIdx] as number) * spanM, nu, 0);
    const nh = evalCarvedInSetAt(ctx, regionSet, np.ts0, np.s, np.u, adjWaterScratch);
    if (!Number.isFinite(nh)) continue;
    if (nh <= ctx.waterLevelM) return ctx.waterLevelM;
    const wk = adjWaterScratch.kind;
    if (
      (wk === WATER_KIND_IDS.sea || wk === WATER_KIND_IDS.lake || wk === WATER_KIND_IDS.river) &&
      Number.isFinite(adjWaterScratch.surfaceM) &&
      adjWaterScratch.surfaceM > nh + 0.05
    ) {
      return adjWaterScratch.surfaceM;
    }
  }
  return Number.NaN;
}
