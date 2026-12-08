// Survey query: cast against full-detail terrain up to the local tile range, falling back
// to float64 ring-cylinder intersection + coarse world function for the arch overhead (20).
import {
  absS,
  normalisePos,
  type RingPos,
  type RingSpec,
  type SurveyResult,
  type Water,
  type WaterKind,
} from '@arcward/core';
import { type RingContext, raycastGround, sampleCoarse } from '@arcward/worldgen';
import type { View } from '../core/types.ts';
import { intersectRingArch, sectorNameAt, viewDirection } from './arch.ts';

/**
 * The water a survey ray lands on. Local mirror of the optional `SurveyResult.water` field
 * asked of the planning agent for `@arcward/core`; swap to the core type once it lands.
 */
export interface SurveyWater {
  kind: Exclude<WaterKind, 'none' | 'groundwater'>;
  /** Depth over the bed where the ray meets the surface, metres. */
  depthM: number;
}

/** A survey result that may carry the water the ray met (`?flags=sim-water`). */
export type SurveyResultWithWater = SurveyResult & { water?: SurveyWater };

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
  water?: Water | null,
): SurveyResultWithWater {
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
      const distanceM = tStart + groundHit.distM;
      const result: SurveyResultWithWater = {
        kind: 'ground',
        sector: sectorNameAt(ctx.spec, absS(groundHit.pos), groundHit.pos.u),
        material: groundHit.material,
        distanceM,
      };
      if (water) waterOnRay(ctx.spec, view.pos, dir, groundHit.pos, distanceM, water, result);
      return result;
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

function surfaceWater(
  water: Water,
  p: RingPos,
): { kind: SurveyWater['kind']; surfaceM: number; depthM: number } | null {
  const w = water.waterAt(p.ts0, p.s, p.u);
  if (w.kind === 'none' || w.kind === 'groundwater' || !(w.depthM > 0)) return null;
  return { kind: w.kind, surfaceM: w.surfaceM, depthM: w.depthM };
}

/**
 * If the ground the ray hit is under water, reports the water instead: where the ray
 * crosses the surface (distance to it, and depth there), or at the hit if that crossing is
 * dry (a ray that enters the water through a bank).
 */
function waterOnRay(
  spec: RingSpec,
  from: RingPos,
  dir: readonly [number, number, number],
  hitPos: RingPos,
  hitDistM: number,
  water: Water,
  out: SurveyResultWithWater,
): void {
  const atHit = surfaceWater(water, hitPos);
  if (!atHit) return;
  if (dir[2] < -1e-9) {
    const t = (atHit.surfaceM - from.h) / dir[2];
    if (t > 0 && t < hitDistM) {
      const p = normalisePos(
        { ts0: from.ts0, s: from.s + dir[0] * t, u: from.u + dir[1] * t, h: atHit.surfaceM },
        spec.circumferenceM,
      );
      const atSurface = surfaceWater(water, p);
      if (atSurface) {
        out.water = { kind: atSurface.kind, depthM: atSurface.depthM };
        out.distanceM = t;
        out.sector = sectorNameAt(spec, absS(p), p.u);
        return;
      }
    }
  }
  out.water = { kind: atHit.kind, depthM: atHit.depthM };
}
