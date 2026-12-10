// Rotating O'Neill cylinder interior physics (design 01 & 36, #2219).
// Pure deterministic IEEE-754 arithmetic (zero allocations in hot helpers, zero side effects).
// Strictly no-op / constant surface gravity on open rings (`spec.ends !== 'caps'`).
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
import { MIN_SPIN_AXIS_CLEARANCE_M, type RingSpec } from '@arcward/core';

/** Standard Earth surface gravity, m/s^2 (docs/design/01-physics-and-scale.md). */
export const CYLINDER_G0_MPS2 = 9.80665;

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

/** Altitude gravity regime inside a closed rotating cylinder. */
export type MicrogravityZone = 'surface' | 'low-g' | 'micro-g' | 'zero-g';

/** Qualitative Coriolis deflection cue for HUDs and glider/craft flight assists. */
export interface CoriolisDeflectionHint {
  /** Coriolis coupling `2 * omega`, rad/s. */
  readonly couplingRadS: number;
  /** Qualitative intensity bucket (`'none'` on open rings). */
  readonly intensity: 'none' | 'subtle' | 'moderate' | 'strong';
  /** Sign of spinward deflection when rising (`+1` on active cylinders, `0` when dormant). */
  readonly riseDriftSign: 1 | 0;
  /**
   * Fractional surface weight increase per +10 m/s spinward motion:
   * `(1 + 10 / v_rim)^2 - 1` (`0` on open rings).
   */
  readonly weightShiftAt10Mps: number;
}

/** Full axial microgravity & rotation telemetry at altitude `altitudeM`. */
export interface AxialMicrogravityState {
  /** True iff `spec` is a valid closed O'Neill cylinder (`ends === 'caps'`, finite `radiusM > 0`). */
  readonly active: boolean;
  /** Sanitized altitude above the hull floor, metres (`>= 0`). */
  readonly altitudeM: number;
  /** Remaining radial fraction `clamp(1 - h / R, 0, 1)`: `1` at floor, `0` at central axis. */
  readonly radialFraction: number;
  /** Normalized microgravity blend `1 - radialFraction`: `0` at floor, `1` at central axis. */
  readonly zeroGFactor: number;
  /** Discrete gravity regime for craft flight tuning and HUD readouts. */
  readonly zone: MicrogravityZone;
  /** Static altitude-tapered centrifugal gravity `g_0 * radialFraction`, m/s^2. */
  readonly effectiveGravityMps2: number;
  /** Static altitude-tapered centrifugal gravity in standard g (`effectiveGravityMps2 / G0`). */
  readonly effectiveGravityG: number;
  /** Habitat angular rotation rate `omega = v_rim / R`, rad/s (`0` when inactive). */
  readonly angularVelocityRadS: number;
  /** Local tangential spin speed `omega * (R - h)` at `altitudeM`, m/s. */
  readonly localSpinSpeedMps: number;
  /** Comfort-scaled Coriolis deflection summary for craft/glider assist and HUD hints. */
  readonly coriolisDeflectionHint: CoriolisDeflectionHint;
}

const MAX_SPIN_RATIO_MAG = 1e6;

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
  return (
    Boolean(spec && typeof spec === 'object' && !Array.isArray(spec)) &&
    spec?.ends === 'caps' &&
    typeof spec.radiusM === 'number' &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
  );
}

/**
 * Rim tangential spin speed `v_rim = sqrt(g_0 * R)` (m/s), preferring a valid finite `spec.spinMps > 0`.
 * Returns `0` for degenerate/zero-gravity specs.
 */
export function cylinderRimSpeedMps(spec: CylinderPhysicsSpec | null | undefined): number {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    typeof spec.radiusM !== 'number' ||
    !Number.isFinite(spec.radiusM) ||
    spec.radiusM <= 0
  ) {
    return 0;
  }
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
 * Angular rotation velocity `omega = v_rim / R` (rad/s) for a closed O'Neill cylinder.
 * Returns `0` on open rings (`spec.ends !== 'caps'`) or invalid specs.
 */
export function cylinderAngularVelocityRadS(spec: CylinderPhysicsSpec | null | undefined): number {
  if (!isClosedCylinderPhysics(spec) || !spec) return 0;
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
 * - On **open rings** (`spec.ends !== 'caps'`): constant surface gravity `g_0 = spec.gravityG * G0`
 *   (strictly preserving existing ringworld walking/flight physics).
 * - On **closed O'Neill cylinders**: the exact frame above. At rest it is `g_0 * (R - h) / R`,
 *   falling linearly to the axis; moving spinward adds weight, anti-spinward removes it, and at
 *   altitude the same speed shifts it more, because the local spin speed is `omega * (R - h)`.
 * - Negative `altitudeM` (below the hull datum) clamps to the floor.
 */
export function effectiveGravityAt(
  spec: CylinderPhysicsSpec | null | undefined,
  altitudeM: number,
  spinwardSpeedMps = 0,
): number {
  const g0 = surfaceGravityMps2(spec);
  if (!isClosedCylinderPhysics(spec) || !spec || g0 <= 0) return g0;
  const h = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const omega = cylinderAngularVelocityRadS(spec);
  const r = axisRadiusM(spec.radiusM, h);
  const vs = Number.isFinite(spinwardSpeedMps) ? spinwardSpeedMps : 0;
  const vTheta = omega * r + vs;
  const gEff = (vTheta * vTheta) / r;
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
  if (omega <= 0 || !spec || !vel || typeof vel !== 'object') {
    out.as = 0;
    out.au = 0;
    out.ah = 0;
    return;
  }
  const vs = Number.isFinite(vel.vs) ? vel.vs : 0;
  const vh = Number.isFinite(vel.vh) ? vel.vh : 0;
  const h = typeof vel.altitudeM === 'number' && Number.isFinite(vel.altitudeM) ? vel.altitudeM : 0;
  const r = axisRadiusM(spec.radiusM, Math.max(0, h));
  const as = 2 * omega * vh + (vs * vh) / r;
  const ah = -(2 * omega * vs + (vs * vs) / r);
  out.as = Number.isFinite(as) ? cleanZero(as) : 0;
  out.au = 0;
  out.ah = Number.isFinite(ah) ? cleanZero(ah) : 0;
}

/**
 * Velocity-dependent rotating-frame acceleration of a body at `vel` (m/s^2):
 *
 * - Strictly `{ as: 0, au: 0, ah: 0 }` on open rings (`spec.ends !== 'caps'`).
 * - On closed cylinders:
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
 * hints at altitude `altitudeM` inside a closed O'Neill cylinder (strictly dormant on open rings).
 */
export function axialMicrogravityState(
  spec: CylinderPhysicsSpec | null | undefined,
  altitudeM: number,
): AxialMicrogravityState {
  const g0 = surfaceGravityMps2(spec);
  const safeH = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;

  if (!isClosedCylinderPhysics(spec) || !spec) {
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
  const zeroGFactor = cleanZero(1 - radialFraction);
  const effectiveGravityMps2 = cleanZero(g0 * radialFraction);
  const effectiveGravityG = cleanZero(effectiveGravityMps2 / CYLINDER_G0_MPS2);
  const vRim = cylinderRimSpeedMps(spec);
  const rawOmega = vRim > 0 ? vRim / spec.radiusM : 0;
  const omega = Number.isFinite(rawOmega) ? rawOmega : 0;
  const localSpinSpeedMps = cleanZero(vRim * radialFraction);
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

  const shiftRatio = vRim > 0 ? 1 + 10 / vRim : 1;
  const rawShift10 = Number.isFinite(shiftRatio) ? shiftRatio * shiftRatio - 1 : 0;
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
