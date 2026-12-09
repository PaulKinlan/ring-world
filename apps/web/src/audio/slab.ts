// Pure ring atmosphere slab thickness helper shared by audio ambience, soundscape, and caves.
import type { RingSpec } from '@arcward/core';

/**
 * Matches `ringAirThicknessM` in `packages/render/src/sky/geometry.ts` (not re-exported from
 * `@arcward/render`'s public root): scales as `1 / g`, capped to `95%` of `rimWallHeightM`, and
 * returns `0` for vacuum atmospheres (`density <= 0`).
 */
export function computeSlabThicknessM(
  spec: Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM'> | undefined,
  airThickness1GM: number,
): number {
  const baseAir = Number.isFinite(airThickness1GM) && airThickness1GM > 0 ? airThickness1GM : 0;
  if (!spec) return baseAir;
  if (!Number.isFinite(spec.atmosphere.density) || !(spec.atmosphere.density > 0)) return 0;
  const g = Number.isFinite(spec.gravityG) ? Math.max(0.1, spec.gravityG) : 1;
  const ideal = baseAir / g;
  const rimCap = Number.isFinite(spec.rimWallHeightM)
    ? Math.max(100, spec.rimWallHeightM * 0.95)
    : ideal;
  return Math.min(ideal, rimCap);
}
