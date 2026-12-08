// Survey query: cast against full-detail terrain up to the local tile range, falling back
// to float64 ring-cylinder intersection + coarse world function for the arch overhead (20).
import { absS, type RingSpec, type SurveyResult } from '@arcward/core';
import { type RingContext, raycastGround, sampleCoarse } from '@arcward/worldgen';
import type { View } from '../core/types.ts';
import { intersectRingArch, sectorNameAt, viewDirection } from './arch.ts';

/** Upper bound for local flat-frame ground raycasts (50 km). */
export const GROUND_SURVEY_MAX_M = 50_000;
/** Minimum local ground raycast range even on very small rings (2 km). */
export const GROUND_SURVEY_MIN_M = 2_000;

/**
 * Maximum distance for full-detail local terrain raycasting on a ring.
 * Capped to 1% of the ring radius (and at most 50 km) so rays on small/bishop rings hand
 * off to the curved cylinder intersection once ring curvature becomes significant.
 */
export function groundSurveyRangeM(spec: RingSpec): number {
  return Math.max(GROUND_SURVEY_MIN_M, Math.min(GROUND_SURVEY_MAX_M, spec.radiusM * 0.01));
}

/**
 * Runs one survey query from `view`:
 * 1. Casts against full-detail terrain (`raycastGround`) up to `groundSurveyRangeM`.
 * 2. If that misses, intersects the ray with the ring cylinder (`intersectRingArch`) and
 *    looks up `sampleCoarse` to identify the arch sector, material and distance.
 * 3. Otherwise reports open sky (`{ kind: 'sky' }`).
 */
export function surveyView(
  ctx: RingContext,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
): SurveyResult {
  const dir = viewDirection(view.yaw, view.pitch);
  const maxGroundM = groundSurveyRangeM(ctx.spec);
  const groundHit = raycastGround(ctx, view.pos, dir, maxGroundM);
  if (groundHit.hit) {
    return {
      kind: 'ground',
      sector: sectorNameAt(ctx.spec, absS(groundHit.pos), groundHit.pos.u),
      material: groundHit.material,
      distanceM: groundHit.distM,
    };
  }

  const archHit = intersectRingArch(ctx.spec, view.pos, dir);
  if (archHit) {
    const coarse = sampleCoarse(ctx, archHit.sNorm, archHit.uNorm);
    return {
      kind: 'arch',
      sector: sectorNameAt(ctx.spec, archHit.absSM, archHit.uM),
      material: coarse.material,
      distanceM: archHit.distanceM,
    };
  }

  return { kind: 'sky' };
}
