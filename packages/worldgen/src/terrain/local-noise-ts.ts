// Pure-TS single-point fused FBM + ridged local terrain evaluator with 12-octave
// cell grad-index cache (0-ULP bit-exact with @arcward/noise fbm2/ridged2, Refs #5376).
import { LOCAL_GAIN, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import {
  clampUnit,
  fade,
  getLatticeGradTables,
  hashLane32,
  hashY32,
  LOCAL_OCTAVE_NORM,
  octaveStartH0,
  wrapPos,
} from './wasm/shared.ts';

let scLastFbmSeed = 0;
let scLastRidgedSeed = 0;
let scSeedReady = false;
const scH0F = new Int32Array(TERRAIN_OCTAVES);
const scH0R = new Int32Array(TERRAIN_OCTAVES);
const scFx = new Int32Array(TERRAIN_OCTAVES);
const scX1 = new Int32Array(TERRAIN_OCTAVES);
const scFy = new Int32Array(TERRAIN_OCTAVES);
const scY1 = new Int32Array(TERRAIN_OCTAVES);
const scGradIdx = new Int32Array(TERRAIN_OCTAVES * 8);

/**
 * Pure-TS fused `(1 - ridgeW) * fbm2 + ridgeW * ridged2` over `[startOct, endOct)`,
 * sharing floor/fade/lattice checks and per-octave cell grad-index caches (`0-ULP`).
 */
export function evalLocalWeightedTs(
  fbmSeed: number,
  ridgedSeed: number,
  x: number,
  y: number,
  localPeriodS: number,
  startOct: number,
  endOct: number,
  ridgeW: number,
): number {
  const fs = fbmSeed | 0;
  const rs = ridgedSeed | 0;
  if (!scSeedReady || scLastFbmSeed !== fs || scLastRidgedSeed !== rs) {
    for (let o = 0; o < TERRAIN_OCTAVES; o++) {
      scH0F[o] = octaveStartH0(fs, o);
      scH0R[o] = octaveStartH0(rs, o);
      scFx[o] = -2147483648;
    }
    scLastFbmSeed = fs;
    scLastRidgedSeed = rs;
    scSeedReady = true;
  }

  let px = localPeriodS;
  let xC = wrapPos(x, px);
  let yC = y + 0;
  let amp = 1;
  for (let o = 0; o < startOct; o++) {
    amp *= LOCAL_GAIN;
    xC *= 2;
    yC *= 2;
    px *= 2;
  }

  const { gx, gy } = getLatticeGradTables();
  let sumF = 0;
  let sumR = 0;
  const doRidged = ridgeW > 0;
  for (let o = startOct; o < endOct; o++) {
    const fx = Math.floor(xC);
    const fy = Math.floor(yC);
    const tx = xC - fx;
    const ty = yC - fy;
    let x1 = fx + 1;
    if (x1 === px) x1 = 0;
    const fxI = fx | 0;
    const x1I = x1 | 0;
    const fyI = fy | 0;
    const y1I = (fy + 1) | 0;
    const gBase = o << 3;
    let i00F: number;
    let i10F: number;
    let i01F: number;
    let i11F: number;
    let i00R = 0;
    let i10R = 0;
    let i01R = 0;
    let i11R = 0;
    if (scFx[o] === fxI && scX1[o] === x1I && scFy[o] === fyI && scY1[o] === y1I) {
      i00F = scGradIdx[gBase] as number;
      i10F = scGradIdx[gBase + 1] as number;
      i01F = scGradIdx[gBase + 2] as number;
      i11F = scGradIdx[gBase + 3] as number;
      if (doRidged) {
        i00R = scGradIdx[gBase + 4] as number;
        i10R = scGradIdx[gBase + 5] as number;
        i01R = scGradIdx[gBase + 6] as number;
        i11R = scGradIdx[gBase + 7] as number;
      }
    } else {
      const h0F = scH0F[o] as number;
      const hx0F = hashLane32(h0F, fxI);
      const hx1F = hashLane32(h0F, x1I);
      i00F = hashY32(hx0F, fyI) >>> 24;
      i10F = hashY32(hx1F, fyI) >>> 24;
      i01F = hashY32(hx0F, y1I) >>> 24;
      i11F = hashY32(hx1F, y1I) >>> 24;
      const h0R = scH0R[o] as number;
      const hx0R = hashLane32(h0R, fxI);
      const hx1R = hashLane32(h0R, x1I);
      i00R = hashY32(hx0R, fyI) >>> 24;
      i10R = hashY32(hx1R, fyI) >>> 24;
      i01R = hashY32(hx0R, y1I) >>> 24;
      i11R = hashY32(hx1R, y1I) >>> 24;
      scFx[o] = fxI;
      scX1[o] = x1I;
      scFy[o] = fyI;
      scY1[o] = y1I;
      scGradIdx[gBase] = i00F;
      scGradIdx[gBase + 1] = i10F;
      scGradIdx[gBase + 2] = i01F;
      scGradIdx[gBase + 3] = i11F;
      scGradIdx[gBase + 4] = i00R;
      scGradIdx[gBase + 5] = i10R;
      scGradIdx[gBase + 6] = i01R;
      scGradIdx[gBase + 7] = i11R;
    }

    const sx = tx - 1;
    const sy = ty - 1;
    const u = fade(tx);
    const v = fade(ty);
    const d00 = (gx[i00F] as number) * tx + (gy[i00F] as number) * ty;
    const d10 = (gx[i10F] as number) * sx + (gy[i10F] as number) * ty;
    const d01 = (gx[i01F] as number) * tx + (gy[i01F] as number) * sy;
    const d11 = (gx[i11F] as number) * sx + (gy[i11F] as number) * sy;
    const a = d00 + u * (d10 - d00);
    const b = d01 + u * (d11 - d01);
    sumF += amp * (a + v * (b - a));

    if (doRidged) {
      const r00 = (gx[i00R] as number) * tx + (gy[i00R] as number) * ty;
      const r10 = (gx[i10R] as number) * sx + (gy[i10R] as number) * ty;
      const r01 = (gx[i01R] as number) * tx + (gy[i01R] as number) * sy;
      const r11 = (gx[i11R] as number) * sx + (gy[i11R] as number) * sy;
      const ra = r00 + u * (r10 - r00);
      const rb = r01 + u * (r11 - r01);
      const r = 1 - Math.abs(ra + v * (rb - ra));
      sumR += amp * (2 * r * r - 1);
    }

    amp *= LOCAL_GAIN;
    xC *= 2;
    yC *= 2;
    px *= 2;
  }

  const fbmV = clampUnit(sumF / LOCAL_OCTAVE_NORM);
  if (!doRidged) return fbmV;
  const ridgedV = clampUnit(sumR / LOCAL_OCTAVE_NORM);
  return (1 - ridgeW) * fbmV + ridgeW * ridgedV;
}
