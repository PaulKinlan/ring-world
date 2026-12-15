// Pure-TypeScript axis prep (batched dcosBatch builder terms), terrace batch evaluation,
// general multi-cell province fallback, and 2-pass thermal talus helpers for terrain v2
// (`tile-base-v2-ts.ts`, `tile-base-v2-province.ts`, and `wasm/v2-runtime.ts`, #5876, #6678).
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { dcosBatch, dsinBatch } from '@arcward/detmath';
import {
  LOCAL_CELL0_M,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
  TERRACE_STRENGTH,
} from '../context/ring-context.ts';
import { evalRimScale } from './layers.ts';
import { V2_CREST_RATE, V2_GRID_SAMPLES, V2_TALUS_RATE } from './v2.ts';
import { hashLane32, hashY32 } from './wasm/shared.ts';

const G = V2_GRID_SAMPLES; // 71
const G2 = G * G; // 5041
const TALUS_STRIDE = G;
const TILE_BASE = TILE_BASE_M;
const INV_TILE_BASE = 1 / TILE_BASE;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const MAX_COORD_U = 1e9;
const BUILDER_U_SCALE = 2.0;
const MAX_SAFE_BUILDER_UNORM = 1e150;
const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const TERR_STRENGTH = TERRACE_STRENGTH;
const BLEND_W = 0.18;
const INV_BLEND_W = 1 / BLEND_W;
const JITTER_SCALE = 1 / 2048;
const STYLE_SCALE = 1 / 4096;
const MAX_TERRACE_ENTRIES = G2 * 9;
const hLane = hashLane32;
const hY = hashY32;
const rimScaleAt = evalRimScale;
const TALUS_RATE_F = Math.fround(V2_TALUS_RATE);
const CREST_RATE_F = Math.fround(V2_CREST_RATE);

const rowPhaseBuf = new Float64Array(G);
const rowCosBuf = new Float64Array(G);

// Shared reusable JS-side terrace scratch (zero WASM linear-memory pages consumed).
export const terrIdxBuf = new Int32Array(MAX_TERRACE_ENTRIES);
export const terrWBuf = new Float64Array(MAX_TERRACE_ENTRIES);
export const terrStepBuf = new Float64Array(MAX_TERRACE_ENTRIES);
const terrSinIn = new Float64Array(MAX_TERRACE_ENTRIES);
const terrSinOut = new Float64Array(MAX_TERRACE_ENTRIES);
const terrSinIn5041 = terrSinIn.subarray(0, G2);
const terrSinOut5041 = terrSinOut.subarray(0, G2);

// Shared 9-site Voronoi scratch populated by `fillNineSitesV2`.
export const provSx = new Float64Array(9);
export const provSy = new Float64Array(9);
export const provD2 = new Float64Array(9);
export const provSt = new Int32Array(9);
export const provW = new Float64Array(9);
export const provSi = new Int32Array(9);
export const actSx = new Float64Array(9);
export const actSy = new Float64Array(9);
export const actAmp = new Float64Array(9);
export const actRidge = new Float64Array(9);
export const actTerr = new Float64Array(9);
const actD2 = new Float64Array(9);
export const colDdx2 = new Float64Array(G * 9);
const rowDdy2 = new Float64Array(9);

export function pushTerrEntry(idx: number, w: number, step: number, tCount: number): number {
  terrIdxBuf[tCount] = idx;
  terrWBuf[tCount] = w;
  terrStepBuf[tCount] = step;
  return tCount + 1;
}

export interface TileProvinceV2Info {
  uniform: boolean;
  uniformAmp: number;
  uniformRidgeW: number;
  uniformTerraceStep: number;
  anyRidge: boolean;
  hasTerrace: boolean;
  terraceCount: number;
}

function pickStyle(cdf: Float64Array, styleCount: number, u: number): number {
  const lim = styleCount - 1;
  for (let i = 0; i < lim; i++) if (u < (cdf[i] as number)) return i;
  return lim;
}

export function fillNineSitesV2(
  ix: number,
  iy: number,
  provincePeriodS: number,
  pSeedH0: number,
  styleCount: number,
  provCdf: Float64Array,
): void {
  let k = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const cy = iy + dy;
    const cyQ = cy + 0.25;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      let wx = cx;
      if (wx < 0) wx += provincePeriodS;
      else if (wx >= provincePeriodS) wx -= provincePeriodS;
      const h = hY(hLane(pSeedH0, wx), cy);
      provSx[k] = cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
      provSy[k] = cyQ + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
      provSt[k] = pickStyle(provCdf, styleCount, (h >>> 20) * STYLE_SCALE);
      k++;
    }
  }
}

export function evalVoronoiWeight(
  d2: number,
  d2Max: number,
  dMin: number,
  isBest: boolean,
): number {
  if (d2 >= d2Max) return 0;
  const diff = isBest ? 0 : Math.sqrt(d2) - dMin;
  if (diff >= BLEND_W) return 0;
  const t = 1 - diff * INV_BLEND_W;
  return t * t * (3 - 2 * t);
}

/** General multi-cell Voronoi evaluator for coarse tiles spanning >2 province cells or wrapping xP=0. */
export function fillMultiCellProvinceV2(
  colXP: Float64Array,
  rowYP: Float64Array,
  provincePeriodS: number,
  pSeedH0: number,
  styleCount: number,
  provCdf: Float64Array,
  styleAmp: Float64Array,
  styleRidge: Float64Array,
  styleTerrace: Float64Array,
  outAmp: Float64Array,
  outRidgeW: Float64Array,
  outStride: number,
): { anyRidge: boolean; tCount: number } {
  let prevIx = -0x8000_0000;
  let prevIy = -0x8000_0000;
  let anyRidge = false;
  let tCount = 0;
  const padCol = outStride > G;
  for (let row = 0; row < G; row++) {
    const yP = rowYP[row] as number;
    const iy = Math.floor(yP) | 0;
    const rowOff = row * outStride;
    let lastAmp = 0;
    let lastRidge = 0;
    for (let col = 0; col < G; col++) {
      const xP = colXP[col] as number;
      const ix = Math.floor(xP) | 0;
      if (ix !== prevIx || iy !== prevIy) {
        fillNineSitesV2(ix, iy, provincePeriodS, pSeedH0, styleCount, provCdf);
        prevIx = ix;
        prevIy = iy;
      }
      let d2Min = Number.POSITIVE_INFINITY;
      let d2Sec = Number.POSITIVE_INFINITY;
      let bestK = 0;
      for (let k = 0; k < 9; k++) {
        const ddx = xP - (provSx[k] as number);
        const ddy = yP - (provSy[k] as number);
        const d2 = ddx * ddx + ddy * ddy;
        provD2[k] = d2;
        if (d2 < d2Min) {
          d2Sec = d2Min;
          d2Min = d2;
          bestK = k;
        } else if (d2 < d2Sec) d2Sec = d2;
      }
      const dMin = Math.sqrt(d2Min);
      const dMax = dMin + BLEND_W;
      const d2Max = dMax * dMax;
      let amp = 0;
      let ridgeW = 0;
      if (d2Sec >= d2Max) {
        const st = provSt[bestK] as number;
        amp = styleAmp[st] as number;
        ridgeW = styleRidge[st] as number;
        const ts = styleTerrace[st] as number;
        if (ts > 0) tCount = pushTerrEntry(rowOff + col, 1, ts, tCount);
      } else {
        let sumW = 0;
        let count = 0;
        for (let k = 0; k < 9; k++) {
          const w = evalVoronoiWeight(provD2[k] as number, d2Max, dMin, k === bestK);
          if (w > 0) {
            provW[count] = w;
            provSi[count] = provSt[k] as number;
            sumW += w;
            count++;
          }
        }
        const invSumW = 1 / sumW;
        for (let i = 0; i < count; i++) {
          const w = (provW[i] as number) * invSumW;
          const st = provSi[i] as number;
          amp += w * (styleAmp[st] as number);
          ridgeW += w * (styleRidge[st] as number);
          const ts = styleTerrace[st] as number;
          if (ts > 0) tCount = pushTerrEntry(rowOff + col, w, ts, tCount);
        }
      }
      outAmp[rowOff + col] = amp;
      outRidgeW[rowOff + col] = ridgeW;
      if (ridgeW > 0) anyRidge = true;
      lastAmp = amp;
      lastRidge = ridgeW;
    }
    if (padCol) {
      outAmp[rowOff + G] = lastAmp;
      outRidgeW[rowOff + G] = lastRidge;
    }
  }
  return { anyRidge, tCount };
}

/** General active-site Voronoi blend for sub-rectangles with `actN >= 5` active sites (rare). */
export function fillSubRectManyActiveV2(
  actN: number,
  anyActTerr: boolean,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  colXP: Float64Array,
  rowYP: Float64Array,
  outAmp: Float64Array,
  outRidgeW: Float64Array,
  outStride: number,
  tCountInit: number,
): { anyRidge: boolean; tCount: number } {
  let anyRidge = false;
  let tCount = tCountInit;
  const padCol = outStride > G && c1 === G;
  for (let col = c0; col < c1; col++) {
    const xP = colXP[col] as number;
    const base = col * actN;
    for (let a = 0; a < actN; a++) {
      const ddx = xP - (actSx[a] as number);
      colDdx2[base + a] = ddx * ddx;
    }
  }
  for (let row = r0; row < r1; row++) {
    const yP = rowYP[row] as number;
    for (let a = 0; a < actN; a++) {
      const ddy = yP - (actSy[a] as number);
      rowDdy2[a] = ddy * ddy;
    }
    const rowOff = row * outStride;
    let lastAmp = 0;
    let lastRidge = 0;
    for (let col = c0; col < c1; col++) {
      const cBase = col * actN;
      let d2Min = Number.POSITIVE_INFINITY;
      let d2Sec = Number.POSITIVE_INFINITY;
      let bestA = 0;
      for (let a = 0; a < actN; a++) {
        const d2 = (colDdx2[cBase + a] as number) + (rowDdy2[a] as number);
        actD2[a] = d2;
        if (d2 < d2Min) {
          d2Sec = d2Min;
          d2Min = d2;
          bestA = a;
        } else if (d2 < d2Sec) d2Sec = d2;
      }
      const dMin = Math.sqrt(d2Min);
      const dMax = dMin + BLEND_W;
      const d2Max = dMax * dMax;
      let amp = 0;
      let ridgeW = 0;
      if (d2Sec >= d2Max) {
        amp = actAmp[bestA] as number;
        ridgeW = actRidge[bestA] as number;
        if (anyActTerr && (actTerr[bestA] as number) > 0) {
          tCount = pushTerrEntry(rowOff + col, 1, actTerr[bestA] as number, tCount);
        }
      } else {
        let sumW = 0;
        let count = 0;
        for (let a = 0; a < actN; a++) {
          const w = evalVoronoiWeight(actD2[a] as number, d2Max, dMin, a === bestA);
          if (w > 0) {
            provW[count] = w;
            provSi[count] = a;
            sumW += w;
            count++;
          }
        }
        const invSumW = 1 / sumW;
        for (let i = 0; i < count; i++) {
          const w = (provW[i] as number) * invSumW;
          const a = provSi[i] as number;
          amp += w * (actAmp[a] as number);
          ridgeW += w * (actRidge[a] as number);
          if (anyActTerr && (actTerr[a] as number) > 0) {
            tCount = pushTerrEntry(rowOff + col, w, actTerr[a] as number, tCount);
          }
        }
      }
      outAmp[rowOff + col] = amp;
      outRidgeW[rowOff + col] = ridgeW;
      if (ridgeW > 0) anyRidge = true;
      lastAmp = amp;
      lastRidge = ridgeW;
    }
    if (padCol) {
      outAmp[rowOff + G] = lastAmp;
      outRidgeW[rowOff + G] = lastRidge;
    }
  }
  return { anyRidge, tCount };
}

/** Applies province terracing in-place on `baseH` (stride 71 or 72) via batched `dsinBatch`. */
export function applyTerraceBatchV2(
  prov: TileProvinceV2Info,
  baseH: Float64Array,
  oct1Delta: Float64Array | null,
  stride: number,
): void {
  if (!prov.hasTerrace) return;
  if (prov.uniform) {
    const tStep = prov.uniformTerraceStep;
    const coeff = -TERR_STRENGTH * (tStep * INV_TWO_PI);
    if (stride === G) {
      for (let i = 0; i < G2; i++) terrSinIn[i] = (TWO_PI * (baseH[i] as number)) / tStep;
      dsinBatch(terrSinIn5041, terrSinOut5041);
      for (let i = 0; i < G2; i++) {
        const h1 = (baseH[i] as number) + coeff * (terrSinOut[i] as number);
        baseH[i] = oct1Delta !== null ? h1 + (oct1Delta[i] as number) : h1;
      }
      return;
    }
    let k = 0;
    for (let row = 0; row < G; row++) {
      const rowOff = row * stride;
      for (let col = 0; col < G; col++) {
        terrSinIn[k++] = (TWO_PI * (baseH[rowOff + col] as number)) / tStep;
      }
    }
    dsinBatch(terrSinIn5041, terrSinOut5041);
    k = 0;
    for (let row = 0; row < G; row++) {
      const rowOff = row * stride;
      let last = 0;
      for (let col = 0; col < G; col++) {
        const idx = rowOff + col;
        const h1 = (baseH[idx] as number) + coeff * (terrSinOut[k++] as number);
        last = oct1Delta !== null ? h1 + (oct1Delta[idx] as number) : h1;
        baseH[idx] = last;
      }
      baseH[rowOff + G] = last;
    }
    return;
  }

  const tCount = prov.terraceCount;
  for (let i = 0; i < tCount; i++) {
    terrSinIn[i] =
      (TWO_PI * (baseH[terrIdxBuf[i] as number] as number)) / (terrStepBuf[i] as number);
  }
  dsinBatch(terrSinIn.subarray(0, tCount), terrSinOut.subarray(0, tCount));
  let i = 0;
  while (i < tCount) {
    const idx = terrIdxBuf[i] as number;
    const h0 = baseH[idx] as number;
    let td = 0;
    do {
      td +=
        (terrWBuf[i] as number) *
        (-TERR_STRENGTH * ((terrStepBuf[i] as number) * INV_TWO_PI) * (terrSinOut[i] as number));
      i++;
    } while (i < tCount && (terrIdxBuf[i] as number) === idx);
    baseH[idx] = h0 + td;
  }
  if (oct1Delta !== null) {
    if (stride === G) {
      for (let j = 0; j < G2; j++) baseH[j] = (baseH[j] as number) + (oct1Delta[j] as number);
    } else {
      for (let row = 0; row < G; row++) {
        const rowOff = row * stride;
        let last = 0;
        for (let col = 0; col < G; col++) {
          const idx = rowOff + col;
          last = (baseH[idx] as number) + (oct1Delta[idx] as number);
          baseH[idx] = last;
        }
        baseH[rowOff + G] = last;
      }
    }
  } else if (stride > G) {
    for (let row = 0; row < G; row++) {
      const rowOff = row * stride;
      baseH[rowOff + G] = baseH[rowOff + G - 1] as number;
    }
  }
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
  const rate = TALUS_RATE_F;
  const crestRate = CREST_RATE_F;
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

/** Fills the 71-element column/row coordinate & macro-builder axes, returning `false` on non-finite input. */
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
  rowYP: Float64Array,
): boolean {
  const tilesAround0 = ctx.tilesAround0;
  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;

  for (let col = 0; col < G; col++) {
    const offsetM = (col - 3) * step;
    const carry = Math.floor(offsetM / TILE_BASE);
    const rawTs = baseTs0 + carry;
    const ts0c = rawTs >= 0 && rawTs < tilesAround0 ? rawTs : floorMod(rawTs, tilesAround0);
    const sc = offsetM - carry * TILE_BASE;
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

  const builderSkew = ctx.builderSkew;
  const builderBandPhase = ctx.builderBandPhase;
  const builderBandAmp = ctx.builderBandAmp;
  const builderFinite =
    Number.isFinite(builderSkew) &&
    Number.isFinite(builderBandPhase) &&
    Number.isFinite(builderBandAmp);

  let anyPhase = false;
  for (let row = 0; row < G; row++) {
    const u = (baseTuVert + (row - 3)) * step;
    if (!Number.isFinite(u) || Math.abs(u) >= MAX_COORD_U) return false;
    const uNorm = u * invHalfW;
    rowYP[row] = uNorm * 2;
    const absU = Math.abs(uNorm);
    rowRimScale[row] = rimScaleAt(absU);
    rowYL[row] = u * INV_LOCAL_CELL0;
    if (builderFinite && Number.isFinite(uNorm)) {
      const uAbs = absU <= MAX_SAFE_BUILDER_UNORM ? Math.sqrt(uNorm * uNorm + 0.0025) : absU;
      const yB = (uAbs + builderSkew * uNorm) * BUILDER_U_SCALE;
      rowYB[row] = Number.isFinite(yB) ? yB : 0;
      const phase =
        absU <= MAX_SAFE_BUILDER_UNORM ? uAbs * TWO_PI + builderBandPhase : builderBandPhase;
      if (Number.isFinite(phase)) {
        rowPhaseBuf[row] = phase;
        rowBands[row] = 1;
        anyPhase = true;
      } else {
        rowPhaseBuf[row] = 0;
        rowBands[row] = 0;
      }
    } else {
      rowYB[row] = 0;
      rowPhaseBuf[row] = 0;
      rowBands[row] = 0;
    }
  }

  if (anyPhase) {
    dcosBatch(rowPhaseBuf, rowCosBuf);
    for (let row = 0; row < G; row++) {
      if (rowBands[row] !== 0) {
        const b = (rowCosBuf[row] as number) * builderBandAmp;
        rowBands[row] = Number.isFinite(b) ? b : 0;
      }
    }
  }
  return true;
}
