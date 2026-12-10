// Pure `@arcward/core`-only O'Neill Option B (3L+3W) & overflow-safe circumferential wrap helpers
// for `packages/sim/src/building/` (zero circular imports).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Retaining-wall seam margin on either edge of an Option B land strip (matches `sim/{cairns,echo-stones,markings,survey,artifacts,atlas}`). */
export const BUILDING_OPTION_B_WINDOW_MARGIN = 0.04;

function isFiniteBuildingCoords(
  pos: Readonly<RingPos> | null | undefined,
): pos is Readonly<RingPos> {
  return (
    pos != null &&
    typeof pos === 'object' &&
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
export function resolveBuildingOptionBBandPairs(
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
 * Pre-wraps `pos.ts0` modulo `circumferenceM / TILE_BASE_M` so large tile indices never lose
 * sub-metre precision or overflow `f64`.
 */
export function wrapBuildingAbsS(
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
 * Computes overflow-safe shortest signed circumferential delta from `a` to `b` in `[-C/2, C/2)`.
 */
export function wrapBuildingDeltaS(
  aTs0: number,
  aS: number,
  bTs0: number,
  bS: number,
  circumferenceM: number,
): number {
  if (
    !Number.isFinite(aTs0) ||
    !Number.isFinite(aS) ||
    !Number.isFinite(bTs0) ||
    !Number.isFinite(bS)
  ) {
    return 0;
  }
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return (bTs0 - aTs0) * TILE_BASE_M + (bS - aS);
  }
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const rawDTs0 = bTs0 - aTs0;
  const dTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(rawDTs0, tilesPerRing) : rawDTs0;
  const dS = floorMod(bS - aS, circumferenceM);
  const raw = dTs0 * TILE_BASE_M + dS;
  const half = circumferenceM * 0.5;
  const delta = floorMod(raw + half, circumferenceM) - half;
  return Number.isFinite(delta) ? delta : 0;
}

/**
 * Normalizes a finite `RingPos` around `circumferenceM` without multiplying large `ts0` directly
 * by `TILE_BASE_M` before modulo reduction.
 */
export function normaliseBuildingPosSafe(pos: Readonly<RingPos>, circumferenceM: number): RingPos {
  const wrappedAbsS = wrapBuildingAbsS(pos, circumferenceM);
  const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
  return {
    ts0,
    s: wrappedAbsS - ts0 * TILE_BASE_M,
    u: pos.u,
    h: pos.h,
  };
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.5 - margin`
 * or `p < margin` retaining-wall seam margin). Strictly `false` on open rings and Option A cylinders.
 */
export function isBuildingSiteOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = BUILDING_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFiniteBuildingCoords(pos)) return false;
  const pairs = resolveBuildingOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : BUILDING_OPTION_B_WINDOW_MARGIN;
  const wrappedAbsS = wrapBuildingAbsS(pos, C);
  const f = wrappedAbsS / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}
