// Exact rotating-frame outer-hull spin gravity and closed-form analytic free-drift trajectory
// (docs/tasks/sim-hull-walk.md, docs/design/60-the-hull-walk.md).
//
// Right-handed ring frame `(s, u, h)` matches `@arcward/core` `spin.ts`:
// - `+s`: spinward along datum circumference `C = 2*pi*R`
// - `+u`: axial across ring width (`-widthM/2 .. +widthM/2`)
// - `+h`: radially inward toward spin axis (`h = 0` interior floor, `h < 0` outside underside hull!)
//
// At height `h`, the radial distance from the spin axis is `r = R - h` (> R outside the hull).
// A released body moves along an exact force-free inertial straight line `(X(t), Y(t), U(t))`
// and is projected back into the co-rotating ring frame with cancellation-free float64 identities
// so accuracy stays sub-millimetre from O'Neill cylinders (`R = 3.2 km`) to great rings (`R = 1.5e11 m`).
import {
  isZeroSpinRing,
  MIN_SPIN_AXIS_CLEARANCE_M,
  type RingPos,
  type RingSpec,
  rotatingFrameAcceleration,
  spinOmegaRadS,
  spinSpeedForGravity,
} from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import type { FreeDriftSample, HullVelocity } from './types.ts';

const scratchAccel = { aS: 0, aU: 0, aH: 0 };

/** Minimal `RingSpec` slice required by hull-walk physics queries. */
export type HullPhysicsSpec = Pick<RingSpec, 'radiusM' | 'circumferenceM' | 'gravityG'> &
  Partial<Pick<RingSpec, 'spinMps' | 'rotationS' | 'widthM'>>;

/** Radial distance from the spin axis at height `h` (`r = max(MIN_CLEARANCE, R - h)`). */
export function hullAxisRadiusM(radiusM: number, h: number): number {
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : MIN_SPIN_AXIS_CLEARANCE_M;
  const safeH = Number.isFinite(h) ? h : 0;
  return Math.max(MIN_SPIN_AXIS_CLEARANCE_M, safeR - safeH);
}

/**
 * Angular spin rate `omega = v_rim / R` (rad/s) for ANY rotating ring or cylinder.
 * Returns `0` for explicitly stopped zero-spin rings (`spinMps === 0 && gravityG === 0`).
 */
export function ringAngularRateRadS(spec: HullPhysicsSpec | null | undefined): number {
  if (!spec || typeof spec !== 'object') return 0;
  if (isZeroSpinRing(spec)) return 0;
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 0;
  if (R <= 0) return 0;
  if (typeof spec.spinMps === 'number' && Number.isFinite(spec.spinMps) && spec.spinMps > 0) {
    return spinOmegaRadS(R, spec.spinMps);
  }
  const gG = Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 0;
  if (gG <= 0) return 0;
  const vRim = spinSpeedForGravity(R, gG);
  return spinOmegaRadS(R, vRim);
}

/**
 * Exact apparent outward spin gravity (m/s^2) pulling a body AWAY from the outer hull (`-h` direction)
 * at height `h` and ring-relative spinward velocity `vS`: `(omega * r + vS)^2 / r` where `r = R - h`.
 * Uses `@arcward/core` `rotatingFrameAcceleration` directly so physics agrees everywhere.
 */
export function outwardSpinGravityMps2(
  spec: HullPhysicsSpec | null | undefined,
  h: number,
  vS = 0,
): number {
  if (!spec || typeof spec !== 'object' || !(spec.radiusM > 0) || !Number.isFinite(spec.radiusM)) {
    return 0;
  }
  const omega = ringAngularRateRadS(spec);
  const safeVS = Number.isFinite(vS) ? vS : 0;
  if (omega <= 0 && safeVS === 0) return 0;
  rotatingFrameAcceleration(spec.radiusM, omega, h, safeVS, 0, scratchAccel);
  const gOut = -scratchAccel.aH;
  return Number.isFinite(gOut) && gOut > 0 ? gOut : 0;
}

/** Allocates a reusable `FreeDriftSample` for zero-allocation `evaluateFreeDriftInto`. */
export function createFreeDriftSample(): FreeDriftSample {
  return {
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    vel: { vS: 0, vU: 0, vH: 0 },
    elapsedS: 0,
    radialRadiusM: 0,
    radialSeparationM: 0,
    driftDistanceM: 0,
    deltaS: 0,
    deltaU: 0,
    deltaH: 0,
  };
}

/**
 * Evaluates the exact closed-form inertial free-drift trajectory of a body released at
 * `(releasePos, releaseVel)` at elapsed time `elapsedS >= 0`, projected into the rotating ring frame.
 *
 * Zero heap allocations; writes results directly into `out`.
 */
export function evaluateFreeDriftInto(
  spec: HullPhysicsSpec,
  releasePos: RingPos,
  releaseVel: HullVelocity,
  elapsedS: number,
  out: FreeDriftSample,
): FreeDriftSample {
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 1;
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 2 * Math.PI * R;
  const omega = ringAngularRateRadS(spec);
  const t = Number.isFinite(elapsedS) && elapsedS > 0 ? elapsedS : 0;

  const h0 = Number.isFinite(releasePos.h) ? releasePos.h : 0;
  const u0 = Number.isFinite(releasePos.u) ? releasePos.u : 0;
  const vS0 = Number.isFinite(releaseVel.vS) ? releaseVel.vS : 0;
  const vU0 = Number.isFinite(releaseVel.vU) ? releaseVel.vU : 0;
  const vH0 = Number.isFinite(releaseVel.vH) ? releaseVel.vH : 0;

  const r0 = hullAxisRadiusM(R, h0);
  if (t === 0) {
    out.pos.ts0 = releasePos.ts0;
    out.pos.s = releasePos.s;
    out.pos.u = u0;
    out.pos.h = h0;
    out.vel.vS = vS0;
    out.vel.vU = vU0;
    out.vel.vH = vH0;
    out.elapsedS = 0;
    out.radialRadiusM = r0;
    out.radialSeparationM = 0;
    out.driftDistanceM = 0;
    out.deltaS = 0;
    out.deltaU = 0;
    out.deltaH = 0;
    return out;
  }

  // Exact inertial straight line in cross-section plane with release point on +X axis (`phi_0 = 0`):
  //   X(t) = r0 - vH0 * t           (radial outward = +X, since dr/dt = -vH)
  //   Y(t) = (omega * r0 + vS0) * t (inertial tangential velocity along +Y)
  const vX = -vH0;
  const vY = omega * r0 + vS0;
  const dX = vX * t;
  const X = r0 + dX;
  const Y = vY * t;
  const r = Math.hypot(X, Y);

  // Cancellation-free radial separation:
  //   r(t) - r0 = (r^2 - r0^2) / (r + r0) = (2 * r0 * dX + dX^2 + Y^2) / (r + r0)
  const denomR = r + r0;
  const deltaR = denomR > 0 ? (2 * r0 * dX + dX * dX + Y * Y) / denomR : 0;
  const deltaH = -deltaR;
  const h = h0 + deltaH;

  // Cancellation-free ring-frame angle `deltaTheta = atan2(Y, X) - omega * t`:
  const phi = omega * t;
  let deltaTheta: number;
  if (Math.abs(phi) < 0.25) {
    // Rotate (X, Y) by -phi using cancellation-free (1 - cos(phi)) and Horner (phi - sin(phi)).
    const halfSin = Math.sin(0.5 * phi);
    const oneMinusCos = 2 * halfSin * halfSin;
    const phi2 = phi * phi;
    const phiMinusSin =
      phi *
      phi2 *
      (1 / 6 - phi2 * (1 / 120 - phi2 * (1 / 5040 - phi2 * (1 / 362880 - phi2 / 39916800))));
    const sinPhi = Math.sin(phi);
    const xRot = X * (1 - oneMinusCos) + Y * sinPhi;
    const yRot = r0 * phiMinusSin + vS0 * t - dX * sinPhi - Y * oneMinusCos;
    deltaTheta = Math.atan2(yRot, xRot);
  } else {
    deltaTheta = Math.atan2(Y, X) - phi;
  }

  const deltaS = R * deltaTheta;
  const deltaU = vU0 * t;

  // Exact ring-relative linear velocity at radius r(t):
  //   dr/dt   = (X * vX + Y * vY) / r  =>  vH = -dr/dt
  //   v_theta = (X * vY - Y * vX) / r  = (r0 * (omega * r0 + vS0)) / r  (conserved L / r)
  //   vS      = v_theta - omega * r    = (r0 * vS0 - omega * (r + r0) * deltaR) / r
  const vH = r > 0 ? -(X * vX + Y * vY) / r : vH0;
  const vS = r > 0 ? (r0 * vS0 - omega * denomR * deltaR) / r : vS0;

  // Wrap datum-arc displacement cleanly in place into `out.pos` (zero heap allocations).
  out.pos.ts0 = releasePos.ts0;
  out.pos.s = releasePos.s + deltaS;
  out.pos.u = u0 + deltaU;
  out.pos.h = h;
  wrapPos(out.pos, C);
  out.vel.vS = vS;
  out.vel.vU = vU0;
  out.vel.vH = vH;
  out.elapsedS = t;
  out.radialRadiusM = r;
  out.radialSeparationM = deltaR;
  out.driftDistanceM = Math.hypot(deltaS, deltaU, deltaH);
  out.deltaS = deltaS;
  out.deltaU = deltaU;
  out.deltaH = deltaH;
  return out;
}

/** Evaluates the exact closed-form free-drift sample at `elapsedS` and returns a fresh object. */
export function evaluateFreeDriftAt(
  spec: HullPhysicsSpec,
  releasePos: RingPos,
  releaseVel: HullVelocity,
  elapsedS: number,
): FreeDriftSample {
  return evaluateFreeDriftInto(spec, releasePos, releaseVel, elapsedS, createFreeDriftSample());
}

/**
 * Samples `sampleCount` evenly spaced points along the exact free-drift trajectory over `[0, durationS]`.
 * Intended for tether/HUD arc visualization (`render-hull` / `web-hull-walk`).
 */
export function sampleFreeDriftPath(
  spec: HullPhysicsSpec,
  releasePos: RingPos,
  releaseVel: HullVelocity,
  durationS: number,
  sampleCount = 32,
): FreeDriftSample[] {
  const n = Math.max(2, Math.min(256, Math.floor(sampleCount)));
  const safeDur = Number.isFinite(durationS) && durationS > 0 ? durationS : 0;
  const out: FreeDriftSample[] = [];
  for (let i = 0; i < n; i++) {
    const t = (safeDur * i) / (n - 1);
    out.push(evaluateFreeDriftAt(spec, releasePos, releaseVel, t));
  }
  return out;
}
