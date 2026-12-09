// Scheme A: shadow squares (design 02, plan section 9).
// An inner ring of `count` opaque plates at radius `plateRadiusM` orbits between the central
// star and the ring surface (radius `radiusM`). A plate casts an umbra when its apparent
// edges cover the star's angular disc [-alpha, +alpha] as seen from the ground.

import type { LightSample, RingSpec, ShadowPlates } from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt, floorMod, smoothstep } from '@arcward/detmath';
import {
  HALF_PI,
  LIGHT_KIND_SQUARES,
  NIGHT_SKY_FLOOR,
  SQUARES_TWILIGHT_FACTOR,
  TWO_PI,
} from './constants.ts';
import {
  safeAlphaRad,
  safeDayFrac,
  safeF32Ratio,
  safeFinite,
  safeFract,
  safeHalfWidthOverR,
  safeNonNeg,
  safePositive,
  safeRadiusM,
  safeRatio,
  writeLocalSunDir,
} from './sanitize.ts';
import { evalSquaresLightWasmInto } from './wasm/runtime.ts';

/** Length of one local day-night cycle in seconds: one plate passes per day. */
export function squaresDayLengthS(plates: ShadowPlates): number {
  if (
    !Number.isFinite(plates.periodS) ||
    plates.periodS <= 0 ||
    !Number.isFinite(plates.count) ||
    plates.count <= 0
  ) {
    return 0;
  }
  return safeRatio(plates.periodS, plates.count, 0);
}

/** Local day fraction in [0, 1): 0 = midnight (plate centre overhead), 0.5 = noon. */
export function squaresDayFractionAt(plates: ShadowPlates, sNorm: number, timeS: number): number {
  const dayS = squaresDayLengthS(plates);
  const safeS = safeFinite(sNorm, 0);
  const safePhase = safeFinite(plates.phase, 0);
  if (dayS <= 0) {
    return safeFract(safePhase / TWO_PI);
  }
  const slotPhase0 = safeFract((plates.count * safePhase) / TWO_PI + safeFinite(timeS, 0) / dayS);
  return safeFract(slotPhase0 - plates.count * safeS);
}

/** Time in [0, dayLengthS) that puts the local clock at `fraction` (0 = midnight, 0.5 = noon). */
export function squaresTimeForDayFraction(
  plates: ShadowPlates,
  sNorm: number,
  fraction: number,
): number {
  const dayS = squaresDayLengthS(plates);
  if (dayS <= 0) return 0;
  const count = safePositive(plates.count, 1);
  const cycleFrac = safeFract(
    safeFinite(fraction, 0) +
      count * safeFinite(sNorm, 0) -
      (count * safeFinite(plates.phase, 0)) / TWO_PI,
  );
  return cycleFrac * dayS;
}

/**
 * Exact apparent angle (rad) of a plate edge at relative azimuth `phi` on the plate ring
 * (dimensionless radius `pOverR = plateRadiusM / radiusM`), as seen from the ring surface
 * relative to the star at the ring's centre.
 *
 * Beyond the plate ring's tangent limb (`cos(phi) <= pOverR` or `|phi| >= pi/2`), the edge
 * lies behind the plate ring's silhouette, strictly outside the star disc on the `sign(phi)` side.
 */
export function plateEdgeAngle(phi: number, pOverR: number): number {
  if (Number.isNaN(phi)) return 0;
  if (phi >= HALF_PI) return HALF_PI;
  if (phi <= -HALF_PI) return -HALF_PI;
  const safeRatio = safeNonNeg(pOverR);
  const c = dcos(phi);
  if (c <= safeRatio) return phi >= 0 ? HALF_PI : -HALF_PI;
  return datan2(safeRatio * dsin(phi), 1 - safeRatio * c);
}

/**
 * Exact dusk (or dawn) duration in seconds: time for a plate edge to sweep across the full
 * angular diameter 2 * star.angularRadiusRad of the star disc.
 */
export function squaresDuskDurationS(spec: RingSpec, plates: ShadowPlates): number {
  const periodS = safePositive(plates.periodS, 0);
  if (periodS <= 0) return 0;
  const alpha = safeAlphaRad(spec?.star?.angularRadiusRad ?? 0);
  const pOverR = safeNonNeg(plates.plateRadiusM) / safeRadiusM(spec.radiusM);
  const sinA = dsin(alpha);
  const ratio = pOverR > 0 ? sinA / pOverR : Number.POSITIVE_INFINITY;
  const phiEdge =
    ratio < 1
      ? Math.max(0, datan2(ratio, dsqrt(Math.max(0, 1 - ratio * ratio))) - alpha)
      : Math.max(0, HALF_PI - alpha);
  const omegaP = TWO_PI / periodS;
  return omegaP > 0 ? safeRatio(2 * phiEdge, omegaP, 0) : 0;
}

/** Pure TypeScript fallback evaluator for Scheme A shadow-squares lighting (#1599). */
export function squaresLightIntoTs(
  spec: RingSpec,
  plates: ShadowPlates,
  sNorm: number,
  u: number,
  timeS: number,
  out: LightSample,
): LightSample {
  const alpha = safeAlphaRad(spec?.star?.angularRadiusRad ?? 0);
  const radiusM = safeRadiusM(spec.radiusM);
  const pOverR = safeNonNeg(plates.plateRadiusM) / radiusM;
  const halfLen = 0.5 * safeNonNeg(plates.angularLength);
  const count = safePositive(plates.count, 1);
  const slotAngle = TWO_PI / count;
  const f = squaresDayFractionAt(plates, sNorm, timeS);
  const signedSlot = f >= 0.5 ? f - 1 : f;
  const delta = signedSlot * slotAngle;

  const betaMinus = plateEdgeAngle(delta - halfLen, pOverR);
  const betaPlus = plateEdgeAngle(delta + halfLen, pOverR);

  const covered = smoothstep(-alpha, alpha, betaPlus) - smoothstep(-alpha, alpha, betaMinus);
  const sunVisible = clamp(1 - covered, 0, 1);

  const twHalf = SQUARES_TWILIGHT_FACTOR * alpha;
  const twCovered = smoothstep(-twHalf, twHalf, betaPlus) - smoothstep(-twHalf, twHalf, betaMinus);
  const twVisible = clamp(1 - twCovered, 0, 1);
  const skyLight = NIGHT_SKY_FLOOR + (1 - NIGHT_SKY_FLOOR) * (0.7 * sunVisible + 0.3 * twVisible);

  writeLocalSunDir(0, u, radiusM, 1, out.sunDirLocal);
  out.sunVisible = sunVisible;
  out.skyLight = skyLight;
  return out;
}

/** Evaluates shadow-squares light into `out` without allocating. */
export function squaresLightInto(
  spec: RingSpec,
  plates: ShadowPlates,
  sNorm: number,
  u: number,
  timeS: number,
  out: LightSample,
): LightSample {
  if (evalSquaresLightWasmInto(spec, sNorm, u, timeS, out.sunDirLocal, out)) {
    return out;
  }
  return squaresLightIntoTs(spec, plates, sNorm, u, timeS, out);
}

/** Packs shadow-squares light parameters into the 16-float uniform block. */
export function squaresPackUniforms(
  spec: RingSpec,
  plates: ShadowPlates,
  timeS: number,
  out: Float32Array,
): void {
  const alpha = safeAlphaRad(spec?.star?.angularRadiusRad ?? 0);
  const radiusM = safeRadiusM(spec.radiusM);
  const count = safePositive(plates.count, 1);
  const periodS = safePositive(plates.periodS, 0);
  const safePhase = safeFinite(plates.phase, 0);
  const safeTime = safeFinite(timeS, 0);
  // Reduce time phases modulo 1 / 2pi in float64 before writing float32 uniforms.
  const dayS = periodS > 0 ? safeRatio(periodS, count, 0) : 0;
  const slotPhase0 =
    dayS > 0
      ? safeFract((count * safePhase) / TWO_PI + safeTime / dayS)
      : safeFract((count * safePhase) / TWO_PI);
  const plateRingAngle0 = floorMod(safePhase + TWO_PI * safeDayFrac(safeTime, periodS, 0), TWO_PI);

  // light[0]: common header
  out[0] = LIGHT_KIND_SQUARES;
  out[1] = alpha;
  out[2] = safeHalfWidthOverR(spec);
  out[3] = NIGHT_SKY_FLOOR;

  // light[1]: primary squares parameters
  out[4] = safeF32Ratio(count, 1, 1);
  out[5] = safeF32Ratio(safeNonNeg(plates.plateRadiusM), radiusM, 0);
  out[6] = safeF32Ratio(0.5 * safeNonNeg(plates.angularLength), 1, 0);
  out[7] = slotPhase0;

  // light[2]: secondary / plate-ring helpers for the sky pass
  out[8] = safeF32Ratio(TWO_PI, count, 0);
  out[9] = Number.isFinite(plateRingAngle0) ? plateRingAngle0 : 0;
  out[10] = SQUARES_TWILIGHT_FACTOR * alpha;
  out[11] = 0;

  // light[3]: reserved
  out[12] = 0;
  out[13] = 0;
  out[14] = 0;
  out[15] = 0;
}
