// Pure-TypeScript axis prep, province Voronoi blend cache, and 2-pass thermal talus + crest
// rounding helpers for terrain v2 (`tile-base-v2-ts.ts`, #5876).
import { floorMod, TILE_BASE_M } from '@arcward/core';
import {
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
} from '../context/ring-context.ts';
import { evalRimScale } from './layers.ts';
import { V2_CREST_RATE, V2_GRID_SAMPLES, V2_TALUS_RATE } from './v2.ts';
import { hashLane32, hashY32 } from './wasm/shared.ts';

const G = V2_GRID_SAMPLES; // 71
const TALUS_STRIDE = G;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const PROVINCE_BLEND_WIDTH = 0.18;
const INV_BLEND_WIDTH = 1 / PROVINCE_BLEND_WIDTH;
const JITTER_SCALE = 1 / 2048;
const STYLE_SCALE = 1 / 4096;
const MAX_COORD_U = 1e9;

const provSx = new Float64Array(9);
const provSy = new Float64Array(9);
const provD2 = new Float64Array(9);
const provSt = new Int32Array(9);
const rowBuilderScratch = { yB: 0, bands: 0 };

/** Reusable per-pixel blended province weights and style indices populated by `evalProvinceAtCached`. */
export const provW = new Float64Array(9);
export const provSi = new Int32Array(9);

function pickStyle(cdf: Float64Array, styleCount: number, u: number): number {
  const lim = styleCount - 1;
  for (let i = 0; i < lim; i++) {
    if (u < (cdf[i] as number)) return i;
  }
  return lim;
}

/** Evaluates 9-cell periodic province Voronoi blend with last-(ix,iy) cell cache matching WASM bit-for-bit. */
export function evalProvinceAtCached(
  col: number,
  yP: number,
  provincePeriodS: number,
  pSeedH0: number,
  styleCount: number,
  prevIx: number,
  prevIy: number,
  colSNorm: Float64Array,
  provCdfBuf: Float64Array,
): { ix: number; iy: number; count: number; invSumW: number } {
  let xP = (colSNorm[col] as number) * provincePeriodS;
  if (xP >= provincePeriodS) xP = 0;
  const ix = Math.floor(xP) | 0;
  const iy = Math.floor(yP) | 0;

  if (ix !== prevIx || iy !== prevIy) {
    let k = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const cy = iy + dy;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx;
        let wx = cx;
        if (wx < 0) wx += provincePeriodS;
        else if (wx >= provincePeriodS) wx -= provincePeriodS;
        const h = hashY32(hashLane32(pSeedH0, wx), cy);
        provSx[k] = cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
        provSy[k] = cy + 0.25 + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
        provSt[k] = pickStyle(provCdfBuf, styleCount, (h >>> 20) * STYLE_SCALE);
        k++;
      }
    }
  }

  let d2Min = Number.POSITIVE_INFINITY;
  let bestK = 0;
  for (let k = 0; k < 9; k++) {
    const ddx = xP - (provSx[k] as number);
    const ddy = yP - (provSy[k] as number);
    const d2 = ddx * ddx + ddy * ddy;
    provD2[k] = d2;
    if (d2 < d2Min) {
      d2Min = d2;
      bestK = k;
    }
  }

  const dMin = Math.sqrt(d2Min);
  const dMax = dMin + PROVINCE_BLEND_WIDTH;
  const d2Max = dMax * dMax;
  let sumW = 0;
  let count = 0;
  for (let i = 0; i < 9; i++) {
    const d2 = provD2[i] as number;
    if (d2 < d2Max) {
      const d = i === bestK ? dMin : Math.sqrt(d2);
      const diff = d - dMin;
      if (diff < PROVINCE_BLEND_WIDTH) {
        const t = 1 - diff * INV_BLEND_WIDTH;
        const w = t * t * (3 - 2 * t);
        provW[count] = w;
        provSi[count] = provSt[i] as number;
        sumW += w;
        count++;
      }
    }
  }
  return { ix, iy, count, invSumW: 1 / sumW };
}

function f32Flux(diff: number, threshold: number): number {
  const absDiff = Math.fround(diff < 0 ? -diff : diff);
  const excess = Math.fround(absDiff - threshold);
  if (!(excess > 0)) return 0;
  return diff < 0 ? Math.fround(-excess) : excess;
}

/** Runs one f32 thermal talus + convex crest-rounding stencil pass matching `$talusPass` bit-for-bit. */
export function runTalusPassTs(
  src: Float32Array,
  dst: Float32Array,
  rStart: number,
  rEnd: number,
  threshold: number,
): void {
  const rate = Math.fround(V2_TALUS_RATE);
  const crestRate = Math.fround(V2_CREST_RATE);
  const quarter = Math.fround(0.25);
  const threshF = Math.fround(threshold);

  for (let r = rStart; r <= rEnd; r++) {
    const rowOff = r * TALUS_STRIDE;
    for (let c = rStart; c <= rEnd; c++) {
      const idx = rowOff + c;
      const center = src[idx] as number;
      const n = src[idx - TALUS_STRIDE] as number;
      const s = src[idx + TALUS_STRIDE] as number;
      const w = src[idx - 1] as number;
      const e = src[idx + 1] as number;

      const fluxN = f32Flux(Math.fround(center - n), threshF);
      const fluxS = f32Flux(Math.fround(center - s), threshF);
      const fluxW = f32Flux(Math.fround(center - w), threshF);
      const fluxE = f32Flux(Math.fround(center - e), threshF);
      const fluxSum = Math.fround(Math.fround(fluxN + fluxS) + Math.fround(fluxW + fluxE));

      const avg4 = Math.fround(quarter * Math.fround(Math.fround(n + s) + Math.fround(w + e)));
      const rawCrest = Math.fround(center - avg4);
      const crest = Math.max(rawCrest, 0);

      const talusDelta = Math.fround(rate * fluxSum);
      const crestDelta = Math.fround(crestRate * crest);
      dst[idx] = Math.fround(Math.fround(center - talusDelta) - crestDelta);
    }
  }
}

/** Fills the 71x71 column/row coordinate & macro-builder axes, returning `false` on non-finite input. */
export function prepareTileAxesV2Ts(
  ctx: RingContext,
  baseTs0: number,
  baseTuVert: number,
  step: number,
  colSNorm: Float64Array,
  colXB: Float64Array,
  colXL: Float64Array,
  rowYB: Float64Array,
  rowBands: Float64Array,
  rowRimScale: Float64Array,
  rowYL: Float64Array,
): boolean {
  const tilesAround0 = ctx.tilesAround0;
  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;

  for (let col = 0; col < G; col++) {
    const offsetM = (col - 3) * step;
    const carry = Math.floor(offsetM / TILE_BASE_M);
    const rawTs = baseTs0 + carry;
    const ts0c = rawTs >= 0 && rawTs < tilesAround0 ? rawTs : floorMod(rawTs, tilesAround0);
    const sc = offsetM - carry * TILE_BASE_M;
    const tilePosS = ts0c + sc * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (!Number.isFinite(sNorm)) return false;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[col] = sNorm;
    colXB[col] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[col] = xL;
  }

  for (let row = 0; row < G; row++) {
    const u = (baseTuVert + (row - 3)) * step;
    if (!Number.isFinite(u) || Math.abs(u) >= MAX_COORD_U) return false;
    const uNorm = u * invHalfW;
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNorm,
      rowBuilderScratch,
    );
    rowYB[row] = rowBuilderScratch.yB;
    rowBands[row] = rowBuilderScratch.bands;
    rowRimScale[row] = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
    rowYL[row] = u * INV_LOCAL_CELL0;
  }
  return true;
}
