// Pure `@arcward/core`-only O'Neill Option B (3L+3W) & overflow-safe circumferential wrap helpers
// for `packages/sim/src/journal/` (zero circular imports).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Retaining-wall seam margin on either edge of an Option B land strip. */
export const JOURNAL_OPTION_B_WINDOW_MARGIN = 0.04;

function isFiniteJournalCoords(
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
export function resolveJournalOptionBBandPairs(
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
export function wrapJournalAbsS(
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
 * Normalizes a finite `RingPos` around `circumferenceM` without multiplying large `ts0` directly
 * by `TILE_BASE_M` before modulo reduction.
 */
export function normaliseJournalPosSafe(pos: Readonly<RingPos>, circumferenceM: number): RingPos {
  const wrappedAbsS = wrapJournalAbsS(pos, circumferenceM);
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
 * or `p < margin` when `margin > 0`). Defaults to `margin = 0` for exact glass-bay checks.
 */
export function isJournalPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = 0,
): boolean {
  if (!ring || !isFiniteJournalCoords(pos)) return false;
  const pairs = resolveJournalOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.24, margin)) : 0;
  const wrappedAbsS = wrapJournalAbsS(pos, C);
  const p = floorMod((wrappedAbsS / C) * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}

/**
 * Zero-allocation helper snapping an Option B glass-bay / seam-margin position onto the nearest
 * safe land-strip interior edge. Returns `true` if `out` was moved onto safe land, `false` otherwise.
 */
export function snapJournalPosToLandStripInto(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  out: RingPos,
  margin = JOURNAL_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFiniteJournalCoords(pos)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const pairs = resolveJournalOptionBBandPairs(ring);
  const wrappedAbsS = wrapJournalAbsS(pos, C);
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
    : JOURNAL_OPTION_B_WINDOW_MARGIN;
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
