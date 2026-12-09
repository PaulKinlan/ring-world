// Pure 64-bit star-centered ring kinematics and zero-allocation coordinate transforms.
// Ring classes are open data sets (`RingSpec` fields only; never branch on ringClass strings).
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  type StarVec3,
  SYSTEM_SPACE_AU_M,
  SYSTEM_SPACE_SUN_RADIUS_M,
  type SystemSpaceShadowPlates,
} from './types.ts';

const TWO_PI = 2 * Math.PI;
const YEAR_ORBIT_BASE_S = 365.25 * 86_400;

export interface RingStarFrame {
  readonly center: StarVec3;
  readonly centerVel: StarVec3;
  readonly ex: StarVec3;
  readonly axisDir: StarVec3;
  readonly ez: StarVec3;
  ringPhaseRad: number;
  starOrbitDistanceM: number;
  starRadiusM: number;
}

export function createRingStarFrame(): RingStarFrame {
  return {
    center: { x: 0, y: 0, z: 0 },
    centerVel: { x: 0, y: 0, z: 0 },
    ex: { x: 1, y: 0, z: 0 },
    axisDir: { x: 0, y: 1, z: 0 },
    ez: { x: 0, y: 0, z: 1 },
    ringPhaseRad: 0,
    starOrbitDistanceM: SYSTEM_SPACE_AU_M,
    starRadiusM: SYSTEM_SPACE_SUN_RADIUS_M,
  };
}

/**
 * Computes the star-centered Float64 frame (`center`, orthonormal basis `{ex, axisDir, ez}`,
 * live rotation `ringPhaseRad`, and optional orbital center velocity) strictly from `RingSpec` data.
 */
export function updateRingStarFrame(ring: RingSpec, clockTimeS: number, out: RingStarFrame): void {
  const safeT = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  out.ringPhaseRad = floorMod((safeT / rotS) * TWO_PI, TWO_PI);

  const rawLum =
    ring.star && Number.isFinite(ring.star.luminositySun) && ring.star.luminositySun > 0
      ? Math.min(1e12, ring.star.luminositySun)
      : 1;
  const lum = rawLum;

  if (!ring.light || ring.light.kind === 'squares') {
    // Star sits inside the ring center `(0, 0, 0)`.
    out.starOrbitDistanceM = safeRadiusM;
    out.center.x = 0;
    out.center.y = 0;
    out.center.z = 0;
    out.centerVel.x = 0;
    out.centerVel.y = 0;
    out.centerVel.z = 0;
    out.ex.x = 1;
    out.ex.y = 0;
    out.ex.z = 0;
    out.axisDir.x = 0;
    out.axisDir.y = 1;
    out.axisDir.z = 0;
    out.ez.x = 0;
    out.ez.y = 0;
    out.ez.z = 1;
  } else {
    // Orbital / artificial rings orbit their star at Earth-insolation distance sqrt(L) AU.
    const orbitDistM = Math.sqrt(lum) * SYSTEM_SPACE_AU_M;
    out.starOrbitDistanceM = orbitDistM;
    const orbitPeriodS = YEAR_ORBIT_BASE_S * Math.sqrt(lum) * lum ** 0.25;
    const orbitOmega =
      Number.isFinite(orbitPeriodS) && orbitPeriodS > 0 ? TWO_PI / orbitPeriodS : 0;
    const rawBasePhase =
      ring.light.kind === 'orbital' ? ring.light.orbit?.phase : ring.light.artificial?.phase;
    const basePhase =
      rawBasePhase !== undefined && Number.isFinite(rawBasePhase) ? rawBasePhase : 0;
    const orbitAngle = floorMod(basePhase + safeT * orbitOmega, TWO_PI);
    const ca = Math.cos(orbitAngle);
    const sa = Math.sin(orbitAngle);

    out.center.x = orbitDistM * ca;
    out.center.y = 0;
    out.center.z = orbitDistM * sa;
    out.centerVel.x = -orbitDistM * orbitOmega * sa;
    out.centerVel.y = 0;
    out.centerVel.z = orbitDistM * orbitOmega * ca;

    const rawTilt = ring.light.kind === 'orbital' ? ring.light.orbit?.tiltRad : 0.25;
    const tiltRad = rawTilt !== undefined && Number.isFinite(rawTilt) ? rawTilt : 0.25;
    const ct = Math.cos(tiltRad);
    const st = Math.sin(tiltRad);
    out.ex.x = 1;
    out.ex.y = 0;
    out.ex.z = 0;
    out.axisDir.x = 0;
    out.axisDir.y = ct;
    out.axisDir.z = st;
    out.ez.x = 0;
    out.ez.y = -st;
    out.ez.z = ct;
  }

  const angR =
    ring.star && Number.isFinite(ring.star.angularRadiusRad) ? ring.star.angularRadiusRad : 0.00465;
  out.starRadiusM = Math.max(
    1_000,
    Math.sin(Math.min(Math.PI * 0.45, Math.max(1e-5, angR))) * out.starOrbitDistanceM,
  );
}

/** Updates `SystemSpaceShadowPlates` in place when `ring.light.kind === 'squares'`. */
export function updateShadowPlatesInto(
  ring: RingSpec,
  clockTimeS: number,
  out: SystemSpaceShadowPlates,
): boolean {
  if (ring.light?.kind !== 'squares' || !ring.light.plates) return false;
  const p = ring.light.plates;
  const safeT = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const basePhase = Number.isFinite(p.phase) ? p.phase : 0;
  const periodS = Number.isFinite(p.periodS) && p.periodS > 0 ? p.periodS : 1;
  out.count = Number.isFinite(p.count) && p.count > 0 ? Math.trunc(p.count) : 1;
  out.plateRadiusM = Number.isFinite(p.plateRadiusM) && p.plateRadiusM > 0 ? p.plateRadiusM : 0;
  out.angularLength = Number.isFinite(p.angularLength) && p.angularLength > 0 ? p.angularLength : 0;
  out.phaseRad = floorMod(basePhase + (safeT / periodS) * TWO_PI, TWO_PI);
  return true;
}

/**
 * Converts ring-surface `(ts0, s, u, h)` into 64-bit star-centered inertial `(pos, vel)`
 * in place with zero heap allocations. Velocity equals exact tangential spin velocity at `(theta, r)`.
 */
export function ringPosToStarPosVelInto(
  ring: RingSpec,
  frame: Readonly<RingStarFrame>,
  pos: Readonly<RingPos>,
  outPos: StarVec3,
  outVel: StarVec3,
): void {
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const spinMps = Number.isFinite(ring.spinMps) ? ring.spinMps : 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const localS = Number.isFinite(pos.s) ? pos.s : 0;
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const tiles = circ / TILE_BASE_M;
  const wrappedTs0 = Number.isFinite(tiles) && tiles > 0 ? floorMod(ts0, tiles) : 0;
  const rawAbsS = wrappedTs0 * TILE_BASE_M + localS;
  const absS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, circ) : 0;
  const theta = frame.ringPhaseRad + (absS / circ) * TWO_PI;
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  // `h` points inward toward the ring axis; outward beyond the floor corresponds to `h < 0`.
  const rLocal = Math.max(1, radiusM - h);
  const u = Number.isFinite(pos.u) ? pos.u : 0;

  const { center, centerVel, ex, axisDir, ez } = frame;
  const erX = c * ex.x + s * ez.x;
  const erY = c * ex.y + s * ez.y;
  const erZ = c * ex.z + s * ez.z;

  const etX = -s * ex.x + c * ez.x;
  const etY = -s * ex.y + c * ez.y;
  const etZ = -s * ex.z + c * ez.z;

  outPos.x = center.x + rLocal * erX + u * axisDir.x;
  outPos.y = center.y + rLocal * erY + u * axisDir.y;
  outPos.z = center.z + rLocal * erZ + u * axisDir.z;

  // At rim height or floor, `v_spin = (rLocal / R) * ring.spinMps` along spin tangent `+s`.
  const speedAtRadius = (rLocal / radiusM) * spinMps;
  outVel.x = centerVel.x + speedAtRadius * etX;
  outVel.y = centerVel.y + speedAtRadius * etY;
  outVel.z = centerVel.z + speedAtRadius * etZ;
}

/**
 * Converts 64-bit star-centered position back to local ring coordinates `(ts0, s, u, h)`
 * in place (useful for docking / proximity telemetry; `h < 0` means outside the ring hull).
 */
export function starPosToRingPosInto(
  ring: RingSpec,
  frame: Readonly<RingStarFrame>,
  starPos: Readonly<StarVec3>,
  outPos: RingPos,
): void {
  const sx = Number.isFinite(starPos.x) ? starPos.x : frame.center.x;
  const sy = Number.isFinite(starPos.y) ? starPos.y : frame.center.y;
  const sz = Number.isFinite(starPos.z) ? starPos.z : frame.center.z;
  const dx = sx - frame.center.x;
  const dy = sy - frame.center.y;
  const dz = sz - frame.center.z;

  const { ex, axisDir, ez } = frame;
  const rawU = dx * axisDir.x + dy * axisDir.y + dz * axisDir.z;
  const px = dx * ex.x + dy * ex.y + dz * ex.z;
  const pz = dx * ez.x + dy * ez.y + dz * ez.z;
  const rawRCyl = Math.hypot(px, pz);
  const rCyl = Number.isFinite(rawRCyl) ? rawRCyl : 0;
  const rawTheta = Math.atan2(pz, px);
  const relAngle = Number.isFinite(rawTheta) ? floorMod(rawTheta - frame.ringPhaseRad, TWO_PI) : 0;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const rawAbsS = (relAngle / TWO_PI) * circ;
  const absS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, circ) : 0;
  const ts = fromAbsS(absS, circ);

  outPos.ts0 = Number.isFinite(ts.ts0) ? ts.ts0 : 0;
  outPos.s = Number.isFinite(ts.s) ? ts.s : 0;
  outPos.u = Number.isFinite(rawU) ? rawU : 0;
  const h = radiusM - rCyl;
  outPos.h = Number.isFinite(h) ? h : 0;
}

/** Quintic Hermite step (`0` slope & `0` acceleration at `t = 0` and `t = 1`). */
export function smootherstep01(t: number): number {
  const x = !Number.isFinite(t) || t <= 0 ? 0 : Math.min(t, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}
