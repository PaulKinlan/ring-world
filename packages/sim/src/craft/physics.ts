// Pure rotating-ring cylindrical kinematics and atmosphere density model
// (docs/design/01-physics-and-scale.md, docs/tasks/sim-flycycle-and-boost.md).
import { isZeroSpinRing, type RingSpec } from '@arcward/core';
import { STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import {
  AIR_THICKNESS_1G_M,
  ATMOSPHERE_FADE_FRACTION,
  EARTH_SCALE_HEIGHT_M,
  MIN_AXIS_CLEARANCE_M,
} from './tuning.ts';
import type { CraftAccel } from './types.ts';

/** Validated ring gravity in `g` units (`0` when stopped via isZeroSpinRing; else defaults safely to 1 g on non-finite or <= 0 inputs). */
export function safeGravityG(
  ring: (Pick<RingSpec, 'gravityG'> & Partial<Pick<RingSpec, 'spinMps'>>) | null | undefined,
): number {
  if (!ring) return 1;
  if (isZeroSpinRing(ring)) return 0;
  const g = ring.gravityG;
  return typeof g === 'number' && Number.isFinite(g) && g > 0 ? g : 1;
}

/** Apparent centrifugal surface gravity on `ring`, m/s^2. */
export function ringGravityMps2(
  ring: (Pick<RingSpec, 'gravityG'> & Partial<Pick<RingSpec, 'spinMps'>>) | null | undefined,
): number {
  return safeGravityG(ring) * STANDARD_GRAVITY_MPS2;
}

/**
 * Angular spin rate `omega` of `ring`, rad/s.
 * Uses `ring.spinMps / ring.radiusM` when both are finite and positive, returns `0` when
 * `isZeroSpinRing(ring)` holds, otherwise derives `sqrt(g / R)` from `ringGravityMps2(ring)`.
 */
export function ringOmegaRadS(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'> | null | undefined,
): number {
  if (!ring || !Number.isFinite(ring.radiusM) || ring.radiusM <= 0) return 0;
  if (isZeroSpinRing(ring)) return 0;
  if (Number.isFinite(ring.spinMps) && ring.spinMps > 0) {
    return ring.spinMps / ring.radiusM;
  }
  return Math.sqrt(ringGravityMps2(ring) / ring.radiusM);
}

/**
 * Atmosphere slab thickness for `ring`, metres. Local mirror of `ringAirThicknessM` in
 * `packages/render/src/sky/geometry.ts:102-106` so aerodynamic drag reaches exact zero at
 * the visible atmosphere top (`30 km` at 1 g with tall rims).
 */
export function craftAirThicknessM(
  ring: Pick<RingSpec, 'gravityG' | 'rimWallHeightM'> | null | undefined,
): number {
  const g = Math.max(0.1, safeGravityG(ring));
  const scaled = AIR_THICKNESS_1G_M / g;
  const rimH = ring?.rimWallHeightM;
  if (typeof rimH !== 'number' || !Number.isFinite(rimH)) return scaled;
  return Math.min(scaled, Math.max(100, rimH * 0.95));
}

/**
 * Relative atmospheric density at height `heightM` above datum (1 = Earth sea level).
 * Returns exact `0` on vacuum rings (`atmosphere.density <= 0`) and at/above `craftAirThicknessM`,
 * with a smooth cubic Hermite taper across the top 15% of the atmosphere slab.
 */
export function airDensityAt(
  ring:
    | (Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM'> &
        Partial<Pick<RingSpec, 'radiusM' | 'spinMps' | 'ends'>>)
    | null
    | undefined,
  heightM: number,
): number {
  if (!ring) return 0;
  const d0 = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(d0) || d0 <= 0) return 0;
  const h = Number.isFinite(heightM) ? heightM : 0;
  const rawG = safeGravityG(ring);
  const topM = craftAirThicknessM(ring);
  if (!(topM > 0) || h >= topM) return 0;
  if (rawG === 0 && ring.ends === 'caps') return d0;
  const g = Math.max(0.1, rawG);
  const scaleHeightM = EARTH_SCALE_HEIGHT_M / g;
  const base = d0 * Math.exp(-Math.max(0, h) / scaleHeightM);
  const fadeStart = topM * (1 - ATMOSPHERE_FADE_FRACTION);
  if (h <= fadeStart) return base;
  const t = (h - fadeStart) / (topM - fadeStart);
  const taper = 1 - t * t * (3 - 2 * t);
  return base * taper;
}

/**
 * Axis clearance (m) below which the craft's rotating frame floors the radius `r = R - h`: the
 * 1 km craft default on rings, but at most 3% of the radius (and at least 50 m) on a closed
 * cylinder, whose whole radius can be a few kilometres, so near-axis flight is not forced to a
 * rotation radius far larger than the habitat's.
 */
export function craftAxisClearanceM(
  ring: Pick<RingSpec, 'radiusM' | 'ends'> | null | undefined,
): number {
  const R = ring?.radiusM;
  if (ring?.ends === 'caps' && typeof R === 'number' && Number.isFinite(R) && R > 0) {
    return Math.min(MIN_AXIS_CLEARANCE_M, Math.max(50, R * 0.03));
  }
  return MIN_AXIS_CLEARANCE_M;
}

/**
 * Exact rotating-frame cylindrical acceleration `(aS, aU, aH)` in the ring's `(s, u, h)` basis:
 * - `+s` spinward, `+u` axial across ring, `+h` radially inward ("up").
 * - `r_eff = max(axisFloorM, radiusM - heightM)`, `v_theta = omega * r_eff + velS`.
 * - `aS = 2 * omega * velH + (velS * velH) / r_eff` (exact angular-momentum conservation).
 * - `aU = 0` (zero Coriolis along spin axis).
 * - `aH = -(v_theta * v_theta) / r_eff` (anti-spinward flight at `-omega * r_eff` yields exact 0).
 *
 * `axisFloorM` defaults to `MIN_AXIS_CLEARANCE_M` (the WASM kernel's value); pass
 * `craftAxisClearanceM(ring)` to integrate a closed cylinder down to its own clearance.
 */
export function rotatingFrameAccel(
  radiusM: number,
  omega: number,
  heightM: number,
  velS: number,
  velH: number,
  out: CraftAccel = { aS: 0, aU: 0, aH: 0 },
  axisFloorM: number = MIN_AXIS_CLEARANCE_M,
): CraftAccel {
  const target = out && typeof out === 'object' ? out : { aS: 0, aU: 0, aH: 0 };
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : MIN_AXIS_CLEARANCE_M;
  const safeOmega = Number.isFinite(omega) ? omega : 0;
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const safeVS = Number.isFinite(velS) ? velS : 0;
  const safeVH = Number.isFinite(velH) ? velH : 0;
  const floorM = Number.isFinite(axisFloorM) && axisFloorM > 0 ? axisFloorM : MIN_AXIS_CLEARANCE_M;
  const rEff = Math.max(floorM, safeR - safeH);
  const vTheta = safeOmega * rEff + safeVS;
  target.aS = 2 * safeOmega * safeVH + (safeVS * safeVH) / rEff;
  target.aU = 0;
  target.aH = -(vTheta * vTheta) / rEff;
  return target;
}
