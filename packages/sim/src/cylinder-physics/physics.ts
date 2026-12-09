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
// Check: `omegaVec x r_from_axis = (-omega uHat) x (-(R - h) hHat) = +omega (R - h) sHat` (+s spinward).
// Therefore exact Coriolis acceleration `a_coriolis = -2 * (omegaVec x v)` is:
//   `a_s = +2 * omega * v_h`  (rising drifts spinward +s; falling drifts anti-spinward -s)
//   `a_u =  0`                (axial motion parallel to spin axis has zero Coriolis force)
//   `a_h = -2 * omega * v_s`  (spinward motion feels heavier -h; anti-spinward feels lighter +h)
import type { RingSpec } from '@arcward/core';
import { getCylinderKernelRuntime } from './wasm/runtime.ts';

/** Standard Earth surface gravity, m/s^2 (docs/design/01-physics-and-scale.md). */
export const CYLINDER_G0_MPS2 = 9.80665;

/**
 * Default comfort scale applied to Coriolis deflection (`0..1`).
 * `0.35` keeps jumps, gliding, and ballistics unmistakably curved inside Island Three / Rama
 * without inducing motion sickness; pass `1` for full physical strength or `0` to disable.
 */
export const DEFAULT_CORIOLIS_COMFORT_SCALE = 0.35;

/** Minimal `RingSpec` slice required by cylinder physics queries. */
export type CylinderPhysicsSpec = Pick<RingSpec, 'radiusM' | 'gravityG'> &
  Partial<Pick<RingSpec, 'ends' | 'spinMps' | 'rotationS'>>;

/** Local rotating-frame velocity vector in `(s, u, h)` metres per second. */
export interface CylinderVelocity {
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

/** Options controlling Coriolis scaling. */
export interface CoriolisOptions {
  /**
   * Comfort scale multiplier clamped to `[0, 1]`.
   * Defaults to `DEFAULT_CORIOLIS_COMFORT_SCALE` (`0.35`).
   */
  readonly comfortScale?: number;
}

/** Altitude gravity regime inside a closed rotating cylinder. */
export type MicrogravityZone = 'surface' | 'low-g' | 'micro-g' | 'zero-g';

/** Qualitative Coriolis deflection cue for HUDs and glider/craft flight assists. */
export interface CoriolisDeflectionHint {
  /** Effective comfort-scaled Coriolis coupling `2 * omega * comfortScale`, rad/s. */
  readonly couplingRadS: number;
  /** Qualitative intensity bucket (`'none'` on open rings or when comfortScale === 0). */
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

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, 1);
}

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function surfaceGravityMps2(spec: CylinderPhysicsSpec | null | undefined): number {
  const gG = spec && Number.isFinite(spec.gravityG) && spec.gravityG >= 0 ? spec.gravityG : 1;
  return gG * CYLINDER_G0_MPS2;
}

/** True when `spec` describes a closed rotating O'Neill cylinder (`ends === 'caps'`, positive finite radius). */
export function isClosedCylinderPhysics(spec: CylinderPhysicsSpec | null | undefined): boolean {
  return (
    spec?.ends === 'caps' &&
    typeof spec.radiusM === 'number' &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
  );
}

function validRadiusM(spec: CylinderPhysicsSpec | null | undefined): number {
  return spec &&
    typeof spec.radiusM === 'number' &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
    ? spec.radiusM
    : 0;
}

function validSpinMps(spec: CylinderPhysicsSpec | null | undefined): number {
  return spec &&
    typeof spec.spinMps === 'number' &&
    Number.isFinite(spec.spinMps) &&
    spec.spinMps > 0
    ? spec.spinMps
    : 0;
}

const ZONES: readonly MicrogravityZone[] = ['surface', 'low-g', 'micro-g', 'zero-g'];
const INTENSITIES: readonly CoriolisDeflectionHint['intensity'][] = [
  'none',
  'subtle',
  'moderate',
  'strong',
];

/**
 * Rim tangential spin speed `v_rim = sqrt(g_0 * R)` (m/s), preferring a valid finite `spec.spinMps > 0`.
 * Returns `0` for degenerate/zero-gravity specs.
 */
export function cylinderRimSpeedMps(spec: CylinderPhysicsSpec | null | undefined): number {
  const radiusM = validRadiusM(spec);
  if (radiusM <= 0) return 0;
  const spinMps = validSpinMps(spec);
  const g0 = surfaceGravityMps2(spec);
  const rt = getCylinderKernelRuntime();
  if (rt) return rt.exports.cylinderRimSpeed(radiusM, g0, spinMps);
  if (spinMps > 0) return spinMps;
  return g0 > 0 ? Math.sqrt(g0 * radiusM) : 0;
}

/**
 * Angular rotation velocity `omega = v_rim / R` (rad/s) for a closed O'Neill cylinder.
 * Returns `0` on open rings (`spec.ends !== 'caps'`) or invalid specs.
 */
export function cylinderAngularVelocityRadS(spec: CylinderPhysicsSpec | null | undefined): number {
  const closed = isClosedCylinderPhysics(spec);
  if (!closed || !spec) return 0;
  const g0 = surfaceGravityMps2(spec);
  const spinMps = validSpinMps(spec);
  const rt = getCylinderKernelRuntime();
  if (rt) return rt.exports.cylinderAngularVelocity(1, spec.radiusM, g0, spinMps);
  const vRim = cylinderRimSpeedMps(spec);
  if (vRim <= 0) return 0;
  return vRim / spec.radiusM;
}

/**
 * Altitude-dependent centrifugal gravity with spinward / anti-spinward weight shift (m/s^2).
 *
 * - On **open rings** (`spec.ends !== 'caps'`): returns constant surface gravity `g_0 = spec.gravityG * G0`
 *   (strictly preserving existing ringworld walking/flight physics).
 * - On **closed O'Neill cylinders** (`spec.ends === 'caps'`):
 *   `g(h, v_s) = g_0 * clamp(1 - h / R, 0, 1) * (1 + v_s / v_rim)^2`
 *   - Tapers linearly from `g_0` at `h = 0` to exact `0` at the central rotation axis `h >= R`.
 *   - Moving spinward (`v_s > 0`) increases apparent weight; moving anti-spinward (`v_s < 0`) reduces
 *     apparent weight (exact `0` when `v_s = -v_rim` cancels hull rotation).
 *   - Negative `altitudeM` (below hull datum, e.g. valley/ocean trench) clamps `radialFraction` to `1`.
 */
export function effectiveGravityAt(
  spec: CylinderPhysicsSpec | null | undefined,
  altitudeM: number,
  spinwardSpeedMps = 0,
): number {
  const g0 = surfaceGravityMps2(spec);
  const closed = isClosedCylinderPhysics(spec);
  const rt = getCylinderKernelRuntime();
  if (rt) {
    return rt.exports.effectiveGravityAt(
      closed ? 1 : 0,
      validRadiusM(spec),
      g0,
      validSpinMps(spec),
      altitudeM,
      spinwardSpeedMps,
    );
  }
  if (!closed || !spec || g0 <= 0) return g0;
  const h = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const radialFraction = clamp01(1 - h / spec.radiusM);
  if (radialFraction === 0) return 0;

  const vs = Number.isFinite(spinwardSpeedMps) ? spinwardSpeedMps : 0;
  const vRim = cylinderRimSpeedMps(spec);
  if (vRim <= 0 || vs === 0) return g0 * radialFraction;
  const spinRatio = 1 + vs / vRim;
  return g0 * radialFraction * spinRatio * spinRatio;
}

/**
 * Rotating-frame Coriolis acceleration `-2 * (omegaVec x v)` scaled by `comfortScale` (m/s^2).
 *
 * - Strictly `{ as: 0, au: 0, ah: 0 }` on open rings (`spec.ends !== 'caps'`) or when `comfortScale === 0`.
 * - On closed cylinders:
 *   - `as = +2 * omega * v_h * scale` (rising drifts spinward `+s`; falling drifts anti-spinward `-s`)
 *   - `au = 0` (motion parallel to cylinder axis experiences zero Coriolis deflection)
 *   - `ah = -2 * omega * v_s * scale` (spinward motion feels heavier `-h`; anti-spinward feels lighter `+h`)
 */
export function coriolisAcceleration(
  spec: CylinderPhysicsSpec | null | undefined,
  vel: CylinderVelocity,
  options?: CoriolisOptions,
): CylinderAcceleration {
  const closed = isClosedCylinderPhysics(spec);
  const scaleRaw = options?.comfortScale ?? DEFAULT_CORIOLIS_COMFORT_SCALE;
  const rt = getCylinderKernelRuntime();
  if (rt) {
    rt.exports.coriolisAcceleration(
      closed ? 1 : 0,
      validRadiusM(spec),
      surfaceGravityMps2(spec),
      validSpinMps(spec),
      vel.vs,
      vel.vh,
      scaleRaw,
    );
    return {
      as: rt.outScalarF64[0] as number,
      au: 0,
      ah: rt.outScalarF64[1] as number,
    };
  }
  const omega = cylinderAngularVelocityRadS(spec);
  if (omega <= 0) return { as: 0, au: 0, ah: 0 };
  const scale = clamp01(scaleRaw);
  if (scale <= 0) return { as: 0, au: 0, ah: 0 };

  const vs = Number.isFinite(vel.vs) ? vel.vs : 0;
  const vh = Number.isFinite(vel.vh) ? vel.vh : 0;
  const twoOmegaScaled = 2 * omega * scale;
  return {
    as: cleanZero(twoOmegaScaled * vh),
    au: 0,
    ah: cleanZero(-twoOmegaScaled * vs),
  };
}

/**
 * Computes the axial microgravity transition state, local spin velocity, and Coriolis HUD/assist
 * hints at altitude `altitudeM` inside a closed O'Neill cylinder (strictly dormant on open rings).
 */
export function axialMicrogravityState(
  spec: CylinderPhysicsSpec | null | undefined,
  altitudeM: number,
  options?: CoriolisOptions,
): AxialMicrogravityState {
  const g0 = surfaceGravityMps2(spec);
  const closed = isClosedCylinderPhysics(spec);
  const scaleRaw = options?.comfortScale ?? DEFAULT_CORIOLIS_COMFORT_SCALE;
  const rt = getCylinderKernelRuntime();
  if (rt) {
    rt.exports.evalAxialMicrogravity(
      closed ? 1 : 0,
      validRadiusM(spec),
      g0,
      validSpinMps(spec),
      altitudeM,
      scaleRaw,
    );
    const f = rt.outScalarF64;
    const i = rt.outScalarI32;
    return {
      active: closed,
      altitudeM: f[0] as number,
      radialFraction: f[1] as number,
      zeroGFactor: f[2] as number,
      zone: ZONES[i[0] as number] ?? 'surface',
      effectiveGravityMps2: f[3] as number,
      effectiveGravityG: f[4] as number,
      angularVelocityRadS: f[5] as number,
      localSpinSpeedMps: f[6] as number,
      coriolisDeflectionHint: {
        couplingRadS: f[7] as number,
        intensity: INTENSITIES[i[1] as number] ?? 'none',
        riseDriftSign: (i[2] as number) === 1 ? 1 : 0,
        weightShiftAt10Mps: f[8] as number,
      },
    };
  }
  const safeH = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;

  if (!closed || !spec) {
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
  const omega = vRim > 0 ? vRim / spec.radiusM : 0;
  const localSpinSpeedMps = cleanZero(vRim * radialFraction);
  const scale = clamp01(scaleRaw);
  const couplingRadS = cleanZero(2 * omega * scale);

  let zone: MicrogravityZone = 'surface';
  if (zeroGFactor >= 0.95) zone = 'zero-g';
  else if (zeroGFactor >= 0.75) zone = 'micro-g';
  else if (zeroGFactor >= 0.25) zone = 'low-g';

  let intensity: CoriolisDeflectionHint['intensity'] = 'none';
  if (couplingRadS >= 0.05) intensity = 'strong';
  else if (couplingRadS >= 0.02) intensity = 'moderate';
  else if (couplingRadS > 0) intensity = 'subtle';

  const shift10 = vRim > 0 ? (1 + 10 / vRim) * (1 + 10 / vRim) - 1 : 0;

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
