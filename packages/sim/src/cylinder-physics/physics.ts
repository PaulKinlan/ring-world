// Rotating ring and O'Neill cylinder physics (design 01 & 36, #2219, #6004).
// Pure deterministic IEEE-754 arithmetic (zero allocations in hot helpers, zero side effects).
// End caps affect geometry, not the rotating frame.
//
// Right-handed local cylinder frame `(s, u, h)`:
// - `s`: spinward along the cylinder circumference (+s = direction of hull rotation)
// - `u`: axial along cylinder length (-widthM/2 .. +widthM/2)
// - `h`: radial inward ("up" toward the central rotation axis; h = 0 hull, h = R axis)
//
// Angular velocity vector: `omegaVec = -omega * uHat`, where `omega = v_rim / R = sqrt(g_0 / R)`.
// Motion is read in the exact rotating frame at radius `r = R - h` from the axis, where the
// inertial tangential speed is `v_theta = omega * r + v_s`:
//   `a_s = 2 * omega * v_h + v_s * v_h / r`   (Coriolis drift plus angular-momentum conservation)
//   `a_u = 0`                                  (axial motion parallel to the spin axis)
//   `a_h = -(v_theta^2) / r`                   (centrifugal `omega^2 r`, Coriolis `2 omega v_s`, `v_s^2 / r`)
// Nothing here is scaled or tuned: these are the same accelerations `rotatingFrameAcceleration`
// in `@arcward/core` integrates, so a HUD that reads this module agrees with the motion.
import {
  MIN_SPIN_AXIS_CLEARANCE_M,
  type RingSpec,
  rotatingFrameAcceleration,
  STANDARD_GRAVITY_MPS2,
} from '@arcward/core';

const scratch = { aS: 0, aU: 0, aH: 0 };

/** Standard Earth surface gravity, m/s^2 (docs/design/01-physics-and-scale.md). */
export const CYLINDER_G0_MPS2 = STANDARD_GRAVITY_MPS2;

/** Minimal `RingSpec` slice required by cylinder physics queries. */
export type CylinderPhysicsSpec = Pick<RingSpec, 'radiusM' | 'gravityG'> &
  Partial<Pick<RingSpec, 'ends' | 'spinMps' | 'rotationS'>>;

/** Local rotating-frame velocity vector in `(s, u, h)` metres per second. */
export interface CylinderVelocity {
  /** Height above the hull floor, metres (default `0`); sets the radius `R - h` of the frame. */
  readonly altitudeM?: number;
  /** Spinward speed relative to the hull (+s = with rotation), m/s. */
  readonly vs: number;
  /** Axial speed along the cylinder length, m/s. */
  readonly vu: number;
  /** Radial inward speed (+h = up toward the central axis), m/s. */
  readonly vh: number;
}

/** Local rotating-frame acceleration vector in `(s, u, h)` m/s^2. */
export interface CylinderAcceleration {
  readonly as: number;
  readonly au: number;
  readonly ah: number;
}

/** Mutable scratch target for zero-allocation `coriolisAccelerationInto`. */
export interface MutableCylinderAcceleration {
  as: number;
  au: number;
  ah: number;
}

/** Altitude gravity regime in a rotating habitat. */
export type MicrogravityZone = 'surface' | 'low-g' | 'micro-g' | 'zero-g';

/** Qualitative Coriolis deflection cue for HUDs and glider/craft flight assists. */
export interface CoriolisDeflectionHint {
  /** Coriolis coupling `2 * omega`, rad/s. */
  readonly couplingRadS: number;
  /** Qualitative intensity bucket (`'none'` on open rings). */
  readonly intensity: 'none' | 'subtle' | 'moderate' | 'strong';
  /** Sign of spinward deflection when rising (`+1` when spinning, `0` when stopped). */
  readonly riseDriftSign: 1 | 0;
  /**
   * Fractional local weight increase per +10 m/s spinward motion:
   * `(1 + 10 / v_local)^2 - 1` (`0` when the reference weight is zero).
   */
  readonly weightShiftAt10Mps: number;
}

/** Full axial microgravity & rotation telemetry at altitude `altitudeM`. */
export interface AxialMicrogravityState {
  /** True for any habitat with a valid rotating frame, including a stopped one. */
  readonly active: boolean;
  /** Sanitized altitude above the hull floor, metres (`>= 0`). */
  readonly altitudeM: number;
  /** Remaining radial fraction `clamp(1 - h / R, 0, 1)`: `1` at floor, `0` at central axis. */
  readonly radialFraction: number;
  /** Normalized microgravity blend `1 - radialFraction`, or `1` everywhere when stopped. */
  readonly zeroGFactor: number;
  /** Discrete gravity regime for craft flight tuning and HUD readouts. */
  readonly zone: MicrogravityZone;
  /** Static centrifugal gravity at the frame's guarded local radius, m/s^2. */
  readonly effectiveGravityMps2: number;
  /** Static altitude-tapered centrifugal gravity in standard g (`effectiveGravityMps2 / G0`). */
  readonly effectiveGravityG: number;
  /** Habitat angular rotation rate `omega = v_rim / R`, rad/s (`0` when inactive). */
  readonly angularVelocityRadS: number;
  /** Local tangential spin speed `omega * (R - h)` at `altitudeM`, m/s. */
  readonly localSpinSpeedMps: number;
  /** Coriolis deflection summary for craft/glider assist and HUD hints. */
  readonly coriolisDeflectionHint: CoriolisDeflectionHint;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, 1);
}

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function surfaceGravityMps2(spec: CylinderPhysicsSpec | null | undefined): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return CYLINDER_G0_MPS2;
  const gG =
    typeof spec.gravityG === 'number' && Number.isFinite(spec.gravityG) && spec.gravityG >= 0
      ? spec.gravityG
      : 1;
  const g0 = gG * CYLINDER_G0_MPS2;
  return Number.isFinite(g0) ? g0 : CYLINDER_G0_MPS2;
}

/** True when `spec` describes a closed rotating O'Neill cylinder (`ends === 'caps'`, positive finite radius). */
export function isClosedCylinderPhysics(spec: CylinderPhysicsSpec | null | undefined): boolean {
  return hasFrame(spec) && spec.ends === 'caps';
}

function hasFrame(spec: CylinderPhysicsSpec | null | undefined): spec is CylinderPhysicsSpec {
  return !!spec && !Array.isArray(spec) && Number.isFinite(spec.radiusM) && spec.radiusM > 0;
}

/**
 * Rim tangential spin speed `v_rim = sqrt(g_0 * R)` (m/s), preferring a valid finite `spec.spinMps > 0`.
 * Returns `0` for degenerate/zero-gravity specs.
 */
export function cylinderRimSpeedMps(spec: CylinderPhysicsSpec | null | undefined): number {
  if (!hasFrame(spec)) return 0;
  if (typeof spec.spinMps === 'number' && Number.isFinite(spec.spinMps) && spec.spinMps > 0) {
    return spec.spinMps;
  }
  const g0 = surfaceGravityMps2(spec);
  if (g0 <= 0) return 0;
  const prod = g0 * spec.radiusM;
  if (Number.isFinite(prod)) return Math.sqrt(prod);
  const split = Math.sqrt(g0) * Math.sqrt(spec.radiusM);
  return Number.isFinite(split) ? split : 0;
}

/**
 * Angular velocity `omega = v_rim / R` (rad/s) on open and closed habitats.
 */
export function cylinderAngularVelocityRadS(spec: CylinderPhysicsSpec | null | undefined): number {
  if (!hasFrame(spec)) return 0;
  const vRim = cylinderRimSpeedMps(spec);
  if (vRim <= 0) return 0;
  const omega = vRim / spec.radiusM;
  return Number.isFinite(omega) ? omega : 0;
}

/** Radius from the spin axis at height `h`, floored so `1 / r` stays bounded (as the core frame does). */
function axisRadiusM(radiusM: number, h: number): number {
  return Math.max(MIN_SPIN_AXIS_CLEARANCE_M, radiusM - h);
}

/**
 * Apparent outward gravity (m/s^2) of a body moving spinward at `v_s` at height `h`, from the exact
 * rotating frame: `(omega * r + v_s)^2 / r` with `r = R - h`, i.e. the centrifugal term
 * `omega^2 r`, the Coriolis weight shift `2 omega v_s` and `v_s^2 / r` together.
 *
 * Below datum the radius increases; near the axis the core clearance bounds the denominator.
 */
export function effectiveGravityAt(
  spec: CylinderPhysicsSpec | null | undefined,
  altitudeM: number,
  spinwardSpeedMps = 0,
): number {
  const g0 = surfaceGravityMps2(spec);
  if (!hasFrame(spec)) return g0;
  const h = Number.isFinite(altitudeM) ? altitudeM : 0;
  const omega = cylinderAngularVelocityRadS(spec);
  const gEff = -rotatingFrameAcceleration(spec.radiusM, omega, h, spinwardSpeedMps, 0, scratch).aH;
  return Number.isFinite(gEff) ? gEff : g0 * clamp01(1 - h / spec.radiusM);
}

/**
 * Zero-allocation velocity-dependent rotating-frame acceleration (m/s^2) written into `out`: the
 * Coriolis terms `2 * omega * v` plus the curvature terms `v_s * v_h / r` and `v_s^2 / r` that keep
 * angular momentum, with `r = R - altitudeM`. Together with `effectiveGravityAt(spec, h, 0)` (the
 * centrifugal `omega^2 r`) this is the whole of `rotatingFrameAcceleration`.
 */
export function coriolisAccelerationInto(
  spec: CylinderPhysicsSpec | null | undefined,
  vel: CylinderVelocity | null | undefined,
  out: MutableCylinderAcceleration,
): void {
  if (!out || typeof out !== 'object') return;
  const omega = cylinderAngularVelocityRadS(spec);
  if (!hasFrame(spec) || !vel || typeof vel !== 'object') {
    out.as = 0;
    out.au = 0;
    out.ah = 0;
    return;
  }
  const vs = Number.isFinite(vel.vs) ? vel.vs : 0;
  const vh = Number.isFinite(vel.vh) ? vel.vh : 0;
  const h = typeof vel.altitudeM === 'number' && Number.isFinite(vel.altitudeM) ? vel.altitudeM : 0;
  // Compatibility readout only: subtract the rest term from the same frame, never
  // apply a second deflection to motion that already integrates the full frame.
  const { aS: as, aH } = rotatingFrameAcceleration(spec.radiusM, omega, h, vs, vh, scratch);
  const ah = aH - rotatingFrameAcceleration(spec.radiusM, omega, h, 0, 0, scratch).aH;
  out.as = Number.isFinite(as) ? cleanZero(as) : 0;
  out.au = 0;
  out.ah = Number.isFinite(ah) ? cleanZero(ah) : 0;
}

/**
 * Velocity-dependent rotating-frame acceleration of a body at `vel` (m/s^2):
 *
 * On all rotating habitats:
 *   - `as = 2 * omega * v_h + v_s * v_h / r` (rising drifts spinward, falling anti-spinward)
 *   - `au = 0` (motion parallel to the axis)
 *   - `ah = -(2 * omega * v_s + v_s^2 / r)` (spinward motion feels heavier, anti-spinward lighter)
 */
export function coriolisAcceleration(
  spec: CylinderPhysicsSpec | null | undefined,
  vel: CylinderVelocity,
): CylinderAcceleration {
  const out: MutableCylinderAcceleration = { as: 0, au: 0, ah: 0 };
  coriolisAccelerationInto(spec, vel, out);
  return out;
}

/**
 * Computes the axial microgravity transition state, local spin velocity, and Coriolis HUD/assist
 * hints at altitude `altitudeM` on rings and cylinders.
 */
export function axialMicrogravityState(
  spec: CylinderPhysicsSpec | null | undefined,
  altitudeM: number,
): AxialMicrogravityState {
  const g0 = surfaceGravityMps2(spec);
  const safeH = Number.isFinite(altitudeM) ? altitudeM : 0;

  if (!hasFrame(spec)) {
    return {
      active: false,
      altitudeM: safeH,
      radialFraction: 1,
      zeroGFactor: 0,
      zone: 'surface',
      effectiveGravityMps2: g0,
      effectiveGravityG: g0 / CYLINDER_G0_MPS2,
      angularVelocityRadS: 0,
      localSpinSpeedMps: cylinderRimSpeedMps(spec),
      coriolisDeflectionHint: {
        couplingRadS: 0,
        intensity: 'none',
        riseDriftSign: 0,
        weightShiftAt10Mps: 0,
      },
    };
  }

  const radialFraction = clamp01(1 - safeH / spec.radiusM);
  const omega = cylinderAngularVelocityRadS(spec);
  const zeroGFactor = omega === 0 ? 1 : cleanZero(1 - radialFraction);
  const effectiveGravityMps2 = effectiveGravityAt(spec, safeH);
  const effectiveGravityG = cleanZero(effectiveGravityMps2 / CYLINDER_G0_MPS2);
  const localSpeed = omega * axisRadiusM(spec.radiusM, safeH);
  const localSpinSpeedMps = Number.isFinite(localSpeed) ? cleanZero(localSpeed) : 0;
  const rawCoupling = 2 * omega;
  const couplingRadS = Number.isFinite(rawCoupling) ? cleanZero(rawCoupling) : 0;

  let zone: MicrogravityZone = 'surface';
  if (zeroGFactor >= 0.95) zone = 'zero-g';
  else if (zeroGFactor >= 0.75) zone = 'micro-g';
  else if (zeroGFactor >= 0.25) zone = 'low-g';

  let intensity: CoriolisDeflectionHint['intensity'] = 'none';
  if (couplingRadS >= 0.05) intensity = 'strong';
  else if (couplingRadS >= 0.02) intensity = 'moderate';
  else if (couplingRadS > 0) intensity = 'subtle';

  const rawShift10 =
    effectiveGravityMps2 > 0 ? effectiveGravityAt(spec, safeH, 10) / effectiveGravityMps2 - 1 : 0;
  const shift10 = Number.isFinite(rawShift10) ? rawShift10 : 0;

  return {
    active: true,
    altitudeM: safeH,
    radialFraction,
    zeroGFactor,
    zone,
    effectiveGravityMps2,
    effectiveGravityG,
    angularVelocityRadS: omega,
    localSpinSpeedMps,
    coriolisDeflectionHint: {
      couplingRadS,
      intensity,
      riseDriftSign: couplingRadS > 0 ? 1 : 0,
      weightShiftAt10Mps: cleanZero(shift10),
    },
  };
}
