// Pure TypeScript mirror of the sky pass's analytic geometry (docs/tasks/render-sky.md,
// docs/design/21-player-movement-and-camera.md precision rule 5).
//
// Everything is set up in float64 on the CPU as dimensionless ratios relative to the ring
// radius R and camera angle, so the GPU shader never touches large metre coordinates.
// Local camera frame (matches packages/render/src/frame/camera.ts):
//   +x = +s (spinward tangent), +y = +u (across, parallel to axis), +z = +h (up toward axis).
import { floorMod, type RingEnds, type RingSpec } from '@arcward/core';
import { ringFraction } from '../frame/view.ts';
import { encodeOneillWallSentinel, isCappedCylinder, ringEndsOf } from './oneill.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;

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

function finiteOr(v: number, fallback: number): number {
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

/**
 * Intersects a unit local-frame ray `(dx, dy, dz)` with the ring cylinder of radius 1
 * centred at `(X = 0, Z = rc)` spanning `uNorm in [-1, 1]`.
 */
export function intersectRing(
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
): RingHit | null {
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.cCyl) ||
    !Number.isFinite(setup.u0Norm) ||
    !Number.isFinite(setup.rOverHalfW) ||
    !Number.isFinite(setup.camSNorm) ||
    !Number.isFinite(setup.radiusM)
  ) {
    return null;
  }
  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  const c = setup.cCyl;
  const disc = b * b + a * c;
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(disc)) return null;

  if (c > 0) {
    // Camera strictly inside cylinder (0 < eh < 2): ray always hits inner surface unless parallel to axis.
    if (a <= 1e-24) return null;
    const sq = Math.sqrt(Math.max(disc, 0));
    const t = b >= 0 ? (b + sq) / a : c / Math.max(sq - b, 1e-30);
    return makeRingHit(setup, 'inner', dx, dy, dz, t);
  }

  if (c === 0) {
    // Camera exactly on cylinder surface (eh === 0 or eh === 2).
    if (b > 0 && a > 1e-24) {
      return makeRingHit(setup, 'inner', dx, dy, dz, (2 * b) / a);
    }
    if (setup.eh === 0 && dz < 0 && Math.abs(setup.u0Norm) <= 1) {
      return makeRingHit(setup, 'inner', dx, dy, dz, 0);
    }
    return null;
  }

  // Camera outside cylinder (eh > 2 or eh < 0): two positive roots when looking toward axis.
  if (a <= 1e-24 || b <= 0 || disc < 0) return null;
  const sq = Math.sqrt(disc);
  const tNear = -c / Math.max(b + sq, 1e-30);
  const nearHit = makeRingHit(setup, 'outer', dx, dy, dz, tNear);
  if (nearHit) return nearHit;
  const tFar = (b + sq) / a;
  return makeRingHit(setup, 'inner', dx, dy, dz, tFar);
}

function makeRingHit(
  setup: SkyCameraSetup,
  side: 'inner' | 'outer',
  dx: number,
  dy: number,
  dz: number,
  t: number,
): RingHit | null {
  if (!Number.isFinite(t) || t < 0) return null;
  const uNorm = setup.u0Norm + t * dy * setup.rOverHalfW;
  if (!Number.isFinite(uNorm) || Math.abs(uNorm) > 1) return null;
  const qx = t * dx;
  const qz = t * dz - setup.rc;
  if (!Number.isFinite(qx) || !Number.isFinite(qz)) return null;
  const phiRad = Math.atan2(qx, -qz);
  const sNorm = floorMod(setup.camSNorm + phiRad * INV_TWO_PI, 1);
  const distanceM = t * setup.radiusM;
  if (!Number.isFinite(phiRad) || !Number.isFinite(sNorm) || !Number.isFinite(distanceM)) {
    return null;
  }
  return {
    side,
    phiRad,
    sNorm,
    uNorm,
    tRadius: t,
    distanceM,
  };
}

/**
 * Float32 simulation of the exact WGSL `intersectRing` arithmetic, for precision tests on a
 * great ring at `h = 2 m` (`eh = 1.3e-11`).
 */
export function intersectRingF32(
  setup: SkyCameraSetup,
  dxIn: number,
  dyIn: number,
  dzIn: number,
): RingHit | null {
  if (
    !Number.isFinite(dxIn) ||
    !Number.isFinite(dyIn) ||
    !Number.isFinite(dzIn) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.cCyl) ||
    !Number.isFinite(setup.u0Norm) ||
    !Number.isFinite(setup.rOverHalfW) ||
    !Number.isFinite(setup.camSNorm) ||
    !Number.isFinite(setup.radiusM)
  ) {
    return null;
  }
  const f = Math.fround;
  const dx = f(dxIn);
  const dy = f(dyIn);
  const dz = f(dzIn);
  const rc = f(setup.rc);
  const c = f(setup.cCyl);
  const u0Norm = f(setup.u0Norm);
  const rOverHalfW = f(setup.rOverHalfW);
  const camSNorm = f(setup.camSNorm);

  const a = f(f(dx * dx) + f(dz * dz));
  const b = f(rc * dz);
  const disc = f(f(b * b) + f(a * c));
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(disc)) return null;

  let side: 'inner' | 'outer' = 'inner';
  let t = -1;
  if (c > 0) {
    if (a <= 1e-24) return null;
    const sq = f(Math.sqrt(Math.max(disc, 0)));
    t = b >= 0 ? f(f(b + sq) / a) : f(c / Math.max(f(sq - b), 1e-30));
  } else if (c === 0) {
    if (b > 0 && a > 1e-24) t = f(f(2 * b) / a);
    else if (setup.eh === 0 && dz < 0) t = 0;
    else return null;
  } else {
    if (a <= 1e-24 || b <= 0 || disc < 0) return null;
    const sq = f(Math.sqrt(disc));
    const tNear = f(f(-c) / Math.max(f(b + sq), 1e-30));
    const uNear = f(u0Norm + f(f(tNear * dy) * rOverHalfW));
    if (Number.isFinite(uNear) && Math.abs(uNear) <= 1) {
      t = tNear;
      side = 'outer';
    } else {
      t = f(f(b + sq) / a);
      side = 'inner';
    }
  }

  if (!Number.isFinite(t) || t < 0) return null;
  const uNorm = f(u0Norm + f(f(t * dy) * rOverHalfW));
  if (!Number.isFinite(uNorm) || Math.abs(uNorm) > 1) return null;
  const qx = f(t * dx);
  const qz = f(f(t * dz) - rc);
  if (!Number.isFinite(qx) || !Number.isFinite(qz)) return null;
  const phiRad = f(Math.atan2(qx, f(-qz)));
  const rawS = f(camSNorm + f(phiRad * f(INV_TWO_PI)));
  const sNorm = rawS - Math.floor(rawS);
  const distanceM = t * setup.radiusM;
  if (!Number.isFinite(phiRad) || !Number.isFinite(sNorm) || !Number.isFinite(distanceM)) {
    return null;
  }
  return {
    side,
    phiRad,
    sNorm,
    uNorm,
    tRadius: t,
    distanceM,
  };
}

/**
 * Intersects a unit local-frame ray with both analytic rim wall planes (`u = ±W/2`)
 * for radial heights `wallH in [0, wallOverR]`. Uses cancellation-free `1 - rq^2`.
 */
export function intersectRimWalls(
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
): RimWallHit | null {
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.cCyl) ||
    !Number.isFinite(setup.u0Norm) ||
    !Number.isFinite(setup.halfWOverR) ||
    !Number.isFinite(setup.wallOverR) ||
    !Number.isFinite(setup.camSNorm) ||
    !Number.isFinite(setup.radiusM) ||
    Math.abs(dy) <= 1e-12 ||
    setup.ends === 'caps' ||
    setup.wallOverR <= 0
  ) {
    return null;
  }
  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  let best: RimWallHit | null = null;

  for (const sideSign of [-1, 1] as const) {
    const t = ((sideSign - setup.u0Norm) * setup.halfWOverR) / dy;
    if (!Number.isFinite(t) || t <= 0) continue;
    if (best && t >= best.tRadius) continue;
    const qx = t * dx;
    const qz = t * dz - setup.rc;
    const rq = Math.hypot(qx, qz);
    if (!Number.isFinite(rq)) continue;
    // Exact cancellation-free 1 - rq = (1 - rq^2) / (1 + rq) = (cCyl + t*(2b - a*t)) / (1 + rq).
    const oneMinusRq2 = setup.cCyl + t * (2 * b - a * t);
    const wallH = oneMinusRq2 / (1 + rq);
    if (!Number.isFinite(wallH) || wallH < 0 || wallH > setup.wallOverR) continue;
    const phiRad = Math.atan2(qx, -qz);
    const sNorm = floorMod(setup.camSNorm + phiRad * INV_TWO_PI, 1);
    const distanceM = t * setup.radiusM;
    if (!Number.isFinite(phiRad) || !Number.isFinite(sNorm) || !Number.isFinite(distanceM)) {
      continue;
    }
    best = {
      sideSign,
      phiRad,
      sNorm,
      wallHOverR: wallH,
      wallHNorm: Math.min(1, Math.max(0, wallH / setup.wallOverR)),
      tRadius: t,
      distanceM,
    };
  }
  return best;
}

/**
 * Distance to the nearest rim wall plane along `dy` (in units of R), or +Infinity if parallel.
 * Used to cap air paths at the rim walls when a ray exits the atmosphere over a wall.
 */
export function rimWallPlaneDistance(setup: SkyCameraSetup, dy: number): number {
  if (Math.abs(dy) <= 1e-12) return Number.POSITIVE_INFINITY;
  const targetSign = dy > 0 ? 1 : -1;
  const t = ((targetSign - setup.u0Norm) * setup.halfWOverR) / dy;
  return t > 0 ? t : Number.POSITIVE_INFINITY;
}

/**
 * Vacuum-chord span (in units of `airOverR`, capped at `0.5 R`) over which grazing air paths
 * just above the inner air-shell tangent (`discAir = 0`) fold continuously back into `m1`.
 * Mirrors `sky.wgsl` so compact rings (e.g. bishop) show no tangent-angle seam (#608) while
 * rays with `tGap >= 12 * airOverR` remain bit-exact analytic thin-shell airmasses.
 */
export const GRAZING_AIR_GAP_SHELLS = 12;

function grazingNearFold(tGap: number, airOverR: number): number {
  const span = Math.max(Math.min(airOverR * GRAZING_AIR_GAP_SHELLS, 0.5), 1e-12);
  const t = Math.max(0, Math.min(1, tGap / span));
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Computes optical airmasses (path length / airOverR) through the near air shell (`m1`)
 * and the far air shell over an inner ring/wall hit (`m2`), matching sky.wgsl.
 * Uses the cancellation-free identity `(tHit - tAir) / airOverR = (1 - hHit/air) * (2 - air - hHit) / (sqHit + sqAir)`
 * so float32 stays accurate even at the great-ring zenith (`airOverR ~ 1.96e-7`).
 */
export function airPathAirmasses(
  setup: SkyCameraSetup,
  dx: number,
  _dy: number,
  dz: number,
  tEnd: number,
  tWallPlane: number,
  hitInnerOrWall: boolean,
  wallHOverR = 0,
): AirPathAirmasses {
  const air = setup.airOverR;
  if (
    !Number.isFinite(air) ||
    air <= 0 ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dz) ||
    Number.isNaN(tEnd) ||
    Number.isNaN(tWallPlane) ||
    !Number.isFinite(wallHOverR) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.eh) ||
    !Number.isFinite(setup.cCyl) ||
    !Number.isFinite(setup.cAir) ||
    !Number.isFinite(setup.u0Norm)
  ) {
    return { m1: 0, m2: 0 };
  }

  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  const cAir = setup.cAir;
  const disc = b * b - a * cAir;
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(disc)) {
    return { m1: 0, m2: 0 };
  }
  const tLimit = Math.max(Math.min(tEnd, tWallPlane), 0);

  let m1 = 0;
  let m2 = 0;

  const farShellAirmass = (sqAir: number): number => {
    const hHit = Math.max(0, wallHOverR);
    if (hHit >= air) return 0;
    const remFrac = 1 - hHit / air;
    const cHit = setup.cCyl - hHit * (2 - hHit);
    const sqHit = Math.sqrt(Math.max(b * b + a * cHit, 0));
    return (remFrac * (2 - air - hHit)) / Math.max(sqHit + sqAir, 1e-12);
  };

  if (setup.eh >= 0 && setup.eh < air && Math.abs(setup.u0Norm) <= 1) {
    // Camera is inside the local atmosphere slab.
    if (b <= 0 || disc <= 0 || a <= 1e-24) {
      m1 = Number.isFinite(tLimit) ? tLimit / air : 0;
    } else {
      const sd = Math.sqrt(disc);
      const tExit = cAir / Math.max(b + sd, 1e-30);
      const tReenter = (b + sd) / a;
      const tGap = (2 * sd) / a;
      const nearFold = grazingNearFold(tGap, air);
      m1 = Math.min(tExit, tLimit) / air;
      let rawFar = 0;
      if (hitInnerOrWall && tEnd > tReenter) {
        rawFar = farShellAirmass(sd);
        if (nearFold > 0 && tWallPlane < tEnd && Number.isFinite(tWallPlane)) {
          rawFar = Math.min(rawFar, Math.max(tWallPlane - tReenter, 0) / air);
        }
      } else if (nearFold > 0 && tLimit > tReenter && Number.isFinite(tWallPlane)) {
        rawFar = Math.max(tWallPlane - tReenter, 0) / air;
      }
      if (nearFold > 0 && tLimit > tExit) {
        const gapMass = Math.min(Math.max(tLimit - tExit, 0), tGap) / air;
        m1 += (rawFar + gapMass) * nearFold;
      }
      if (hitInnerOrWall) {
        m2 = rawFar * (1 - nearFold);
      }
    }
  } else if (hitInnerOrWall && a > 1e-24 && disc >= 0) {
    // Camera is in vacuum above the atmosphere (or outside the ring): only far-shell air exists.
    const sd = Math.sqrt(disc);
    if (cAir <= 0 || b > 0) {
      m2 = farShellAirmass(sd);
    }
  }

  return {
    m1: Number.isFinite(m1) && m1 > 0 ? m1 : 0,
    m2: Number.isFinite(m2) && m2 > 0 ? m2 : 0,
  };
}

/**
 * Float32 simulation of the exact WGSL `airPathAirmasses` arithmetic, verifying zero
 * catastrophic cancellation for the far air shell at great-ring scale (`airOverR ~ 1.96e-7`).
 */
export function airPathAirmassesF32(
  setup: SkyCameraSetup,
  dxIn: number,
  dzIn: number,
  tEndIn: number,
  tWallPlaneIn: number,
  hitInnerOrWall: boolean,
  wallHOverRIn = 0,
): AirPathAirmasses {
  const f = Math.fround;
  const air = f(setup.airOverR);
  if (
    !Number.isFinite(air) ||
    air <= 0 ||
    !Number.isFinite(dxIn) ||
    !Number.isFinite(dzIn) ||
    Number.isNaN(tEndIn) ||
    Number.isNaN(tWallPlaneIn) ||
    !Number.isFinite(wallHOverRIn) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.eh) ||
    !Number.isFinite(setup.cCyl) ||
    !Number.isFinite(setup.cAir) ||
    !Number.isFinite(setup.u0Norm)
  ) {
    return { m1: 0, m2: 0 };
  }
  const dx = f(dxIn);
  const dz = f(dzIn);
  const rc = f(setup.rc);
  const eh = f(setup.eh);
  const cCyl = f(setup.cCyl);
  const cAir = f(setup.cAir);
  const u0Norm = f(setup.u0Norm);
  const tEnd = f(tEndIn);
  const tWallPlane = f(tWallPlaneIn);
  const wallHOverR = f(wallHOverRIn);

  const a = f(f(dx * dx) + f(dz * dz));
  const b = f(rc * dz);
  const disc = f(f(b * b) - f(a * cAir));
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(disc)) {
    return { m1: 0, m2: 0 };
  }

  let m1 = 0;
  let m2 = 0;

  const farShell = (sd: number): number => {
    const hHit = f(Math.max(0, wallHOverR));
    if (hHit >= air) return 0;
    const remFrac = f(1 - f(hHit / air));
    const cHit = f(cCyl - f(hHit * f(2 - hHit)));
    const sqHit = f(Math.sqrt(Math.max(f(f(b * b) + f(a * cHit)), 0)));
    return f(f(remFrac * f(f(2 - air) - hHit)) / Math.max(f(sqHit + sd), 1e-12));
  };

  const tLimit = f(Math.max(Math.min(tEnd, tWallPlane), 0));
  if (eh >= 0 && eh < air && Math.abs(u0Norm) <= 1) {
    if (b <= 0 || disc <= 0 || a <= 1e-12) {
      m1 = Number.isFinite(tLimit) ? f(tLimit / air) : 0;
    } else {
      const sd = f(Math.sqrt(disc));
      const tExit = f(cAir / Math.max(f(b + sd), 1e-30));
      const tReenter = f(f(b + sd) / a);
      const tGap = f(f(2 * sd) / a);
      const span = f(Math.max(Math.min(f(air * GRAZING_AIR_GAP_SHELLS), 0.5), 1e-12));
      const u = f(Math.max(0, Math.min(1, f(tGap / span))));
      const nearFold = f(1 - f(f(u * u) * f(3 - f(2 * u))));
      m1 = f(Math.min(tExit, tLimit) / air);
      let rawFar = 0;
      if (hitInnerOrWall && tEnd > tReenter) {
        rawFar = farShell(sd);
        if (nearFold > 0 && tWallPlane < tEnd && tWallPlane < 1e19) {
          rawFar = Math.min(rawFar, f(Math.max(f(tWallPlane - tReenter), 0) / air));
        }
      } else if (nearFold > 0 && tLimit > tReenter && tWallPlane < 1e19) {
        rawFar = f(Math.max(f(tWallPlane - tReenter), 0) / air);
      }
      if (nearFold > 0 && tLimit > tExit) {
        const gapMass = f(Math.min(Math.max(f(tLimit - tExit), 0), tGap) / air);
        m1 = f(m1 + f(f(rawFar + gapMass) * nearFold));
      }
      if (hitInnerOrWall) {
        m2 = f(rawFar * f(1 - nearFold));
      }
    }
  } else if (hitInnerOrWall && a > 1e-12 && disc >= 0) {
    const sd = f(Math.sqrt(disc));
    if (cAir <= 0 || b > 0) {
      m2 = farShell(sd);
    }
  }

  return {
    m1: Number.isFinite(m1) && m1 > 0 ? m1 : 0,
    m2: Number.isFinite(m2) && m2 > 0 ? m2 : 0,
  };
}

/**
 * Full 3D unit direction and dimensionless distance from camera to central star at `(0, 0, R)`
 * in local camera coordinates: `(0, -u0OverR, rc)`. Matches `@arcward/light` at any `u` offset.
 */
export function centralStarVector(setup: SkyCameraSetup): {
  readonly dir: readonly [number, number, number];
  readonly distRadius: number;
} {
  if (!Number.isFinite(setup.u0OverR) || !Number.isFinite(setup.rc)) {
    return { dir: [0, 0, 1], distRadius: 1 };
  }
  const y = -setup.u0OverR;
  const z = setup.rc;
  const dist = Math.hypot(y, z);
  if (!Number.isFinite(dist)) {
    const scale = Math.max(Math.abs(y), Math.abs(z));
    const sy = y / scale;
    const sz = z / scale;
    const invS = 1 / Math.max(Math.hypot(sy, sz), 1e-12);
    return { dir: [0, sy * invS, sz * invS], distRadius: Number.MAX_VALUE };
  }
  if (dist <= 1e-12) return { dir: [0, 0, 1], distRadius: dist };
  const inv = 1 / dist;
  return { dir: [0, y * inv, z * inv], distRadius: dist };
}

/**
 * Intersects a ray with the inner shadow-plate cylinder of radius `pOverR`, testing both the
 * near side (between camera and star) and far side (behind star, before opposite arch).
 */
export function intersectPlateRing(
  setup: SkyCameraSetup,
  dx: number,
  dy: number,
  dz: number,
  pOverR: number,
  alphaStarRad: number,
  slotPhase0: number,
  count: number,
  halfAngularLength: number,
): PlateRingHit {
  const miss: PlateRingHit = {
    nearHit: false,
    tNear: Number.POSITIVE_INFINITY,
    farHit: false,
    tFar: Number.POSITIVE_INFINITY,
  };
  if (
    !Number.isFinite(count) ||
    count <= 0 ||
    !Number.isFinite(pOverR) ||
    pOverR <= 0 ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(alphaStarRad) ||
    !Number.isFinite(slotPhase0) ||
    !Number.isFinite(halfAngularLength) ||
    !Number.isFinite(setup.rc) ||
    !Number.isFinite(setup.halfWOverR) ||
    !Number.isFinite(setup.u0OverR) ||
    !Number.isFinite(setup.camSNorm)
  ) {
    return miss;
  }

  const a = dx * dx + dz * dz;
  if (!Number.isFinite(a) || a <= 1e-24) return miss;
  const b = setup.rc * dz;
  const cPlate = setup.rc * setup.rc - pOverR * pOverR;
  const disc = b * b - a * cPlate;
  if (!Number.isFinite(disc) || disc <= 0) return miss;

  const sd = Math.sqrt(disc);
  const tNear = (b - sd) / a;
  const tFar = (b + sd) / a;
  const zp = setup.halfWOverR * pOverR + 1.6 * Math.max(0, alphaStarRad) * Math.max(0, 1 - pOverR);
  const slotAngle = TWO_PI / count;

  const hitsPlateAt = (t: number): boolean => {
    if (!Number.isFinite(t) || t <= 0) return false;
    const uOverR = setup.u0OverR + t * dy;
    if (!Number.isFinite(uOverR) || Math.abs(uOverR) > zp) return false;
    const qx = t * dx;
    const qz = t * dz - setup.rc;
    if (!Number.isFinite(qx) || !Number.isFinite(qz)) return false;
    const phi = Math.atan2(qx, -qz);
    const sNorm = floorMod(setup.camSNorm + phi * INV_TWO_PI, 1);
    const f = floorMod(slotPhase0 - count * sNorm + 0.5, 1) - 0.5;
    return Number.isFinite(f) && Math.abs(f) * slotAngle <= halfAngularLength;
  };

  const nearHit = hitsPlateAt(tNear);
  const farHit = hitsPlateAt(tFar);
  return {
    nearHit,
    tNear: nearHit ? tNear : Number.POSITIVE_INFINITY,
    farHit,
    tFar: farHit ? tFar : Number.POSITIVE_INFINITY,
  };
}

/**
 * Rotates a camera-local direction `(dx, dy, dz)` into the inertial celestial frame
 * (fixed to distant stars, turning with the ring's spin and camera's ring angle).
 */
export function localToInertial(
  dx: number,
  dy: number,
  dz: number,
  inertialAngleRad: number,
): readonly [number, number, number] {
  const safeX = finiteOr(dx, 0);
  const safeY = finiteOr(dy, 0);
  const safeZ = finiteOr(dz, 1);
  const safeA = finiteOr(inertialAngleRad, 0);
  const ca = Math.cos(safeA);
  const sa = Math.sin(safeA);
  return [ca * safeX - sa * safeZ, safeY, sa * safeX + ca * safeZ];
}

/** Bit 0 of `skyFrustumVisibilityMask`: camera frustum may intersect a rim wall (`SKY_HAS_WALL`). */
export const SKY_FRUSTUM_WALL_BIT = 1;
/** Bit 1 of `skyFrustumVisibilityMask`: camera frustum may intersect the shadow-plate cylinder (`SKY_HAS_PLATES`). */
export const SKY_FRUSTUM_PLATES_BIT = 2;

/**
 * Zero-allocation, mathematically conservative camera-frustum visibility test for open-ring rim
 * walls (`SKY_HAS_WALL`) and inner shadow plates (`SKY_HAS_PLATES`).
 *
 * Computes the exact global `[min, max]` extrema of `dir.y` and `dir.z` across the padded
 * perspective frustum pyramid (`+2% + 0.005` margin on `tanHalfX`/`tanHalfY` covering sub-pixel
 * TAA jitter and edge AA) by checking all 4 corners plus exact analytical edge stationary points.
 * Returns `SKY_FRUSTUM_WALL_BIT | SKY_FRUSTUM_PLATES_BIT` conservatively on any non-finite,
 * out-of-band, capped, or ultra-wide camera input.
 */
export function skyFrustumVisibilityMask(
  yaw: number,
  pitch: number,
  fovRad: number,
  width: number,
  height: number,
  camInside: boolean,
  isCapped: boolean,
  rc: number,
  cCyl: number,
  u0Norm: number,
  u0OverR: number,
  halfWOverR: number,
  wallOverR: number,
  pOverR: number,
  starAlpha: number,
): number {
  const all = SKY_FRUSTUM_WALL_BIT | SKY_FRUSTUM_PLATES_BIT;
  if (
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(fovRad) ||
    !(fovRad > 0 && fovRad < Math.PI - 0.02) ||
    !Number.isFinite(width) ||
    !(width >= 1) ||
    !Number.isFinite(height) ||
    !(height >= 1) ||
    !Number.isFinite(rc) ||
    !Number.isFinite(cCyl) ||
    !Number.isFinite(u0Norm) ||
    !Number.isFinite(u0OverR) ||
    !Number.isFinite(halfWOverR) ||
    !Number.isFinite(wallOverR) ||
    !Number.isFinite(pOverR) ||
    !Number.isFinite(starAlpha)
  ) {
    return all;
  }

  const tanHalfYRaw = Math.tan(fovRad * 0.5);
  const aspect = width / height;
  const tanHalfXRaw = tanHalfYRaw * aspect;
  // Padded frustum half-tangents (covers sub-pixel TAA jitter, corner AA, and f32 rounding).
  const tanY = tanHalfYRaw * 1.02 + 0.005;
  const tanX = tanHalfXRaw * 1.02 + 0.005;
  if (!(tanY > 0 && tanY < 10 && tanX > 0 && tanX < 20)) {
    return all;
  }

  // Camera orthonormal basis matching `camera.ts:48-56`.
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy * tanX;
  const ry = cy * tanX;
  // rz === 0
  const ux = -sp * cy * tanY;
  const uy = -sp * sy * tanY;
  const uz = cp * tanY;

  let minDirY = 1;
  let maxDirY = -1;
  let minDirZ = 1;
  let maxDirZ = -1;

  // Test interior stationary points if +y, -y, +z, or -z axis lies strictly inside the frustum.
  // A unit target `e` lies inside the frustum iff `dot(e, f) > 0`, `|dot(e, rUnit)| <= tanX * dot(e, f)`,
  // and `|dot(e, uUnit)| <= tanY * dot(e, f)`.
  if (fy > 0 && Math.abs(cy) <= tanX * fy && Math.abs(-sp * sy) <= tanY * fy) maxDirY = 1;
  if (-fy > 0 && Math.abs(cy) <= tanX * -fy && Math.abs(-sp * sy) <= tanY * -fy) minDirY = -1;
  if (fz > 0 && cp <= tanY * fz) maxDirZ = 1;
  if (-fz > 0 && cp <= tanY * -fz) minDirZ = -1;

  const sampleRay = (nx: number, ny: number): void => {
    const vx = fx + nx * rx + ny * ux;
    const vy = fy + nx * ry + ny * uy;
    const vz = fz + ny * uz;
    const invL = 1 / Math.hypot(vx, vy, vz);
    const dy = vy * invL;
    const dz = vz * invL;
    if (dy < minDirY) minDirY = dy;
    if (dy > maxDirY) maxDirY = dy;
    if (dz < minDirZ) minDirZ = dz;
    if (dz > maxDirZ) maxDirZ = dz;
  };

  // Sample all 4 corners + 4 edge midpoints (covers exact `dir.z` extrema since `rz === 0`),
  // plus exact analytical stationary point of `dir.y(t) = (ay + t*by) / sqrt(aa + 2*t*ab + t^2*bb)`
  // on each of the 4 boundary edges (`a` = edge midpoint, `b` = edge half-vector).
  const sampleEdge = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    nx0: number,
    ny0: number,
    dnx: number,
    dny: number,
  ): void => {
    sampleRay(nx0 - dnx, ny0 - dny);
    sampleRay(nx0, ny0);
    sampleRay(nx0 + dnx, ny0 + dny);
    const aa = ax * ax + ay * ay + az * az;
    const ab = ax * bx + ay * by + az * bz;
    const bb = bx * bx + by * by + bz * bz;
    const denY = ay * bb - by * ab;
    if (Math.abs(denY) > 1e-12) {
      const tY = (by * aa - ay * ab) / denY;
      if (tY > -1 && tY < 1) sampleRay(nx0 + tY * dnx, ny0 + tY * dny);
    }
    const denZ = az * bb - bz * ab;
    if (Math.abs(denZ) > 1e-12) {
      const tZ = (bz * aa - az * ab) / denZ;
      if (tZ > -1 && tZ < 1) sampleRay(nx0 + tZ * dnx, ny0 + tZ * dny);
    }
  };

  // Top & bottom edges (ny = +/-1, nx in [-1, 1])
  sampleEdge(fx + ux, fy + uy, fz + uz, rx, ry, 0, 0, 1, 1, 0);
  sampleEdge(fx - ux, fy - uy, fz - uz, rx, ry, 0, 0, -1, 1, 0);
  // Right & left edges (nx = +/-1, ny in [-1, 1])
  sampleEdge(fx + rx, fy + ry, fz, ux, uy, uz, 1, 0, 0, 1);
  sampleEdge(fx - rx, fy - ry, fz, ux, uy, uz, -1, 0, 0, 1);

  const minAbsDirY =
    minDirY <= 0 && maxDirY >= 0 ? 0 : Math.min(Math.abs(minDirY), Math.abs(maxDirY));
  const maxAbsDirY = Math.max(Math.abs(minDirY), Math.abs(maxDirY));
  const maxPixAng = Math.max((2 * tanHalfYRaw) / height, 1e-5) * 2.0;

  let mask = 0;

  // 1. Open-ring rim wall bound (`sky.wgsl:462-465`).
  //    For rays strictly inside one half-space (`minAbsDirY > 1e-4`, `minDirZ > 1e-4`),
  //    `g(tp) = cCyl + 2*rc*minDirZ*tp - aMax*tp^2` is concave on `[tpMin, tpMax]`, so its minimum
  //    occurs at an endpoint. If that minimum strictly exceeds `2*(wallOverR + maxWallAA)`, no
  //    frustum ray can satisfy `oneMinusRq2 <= 2*(wallOverR + wallAA)`.
  let canHitWall = true;
  if (
    camInside &&
    !isCapped &&
    wallOverR > 0 &&
    rc > 0 &&
    cCyl >= 0 &&
    Math.abs(u0Norm) <= 1 &&
    minDirZ > 1e-4 &&
    minAbsDirY > 1e-4
  ) {
    const dWall = (minDirY > 0 ? 1 - u0Norm : 1 + u0Norm) * halfWOverR;
    if (dWall >= 0) {
      const tpMin = dWall / Math.max(maxAbsDirY, 1e-9);
      const tpMax = dWall / minAbsDirY;
      const aMax = Math.max(0, 1 - minAbsDirY * minAbsDirY);
      const vMin = tpMin * (2 * rc * minDirZ - aMax * tpMin);
      const vMax = tpMax * (2 * rc * minDirZ - aMax * tpMax);
      const minOneMinusRq2 = cCyl + Math.min(vMin, vMax);
      const maxWallAA = Math.max(tpMax * maxPixAng * 0.75, wallOverR * 1e-4);
      if (minOneMinusRq2 > 2 * (wallOverR + maxWallAA) * 1.15) {
        canHitWall = false;
      }
    }
  }
  if (canHitWall) mask |= SKY_FRUSTUM_WALL_BIT;

  // 2. Shadow-plate cylinder bound (`sky.wgsl:780-789`).
  let canHitPlates = true;
  if (pOverR > 0 && rc > pOverR) {
    if (maxDirZ <= -1e-4) {
      canHitPlates = false;
    } else {
      const zp = halfWOverR * pOverR + 1.6 * Math.max(starAlpha, 1e-5) * Math.max(0, 1 - pOverR);
      if ((minAbsDirY - 1.1 * maxPixAng) * (rc - pOverR) > zp + 1e-4 + Math.abs(u0OverR)) {
        canHitPlates = false;
      }
    }
  }
  if (canHitPlates) mask |= SKY_FRUSTUM_PLATES_BIT;

  return mask;
}
