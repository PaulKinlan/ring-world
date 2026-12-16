// Analytic cylinder and rim-wall ray intersections (float64 and WGSL-mirror float32).
import { floorMod } from '@arcward/core';
import {
  INV_TWO_PI,
  type RimWallHit,
  type RingHit,
  type SkyCameraSetup,
} from './geometry-setup.ts';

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
