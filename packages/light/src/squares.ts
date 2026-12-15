// Scheme A: shadow squares (design 02, plan section 9).
// An inner ring of `count` opaque plates at radius `plateRadiusM` orbits between the central
// star and the ring surface (radius `radiusM`). A plate casts an umbra when its apparent
// edges cover the star's angular disc [-alpha, +alpha] as seen from the ground.

import type { LightSample, RingSpec, ShadowPlates } from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt, floorMod, smoothstep } from '@arcward/detmath';
import { squaresDayFractionAt, squaresDayLengthS, squaresTimeForDayFraction } from './clock.ts';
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

export { squaresDayFractionAt, squaresDayLengthS, squaresTimeForDayFraction };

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

/**
 * Evaluates shadow-squares light into `out` without allocating.
 * Runs pure TS directly per Design 70 (#6586): scalar `light-kernel.wasm` marshaling is slower
 * than V8 TurboFan pure TS (`0.92×`), so bypassing it avoids compiling the 2-page WASM module
 * (`128 KiB/thread`) on default shadow-square rings. Batch paths keep `light-kernel.wasm` lazy.
 */
export function squaresLightInto(
  spec: RingSpec,
  plates: ShadowPlates,
  sNorm: number,
  u: number,
  timeS: number,
  out: LightSample,
): LightSample {
  return squaresLightIntoTs(spec, plates, sNorm, u, timeS, out);
}

interface SquaresUniformInvariant {
  platesRef: ShadowPlates;
  starRef: RingSpec['star'];
  rawWidthM: number;
  rawRadiusM: number;
  rawAlpha: number | undefined;
  rawCount: number;
  rawPeriodS: number;
  rawPlateRadiusM: number;
  rawAngularLength: number;
  rawPhase: number;
  alpha: number;
  halfWidthOverR: number;
  countF32: number;
  pOverRF32: number;
  halfLenF32: number;
  slotAngleF32: number;
  twAlpha: number;
  count: number;
  periodS: number;
  safePhase: number;
  dayS: number;
  baseTurns: number;
  phaseTurns0: number;
}

const _squaresUniformCache = new WeakMap<RingSpec, SquaresUniformInvariant>();

function getSquaresUniformInvariant(spec: RingSpec, plates: ShadowPlates): SquaresUniformInvariant {
  const star = spec?.star;
  const rawAlpha = star?.angularRadiusRad;
  const cached = _squaresUniformCache.get(spec);
  if (
    cached &&
    cached.platesRef === plates &&
    cached.starRef === star &&
    Object.is(cached.rawWidthM, spec.widthM) &&
    Object.is(cached.rawRadiusM, spec.radiusM) &&
    Object.is(cached.rawAlpha, rawAlpha) &&
    Object.is(cached.rawCount, plates.count) &&
    Object.is(cached.rawPeriodS, plates.periodS) &&
    Object.is(cached.rawPlateRadiusM, plates.plateRadiusM) &&
    Object.is(cached.rawAngularLength, plates.angularLength) &&
    Object.is(cached.rawPhase, plates.phase)
  ) {
    return cached;
  }

  const alpha = safeAlphaRad(rawAlpha ?? 0);
  const radiusM = safeRadiusM(spec.radiusM);
  const count = safePositive(plates.count, 1);
  const periodS = safePositive(plates.periodS, 0);
  const safePhase = safeFinite(plates.phase, 0);
  const dayS = periodS > 0 ? safeRatio(periodS, count, 0) : 0;
  const baseTurns = (count * safePhase) / TWO_PI;

  const entry: SquaresUniformInvariant = {
    platesRef: plates,
    starRef: star,
    rawWidthM: spec.widthM,
    rawRadiusM: spec.radiusM,
    rawAlpha,
    rawCount: plates.count,
    rawPeriodS: plates.periodS,
    rawPlateRadiusM: plates.plateRadiusM,
    rawAngularLength: plates.angularLength,
    rawPhase: plates.phase,
    alpha,
    halfWidthOverR: safeHalfWidthOverR(spec),
    countF32: safeF32Ratio(count, 1, 1),
    pOverRF32: safeF32Ratio(safeNonNeg(plates.plateRadiusM), radiusM, 0),
    halfLenF32: safeF32Ratio(0.5 * safeNonNeg(plates.angularLength), 1, 0),
    slotAngleF32: safeF32Ratio(TWO_PI, count, 0),
    twAlpha: SQUARES_TWILIGHT_FACTOR * alpha,
    count,
    periodS,
    safePhase,
    dayS,
    baseTurns,
    phaseTurns0: safeFract(baseTurns),
  };
  _squaresUniformCache.set(spec, entry);
  return entry;
}

/** Packs shadow-squares light parameters into the 16-float uniform block. */
export function squaresPackUniforms(
  spec: RingSpec,
  plates: ShadowPlates,
  timeS: number,
  out: Float32Array,
): void {
  const inv = getSquaresUniformInvariant(spec, plates);
  const safeTime = safeFinite(timeS, 0);
  // Reduce time phases modulo 1 / 2pi in float64 before writing float32 uniforms.
  const slotPhase0 =
    inv.dayS > 0 ? safeFract(inv.baseTurns + safeTime / inv.dayS) : inv.phaseTurns0;
  const plateRingAngle0 = floorMod(
    inv.safePhase + TWO_PI * safeDayFrac(safeTime, inv.periodS, 0),
    TWO_PI,
  );

  // light[0]: common header
  out[0] = LIGHT_KIND_SQUARES;
  out[1] = inv.alpha;
  out[2] = inv.halfWidthOverR;
  out[3] = NIGHT_SKY_FLOOR;

  // light[1]: primary squares parameters
  out[4] = inv.countF32;
  out[5] = inv.pOverRF32;
  out[6] = inv.halfLenF32;
  out[7] = slotPhase0;

  // light[2]: secondary / plate-ring helpers for the sky pass
  out[8] = inv.slotAngleF32;
  out[9] = Number.isFinite(plateRingAngle0) ? plateRingAngle0 : 0;
  out[10] = inv.twAlpha;
  out[11] = 0;

  // light[3]: reserved
  out[12] = 0;
  out[13] = 0;
  out[14] = 0;
  out[15] = 0;
}
