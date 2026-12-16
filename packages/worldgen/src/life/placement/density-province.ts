// Per-tile 256 m Voronoi province bounds & active-site fast lookup (#6903).
import { PLANT_TILE_LEVEL, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import {
  createProvinceBlend,
  PROVINCE_BLEND_WIDTH,
  PROVINCE_U_CELLS,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import { getPlantContext, normaliseTS, normBuf, type PlantContext } from './density-context.ts';

const PLANT_TILE_EDGE_M = TILE_BASE_M * (1 << PLANT_TILE_LEVEL);
const INV_TILE_BASE = 1 / TILE_BASE_M;
const PROVINCE_JITTER_SCALE = 0.5 / 1024;
const PROVINCE_STYLE_SCALE = 1 / 4096;
const INV_PROVINCE_BLEND = 1 / PROVINCE_BLEND_WIDTH;
const LOCAL_PROVINCE_BLEND_WIDTH = PROVINCE_BLEND_WIDTH;
const MAX_ACTIVE_VORONOI_SITES = 16;
const provScratchBlend = createProvinceBlend();

export interface TileProvinceBounds {
  readonly mask: Uint8Array;
  readonly sampleWeights: Float64Array;
  sampleCount: number;
  slack: number;
  maxProvCover: number;
  /**
   * Non-negative province style index when the entire padded tile (`+-1 m` border for central
   * differences) is mathematically guaranteed by the Voronoi triangle inequality to evaluate to a
   * single province with weight `1.0`; `-1` near province borders or wrap seams.
   */
  singleStyle: number;
  /**
   * True when the exact set of Voronoi sites that can ever enter `PROVINCE_BLEND_WIDTH` inside
   * the padded `258 m x 258 m` tile was precomputed into `active*` (stored in ascending row-major
   * `(cy, cx)` order matching `sampleProvinceInto`).
   */
  activeExact: boolean;
  activeCount: number;
  activeAnyRidge: boolean;
  activeAnyTerrace: boolean;
  /** True when the padded tile touches the s=0 / s=periodS wrap seam. */
  activeWrap: boolean;
  /** Tile center x in province cell coordinates for unwrapping +-1 m neighbours across s=0. */
  activeCenterX: number;
  /** Twice the 1 m Voronoi coordinate step plus epsilon for per-candidate single-province proof. */
  stencilMargin: number;
  readonly activeSx: Float64Array;
  readonly activeSy: Float64Array;
  readonly activeStyle: Int32Array;
  readonly activeAmp: Float64Array;
  readonly activeRidgeW: Float64Array;
  readonly activeTerrace: Float64Array;
  readonly activeProvCover: Float64Array;
}

export function createTileProvinceBounds(ctx: RingContext): TileProvinceBounds {
  const n = ctx.provinceStyles.length;
  return {
    mask: new Uint8Array(n),
    sampleWeights: new Float64Array(5 * n),
    sampleCount: 5,
    slack: 1,
    maxProvCover: 1,
    singleStyle: -1,
    activeExact: false,
    activeCount: 0,
    activeAnyRidge: true,
    activeAnyTerrace: true,
    activeWrap: false,
    activeCenterX: 0,
    stencilMargin: 1,
    activeSx: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeSy: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeStyle: new Int32Array(MAX_ACTIVE_VORONOI_SITES),
    activeAmp: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeRidgeW: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeTerrace: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeProvCover: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
  };
}

function pickStyleFromCdf(cdf: Float64Array, u: number): number {
  const last = cdf.length - 1;
  for (let i = 0; i < last; i++) {
    if (u < (cdf[i] as number)) return i;
  }
  return last;
}

// Transient scratch for tile Voronoi site scanning (<= 16 sites in a 4x4 neighbourhood).
const scanSx = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const scanSy = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const scanD2 = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const scanHash = new Uint32Array(MAX_ACTIVE_VORONOI_SITES);
const activeDistSq = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const activeMatchSlot = new Int32Array(MAX_ACTIVE_VORONOI_SITES);

/**
 * Compute tile-wide province bitmask and conservative upper bounds over center + 4 corners.
 */
export function computeTileProvinceBounds(
  ctx: RingContext,
  pctx: PlantContext,
  centerTs0: number,
  centerS: number,
  centerU: number,
): TileProvinceBounds {
  const bounds = createTileProvinceBounds(ctx);
  updateTileProvinceBounds(ctx, pctx, centerTs0, centerS, centerU, bounds);
  return bounds;
}

export function updateTileProvinceBounds(
  ctx: RingContext,
  pctx: PlantContext,
  centerTs0: number,
  centerS: number,
  centerU: number,
  bounds: TileProvinceBounds,
): void {
  const nProv = ctx.provinceStyles.length;
  bounds.mask.fill(0);
  bounds.sampleWeights.fill(0);
  bounds.singleStyle = -1;
  bounds.activeExact = false;
  bounds.activeCount = 0;
  bounds.activeAnyRidge = true;
  bounds.activeAnyTerrace = true;
  bounds.activeWrap = false;
  bounds.activeCenterX = 0;

  // Scan the union of 3x3 Voronoi neighbourhoods covering the entire padded tile (`+-129 m`,
  // including `nS+-1` and `u+-1` central-difference neighbours). Because `sampleProvinceInto`'s
  // 3x3 search is C1 continuous across cell lines, triangle-inequality pruning over this <= 4x4
  // box yields the exact active site list (1..4 sites in row-major order) for both interior and
  // border tiles, eliminating `bounds.slack` for absent species and eliminating per-sample hashing.
  const halfPadM = PLANT_TILE_EDGE_M * 0.5 + 1;
  const periodS = ctx.provincePeriodS;
  const tilePosS = centerTs0 + centerS * INV_TILE_BASE;
  let centerSN = tilePosS * ctx.invTilesAround0;
  if (centerSN >= 1) centerSN = 0;
  const xCenter = centerSN * periodS;
  const halfDxP = (halfPadM / ctx.spec.circumferenceM) * periodS;
  const yScale = PROVINCE_U_CELLS * 0.5;
  const yCenter = centerU * ctx.invHalfWidthM * yScale;
  const halfDyP = halfPadM * ctx.invHalfWidthM * yScale;
  const xMin = xCenter - halfDxP;
  const xMax = xCenter + halfDxP;
  // Support both interior tiles and s=0 / s=periodS wrap-seam tiles (`activeWrap` unwraps +-1 m
  // neighbours in Pass 2 relative to `activeCenterX` while Pass 1 points stay strictly inside the tile).
  if (periodS >= 5 && halfDxP < 0.25 && halfDyP < 0.25) {
    const ixMin = Math.floor(xMin) - 1;
    const ixMax = Math.floor(xMax) + 1;
    const iyMin = Math.floor(yCenter - halfDyP) - 1;
    const iyMax = Math.floor(yCenter + halfDyP) + 1;
    const pSeed = ctx.provinceSeed;
    let scanCount = 0;
    let d2First = Number.POSITIVE_INFINITY;
    for (let cy = iyMin; cy <= iyMax; cy++) {
      for (let cx = ixMin; cx <= ixMax; cx++) {
        let wx = cx;
        if (wx < 0) wx += periodS;
        else if (wx >= periodS) wx -= periodS;
        const h = hash2(pSeed, wx, cy);
        const sx = cx + 0.25 + (h & 0x3ff) * PROVINCE_JITTER_SCALE;
        const sy = cy + 0.25 + ((h >>> 10) & 0x3ff) * PROVINCE_JITTER_SCALE;
        const ddx = xCenter - sx;
        const ddy = yCenter - sy;
        const d2 = ddx * ddx + ddy * ddy;
        scanSx[scanCount] = sx;
        scanSy[scanCount] = sy;
        scanD2[scanCount] = d2;
        scanHash[scanCount] = h;
        if (d2 < d2First) d2First = d2;
        scanCount++;
      }
    }
    const tileR = Math.sqrt(halfDxP * halfDxP + halfDyP * halfDyP);
    const maxActiveD = Math.sqrt(d2First) + PROVINCE_BLEND_WIDTH + 2 * tileR + 1e-6;
    const maxActiveD2 = maxActiveD * maxActiveD;
    const cdf = ctx.provinceCdf;
    const styles = ctx.provinceStyles;
    let activeCount = 0;
    let anyRidge = false;
    let anyTerrace = false;
    let maxCov = 0;
    for (let i = 0; i < scanCount; i++) {
      if ((scanD2[i] as number) <= maxActiveD2) {
        const st = pickStyleFromCdf(cdf, ((scanHash[i] as number) >>> 20) * PROVINCE_STYLE_SCALE);
        const entry = styles[st] as ProvinceStyleEntry;
        const cov = pctx.provinceCoverFactor[st] as number;
        bounds.activeSx[activeCount] = scanSx[i] as number;
        bounds.activeSy[activeCount] = scanSy[i] as number;
        bounds.activeStyle[activeCount] = st;
        bounds.activeAmp[activeCount] = entry.heightAmplitudeM;
        bounds.activeRidgeW[activeCount] = entry.ridgeWeight;
        bounds.activeTerrace[activeCount] = entry.terraceStepM;
        bounds.activeProvCover[activeCount] = cov;
        bounds.mask[st] = 1;
        if (entry.ridgeWeight > 0) anyRidge = true;
        if (entry.terraceStepM > 0) anyTerrace = true;
        if (cov > maxCov) maxCov = cov;
        activeCount++;
      }
    }
    if (activeCount > 0) {
      bounds.activeExact = true;
      bounds.activeCount = activeCount;
      bounds.activeAnyRidge = anyRidge;
      bounds.activeAnyTerrace = anyTerrace;
      bounds.activeWrap = xMin <= 1e-9 || xMax >= periodS - 1e-9;
      bounds.activeCenterX = xCenter;
      const step1S = (1 / ctx.spec.circumferenceM) * periodS;
      const step1U = ctx.invHalfWidthM * yScale;
      bounds.stencilMargin = 2 * Math.sqrt(step1S * step1S + step1U * step1U) + 1e-6;
      bounds.maxProvCover = maxCov;
      if (activeCount === 1) {
        const st = bounds.activeStyle[0] as number;
        bounds.singleStyle = st;
        bounds.sampleWeights[st] = 1;
        bounds.sampleCount = 1;
        bounds.slack = 0;
        return;
      }
      // Compute tight per-species max weight across 5 tile samples using the exact active sites,
      // keeping conservative weight slack for active styles only (absent styles stay strictly 0).
      const dS = ((PLANT_TILE_EDGE_M * 0.5) / ctx.spec.circumferenceM) * periodS;
      const dU = PLANT_TILE_EDGE_M * 0.5 * ctx.invHalfWidthM * 2;
      const dr = Math.sqrt(dS * dS + dU * dU);
      bounds.slack = dr < 0.01 ? 32 * dr : 1;
      bounds.sampleCount = 5;
      const clampedCenterU = clamp(centerU, -ctx.halfWidthM, ctx.halfWidthM);
      const recordActive = (sampleIdx: number, xP: number, yP: number): void => {
        evalActiveProvinceInto(bounds, xP, yP, provScratchBlend);
        const offset = sampleIdx * nProv;
        for (let i = 0; i < provScratchBlend.count; i++) {
          const st = provScratchBlend.styleIndices[i] as number;
          bounds.sampleWeights[offset + st] =
            (bounds.sampleWeights[offset + st] as number) + (provScratchBlend.weights[i] as number);
        }
      };
      recordActive(0, xCenter, clampedCenterU * ctx.invHalfWidthM * yScale);
      const halfEdge = PLANT_TILE_EDGE_M * 0.5;
      const halfDxEdge = (halfEdge / ctx.spec.circumferenceM) * periodS;
      let sIdx = 1;
      for (let cu = -1; cu <= 1; cu += 2) {
        const yN =
          clamp(clampedCenterU + cu * halfEdge, -ctx.halfWidthM, ctx.halfWidthM) *
          ctx.invHalfWidthM *
          yScale;
        for (let cs = -1; cs <= 1; cs += 2) {
          recordActive(sIdx++, xCenter + cs * halfDxEdge, yN);
        }
      }
      return;
    }
  }

  bounds.sampleCount = 5;
  const tileHalfDiagS = ((PLANT_TILE_EDGE_M * 0.5) / ctx.spec.circumferenceM) * periodS;
  const tileHalfDiagU = PLANT_TILE_EDGE_M * 0.5 * ctx.invHalfWidthM * 2;
  const dr = Math.sqrt(tileHalfDiagS * tileHalfDiagS + tileHalfDiagU * tileHalfDiagU);
  const slack = dr < 0.01 ? 32 * dr : 1;
  bounds.slack = slack;

  const clampedCenterU = clamp(centerU, -ctx.halfWidthM, ctx.halfWidthM);
  let maxSampleCover = 0;
  const recordSample = (sampleIdx: number, sNorm: number, uNorm: number): void => {
    sampleProvinceInto(ctx, sNorm, uNorm, provScratchBlend);
    const offset = sampleIdx * nProv;
    let cov = 0;
    for (let i = 0; i < provScratchBlend.count; i++) {
      const st = provScratchBlend.styleIndices[i] as number;
      const w = provScratchBlend.weights[i] as number;
      bounds.mask[st] = 1;
      bounds.sampleWeights[offset + st] = (bounds.sampleWeights[offset + st] as number) + w;
      cov += w * (pctx.provinceCoverFactor[st] as number);
    }
    if (cov > maxSampleCover) maxSampleCover = cov;
  };

  recordSample(0, centerSN, clampedCenterU * ctx.invHalfWidthM);

  const halfEdge = PLANT_TILE_EDGE_M * 0.5;
  let sIdx = 1;
  for (let cu = -1; cu <= 1; cu += 2) {
    const uC = clamp(clampedCenterU + cu * halfEdge, -ctx.halfWidthM, ctx.halfWidthM);
    const uN = uC * ctx.invHalfWidthM;
    for (let cs = -1; cs <= 1; cs += 2) {
      normaliseTS(ctx, centerTs0, centerS + cs * halfEdge, normBuf);
      let sN = (normBuf[0] + normBuf[1] * INV_TILE_BASE) * ctx.invTilesAround0;
      if (sN >= 1) sN = 0;
      recordSample(sIdx++, sN, uN);
    }
  }

  // Bound cover across all styles (not only the 5 sampled points) so junction styles cannot under-bound.
  let rawMaxCover = 0;
  for (let p = 0; p < nProv; p++) {
    const c = pctx.provinceCoverFactor[p] as number;
    if (c > rawMaxCover) rawMaxCover = c;
  }
  bounds.maxProvCover = Math.min(rawMaxCover, maxSampleCover + slack);
}

/**
 * Bit-exact province blend evaluation using only the `bounds.activeCount` (1..4) pre-filtered
 * Voronoi sites in row-major order. Allocates nothing and performs zero hashes.
 * Returns the single province style index if every other active site lies outside
 * `PROVINCE_BLEND_WIDTH + bounds.stencilMargin` (proving all 5 central-difference stencil points
 * evaluate to that exact single province with weight 1.0), or `-1` otherwise.
 */
export function evalActiveProvinceInto(
  bounds: TileProvinceBounds,
  xP: number,
  yP: number,
  out: ProvinceBlend,
): number {
  const n = bounds.activeCount;
  const sxArr = bounds.activeSx;
  const syArr = bounds.activeSy;
  let d2Min = Number.POSITIVE_INFINITY;
  let d2Second = Number.POSITIVE_INFINITY;
  let bestK = 0;
  for (let i = 0; i < n; i++) {
    const ddx = xP - (sxArr[i] as number);
    const ddy = yP - (syArr[i] as number);
    const d2 = ddx * ddx + ddy * ddy;
    activeDistSq[i] = d2;
    if (d2 < d2Min) {
      d2Second = d2Min;
      d2Min = d2;
      bestK = i;
    } else if (d2 < d2Second) {
      d2Second = d2;
    }
  }
  const dMin = Math.sqrt(d2Min);
  const dMax = dMin + LOCAL_PROVINCE_BLEND_WIDTH;
  const d2Max = dMax * dMax;

  if (d2Second >= d2Max) {
    // Fast single-site interior point (zero sqrt/smoothstep/normalization loop!)
    const stIdx = bounds.activeStyle[bestK] as number;
    out.weights[0] = 1;
    out.styleIndices[0] = stIdx;
    out.dominantIndex = stIdx;
    out.heightAmplitudeM = bounds.activeAmp[bestK] as number;
    out.ridgeWeight = bounds.activeRidgeW[bestK] as number;
    out.count = 1;
    const dStencil = dMax + bounds.stencilMargin;
    return d2Second >= dStencil * dStencil ? stIdx : -1;
  }

  const weights = out.weights;
  const styleIndices = out.styleIndices;
  const stArr = bounds.activeStyle;
  const ampArr = bounds.activeAmp;
  const ridgeArr = bounds.activeRidgeW;
  let sumW = 0;
  let count = 0;
  let dominantIndex = 0;

  for (let i = 0; i < n; i++) {
    const d2 = activeDistSq[i] as number;
    if (d2 >= d2Max) continue;
    const d = i === bestK ? dMin : Math.sqrt(d2);
    const diff = d - dMin;
    if (diff < LOCAL_PROVINCE_BLEND_WIDTH) {
      const t = 1 - diff * INV_PROVINCE_BLEND;
      const w = t * t * (3 - 2 * t);
      const stIdx = stArr[i] as number;
      if (i === bestK) dominantIndex = stIdx;
      weights[count] = w;
      styleIndices[count] = stIdx;
      activeMatchSlot[count] = i;
      sumW += w;
      count++;
    }
  }

  const invSumW = 1 / sumW;
  let amp = 0;
  let ridge = 0;
  for (let i = 0; i < count; i++) {
    const nw = (weights[i] as number) * invSumW;
    weights[i] = nw;
    const slot = activeMatchSlot[i] as number;
    amp += nw * (ampArr[slot] as number);
    ridge += nw * (ridgeArr[slot] as number);
  }
  out.dominantIndex = dominantIndex;
  out.heightAmplitudeM = amp;
  out.ridgeWeight = ridge;
  out.count = count;
  return -1;
}

/**
 * Compute bitmask/array of province style indices in `ctx.provinceStyles` that can have nonzero
 * weight anywhere inside the 256 m × 256 m tile centered at `(centerTs0, centerS, centerU)`.
 */
export function activeProvinceStylesInTile(
  ctx: RingContext,
  centerTs0: number,
  centerS: number,
  centerU: number,
  outMask: Uint8Array,
): void {
  const b = computeTileProvinceBounds(ctx, getPlantContext(ctx), centerTs0, centerS, centerU);
  outMask.set(b.mask);
}
