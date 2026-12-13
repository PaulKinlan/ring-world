// Pure TypeScript Stage-0 (ALGO_TS_FIRST) hot-path helpers for @arcward/worldgen/climate.
// Strictly 0-ULP bit-exact against @arcward/noise `fbm2`, `evalBuilderRaw`, `evalRimHeight`,
// and scalar `climateInto` — zero WebAssembly dependency (`workerd`-safe), zero per-call
// allocations after initial scratch sizing.
import { floorMod } from '@arcward/core';
import { dcos, dexp, dsin } from '@arcward/detmath';
import {
  BUILDER_HEIGHT_SCALE_M,
  evalBuilderRowTerms,
  PROVINCE_U_CELLS,
  type RingContext,
} from '../context/ring-context.ts';
import { evalRimScale } from '../terrain/layers.ts';
import type { ClimateSample, RingClimate } from './climate.ts';

const BASE_RAIN_MM = 1100;
const MIN_RAIN_MM = 15;
const MAX_RAIN_MM = 6000;
const OROGRAPHIC_HEIGHT_M = 2500;
const LAND_MOISTURE_FLOOR = 0.06;
const LAPSE_C_PER_M = 0.0065;
const BASE_SEA_LEVEL_TEMP_C = 14;
const GRADIENTS = 256;
const RAIN_NOISE = 1.1;
const RAIN_PER_C = 0.06;
const TWO_52 = 4503599627370496;
const TWO_31 = 2147483648;

// xxHash32 constants matching @arcward/rng & @arcward/noise bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

let gxTable: Float64Array | null = null;
let gyTable: Float64Array | null = null;

function ensureGradTables(): { readonly gx: Float64Array; readonly gy: Float64Array } {
  if (gxTable !== null && gyTable !== null) {
    return { gx: gxTable, gy: gyTable };
  }
  const gx = new Float64Array(GRADIENTS);
  const gy = new Float64Array(GRADIENTS);
  for (let i = 0; i < GRADIENTS; i++) {
    const a = (i * 2 * Math.PI) / GRADIENTS;
    gx[i] = dcos(a) * Math.SQRT2;
    gy[i] = dsin(a) * Math.SQRT2;
  }
  gxTable = gx;
  gyTable = gy;
  return { gx, gy };
}

function hashSeed(s: number): number {
  return (s + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let acc = hashLane(h, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 0;
}

function octaveStart(seed32: number, oct: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32 | 0), oct), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

function wrapFast(x: number, period: number): number {
  if (period === 0) return x + 0;
  if (x >= 0 && x < period) return x + 0;
  if (x > -TWO_52 && x < TWO_52 && period <= TWO_31) {
    const k = Math.floor(x / period);
    let r = x - k * period;
    if (r < 0) r += period;
    if (r >= period) r -= period;
    return r + 0;
  }
  return floorMod(x, period);
}

// Reusable module-level scratch buffers for separable grid build & across-ring march.
const rowTermsScratch = { yB: 0, bands: 0 };
let rowYBScratch = new Float64Array(32);
let rowBandsScratch = new Float64Array(32);
let rowRimScaleScratch = new Float64Array(32);
let colHx0Scratch = new Int32Array(1024);
let colHx1Scratch = new Int32Array(1024);
let colTxScratch = new Float64Array(1024);
let colUScratch = new Float64Array(1024);
let rowGIdxScratch = new Uint8Array(1024 * 4);
let sumGridScratch = new Float64Array(1024 * 25);
let colQScratch = new Float64Array(1024);

/**
 * Separable pure-TS 3-octave builder coarse height grid fill (`ns x nu` into `heightM`).
 * Hoists row band/rim terms once per row, column hash/quintic weights once per column per
 * octave, and caches 4-corner gradient indices across consecutive rows sharing `(y0, y1)`
 * and columns sharing `(hx0, hx1)`. 0-ULP bit-exact with scalar `coarseHeightAt`.
 */
export function fillCoarseHeightGridTsFast(
  ctx: RingContext,
  ns: number,
  nu: number,
  heightM: Float32Array,
): void {
  const { gx, gy } = ensureGradTables();
  const count = ns * nu;
  if (rowYBScratch.length < nu) {
    rowYBScratch = new Float64Array(nu);
    rowBandsScratch = new Float64Array(nu);
    rowRimScaleScratch = new Float64Array(nu);
  }
  if (colHx0Scratch.length < ns) {
    colHx0Scratch = new Int32Array(ns);
    colHx1Scratch = new Int32Array(ns);
    colTxScratch = new Float64Array(ns);
    colUScratch = new Float64Array(ns);
    rowGIdxScratch = new Uint8Array(ns * 4);
  }
  if (sumGridScratch.length < count) {
    sumGridScratch = new Float64Array(count);
  }

  const rowYB = rowYBScratch;
  const rowBands = rowBandsScratch;
  const rowRimScale = rowRimScaleScratch;
  for (let j = 0; j < nu; j++) {
    const uNorm = -1 + (2 * j) / (nu - 1);
    const uAbs = uNorm < 0 ? -uNorm : uNorm;
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNorm,
      rowTermsScratch,
    );
    rowYB[j] = rowTermsScratch.yB;
    rowBands[j] = rowTermsScratch.bands;
    rowRimScale[j] = evalRimScale(uAbs);
  }

  const colHx0 = colHx0Scratch;
  const colHx1 = colHx1Scratch;
  const colTx = colTxScratch;
  const colU = colUScratch;
  const rowGIdx = rowGIdxScratch;
  const sumGrid = sumGridScratch;
  const builderPeriodS = ctx.builderPeriodS;
  const builderSeed = ctx.builderSeed;

  let scale = 1;
  let amp = 1;
  for (let oct = 0; oct < 3; oct++) {
    const px = builderPeriodS * scale;
    const h0 = octaveStart(builderSeed, oct);
    for (let i = 0; i < ns; i++) {
      const x = wrapFast((i / ns) * builderPeriodS * scale, px);
      const fx = Math.floor(x);
      const tx = x - fx;
      let x1 = fx + 1;
      if (x1 === px) x1 = 0;
      colHx0[i] = hashLane(h0, fx | 0);
      colHx1[i] = hashLane(h0, x1 | 0);
      colTx[i] = tx;
      colU[i] = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
    }

    let prevY0 = 0;
    let prevY1 = 0;
    let hasRow = false;
    for (let j = 0; j < nu; j++) {
      const y = (rowYB[j] as number) * scale;
      const fy = Math.floor(y);
      const ty = y - fy;
      const sy = ty - 1;
      const y0 = fy | 0;
      const y1 = (fy + 1) | 0;
      const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
      const rowOff = j * ns;

      if (!hasRow || y0 !== prevY0 || y1 !== prevY1) {
        let pHx0 = 0;
        let pHx1 = 0;
        let hasC = false;
        let g00 = 0;
        let g10 = 0;
        let g01 = 0;
        let g11 = 0;
        for (let i = 0; i < ns; i++) {
          const hx0 = colHx0[i] as number;
          const hx1 = colHx1[i] as number;
          if (!hasC || hx0 !== pHx0 || hx1 !== pHx1) {
            g00 = hashY(hx0, y0) >>> 24;
            g10 = hashY(hx1, y0) >>> 24;
            g01 = hashY(hx0, y1) >>> 24;
            g11 = hashY(hx1, y1) >>> 24;
            pHx0 = hx0;
            pHx1 = hx1;
            hasC = true;
          }
          const k = i << 2;
          rowGIdx[k] = g00;
          rowGIdx[k + 1] = g10;
          rowGIdx[k + 2] = g01;
          rowGIdx[k + 3] = g11;
        }
        prevY0 = y0;
        prevY1 = y1;
        hasRow = true;
      }

      let prevHx0 = 0;
      let prevHx1 = 0;
      let hasCell = false;
      let gx00 = 0;
      let gy00t = 0;
      let gx10 = 0;
      let gy10t = 0;
      let gx01 = 0;
      let gy01s = 0;
      let gx11 = 0;
      let gy11s = 0;

      if (oct === 0) {
        for (let i = 0; i < ns; i++) {
          const hx0 = colHx0[i] as number;
          const hx1 = colHx1[i] as number;
          if (!hasCell || hx0 !== prevHx0 || hx1 !== prevHx1) {
            const k = i << 2;
            const i00 = rowGIdx[k] as number;
            const i10 = rowGIdx[k + 1] as number;
            const i01 = rowGIdx[k + 2] as number;
            const i11 = rowGIdx[k + 3] as number;
            gx00 = gx[i00] as number;
            gy00t = (gy[i00] as number) * ty;
            gx10 = gx[i10] as number;
            gy10t = (gy[i10] as number) * ty;
            gx01 = gx[i01] as number;
            gy01s = (gy[i01] as number) * sy;
            gx11 = gx[i11] as number;
            gy11s = (gy[i11] as number) * sy;
            prevHx0 = hx0;
            prevHx1 = hx1;
            hasCell = true;
          }
          const tx = colTx[i] as number;
          const sx = tx - 1;
          const u = colU[i] as number;
          const d00 = gx00 * tx + gy00t;
          const d10 = gx10 * sx + gy10t;
          const d01 = gx01 * tx + gy01s;
          const d11 = gx11 * sx + gy11s;
          const a = d00 + u * (d10 - d00);
          const b = d01 + u * (d11 - d01);
          sumGrid[rowOff + i] = 0 + (a + v * (b - a));
        }
      } else {
        for (let i = 0; i < ns; i++) {
          const hx0 = colHx0[i] as number;
          const hx1 = colHx1[i] as number;
          if (!hasCell || hx0 !== prevHx0 || hx1 !== prevHx1) {
            const k = i << 2;
            const i00 = rowGIdx[k] as number;
            const i10 = rowGIdx[k + 1] as number;
            const i01 = rowGIdx[k + 2] as number;
            const i11 = rowGIdx[k + 3] as number;
            gx00 = gx[i00] as number;
            gy00t = (gy[i00] as number) * ty;
            gx10 = gx[i10] as number;
            gy10t = (gy[i10] as number) * ty;
            gx01 = gx[i01] as number;
            gy01s = (gy[i01] as number) * sy;
            gx11 = gx[i11] as number;
            gy11s = (gy[i11] as number) * sy;
            prevHx0 = hx0;
            prevHx1 = hx1;
            hasCell = true;
          }
          const tx = colTx[i] as number;
          const sx = tx - 1;
          const u = colU[i] as number;
          const d00 = gx00 * tx + gy00t;
          const d10 = gx10 * sx + gy10t;
          const d01 = gx01 * tx + gy01s;
          const d11 = gx11 * sx + gy11s;
          const a = d00 + u * (d10 - d00);
          const b = d01 + u * (d11 - d01);
          const idx = rowOff + i;
          sumGrid[idx] = (sumGrid[idx] as number) + amp * (a + v * (b - a));
        }
      }
    }

    scale *= 2;
    amp *= 0.5;
  }

  const seaOffset = ctx.builderSeaOffset;
  for (let j = 0; j < nu; j++) {
    const bands = rowBands[j] as number;
    const rimScale = rowRimScale[j] as number;
    const rowOff = j * ns;
    if (rimScale === 0) {
      for (let i = 0; i < ns; i++) {
        const idx = rowOff + i;
        const clamped = Math.min(1, Math.max(-1, (sumGrid[idx] as number) / 1.75));
        const raw = clamped + bands;
        heightM[idx] = (raw - seaOffset) * BUILDER_HEIGHT_SCALE_M;
      }
    } else {
      for (let i = 0; i < ns; i++) {
        const idx = rowOff + i;
        const clamped = Math.min(1, Math.max(-1, (sumGrid[idx] as number) / 1.75));
        const raw = clamped + bands;
        const rimH = rimScale * (2600 + 600 * Math.min(1, Math.max(-1, raw)));
        heightM[idx] = (raw - seaOffset) * BUILDER_HEIGHT_SCALE_M + rimH;
      }
    }
  }
}

export interface StepConstants {
  readonly landKeep: number;
  readonly seaKeep: number;
  readonly landMeanK: number;
  readonly seaMeanK: number;
  readonly perLength: number;
}

/**
 * Row-major cache-friendly pure-TS outward moisture march from the centre row toward both rims.
 * Keeps `rain` and `marchHeights` accesses sequential along rows instead of striding `ns` per step.
 * 0-ULP bit-exact with column-wise `marchColumnDir`.
 */
export function marchAcrossGridTsFast(
  marchHeights: Float32Array,
  qCentre: Float64Array,
  ns: number,
  nu: number,
  waterM: number,
  kU: StepConstants,
  rain: Float32Array,
  weight: number,
): void {
  if (colQScratch.length < ns) {
    colQScratch = new Float64Array(ns);
  }
  const curQ = colQScratch;
  const centre = (nu - 1) >> 1;
  const F = LAND_MOISTURE_FLOOR;
  const { landKeep, seaKeep, landMeanK, seaMeanK, perLength } = kU;

  for (let dir = -1; dir <= 1; dir += 2) {
    for (let i = 0; i < ns; i++) {
      curQ[i] = qCentre[i] as number;
    }
    for (let j = centre + dir; j >= 0 && j < nu; j += dir) {
      const rowOff = j * ns;
      const prevOff = (j - dir) * ns;
      for (let i = 0; i < ns; i++) {
        const idx = rowOff + i;
        const h = marchHeights[idx] as number;
        const qIn = curQ[i] as number;
        let stepRain: number;
        if (h <= waterM) {
          stepRain = 0.5 * (1 - (1 - qIn) * seaMeanK);
          curQ[i] = 1 - (1 - qIn) * seaKeep;
        } else {
          const hUp = marchHeights[prevOff + i] as number;
          const rise = h - Math.max(hUp, waterM);
          const lift = rise > 0 && qIn > F ? dexp(-rise / OROGRAPHIC_HEIGHT_M) : 1;
          const flatMean = F + (qIn - F) * landMeanK;
          const extra = (qIn - F) * landKeep * (1 - lift) * perLength;
          stepRain = Math.min(4 * Math.max(qIn, F), flatMean + extra);
          curQ[i] = F + (qIn - F) * landKeep * lift;
        }
        const v = weight * stepRain;
        if (v > (rain[idx] as number)) rain[idx] = v;
      }
    }
  }
}

// 1-entry cache of 2-octave province noise start hashes keyed by noiseSeed.
let cachedProvinceSeed = 0;
let cachedProvinceHas = false;
let cachedProvinceH0 = 0;
let cachedProvinceH1 = 0;

/**
 * Pure-TS `climateInto` evaluator with fused single bilinear lookup (shared indices & weights
 * for `heightM` and `rain`) and inlined 2-octave province `fbm2` (`0-ULP` bit-exact).
 */
export function sampleClimateTsFast(
  g: RingClimate,
  waterLevelM: number,
  sNorm: number,
  uNorm: number,
  out: ClimateSample,
  groundM?: number,
): ClimateSample {
  const { gx, gy } = ensureGradTables();
  const s = sNorm >= 0 && sNorm < 1 ? sNorm : floorMod(sNorm, 1);
  const u = Math.min(1, Math.max(-1, uNorm));
  const uAbs = Math.abs(u);

  // Shared bilinear coordinates for both heightM (when groundM omitted) and rain.
  const ns = g.ns;
  const nu = g.nu;
  const bx = s * ns;
  const by = (u + 1) * 0.5 * (nu - 1);
  const i0 = Math.floor(bx);
  const j0 = Math.min(nu - 2, Math.max(0, Math.floor(by)));
  const fx = bx - i0;
  const fy = by - j0;
  const oneMinusFx = 1 - fx;
  const oneMinusFy = 1 - fy;
  let ia = i0 % ns;
  if (ia < 0) ia += ns;
  const ib = ia + 1 === ns ? 0 : ia + 1;
  const r0 = j0 * ns;
  const r1 = r0 + ns;
  const i00 = r0 + ia;
  const i10 = r0 + ib;
  const i01 = r1 + ia;
  const i11 = r1 + ib;

  let h: number;
  if (groundM !== undefined) {
    h = groundM;
  } else {
    const hm = g.heightM;
    const hTop = (hm[i00] as number) * oneMinusFx + (hm[i10] as number) * fx;
    const hBot = (hm[i01] as number) * oneMinusFx + (hm[i11] as number) * fx;
    h = hTop * oneMinusFy + hBot * fy;
  }

  // Inline 2-octave province fbm2 (octaves=2, lacunarity=2, gain=0.5, firstPeriodY=0).
  const seed = g.noiseSeed | 0;
  let h0: number;
  let h1: number;
  if (cachedProvinceHas && cachedProvinceSeed === seed) {
    h0 = cachedProvinceH0;
    h1 = cachedProvinceH1;
  } else {
    h0 = octaveStart(seed, 0);
    h1 = octaveStart(seed, 1);
    cachedProvinceSeed = seed;
    cachedProvinceH0 = h0;
    cachedProvinceH1 = h1;
    cachedProvinceHas = true;
  }

  const px0 = g.noiseOctaves.firstPeriodX;
  let nx = wrapFast(s * px0, px0);
  let ny = u * (PROVINCE_U_CELLS * 0.5) + 0;

  // Octave 0 (amp = 1)
  let fx0 = Math.floor(nx);
  let fy0 = Math.floor(ny);
  let tx = nx - fx0;
  let ty = ny - fy0;
  let x1 = fx0 + 1;
  if (x1 === px0) x1 = 0;
  let y1 = fy0 + 1;
  let hx0 = hashLane(h0, fx0 | 0);
  let hx1 = hashLane(h0, x1 | 0);
  let g00 = hashY(hx0, fy0 | 0) >>> 24;
  let g10 = hashY(hx1, fy0 | 0) >>> 24;
  let g01 = hashY(hx0, y1 | 0) >>> 24;
  let g11 = hashY(hx1, y1 | 0) >>> 24;
  let sx = tx - 1;
  let sy = ty - 1;
  let d00 = (gx[g00] as number) * tx + (gy[g00] as number) * ty;
  let d10 = (gx[g10] as number) * sx + (gy[g10] as number) * ty;
  let d01 = (gx[g01] as number) * tx + (gy[g01] as number) * sy;
  let d11 = (gx[g11] as number) * sx + (gy[g11] as number) * sy;
  let fu = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  let fv = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  let a = d00 + fu * (d10 - d00);
  let b = d01 + fu * (d11 - d01);
  let sum = 0 + 1 * (a + fv * (b - a));

  // Octave 1 (amp = 0.5)
  nx *= 2;
  ny *= 2;
  const px1 = px0 * 2;
  fx0 = Math.floor(nx);
  fy0 = Math.floor(ny);
  tx = nx - fx0;
  ty = ny - fy0;
  x1 = fx0 + 1;
  if (x1 === px1) x1 = 0;
  y1 = fy0 + 1;
  hx0 = hashLane(h1, fx0 | 0);
  hx1 = hashLane(h1, x1 | 0);
  g00 = hashY(hx0, fy0 | 0) >>> 24;
  g10 = hashY(hx1, fy0 | 0) >>> 24;
  g01 = hashY(hx0, y1 | 0) >>> 24;
  g11 = hashY(hx1, y1 | 0) >>> 24;
  sx = tx - 1;
  sy = ty - 1;
  d00 = (gx[g00] as number) * tx + (gy[g00] as number) * ty;
  d10 = (gx[g10] as number) * sx + (gy[g10] as number) * ty;
  d01 = (gx[g01] as number) * tx + (gy[g01] as number) * sy;
  d11 = (gx[g11] as number) * sx + (gy[g11] as number) * sy;
  fu = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  fv = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  a = d00 + fu * (d10 - d00);
  b = d01 + fu * (d11 - d01);
  sum += 0.5 * (a + fv * (b - a));

  const n = Math.min(1, Math.max(-1, sum / 1.5));

  const above = h > waterLevelM ? h - waterLevelM : 0;
  const tRim = Math.min(1, Math.max(0, (uAbs - 0.8) / (1 - 0.8)));
  const tempC =
    g.seaLevelTempC - LAPSE_C_PER_M * above - 4 * (tRim * tRim * (3 - 2 * tRim)) + 1.5 * n;

  const rainGrid = g.rain;
  const rTop = (rainGrid[i00] as number) * oneMinusFx + (rainGrid[i10] as number) * fx;
  const rBot = (rainGrid[i01] as number) * oneMinusFx + (rainGrid[i11] as number) * fx;
  const rainFactor = rTop * oneMinusFy + rBot * fy;

  const warm = Math.min(0.9, Math.max(-1.6, RAIN_PER_C * (tempC - BASE_SEA_LEVEL_TEMP_C)));
  const rainMm = Math.min(
    MAX_RAIN_MM,
    Math.max(MIN_RAIN_MM, BASE_RAIN_MM * rainFactor * dexp(RAIN_NOISE * n + warm)),
  );
  const demand = 350 + 45 * Math.max(0, tempC);

  out.rainMm = rainMm;
  out.tempC = tempC;
  out.wetness = rainMm / (rainMm + demand);
  return out;
}
