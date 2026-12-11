// How far a planting has grown: a pure function of its age and its fit (design 56, SC1, SC2).
import { clamp, smoothstep } from '@arcward/detmath';
import type { GroveExtent, GroveFit, GroveStage, Planting } from './types.ts';

const DAY_S = 86_400;
/** SC1: a stand of saplings after a real week. */
export const GROVE_SAPLING_S = 7 * DAY_S;
/** SC1: a perfect fit reaches its size limit in about a month. */
export const GROVE_FULL_S = 30 * DAY_S;
/** A plant is full size this long after the grove's edge reaches it. */
export const GROVE_MATURE_S = 30 * DAY_S;
/** SC2: the hard limit on a grove's radius, metres. No planting ever grows past it. */
export const GROVE_MAX_RADIUS_M = 96;
/** The patch the seeds were scattered over: a failing planting never leaves it. */
export const GROVE_PATCH_RADIUS_M = 8;
/** Below this fit a planting sprouts, struggles and dies back. */
export const GROVE_THRIVE_MIN_SCORE = 0.25;

const NOTHING: GroveExtent = {
  radiusM: 0,
  density: 0,
  limitRadiusM: 0,
  ageS: 0,
  stage: 'seeded',
};

/**
 * Radius and density of a planting at ring time `timeS` (seconds, the same clock as
 * `planting.plantedAtS`).
 *
 * A planting that suits its place (`score >= GROVE_THRIVE_MIN_SCORE`) spreads so that its
 * area grows steadily, reaching `GROVE_MAX_RADIUS_M * score` at `GROVE_FULL_S` and staying
 * there: only a perfect fit reaches the size limit. A planting that does not suit its place
 * sprouts in its seed patch and dies back to nothing by `GROVE_FULL_S`.
 */
export function groveExtent(planting: Planting, fit: GroveFit, timeS: number): GroveExtent {
  const ageS = timeS - (planting ? planting.plantedAtS : Number.NaN);
  if (!(ageS > 0) || !Number.isFinite(ageS)) return NOTHING;
  const score = Number.isFinite(fit?.score) ? clamp(fit.score, 0, 1) : 0;

  if (score < GROVE_THRIVE_MIN_SCORE) {
    const sprout = Math.sqrt(Math.min(1, ageS / GROVE_SAPLING_S));
    const alive = 1 - smoothstep(GROVE_SAPLING_S, GROVE_FULL_S, ageS);
    const density = (score / GROVE_THRIVE_MIN_SCORE) * 0.5 * alive;
    const failed = density <= 0;
    return {
      radiusM: failed ? 0 : GROVE_PATCH_RADIUS_M * sprout,
      density,
      limitRadiusM: GROVE_PATCH_RADIUS_M,
      ageS,
      stage: failed ? 'failed' : 'stunted',
    };
  }

  const limitRadiusM = GROVE_MAX_RADIUS_M * score;
  const radiusM = limitRadiusM * Math.sqrt(Math.min(1, ageS / GROVE_FULL_S));
  let stage: GroveStage;
  if (ageS < GROVE_SAPLING_S) stage = 'seeded';
  else if (ageS < GROVE_FULL_S) stage = 'saplings';
  else if (ageS < GROVE_FULL_S + GROVE_MATURE_S) stage = 'grove';
  else stage = 'mature';
  return { radiusM, density: score, limitRadiusM, ageS, stage };
}

/**
 * How grown the plant at `distM` from the grove's centre is, 0 (just sprouted) to 1 (full
 * size). The edge of the grove reaches a distance at a fixed time, and the plant there has
 * been growing since, so nothing ever moves or shrinks as the grove spreads.
 */
export function grovePlantGrowth(extent: GroveExtent, distM: number): number {
  if (!(extent.limitRadiusM > 0) || !(distM <= extent.radiusM)) return 0;
  const frac = distM / extent.limitRadiusM;
  const arrivedS = GROVE_FULL_S * frac * frac;
  return clamp((extent.ageS - arrivedS) / GROVE_MATURE_S, 0, 1);
}
