// Pure leaf O'Neill Option B (3L+3W) & overflow-safe circumferential wrap helpers for `sim/gear`.
// Zero circular imports (depends only on `@arcward/core`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

const GEAR_OPTION_B_WINDOW_MARGIN = 0.04;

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
export function resolveGearOptionBBandPairs(
  ring:
    | (Pick<RingSpec, 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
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
export function wrapGearAbsS(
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
 * Normalizes a finite `RingPos` around `circumferenceM` without multiplying large `ts0` directly
 * by `TILE_BASE_M` before modulo reduction.
 */
export function normaliseGearPosSafe(pos: Readonly<RingPos>, circumferenceM: number): RingPos {
  const wrappedAbsS = wrapGearAbsS(pos, circumferenceM);
  const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
  const s = wrappedAbsS - ts0 * TILE_BASE_M;
  const safeU =
    pos && typeof pos === 'object' && !Array.isArray(pos) && Number.isFinite(pos.u) ? pos.u : 0;
  const safeH =
    pos && typeof pos === 'object' && !Array.isArray(pos) && Number.isFinite(pos.h) ? pos.h : 0;
  return { ts0, s, u: safeU, h: safeH };
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings, Option A cylinders,
 * and non-finite positions.
 */
export function isGearPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = GEAR_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFinitePosCoords(pos)) return false;
  const pairs = resolveGearOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : GEAR_OPTION_B_WINDOW_MARGIN;
  const wrappedAbsS = wrapGearAbsS(pos, C);
  const f = wrappedAbsS / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}
