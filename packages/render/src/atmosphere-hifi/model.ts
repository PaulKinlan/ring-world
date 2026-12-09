// Physical flat-slab / curved-ring Hillaire (2020) atmosphere model for render-atmosphere-hifi.
// Derives all coefficients from RingSpec + HifiArtDials (docs/tasks/render-atmosphere-hifi.md)
// and provides closed-form analytic flat-slab transmittance for < 0.5% verification.
import type { RingSpec } from '@arcward/core';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { DEFAULT_HIFI_ART_DIALS, type HifiArtDials } from './tiers.ts';

export const HIFI_PI = Math.PI;
export const HIFI_TWO_PI = Math.PI * 2;
export const HIFI_INV_FOUR_PI = 1 / (4 * Math.PI);
/** Exposure-calibrated Hillaire (2020) solar irradiance multiplier matching ACES tone-mapping. */
export const HIFI_SOLAR_IRRADIANCE = 14.0;

const BASE_RAY_SCALE_M = 8_000;
const BASE_MIE_SCALE_M = 1_200;
const BASE_OZONE_CENTER_M = 25_000;
const BASE_OZONE_HALF_WIDTH_M = 15_000;
const REF_SLAB_M = 30_000;
const REF_HAZE = 0.16;

// Hillaire (2020) spectral sea-level Rayleigh, Mie, and tent-ozone optical coefficients (m^-1).
const RAYLEIGH_SPECTRAL: readonly [number, number, number] = [5.802e-6, 13.558e-6, 33.1e-6];
const MIE_SCAT_REF = 3.996e-6;
const MIE_EXT_REF = 4.44e-6;
const OZONE_REF: readonly [number, number, number] = [0.65e-6, 1.881e-6, 0.085e-6];

export interface HifiAtmosParams {
  readonly airThicknessM: number;
  readonly rayScaleHeightM: number;
  readonly mieScaleHeightM: number;
  readonly ozoneCenterM: number;
  readonly ozoneHalfWidthM: number;
  readonly rayleighBeta: readonly [number, number, number];
  readonly mieScattering: number;
  readonly mieExtinction: number;
  readonly mieG: number;
  readonly ozoneExtinction: readonly [number, number, number];
  readonly groundAlbedo: readonly [number, number, number];
  readonly starRadiance: readonly [number, number, number];
  readonly tintRGB: readonly [number, number, number];
  readonly archBrightness: number;
  readonly hazeScale: number;
  readonly density: number;
  readonly haze: number;
  readonly ringRadiusM: number;
  readonly ringWidthM: number;
  readonly isVacuum: boolean;
}

export interface MediumSample {
  readonly rayScat: readonly [number, number, number];
  readonly mieScat: number;
  readonly totalScat: readonly [number, number, number];
  readonly totalExt: readonly [number, number, number];
}

export function clamp(x: number, lo: number, hi: number): number {
  if (Number.isNaN(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

function finiteNonNeg(x: number, fallback = 0): number {
  return Number.isFinite(x) ? Math.max(0, x) : fallback;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Extracts physical Hillaire slab parameters from RingSpec and M1.5 art dials. */
export function hifiAtmosParams(
  ring: RingSpec,
  dials: HifiArtDials = DEFAULT_HIFI_ART_DIALS,
): HifiAtmosParams {
  const airThicknessM = finiteNonNeg(ringAirThicknessM(ring));
  const density = finiteNonNeg(ring.atmosphere.density);
  const haze = finiteNonNeg(ring.atmosphere.haze);
  const hazeScale = finiteNonNeg(dials.hazeScale, 1);
  const archBrightness = finiteNonNeg(dials.archBrightness, 1);
  const tintRGB: readonly [number, number, number] = [
    finiteNonNeg(ring.atmosphere.tintRGB[0]),
    finiteNonNeg(ring.atmosphere.tintRGB[1]),
    finiteNonNeg(ring.atmosphere.tintRGB[2]),
  ];
  const lum = finiteNonNeg(ring.star.luminositySun);
  const starRGB = ring.star.colorRGB;
  const starRadiance: readonly [number, number, number] = [
    finiteNonNeg(starRGB[0]) * lum * HIFI_SOLAR_IRRADIANCE,
    finiteNonNeg(starRGB[1]) * lum * HIFI_SOLAR_IRRADIANCE,
    finiteNonNeg(starRGB[2]) * lum * HIFI_SOLAR_IRRADIANCE,
  ];

  const isVacuum = airThicknessM <= 0 || density <= 0 || haze <= 0;
  const slabRatio = airThicknessM / REF_SLAB_M;
  const rayScaleHeightM = Math.max(100, BASE_RAY_SCALE_M * slabRatio);
  const mieScaleHeightM = Math.max(50, BASE_MIE_SCALE_M * slabRatio);
  const ozoneCenterM = BASE_OZONE_CENTER_M * slabRatio;
  const ozoneHalfWidthM = Math.max(100, BASE_OZONE_HALF_WIDTH_M * slabRatio);

  // Preserve total vertical Rayleigh/ozone optical depth when rim walls scale slab thickness.
  const dScale = isVacuum ? 0 : density * (REF_SLAB_M / Math.max(airThicknessM, 1));
  const mScale = isVacuum ? 0 : (haze / REF_HAZE) * hazeScale * dScale;
  const maxTint = Math.max(tintRGB[0], tintRGB[1], tintRGB[2], 0.1);
  const tintFactor = (c: number) => 0.45 + 0.55 * (Math.max(0, c) / maxTint);

  return {
    airThicknessM,
    rayScaleHeightM,
    mieScaleHeightM,
    ozoneCenterM,
    ozoneHalfWidthM,
    rayleighBeta: [
      RAYLEIGH_SPECTRAL[0] * tintFactor(tintRGB[0]) * dScale,
      RAYLEIGH_SPECTRAL[1] * tintFactor(tintRGB[1]) * dScale,
      RAYLEIGH_SPECTRAL[2] * tintFactor(tintRGB[2]) * dScale,
    ],
    mieScattering: MIE_SCAT_REF * mScale,
    mieExtinction: MIE_EXT_REF * mScale,
    mieG: 0.65,
    ozoneExtinction: [OZONE_REF[0] * dScale, OZONE_REF[1] * dScale, OZONE_REF[2] * dScale],
    groundAlbedo: [0.16, 0.12, 0.08],
    starRadiance,
    tintRGB,
    archBrightness,
    hazeScale,
    density,
    haze,
    ringRadiusM: ring.radiusM,
    ringWidthM: ring.widthM,
    isVacuum,
  };
}

/** Evaluates Rayleigh, Mie, and tent-profile ozone density + extinction at altitude `hMetres`. */
export function sampleMediumAtHeight(p: HifiAtmosParams, hMetres: number): MediumSample {
  if (p.isVacuum) {
    return {
      rayScat: [0, 0, 0],
      mieScat: 0,
      totalScat: [0, 0, 0],
      totalExt: [0, 0, 0],
    };
  }
  const y = Math.max(0, hMetres);
  const rayD = Math.exp(-y / p.rayScaleHeightM);
  const mieD = Math.exp(-y / p.mieScaleHeightM);
  const ozoneD = Math.max(0, 1 - Math.abs(y - p.ozoneCenterM) / p.ozoneHalfWidthM);

  const rs0 = p.rayleighBeta[0] * rayD;
  const rs1 = p.rayleighBeta[1] * rayD;
  const rs2 = p.rayleighBeta[2] * rayD;
  const ms = p.mieScattering * mieD;
  const me = p.mieExtinction * mieD;

  return {
    rayScat: [rs0, rs1, rs2],
    mieScat: ms,
    totalScat: [rs0 + ms, rs1 + ms, rs2 + ms],
    totalExt: [
      rs0 + me + p.ozoneExtinction[0] * ozoneD,
      rs1 + me + p.ozoneExtinction[1] * ozoneD,
      rs2 + me + p.ozoneExtinction[2] * ozoneD,
    ],
  };
}

function ozoneAntiderivative(y: number, center: number, halfWidth: number): number {
  const a = center - halfWidth;
  const b = center + halfWidth;
  if (y <= a) return 0;
  if (y <= center) {
    const t = y - a;
    return (t * t) / (2 * halfWidth);
  }
  if (y < b) {
    const t = b - y;
    return halfWidth - (t * t) / (2 * halfWidth);
  }
  return halfWidth;
}

/**
 * Exact closed-form analytic optical transmittance from `startHM` to `airThicknessM`
 * along an upward flat-slab ray with zenith cosine `cosZenith > 0`.
 * Used as the ground-truth reference in `luts.test.ts` (< 0.5% check).
 */
export function analyticFlatSlabTransmittance(
  p: HifiAtmosParams,
  startHM: number,
  cosZenith: number,
): [number, number, number] {
  if (p.isVacuum || cosZenith <= 0) return [1, 1, 1];
  const y0 = clamp(startHM, 0, p.airThicknessM);
  const y1 = p.airThicknessM;
  if (y1 <= y0) return [1, 1, 1];

  const invMu = 1 / Math.max(cosZenith, 1e-4);
  const rayInt =
    p.rayScaleHeightM *
    (Math.exp(-y0 / p.rayScaleHeightM) - Math.exp(-y1 / p.rayScaleHeightM)) *
    invMu;
  const mieInt =
    p.mieScaleHeightM *
    (Math.exp(-y0 / p.mieScaleHeightM) - Math.exp(-y1 / p.mieScaleHeightM)) *
    invMu;
  const ozInt =
    (ozoneAntiderivative(y1, p.ozoneCenterM, p.ozoneHalfWidthM) -
      ozoneAntiderivative(y0, p.ozoneCenterM, p.ozoneHalfWidthM)) *
    invMu;

  const tR = p.rayleighBeta[0] * rayInt + p.mieExtinction * mieInt + p.ozoneExtinction[0] * ozInt;
  const tG = p.rayleighBeta[1] * rayInt + p.mieExtinction * mieInt + p.ozoneExtinction[1] * ozInt;
  const tB = p.rayleighBeta[2] * rayInt + p.mieExtinction * mieInt + p.ozoneExtinction[2] * ozInt;
  return [Math.exp(-tR), Math.exp(-tG), Math.exp(-tB)];
}

export function rayleighPhase(mu: number): number {
  return (3 / (16 * HIFI_PI)) * (1 + mu * mu);
}

/** Cornette-Shanks Mie phase function (normalised to 1 over the unit sphere). */
export function miePhaseCornetteShanks(mu: number, g: number): number {
  const g2 = g * g;
  const denom = Math.max(1 + g2 - 2 * g * mu, 1e-4);
  return (3 / (8 * HIFI_PI)) * (((1 - g2) * (1 + mu * mu)) / ((2 + g2) * denom * Math.sqrt(denom)));
}

/**
 * Ray-slab path distance (m) to ground/roof for sky & multiple-scatter rays at altitude `hMetres`.
 */
export function lutSlabDistanceM(hMetres: number, cosZ: number, airThicknessM: number): number {
  const h = clamp(hMetres, 0, airThicknessM);
  const horizonCapM = 450_000;
  if (cosZ >= 0) {
    const dh = Math.max(0, airThicknessM - h);
    if (cosZ * horizonCapM > dh) return dh / cosZ;
    return horizonCapM;
  }
  const negCos = -cosZ;
  if (negCos * horizonCapM > h) return h / negCos;
  return horizonCapM;
}

/**
 * Optical path distance (m) toward the star / outer space for `TransmittanceLUT(h, cosZ)`.
 * Monotonically increases across the horizon (`cosZ = 0` -> `cosZ < 0`) so twilight extinction
 * deepens smoothly rather than snapping to a ground-bounce chord below `cosZ = 0`.
 */
export function transmittanceSlabDistanceM(
  hMetres: number,
  cosZ: number,
  airThicknessM: number,
): number {
  const h = clamp(hMetres, 0, airThicknessM);
  const horizonCapM = 450_000;
  if (cosZ >= 0) {
    const dh = Math.max(0, airThicknessM - h);
    if (cosZ * horizonCapM > dh) return dh / cosZ;
    return horizonCapM;
  }
  return horizonCapM + -cosZ * 1_500_000;
}
