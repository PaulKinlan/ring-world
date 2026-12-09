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

function safePhaseAngle(basePhase: number, timeS: number, periodS: number): number {
  const ratio = (timeS / periodS) * TWO_PI;
  const raw =
    basePhase + (Number.isFinite(ratio) ? ratio : (floorMod(timeS, periodS) / periodS) * TWO_PI);
  return Number.isFinite(raw) ? floorMod(raw, TWO_PI) : 0;
}

/**
 * Computes the star-centered Float64 frame (`center`, orthonormal basis `{ex, axisDir, ez}`,
 * live rotation `ringPhaseRad`, and optional orbital center velocity) strictly from `RingSpec` data.
 */
export function updateRingStarFrame(ring: RingSpec, clockTimeS: number, out: RingStarFrame): void {
  if (!ring || !out) return;
  const safeT = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  out.ringPhaseRad = safePhaseAngle(0, safeT, rotS);

  const rawLum = ring.star?.luminositySun;
  const lum = Number.isFinite(rawLum) && (rawLum as number) > 0 ? (rawLum as number) : 1;

  const light = ring.light;
  if (light?.kind === 'squares') {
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
    const rawOrbitDistM = Math.sqrt(lum) * SYSTEM_SPACE_AU_M;
    const orbitDistM = Number.isFinite(rawOrbitDistM) ? rawOrbitDistM : SYSTEM_SPACE_AU_M;
    out.starOrbitDistanceM = orbitDistM;
    const rawPeriodS = YEAR_ORBIT_BASE_S * Math.sqrt(lum) * lum ** 0.25;
    const orbitPeriodS = Number.isFinite(rawPeriodS) && rawPeriodS > 0 ? rawPeriodS : 0;
    const orbitOmega = orbitPeriodS > 0 ? TWO_PI / orbitPeriodS : 0;
    const rawBasePhase =
      light?.kind === 'orbital'
        ? light.orbit?.phase
        : light?.kind === 'artificial'
          ? light.artificial?.phase
          : 0;
    const basePhase = Number.isFinite(rawBasePhase) ? (rawBasePhase as number) : 0;
    const orbitAngle =
      orbitPeriodS > 0
        ? safePhaseAngle(basePhase, safeT, orbitPeriodS)
        : floorMod(basePhase, TWO_PI);
    const ca = Math.cos(orbitAngle);
    const sa = Math.sin(orbitAngle);

    out.center.x = orbitDistM * ca;
    out.center.y = 0;
    out.center.z = orbitDistM * sa;
    const vOrbit = orbitDistM * orbitOmega;
    const safeVOrbit = Number.isFinite(vOrbit) ? vOrbit : 0;
    out.centerVel.x = -safeVOrbit * sa;
    out.centerVel.y = 0;
    out.centerVel.z = safeVOrbit * ca;

    const rawTilt = light?.kind === 'orbital' ? light.orbit?.tiltRad : 0.25;
    const tiltRad = Number.isFinite(rawTilt) ? (rawTilt as number) : 0.25;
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

  const rawAngR = ring.star?.angularRadiusRad;
  const angR = Number.isFinite(rawAngR) ? (rawAngR as number) : 0.00465;
  const rawStarR =
    Math.sin(Math.min(Math.PI * 0.45, Math.max(1e-5, angR))) * out.starOrbitDistanceM;
  out.starRadiusM = Number.isFinite(rawStarR)
    ? Math.max(1_000, rawStarR)
    : SYSTEM_SPACE_SUN_RADIUS_M;
}

/** Updates `SystemSpaceShadowPlates` in place when `ring.light.kind === 'squares'`. */
export function updateShadowPlatesInto(
  ring: RingSpec,
  clockTimeS: number,
  out: SystemSpaceShadowPlates,
): boolean {
  if (!ring || !out || ring.light?.kind !== 'squares' || !ring.light.plates) return false;
  const p = ring.light.plates;
  const safeT = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const basePhase = Number.isFinite(p.phase) ? p.phase : 0;
  const periodS = Number.isFinite(p.periodS) && p.periodS > 0 ? p.periodS : 1;
  out.count = Number.isFinite(p.count) && p.count > 0 ? p.count : 0;
  out.plateRadiusM = Number.isFinite(p.plateRadiusM) && p.plateRadiusM >= 0 ? p.plateRadiusM : 0;
  out.angularLength =
    Number.isFinite(p.angularLength) && p.angularLength >= 0 ? p.angularLength : 0;
  out.phaseRad = safePhaseAngle(basePhase, safeT, periodS);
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
  if (!ring || !frame || !pos || !outPos || !outVel) return;
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const spinMps = Number.isFinite(ring.spinMps) ? ring.spinMps : 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const localS = Number.isFinite(pos.s) ? pos.s : 0;
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const rawAbsS = ts0 * TILE_BASE_M + localS;
  let angleFrac: number;
  if (Number.isFinite(rawAbsS)) {
    const scaled = (rawAbsS / circ) * TWO_PI;
    angleFrac = Number.isFinite(scaled) ? scaled : (floorMod(rawAbsS, circ) / circ) * TWO_PI;
  } else {
    const tiles = circ / TILE_BASE_M;
    const wrappedAbsS =
      Number.isFinite(tiles) && tiles > 0
        ? floorMod(floorMod(ts0, tiles) * TILE_BASE_M + floorMod(localS, circ), circ)
        : 0;
    angleFrac = (wrappedAbsS / circ) * TWO_PI;
  }
  const ringPhase = Number.isFinite(frame.ringPhaseRad) ? frame.ringPhaseRad : 0;
  const theta = ringPhase + (Number.isFinite(angleFrac) ? angleFrac : 0);
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  // `h` points inward toward the ring axis; outward beyond the floor corresponds to `h < 0`.
  const rawRLocal = radiusM - h;
  const rLocal = Number.isFinite(rawRLocal) ? Math.max(1, rawRLocal) : radiusM;
  const u = Number.isFinite(pos.u) ? pos.u : 0;

  const { center, centerVel, ex, axisDir, ez } = frame;
  const erX = c * ex.x + s * ez.x;
  const erY = c * ex.y + s * ez.y;
  const erZ = c * ex.z + s * ez.z;

  const etX = -s * ex.x + c * ez.x;
  const etY = -s * ex.y + c * ez.y;
  const etZ = -s * ex.z + c * ez.z;

  const px = center.x + rLocal * erX + u * axisDir.x;
  const py = center.y + rLocal * erY + u * axisDir.y;
  const pz = center.z + rLocal * erZ + u * axisDir.z;
  outPos.x = Number.isFinite(px) ? px : center.x;
  outPos.y = Number.isFinite(py) ? py : center.y;
  outPos.z = Number.isFinite(pz) ? pz : center.z;

  // At rim height or floor, `v_spin = (rLocal / R) * ring.spinMps` along spin tangent `+s`.
  const rawSpeed = (rLocal / radiusM) * spinMps;
  const speedAtRadius = Number.isFinite(rawSpeed) ? rawSpeed : 0;
  const vx = centerVel.x + speedAtRadius * etX;
  const vy = centerVel.y + speedAtRadius * etY;
  const vz = centerVel.z + speedAtRadius * etZ;
  outVel.x = Number.isFinite(vx) ? vx : centerVel.x;
  outVel.y = Number.isFinite(vy) ? vy : centerVel.y;
  outVel.z = Number.isFinite(vz) ? vz : centerVel.z;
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
  if (!ring || !frame || !starPos || !outPos) return;
  const sx = Number.isFinite(starPos.x) ? starPos.x : frame.center.x;
  const sy = Number.isFinite(starPos.y) ? starPos.y : frame.center.y;
  const sz = Number.isFinite(starPos.z) ? starPos.z : frame.center.z;
  const dx = sx - frame.center.x;
  const dy = sy - frame.center.y;
  const dz = sz - frame.center.z;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    outPos.ts0 = 0;
    outPos.s = 0;
    outPos.u = 0;
    outPos.h = 0;
    return;
  }

  const { ex, axisDir, ez } = frame;
  const u = dx * axisDir.x + dy * axisDir.y + dz * axisDir.z;
  const px = dx * ex.x + dy * ex.y + dz * ex.z;
  const pz = dx * ez.x + dy * ez.y + dz * ez.z;
  const rCyl = Math.hypot(px, pz);
  const theta = Math.atan2(pz, px);
  const ringPhase = Number.isFinite(frame.ringPhaseRad) ? frame.ringPhaseRad : 0;
  const relAngle = floorMod(theta - ringPhase, TWO_PI);
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const absS = floorMod((relAngle / TWO_PI) * circ, circ);
  const ts = fromAbsS(absS, circ);

  outPos.ts0 = ts.ts0;
  outPos.s = ts.s;
  outPos.u = Number.isFinite(u) ? u : 0;
  const h = radiusM - rCyl;
  outPos.h = Number.isFinite(h) ? h : 0;
}

/** Quintic Hermite step (`0` slope & `0` acceleration at `t = 0` and `t = 1`). */
export function smootherstep01(t: number): number {
  const x = !Number.isFinite(t) || t <= 0 ? 0 : Math.min(t, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}
