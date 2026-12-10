// Pure leaf O'Neill Option B (3L+3W) & overflow-safe circumferential wrap helpers for `sim/survey`.
// Zero circular imports (depends only on `@arcward/core`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Retaining-wall seam margin on either edge of an Option B land strip (matches `sim/{gear,cairns,echo-stones,markings}`). */
export const SURVEY_OPTION_B_WINDOW_MARGIN = 0.04;

function isFinitePosCoords(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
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
export function resolveSurveyOptionBBandPairs(
  ring: Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return typeof ring.generator === 'string' &&
    ring.generator.trim().toLowerCase() === 'oneill-banded-v1'
    ? 3
    : 0;
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 * Uses modular `TILE_BASE_M` reduction so extreme `ts0`/`s` and non-quantised cylinders stay finite.
 */
export function wrapSurveyAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  if (Number.isInteger(tilesPerRing) && tilesPerRing > 0) {
    const wrappedTs0 = floorMod(pos.ts0, tilesPerRing);
    const wrappedS = floorMod(pos.s, circumferenceM);
    const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const sMod = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(floorMod(ts0Mod * TILE_BASE_M, circumferenceM) + sMod, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * Zero-allocation overflow-safe wrap of `pos` into `out` around `circumferenceM`.
 */
export function wrapSurveyPosInto(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  const target = out && typeof out === 'object' ? out : { ts0: 0, s: 0, u: 0, h: 0 };
  const wrappedAbsS = wrapSurveyAbsS(pos, circumferenceM);
  const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
  target.ts0 = ts0;
  target.s = wrappedAbsS - ts0 * TILE_BASE_M;
  target.u =
    pos && typeof pos === 'object' && !Array.isArray(pos) && Number.isFinite(pos.u) ? pos.u : 0;
  target.h =
    pos && typeof pos === 'object' && !Array.isArray(pos) && Number.isFinite(pos.h) ? pos.h : 0;
  return target;
}

/**
 * Normalizes a finite `RingPos` around `circumferenceM` without multiplying large `ts0` directly
 * by `TILE_BASE_M` before modulo reduction.
 */
export function normaliseSurveyPosSafe(pos: Readonly<RingPos>, circumferenceM: number): RingPos {
  return wrapSurveyPosInto(pos, circumferenceM, { ts0: 0, s: 0, u: 0, h: 0 });
}

/**
 * True when normalized circumferential coordinate `sNorm` (`[0, 1)`) falls inside an O'Neill
 * Option B transparent skylight window strip (`p >= 0.5 - margin || p < margin`).
 * Defaults to `margin = 0` (`p >= 0.5`) for exact far-arch transparent skylight geometry.
 */
export function isSurveySNormOnOptionBWindow(
  ring: Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>> | null | undefined,
  sNorm: number,
  margin = 0,
): boolean {
  if (!ring || !Number.isFinite(sNorm)) return false;
  const pairs = resolveSurveyOptionBBandPairs(ring);
  if (pairs <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.24, margin)) : 0;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`margin` defaults
 * to `0` for exact glass-bay geometry; pass `SURVEY_OPTION_B_WINDOW_MARGIN` for seam margin).
 */
export function isSurveyPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = 0,
): boolean {
  if (!ring || !isFinitePosCoords(pos)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const pairs = resolveSurveyOptionBBandPairs(ring);
  if (pairs <= 0) return false;
  const wrappedAbsS = wrapSurveyAbsS(pos, C);
  return isSurveySNormOnOptionBWindow(ring, wrappedAbsS / C, margin);
}

/**
 * Zero-allocation helper snapping an Option B glass-bay / seam-margin position onto the nearest
 * safe land-strip interior edge. Returns `true` if `out` was moved onto a safe land strip,
 * `false` if `pos` was already on safe land (still written normalized into `out`) or invalid.
 */
export function snapSurveyPosToLandStripInto(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  out: RingPos,
  margin = SURVEY_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFinitePosCoords(pos)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const pairs = resolveSurveyOptionBBandPairs(ring);
  const wrappedAbsS = wrapSurveyAbsS(pos, C);
  if (pairs <= 0) {
    const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
    out.ts0 = ts0;
    out.s = wrappedAbsS - ts0 * TILE_BASE_M;
    out.u = pos.u;
    out.h = pos.h;
    return false;
  }
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : SURVEY_OPTION_B_WINDOW_MARGIN;
  const periodM = C / pairs;
  const pairIdx = Math.floor(wrappedAbsS / periodM);
  const p = floorMod((wrappedAbsS / C) * pairs, 1);
  if (p >= safeMargin && p < 0.5 - safeMargin) {
    const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
    out.ts0 = ts0;
    out.s = wrappedAbsS - ts0 * TILE_BASE_M;
    out.u = pos.u;
    out.h = pos.h;
    return false;
  }
  const inset = Math.min(0.245, safeMargin + 0.01);
  let targetAbsS: number;
  if (p < safeMargin) {
    targetAbsS = floorMod((pairIdx + inset) * periodM, C);
  } else if (p < 0.75) {
    targetAbsS = floorMod((pairIdx + (0.5 - inset)) * periodM, C);
  } else {
    targetAbsS = floorMod((pairIdx + 1 + inset) * periodM, C);
  }
  const ts0 = Math.floor(targetAbsS / TILE_BASE_M);
  out.ts0 = ts0;
  out.s = targetAbsS - ts0 * TILE_BASE_M;
  out.u = pos.u;
  out.h = pos.h;
  return true;
}
