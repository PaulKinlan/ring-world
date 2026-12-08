// Scheme B: orbital light (design 02, plan section 9).
// The ring orbits a star with its plane tilted by `tiltRad` relative to the star vector,
// so spin carries every point on the inner surface through sunrise, tilted noon (elevation
// pi/2 - tiltRad), sunset and night once per rotation.

import type { LightSample, OrbitalLight, RingSpec } from '@arcward/core';
import { datan2, dcos, dsin, dsqrt, fract, smoothstep } from '@arcward/detmath';
import {
  LIGHT_KIND_ORBITAL,
  MIN_ALPHA_RAD,
  NIGHT_SKY_FLOOR,
  ORBITAL_TWILIGHT_HI,
  ORBITAL_TWILIGHT_LO,
  TWO_PI,
} from './constants.ts';

/** One full rotation is one day. */
export function orbitalDayLengthS(orbit: OrbitalLight): number {
  return orbit.dayLengthS;
}

/** Local day fraction in [0, 1): 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset. */
export function orbitalDayFractionAt(orbit: OrbitalLight, sNorm: number, timeS: number): number {
  const spinFrac = fract(timeS / orbit.dayLengthS + orbit.phase / TWO_PI);
  return fract(sNorm + spinFrac + 0.5);
}

/** Time in [0, dayLengthS) that puts the local clock at `fraction`. */
export function orbitalTimeForDayFraction(
  orbit: OrbitalLight,
  sNorm: number,
  fraction: number,
): number {
  const cycleFrac = fract(fraction - sNorm - orbit.phase / TWO_PI - 0.5);
  return cycleFrac * orbit.dayLengthS;
}

/**
 * Exact sunset (or sunrise) duration in seconds: time for the star's angular disc
 * [-alpha, +alpha] to cross the local horizon (sz = 0).
 */
export function orbitalDuskDurationS(spec: RingSpec, orbit: OrbitalLight): number {
  const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
  const cosTilt = dcos(orbit.tiltRad);
  if (cosTilt <= alpha) return 0.5 * orbit.dayLengthS;
  const q = alpha / cosTilt;
  const halfAngle = datan2(q, dsqrt(1 - q * q));
  return (halfAngle / Math.PI) * orbit.dayLengthS;
}

/** Evaluates orbital light into `out` without allocating. */
export function orbitalLightInto(
  spec: RingSpec,
  orbit: OrbitalLight,
  sNorm: number,
  timeS: number,
  out: LightSample,
): LightSample {
  const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
  const cosTilt = dcos(orbit.tiltRad);
  const sinTilt = dsin(orbit.tiltRad);
  const spinPhaseRad = fract(timeS / orbit.dayLengthS + orbit.phase / TWO_PI) * TWO_PI;
  const psi = TWO_PI * sNorm + spinPhaseRad;

  const sx = cosTilt * dsin(psi);
  const sy = sinTilt;
  const sz = cosTilt * dcos(psi);

  const sunVisible = smoothstep(-alpha, alpha, sz);
  const tw = smoothstep(ORBITAL_TWILIGHT_LO, ORBITAL_TWILIGHT_HI, sz);
  const skyLight = NIGHT_SKY_FLOOR + (1 - NIGHT_SKY_FLOOR) * tw;

  out.sunDirLocal[0] = sx;
  out.sunDirLocal[1] = sy;
  out.sunDirLocal[2] = sz;
  out.sunVisible = sunVisible;
  out.skyLight = skyLight;
  return out;
}

/** Packs orbital light parameters into the 16-float uniform block. */
export function orbitalPackUniforms(
  spec: RingSpec,
  orbit: OrbitalLight,
  timeS: number,
  out: Float32Array,
): void {
  const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
  // Reduce spin phase modulo 2pi in float64 before writing float32 uniforms.
  const spinPhaseRad = fract(timeS / orbit.dayLengthS + orbit.phase / TWO_PI) * TWO_PI;

  // light[0]: common header
  out[0] = LIGHT_KIND_ORBITAL;
  out[1] = alpha;
  out[2] = (0.5 * spec.widthM) / spec.radiusM;
  out[3] = NIGHT_SKY_FLOOR;

  // light[1]: primary orbital parameters
  out[4] = dcos(orbit.tiltRad);
  out[5] = dsin(orbit.tiltRad);
  out[6] = spinPhaseRad;
  out[7] = orbit.tiltRad;

  // light[2]: twilight thresholds
  out[8] = ORBITAL_TWILIGHT_LO;
  out[9] = ORBITAL_TWILIGHT_HI;
  out[10] = 0;
  out[11] = 0;

  // light[3]: reserved
  out[12] = 0;
  out[13] = 0;
  out[14] = 0;
  out[15] = 0;
}
