// Pure leaf O'Neill Option B (3L+3W), vacuum honesty & overflow-safe circumferential wrap helpers
// for `sim/soaring`. Zero circular imports (depends only on `@arcward/core`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

export const SOARING_OPTION_B_WINDOW_MARGIN = 0.04;
const SOARING_VACUUM_DENSITY_THRESHOLD = 0.08;

function isFinitePosCoords(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` with omitted/non-finite
 * `bands`), returning `0` on open Ringworlds and explicit Option A (`bands < 2`) cylinders.
 */
export function resolveSoaringOptionBBandPairs(
  ring: Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    if (rawBands < 2) return 0;
    const b = Math.floor(rawBands);
    return b % 2 === 0 ? Math.min(12, Math.floor(b / 2)) : Math.min(12, b);
  }
  return ring.generator === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * True when `ring` is an airless vacuum habitat (`atmosphere.density < 0.08`) where aerodynamic
 * sailplane lift and unpowered gliding are physically impossible.
 */
export function isSoaringRingVacuum(
  ring: Partial<Pick<RingSpec, 'atmosphere'>> | null | undefined,
): boolean {
  const density = ring?.atmosphere?.density;
  return (
    typeof density === 'number' &&
    Number.isFinite(density) &&
    density < SOARING_VACUUM_DENSITY_THRESHOLD
  );
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 * Pre-wraps `pos.ts0` modulo `circumferenceM / TILE_BASE_M` so extreme tile coordinates never
 * overflow `f64` before modulo reduction.
 */
export function wrapSoaringAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const tiles = circumferenceM / TILE_BASE_M;
  const wrappedTs0 = Number.isFinite(tiles) && tiles > 0 ? floorMod(pos.ts0, tiles) : pos.ts0;
  const wrappedS = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * Zero-allocation overflow-safe position wrapper into `out` around `circumferenceM`.
 * Sanitizes non-finite fields to `0` and pre-wraps `pos.ts0` modulo `circumferenceM / TILE_BASE_M`.
 */
export function wrapSoaringPosInto(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    out.ts0 = 0;
    out.s = 0;
    out.u = pos && Number.isFinite(pos.u) ? pos.u : 0;
    out.h = pos && Number.isFinite(pos.h) ? pos.h : 0;
    return out;
  }
  const wrappedAbsS = wrapSoaringAbsS(pos, circumferenceM);
  const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
  out.ts0 = ts0;
  out.s = wrappedAbsS - ts0 * TILE_BASE_M;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
  return out;
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent glass window strip (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings, Option A cylinders,
 * and non-finite positions.
 */
export function isSoaringPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = SOARING_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFinitePosCoords(pos)) return false;
  const pairs = resolveSoaringOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : SOARING_OPTION_B_WINDOW_MARGIN;
  const wrappedAbsS = wrapSoaringAbsS(pos, C);
  const f = wrappedAbsS / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/**
 * Zero-allocation O'Neill Option B landing-target safety snap: if `pos` sits on an Option B
 * transparent glass bay (or retaining-wall seam margin), writes the nearest safe Land Strip
 * landing point into `out` (preserving `u` and `h`) and returns `true`. Otherwise copies `pos`
 * into `out` and returns `false`.
 */
export function snapSoaringTargetToLandStripInto(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos>,
  out: RingPos,
  margin = SOARING_OPTION_B_WINDOW_MARGIN,
): boolean {
  out.ts0 = pos.ts0;
  out.s = pos.s;
  out.u = pos.u;
  out.h = pos.h;
  if (!ring || !isFinitePosCoords(pos)) return false;
  const pairs = resolveSoaringOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.2, margin))
    : SOARING_OPTION_B_WINDOW_MARGIN;
  const landMin = safeMargin + 0.02;
  const landMax = 0.5 - safeMargin - 0.02;
  const wrappedAbsS = wrapSoaringAbsS(pos, C);
  const phase = (wrappedAbsS / C) * pairs;
  const pairIndex = Math.floor(phase);
  const p = phase - pairIndex;
  if (p >= safeMargin && p < 0.5 - safeMargin) return false;

  let targetP: number;
  let targetPair = pairIndex;
  if (p < safeMargin) {
    targetP = landMin;
  } else if (p < 0.75) {
    targetP = landMax;
  } else {
    targetPair = (pairIndex + 1) % pairs;
    targetP = landMin;
  }
  const targetAbsS = floorMod(((targetPair + targetP) / pairs) * C, C);
  const targetTs0 = Math.floor(targetAbsS / TILE_BASE_M);
  out.ts0 = targetTs0;
  out.s = targetAbsS - targetTs0 * TILE_BASE_M;
  return true;
}
