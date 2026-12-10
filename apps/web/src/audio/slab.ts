// Pure ring atmosphere slab thickness and overflow-safe circumferential wrap helpers
// shared by audio ambience, soundscape, stings, and caves.
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/**
 * Matches `ringAirThicknessM` in `packages/render/src/sky/geometry.ts` (not re-exported from
 * `@arcward/render`'s public root): scales as `1 / g`, capped to `95%` of `rimWallHeightM`, and
 * returns `0` for vacuum atmospheres (`density <= 0`).
 */
export function computeSlabThicknessM(
  spec: Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM'> | null | undefined,
  airThickness1GM: number,
): number {
  const baseAir = Number.isFinite(airThickness1GM) && airThickness1GM > 0 ? airThickness1GM : 0;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return baseAir;
  const density = spec.atmosphere?.density;
  if (typeof density !== 'number' || !Number.isFinite(density) || !(density > 0)) return 0;
  const g =
    typeof spec.gravityG === 'number' && Number.isFinite(spec.gravityG)
      ? Math.max(0.1, spec.gravityG)
      : 1;
  const ideal = baseAir / g;
  const rawRim =
    typeof spec.rimWallHeightM === 'number' && Number.isFinite(spec.rimWallHeightM)
      ? spec.rimWallHeightM * 0.95
      : Number.NaN;
  const rimCap = Number.isFinite(rawRim) ? Math.max(100, rawRim) : ideal;
  return Math.min(ideal, rimCap);
}

/**
 * Computes an overflow-safe circumferential coordinate in `[0, circumferenceM)` without
 * overflowing `pos.ts0 * TILE_BASE_M` at huge tile indices (`ts0 = 1e305`).
 */
export function wrapAudioAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    const raw = ts0 * TILE_BASE_M + s;
    if (!Number.isFinite(raw)) return 0;
    return raw === 0 ? 0 : raw;
  }
  const raw = absS({ ts0, s, u: 0, h: 0 });
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circumferenceM);
    return !Number.isFinite(wrapped) || wrapped === 0 ? 0 : wrapped;
  }
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(ts0, tilesPerRing) : 0;
  const wrappedS = floorMod(s, circumferenceM);
  const combined = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return !Number.isFinite(combined) || combined === 0 ? 0 : combined;
}
