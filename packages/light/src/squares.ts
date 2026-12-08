// Scheme A: shadow squares (design 02, plan section 9).
// An inner ring of `count` opaque plates at radius `plateRadiusM` orbits between the central
// star and the ring surface (radius `radiusM`). A plate casts an umbra when its apparent
// edges cover the star's angular disc [-alpha, +alpha] as seen from the ground.

import type { LightSample, RingSpec, ShadowPlates } from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt, floorMod, fract, smoothstep } from '@arcward/detmath';
import {
  HALF_PI,
  LIGHT_KIND_SQUARES,
  MIN_ALPHA_RAD,
  NIGHT_SKY_FLOOR,
  SQUARES_TWILIGHT_FACTOR,
  TWO_PI,
} from './constants.ts';

/** Length of one local day-night cycle in seconds: one plate passes per day. */
export function squaresDayLengthS(plates: ShadowPlates): number {
  return plates.periodS / plates.count;
}

/** Local day fraction in [0, 1): 0 = midnight (plate centre overhead), 0.5 = noon. */
export function squaresDayFractionAt(plates: ShadowPlates, sNorm: number, timeS: number): number {
  const dayS = plates.periodS / plates.count;
  const slotPhase0 = fract((plates.count * plates.phase) / TWO_PI + timeS / dayS);
  return fract(slotPhase0 - plates.count * sNorm);
}

/** Time in [0, dayLengthS) that puts the local clock at `fraction` (0 = midnight, 0.5 = noon). */
export function squaresTimeForDayFraction(
  plates: ShadowPlates,
  sNorm: number,
  fraction: number,
): number {
  const dayS = plates.periodS / plates.count;
  const cycleFrac = fract(fraction + plates.count * sNorm - (plates.count * plates.phase) / TWO_PI);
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
  if (phi >= HALF_PI) return HALF_PI;
  if (phi <= -HALF_PI) return -HALF_PI;
  const c = dcos(phi);
  if (c <= pOverR) return phi >= 0 ? HALF_PI : -HALF_PI;
  return datan2(pOverR * dsin(phi), 1 - pOverR * c);
}

/**
 * Exact dusk (or dawn) duration in seconds: time for a plate edge to sweep across the full
 * angular diameter 2 * star.angularRadiusRad of the star disc.
 */
export function squaresDuskDurationS(spec: RingSpec, plates: ShadowPlates): number {
  const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
  const pOverR = plates.plateRadiusM / spec.radiusM;
  const sinA = dsin(alpha);
  const ratio = sinA / pOverR;
  const phiEdge = ratio < 1 ? datan2(ratio, dsqrt(1 - ratio * ratio)) - alpha : HALF_PI - alpha;
  const omegaP = TWO_PI / plates.periodS;
  return (2 * phiEdge) / omegaP;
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
  const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
  const pOverR = plates.plateRadiusM / spec.radiusM;
  const halfLen = 0.5 * plates.angularLength;
  const slotAngle = TWO_PI / plates.count;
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

  const uOverR = u / spec.radiusM;
  const invLen = 1 / dsqrt(1 + uOverR * uOverR);
  out.sunDirLocal[0] = 0;
  out.sunDirLocal[1] = -uOverR * invLen + 0;
  out.sunDirLocal[2] = invLen;
  out.sunVisible = sunVisible;
  out.skyLight = skyLight;
  return out;
}

/** Packs shadow-squares light parameters into the 16-float uniform block. */
export function squaresPackUniforms(
  spec: RingSpec,
  plates: ShadowPlates,
  timeS: number,
  out: Float32Array,
): void {
  const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
  const dayS = plates.periodS / plates.count;
  // Reduce time phases modulo 1 / 2pi in float64 before writing float32 uniforms.
  const slotPhase0 = fract((plates.count * plates.phase) / TWO_PI + timeS / dayS);
  const plateRingAngle0 = floorMod(plates.phase + TWO_PI * fract(timeS / plates.periodS), TWO_PI);

  // light[0]: common header
  out[0] = LIGHT_KIND_SQUARES;
  out[1] = alpha;
  out[2] = (0.5 * spec.widthM) / spec.radiusM;
  out[3] = NIGHT_SKY_FLOOR;

  // light[1]: primary squares parameters
  out[4] = plates.count;
  out[5] = plates.plateRadiusM / spec.radiusM;
  out[6] = 0.5 * plates.angularLength;
  out[7] = slotPhase0;

  // light[2]: secondary / plate-ring helpers for the sky pass
  out[8] = TWO_PI / plates.count;
  out[9] = plateRingAngle0;
  out[10] = SQUARES_TWILIGHT_FACTOR * alpha;
  out[11] = 0;

  // light[3]: reserved
  out[12] = 0;
  out[13] = 0;
  out[14] = 0;
  out[15] = 0;
}
