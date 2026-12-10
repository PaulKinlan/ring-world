// Pure `@arcward/core`-only O'Neill Option B (3L+3W), airless vacuum/wrecked sterility,
// and overflow-safe circumferential wrap helpers for `packages/sim/src/inventory/`.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Retaining-wall seam margin on either edge of an Option B land strip. */
export const INVENTORY_OPTION_B_WINDOW_MARGIN = 0.04;
/** Air density threshold at or below which a ring is treated as airless vacuum (no native flora). */
export const INVENTORY_VACUUM_DENSITY_THRESHOLD = 0.005;

function isFiniteInvCoords(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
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
export function resolveInventoryOptionBBandPairs(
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
export function wrapInventoryAbsS(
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
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.5 - margin`
 * or `p < margin` when `margin > 0`). Defaults to `margin = 0` for exact glass-bay checks.
 */
export function isInventoryPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = 0,
): boolean {
  if (!ring || !isFiniteInvCoords(pos)) return false;
  const pairs = resolveInventoryOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.24, margin)) : 0;
  const wrappedAbsS = wrapInventoryAbsS(pos, C);
  const p = floorMod((wrappedAbsS / C) * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}

/**
 * True when `ring` is wrecked/dead or airless vacuum (`atmosphere.density <= 0.005`), where
 * living native flora cannot grow.
 */
export function isInventoryRingBarren(
  ring: Partial<Pick<RingSpec, 'condition' | 'atmosphere'>> | null | undefined,
): boolean {
  if (!ring) return false;
  if (ring.condition === 'wrecked') return true;
  const density = ring.atmosphere?.density;
  return (
    typeof density === 'number' &&
    Number.isFinite(density) &&
    density <= INVENTORY_VACUUM_DENSITY_THRESHOLD
  );
}
