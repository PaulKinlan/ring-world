// Pure float64 spin-simulated gravity and rotating-frame acceleration contracts (design 01).
import { floorMod } from './coords.ts';
import type { RingSpec } from './ring-spec.ts';

/** Standard Earth gravity (m/s^2). */
export const STANDARD_GRAVITY_MPS2 = 9.80665;
/** Minimum radial clearance from the rotation axis (m) so `1 / r_eff` stays bounded. */
export const MIN_SPIN_AXIS_CLEARANCE_M = 1;
/** Upper safety bound on user-controlled spin gravity (multiples of g_0). */
export const MAX_SPIN_GRAVITY_G = 4;

const TWO_PI = 2 * Math.PI;
const STATIONARY_ORBITAL_DAY_S = 1e15;

/** Rotating-frame acceleration `(aS, aU, aH)` in the ring's local `(s, u, h)` basis (m/s^2). */
export interface RotatingFrameAccel {
  aS: number;
  aU: number;
  aH: number;
}

const scratchAccel: RotatingFrameAccel = { aS: 0, aU: 0, aH: 0 };

/** Surface gravity in Earth `g` units induced at `radiusM` by tangential spin speed `spinMps`: `v^2 / (R * g_0)`. */
export function spinGravityG(radiusM: number, spinMps: number): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0 || !Number.isFinite(spinMps) || spinMps <= 0) {
    return 0;
  }
  return (spinMps * spinMps) / (radiusM * STANDARD_GRAVITY_MPS2);
}

/** Tangential spin speed (m/s) required at `radiusM` to simulate `gravityG`: `sqrt(g * g_0 * R)`. */
export function spinSpeedForGravity(radiusM: number, gravityG: number): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0 || !Number.isFinite(gravityG) || gravityG <= 0) {
    return 0;
  }
  return Math.sqrt(gravityG * STANDARD_GRAVITY_MPS2 * radiusM);
}

/** Clamps tangential spin speed (m/s) to `[0, spinSpeedForGravity(radiusM, maxGravityG)]`. */
export function clampSpinSpeedMps(
  radiusM: number,
  spinMps: number,
  maxGravityG = MAX_SPIN_GRAVITY_G,
): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0 || !Number.isFinite(spinMps) || spinMps <= 0) {
    return 0;
  }
  const safeMaxG =
    Number.isFinite(maxGravityG) && maxGravityG > 0 ? maxGravityG : MAX_SPIN_GRAVITY_G;
  const maxSpin = spinSpeedForGravity(radiusM, safeMaxG);
  return Math.min(spinMps, maxSpin);
}

/** Angular spin rate `omega` (rad/s) for `radiusM` and tangential speed `spinMps`. */
export function spinOmegaRadS(radiusM: number, spinMps: number): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0 || !Number.isFinite(spinMps) || spinMps <= 0) {
    return 0;
  }
  return spinMps / radiusM;
}

/** Rotation rate in revolutions per minute (RPM). */
export function spinRpmFromSpeed(radiusM: number, spinMps: number): number {
  const omega = spinOmegaRadS(radiusM, spinMps);
  return omega > 0 ? (omega * 60) / TWO_PI : 0;
}

/** Tangential spin speed (m/s) corresponding to `rpm` at `radiusM`. */
export function spinSpeedFromRpm(radiusM: number, rpm: number): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0 || !Number.isFinite(rpm) || rpm <= 0) {
    return 0;
  }
  return (rpm * TWO_PI * radiusM) / 60;
}

/** Rotation period (seconds per revolution) for `circumferenceM` and `spinMps` (`0` when stopped). */
export function spinRotationPeriodS(circumferenceM: number, spinMps: number): number {
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(spinMps) ||
    spinMps <= 0
  ) {
    return 0;
  }
  return circumferenceM / spinMps;
}

/** True when a ring explicitly represents a stopped, zero-gravity configuration (`spinMps === 0 && gravityG === 0`). */
export function isZeroSpinRing(
  ring: Partial<Pick<RingSpec, 'spinMps' | 'gravityG'>> | null | undefined,
): boolean {
  return Boolean(ring && ring.spinMps === 0 && ring.gravityG === 0);
}

/**
 * Exact rotating-frame cylindrical acceleration `(aS, aU, aH)` in the ring's `(s, u, h)` basis:
 * - `+s` spinward, `+u` axial, `+h` radially inward ("up").
 * - `r_eff = max(MIN_SPIN_AXIS_CLEARANCE_M, radiusM - heightM)`, `v_theta = omegaRadS * r_eff + velS`.
 * - `aS = 2 * omegaRadS * velH + (velS * velH) / r_eff` (Coriolis deflection & angular-momentum conservation).
 * - `aU = 0`.
 * - `aH = -(v_theta * v_theta) / r_eff` (centrifugal gravity + Eötvös term + quadratic radial scaling).
 */
export function rotatingFrameAcceleration(
  radiusM: number,
  omegaRadS: number,
  heightM: number,
  velS: number,
  velH: number,
  out: RotatingFrameAccel = { aS: 0, aU: 0, aH: 0 },
): RotatingFrameAccel {
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : MIN_SPIN_AXIS_CLEARANCE_M;
  const safeOmega = Number.isFinite(omegaRadS) && omegaRadS >= 0 ? omegaRadS : 0;
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const safeVS = Number.isFinite(velS) ? velS : 0;
  const safeVH = Number.isFinite(velH) ? velH : 0;
  const rEff = Math.max(MIN_SPIN_AXIS_CLEARANCE_M, safeR - safeH);
  const vTheta = safeOmega * rEff + safeVS;
  out.aS = 2 * safeOmega * safeVH + (safeVS * safeVH) / rEff;
  out.aU = 0;
  out.aH = -(vTheta * vTheta) / rEff;
  return out;
}

/** Effective apparent outward gravity in Earth `g` units at `heightM` and tangential velocity `velS`. */
export function effectiveSpinGravityG(
  radiusM: number,
  omegaRadS: number,
  heightM = 0,
  velS = 0,
): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0) return 0;
  const rot = rotatingFrameAcceleration(radiusM, omegaRadS, heightM, velS, 0, scratchAccel);
  return -rot.aH / STANDARD_GRAVITY_MPS2;
}

/**
 * Returns a copy of `ring` with its spin speed set to `spinMps` (clamped to `[0, 4g]`), updating
 * derived `gravityG = v^2 / (R * g_0)` and `rotationS = C / v`. When `ring.light.kind === 'orbital'`,
 * also updates `orbit.dayLengthS` and shifts `orbit.phase` continuously at `timeS`.
 */
export function applySpinToRingSpec(ring: RingSpec, spinMps: number, timeS = 0): RingSpec {
  const clampedSpin = clampSpinSpeedMps(ring.radiusM, spinMps);
  const gravityG = spinGravityG(ring.radiusM, clampedSpin);
  const rotationS = spinRotationPeriodS(ring.circumferenceM, clampedSpin);

  if (ring.light.kind !== 'orbital') {
    return {
      ...ring,
      spinMps: clampedSpin,
      gravityG,
      rotationS,
    };
  }

  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const oldOrbit = ring.light.orbit;
  const oldDay =
    Number.isFinite(oldOrbit.dayLengthS) && oldOrbit.dayLengthS > 0
      ? oldOrbit.dayLengthS
      : Number.isFinite(ring.rotationS) && ring.rotationS > 0
        ? ring.rotationS
        : STATIONARY_ORBITAL_DAY_S;
  const oldPhase = Number.isFinite(oldOrbit.phase) ? oldOrbit.phase : 0;

  let newDay: number;
  let newPhase: number;
  if (clampedSpin > 0 && rotationS > 0) {
    newDay = rotationS;
    newPhase = floorMod(oldPhase + TWO_PI * safeTimeS * (1 / oldDay - 1 / newDay), TWO_PI);
  } else {
    newDay = STATIONARY_ORBITAL_DAY_S;
    newPhase = floorMod(oldPhase + TWO_PI * (safeTimeS / oldDay), TWO_PI);
  }

  return {
    ...ring,
    spinMps: clampedSpin,
    gravityG,
    rotationS,
    light: {
      kind: 'orbital',
      orbit: {
        tiltRad: oldOrbit.tiltRad,
        dayLengthS: newDay,
        phase: newPhase,
      },
    },
  };
}
