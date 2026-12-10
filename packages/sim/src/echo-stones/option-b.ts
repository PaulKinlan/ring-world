// Pure leaf O'Neill Option B (3L+3W), vacuum & overflow-safe wrap helpers for `sim/echo-stones`.
// Zero circular imports (depends only on `@arcward/core`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Retaining-wall seam margin on either edge of an Option B land strip (matches `sim/gear` & `sim/cairns`). */
export const ECHO_STONE_OPTION_B_WINDOW_MARGIN = 0.04;

/** Atmosphere density at or below which acoustic propagation is silent vacuum (matches `@arcward/audio`). */
export const ECHO_STONE_VACUUM_DENSITY_THRESHOLD = 0.005;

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
export function resolveEchoStoneOptionBBandPairs(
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
 * True when `ring` lacks sufficient atmosphere to carry airborne acoustic resonance.
 */
export function isEchoStoneRingVacuum(
  ring: Partial<Pick<RingSpec, 'atmosphere'>> | null | undefined,
): boolean {
  const density = ring?.atmosphere?.density;
  if (density === undefined) return false;
  return !Number.isFinite(density) || density <= ECHO_STONE_VACUUM_DENSITY_THRESHOLD;
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 * Pre-wraps `pos.ts0` modulo `circumferenceM / TILE_BASE_M` so large tile indices never lose
 * sub-metre precision or overflow `f64`.
 */
export function wrapEchoStoneAbsS(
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
export function wrapEchoStonePosInto(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  const target = out && typeof out === 'object' ? out : { ts0: 0, s: 0, u: 0, h: 0 };
  const wrappedAbsS = wrapEchoStoneAbsS(pos, circumferenceM);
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
export function normaliseEchoStonePosSafe(pos: Readonly<RingPos>, circumferenceM: number): RingPos {
  return wrapEchoStonePosInto(pos, circumferenceM, { ts0: 0, s: 0, u: 0, h: 0 });
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.5 - margin`
 * or `p < margin` retaining-wall seam margin). Strictly `false` on open rings, Option A
 * cylinders, and non-finite positions.
 */
export function isEchoStonePosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = ECHO_STONE_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFinitePosCoords(pos)) return false;
  const pairs = resolveEchoStoneOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : ECHO_STONE_OPTION_B_WINDOW_MARGIN;
  const wrappedAbsS = wrapEchoStoneAbsS(pos, C);
  const f = wrappedAbsS / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/**
 * Zero-allocation helper snapping an Option B glass-bay / seam-margin position onto the nearest
 * safe land-strip interior edge. Returns `true` if `out` was moved onto a safe land strip,
 * `false` if `pos` was already on safe land (still written normalized into `out`) or invalid.
 */
export function snapEchoStonePosToLandStripInto(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  out: RingPos,
  margin = ECHO_STONE_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFinitePosCoords(pos)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const pairs = resolveEchoStoneOptionBBandPairs(ring);
  const wrappedAbsS = wrapEchoStoneAbsS(pos, C);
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
    : ECHO_STONE_OPTION_B_WINDOW_MARGIN;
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
