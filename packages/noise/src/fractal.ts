// Fractal sums of gradient noise over octaves whose periods double, so the ring wraps
// exactly at every octave (lacunarity is exactly 2, and scaling by 2 is exact).
//
// Octave ranges: every sum is normalised by the amplitude of ALL `o.octaves` octaves, and
// each octave adds its own term, so a sum over [0, n) equals the sum over [0, k) plus the
// sum over [k, n) (to rounding). A coarse tile can stop at the octaves it can show and a
// finer one add the rest on top (03 rule 3). For the same reason ridged2 does not weight
// an octave by the one before it (the Musgrave multifractal would make octaves depend on
// each other).

import { hashLane, hashSeed, hashY } from './hash.ts';
import { clampUnit, GX, GY, wrap } from './lattice.ts';

/**
 * Fractal parameters. Coordinates are in lattice cells of the first octave; octave i has
 * 2^i cells per first-octave cell and periods firstPeriodX * 2^i, firstPeriodY * 2^i.
 * A period of 0 does not wrap. firstPeriod * 2^(octaves - 1) should stay at or below 2^31,
 * the hash's lattice range; above it the lattice repeats every 2^32 cells.
 */
export interface Octaves {
  octaves: number;
  lacunarity: 2;
  /** Amplitude ratio from one octave to the next, usually 0.5. */
  gain: number;
  firstPeriodX: number;
  firstPeriodY: number;
}

/** Tag mixed into the seed of each octave, so octaves are independent ("octv"). */
const OCTAVE_TAG = 0x6f63_7476;
/** Tags for the two displacement fields of warp2 ("wrpx", "wrpy"). */
const WARP_X_TAG = 0x7772_7078;
const WARP_Y_TAG = 0x7772_7079;

/** The seed of octave i under seed32. */
function octaveSeed(seed32: number, i: number): number {
  return hashY(hashLane(hashSeed(seed32), i), OCTAVE_TAG) | 0;
}

/** Internal helper: derived displacement seeds for `warp2` (hoistable across batch/tile loops). */
export function warp2SeedX(seed32: number): number {
  return octaveSeed(seed32, WARP_X_TAG);
}

/** Internal helper: derived displacement seeds for `warp2` (hoistable across batch/tile loops). */
export function warp2SeedY(seed32: number): number {
  return octaveSeed(seed32, WARP_Y_TAG);
}

// Octave hash start states for recently used seeds, so a sum does not re-hash its seed
// once per octave when callers alternate across many fields (e.g. multi-province terrain
// blends and plant cover/clump layers, #365). A pure cache: outputs never depend on what
// it holds. One per worker, as every module is.
const CACHE_SET_BITS = 7;
const CACHE_SETS = 1 << CACHE_SET_BITS; // 128 sets, 2-way LRU -> 256 slots (O(1) lookup)
const CACHE_SEEDS = CACHE_SETS * 2;
const CACHE_SET_SHIFT = 32 - CACHE_SET_BITS;
const CACHE_OCTAVES = 32;
const SEED_HASH_MUL = 0x9e37_79b1;
/** Octave 32 would need a lattice of 2^32 cells or more, past the hash's range. */
export const MAX_OCTAVES = CACHE_OCTAVES;
const cacheKey = new Int32Array(CACHE_SEEDS);
const cacheFull = new Uint8Array(CACHE_SEEDS);
const cacheVictim = new Uint8Array(CACHE_SETS);
const cacheStart = new Int32Array(CACHE_SEEDS * CACHE_OCTAVES);
let lastSeed = 0;
let lastBase = -1;

/** Index into cacheStart of the first octave's hash start state for seed32. */
function octaveStarts(seed32: number): number {
  if (seed32 === lastSeed && lastBase >= 0) return lastBase;
  const set = Math.imul(seed32, SEED_HASH_MUL) >>> CACHE_SET_SHIFT;
  const s0 = set << 1;
  if (cacheKey[s0] === seed32 && cacheFull[s0] === 1) {
    const base = s0 * CACHE_OCTAVES;
    cacheVictim[set] = 1;
    lastSeed = seed32;
    lastBase = base;
    return base;
  }
  const s1 = s0 | 1;
  if (cacheKey[s1] === seed32 && cacheFull[s1] === 1) {
    const base = s1 * CACHE_OCTAVES;
    cacheVictim[set] = 0;
    lastSeed = seed32;
    lastBase = base;
    return base;
  }
  const way = cacheVictim[set] as number;
  const k = s0 | way;
  const base = k * CACHE_OCTAVES;
  for (let i = 0; i < CACHE_OCTAVES; i++) {
    cacheStart[base + i] = hashSeed(octaveSeed(seed32, i));
  }
  cacheKey[k] = seed32;
  cacheFull[k] = 1;
  cacheVictim[set] = way ^ 1;
  lastSeed = seed32;
  lastBase = base;
  return base;
}

export function validateOctaves(o: Octaves, start: number, end: number): void {
  if (!o || typeof o !== 'object' || Array.isArray(o)) {
    throw new RangeError('invalid Octaves object');
  }
  const n = o.octaves;
  if (
    !Number.isInteger(n) ||
    n < 1 ||
    n > MAX_OCTAVES ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > n
  ) {
    throw new RangeError(
      `invalid octave range [${start}, ${end}) for octaves=${n} (max ${MAX_OCTAVES})`,
    );
  }
  const gain = o.gain;
  if (!Number.isFinite(gain) || gain <= 0) {
    throw new RangeError(`invalid gain ${gain} (must be finite and > 0)`);
  }
  if (gain > 1 && n > 1) {
    let amp = 1;
    let norm = 0;
    for (let i = 0; i < n; i++) {
      norm += amp;
      amp *= gain;
    }
    if (!Number.isFinite(norm)) {
      throw new RangeError(`invalid gain ${gain} for octaves=${n} (amplitude sum overflows)`);
    }
  }
  const px = o.firstPeriodX;
  if (px !== 0 && (!Number.isInteger(px) || px < 1)) {
    throw new RangeError(`invalid firstPeriodX ${px} (must be 0 or integer >= 1)`);
  }
  const py = o.firstPeriodY;
  if (py !== 0 && (!Number.isInteger(py) || py < 1)) {
    throw new RangeError(`invalid firstPeriodY ${py} (must be 0 or integer >= 1)`);
  }
}

/**
 * Internal unchecked `fbm2` kernel for pre-validated callers (`warp2` and TS-fallback
 * batch/tile loops). Not exported from `@arcward/noise` public entry.
 */
export function fbm2Unchecked(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  start: number,
  end: number,
): number {
  let px = o.firstPeriodX;
  let py = o.firstPeriodY;
  x = wrap(x, px);
  y = wrap(y, py);
  const gain = o.gain;
  // norm: the total amplitude of all o.octaves octaves, summed as the loops go (a separate
  // loop is a chain of dependent multiplies, measurably slower).
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < start; i++) {
    norm += amp;
    amp *= gain;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
  }
  const base = octaveStarts(seed32 | 0);
  let s = 0;
  for (let i = start; i < end; i++) {
    // gradientKernel(octaveSeed(seed32, i), x, y, px, py), written out, and the loop is
    // repeated in ridged2 instead of shared: V8 inlines neither a kernel call nor a shared
    // loop here, and a call returning a double allocates. Measured in Node: about 700 ns
    // per 8-octave call through calls, about 160 ns written out (see the task log).
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const tx = x - fx;
    const ty = y - fy;
    let x1 = fx + 1;
    let y1 = fy + 1;
    if (x1 === px) x1 = 0;
    if (y1 === py) y1 = 0;
    const h0 = cacheStart[base + i] as number;
    const hx0 = hashLane(h0, fx | 0);
    const hx1 = hashLane(h0, x1 | 0);
    const i00 = hashY(hx0, fy | 0) >>> 24;
    const i10 = hashY(hx1, fy | 0) >>> 24;
    const i01 = hashY(hx0, y1 | 0) >>> 24;
    const i11 = hashY(hx1, y1 | 0) >>> 24;
    const sx = tx - 1;
    const sy = ty - 1;
    const d00 = (GX[i00] as number) * tx + (GY[i00] as number) * ty;
    const d10 = (GX[i10] as number) * sx + (GY[i10] as number) * ty;
    const d01 = (GX[i01] as number) * tx + (GY[i01] as number) * sy;
    const d11 = (GX[i11] as number) * sx + (GY[i11] as number) * sy;
    const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
    const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
    const a = d00 + u * (d10 - d00);
    const b = d01 + u * (d11 - d01);
    // Not clamped per octave: the clamp only removes rounding, so it is done once at the end.
    const n = a + v * (b - a);
    s += amp * n;
    norm += amp;
    amp *= gain;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
  }
  for (let i = end; i < o.octaves; i++) {
    norm += amp;
    amp *= gain;
  }
  return clampUnit(s / norm);
}

/**
 * Fractal Brownian motion: the sum of gradient noise octaves [octaveStart, octaveEnd),
 * octave i weighted gain^i, divided by the total weight of all `o.octaves` octaves. The full
 * range is in [-1, 1]; a partial range is that range's share of it.
 */
export function fbm2(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  octaveStart = 0,
  octaveEnd?: number,
): number {
  const start = octaveStart;
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  validateOctaves(o, start, end);
  return fbm2Unchecked(seed32, x, y, o, start, end);
}

/**
 * Internal unchecked `ridged2` kernel for pre-validated TS-fallback batch/tile callers.
 * Not exported from `@arcward/noise` public entry.
 */
export function ridged2Unchecked(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  start: number,
  end: number,
): number {
  let px = o.firstPeriodX;
  let py = o.firstPeriodY;
  x = wrap(x, px);
  y = wrap(y, py);
  const gain = o.gain;
  // norm: the total amplitude of all o.octaves octaves, summed as the loops go (a separate
  // loop is a chain of dependent multiplies, measurably slower).
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < start; i++) {
    norm += amp;
    amp *= gain;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
  }
  const base = octaveStarts(seed32 | 0);
  let s = 0;
  for (let i = start; i < end; i++) {
    // The same octave as fbm2 (see there).
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const tx = x - fx;
    const ty = y - fy;
    let x1 = fx + 1;
    let y1 = fy + 1;
    if (x1 === px) x1 = 0;
    if (y1 === py) y1 = 0;
    const h0 = cacheStart[base + i] as number;
    const hx0 = hashLane(h0, fx | 0);
    const hx1 = hashLane(h0, x1 | 0);
    const i00 = hashY(hx0, fy | 0) >>> 24;
    const i10 = hashY(hx1, fy | 0) >>> 24;
    const i01 = hashY(hx0, y1 | 0) >>> 24;
    const i11 = hashY(hx1, y1 | 0) >>> 24;
    const sx = tx - 1;
    const sy = ty - 1;
    const d00 = (GX[i00] as number) * tx + (GY[i00] as number) * ty;
    const d10 = (GX[i10] as number) * sx + (GY[i10] as number) * ty;
    const d01 = (GX[i01] as number) * tx + (GY[i01] as number) * sy;
    const d11 = (GX[i11] as number) * sx + (GY[i11] as number) * sy;
    const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
    const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
    const a = d00 + u * (d10 - d00);
    const b = d01 + u * (d11 - d01);
    // Not clamped per octave: the clamp only removes rounding, so it is done once at the end.
    const n = a + v * (b - a);
    const r = 1 - (n < 0 ? -n : n);
    s += amp * (2 * r * r - 1);
    norm += amp;
    amp *= gain;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
  }
  for (let i = end; i < o.octaves; i++) {
    norm += amp;
    amp *= gain;
  }
  return clampUnit(s / norm);
}

/**
 * Ridged noise: each octave is 2 (1 - |n|)^2 - 1, sharp crests where the noise crosses
 * zero, weighted and normalised as fbm2. Full range in [-1, 1].
 */
export function ridged2(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  octaveStart = 0,
  octaveEnd?: number,
): number {
  const start = octaveStart;
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  validateOctaves(o, start, end);
  return ridged2Unchecked(seed32, x, y, o, start, end);
}

/** Default C2 smooth-abs corner radius `k` for `smoothRidged2` (`sqrt(n^2 + k^2) - k`). */
export const DEFAULT_SMOOTH_RIDGE_K = 0.14;

/**
 * Internal unchecked `smoothRidged2` kernel for pre-validated batch/tile callers.
 * Replaces the C0 `|n|` cusp with C2 smooth-abs `sqrt(n*n + k*k) - k` (falling back
 * bit-for-bit to `|n|` when `smoothness === 0`). Not exported from `@arcward/noise` public entry.
 */
export function smoothRidged2Unchecked(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  start: number,
  end: number,
  smoothness = DEFAULT_SMOOTH_RIDGE_K,
): number {
  let px = o.firstPeriodX;
  let py = o.firstPeriodY;
  x = wrap(x, px);
  y = wrap(y, py);
  const gain = o.gain;
  const kk = smoothness * smoothness;
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < start; i++) {
    norm += amp;
    amp *= gain;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
  }
  const base = octaveStarts(seed32 | 0);
  let s = 0;
  for (let i = start; i < end; i++) {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const tx = x - fx;
    const ty = y - fy;
    let x1 = fx + 1;
    let y1 = fy + 1;
    if (x1 === px) x1 = 0;
    if (y1 === py) y1 = 0;
    const h0 = cacheStart[base + i] as number;
    const hx0 = hashLane(h0, fx | 0);
    const hx1 = hashLane(h0, x1 | 0);
    const i00 = hashY(hx0, fy | 0) >>> 24;
    const i10 = hashY(hx1, fy | 0) >>> 24;
    const i01 = hashY(hx0, y1 | 0) >>> 24;
    const i11 = hashY(hx1, y1 | 0) >>> 24;
    const sx = tx - 1;
    const sy = ty - 1;
    const d00 = (GX[i00] as number) * tx + (GY[i00] as number) * ty;
    const d10 = (GX[i10] as number) * sx + (GY[i10] as number) * ty;
    const d01 = (GX[i01] as number) * tx + (GY[i01] as number) * sy;
    const d11 = (GX[i11] as number) * sx + (GY[i11] as number) * sy;
    const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
    const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
    const a = d00 + u * (d10 - d00);
    const b = d01 + u * (d11 - d01);
    const n = a + v * (b - a);
    const absN = smoothness > 0 ? Math.sqrt(n * n + kk) - smoothness : n < 0 ? -n : n;
    const r = 1 - absN;
    s += amp * (2 * r * r - 1);
    norm += amp;
    amp *= gain;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
  }
  for (let i = end; i < o.octaves; i++) {
    norm += amp;
    amp *= gain;
  }
  return clampUnit(s / norm);
}

/**
 * C2-smooth ridged noise: replaces `1 - |n|` with `1 - (sqrt(n^2 + k^2) - k)` so ridge
 * crests have continuous curvature (`r'(0) = 0`) instead of C0 pyramid cusps. Additive across
 * octave ranges and periodic like `ridged2`. Full range in `[-1, 1]`.
 */
export function smoothRidged2(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  octaveStart = 0,
  octaveEnd?: number,
  smoothness = DEFAULT_SMOOTH_RIDGE_K,
): number {
  const start = octaveStart;
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  validateOctaves(o, start, end);
  if (typeof smoothness !== 'number' || !Number.isFinite(smoothness) || smoothness < 0) {
    throw new RangeError(`smoothRidged2: invalid smoothness ${smoothness} (must be finite >= 0)`);
  }
  return smoothRidged2Unchecked(seed32, x, y, o, start, end, smoothness);
}

/**
 * Internal unchecked `warp2` kernel for pre-validated callers with hoisted displacement seeds.
 * Not exported from `@arcward/noise` public entry.
 */
export function warp2Unchecked(
  seed32: number,
  seedX: number,
  seedY: number,
  x: number,
  y: number,
  o: Octaves,
  strength: number,
  out: Float64Array,
): void {
  const octaves = o.octaves;
  x = wrap(x, o.firstPeriodX);
  y = wrap(y, o.firstPeriodY);
  const wx = x + strength * fbm2Unchecked(seedX, x, y, o, 0, octaves);
  const wy = y + strength * fbm2Unchecked(seedY, x, y, o, 0, octaves);
  out[0] = fbm2Unchecked(seed32, wx, wy, o, 0, octaves);
  out[1] = wx;
  out[2] = wy;
}

/**
 * Domain-warped fbm. Two independent fbm fields displace the point by up to `strength`
 * first-octave cells, and fbm is read there. Writes out[0] = the warped value in [-1, 1],
 * out[1], out[2] = the warped point (x and y reduced to the first period on wrapping axes,
 * then displaced), for reading other layers at the same warped place. `out` needs length 3.
 */
export function warp2(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  strength: number,
  out: Float64Array,
): void {
  if (!out || typeof out.length !== 'number' || out.length < 3) {
    throw new RangeError('warp2: out must have length >= 3');
  }
  validateOctaves(o, 0, o && typeof o === 'object' ? o.octaves : Number.NaN);
  if (!Number.isFinite(strength)) {
    throw new RangeError(`warp2: invalid strength ${strength} (must be finite)`);
  }
  warp2Unchecked(
    seed32,
    octaveSeed(seed32, WARP_X_TAG),
    octaveSeed(seed32, WARP_Y_TAG),
    x,
    y,
    o,
    strength,
    out,
  );
}
