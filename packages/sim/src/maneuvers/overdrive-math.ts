// Pure deterministic arithmetic, wrap helpers, and Option B band checks for craft maneuvers.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { CraftManeuverState } from './types.ts';

export const TWO_PI = Math.PI * 2;
export const HALF_PI = Math.PI * 0.5;
export const SHOCK_PULSE_DECAY_PER_S = 3.2;
export const VACUUM_AIR_THRESHOLD = 0.05;
export const VACUUM_BOOST_DRAIN_SCALE = 0.65;
export const GATE_RETRIGGER_LOCKOUT_S = 1.5;
export const GATE_MAX_SEGMENT_M = 2_500;
export const BARREL_ROLL_MIN_COMBO_SPEED_MPS = 20;

/** Retaining-wall seam margin on either edge of an Option B land strip. */
export const MANEUVER_OPTION_B_WINDOW_MARGIN = 0.04;

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` with omitted/non-finite
 * `bands`), returning `0` on open Ringworlds and explicit Option A (`bands < 2`) cylinders.
 */
export function resolveManeuverOptionBBandPairs(
  ring: Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return ring.generator === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 */
export function wrapManeuverAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : pos.ts0;
  const wrappedS = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * Overflow-safe shortest signed circumferential delta from `a` to `b` in `[-C/2, C/2)`.
 */
export function wrapManeuverDeltaS(
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return Number.NaN;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const rawDTs0 = b.ts0 - a.ts0;
  const dTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(rawDTs0, tilesPerRing) : rawDTs0;
  const dS = floorMod(b.s - a.s, circumferenceM);
  const half = circumferenceM * 0.5;
  return floorMod(dTs0 * TILE_BASE_M + dS + half, circumferenceM) - half;
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.5 - margin`
 * or `p < margin` when `margin > 0`). Defaults to `margin = 0` for exact glass-bay gate checks.
 */
export function isManeuverPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = 0,
): boolean {
  if (!ring || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const pairs = resolveManeuverOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.24, margin)) : 0;
  const wrappedAbsS = wrapManeuverAbsS(pos, C);
  const p = floorMod((wrappedAbsS / C) * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}

export function isValidManeuverState(
  state: CraftManeuverState | null | undefined,
): state is CraftManeuverState {
  return Boolean(
    state &&
      typeof state === 'object' &&
      state.overdrive &&
      state.aerobatic &&
      state.combo &&
      state.sonic,
  );
}

export function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function safeFinite(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return cleanZero(fallback);
  return cleanZero(value);
}

export function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return cleanZero(lo);
  return cleanZero(Math.min(Math.max(value, lo), hi));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0)) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return cleanZero(t * t * (3 - 2 * t));
}

/** Deterministic IEEE-754 exp(x) for x <= 0 matching `maneuvers-kernel.wat` bit-for-bit (< 2e-13 vs Math.exp). */
export function detExpNeg(x: number): number {
  if (x <= -708) return 0;
  if (x >= 0) return 1;
  const kf = Math.floor(x * Math.LOG2E + 0.5);
  const k = kf | 0;
  const r = x - kf * 0.6931471803691238 - kf * 1.9082146973659064e-10;
  let p = 2.755731922398589e-7;
  p = 0.0000027557319223985893 + r * p;
  p = 0.0000248015873015873 + r * p;
  p = 0.0001984126984126984 + r * p;
  p = 0.001388888888888889 + r * p;
  p = 0.008333333333333333 + r * p;
  p = 0.041666666666666664 + r * p;
  p = 0.16666666666666666 + r * p;
  p = 0.5 + r * p;
  p = 1 + r * p;
  p = 1 + r * p;
  return p * 2 ** k;
}

function detSinOct(t: number): number {
  const s2 = t * t;
  let p = 1.6059043836821613e-10;
  p = -2.505210838544172e-8 + s2 * p;
  p = 0.0000027557319223985893 + s2 * p;
  p = -0.0001984126984126984 + s2 * p;
  p = 0.008333333333333333 + s2 * p;
  p = -0.16666666666666666 + s2 * p;
  return t + t * (s2 * p);
}

/** Deterministic IEEE-754 sin(t) for t in [0, pi/2] matching `maneuvers-kernel.wat` bit-for-bit. */
export function detSinQ1(t: number): number {
  if (t <= 0.7853981633974483) return detSinOct(t);
  const s = detSinOct(HALF_PI - t);
  return Math.sqrt(Math.max(0, 1 - s * s));
}

/** Deterministic sin(u * 2pi) for u in [0, 1] matching `maneuvers-kernel.wat` bit-for-bit. */
export function detSin2Pi(u: number): number {
  const neg = u > 0.5;
  const w0 = neg ? u - 0.5 : u;
  const w = w0 <= 0.25 ? w0 : 0.5 - w0;
  const s = detSinQ1(w * TWO_PI);
  return neg ? -s : s;
}

/** Deterministic cos(u * 2pi) for u in [0, 1] matching `maneuvers-kernel.wat` bit-for-bit. */
export function detCos2Pi(u: number): number {
  const v = u + 0.25;
  return detSin2Pi(v - Math.floor(v));
}

/** Deterministic asin(x) for x in [0, 1] matching `maneuvers-kernel.wat` bit-for-bit (< 1e-13 vs Math.asin). */
export function detAsinUnit(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return HALF_PI;
  const adj = Math.sqrt(Math.max(0, 1 - x * x));
  const swap = x > adj;
  const t = swap ? adj / x : x / adj;
  let u: number;
  let off: number;
  if (t > 0.2679491924311227) {
    u = (t * 1.7320508075688772 - 1) / (t + 1.7320508075688772);
    off = 0.5235987755982989;
  } else {
    u = t;
    off = 0;
  }
  const u2 = u * u;
  let p = 0.058823529411764705;
  p = -0.06666666666666667 + u2 * p;
  p = 0.07692307692307693 + u2 * p;
  p = -0.09090909090909091 + u2 * p;
  p = 0.1111111111111111 + u2 * p;
  p = -0.14285714285714285 + u2 * p;
  p = 0.2 + u2 * p;
  p = -0.3333333333333333 + u2 * p;
  const ang = off + (u + u * (u2 * p));
  return swap ? HALF_PI - ang : ang;
}
