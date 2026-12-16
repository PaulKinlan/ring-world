// Pure IEEE-754 exact arithmetic and ring-geometry validation for rim ascender physics.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  RIM_ASCENDER_MIN_AXIS_CLEARANCE_M,
  type RimAscenderRingInput,
  type RimWallSide,
} from './types.ts';

const bitBuf = new ArrayBuffer(8);
const bitF64 = new Float64Array(bitBuf);
const bitI32 = new Int32Array(bitBuf);
const HI_WORD = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 1 : 0;
const LO_WORD = 1 - HI_WORD;
const SQRT_BIAS_HALF_HI = 0x1ff8_0000;
export const LN2_HI = 0.6931471803691238;
export const LN2_LO = 1.9082149292705877e-10;
const INV_LN2 = Math.LOG2E;
const SQRT2 = Math.SQRT2;
const EXP_MAX_ARG = 709.782712893384;
const EXP_MIN_ARG = -745.1332191019412;

export function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

export function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function pow2Exact(expInt: number): number {
  bitI32[LO_WORD] = 0;
  bitI32[HI_WORD] = (expInt + 1023) << 20;
  return bitF64[0] ?? 1;
}

function scaleByPow2(value: number, expInt: number): number {
  if (expInt >= -1022 && expInt <= 1023) {
    return value * pow2Exact(expInt);
  }
  if (expInt < -1022) {
    const rem = expInt + 1022;
    if (rem < -54) return 0;
    return value * pow2Exact(-1022) * pow2Exact(rem);
  }
  const rem = expInt - 512;
  if (rem > 1023) return Number.POSITIVE_INFINITY;
  return value * pow2Exact(512) * pow2Exact(rem);
}

/**
 * Pure IEEE-754 bit-exact square root via binary64 exponent halving + 6 Newton-Raphson steps.
 * Converges to full 53-bit double precision across all positive finite floats with zero Math.sqrt.
 */
export function exactAscenderSqrt(x: number): number {
  if (!Number.isFinite(x) || x < 0) return Number.NaN;
  if (x === 0) return 0;
  let scaled = x;
  let postScale = 1;
  if (scaled < 1e-280) {
    scaled *= 1e150;
    scaled *= 1e150;
    postScale = 1e-150;
  } else if (scaled > 1e280) {
    scaled *= 1e-150;
    scaled *= 1e-150;
    postScale = 1e150;
  }
  bitF64[0] = scaled;
  const hi = bitI32[HI_WORD] ?? 0;
  bitI32[LO_WORD] = 0;
  bitI32[HI_WORD] = (hi >> 1) + SQRT_BIAS_HALF_HI;
  let y = bitF64[0] ?? 1;
  if (!(y > 0) || !Number.isFinite(y)) y = 1;
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  return normZero(y * postScale);
}

/** Overflow-safe 2D Euclidean norm built strictly on `exactAscenderSqrt`. */
export function exactAscenderHypot2(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const m = Math.max(ax, bx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  return normZero(m * exactAscenderSqrt(ra * ra + rb * rb));
}

/** Overflow-safe 3D Euclidean norm built strictly on `exactAscenderSqrt`. */
export function exactAscenderHypot3(a: number, b: number, c: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const cx = Math.abs(c);
  const m = Math.max(ax, bx, cx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  const rc = cx / m;
  return normZero(m * exactAscenderSqrt(ra * ra + rb * rb + rc * rc));
}

/**
 * Pure IEEE-754 deterministic `exp(x)` via Cody-Waite `ln(2)` range reduction,
 * 13-term Horner Taylor polynomial on `|r| <= ln(2)/2`, and exact binary64 exponent scaling.
 */
export function exactAscenderExp(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (x === Number.NEGATIVE_INFINITY || x <= EXP_MIN_ARG) return 0;
  if (x > EXP_MAX_ARG) return Number.POSITIVE_INFINITY;
  if (x === 0) return 1;

  const k = Math.round(x * INV_LN2);
  const r = x - k * LN2_HI - k * LN2_LO;
  const poly =
    1 +
    r *
      (1 +
        r *
          (0.5 +
            r *
              (1 / 6 +
                r *
                  (1 / 24 +
                    r *
                      (1 / 120 +
                        r *
                          (1 / 720 +
                            r *
                              (1 / 5040 +
                                r *
                                  (1 / 40320 +
                                    r *
                                      (1 / 362880 +
                                        r *
                                          (1 / 3628800 +
                                            r * (1 / 39916800 + r * (1 / 479001600))))))))))));
  const scaled = scaleByPow2(poly, k);
  return scaled === 0 ? 0 : scaled;
}

/**
 * Pure IEEE-754 deterministic natural logarithm `ln(x)` via binary64 exponent extraction
 * and 8-term odd series in `t = (m - 1) / (m + 1)` on `m in [sqrt(0.5), sqrt(2)]`.
 */
export function exactAscenderLn(x: number): number {
  if (Number.isNaN(x) || x < 0) return Number.NaN;
  if (x === 0) return Number.NEGATIVE_INFINITY;
  if (x === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (x === 1) return 0;

  let v = x;
  let expAdjust = 0;
  if (v < 1e-300) {
    v *= pow2Exact(64);
    expAdjust = -64;
  }
  bitF64[0] = v;
  const hi = bitI32[HI_WORD] ?? 0;
  let e = ((hi >>> 20) & 0x7ff) - 1023 + expAdjust;
  bitI32[HI_WORD] = (hi & 0x000f_ffff) | 0x3ff0_0000;
  let m = bitF64[0] ?? 1;
  if (m > SQRT2) {
    m *= 0.5;
    e += 1;
  }
  const t = (m - 1) / (m + 1);
  const t2 = t * t;
  const series =
    1 +
    t2 *
      (1 / 3 +
        t2 *
          (1 / 5 +
            t2 *
              (1 / 7 +
                t2 * (1 / 9 + t2 * (1 / 11 + t2 * (1 / 13 + t2 * (1 / 15 + t2 * (1 / 17))))))));
  return normZero(2 * t * series + e * LN2_HI + e * LN2_LO);
}

/** Validates the minimal structural `RingSpec` fields required by rim-ascender physics. */
export function isValidRimAscenderRing(
  spec: RimAscenderRingInput | null | undefined,
): spec is RimAscenderRingInput {
  return (
    !!spec &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > RIM_ASCENDER_MIN_AXIS_CLEARANCE_M &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG > 0 &&
    Number.isFinite(spec.rimWallHeightM) &&
    spec.rimWallHeightM > 0
  );
}

/** Checks whether all 4 numeric fields of a `RingPos` are finite. */
export function isFiniteRimAscenderPos(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Overflow-safe & `s = 0` seam-safe circumferential offset from `base` by `deltaSM` at `(uM, hM)`
 * into `out`, remaining finite even when `base.ts0 = 1e308`.
 */
export function offsetRimAscenderPosInPlace(
  base: Readonly<RingPos> | null | undefined,
  deltaSM: number,
  uM: number,
  hM: number,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!out || typeof out !== 'object') return out;
  const safeU = Number.isFinite(uM) ? uM : 0;
  const safeH = Number.isFinite(hM) ? hM : 0;
  if (
    !isFiniteRimAscenderPos(base) ||
    !Number.isFinite(deltaSM) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    out.ts0 = 0;
    out.s = 0;
    out.u = normZero(safeU);
    out.h = normZero(safeH);
    return out;
  }

  const tilesAround = circumferenceM / TILE_BASE_M;
  let absStartS: number;
  const directAbs = base.ts0 * TILE_BASE_M + base.s;
  if (Number.isFinite(directAbs)) {
    absStartS = floorMod(directAbs, circumferenceM);
  } else {
    const ts0Mod =
      Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(base.ts0, tilesAround) : 0;
    const tilePart = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
    const sPart = floorMod(base.s, circumferenceM);
    absStartS = floorMod(tilePart + sPart, circumferenceM);
  }

  const wrappedAbs = floorMod(absStartS + floorMod(deltaSM, circumferenceM), circumferenceM);
  const tileIdx = Math.floor(wrappedAbs / TILE_BASE_M);
  const localS = wrappedAbs - tileIdx * TILE_BASE_M;
  if (localS >= TILE_BASE_M || localS < 0) {
    const fixTile = tileIdx + Math.floor(localS / TILE_BASE_M);
    out.ts0 = normZero(
      Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(fixTile, tilesAround) : fixTile,
    );
    out.s = normZero(floorMod(localS, TILE_BASE_M));
  } else {
    out.ts0 = normZero(tileIdx);
    out.s = normZero(localS);
  }
  out.u = normZero(safeU);
  out.h = normZero(safeH);
  return out;
}

export function resolveRimWallU(widthM: number, rimSide: RimWallSide): number {
  return rimSide === 'south' ? -0.5 * widthM : 0.5 * widthM;
}

export function resolveSurfaceDensityScale(spec: RimAscenderRingInput): number {
  const raw = spec.atmosphere?.density;
  if (raw === undefined) return 1;
  return clamp(raw, 0, 10);
}
