// Pure TypeScript mirror of the sky pass's analytic setup, types, and camera uniform packing.
import { floorMod, type RingEnds, type RingSpec } from '@arcward/core';
import { ringFraction } from '../frame/view.ts';
import { encodeOneillWallSentinel, isCappedCylinder, ringEndsOf } from './oneill.ts';

export const TWO_PI = 2 * Math.PI;
export const INV_TWO_PI = 1 / TWO_PI;

/**
 * Pass order for `SkyPass` and `HifiSkyPass`: after every opaque pass (terrain 200, trees 220,
 * ground cover 240) so hardware early-Z skips every pixel they cover, and before the scene copy
 * (270 in design 34), water (280), and `PASS_ORDER.atmosphere` (300). Kept here so `HifiSkyPass`
 * does not statically pull legacy M1 `SkyPass` into bare-`/` bundles (#338, #4765).
 */
export const SKY_PASS_ORDER = 260;

/** Reference uniform air-shell height at 1 g (metres), matching concept sketch 01. */
export const AIR_THICKNESS_1G_M = 30_000;

/**
 * Minimum camera height (m) used by analytic sky shaders when the camera sits inside the
 * habitable ring basin at or below datum (`h = 0`, e.g., ocean basins, canyons, or wading).
 * Keeps `cCyl > 0` and `eh > 0` in float32 so upward rays never intersect the dark exterior
 * underside of the ring hull (`hitOuter = true`) or drop near-atmosphere scattering.
 */
export const SKY_BASIN_MIN_H_M = 0.05;

/** Lower normalized-height bound (`eh = h / R`) treated as inside the habitable ring basin. */
export const SKY_BASIN_MIN_EH = -0.1;

/**
 * Clamps below-datum camera heights inside the habitable ring basin (`-0.1 * R < h <= 0.05`
 * and `|u| <= W / 2`) to `SKY_BASIN_MIN_H_M` for analytic sky/atmosphere passes, matching the
 * `eh > -0.1 && abs(u0Norm) <= 1` convention in `atmosphere/pass.ts` and `atmosphere-hifi`.
 * Above-datum (`h > 0.05`) and exterior deep-space cameras are returned unchanged.
 */
export function clampSkyBasinHeightM(
  ring: Pick<RingSpec, 'radiusM' | 'widthM'>,
  uMetres: number,
  hMetres: number,
): number {
  if (
    !Number.isFinite(hMetres) ||
    !Number.isFinite(uMetres) ||
    !(ring.radiusM > 0) ||
    !(ring.widthM > 0)
  ) {
    return hMetres;
  }
  if (
    hMetres <= SKY_BASIN_MIN_H_M &&
    hMetres > SKY_BASIN_MIN_EH * ring.radiusM &&
    Math.abs(uMetres) <= 0.5 * ring.widthM
  ) {
    return SKY_BASIN_MIN_H_M;
  }
  return hMetres;
}

/** Dimensionless sky camera parameters computed in float64 on CPU for one frame. */
export interface SkyCameraSetup {
  /** Ring radius (m), used on CPU only to convert dimensionless tRadius to distanceM. */
  readonly radiusM: number;
  /** Camera normalised position round the ring in [0, 1). */
  readonly camSNorm: number;
  /** Camera angle round the ring in [0, 2pi). */
  readonly camAngleRad: number;
  /** Eye height above datum in units of R (h / R). May exceed 1 or 2 when flying high. */
  readonly eh: number;
  /** Signed distance from camera to cylinder axis in units of R (1 - eh). */
  readonly rc: number;
  /** Exact 1 - rc^2 = eh * (2 - eh), avoiding cancellation when eh ~ 1e-11. */
  readonly cCyl: number;
  /** Half ring width in units of R: (W / 2) / R. */
  readonly halfWOverR: number;
  /** Inverse half ring width in units of R: R / (W / 2). */
  readonly rOverHalfW: number;
  /** Camera across offset normalised to [-1, 1] at the rim walls: u / (W / 2). */
  readonly u0Norm: number;
  /** Camera across offset in units of R: u / R. */
  readonly u0OverR: number;
  /** Rim wall height in units of R: rimWallHeightM / R. */
  readonly wallOverR: number;
  /** Uniform air-shell thickness in units of R. */
  readonly airOverR: number;
  /** Exact rc^2 - (1 - airOverR)^2 = (airOverR - eh) * (2 - airOverR - eh). */
  readonly cAir: number;
  /** Ring spin rotation angle in [0, 2pi), pre-reduced in float64 from timeS / rotationS. */
  readonly spinPhaseRad: number;
  /** End treatment: `'rim'` for open rings, `'caps'` for closed O'Neill cylinders (#2219). */
  readonly ends: RingEnds;
  /** Inertial frame angle (camAngleRad + spinPhaseRad) mod 2pi, for the fixed starfield. */
  readonly inertialAngleRad: number;
}

export interface RingHit {
  /** 'inner' = habitable inner cylinder surface; 'outer' = dark exterior hull when camera is outside. */
  readonly side: 'inner' | 'outer';
  /** Signed angle along the ring from the camera in (-pi, pi], positive in +s. */
  readonly phiRad: number;
  /** Normalised position round the ring in [0, 1), continuous across s = 0. */
  readonly sNorm: number;
  /** Normalised position across the ring in [-1, 1] (-1 = -W/2, +1 = +W/2). */
  readonly uNorm: number;
  /** Dimensionless distance along the ray in units of R. */
  readonly tRadius: number;
  /** Physical distance from camera to hit point, metres. */
  readonly distanceM: number;
}

export interface RimWallHit {
  /** -1 for the -W/2 wall, +1 for the +W/2 wall. */
  readonly sideSign: -1 | 1;
  /** Signed angle along the ring from the camera in (-pi, pi]. */
  readonly phiRad: number;
  /** Normalised position round the ring in [0, 1). */
  readonly sNorm: number;
  /** Height up the rim wall in units of R, in [0, wallOverR]. */
  readonly wallHOverR: number;
  /** Normalised height up the rim wall in [0, 1]. */
  readonly wallHNorm: number;
  /** Dimensionless distance along the ray in units of R. */
  readonly tRadius: number;
  /** Physical distance from camera to wall hit, metres. */
  readonly distanceM: number;
}

export interface AirPathAirmasses {
  /** Optical airmass through the local air shell around the camera (L1 / airOverR). */
  readonly m1: number;
  /** Optical airmass through the distant air shell over the arch hit (L2 / airOverR). */
  readonly m2: number;
}

export interface PlateRingHit {
  /** True when the near intersection (between camera and star) hits a shadow plate. */
  readonly nearHit: boolean;
  /** Distance (in units of R) to the near plate cylinder intersection, or +Infinity. */
  readonly tNear: number;
  /** True when the far intersection (behind star, before opposite arch) hits a shadow plate. */
  readonly farHit: boolean;
  /** Distance (in units of R) to the far plate cylinder intersection, or +Infinity. */
  readonly tFar: number;
}

export function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/** Air shell thickness for a ring (m): scales as 1/g, capped so air stays inside the rim walls (or full radius on closed cylinders). */
export function ringAirThicknessM(ring: RingSpec): number {
  const g = Math.max(0.1, finiteOr(ring.gravityG, 1));
  const ideal = AIR_THICKNESS_1G_M / g;
  if (isCappedCylinder(ring)) {
    const r = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 0;
    return Math.min(ideal, Math.max(100, r));
  }
  const rimWallH =
    Number.isFinite(ring.rimWallHeightM) && ring.rimWallHeightM > 0 ? ring.rimWallHeightM : 0;
  return Math.min(ideal, Math.max(100, rimWallH * 0.95));
}

/** Reference elevation of the arch at angle phi from docs/design/01-physics-and-scale.md. */
export function archElevationRad(phiRad: number): number {
  return 0.5 * phiRad;
}

/** Reference distance to the arch at angle phi from docs/design/01-physics-and-scale.md. */
export function archDistanceM(phiRad: number, radiusM: number): number {
  return 2 * radiusM * Math.sin(0.5 * phiRad);
}

/** Reference apparent width (radians) of the arch at angle phi from docs/design/01-physics-and-scale.md. */
export function archApparentWidthRad(phiRad: number, widthM: number, radiusM: number): number {
  return widthM / (2 * radiusM * Math.sin(0.5 * phiRad));
}

/** Computes all dimensionless camera-relative sky ratios in float64 on CPU. */
export function makeSkyCameraSetup(
  ring: RingSpec,
  ts0: number,
  s: number,
  u: number,
  h: number,
  timeS = 0,
): SkyCameraSetup {
  const R = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 1;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : TWO_PI * R;
  const safeTs0 = finiteOr(ts0, 0);
  const safeS = finiteOr(s, 0);
  const safeU = finiteOr(u, 0);
  const safeH = finiteOr(h, 0);
  const safeTimeS = finiteOr(timeS, 0);
  const camSNorm = ringFraction(safeTs0, safeS, circ);
  const camAngleRad = camSNorm * TWO_PI;
  const eh = safeH / R;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfW / R;
  const rOverHalfW = R / halfW;
  const u0Norm = safeU / halfW;
  const u0OverR = safeU / R;
  const ends = ringEndsOf(ring);
  const wallH =
    ends === 'caps'
      ? 0
      : Number.isFinite(ring.rimWallHeightM) && ring.rimWallHeightM > 0
        ? ring.rimWallHeightM
        : 0;
  const wallOverR = wallH / R;
  const airOverR = ringAirThicknessM(ring) / R;
  const cAir = (airOverR - eh) * (2 - airOverR - eh);
  const spinFrac =
    Number.isFinite(ring.rotationS) && ring.rotationS > 0
      ? floorMod(safeTimeS / ring.rotationS, 1)
      : 0;
  const spinPhaseRad = spinFrac * TWO_PI;
  const inertialAngleRad = floorMod(camAngleRad + spinPhaseRad, TWO_PI);

  return {
    radiusM: R,
    camSNorm,
    camAngleRad,
    eh,
    rc,
    cCyl,
    halfWOverR,
    rOverHalfW,
    u0Norm,
    u0OverR,
    wallOverR,
    airOverR,
    cAir,
    spinPhaseRad,
    ends,
    inertialAngleRad,
  };
}

/**
 * Zero-allocation version of `makeSkyCameraSetup` that writes the 16 sky camera & shell
 * floats directly into `out` starting at `offset` (matches `SkyUniforms` in `sky.wgsl`).
 */
export function writeSkyCameraUniforms(
  ring: RingSpec,
  ts0: number,
  s: number,
  u: number,
  h: number,
  timeS: number,
  verticalTau: number,
  out: Float32Array,
  offset = 0,
): void {
  const R = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 1;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : TWO_PI * R;
  const safeTs0 = finiteOr(ts0, 0);
  const safeS = finiteOr(s, 0);
  const safeU = finiteOr(u, 0);
  const safeH = finiteOr(h, 0);
  const safeTimeS = finiteOr(timeS, 0);
  const camSNorm = ringFraction(safeTs0, safeS, circ);
  const camAngleRad = camSNorm * TWO_PI;
  const eh = safeH / R;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfW / R;
  const rOverHalfW = R / halfW;
  const u0Norm = safeU / halfW;
  const u0OverR = safeU / R;
  const capped = isCappedCylinder(ring);
  const wallH = capped
    ? 0
    : Number.isFinite(ring.rimWallHeightM) && ring.rimWallHeightM > 0
      ? ring.rimWallHeightM
      : 0;
  const wallOverR = capped ? encodeOneillWallSentinel(ring) : wallH / R;
  const airM = ringAirThicknessM(ring);
  const airOverR = airM / R;
  const cAir = (airOverR - eh) * (2 - airOverR - eh);
  let effectiveVerticalTau = Number.isFinite(verticalTau) && verticalTau >= 0 ? verticalTau : 0;
  if (capped && effectiveVerticalTau > 0) {
    const g = Math.max(0.1, finiteOr(ring.gravityG, 1));
    const idealAirM = AIR_THICKNESS_1G_M / g;
    if (idealAirM > 0 && airM < idealAirM) {
      effectiveVerticalTau *= airM / idealAirM;
    }
  }
  const spinFrac =
    Number.isFinite(ring.rotationS) && ring.rotationS > 0
      ? floorMod(safeTimeS / ring.rotationS, 1)
      : 0;
  const inertialAngleRad = floorMod(camAngleRad + spinFrac * TWO_PI, TWO_PI);
  const rawTint = ring.atmosphere.tintRGB;
  const tintR = Number.isFinite(rawTint[0]) && rawTint[0] >= 0 ? rawTint[0] : 0;
  const tintG = Number.isFinite(rawTint[1]) && rawTint[1] >= 0 ? rawTint[1] : 0;
  const tintB = Number.isFinite(rawTint[2]) && rawTint[2] >= 0 ? rawTint[2] : 0;

  out[offset] = camSNorm;
  out[offset + 1] = finiteOr(eh, 0);
  out[offset + 2] = finiteOr(rc, 1);
  out[offset + 3] = finiteOr(cCyl, 0);
  out[offset + 4] = finiteOr(halfWOverR, 0);
  out[offset + 5] = finiteOr(rOverHalfW, 0);
  out[offset + 6] = finiteOr(u0Norm, 0);
  out[offset + 7] = finiteOr(u0OverR, 0);
  out[offset + 8] = finiteOr(wallOverR, 0);
  out[offset + 9] = finiteOr(airOverR, 0);
  out[offset + 10] = finiteOr(cAir, 0);
  out[offset + 11] = effectiveVerticalTau;
  out[offset + 12] = tintR;
  out[offset + 13] = tintG;
  out[offset + 14] = tintB;
  out[offset + 15] = finiteOr(inertialAngleRad, 0);
}
