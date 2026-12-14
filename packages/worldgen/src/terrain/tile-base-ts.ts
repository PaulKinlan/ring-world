// Pure-TypeScript separable, row-coherent tile & scalar local-noise evaluators for
// @arcward/worldgen terrain generation and fallback parity (Design 64 / 70, Refs #5376).
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES } from '@arcward/core';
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
  BUILDER_GAIN,
  BUILDER_OCTAVE_COUNT,
  clampUnit,
  fade,
  getLatticeGradTables,
  hashLane32,
  hashSeed32,
  hashY32,
  LOCAL_OCTAVE_NORM,
  MAX_PROVINCE_STYLES,
  validateAndWriteRingTables,
  wrapPos,
} from './wasm/shared.ts';

const BUILDER_NORM = 1.75;
const MAX_COORD_U = 1e9;
const GRID_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const RIM_BASE_HEIGHT_M = 2600;
const RIM_MOD_HEIGHT_M = 600;
const JITTER_SCALE = 1 / 2048;
const STYLE_SCALE = 1 / 4096;
const PROVINCE_BLEND_WIDTH = 0.18;
const INV_BLEND_WIDTH = 1 / PROVINCE_BLEND_WIDTH;

function pickStyle(cdf: Float64Array, styleCount: number, u: number): number {
  const lim = styleCount - 1;
  for (let i = 0; i < lim; i++) {
    if (u < (cdf[i] as number)) return i;
  }
  return lim;
}

function fillRowGradCache(
  rowGrads: Float64Array,
  scrHx0: Int32Array,
  scrHx1: Int32Array,
  fyI: number,
  y1I: number,
  gx: Float64Array,
  gy: Float64Array,
): void {
  let prevHx0 = (scrHx0[0] as number) ^ -1;
  let prevHx1 = 0;
  let gx00 = 0;
  let gy00 = 0;
  let gx10 = 0;
  let gy10 = 0;
  let gx01 = 0;
  let gy01 = 0;
  let gx11 = 0;
  let gy11 = 0;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const hx0 = scrHx0[col] as number;
    const hx1 = scrHx1[col] as number;
    if (hx0 !== prevHx0 || hx1 !== prevHx1) {
      prevHx0 = hx0;
      prevHx1 = hx1;
      const i00 = hashY32(hx0, fyI) >>> 24;
      const i10 = hashY32(hx1, fyI) >>> 24;
      const i01 = hashY32(hx0, y1I) >>> 24;
      const i11 = hashY32(hx1, y1I) >>> 24;
      gx00 = gx[i00] as number;
      gy00 = gy[i00] as number;
      gx10 = gx[i10] as number;
      gy10 = gy[i10] as number;
      gx01 = gx[i01] as number;
      gy01 = gy[i01] as number;
      gx11 = gx[i11] as number;
      gy11 = gy[i11] as number;
    }
    const gOff = col << 3;
    rowGrads[gOff] = gx00;
    rowGrads[gOff + 1] = gy00;
    rowGrads[gOff + 2] = gx10;
    rowGrads[gOff + 3] = gy10;
    rowGrads[gOff + 4] = gx01;
    rowGrads[gOff + 5] = gy01;
    rowGrads[gOff + 6] = gx11;
    rowGrads[gOff + 7] = gy11;
  }
}

const octH0Builder = new Int32Array(BUILDER_OCTAVE_COUNT);
const octH0Fbm = new Int32Array(TERRAIN_OCTAVES);
const octH0Ridged = new Int32Array(TERRAIN_OCTAVES);
const styleAmp = new Float64Array(MAX_PROVINCE_STYLES);
const styleRidge = new Float64Array(MAX_PROVINCE_STYLES);
const styleTerrace = new Float64Array(MAX_PROVINCE_STYLES);
const provCdfBuf = new Float64Array(MAX_PROVINCE_STYLES);
const colSNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const colXB = new Float64Array(TILE_HEIGHT_SAMPLES);
const colXL = new Float64Array(TILE_HEIGHT_SAMPLES);
const rowUNorm = new Float64Array(TILE_HEIGHT_SAMPLES);
const rowYB = new Float64Array(TILE_HEIGHT_SAMPLES);
const rowBands = new Float64Array(TILE_HEIGHT_SAMPLES);
const rowRimScale = new Float64Array(TILE_HEIGHT_SAMPLES);
const rowYL = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrX = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrTx = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrSx = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrU = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrHx0 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrHx1 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrHx0R = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrHx1R = new Int32Array(TILE_HEIGHT_SAMPLES);
const rowGradsF = new Float64Array(TILE_HEIGHT_SAMPLES * 8);
const rowGradsR = new Float64Array(TILE_HEIGHT_SAMPLES * 8);
const provSx = new Float64Array(9);
const provSy = new Float64Array(9);
const provSt = new Int32Array(9);
const provD2 = new Float64Array(9);
const provW = new Float64Array(9);
const provSi = new Int32Array(9);
const outBaseH = new Float64Array(GRID_COUNT);
const bufFbm = new Float64Array(GRID_COUNT);
const bufRidged = new Float64Array(GRID_COUNT);
const bufAmp = new Float64Array(GRID_COUNT);
const bufRidgeW = new Float64Array(GRID_COUNT);
const bufTerraced = new Uint8Array(GRID_COUNT);
const rowBuilderScratch = { yB: 0, bands: 0 };

let cachedCtxRef: WeakRef<RingContext> | null = null;
let cachedStyleCount = 0;

function accumOctavesTs(
  colX: Float64Array,
  rowY: Float64Array,
  firstPeriodX: number,
  gain: number,
  startOct: number,
  endOct: number,
  clearAcc: boolean,
  includeRidged: boolean,
  fbmAcc: Float64Array,
  h0Primary: Int32Array,
  gx: Float64Array,
  gy: Float64Array,
): void {
  if (startOct >= endOct) return;
  let amp = 1;
  let px = firstPeriodX;
  let scalePow = 1;
  for (let o = 0; o < startOct; o++) {
    amp *= gain;
    px *= 2;
    scalePow *= 2;
  }
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    scrX[col] = wrapPos(colX[col] as number, firstPeriodX) * scalePow;
  }

  for (let oct = startOct; oct < endOct; oct++) {
    const isFirstWrite = clearAcc && oct === startOct;
    const h0 = h0Primary[oct] as number;
    const h0R = octH0Ridged[oct] as number;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const x = scrX[col] as number;
      const fx = Math.floor(x);
      const tx = x - fx;
      let x1 = fx + 1;
      if (x1 === px) x1 = 0;
      const fxI = fx | 0;
      const x1I = x1 | 0;
      scrTx[col] = tx;
      scrSx[col] = tx - 1;
      scrU[col] = fade(tx);
      scrHx0[col] = hashLane32(h0, fxI);
      scrHx1[col] = hashLane32(h0, x1I);
      if (includeRidged) {
        scrHx0R[col] = hashLane32(h0R, fxI);
        scrHx1R[col] = hashLane32(h0R, x1I);
      }
      scrX[col] = x * 2;
    }

    let prevFyI = 0x7fff_ffff;
    let prevY1I = 0x7fff_ffff;
    for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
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
        fillRowGradCache(rowGradsF, scrHx0, scrHx1, fyI, y1I, gx, gy);
        if (includeRidged) fillRowGradCache(rowGradsR, scrHx0R, scrHx1R, fyI, y1I, gx, gy);
      }

      const rowOff = row * TILE_HEIGHT_SAMPLES;
      for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
        const gOff = col << 3;
        const tx = scrTx[col] as number;
        const sx = scrSx[col] as number;
        const u = scrU[col] as number;
        const d00 = (rowGradsF[gOff] as number) * tx + (rowGradsF[gOff + 1] as number) * ty;
        const d10 = (rowGradsF[gOff + 2] as number) * sx + (rowGradsF[gOff + 3] as number) * ty;
        const d01 = (rowGradsF[gOff + 4] as number) * tx + (rowGradsF[gOff + 5] as number) * sy;
        const d11 = (rowGradsF[gOff + 6] as number) * sx + (rowGradsF[gOff + 7] as number) * sy;
        const a = d00 + u * (d10 - d00);
        const b = d01 + u * (d11 - d01);
        const n = a + v * (b - a);
        const idx = rowOff + col;
        fbmAcc[idx] = (isFirstWrite ? 0 : (fbmAcc[idx] as number)) + amp * n;

        if (includeRidged) {
          const r00 = (rowGradsR[gOff] as number) * tx + (rowGradsR[gOff + 1] as number) * ty;
          const r10 = (rowGradsR[gOff + 2] as number) * sx + (rowGradsR[gOff + 3] as number) * ty;
          const r01 = (rowGradsR[gOff + 4] as number) * tx + (rowGradsR[gOff + 5] as number) * sy;
          const r11 = (rowGradsR[gOff + 6] as number) * sx + (rowGradsR[gOff + 7] as number) * sy;
          const ra = r00 + u * (r10 - r00);
          const rb = r01 + u * (r11 - r01);
          const rn = ra + v * (rb - ra);
          const r = 1 - Math.abs(rn);
          bufRidged[idx] = (isFirstWrite ? 0 : (bufRidged[idx] as number)) + amp * (2 * r * r - 1);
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

function combineAtTs(idx: number): number {
  const amp = bufAmp[idx] as number;
  const ridgeW = bufRidgeW[idx] as number;
  const fbmV = clampUnit((bufFbm[idx] as number) / LOCAL_OCTAVE_NORM);
  const ridgedV = ridgeW > 0 ? clampUnit((bufRidged[idx] as number) / LOCAL_OCTAVE_NORM) : 0;
  return (outBaseH[idx] as number) + amp * ((1 - ridgeW) * fbmV + ridgeW * ridgedV);
}

/**
 * Pure-TypeScript separable tile base-height evaluator for 67x67 vertices, bit-exact (0-ULP)
 * with `evalBaseHeightNormalisedTs` and `fillTileBaseHeightsWasm`.
 */
export function fillTileBaseHeightsTs(
  ctx: RingContext,
  colTs0: Float64Array,
  colS: Float64Array,
  baseTuVert: number,
  step: number,
  octaveEnd: number,
): Float64Array | null {
  if (
    !(colTs0 instanceof Float64Array) ||
    !(colS instanceof Float64Array) ||
    colTs0.length < TILE_HEIGHT_SAMPLES ||
    colS.length < TILE_HEIGHT_SAMPLES ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    !Number.isFinite(baseTuVert) ||
    !Number.isFinite(step) ||
    step <= 0
  ) {
    return null;
  }
  if (cachedCtxRef?.deref() !== ctx) {
    cachedCtxRef = null;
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
    cachedCtxRef = new WeakRef(ctx);
  }

  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const cTs = colTs0[col] as number;
    const cS = colS[col] as number;
    if (!Number.isFinite(cTs) || cTs < 0 || !Number.isFinite(cS) || cS < 0) return null;
    const tilePosS = cTs + cS * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (!Number.isFinite(sNorm)) return null;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[col] = sNorm;
    colXB[col] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[col] = xL;
  }
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const u = (baseTuVert + (row - 1)) * step;
    if (!Number.isFinite(u) || Math.abs(u) >= MAX_COORD_U) return null;
    const uNorm = u * invHalfW;
    rowUNorm[row] = uNorm;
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
  accumOctavesTs(
    colXB,
    rowYB,
    builderPeriodS,
    BUILDER_GAIN,
    0,
    BUILDER_OCTAVE_COUNT,
    true,
    false,
    outBaseH,
    octH0Builder,
    gx,
    gy,
  );
  const builderSeaOffset = ctx.builderSeaOffset;
  let idx = 0;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const bands = rowBands[row] as number;
    const rimScale = rowRimScale[row] as number;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const builderRaw = clampUnit((outBaseH[idx] as number) / BUILDER_NORM) + bands;
      let macroH = (builderRaw - builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
      if (rimScale !== 0) {
        macroH += rimScale * (RIM_BASE_HEIGHT_M + RIM_MOD_HEIGHT_M * clampUnit(builderRaw));
      }
      outBaseH[idx] = macroH;
      idx++;
    }
  }
  if (octaveEnd <= 0) return outBaseH;

  const provincePeriodS = ctx.provincePeriodS;
  const pSeedH0 = hashSeed32(ctx.provinceSeed | 0);
  const styleCount = cachedStyleCount;
  let prevIx = -2147483648;
  let prevIy = -2147483648;
  let anyRidge = false;
  let anyTerrace = false;
  idx = 0;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const yP = (rowUNorm[row] as number) * 2;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const res = evalProvinceAtCached(
        col,
        yP,
        provincePeriodS,
        pSeedH0,
        styleCount,
        prevIx,
        prevIy,
      );
      prevIx = res.ix;
      prevIy = res.iy;
      let amp = 0;
      let ridgeW = 0;
      let cellTerrace = 0;
      for (let i = 0; i < res.count; i++) {
        const w = (provW[i] as number) * res.invSumW;
        const st = provSi[i] as number;
        amp += w * (styleAmp[st] as number);
        ridgeW += w * (styleRidge[st] as number);
        if ((styleTerrace[st] as number) > 0) cellTerrace = 1;
      }
      bufAmp[idx] = amp;
      bufRidgeW[idx] = ridgeW;
      bufTerraced[idx] = cellTerrace;
      if (ridgeW > 0) anyRidge = true;
      if (cellTerrace !== 0) anyTerrace = true;
      idx++;
    }
  }

  if (!anyTerrace) {
    accumOctavesTs(
      colXL,
      rowYL,
      localPeriodS,
      LOCAL_GAIN,
      0,
      octaveEnd,
      true,
      anyRidge,
      bufFbm,
      octH0Fbm,
      gx,
      gy,
    );
    for (let i = 0; i < GRID_COUNT; i++) outBaseH[i] = combineAtTs(i);
    return outBaseH;
  }

  accumOctavesTs(
    colXL,
    rowYL,
    localPeriodS,
    LOCAL_GAIN,
    0,
    1,
    true,
    anyRidge,
    bufFbm,
    octH0Fbm,
    gx,
    gy,
  );
  prevIx = -2147483648;
  prevIy = -2147483648;
  idx = 0;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const yP = (rowUNorm[row] as number) * 2;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      if (bufTerraced[idx] !== 0) {
        const baseH = combineAtTs(idx);
        const res = evalProvinceAtCached(
          col,
          yP,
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
              w * (-TERRACE_STRENGTH * (stepM * INV_TWO_PI) * dsin((TWO_PI * baseH) / stepM));
          }
        }
        outBaseH[idx] = baseH + terraceDelta;
        bufFbm[idx] = 0;
        if (anyRidge) bufRidged[idx] = 0;
      }
      idx++;
    }
  }
  if (octaveEnd > 1) {
    accumOctavesTs(
      colXL,
      rowYL,
      localPeriodS,
      LOCAL_GAIN,
      1,
      octaveEnd,
      false,
      anyRidge,
      bufFbm,
      octH0Fbm,
      gx,
      gy,
    );
  }
  for (let i = 0; i < GRID_COUNT; i++) {
    if (octaveEnd > 1 || bufTerraced[i] === 0) outBaseH[i] = combineAtTs(i);
  }
  return outBaseH;
}
