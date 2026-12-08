// Survey query: cast against full-detail terrain up to the local tile range, falling back
// to float64 ring-cylinder intersection + coarse world function for the arch overhead (20).
import { absS, normalisePos, type RingPos, type RingSpec, type SurveyResult } from '@arcward/core';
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
 * Ray interval `[tStart, tEnd]` inside the ring's `[-halfW, +halfW]` band, clipped to
 * `[0, maxDistM]`, or `null` if the ray never enters the band within `maxDistM`.
 */
function bandRaySpan(
  u0: number,
  du: number,
  halfW: number,
  maxDistM: number,
): readonly [number, number] | null {
  if (Math.abs(du) <= 1e-12) {
    return Math.abs(u0) <= halfW ? [0, maxDistM] : null;
  }
  const tLo = (-halfW - u0) / du;
  const tHi = (halfW - u0) / du;
  const tStart = Math.max(0, Math.min(tLo, tHi));
  const tEnd = Math.min(maxDistM, Math.max(tLo, tHi));
  return tEnd > tStart ? [tStart, tEnd] : null;
}

/**
 * Runs one survey query from `view`:
 * 1. Casts against full-detail terrain (`raycastGround`) over the ray interval inside the
 *    ring's `[-widthM/2, +widthM/2]` band up to `groundSurveyRangeM`, so rays near or beyond
 *    a rim never hit extrapolated terrain outside the ring.
 * 2. If that misses, intersects the ray with the ring cylinder (`intersectRingArch`) and
 *    looks up `sampleCoarse` to identify the arch sector, material and distance.
 * 3. Otherwise reports open sky (`{ kind: 'sky' }`).
 */
export function surveyView(
  ctx: RingContext,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
): SurveyResult {
  const dir = viewDirection(view.yaw, view.pitch);
  const halfW = ctx.spec.widthM * 0.5;
  const span = bandRaySpan(view.pos.u, dir[1], halfW, groundSurveyRangeM(ctx.spec));
  if (span) {
    const [tStart, tEnd] = span;
    const startPos: RingPos =
      tStart > 0
        ? normalisePos(
            {
              ts0: view.pos.ts0,
              s: view.pos.s + dir[0] * tStart,
              u: Math.min(halfW, Math.max(-halfW, view.pos.u + dir[1] * tStart)),
              h: view.pos.h + dir[2] * tStart,
            },
            ctx.spec.circumferenceM,
          )
        : view.pos;
    const groundHit = raycastGround(ctx, startPos, dir, tEnd - tStart);
    if (groundHit.hit && Math.abs(groundHit.pos.u) <= halfW + 1e-6) {
      return {
        kind: 'ground',
        sector: sectorNameAt(ctx.spec, absS(groundHit.pos), groundHit.pos.u),
        material: groundHit.material,
        distanceM: tStart + groundHit.distM,
      };
    }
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
