// Angular snapping of a survey ray to the best notable feature within 2 degrees (20).
import { deltaPosS, type Feature, type RingPos, type RingSpec } from '@arcward/core';
import { hypot3, snapObjectCandidatesWasm } from './wasm/runtime.ts';

/** Angular cone half-angle within which the survey pointer snaps to a feature (degrees). */
export const SURVEY_SNAP_DEG = 2;
/** Angular cone half-angle in radians. */
export const SURVEY_SNAP_RAD = (SURVEY_SNAP_DEG * Math.PI) / 180;
const TAN_SURVEY_SNAP = Math.tan(SURVEY_SNAP_RAD);
/** Minimum and maximum query radius around the survey ground hit point (metres). */
const MIN_SURVEY_QUERY_M = 250;
const MAX_SURVEY_QUERY_M = 2_500;

/** Radius to query around a sample point at ray distance `distM` to cover the 2-degree snap cone with chord overlap when marching along the ray segment. */
export function surveySnapQueryRadiusM(hitDistM: number): number {
  const safeDist = Math.max(0, Number.isFinite(hitDistM) ? hitDistM : 0);
  return Math.max(
    MIN_SURVEY_QUERY_M,
    Math.min(MAX_SURVEY_QUERY_M, safeDist * TAN_SURVEY_SNAP * 1.5 + 140),
  );
}

/**
 * Picks the highest-scoring feature within `snapRad` (default 2 degrees) of unit ray `(origin, dir)`,
 * rejecting features occluded significantly past `hitDistM`. Ties break toward smaller angle,
 * closer distance, and lower `id` for complete determinism.
 */
export function snapFeatureOnRay(
  spec: RingSpec,
  origin: RingPos,
  dir: readonly [number, number, number],
  candidates: readonly Feature[],
  hitDistM?: number,
  snapRad = SURVEY_SNAP_RAD,
): Feature | null {
  if (!spec || !origin || !dir || !Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }
  const dirLen = hypot3(dir[0], dir[1], dir[2]);
  const C = spec.circumferenceM;
  if (
    !Number.isFinite(dirLen) ||
    !(dirLen > 0) ||
    !Number.isFinite(snapRad) ||
    snapRad < 0 ||
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(origin.ts0) ||
    !Number.isFinite(origin.s) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(origin.h)
  ) {
    return null;
  }
  const dx = dir[0] / dirLen;
  const dy = dir[1] / dirLen;
  const dz = dir[2] / dirLen;
  const cosLimit = Math.cos(Math.min(Math.PI, snapRad));
  const hasHitLimit = hitDistM !== undefined && Number.isFinite(hitDistM);
  if (candidates.length >= 24) {
    return snapObjectCandidatesWasm(
      candidates,
      origin.ts0,
      origin.s,
      origin.u,
      origin.h,
      dx,
      dy,
      dz,
      C,
      hasHitLimit,
      hasHitLimit ? (hitDistM as number) : 0,
      cosLimit,
    );
  }

  let best: Feature | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestCos = Number.NEGATIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < candidates.length; i++) {
    const f = candidates[i] as Feature | null | undefined;
    if (
      !f?.pos ||
      !Number.isFinite(f.score) ||
      !Number.isFinite(f.pos.ts0) ||
      !Number.isFinite(f.pos.s) ||
      !Number.isFinite(f.pos.u) ||
      !Number.isFinite(f.pos.h)
    ) {
      continue;
    }
    const ds = deltaPosS(origin, f.pos, C);
    const du = f.pos.u - origin.u;
    const dh = f.pos.h - origin.h;
    const dist = hypot3(ds, du, dh);
    if (!Number.isFinite(dist) || !(dist > 1e-3)) continue;
    const safeSizeM = Number.isFinite(f.sizeM) && f.sizeM > 0 ? f.sizeM : 0;
    if (hasHitLimit && dist > (hitDistM as number) + Math.max(safeSizeM, 25)) continue;
    const cosAngle = (ds / dist) * dx + (du / dist) * dy + (dh / dist) * dz;
    if (!(cosAngle >= cosLimit)) continue;

    if (
      best === null ||
      f.score > bestScore ||
      (f.score === bestScore &&
        (cosAngle > bestCos ||
          (cosAngle === bestCos && (dist < bestDist || (dist === bestDist && f.id < best.id)))))
    ) {
      best = f;
      bestScore = f.score;
      bestCos = cosAngle;
      bestDist = dist;
    }
  }
  return best;
}
