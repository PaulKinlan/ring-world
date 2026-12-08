// Pure TypeScript mirror of the sky pass's analytic geometry (docs/tasks/render-sky.md,
// docs/design/21-player-movement-and-camera.md precision rule 5).
//
// Everything is set up in float64 on the CPU as dimensionless ratios relative to the ring
// radius R and camera angle, so the GPU shader never touches large metre coordinates.
// Local camera frame (matches packages/render/src/frame/camera.ts):
//   +x = +s (spinward tangent), +y = +u (across, parallel to axis), +z = +h (up toward axis).
import { floorMod, type RingSpec } from '@arcward/core';
import { ringFraction } from '../frame/view.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;

/** Reference uniform air-shell height at 1 g (metres), matching concept sketch 01. */
export const AIR_THICKNESS_1G_M = 30_000;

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

/** Air shell thickness for a ring (m): scales as 1/g, capped so air stays inside the rim walls. */
export function ringAirThicknessM(ring: RingSpec): number {
  const g = Math.max(0.1, ring.gravityG);
  const ideal = AIR_THICKNESS_1G_M / g;
  return Math.min(ideal, Math.max(100, ring.rimWallHeightM * 0.95));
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
  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const camSNorm = ringFraction(ts0, s, ring.circumferenceM);
  const camAngleRad = camSNorm * TWO_PI;
  const eh = h / R;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfW / R;
  const rOverHalfW = R / halfW;
  const u0Norm = u / halfW;
  const u0OverR = u / R;
  const wallOverR = ring.rimWallHeightM / R;
  const airOverR = ringAirThicknessM(ring) / R;
  const cAir = (airOverR - eh) * (2 - airOverR - eh);
  const spinFrac = ring.rotationS > 0 ? floorMod(timeS / ring.rotationS, 1) : 0;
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
  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const camSNorm = ringFraction(ts0, s, ring.circumferenceM);
  const camAngleRad = camSNorm * TWO_PI;
  const eh = h / R;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfW / R;
  const rOverHalfW = R / halfW;
  const u0Norm = u / halfW;
  const u0OverR = u / R;
  const wallOverR = ring.rimWallHeightM / R;
  const airOverR = ringAirThicknessM(ring) / R;
  const cAir = (airOverR - eh) * (2 - airOverR - eh);
  const spinFrac = ring.rotationS > 0 ? floorMod(timeS / ring.rotationS, 1) : 0;
  const inertialAngleRad = floorMod(camAngleRad + spinFrac * TWO_PI, TWO_PI);

  out[offset] = camSNorm;
  out[offset + 1] = eh;
  out[offset + 2] = rc;
  out[offset + 3] = cCyl;
  out[offset + 4] = halfWOverR;
  out[offset + 5] = rOverHalfW;
  out[offset + 6] = u0Norm;
  out[offset + 7] = u0OverR;
  out[offset + 8] = wallOverR;
  out[offset + 9] = airOverR;
  out[offset + 10] = cAir;
  out[offset + 11] = verticalTau;
  out[offset + 12] = ring.atmosphere.tintRGB[0];
  out[offset + 13] = ring.atmosphere.tintRGB[1];
  out[offset + 14] = ring.atmosphere.tintRGB[2];
  out[offset + 15] = inertialAngleRad;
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
  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  const c = setup.cCyl;
  const disc = b * b + a * c;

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
  const uNorm = setup.u0Norm + t * dy * setup.rOverHalfW;
  if (Math.abs(uNorm) > 1) return null;
  const qx = t * dx;
  const qz = t * dz - setup.rc;
  const phiRad = Math.atan2(qx, -qz);
  const sNorm = floorMod(setup.camSNorm + phiRad * INV_TWO_PI, 1);
  return {
    side,
    phiRad,
    sNorm,
    uNorm,
    tRadius: t,
    distanceM: t * setup.radiusM,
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
    if (Math.abs(uNear) <= 1) {
      t = tNear;
      side = 'outer';
    } else {
      t = f(f(b + sq) / a);
      side = 'inner';
    }
  }

  const uNorm = f(u0Norm + f(f(t * dy) * rOverHalfW));
  if (Math.abs(uNorm) > 1) return null;
  const qx = f(t * dx);
  const qz = f(f(t * dz) - rc);
  const phiRad = f(Math.atan2(qx, f(-qz)));
  const rawS = f(camSNorm + f(phiRad * f(INV_TWO_PI)));
  const sNorm = rawS - Math.floor(rawS);
  return {
    side,
    phiRad,
    sNorm,
    uNorm,
    tRadius: t,
    distanceM: t * setup.radiusM,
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
  if (Math.abs(dy) <= 1e-12 || setup.wallOverR <= 0) return null;
  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  let best: RimWallHit | null = null;

  for (const sideSign of [-1, 1] as const) {
    const t = ((sideSign - setup.u0Norm) * setup.halfWOverR) / dy;
    if (t <= 0) continue;
    if (best && t >= best.tRadius) continue;
    const qx = t * dx;
    const qz = t * dz - setup.rc;
    const rq = Math.hypot(qx, qz);
    // Exact cancellation-free 1 - rq = (1 - rq^2) / (1 + rq) = (cCyl + t*(2b - a*t)) / (1 + rq).
    const oneMinusRq2 = setup.cCyl + t * (2 * b - a * t);
    const wallH = oneMinusRq2 / (1 + rq);
    if (wallH < 0 || wallH > setup.wallOverR) continue;
    const phiRad = Math.atan2(qx, -qz);
    const sNorm = floorMod(setup.camSNorm + phiRad * INV_TWO_PI, 1);
    best = {
      sideSign,
      phiRad,
      sNorm,
      wallHOverR: wallH,
      wallHNorm: Math.min(1, Math.max(0, wallH / setup.wallOverR)),
      tRadius: t,
      distanceM: t * setup.radiusM,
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
 * Computes optical airmasses (path length / airOverR) through the near air shell (`m1`)
 * and the far air shell over an inner ring/wall hit (`m2`), matching sky.wgsl.
 */
export function airPathAirmasses(
  setup: SkyCameraSetup,
  dx: number,
  _dy: number,
  dz: number,
  tEnd: number,
  tWallPlane: number,
  hitInnerOrWall: boolean,
): AirPathAirmasses {
  const air = setup.airOverR;
  if (air <= 0) return { m1: 0, m2: 0 };

  const a = dx * dx + dz * dz;
  const b = setup.rc * dz;
  const cAir = setup.cAir;
  const disc = b * b - a * cAir;

  let l1 = 0;
  let l2 = 0;

  if (setup.eh >= 0 && setup.eh < air && Math.abs(setup.u0Norm) <= 1) {
    // Camera is inside the local atmosphere slab.
    if (b <= 0 || disc <= 0 || a <= 1e-24) {
      l1 = Math.min(tEnd, tWallPlane);
    } else {
      const sd = Math.sqrt(disc);
      const tExit = cAir / Math.max(b + sd, 1e-30);
      const tReenter = (b + sd) / a;
      l1 = Math.min(tExit, Math.min(tEnd, tWallPlane));
      if (hitInnerOrWall && tEnd > tReenter) {
        l2 = tEnd - tReenter;
      }
    }
  } else if (hitInnerOrWall && a > 1e-24 && disc >= 0) {
    // Camera is in vacuum above the atmosphere (or outside the ring): only far-shell air exists.
    const sd = Math.sqrt(disc);
    if (cAir <= 0) {
      // Camera inside the vacuum cavity (air <= eh < 2 - air): single positive entry root.
      const tEnter = b >= 0 ? (b + sd) / a : -cAir / Math.max(sd - b, 1e-30);
      if (tEnd > tEnter) l2 = tEnd - tEnter;
    } else if (b > 0) {
      // Camera outside the cylinder (eh >= 2 - air) hitting the far inner surface through the ring.
      const tReenter = (b + sd) / a;
      if (tEnd > tReenter) l2 = tEnd - tReenter;
    }
  }

  return {
    m1: Math.max(0, l1 / air),
    m2: Math.max(0, l2 / air),
  };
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
  if (count <= 0 || pOverR <= 0) return miss;

  const a = dx * dx + dz * dz;
  if (a <= 1e-24) return miss;
  const b = setup.rc * dz;
  const cPlate = setup.rc * setup.rc - pOverR * pOverR;
  const disc = b * b - a * cPlate;
  if (disc <= 0) return miss;

  const sd = Math.sqrt(disc);
  const tNear = (b - sd) / a;
  const tFar = (b + sd) / a;
  const zp = setup.halfWOverR * pOverR + 1.6 * alphaStarRad * Math.max(0, 1 - pOverR);
  const slotAngle = TWO_PI / count;

  const hitsPlateAt = (t: number): boolean => {
    if (t <= 0) return false;
    const uOverR = setup.u0OverR + t * dy;
    if (Math.abs(uOverR) > zp) return false;
    const qx = t * dx;
    const qz = t * dz - setup.rc;
    const phi = Math.atan2(qx, -qz);
    const sNorm = floorMod(setup.camSNorm + phi * INV_TWO_PI, 1);
    const f = floorMod(slotPhase0 - count * sNorm + 0.5, 1) - 0.5;
    return Math.abs(f) * slotAngle <= halfAngularLength;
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
  const ca = Math.cos(inertialAngleRad);
  const sa = Math.sin(inertialAngleRad);
  return [ca * dx - sa * dz, dy, sa * dx + ca * dz];
}
