// Pure-TypeScript optimized weather band evaluator (`ALGO_TS_FIRST`, #6694 / Design 70).
// Hoists ring-invariant bilinear rain wetness (`baseWet`), per-column synoptic lattice LUTs,
// and double-buffered row gradient caches to preserve exact 0-ULP parity with `fbm2Tile` +
// scalar `sampleWeatherBand` while cutting pure-TS latency dramatically.
import { dcos, dsin } from '@arcward/detmath';

const GRADIENTS = 256;
const GRAD_LENGTH = Math.SQRT2;
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const RIM_CLOUD_BOOST = 0.42;
const RIM_PRECIP_BOOST = 0.12;
const WET_PRECIP_THRESHOLD = 0.72;

/** Shared 256-entry gradient X table matching `@arcward/noise` bit-for-bit. */
export const WEATHER_GX = new Float64Array(GRADIENTS);
/** Shared 256-entry gradient Y table matching `@arcward/noise` bit-for-bit. */
export const WEATHER_GY = new Float64Array(GRADIENTS);
for (let i = 0; i < GRADIENTS; i++) {
  const a = (i * 2 * Math.PI) / GRADIENTS;
  WEATHER_GX[i] = dcos(a) * GRAD_LENGTH;
  WEATHER_GY[i] = dsin(a) * GRAD_LENGTH;
}

function hashLane(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

function hashYIdx(hx: number, y: number): number {
  let acc = hashLane(hx, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 24;
}

function wrapPeriodic(x: number, period: number): number {
  if (x >= 0 && x < period) return x + 0;
  const k = Math.floor(x / period);
  let r = x - k * period;
  if (r < 0) r += period;
  if (r >= period) r -= period;
  return r + 0;
}

function fillRowGrads(
  hx: Int32Array,
  period: number,
  rowY: number,
  outGx: Float64Array,
  outGy: Float64Array,
): void {
  const gxTbl = WEATHER_GX;
  const gyTbl = WEATHER_GY;
  for (let c = 0; c < period; c++) {
    const idx = hashYIdx(hx[c] as number, rowY);
    outGx[c] = gxTbl[idx] as number;
    outGy[c] = gyTbl[idx] as number;
  }
  outGx[period] = outGx[0] as number;
  outGy[period] = outGy[0] as number;
}

function scaleRowY(gy: Float64Array, period: number, factor: number, outHy: Float64Array): void {
  for (let c = 0; c <= period; c++) {
    outHy[c] = (gy[c] as number) * factor;
  }
}

export interface WeatherBandTsCache {
  readonly px0: number;
  readonly px1: number;
  readonly hx0: Int32Array;
  readonly hx1: Int32Array;
  topGx0: Float64Array;
  topGy0: Float64Array;
  botGx0: Float64Array;
  botGy0: Float64Array;
  readonly hy00_0: Float64Array;
  readonly hy01_0: Float64Array;
  topGx1: Float64Array;
  topGy1: Float64Array;
  botGx1: Float64Array;
  botGy1: Float64Array;
  readonly hy00_1: Float64Array;
  readonly hy01_1: Float64Array;
  colCap: number;
  colFx0: Int32Array;
  colTx0: Float64Array;
  colU0: Float64Array;
  colFx1: Int32Array;
  colTx1: Float64Array;
  colU1: Float64Array;
  rainColA: Int32Array;
  rainColB: Int32Array;
  rainColFx: Float64Array;
  baseWet: Float64Array;
  wetRainRef: Float32Array | null;
  wetNs: number;
  wetNu: number;
  wetWidth: number;
  wetHeight: number;
  wetBaseRainMm: number;
  wetDemandBase: number;
}

export function createWeatherBandTsCache(
  synOct0: number,
  synOct1: number,
  px0: number,
): WeatherBandTsCache {
  const px1 = px0 * 2;
  const hx0 = new Int32Array(px0);
  for (let c = 0; c < px0; c++) hx0[c] = hashLane(synOct0, c);
  const hx1 = new Int32Array(px1);
  for (let c = 0; c < px1; c++) hx1[c] = hashLane(synOct1, c);

  return {
    px0,
    px1,
    hx0,
    hx1,
    topGx0: new Float64Array(px0 + 1),
    topGy0: new Float64Array(px0 + 1),
    botGx0: new Float64Array(px0 + 1),
    botGy0: new Float64Array(px0 + 1),
    hy00_0: new Float64Array(px0 + 1),
    hy01_0: new Float64Array(px0 + 1),
    topGx1: new Float64Array(px1 + 1),
    topGy1: new Float64Array(px1 + 1),
    botGx1: new Float64Array(px1 + 1),
    botGy1: new Float64Array(px1 + 1),
    hy00_1: new Float64Array(px1 + 1),
    hy01_1: new Float64Array(px1 + 1),
    colCap: 0,
    colFx0: new Int32Array(0),
    colTx0: new Float64Array(0),
    colU0: new Float64Array(0),
    colFx1: new Int32Array(0),
    colTx1: new Float64Array(0),
    colU1: new Float64Array(0),
    rainColA: new Int32Array(0),
    rainColB: new Int32Array(0),
    rainColFx: new Float64Array(0),
    baseWet: new Float64Array(0),
    wetRainRef: null,
    wetNs: 0,
    wetNu: 0,
    wetWidth: 0,
    wetHeight: 0,
    wetBaseRainMm: 0,
    wetDemandBase: Number.NaN,
  };
}

function ensureBandCache(
  cache: WeatherBandTsCache,
  rainGrid: Float32Array,
  ns: number,
  nu: number,
  width: number,
  height: number,
  invWidth: number,
  baseRainMm: number,
  demandBase: number,
): void {
  if (cache.colCap < width) {
    cache.colCap = width;
    cache.colFx0 = new Int32Array(width);
    cache.colTx0 = new Float64Array(width);
    cache.colU0 = new Float64Array(width);
    cache.colFx1 = new Int32Array(width);
    cache.colTx1 = new Float64Array(width);
    cache.colU1 = new Float64Array(width);
    cache.rainColA = new Int32Array(width);
    cache.rainColB = new Int32Array(width);
    cache.rainColFx = new Float64Array(width);
  }
  if (
    cache.wetRainRef === rainGrid &&
    cache.wetNs === ns &&
    cache.wetNu === nu &&
    cache.wetWidth === width &&
    cache.wetHeight === height &&
    cache.wetBaseRainMm === baseRainMm &&
    cache.wetDemandBase === demandBase
  ) {
    return;
  }

  const total = width * height;
  if (cache.baseWet.length < total) {
    cache.baseWet = new Float64Array(total);
  }
  const colA = cache.rainColA;
  const colB = cache.rainColB;
  const colFx = cache.rainColFx;
  for (let x = 0; x < width; x++) {
    const gx = x * invWidth * ns;
    const i0 = Math.floor(gx);
    const ia = i0 >= ns ? i0 - ns : i0;
    colA[x] = ia;
    colB[x] = ia + 1 === ns ? 0 : ia + 1;
    colFx[x] = gx - i0;
  }

  const baseWet = cache.baseWet;
  const maxJ0 = nu - 2;
  const nuMinus1 = nu - 1;
  const hMinus1 = height - 1;
  for (let y = 0; y < height; y++) {
    const uNorm = height === 1 ? 0 : -1 + (2 * y) / hMinus1;
    const gy = (uNorm + 1) * 0.5 * nuMinus1;
    let j0 = Math.floor(gy);
    if (j0 < 0) j0 = 0;
    else if (j0 > maxJ0) j0 = maxJ0;
    const fy = gy - j0;
    const oneMinusFy = 1 - fy;
    const r0 = j0 * ns;
    const r1 = r0 + ns;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const ia = colA[x] as number;
      const ib = colB[x] as number;
      const fx = colFx[x] as number;
      const omfx = 1 - fx;
      const top = (rainGrid[r0 + ia] as number) * omfx + (rainGrid[r0 + ib] as number) * fx;
      const bot = (rainGrid[r1 + ia] as number) * omfx + (rainGrid[r1 + ib] as number) * fx;
      const rainMm = baseRainMm * (top * oneMinusFy + bot * fy);
      baseWet[rowOff + x] = rainMm / (rainMm + demandBase);
    }
  }

  cache.wetRainRef = rainGrid;
  cache.wetNs = ns;
  cache.wetNu = nu;
  cache.wetWidth = width;
  cache.wetHeight = height;
  cache.wetBaseRainMm = baseRainMm;
  cache.wetDemandBase = demandBase;
}

/**
 * Optimized pure-TS weather band sampler with hoisted per-column synoptic lattice LUTs,
 * ring-invariant `baseWet` cache, and double-buffered row gradient caches (`0-ULP` parity).
 */
export function sampleWeatherBandTsFast(
  cache: WeatherBandTsCache,
  rainGrid: Float32Array,
  ns: number,
  nu: number,
  halfWidthM: number,
  rimEffectM: number,
  baseRainMm: number,
  demandBase: number,
  seasonWetDelta: number,
  width: number,
  height: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  invWidth: number,
  outCloud: Uint8Array,
  outPrecip: Uint8Array,
): void {
  ensureBandCache(cache, rainGrid, ns, nu, width, height, invWidth, baseRainMm, demandBase);

  const px0 = cache.px0;
  const px1 = cache.px1;
  const colFx0 = cache.colFx0;
  const colTx0 = cache.colTx0;
  const colU0 = cache.colU0;
  const colFx1 = cache.colFx1;
  const colTx1 = cache.colTx1;
  const colU1 = cache.colU1;

  for (let x = 0; x < width; x++) {
    const xWrap0 = wrapPeriodic(x0 + x * dx, px0);
    const fx0 = Math.floor(xWrap0);
    const tx0 = xWrap0 - fx0;
    colFx0[x] = fx0 | 0;
    colTx0[x] = tx0;
    colU0[x] = tx0 * tx0 * tx0 * (tx0 * (tx0 * 6 - 15) + 10);

    const xWrap1 = xWrap0 * 2;
    const fx1 = Math.floor(xWrap1);
    const tx1 = xWrap1 - fx1;
    colFx1[x] = fx1 | 0;
    colTx1[x] = tx1;
    colU1[x] = tx1 * tx1 * tx1 * (tx1 * (tx1 * 6 - 15) + 10);
  }

  const baseWet = cache.baseWet;
  const hx0 = cache.hx0;
  const hx1 = cache.hx1;
  const hy00_0 = cache.hy00_0;
  const hy01_0 = cache.hy01_0;
  const hy00_1 = cache.hy00_1;
  const hy01_1 = cache.hy01_1;
  let topGx0 = cache.topGx0;
  let topGy0 = cache.topGy0;
  let botGx0 = cache.botGx0;
  let botGy0 = cache.botGy0;
  let topGx1 = cache.topGx1;
  let topGy1 = cache.topGy1;
  let botGx1 = cache.botGx1;
  let botGy1 = cache.botGy1;

  let prevY0 = -0x7fff_ffff;
  let prevY1 = -0x7fff_ffff;
  const hMinus1 = height - 1;

  for (let y = 0; y < height; y++) {
    const uNorm = height === 1 ? 0 : -1 + (2 * y) / hMinus1;
    const uAbsM = (uNorm < 0 ? -uNorm : uNorm) * halfWidthM;
    const distToRimM = halfWidthM > uAbsM ? halfWidthM - uAbsM : 0;
    let tRim = 1;
    if (rimEffectM > 0) {
      tRim = distToRimM / rimEffectM;
      if (tRim < 0) tRim = 0;
      else if (tRim > 1) tRim = 1;
    }
    const rimProx = 1 - tRim * tRim * (3 - 2 * tRim);
    const rimCloudTerm = RIM_CLOUD_BOOST * rimProx;
    const rimPrecipTerm = rimProx * RIM_PRECIP_BOOST;

    const yy0 = y0 + y * dy + 0;
    const fy0 = Math.floor(yy0);
    const y0i = fy0 | 0;
    const ty0 = yy0 - fy0;
    const sy0 = ty0 - 1;
    const v0 = ty0 * ty0 * ty0 * (ty0 * (ty0 * 6 - 15) + 10);

    if (y0i !== prevY0) {
      if (y0i === prevY0 + 1) {
        let tmp = topGx0;
        topGx0 = botGx0;
        botGx0 = tmp;
        tmp = topGy0;
        topGy0 = botGy0;
        botGy0 = tmp;
        fillRowGrads(hx0, px0, (y0i + 1) | 0, botGx0, botGy0);
      } else {
        fillRowGrads(hx0, px0, y0i, topGx0, topGy0);
        fillRowGrads(hx0, px0, (y0i + 1) | 0, botGx0, botGy0);
      }
      prevY0 = y0i;
    }
    scaleRowY(topGy0, px0, ty0, hy00_0);
    scaleRowY(botGy0, px0, sy0, hy01_0);

    const yy1 = yy0 * 2;
    const fy1 = Math.floor(yy1);
    const y1i = fy1 | 0;
    const ty1 = yy1 - fy1;
    const sy1 = ty1 - 1;
    const v1 = ty1 * ty1 * ty1 * (ty1 * (ty1 * 6 - 15) + 10);

    if (y1i !== prevY1) {
      if (y1i === prevY1 + 1) {
        let tmp = topGx1;
        topGx1 = botGx1;
        botGx1 = tmp;
        tmp = topGy1;
        topGy1 = botGy1;
        botGy1 = tmp;
        fillRowGrads(hx1, px1, (y1i + 1) | 0, botGx1, botGy1);
      } else {
        fillRowGrads(hx1, px1, y1i, topGx1, topGy1);
        fillRowGrads(hx1, px1, (y1i + 1) | 0, botGx1, botGy1);
      }
      prevY1 = y1i;
    }
    scaleRowY(topGy1, px1, ty1, hy00_1);
    scaleRowY(botGy1, px1, sy1, hy01_1);

    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const c0 = colFx0[x] as number;
      const tx0 = colTx0[x] as number;
      const sx0 = tx0 - 1;
      const u0 = colU0[x] as number;
      const d00_0 = (topGx0[c0] as number) * tx0 + (hy00_0[c0] as number);
      const d10_0 = (topGx0[c0 + 1] as number) * sx0 + (hy00_0[c0 + 1] as number);
      const d01_0 = (botGx0[c0] as number) * tx0 + (hy01_0[c0] as number);
      const d11_0 = (botGx0[c0 + 1] as number) * sx0 + (hy01_0[c0 + 1] as number);
      const a0 = d00_0 + u0 * (d10_0 - d00_0);
      const b0 = d01_0 + u0 * (d11_0 - d01_0);
      const n0 = a0 + v0 * (b0 - a0);

      const c1 = colFx1[x] as number;
      const tx1 = colTx1[x] as number;
      const sx1 = tx1 - 1;
      const u1 = colU1[x] as number;
      const d00_1 = (topGx1[c1] as number) * tx1 + (hy00_1[c1] as number);
      const d10_1 = (topGx1[c1 + 1] as number) * sx1 + (hy00_1[c1 + 1] as number);
      const d01_1 = (botGx1[c1] as number) * tx1 + (hy01_1[c1] as number);
      const d11_1 = (botGx1[c1 + 1] as number) * sx1 + (hy01_1[c1 + 1] as number);
      const a1 = d00_1 + u1 * (d10_1 - d00_1);
      const b1 = d01_1 + u1 * (d11_1 - d01_1);
      const n1 = a1 + v1 * (b1 - a1);

      let syn = (n0 + 0.5 * n1) / 1.5;
      if (syn < -1) syn = -1;
      else if (syn > 1) syn = 1;
      const syn01 = 0.5 + 0.5 * syn;

      const idx = rowOff + x;
      let wetness = (baseWet[idx] as number) + seasonWetDelta;
      if (wetness < 0.01) wetness = 0.01;
      else if (wetness > 0.99) wetness = 0.99;

      let baseCloud = syn01 * 0.45 + wetness * 0.35 - 0.08;
      if (baseCloud < 0) baseCloud = 0;
      else if (baseCloud > 0.82) baseCloud = 0.82;
      let cloud = baseCloud + rimCloudTerm;
      if (cloud > 1) cloud = 1;

      const wetDrive = syn01 * 0.55 + wetness * 0.65 + rimPrecipTerm;
      let precip = 0;
      if (wetDrive > WET_PRECIP_THRESHOLD) {
        precip = (wetDrive - WET_PRECIP_THRESHOLD) * 2.2;
        if (precip < 0.02) precip = 0.02;
        else if (precip > 1) precip = 1;
      }

      outCloud[idx] = Math.round(cloud * 255);
      outPrecip[idx] = Math.round(precip * 255);
    }
  }

  cache.topGx0 = topGx0;
  cache.topGy0 = topGy0;
  cache.botGx0 = botGx0;
  cache.botGy0 = botGy0;
  cache.topGx1 = topGx1;
  cache.topGy1 = topGy1;
  cache.botGx1 = botGx1;
  cache.botGy1 = botGy1;
}
