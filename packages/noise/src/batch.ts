// Pure-TypeScript batch and tile evaluation for `@arcward/noise` (0 WASM, 0-ULP parity).
// Localizes gradient tables, xxHash32 lanes, and period wrapping inside one module so V8
// TurboFan inlines the inner pixel loops across both Node ESM and Vitest runs.
import { floorMod } from '@arcward/detmath';
import { type Octaves, validateOctaves, warp2SeedX, warp2SeedY } from './fractal.ts';
import { GX, GY } from './lattice.ts';

const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;
const TWO_52 = 4503599627370496;
const TWO_31 = 2147483648;
const MAX_OCTAVES = 32;

const gx = GX;
const gy = GY;

const hMainScratch = new Int32Array(MAX_OCTAVES);
const hWarpXScratch = new Int32Array(MAX_OCTAVES);
const hWarpYScratch = new Int32Array(MAX_OCTAVES);

function hashSeedLocal(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLaneLocal(h: number, v: number): number {
  let x = (h + Math.imul(v, P3)) | 0;
  x = (x << 17) | (x >>> 15);
  return Math.imul(x, P4);
}

function hashYLocal(h: number, y: number): number {
  let x = (h + Math.imul(y, P3)) | 0;
  x = (x << 17) | (x >>> 15);
  x = Math.imul(x, P4);
  x ^= x >>> 15;
  x = Math.imul(x, P2);
  x ^= x >>> 13;
  x = Math.imul(x, P3);
  x ^= x >>> 16;
  return x >>> 0;
}

function fillOctaveStarts(seed32: number, end: number, out: Int32Array): void {
  const base = hashSeedLocal(seed32 | 0);
  for (let i = 0; i < end; i++) {
    const octSeed = hashYLocal(hashLaneLocal(base, i), OCTAVE_TAG) | 0;
    out[i] = hashSeedLocal(octSeed);
  }
}

function wrapLocal(x: number, period: number): number {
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

function clampUnitLocal(v: number): number {
  // biome-ignore lint/complexity/useMathMinMax: branchless hot-path clamp matching fractal.ts
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

function evalFractalPoint(
  ridged: boolean,
  hBuf: Int32Array,
  xIn: number,
  yIn: number,
  firstPx: number,
  firstPy: number,
  gain: number,
  totalOctaves: number,
  start: number,
  end: number,
): number {
  let px = firstPx;
  let py = firstPy;
  let x = wrapLocal(xIn, px);
  let y = wrapLocal(yIn, py);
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
    const h0 = hBuf[i] as number;
    const hx0 = hashLaneLocal(h0, fx | 0);
    const hx1 = hashLaneLocal(h0, x1 | 0);
    const i00 = hashYLocal(hx0, fy | 0) >>> 24;
    const i10 = hashYLocal(hx1, fy | 0) >>> 24;
    const i01 = hashYLocal(hx0, y1 | 0) >>> 24;
    const i11 = hashYLocal(hx1, y1 | 0) >>> 24;
    const sx = tx - 1;
    const sy = ty - 1;
    const d00 = (gx[i00] as number) * tx + (gy[i00] as number) * ty;
    const d10 = (gx[i10] as number) * sx + (gy[i10] as number) * ty;
    const d01 = (gx[i01] as number) * tx + (gy[i01] as number) * sy;
    const d11 = (gx[i11] as number) * sx + (gy[i11] as number) * sy;
    const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
    const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
    const a = d00 + u * (d10 - d00);
    const b = d01 + u * (d11 - d01);
    const n = a + v * (b - a);
    if (ridged) {
      const r = 1 - (n < 0 ? -n : n);
      s += amp * (2 * r * r - 1);
    } else {
      s += amp * n;
    }
    norm += amp;
    amp *= gain;
    x *= 2;
    y *= 2;
    px *= 2;
    py *= 2;
  }
  for (let i = end; i < totalOctaves; i++) {
    norm += amp;
    amp *= gain;
  }
  return clampUnitLocal(s / norm);
}

function validateTileArgs(width: number, height: number, out?: Float64Array): number {
  if (!Number.isSafeInteger(width) || width < 0) {
    throw new RangeError(`invalid tile width ${width} (must be integer >= 0)`);
  }
  if (!Number.isSafeInteger(height) || height < 0) {
    throw new RangeError(`invalid tile height ${height} (must be integer >= 0)`);
  }
  const total = width * height;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError(`tile size ${width}x${height} exceeds safe integer limit`);
  }
  if (out !== undefined) {
    if (!(out instanceof Float64Array)) {
      throw new RangeError('output buffer must be a Float64Array');
    }
    if (out.length < total) {
      throw new RangeError(`output buffer length ${out.length} < tile size ${total}`);
    }
  }
  return total;
}

function fillTileCore(
  ridged: boolean,
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  outArg: Float64Array | undefined,
  octaveStart: number,
  octaveEnd: number,
): Float64Array {
  validateOctaves(o, octaveStart, octaveEnd);
  const total = validateTileArgs(width, height, outArg);
  const out = outArg ?? new Float64Array(total);
  if (total === 0) return out;
  fillOctaveStarts(seed32, octaveEnd, hMainScratch);
  const firstPx = o.firstPeriodX;
  const firstPy = o.firstPeriodY;
  const gain = o.gain;
  const octaves = o.octaves;
  let idx = 0;
  for (let iy = 0; iy < height; iy++) {
    const y = y0 + iy * dy;
    for (let ix = 0; ix < width; ix++) {
      out[idx++] = evalFractalPoint(
        ridged,
        hMainScratch,
        x0 + ix * dx,
        y,
        firstPx,
        firstPy,
        gain,
        octaves,
        octaveStart,
        octaveEnd,
      );
    }
  }
  return out;
}

/** Fills a row-major `width × height` regular grid with `fbm2`, bit-identical to scalar `fbm2`. */
export function fbm2Tile(
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return fillTileCore(false, seed32, x0, y0, dx, dy, width, height, o, out, octaveStart, end);
}

/** Fills a row-major `width × height` regular grid with `ridged2`, bit-identical to scalar `ridged2`. */
export function ridged2Tile(
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return fillTileCore(true, seed32, x0, y0, dx, dy, width, height, o, out, octaveStart, end);
}

function overlapsForward(src: Float64Array, dst: Float64Array): boolean {
  if (src.buffer !== dst.buffer || src.length <= 1) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + src.byteLength;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

function anyOverlapsForward(
  src: Float64Array,
  dst: Float64Array,
  outWx?: Float64Array,
  outWy?: Float64Array,
): boolean {
  return (
    overlapsForward(src, dst) ||
    (outWx !== undefined && overlapsForward(src, outWx)) ||
    (outWy !== undefined && overlapsForward(src, outWy))
  );
}

function evalBatchCore(
  ridged: boolean,
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  outArg: Float64Array | undefined,
  octaveStart: number,
  octaveEnd: number,
): Float64Array {
  validateOctaves(o, octaveStart, octaveEnd);
  if (!(xs instanceof Float64Array) || !(ys instanceof Float64Array)) {
    throw new RangeError('noise batch inputs must be Float64Arrays');
  }
  if (xs.length !== ys.length) {
    throw new RangeError(`input buffer lengths differ (${xs.length} !== ${ys.length})`);
  }
  const nTotal = xs.length;
  if (outArg !== undefined) {
    if (!(outArg instanceof Float64Array)) {
      throw new RangeError('output buffer must be a Float64Array');
    }
    if (outArg.length < nTotal) {
      throw new RangeError(`output buffer length ${outArg.length} < input length ${nTotal}`);
    }
  }
  const out = outArg ?? new Float64Array(nTotal);
  if (nTotal === 0) return out;
  fillOctaveStarts(seed32, octaveEnd, hMainScratch);
  const safeX = overlapsForward(xs, out) ? new Float64Array(xs) : xs;
  const safeY = overlapsForward(ys, out) ? new Float64Array(ys) : ys;
  const firstPx = o.firstPeriodX;
  const firstPy = o.firstPeriodY;
  const gain = o.gain;
  const octaves = o.octaves;
  for (let i = 0; i < nTotal; i++) {
    out[i] = evalFractalPoint(
      ridged,
      hMainScratch,
      safeX[i] as number,
      safeY[i] as number,
      firstPx,
      firstPy,
      gain,
      octaves,
      octaveStart,
      octaveEnd,
    );
  }
  return out;
}

/** Evaluates `fbm2` across arbitrary `(xs, ys)` coordinates, bit-identical to scalar `fbm2`. */
export function fbm2Batch(
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return evalBatchCore(false, seed32, xs, ys, o, out, octaveStart, end);
}

/** Evaluates `ridged2` across arbitrary `(xs, ys)` coordinates, bit-identical to scalar `ridged2`. */
export function ridged2Batch(
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return evalBatchCore(true, seed32, xs, ys, o, out, octaveStart, end);
}

function validateOptionalWarpOut(
  buf: Float64Array | undefined,
  needed: number,
  label: string,
): void {
  if (buf === undefined) return;
  if (!(buf instanceof Float64Array)) {
    throw new RangeError(`${label} must be a Float64Array`);
  }
  if (buf.length < needed) {
    throw new RangeError(`${label} length ${buf.length} < required ${needed}`);
  }
}

/** Evaluates domain-warped `warp2` across arbitrary coordinates, bit-identical to scalar `warp2`. */
export function warp2Batch(
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  strength: number,
  out?: Float64Array,
  outWx?: Float64Array,
  outWy?: Float64Array,
): Float64Array {
  const end = o && typeof o === 'object' ? o.octaves : Number.NaN;
  validateOctaves(o, 0, end);
  if (!Number.isFinite(strength)) {
    throw new RangeError(`warp2: invalid strength ${strength} (must be finite)`);
  }
  if (!(xs instanceof Float64Array) || !(ys instanceof Float64Array)) {
    throw new RangeError('noise batch inputs must be Float64Arrays');
  }
  if (xs.length !== ys.length) {
    throw new RangeError(`input buffer lengths differ (${xs.length} !== ${ys.length})`);
  }
  const nTotal = xs.length;
  validateOptionalWarpOut(out, nTotal, 'output buffer');
  validateOptionalWarpOut(outWx, nTotal, 'outWx buffer');
  validateOptionalWarpOut(outWy, nTotal, 'outWy buffer');
  const dst = out ?? new Float64Array(nTotal);
  if (nTotal === 0) return dst;

  const sx = anyOverlapsForward(xs, dst, outWx, outWy) ? new Float64Array(xs) : xs;
  const sy = anyOverlapsForward(ys, dst, outWx, outWy) ? new Float64Array(ys) : ys;
  fillOctaveStarts(seed32, end, hMainScratch);
  fillOctaveStarts(warp2SeedX(seed32), end, hWarpXScratch);
  fillOctaveStarts(warp2SeedY(seed32), end, hWarpYScratch);
  const firstPx = o.firstPeriodX;
  const firstPy = o.firstPeriodY;
  const gain = o.gain;
  for (let i = 0; i < nTotal; i++) {
    const x = wrapLocal(sx[i] as number, firstPx);
    const y = wrapLocal(sy[i] as number, firstPy);
    const wx =
      x +
      strength * evalFractalPoint(false, hWarpXScratch, x, y, firstPx, firstPy, gain, end, 0, end);
    const wy =
      y +
      strength * evalFractalPoint(false, hWarpYScratch, x, y, firstPx, firstPy, gain, end, 0, end);
    dst[i] = evalFractalPoint(false, hMainScratch, wx, wy, firstPx, firstPy, gain, end, 0, end);
    if (outWx) outWx[i] = wx;
    if (outWy) outWy[i] = wy;
  }
  return dst;
}

/** Fills a row-major `width × height` regular grid with `warp2`, bit-identical to scalar `warp2`. */
export function warp2Tile(
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  strength: number,
  out?: Float64Array,
  outWx?: Float64Array,
  outWy?: Float64Array,
): Float64Array {
  const end = o && typeof o === 'object' ? o.octaves : Number.NaN;
  validateOctaves(o, 0, end);
  if (!Number.isFinite(strength)) {
    throw new RangeError(`warp2: invalid strength ${strength} (must be finite)`);
  }
  if (!Number.isSafeInteger(width) || width < 0) {
    throw new RangeError(`invalid tile width ${width}`);
  }
  if (!Number.isSafeInteger(height) || height < 0) {
    throw new RangeError(`invalid tile height ${height}`);
  }
  const total = width * height;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError(`tile size ${width}x${height} exceeds safe integer`);
  }
  validateOptionalWarpOut(out, total, 'tile buffer');
  validateOptionalWarpOut(outWx, total, 'outWx buffer');
  validateOptionalWarpOut(outWy, total, 'outWy buffer');
  const dst = out ?? new Float64Array(total);
  if (total === 0) return dst;

  fillOctaveStarts(seed32, end, hMainScratch);
  fillOctaveStarts(warp2SeedX(seed32), end, hWarpXScratch);
  fillOctaveStarts(warp2SeedY(seed32), end, hWarpYScratch);
  const firstPx = o.firstPeriodX;
  const firstPy = o.firstPeriodY;
  const gain = o.gain;
  let idx = 0;
  for (let iy = 0; iy < height; iy++) {
    const rawY = y0 + iy * dy;
    for (let ix = 0; ix < width; ix++) {
      const x = wrapLocal(x0 + ix * dx, firstPx);
      const y = wrapLocal(rawY, firstPy);
      const wx =
        x +
        strength *
          evalFractalPoint(false, hWarpXScratch, x, y, firstPx, firstPy, gain, end, 0, end);
      const wy =
        y +
        strength *
          evalFractalPoint(false, hWarpYScratch, x, y, firstPx, firstPy, gain, end, 0, end);
      dst[idx] = evalFractalPoint(false, hMainScratch, wx, wy, firstPx, firstPy, gain, end, 0, end);
      if (outWx) outWx[idx] = wx;
      if (outWy) outWy[idx] = wy;
      idx++;
    }
  }
  return dst;
}
