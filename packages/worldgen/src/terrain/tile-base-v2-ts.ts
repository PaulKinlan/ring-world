// Pure-TypeScript reference implementation for terrain v2 (Wave 45-A, #5876):
// 71x71 domain-warped C2 smooth-abs multifractal base + 2-pass 69x69->67x67 thermal talus
// & curvature crest-rounding filter, kept 0-ULP bit-exact with `terrain-v2-kernel.wat`.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import { dsin } from '@arcward/detmath';
import {
  BUILDER_HEIGHT_SCALE_M,
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { evalRimScale } from './layers.ts';
import {
  evalGradOctavePair,
  evalV2OctaveEnvelope,
  SMOOTH_RIDGE_K,
  SMOOTH_RIDGE_K2,
  V2_CREST_RATE,
  V2_GRID_SAMPLES,
  V2_STENCIL_PAD,
  V2_TALUS_RATE,
  V2_TALUS_SLOPE,
  V2_WARP_STRENGTH,
  v2WarpStartH0,
} from './v2.ts';
import {
  BUILDER_GAIN,
  BUILDER_OCTAVE_COUNT,
  clampUnit,
  fade,
  getLatticeGradTables,
  hashLane32,
  hashY32,
  LOCAL_OCTAVE_NORM,
  MAX_PROVINCE_PERIOD_S,
  MAX_PROVINCE_STYLES,
  octaveStartH0,
  validateAndWriteRingTables,
  wrapPos,
} from './wasm/shared.ts';

const G = V2_GRID_SAMPLES; // 71
const G2 = G * G; // 5041
const TALUS_STRIDE = G; // 71 (tightly packed 284B/row)
const TALUS_BUF_LEN = G2; // 5041
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const PROVINCE_BLEND_WIDTH = 0.18;
const INV_BLEND_WIDTH = 1 / PROVINCE_BLEND_WIDTH;
const JITTER_SCALE = 1 / 2048;
const STYLE_SCALE = 1 / 4096;
const MAX_COORD_U = 1e9;

// Ring & coordinate scratch (71-wide).
let cachedCtx: RingContext | null = null;
let cachedStyleCount = 0;
const octH0Builder = new Int32Array(4);
const octH0Fbm = new Int32Array(16);
const octH0Ridged = new Int32Array(16);
const provCdfBuf = new Float64Array(MAX_PROVINCE_STYLES);
const styleAmp = new Float64Array(MAX_PROVINCE_STYLES);
const styleRidge = new Float64Array(MAX_PROVINCE_STYLES);
const styleTerrace = new Float64Array(MAX_PROVINCE_STYLES);

const v2ColTs0 = new Float64Array(G);
const v2ColS = new Float64Array(G);
const colSNorm = new Float64Array(G);
const colXB = new Float64Array(G);
const colXL = new Float64Array(G);
const rowYB = new Float64Array(G);
const rowBands = new Float64Array(G);
const rowRimScale = new Float64Array(G);
const rowYL = new Float64Array(G);
const rowBuilderScratch = { yB: 0, bands: 0 };

const scrX = new Float64Array(G);
const scrTx = new Float64Array(G);
const scrU = new Float64Array(G);
const scrHx0 = new Int32Array(G);
const scrHx1 = new Int32Array(G);
const scrHx0R = new Int32Array(G);
const scrHx1R = new Int32Array(G);
const rowGradsF = new Float64Array(G * 8);
const rowGradsR = new Float64Array(G * 8);

const provSx = new Float64Array(9);
const provSy = new Float64Array(9);
const provD2 = new Float64Array(9);
const provSt = new Int32Array(9);
const provW = new Float64Array(9);
const provSi = new Int32Array(9);

const gridMacroH = new Float64Array(G2);
const bufFbm = new Float64Array(G2);
const bufRidged = new Float64Array(G2);
const bufAmp = new Float64Array(G2);
const bufRidgeW = new Float64Array(G2);
const bufEnv = new Float64Array(G2);
const bufTerraced = new Uint8Array(G2);

const talusA = new Float32Array(TALUS_BUF_LEN);
const talusB = new Float32Array(TALUS_BUF_LEN);
const outBaseH = new Float64Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
const pairScratch: [number, number] = [0, 0];

function pickStyle(cdf: Float64Array, styleCount: number, u: number): number {
  const lim = styleCount - 1;
  for (let i = 0; i < lim; i++) {
    if (u < (cdf[i] as number)) return i;
  }
  return lim;
}

function fillRowGradCache71(
  dst: Float64Array,
  hx0Arr: Int32Array,
  hx1Arr: Int32Array,
  fyI: number,
  y1I: number,
  gx: Float64Array,
  gy: Float64Array,
): void {
  let prevHx0 = 0;
  let prevHx1 = 0;
  let hasPrev = false;
  let g00 = 0;
  let g01 = 0;
  let g10 = 0;
  let g11 = 0;
  let g20 = 0;
  let g21 = 0;
  let g30 = 0;
  let g31 = 0;
  for (let col = 0; col < G; col++) {
    const hx0 = hx0Arr[col] as number;
    const hx1 = hx1Arr[col] as number;
    if (!hasPrev || hx0 !== prevHx0 || hx1 !== prevHx1) {
      const i00 = hashY32(hx0, fyI) >>> 24;
      const i10 = hashY32(hx1, fyI) >>> 24;
      const i01 = hashY32(hx0, y1I) >>> 24;
      const i11 = hashY32(hx1, y1I) >>> 24;
      g00 = gx[i00] as number;
      g01 = gy[i00] as number;
      g10 = gx[i10] as number;
      g11 = gy[i10] as number;
      g20 = gx[i01] as number;
      g21 = gy[i01] as number;
      g30 = gx[i11] as number;
      g31 = gy[i11] as number;
      prevHx0 = hx0;
      prevHx1 = hx1;
      hasPrev = true;
    }
    const off = col << 3;
    dst[off] = g00;
    dst[off + 1] = g01;
    dst[off + 2] = g10;
    dst[off + 3] = g11;
    dst[off + 4] = g20;
    dst[off + 5] = g21;
    dst[off + 6] = g30;
    dst[off + 7] = g31;
  }
}

function accumOctavesV2Ts(
  colX: Float64Array,
  rowY: Float64Array,
  firstPeriodX: number,
  gain: number,
  startOct: number,
  endOct: number,
  clearAcc: boolean,
  includeSmoothRidged: boolean,
  fbmAcc: Float64Array,
  h0Primary: Int32Array,
  gx: Float64Array,
  gy: Float64Array,
): void {
  if (clearAcc) {
    fbmAcc.fill(0);
    if (includeSmoothRidged) bufRidged.fill(0);
  }
  if (startOct >= endOct) return;
  let amp = 1;
  let px = firstPeriodX;
  let scalePow = 1;
  for (let o = 0; o < startOct; o++) {
    amp *= gain;
    px *= 2;
    scalePow *= 2;
  }
  for (let col = 0; col < G; col++) {
    scrX[col] = wrapPos(colX[col] as number, firstPeriodX) * scalePow;
  }

  for (let oct = startOct; oct < endOct; oct++) {
    const h0 = h0Primary[oct] as number;
    const h0R = octH0Ridged[oct] as number;
    for (let col = 0; col < G; col++) {
      const x = scrX[col] as number;
      const fx = Math.floor(x);
      const tx = x - fx;
      let x1 = fx + 1;
      if (x1 === px) x1 = 0;
      const fxI = fx | 0;
      const x1I = x1 | 0;
      scrTx[col] = tx;
      scrU[col] = fade(tx);
      scrHx0[col] = hashLane32(h0, fxI);
      scrHx1[col] = hashLane32(h0, x1I);
      if (includeSmoothRidged) {
        scrHx0R[col] = hashLane32(h0R, fxI);
        scrHx1R[col] = hashLane32(h0R, x1I);
      }
      scrX[col] = x * 2;
    }

    let prevFyI = 0x7fff_ffff;
    let prevY1I = 0x7fff_ffff;
    for (let row = 0; row < G; row++) {
      const y = (rowY[row] as number) * scalePow;
      const fy = Math.floor(y);
      const ty = y - fy;
      const sy = ty - 1;
      const fyI = fy | 0;
      const y1I = (fy + 1) | 0;
      const v = fade(ty);
      if (fyI !== prevFyI || y1I !== prevY1I) {
        prevFyI = fyI;
        prevY1I = y1I;
        fillRowGradCache71(rowGradsF, scrHx0, scrHx1, fyI, y1I, gx, gy);
        if (includeSmoothRidged) fillRowGradCache71(rowGradsR, scrHx0R, scrHx1R, fyI, y1I, gx, gy);
      }

      const rowOff = row * G;
      for (let col = 0; col < G; col++) {
        const gOff = col << 3;
        const tx = scrTx[col] as number;
        const sx = tx - 1;
        const u = scrU[col] as number;
        const d00 = (rowGradsF[gOff] as number) * tx + (rowGradsF[gOff + 1] as number) * ty;
        const d10 = (rowGradsF[gOff + 2] as number) * sx + (rowGradsF[gOff + 3] as number) * ty;
        const d01 = (rowGradsF[gOff + 4] as number) * tx + (rowGradsF[gOff + 5] as number) * sy;
        const d11 = (rowGradsF[gOff + 6] as number) * sx + (rowGradsF[gOff + 7] as number) * sy;
        const a = d00 + u * (d10 - d00);
        const b = d01 + u * (d11 - d01);
        const n = a + v * (b - a);
        const idx = rowOff + col;
        fbmAcc[idx] = (fbmAcc[idx] as number) + amp * n;

        if (includeSmoothRidged) {
          const r00 = (rowGradsR[gOff] as number) * tx + (rowGradsR[gOff + 1] as number) * ty;
          const r10 = (rowGradsR[gOff + 2] as number) * sx + (rowGradsR[gOff + 3] as number) * ty;
          const r01 = (rowGradsR[gOff + 4] as number) * tx + (rowGradsR[gOff + 5] as number) * sy;
          const r11 = (rowGradsR[gOff + 6] as number) * sx + (rowGradsR[gOff + 7] as number) * sy;
          const ra = r00 + u * (r10 - r00);
          const rb = r01 + u * (r11 - r01);
          const rn = ra + v * (rb - ra);
          const r = 1 - (Math.sqrt(rn * rn + SMOOTH_RIDGE_K2) - SMOOTH_RIDGE_K);
          bufRidged[idx] = (bufRidged[idx] as number) + amp * (2 * r * r - 1);
        }
      }
    }

    amp *= gain;
    px *= 2;
    scalePow *= 2;
  }
}

function evalProvinceAtCached(
  col: number,
  yP: number,
  provincePeriodS: number,
  pSeedH0: number,
  styleCount: number,
  prevIx: number,
  prevIy: number,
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

function runTalusPassTs(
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

      const avg4 = Math.fround(
        quarter * Math.fround(Math.fround(n + s) + Math.fround(w + e)),
      );
      const rawCrest = Math.fround(center - avg4);
      const crest = rawCrest > 0 ? rawCrest : 0;

      const talusDelta = Math.fround(rate * fluxSum);
      const crestDelta = Math.fround(crestRate * crest);
      dst[idx] = Math.fround(Math.fround(center - talusDelta) - crestDelta);
    }
  }
}

/**
 * Pure-TS reference for terrain v2 tile base + 2-pass thermal talus + crest rounding.
 * Computes exact 67x67 `Float64Array` output matching `fillTileBaseHeightsV2Wasm` bit-for-bit.
 */
export function fillTileBaseHeightsV2Ts(
  ctx: RingContext,
  baseTs0: number,
  baseTuVert: number,
  step: number,
  octaveEnd: number,
): Float64Array | null {
  if (
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    !Number.isFinite(baseTs0) ||
    !Number.isFinite(baseTuVert) ||
    !Number.isFinite(step) ||
    step <= 0
  ) {
    return null;
  }
  if (cachedCtx !== ctx) {
    cachedCtx = null;
    cachedStyleCount = validateAndWriteRingTables(
      ctx,
      octH0Builder,
      octH0Fbm,
      octH0Ridged,
      provCdfBuf,
      styleAmp,
      styleRidge,
      styleTerrace,
    );
    if (cachedStyleCount === 0) return null;
    cachedCtx = ctx;
  }

  const tilesAround0 = ctx.tilesAround0;
  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;
  if (
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0 ||
    !Number.isInteger(localPeriodS) ||
    localPeriodS <= 0 ||
    !Number.isInteger(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0 ||
    ctx.provincePeriodS > MAX_PROVINCE_PERIOD_S
  ) {
    return null;
  }

  for (let col = 0; col < G; col++) {
    const offsetM = (col - 3) * step;
    const carry = Math.floor(offsetM / TILE_BASE_M);
    const rawTs = baseTs0 + carry;
    const ts0c = rawTs >= 0 && rawTs < tilesAround0 ? rawTs : floorMod(rawTs, tilesAround0);
    const sc = offsetM - carry * TILE_BASE_M;
    v2ColTs0[col] = ts0c;
    v2ColS[col] = sc;
    const tilePosS = ts0c + sc * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (!Number.isFinite(sNorm)) return null;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[col] = sNorm;
    colXB[col] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[col] = xL;
  }

  for (let row = 0; row < G; row++) {
    const u = (baseTuVert + (row - 3)) * step;
    if (!Number.isFinite(u) || Math.abs(u) >= MAX_COORD_U) return null;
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

  const { gx, gy } = getLatticeGradTables();

  // 1. Builder macro + rim across 71x71 stencil.
  accumOctavesV2Ts(
    colXB,
    rowYB,
    builderPeriodS,
    BUILDER_GAIN,
    0,
    BUILDER_OCTAVE_COUNT,
    true,
    false,
    gridMacroH,
    octH0Builder,
    gx,
    gy,
  );
  const builderSeaOffset = ctx.builderSeaOffset;
  let idx = 0;
  for (let row = 0; row < G; row++) {
    const bands = rowBands[row] as number;
    const rimScale = rowRimScale[row] as number;
    for (let col = 0; col < G; col++) {
      const builderRaw = clampUnit((gridMacroH[idx] as number) / 1.75) + bands;
      let macroH = (builderRaw - builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
      if (rimScale !== 0) {
        macroH += rimScale * (2600 + 600 * clampUnit(builderRaw));
      }
      gridMacroH[idx] = macroH;
      idx++;
    }
  }

  if (octaveEnd > 0) {
    // 2. Province blend across 71x71 stencil.
    const provincePeriodS = ctx.provincePeriodS;
    const pSeedH0 = ((ctx.provinceSeed | 0) + 374761401) | 0;
    const styleCount = cachedStyleCount;
    let prevIx = -0x8000_0000;
    let prevIy = -0x8000_0000;
    let anyRidge = false;
    let anyTerrace = false;
    idx = 0;
    for (let row = 0; row < G; row++) {
      const yP = rowYL[row] as number;
      // Note: province coordinate Y uses uNorm * provinceUCells; match runtime convention:
      const uNorm = (baseTuVert + (row - 3)) * step * invHalfW;
      const yProv = uNorm * 2 * (provincePeriodS > 0 ? 1 : 0);
      void yP;
      for (let col = 0; col < G; col++) {
        const res = evalProvinceAtCached(
          col,
          yProv,
          provincePeriodS,
          pSeedH0,
          styleCount,
          prevIx,
          prevIy,
        );
        prevIx = res.ix;
        prevIy = res.iy;
        const count = res.count;
        const invSumW = res.invSumW;
        let amp = 0;
        let ridgeW = 0;
        let cellTerrace = 0;
        for (let i = 0; i < count; i++) {
          const w = (provW[i] as number) * invSumW;
          const stIdx = provSi[i] as number;
          amp += w * (styleAmp[stIdx] as number);
          ridgeW += w * (styleRidge[stIdx] as number);
          if ((styleTerrace[stIdx] as number) > 0) cellTerrace = 1;
        }
        bufAmp[idx] = amp;
        bufRidgeW[idx] = ridgeW;
        bufTerraced[idx] = cellTerrace;
        if (ridgeW > 0) anyRidge = true;
        if (cellTerrace !== 0) anyTerrace = true;
        idx++;
      }
    }

    // 3. Domain warp fields (1 separable octave per axis in bufFbm/bufRidged).
    const { hx: warpHx, hy: warpHy } = v2WarpStartH0(ctx);
    octH0Fbm[14] = warpHx;
    octH0Fbm[15] = warpHy;
    accumOctavesV2Ts(
      colXL,
      rowYL,
      localPeriodS,
      LOCAL_GAIN,
      0,
      1,
      true,
      false,
      bufFbm,
      octH0Fbm.subarray(14, 15),
      gx,
      gy,
    );
    accumOctavesV2Ts(
      colXL,
      rowYL,
      localPeriodS,
      LOCAL_GAIN,
      0,
      1,
      false,
      false,
      bufRidged,
      octH0Fbm.subarray(15, 16),
      gx,
      gy,
    );

    idx = 0;
    for (let row = 0; row < G; row++) {
      const yL = rowYL[row] as number;
      for (let col = 0; col < G; col++) {
        const xL = colXL[col] as number;
        bufFbm[idx] = wrapPos(xL + V2_WARP_STRENGTH * (bufFbm[idx] as number), localPeriodS);
        bufRidged[idx] = yL + V2_WARP_STRENGTH * (bufRidged[idx] as number);
        idx++;
      }
    }

    // 4. Warped octave 0 (+ envelope + optional province terracing).
    const h0F0 = octH0Fbm[0] as number;
    const h0R0 = octH0Ridged[0] as number;
    const yProvStart = baseTuVert - 3;
    void yProvStart;
    prevIx = -0x8000_0000;
    prevIy = -0x8000_0000;
    idx = 0;
    for (let row = 0; row < G; row++) {
      const uNorm = (baseTuVert + (row - 3)) * step * invHalfW;
      const yProv = uNorm * 2;
      for (let col = 0; col < G; col++) {
        const wxL = bufFbm[idx] as number;
        const wyL = bufRidged[idx] as number;
        evalGradOctavePair(h0F0, h0R0, wxL, wyL, localPeriodS, gx, gy, pairScratch);
        const nF0 = pairScratch[0];
        const rn0 = pairScratch[1];
        const r0 = 1 - (Math.sqrt(rn0 * rn0 + SMOOTH_RIDGE_K2) - SMOOTH_RIDGE_K);
        const nSr0 = 2 * r0 * r0 - 1;
        const ridgeW = bufRidgeW[idx] as number;
        const amp = bufAmp[idx] as number;
        const mix0 = (1 - ridgeW) * nF0 + ridgeW * nSr0;
        bufEnv[idx] = evalV2OctaveEnvelope(mix0);
        let h0 = (gridMacroH[idx] as number) + amp * (mix0 / LOCAL_OCTAVE_NORM);

        if (anyTerrace && bufTerraced[idx] !== 0) {
          const res = evalProvinceAtCached(
            col,
            yProv,
            provincePeriodS,
            pSeedH0,
            styleCount,
            prevIx,
            prevIy,
          );
          prevIx = res.ix;
          prevIy = res.iy;
          let terraceDelta = 0;
          for (let i = 0; i < res.count; i++) {
            const stepM = styleTerrace[provSi[i] as number] as number;
            if (stepM > 0) {
              const w = (provW[i] as number) * res.invSumW;
              terraceDelta +=
                w * (-TERRACE_STRENGTH * (stepM * INV_TWO_PI) * dsin((TWO_PI * h0) / stepM));
            }
          }
          h0 += terraceDelta;
        }
        gridMacroH[idx] = h0;
        idx++;
      }
    }

    // 5. Warped octave 1 weighted by octave-0 multifractal envelope.
    if (octaveEnd > 1) {
      const h0F1 = octH0Fbm[1] as number;
      const h0R1 = octH0Ridged[1] as number;
      const p2 = localPeriodS * 2;
      for (let i = 0; i < G2; i++) {
        const wx2 = wrapPos((bufFbm[i] as number) * 2, p2);
        const wy2 = (bufRidged[i] as number) * 2;
        evalGradOctavePair(h0F1, h0R1, wx2, wy2, p2, gx, gy, pairScratch);
        const nF1 = pairScratch[0];
        const rn1 = pairScratch[1];
        const r1 = 1 - (Math.sqrt(rn1 * rn1 + SMOOTH_RIDGE_K2) - SMOOTH_RIDGE_K);
        const nSr1 = 2 * r1 * r1 - 1;
        const ridgeW = bufRidgeW[i] as number;
        const mix1 = (1 - ridgeW) * nF1 + ridgeW * nSr1;
        gridMacroH[i] =
          (gridMacroH[i] as number) +
          (bufAmp[i] as number) *
            (bufEnv[i] as number) *
            ((LOCAL_GAIN * mix1) / LOCAL_OCTAVE_NORM);
      }
    }

    // 6. Separable fine octaves [2, octaveEnd) weighted by octave-0 envelope.
    if (octaveEnd > 2) {
      accumOctavesV2Ts(
        colXL,
        rowYL,
        localPeriodS,
        LOCAL_GAIN,
        2,
        octaveEnd,
        true,
        anyRidge,
        bufFbm,
        octH0Fbm,
        gx,
        gy,
      );
      for (let i = 0; i < G2; i++) {
        const amp = bufAmp[i] as number;
        const ridgeW = bufRidgeW[i] as number;
        const env = bufEnv[i] as number;
        const fbmV = clampUnit((bufFbm[i] as number) / LOCAL_OCTAVE_NORM);
        const srV = ridgeW > 0 ? clampUnit((bufRidged[i] as number) / LOCAL_OCTAVE_NORM) : 0;
        gridMacroH[i] =
          (gridMacroH[i] as number) + amp * env * ((1 - ridgeW) * fbmV + ridgeW * srV);
      }
    }
  }

  // 7. Transfer 71x71 to f32 buffer and run 2 thermal talus + crest rounding passes:
  //    71x71 -> 69x69 (pass 1) -> 67x67 (pass 2) for exact 0.0 mismatch across all borders.
  for (let i = 0; i < G2; i++) {
    talusA[i] = Math.fround(gridMacroH[i] as number);
  }
  const threshold = V2_TALUS_SLOPE * step;
  runTalusPassTs(talusA, talusB, 1, G - 2, threshold);
  runTalusPassTs(talusB, talusA, V2_STENCIL_PAD, G - 1 - V2_STENCIL_PAD, threshold);

  // 8. Extract final 67x67 output (f64 promoted identically to f32).
  let outIdx = 0;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const srcOff = (row + V2_STENCIL_PAD) * TALUS_STRIDE + V2_STENCIL_PAD;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      outBaseH[outIdx++] = talusA[srcOff + col] as number;
    }
  }
  return outBaseH;
}
