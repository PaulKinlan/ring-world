// Exact IEEE-754 scalar math, river flow normalization, and seam-safe RingPos geometry
// for hydro-skimmer physics (`model.ts`, Refs #173 Mechanic #5).
// Pure float64 arithmetic with zero banned transcendental/clock/random calls.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { HYDRO_SKIMMER_MIN_AXIS_CLEARANCE_M, type HydroSkimmerRingInput } from './types.ts';

const bitBuf = new ArrayBuffer(8);
const bitF64 = new Float64Array(bitBuf);
const bitI32 = new Int32Array(bitBuf);
const HI_WORD = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 1 : 0;
const LO_WORD = 1 - HI_WORD;
const SQRT_BIAS_HALF_HI = 0x1ff8_0000;

export const ZERO_RING_POS: Readonly<RingPos> = { ts0: 0, s: 0, u: 0, h: 0 };

export const CD_DISPLACEMENT_HULL = 0.055;
export const CD_PLANING_HULL = 0.032;
export const CD_FOIL_SUBMERGED = 0.022;
export const GLIDER_SINK_RATE_MPS = 1.4;

export function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

export function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

export function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Pure IEEE-754 bit-exact square root via binary64 exponent halving + 6 Newton-Raphson steps.
 * Zero BigInt allocations and zero banned transcendental calls.
 */
export function exactSkimmerSqrt(x: number): number {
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

/** Overflow-safe 2D Euclidean norm built strictly on `exactSkimmerSqrt`. */
export function exactSkimmerHypot2(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const m = Math.max(ax, bx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  return normZero(m * exactSkimmerSqrt(ra * ra + rb * rb));
}

/** Overflow-safe 3D Euclidean norm built strictly on `exactSkimmerSqrt`. */
export function exactSkimmerHypot3(a: number, b: number, c: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const cx = Math.abs(c);
  const m = Math.max(ax, bx, cx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  const rc = cx / m;
  return normZero(m * exactSkimmerSqrt(ra * ra + rb * rb + rc * rc));
}

/** Validates minimal structural `RingSpec` fields required by hydro-skimmer physics. */
export function isValidHydroSkimmerRing(
  spec: HydroSkimmerRingInput | null | undefined,
): spec is HydroSkimmerRingInput {
  return (
    !!spec &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > HYDRO_SKIMMER_MIN_AXIS_CLEARANCE_M &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG > 0
  );
}

/** Checks whether all 4 numeric fields of a `RingPos` are finite. */
export function isFiniteHydroSkimmerPos(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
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
 * Overflow-safe & `s = 0` seam-safe circumferential offset from `base` by `(deltaSM, deltaUM)`
 * into `out`, remaining finite even when `base.ts0 = 1e308`.
 */
export function offsetHydroSkimmerPosInPlace(
  base: Readonly<RingPos> | null | undefined,
  deltaSM: number,
  deltaUM: number,
  heightM: number,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!out || typeof out !== 'object') return out;
  const safeU =
    Number.isFinite(base?.u) && Number.isFinite(deltaUM) ? (base as RingPos).u + deltaUM : 0;
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  if (
    !isFiniteHydroSkimmerPos(base) ||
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

export function normalizeFlowDir(dirS?: number, dirU?: number): { s: number; u: number } {
  const rawS = Number.isFinite(dirS) ? (dirS as number) : -1;
  const rawU = Number.isFinite(dirU) ? (dirU as number) : 0;
  const len = exactSkimmerHypot2(rawS, rawU);
  if (!(len > 1e-9)) return { s: -1, u: 0 };
  return { s: rawS / len, u: rawU / len };
}
