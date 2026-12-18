// Ring-wide jittered-grid province partition queries (`sampleProvinceInto`, `sampleProvinceBatch`, `provinceBlendAt`).
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { hash2 } from '@arcward/rng';
import {
  createProvinceBlend,
  isPlainRecord,
  PROVINCE_BLEND_WIDTH,
  PROVINCE_U_CELLS,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
} from './ring-context-types.ts';
import { sampleProvinceBatchWasm, sampleProvinceWasm } from './wasm/runtime.ts';

const MAX_PROVINCE_YP = 1e9;
const MAX_PROVINCE_PERIOD_S = 0x7fffffff;
const JITTER_SCALE = 0.5 / 1024; // 2^-11, exact
const STYLE_SCALE = 1 / 4096; // 2^-12, exact

/** Pick a province style index in `ctx.provinceStyles` from a 12-bit uniform draw in [0, 1). */
function pickStyleIndex(cdf: Float64Array, u: number): number {
  const n = cdf.length;
  for (let i = 0; i < n - 1; i++) {
    if (u < (cdf[i] as number)) return i;
  }
  return n - 1;
}

// Module-level scratch for the 9 cells during province evaluation.
// Pure transient workspace overwritten completely on every call; never leaks state.
const cellDistSq = new Float64Array(9);
const cellHash = new Uint32Array(9);
const cellWrapS = new Int32Array(9);
const cellIdxU = new Int32Array(9);

function resetProvinceBlend(out: ProvinceBlend): void {
  out.dominantIndex = 0;
  out.cellS = 0;
  out.cellU = 0;
  out.heightAmplitudeM = 0;
  out.ridgeWeight = 0;
  out.count = 0;
  out.weights.fill(0);
  out.styleIndices.fill(0);
}

/**
 * Evaluate the ring-wide jittered-grid province partition at `(sNorm, uNorm)` into `out`
 * without allocating. `sNorm` wraps in `[0, 1)`; `uNorm` is in `[-1, 1]` (0 on centre line).
 */
export function sampleProvinceInto(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
  out: ProvinceBlend,
): void {
  if (
    !isPlainRecord(out) ||
    !(out.weights instanceof Float64Array) ||
    out.weights.length < 9 ||
    !(out.styleIndices instanceof Int32Array) ||
    out.styleIndices.length < 9
  ) {
    return;
  }
  if (!isPlainRecord(ctx)) {
    resetProvinceBlend(out);
    return;
  }
  const rawPeriodS = ctx.provincePeriodS;
  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  if (
    !Number.isFinite(rawPeriodS) ||
    rawPeriodS < 1 ||
    !Array.isArray(styles) ||
    styles.length === 0 ||
    !(cdf instanceof Float64Array) ||
    cdf.length === 0
  ) {
    resetProvinceBlend(out);
    return;
  }

  if (sampleProvinceWasm(ctx.provinceSeed, rawPeriodS, cdf, styles, sNorm, uNorm, out)) {
    return;
  }

  const periodS = Math.min(MAX_PROVINCE_PERIOD_S, Math.floor(rawPeriodS));
  const safeSNorm = Number.isFinite(sNorm) ? sNorm : 0;
  const safeUNorm = Number.isFinite(uNorm) ? uNorm : 0;
  const sWrap = safeSNorm >= 0 && safeSNorm < 1 ? safeSNorm : floorMod(safeSNorm, 1);
  let xP = sWrap * periodS;
  if (!(xP >= 0 && xP < periodS)) xP = 0;
  const rawYP = safeUNorm * (PROVINCE_U_CELLS * 0.5);
  const yP =
    rawYP >= -MAX_PROVINCE_YP && rawYP <= MAX_PROVINCE_YP
      ? rawYP
      : rawYP > MAX_PROVINCE_YP
        ? MAX_PROVINCE_YP
        : rawYP < -MAX_PROVINCE_YP
          ? -MAX_PROVINCE_YP
          : 0;
  const ix = Math.floor(xP);
  const iy = Math.floor(yP);

  const pSeed = ctx.provinceSeed;

  let d2Min = Number.POSITIVE_INFINITY;
  let bestK = 0;
  let k = 0;

  for (let dy = -1; dy <= 1; dy++) {
    const cy = iy + dy;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      let wx = cx;
      if (wx < 0) wx += periodS;
      else if (wx >= periodS) wx -= periodS;

      const h = hash2(pSeed, wx, cy);
      const sx = cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
      const sy = cy + 0.25 + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
      const ddx = xP - sx;
      const ddy = yP - sy;
      const d2 = ddx * ddx + ddy * ddy;

      cellDistSq[k] = d2;
      cellHash[k] = h;
      cellWrapS[k] = wx;
      cellIdxU[k] = cy;
      if (d2 < d2Min) {
        d2Min = d2;
        bestK = k;
      }
      k++;
    }
  }

  const dMin = Math.sqrt(d2Min);
  const dMax = dMin + PROVINCE_BLEND_WIDTH;
  const d2Max = dMax * dMax;

  const weights = out.weights;
  const styleIndices = out.styleIndices;
  const invBlend = 1 / PROVINCE_BLEND_WIDTH;
  const maxStyleIdx = styles.length - 1;
  let sumW = 0;
  let count = 0;
  let dominantIndex = 0;

  for (let i = 0; i < 9; i++) {
    const d2 = cellDistSq[i] as number;
    if (d2 >= d2Max) continue;
    const d = i === bestK ? dMin : Math.sqrt(d2);
    const diff = d - dMin;
    if (diff < PROVINCE_BLEND_WIDTH) {
      const t = 1 - diff * invBlend;
      const w = t * t * (3 - 2 * t);
      const stIdx = Math.min(
        maxStyleIdx,
        pickStyleIndex(cdf, ((cellHash[i] as number) >>> 20) * STYLE_SCALE),
      );
      if (i === bestK) dominantIndex = stIdx;
      weights[count] = w;
      styleIndices[count] = stIdx;
      sumW += w;
      count++;
    }
  }

  if (!(sumW > 0) || !Number.isFinite(sumW) || count === 0) {
    resetProvinceBlend(out);
    return;
  }

  const invSumW = 1 / sumW;
  let amp = 0;
  let ridge = 0;
  for (let i = 0; i < count; i++) {
    const nw = (weights[i] as number) * invSumW;
    weights[i] = nw;
    const entry = styles[styleIndices[i] as number] as ProvinceStyleEntry;
    amp += nw * entry.heightAmplitudeM;
    ridge += nw * entry.ridgeWeight;
  }

  out.dominantIndex = dominantIndex;
  out.cellS = cellWrapS[bestK] as number;
  out.cellU = cellIdxU[bestK] as number;
  out.heightAmplitudeM = amp;
  out.ridgeWeight = ridge;
  out.count = count;
}

const batchScratchBlend = createProvinceBlend();

/**
 * Evaluate a batch of `(sNorms[i], uNorms[i])` province partition queries into preallocated
 * output arrays, using the WASM kernel when available and falling back transparently to TS.
 */
export function sampleProvinceBatch(
  ctx: RingContext,
  sNorms: Float64Array,
  uNorms: Float64Array,
  count: number,
  outDominant: Int32Array,
  outCellS: Int32Array,
  outCellU: Int32Array,
  outAmp: Float64Array,
  outRidge: Float64Array,
): void {
  if (!Number.isFinite(count) || count <= 0) return;
  if (
    !(sNorms instanceof Float64Array) ||
    !(uNorms instanceof Float64Array) ||
    !(outDominant instanceof Int32Array) ||
    !(outCellS instanceof Int32Array) ||
    !(outCellU instanceof Int32Array) ||
    !(outAmp instanceof Float64Array) ||
    !(outRidge instanceof Float64Array)
  ) {
    return;
  }
  const n = Math.min(
    Math.floor(count),
    sNorms.length,
    uNorms.length,
    outDominant.length,
    outCellS.length,
    outCellU.length,
    outAmp.length,
    outRidge.length,
  );
  if (n <= 0) return;
  if (
    isPlainRecord(ctx) &&
    Number.isFinite(ctx.provincePeriodS) &&
    ctx.provincePeriodS >= 1 &&
    Array.isArray(ctx.provinceStyles) &&
    ctx.provinceStyles.length > 0 &&
    ctx.provinceCdf instanceof Float64Array &&
    ctx.provinceCdf.length > 0 &&
    sampleProvinceBatchWasm(
      ctx.provinceSeed,
      ctx.provincePeriodS,
      ctx.provinceCdf,
      ctx.provinceStyles,
      sNorms,
      uNorms,
      n,
      outDominant,
      outCellS,
      outCellU,
      outAmp,
      outRidge,
    )
  ) {
    return;
  }
  for (let i = 0; i < n; i++) {
    sampleProvinceInto(ctx, sNorms[i] as number, uNorms[i] as number, batchScratchBlend);
    outDominant[i] = batchScratchBlend.dominantIndex;
    outCellS[i] = batchScratchBlend.cellS;
    outCellU[i] = batchScratchBlend.cellU;
    outAmp[i] = batchScratchBlend.heightAmplitudeM;
    outRidge[i] = batchScratchBlend.ridgeWeight;
  }
}

/** Convenience wrapper returning a freshly allocated ProvinceBlend at `(ts0, s, u)`. */
export function provinceBlendAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
): ProvinceBlend {
  const out = createProvinceBlend();
  if (
    !isPlainRecord(ctx) ||
    !Number.isFinite(ctx.tilesAround0) ||
    !(ctx.tilesAround0 > 0) ||
    !Number.isFinite(ctx.invTilesAround0) ||
    !(ctx.invTilesAround0 > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0)
  ) {
    return out;
  }
  let nTs0 = Number.isFinite(ts0) ? ts0 : 0;
  let nS = Number.isFinite(s) ? s : 0;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS / TILE_BASE_M);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0 || !Number.isFinite(nS)) {
      nS = 0;
    }
    if (nTs0 < 0 || nTs0 >= ctx.tilesAround0) {
      nTs0 = floorMod(nTs0, ctx.tilesAround0);
    }
    if (carry < 0 || carry >= ctx.tilesAround0) {
      carry = floorMod(carry, ctx.tilesAround0);
    }
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= ctx.tilesAround0) {
    nTs0 = floorMod(nTs0, ctx.tilesAround0);
  }
  let sNorm = (nTs0 + nS * (1 / TILE_BASE_M)) * ctx.invTilesAround0;
  if (!(sNorm >= 0 && sNorm < 1)) sNorm = 0;
  const uNorm = Number.isFinite(u) ? u * ctx.invHalfWidthM : 0;
  sampleProvinceInto(ctx, sNorm, uNorm, out);
  return out;
}
