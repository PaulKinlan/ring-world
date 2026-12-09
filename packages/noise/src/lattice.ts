// Single-octave lattice noise on a periodic integer lattice.
//
// Determinism: only + - * /, Math.floor, comparisons and the integer hash from @arcward/rng,
// so every engine gives the same bits (plan section 3, rule 1). The gradient table is
// built once from @arcward/detmath's dcos/dsin, which are exact by construction.
//
// Wrapping: a coordinate on a wrapping axis is first reduced into [0, period) with an
// exact floored modulo. The noise is then a function of the reduced coordinate only, so
// f(x) and f(x + period) are the same bits whenever x + period is itself exact (true for
// every coordinate the generator uses: integer tile index plus a small offset).

import { dcos, dsin, floorMod } from '@arcward/detmath';
import { hashLane, hashSeed, hashY } from './hash.ts';

/**
 * Integer lattice periods of one noise layer, in lattice cells. 0 on an axis means that
 * axis does not wrap. A non-zero period must be a whole number, at least 1 and at most 2^31.
 */
export interface Periodic2 {
  periodX: number;
  periodY: number | 0;
}

const GRADIENTS = 256;
/**
 * 2D gradient noise with unit gradients peaks at sqrt(2)/2 (all four gradients pointing at
 * the cell centre). The table holds gradients of length sqrt(2), which scales that peak to 1.
 */
const GRAD_LENGTH = Math.SQRT2;
/** Gradient directions, evenly spread round the circle, of length GRAD_LENGTH. */
export const GX = new Float64Array(GRADIENTS);
export const GY = new Float64Array(GRADIENTS);
for (let i = 0; i < GRADIENTS; i++) {
  const a = (i * 2 * Math.PI) / GRADIENTS;
  GX[i] = dcos(a) * GRAD_LENGTH;
  GY[i] = dsin(a) * GRAD_LENGTH;
}
const INV_2_31 = 1 / 0x8000_0000;
const TWO_52 = 4503599627370496;
const TWO_31 = 2147483648;

/** Reduce a coordinate into [0, period) on a wrapping axis; leave it alone if period is 0. */
export function wrap(x: number, period: number): number {
  if (period === 0) return x + 0;
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError(`wrap: invalid period ${period}`);
  }
  if (x >= 0 && x < period) return x + 0; // the usual case; + 0 turns -0 into +0
  if (x > -TWO_52 && x < TWO_52 && period <= TWO_31) {
    // Exact, and the same bits as floorMod. With |x| < 2^52 and period <= 2^31, k * period is an
    // integer below 2^53, so exact; x - k * period is a multiple of x's own spacing and no
    // bigger than x, so representable. x / period may round so that k is one off, and adding
    // period to a tiny negative remainder can round up to period; the corrections fix both
    // (floorMod returns 0 for a result that would round to period).
    const k = Math.floor(x / period);
    let r = x - k * period;
    if (r < 0) r += period;
    if (r >= period) r -= period;
    return r + 0;
  }
  return floorMod(x, period); // % is exact but slow (a libm call in V8)
}

/** Quintic fade 6t^5 - 15t^4 + 10t^3. */
function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Derivative of the quintic fade, 30 t^2 (t - 1)^2. */
function dfade(t: number): number {
  return 30 * t * t * (t * (t - 2) + 1);
}

export function clampUnit(v: number): number {
  // biome-ignore lint/complexity/useMathMinMax: one compare each way, the hot path
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/**
 * Value noise kernel. x and y must already be wrapped (see `wrap`) on wrapping axes.
 * Internal; fbm2 and ridged2 repeat this kernel inline.
 */
function valueKernel(seed32: number, x: number, y: number, px: number, py: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;
  let x1 = fx + 1;
  let y1 = fy + 1;
  if (x1 === px) x1 = 0;
  if (y1 === py) y1 = 0;
  const x0 = fx | 0;
  const y0 = fy | 0;
  x1 |= 0;
  y1 |= 0;
  const h0 = hashSeed(seed32);
  const hx0 = hashLane(h0, x0);
  const hx1 = hashLane(h0, x1);
  // uint32 -> [-1, 1): h / 2^31 - 1, exact.
  const v00 = hashY(hx0, y0) * INV_2_31 - 1;
  const v10 = hashY(hx1, y0) * INV_2_31 - 1;
  const v01 = hashY(hx0, y1) * INV_2_31 - 1;
  const v11 = hashY(hx1, y1) * INV_2_31 - 1;
  const u = fade(tx);
  const v = fade(ty);
  const a = v00 + u * (v10 - v00);
  const b = v01 + u * (v11 - v01);
  return a + v * (b - a);
}

/**
 * Gradient (Perlin-style) noise kernel. x and y must already be wrapped on wrapping axes.
 * Internal; fbm2 and ridged2 repeat this kernel inline.
 */
function gradientKernel(seed32: number, x: number, y: number, px: number, py: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;
  let x1 = fx + 1;
  let y1 = fy + 1;
  if (x1 === px) x1 = 0;
  if (y1 === py) y1 = 0;
  const x0 = fx | 0;
  const y0 = fy | 0;
  x1 |= 0;
  y1 |= 0;
  const h0 = hashSeed(seed32);
  const hx0 = hashLane(h0, x0);
  const hx1 = hashLane(h0, x1);
  const i00 = hashY(hx0, y0) >>> 24;
  const i10 = hashY(hx1, y0) >>> 24;
  const i01 = hashY(hx0, y1) >>> 24;
  const i11 = hashY(hx1, y1) >>> 24;
  const sx = tx - 1;
  const sy = ty - 1;
  const d00 = (GX[i00] as number) * tx + (GY[i00] as number) * ty;
  const d10 = (GX[i10] as number) * sx + (GY[i10] as number) * ty;
  const d01 = (GX[i01] as number) * tx + (GY[i01] as number) * sy;
  const d11 = (GX[i11] as number) * sx + (GY[i11] as number) * sy;
  const u = fade(tx);
  const v = fade(ty);
  const a = d00 + u * (d10 - d00);
  const b = d01 + u * (d11 - d01);
  return clampUnit(a + v * (b - a));
}

/** Value noise in [-1, 1], quintic fade. Coordinates in lattice cells. */
export function value2(seed32: number, x: number, y: number, p: Periodic2): number {
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    throw new RangeError('value2: invalid Periodic2');
  }
  const px = p.periodX;
  const py = p.periodY;
  return valueKernel(seed32, wrap(x, px), wrap(y, py), px, py);
}

/** Gradient noise in [-1, 1], quintic fade, 0 at every lattice point. Coordinates in lattice cells. */
export function gradient2(seed32: number, x: number, y: number, p: Periodic2): number {
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    throw new RangeError('gradient2: invalid Periodic2');
  }
  const px = p.periodX;
  const py = p.periodY;
  return gradientKernel(seed32, wrap(x, px), wrap(y, py), px, py);
}

/**
 * Gradient noise with its analytic derivatives: out[0] = gradient2(seed32, x, y, p) (the
 * same bits), out[1] = d/dx, out[2] = d/dy, per lattice cell. `out` needs length 3.
 * The derivatives are of the unclamped noise; the clamp only ever removes rounding.
 */
export function gradient2d(
  seed32: number,
  x: number,
  y: number,
  p: Periodic2,
  out: Float64Array,
): void {
  if (!out || typeof out.length !== 'number' || out.length < 3) {
    throw new RangeError('gradient2d: out must have length >= 3');
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    throw new RangeError('gradient2d: invalid Periodic2');
  }
  const px = p.periodX;
  const py = p.periodY;
  x = wrap(x, px);
  y = wrap(y, py);
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;
  let x1 = fx + 1;
  let y1 = fy + 1;
  if (x1 === px) x1 = 0;
  if (y1 === py) y1 = 0;
  const x0 = fx | 0;
  const y0 = fy | 0;
  x1 |= 0;
  y1 |= 0;
  const h0 = hashSeed(seed32);
  const hx0 = hashLane(h0, x0);
  const hx1 = hashLane(h0, x1);
  const i00 = hashY(hx0, y0) >>> 24;
  const i10 = hashY(hx1, y0) >>> 24;
  const i01 = hashY(hx0, y1) >>> 24;
  const i11 = hashY(hx1, y1) >>> 24;
  const gx00 = GX[i00] as number;
  const gy00 = GY[i00] as number;
  const gx10 = GX[i10] as number;
  const gy10 = GY[i10] as number;
  const gx01 = GX[i01] as number;
  const gy01 = GY[i01] as number;
  const gx11 = GX[i11] as number;
  const gy11 = GY[i11] as number;
  const sx = tx - 1;
  const sy = ty - 1;
  const d00 = gx00 * tx + gy00 * ty;
  const d10 = gx10 * sx + gy10 * ty;
  const d01 = gx01 * tx + gy01 * sy;
  const d11 = gx11 * sx + gy11 * sy;
  const u = fade(tx);
  const v = fade(ty);
  const du = dfade(tx);
  const dv = dfade(ty);
  const a = d00 + u * (d10 - d00);
  const b = d01 + u * (d11 - d01);
  out[0] = clampUnit(a + v * (b - a));
  // a = d00 + u (d10 - d00); b likewise; n = a + v (b - a).
  const dax = gx00 + u * (gx10 - gx00) + du * (d10 - d00);
  const dbx = gx01 + u * (gx11 - gx01) + du * (d11 - d01);
  const day = gy00 + u * (gy10 - gy00);
  const dby = gy01 + u * (gy11 - gy01);
  out[1] = dax + v * (dbx - dax);
  out[2] = day + v * (dby - day) + dv * (b - a);
}
