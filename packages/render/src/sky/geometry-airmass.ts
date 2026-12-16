// Analytic airmass paths, central star vector, shadow-plate ring intersection, and inertial rotation.
import { floorMod } from '@arcward/core';
import {
  type AirPathAirmasses,
  finiteOr,
  INV_TWO_PI,
  type PlateRingHit,
  type SkyCameraSetup,
  TWO_PI,
} from './geometry-setup.ts';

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
