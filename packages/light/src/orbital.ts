// Scheme B: orbital light (design 02, plan section 9).
// The ring orbits a star with its plane tilted by `tiltRad` relative to the star vector,
// so spin carries every point on the inner surface through sunrise, tilted noon (elevation
// pi/2 - tiltRad), sunset and night once per rotation.

import type { LightSample, OrbitalLight, RingSpec } from '@arcward/core';
import { datan2, dcos, dsin, dsqrt, smoothstep } from '@arcward/detmath';
import { orbitalDayFractionAt, orbitalDayLengthS, orbitalTimeForDayFraction } from './clock.ts';
import {
  LIGHT_KIND_ORBITAL,
  NIGHT_SKY_FLOOR,
  ORBITAL_TWILIGHT_HI,
  ORBITAL_TWILIGHT_LO,
  TWO_PI,
} from './constants.ts';
import { safeAlphaRad, safeDayFrac, safeFinite, safeHalfWidthOverR } from './sanitize.ts';

export { orbitalDayFractionAt, orbitalDayLengthS, orbitalTimeForDayFraction };

/**
 * Exact sunset (or sunrise) duration in seconds: time for the star's angular disc
 * [-alpha, +alpha] to cross the local horizon (sz = 0).
 */
export function orbitalDuskDurationS(spec: RingSpec, orbit: OrbitalLight): number {
  const dayS = orbitalDayLengthS(orbit);
  if (dayS <= 0) return 0;
  const alpha = safeAlphaRad(spec?.star?.angularRadiusRad ?? 0);
  const cosTilt = dcos(safeFinite(orbit.tiltRad, 0));
  if (cosTilt <= alpha) return 0.5 * dayS;
  const q = Math.min(1, alpha / cosTilt);
  const halfAngle = datan2(q, dsqrt(Math.max(0, 1 - q * q)));
  return (halfAngle / Math.PI) * dayS;
}

/** Pure TypeScript fallback evaluator for Scheme B orbital lighting (#1599). */
export function orbitalLightIntoTs(
  spec: RingSpec,
  orbit: OrbitalLight,
  sNorm: number,
  timeS: number,
  out: LightSample,
): LightSample {
  const alpha = safeAlphaRad(spec?.star?.angularRadiusRad ?? 0);
  const tiltRad = safeFinite(orbit.tiltRad, 0);
  const cosTilt = dcos(tiltRad);
  const sinTilt = dsin(tiltRad);
  const spinPhaseRad = safeDayFrac(timeS, orbit.dayLengthS, orbit.phase) * TWO_PI;
  const psi = TWO_PI * safeFinite(sNorm, 0) + spinPhaseRad;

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

/**
 * Evaluates orbital light into `out` without allocating.
 * Runs pure TS directly per Design 70 (#6586): scalar `light-kernel.wasm` marshaling is slower
 * than V8 TurboFan pure TS (`0.87×`), so bypassing it avoids compiling the 2-page WASM module
 * (`128 KiB/thread`) on orbital rings. Batch paths keep `light-kernel.wasm` lazy.
 */
export function orbitalLightInto(
  spec: RingSpec,
  orbit: OrbitalLight,
  sNorm: number,
  timeS: number,
  out: LightSample,
): LightSample {
  return orbitalLightIntoTs(spec, orbit, sNorm, timeS, out);
}

interface OrbitalUniformInvariant {
  orbitRef: OrbitalLight;
  starRef: RingSpec['star'];
  rawWidthM: number;
  rawRadiusM: number;
  rawAlpha: number | undefined;
  rawTiltRad: number;
  alpha: number;
  halfWidthOverR: number;
  cosTilt: number;
  sinTilt: number;
  tiltF32: number;
}

const _orbitalUniformCache = new WeakMap<RingSpec, OrbitalUniformInvariant>();

function getOrbitalUniformInvariant(spec: RingSpec, orbit: OrbitalLight): OrbitalUniformInvariant {
  const star = spec?.star;
  const rawAlpha = star?.angularRadiusRad;
  const cached = _orbitalUniformCache.get(spec);
  if (
    cached &&
    cached.orbitRef === orbit &&
    cached.starRef === star &&
    Object.is(cached.rawWidthM, spec.widthM) &&
    Object.is(cached.rawRadiusM, spec.radiusM) &&
    Object.is(cached.rawAlpha, rawAlpha) &&
    Object.is(cached.rawTiltRad, orbit.tiltRad)
  ) {
    return cached;
  }

  const alpha = safeAlphaRad(rawAlpha ?? 0);
  const tiltRad = safeFinite(orbit.tiltRad, 0);
  const entry: OrbitalUniformInvariant = {
    orbitRef: orbit,
    starRef: star,
    rawWidthM: spec.widthM,
    rawRadiusM: spec.radiusM,
    rawAlpha,
    rawTiltRad: orbit.tiltRad,
    alpha,
    halfWidthOverR: safeHalfWidthOverR(spec),
    cosTilt: dcos(tiltRad),
    sinTilt: dsin(tiltRad),
    tiltF32: Number.isFinite(Math.fround(tiltRad)) ? tiltRad : 0,
  };
  _orbitalUniformCache.set(spec, entry);
  return entry;
}

/** Packs orbital light parameters into the 16-float uniform block. */
export function orbitalPackUniforms(
  spec: RingSpec,
  orbit: OrbitalLight,
  timeS: number,
  out: Float32Array,
): void {
  const inv = getOrbitalUniformInvariant(spec, orbit);
  // Reduce spin phase modulo 2pi in float64 before writing float32 uniforms.
  const spinPhaseRad = safeDayFrac(timeS, orbit.dayLengthS, orbit.phase) * TWO_PI;

  // light[0]: common header
  out[0] = LIGHT_KIND_ORBITAL;
  out[1] = inv.alpha;
  out[2] = inv.halfWidthOverR;
  out[3] = NIGHT_SKY_FLOOR;

  // light[1]: primary orbital parameters
  out[4] = inv.cosTilt;
  out[5] = inv.sinTilt;
  out[6] = spinPhaseRad;
  out[7] = inv.tiltF32;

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
