// Pure deterministic types & constants for rotating-frame anti-spin ballistic Coriolis hops
// (docs/design/01-physics-and-scale.md, docs/design/21-player-movement-and-camera.md, Refs #173).
import type { RingPos, RingSpec } from '@arcward/core';

/** Feature flag identifier reserved for the upcoming HUD/web integration (PR 2/2). */
export const CORIOLIS_HOPS_FLAG = 'coriolis-hops';

/** Standard surface gravity acceleration g_0, m/s^2 (design 01). */
export const CORIOLIS_HOP_STANDARD_G_MPS2 = 9.80665;

/** Minimum radial clearance from the spin axis so 1 / r_eff stays bounded, metres. */
export const CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M = 10;

/** Default RK4 integration timestep for ballistic hop arcs, seconds. */
export const CORIOLIS_HOP_DEFAULT_STEP_S = 0.05;

/** Maximum RK4 integration steps allowed per solve call to bound worst-case CPU time. */
export const CORIOLIS_HOP_MAX_STEPS = 4096;

/** Default integration horizon cap for high anti-spinward float arcs, seconds. */
export const CORIOLIS_HOP_MAX_TIME_S = 600;

/** Upper clamp on the spinward high-grip banking traction factor. */
export const CORIOLIS_HOP_MAX_GRIP_FACTOR = 3.0;

/** Minimal ring geometry slice needed for rotating-frame Coriolis hop physics. */
export type CoriolisHopRingInput = Pick<RingSpec, 'radiusM' | 'gravityG' | 'circumferenceM'> &
  Partial<Pick<RingSpec, 'spinMps' | 'widthM' | 'ends' | 'ringClass'>>;

/**
 * Instantaneous rotating-frame effective gravity, Coriolis acceleration, and spinward
 * high-grip banking factor at ring-relative velocity `(velSMps, velHMps)` and altitude `heightM`.
 *
 * Sign convention (`(s, u, h)` right-handed local frame):
 * - `+s`: spinward (with hull rotation), `-s`: anti-spinward (against rotation)
 * - `+u`: axial across the ring (zero Coriolis acceleration)
 * - `+h`: radially inward ("up" toward the spin axis)
 */
export interface CoriolisGravityState {
  readonly valid: boolean;
  readonly radiusM: number;
  readonly rEffM: number;
  readonly g0Mps2: number;
  readonly vSpinMps: number;
  readonly omegaRadS: number;
  readonly localSpinMps: number;
  readonly inertialTangentialMps: number;
  /** Effective downward centrifugal acceleration `g_eff = (omega * r_eff + v_s)^2 / r_eff`, m/s^2. */
  readonly gEffMps2: number;
  /** Ratio `g_eff / g_0` (`< 1` anti-spinward lighter, `1` static at surface, `> 1` spinward heavier). */
  readonly gRatio: number;
  /** Apparent weight reduction `1 - gRatio` (positive when anti-spinward lighter, `1` at weightlessness). */
  readonly weightReductionFraction: number;
  /** Spinward high-grip banking traction multiplier (`clamp(gRatio, 0, CORIOLIS_HOP_MAX_GRIP_FACTOR)`). */
  readonly spinwardGripFactor: number;
  /** Effective apparent gravity in Earth `g` units (`gEffMps2 / 9.80665`). */
  readonly bankingLoadG: number;
  /** Pure Coriolis tangential acceleration `a_cor,s = +2 * omega * v_h`, m/s^2. */
  readonly coriolisAccelSMps2: number;
  /** Pure Coriolis vertical acceleration `a_cor,h = -2 * omega * v_s`, m/s^2. */
  readonly coriolisAccelHMps2: number;
  /** Cylindrical curvature tangential acceleration `(v_s * v_h) / r_eff`, m/s^2. */
  readonly curvatureAccelSMps2: number;
  /** Cylindrical curvature vertical acceleration `-(v_s * v_s) / r_eff`, m/s^2. */
  readonly curvatureAccelHMps2: number;
  /** Total rotating-frame tangential acceleration `a_s = 2 * omega * v_h + (v_s * v_h) / r_eff`, m/s^2. */
  readonly totalAccelSMps2: number;
  /** Total axial acceleration `a_u = 0` (parallel to spin axis). */
  readonly totalAccelUMps2: number;
  /** Total radial inward acceleration `a_h = -g_eff`, m/s^2. */
  readonly totalAccelHMps2: number;
}

/** Mutable version of `CoriolisGravityState` for zero-allocation hot evaluation. */
export interface MutableCoriolisGravityState {
  valid: boolean;
  radiusM: number;
  rEffM: number;
  g0Mps2: number;
  vSpinMps: number;
  omegaRadS: number;
  localSpinMps: number;
  inertialTangentialMps: number;
  gEffMps2: number;
  gRatio: number;
  weightReductionFraction: number;
  spinwardGripFactor: number;
  bankingLoadG: number;
  coriolisAccelSMps2: number;
  coriolisAccelHMps2: number;
  curvatureAccelSMps2: number;
  curvatureAccelHMps2: number;
  totalAccelSMps2: number;
  totalAccelUMps2: number;
  totalAccelHMps2: number;
}

/** Launch conditions for solving a rotating-frame ballistic Coriolis hop. */
export interface CoriolisHopLaunchInput {
  readonly startPos: Readonly<RingPos>;
  /** Initial spinward tangential velocity (`+` spinward, `-` anti-spinward), m/s. */
  readonly velSMps: number;
  /** Initial axial velocity across the ring (`+u`), m/s. Defaults to `0`. */
  readonly velUMps?: number;
  /** Initial upward radial velocity (`+h`), m/s. */
  readonly velHMps: number;
  /** Landing ground altitude datum, m. Defaults to `startPos.h`. */
  readonly groundHeightM?: number;
  /** Integration timestep `dt` in seconds. Defaults to `CORIOLIS_HOP_DEFAULT_STEP_S` (`0.05`). */
  readonly stepS?: number;
  /** Maximum simulation horizon in seconds. Defaults to `CORIOLIS_HOP_MAX_TIME_S` (`600`). */
  readonly maxTimeS?: number;
  /** Maximum number of trajectory samples to record (`0` omits sample allocations). */
  readonly recordSamples?: number;
}

/** Mutable fixed-tick step state for live ballistic Coriolis hop integration. */
export interface CoriolisHopStepState {
  readonly pos: RingPos;
  velSMps: number;
  velUMps: number;
  velHMps: number;
  elapsedS: number;
  airborne: boolean;
  peakHeightM: number;
  deltaSM: number;
  deltaUM: number;
}

/** One sampled point along a solved Coriolis ballistic hop arc. */
export interface CoriolisHopTrajectorySample {
  readonly timeS: number;
  readonly deltaSM: number;
  readonly deltaUM: number;
  readonly heightM: number;
  readonly velSMps: number;
  readonly velUMps: number;
  readonly velHMps: number;
  readonly gRatio: number;
}

/** Complete analytical + RK4 solution of a rotating-frame ballistic hop. */
export interface CoriolisHopSolution {
  readonly valid: boolean;
  readonly landed: boolean;
  /** True when anti-spinward speed reaches orbital weightlessness or fails to land before horizon. */
  readonly weightlessEscape: boolean;
  readonly airtimeS: number;
  readonly apexHeightM: number;
  readonly apexGainM: number;
  /** Signed circumferential arc displacement `deltaS`, metres (`< 0` anti-spinward). */
  readonly rangeSM: number;
  /** Signed axial displacement `deltaU`, metres. */
  readonly rangeUM: number;
  readonly horizontalRangeM: number;
  /** Flat non-rotating constant-`g0` baseline horizontal range for comparison, metres. */
  readonly flatGroundRangeM: number;
  /** Ratio `horizontalRangeM / flatGroundRangeM` (`> 1` anti-spinward range extension). */
  readonly rangeGainMultiplier: number;
  /** Pure rotating-frame circumferential drift `rangeSM - velSMps * airtimeS`, metres. */
  readonly coriolisDriftSM: number;
  readonly landingPos: RingPos;
  readonly landingVelSMps: number;
  readonly landingVelUMps: number;
  readonly landingVelHMps: number;
  readonly landingSpeedMps: number;
  readonly launchGRatio: number;
  readonly apexGRatio: number;
  readonly minGRatio: number;
  readonly maxGRatio: number;
  readonly spinwardGripFactor: number;
  /** Relative inertial angular momentum drift `|L_end - L_start| / max(1, |L_start|)`. */
  readonly angularMomentumDriftRel: number;
  readonly samples: readonly CoriolisHopTrajectorySample[];
}

/** Side-by-side comparison of anti-spinward, vertical, and spinward hops at equal launch speed. */
export interface CoriolisDirectionalComparison {
  readonly valid: boolean;
  readonly antiSpin: CoriolisHopSolution;
  readonly vertical: CoriolisHopSolution;
  readonly spinward: CoriolisHopSolution;
  readonly rangeAdvantageRatio: number;
  readonly apexAdvantageRatio: number;
  readonly airtimeAdvantageRatio: number;
  readonly antiSpinGRatio: number;
  readonly spinwardGRatio: number;
  readonly spinwardGripFactor: number;
}
