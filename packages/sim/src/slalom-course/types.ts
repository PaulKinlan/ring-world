// Types & physical constants for Ringworld Flycycle Canyon Slalom & Thermal Vortex Course Generator
// (`packages/sim/src/slalom-course/`, Refs #2119).
// Zero per-step heap allocations; exact wrap-safe `deltaPosS` & O'Neill Option B corridor bounds.
import type { RingPos, RingSpec } from '@arcward/core';

/** Default gate count in a generated slalom circuit/run. */
export const SLALOM_DEFAULT_GATE_COUNT = 18;
/** Minimum and maximum supported gates per generated slalom course. */
export const SLALOM_MIN_GATES = 4;
export const SLALOM_MAX_GATES = 32;

/** Default longitudinal spacing along course centerline between consecutive gates (m). */
export const SLALOM_DEFAULT_GATE_SPACING_M = 210;
/** Default slalom gate capture radius (m). */
export const SLALOM_DEFAULT_GATE_RADIUS_M = 28;
/** Thermal vortex outer influence radius around a vortex gate centerline (m). */
export const SLALOM_VORTEX_INFLUENCE_RADIUS_M = 72;
/** Minimum atmospheric density below which aero wind-shear & thermal lift drop to zero. */
export const SLALOM_MIN_AIR_DENSITY = 0.02;
/** Safe margin inside `[0.0, 0.5)` O'Neill Option B land strip (normalized band period fraction). */
export const SLALOM_OPTION_B_MARGIN = 0.03;
/** Maximum O'Neill cylinder altitude fraction (`0.84 * R`) keeping gates below spin-axis roof. */
export const SLALOM_CYLINDER_CEILING_FRAC = 0.84;
/** Maximum lateral corridor fraction (`0.38 * W`) staying clear of O'Neill end-cap cliffs. */
export const SLALOM_CYLINDER_CAP_MARGIN_FRAC = 0.38;

export type SlalomGateKind = 'chevron' | 'shear-ring' | 'apex-boost';

export type SlalomSpec = Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM'> &
  Partial<Pick<RingSpec, 'seed' | 'ends' | 'bands' | 'atmosphere'>>;

export type SlalomHeightSampler = (ts0: number, s: number, u: number) => number;

export interface SlalomCourseOptions {
  readonly gateCount?: number;
  readonly gateSpacingM?: number;
  readonly gateRadiusM?: number;
  readonly headingYawRad?: number;
  readonly sampleHeightM?: SlalomHeightSampler | null;
}

export interface SlalomGate {
  readonly index: number;
  readonly kind: SlalomGateKind;
  readonly pos: RingPos;
  /** Desired flycycle glide heading through the gate aperture (`0` = `+s`, `+pi/2` = `+u`), radians. */
  readonly tangentYawRad: number;
  /** Desired flight path pitch angle through the gate, radians. */
  readonly tangentPitchRad: number;
  /** Capture radius of the gate ring, metres. */
  readonly radiusM: number;
  /** Peak thermal updraft velocity inside the vortex gate core, m/s. */
  readonly vortexUpdraftMps: number;
  /** Peak tangential swirl crosswind speed around the vortex rim, m/s. */
  readonly shearCrosswindMps: number;
  /** Instantaneous speed boost impulse granted on clearing the gate, m/s. */
  readonly boostImpulseMps: number;
  /** Sampled terrain elevation beneath the gate center, metres. */
  readonly groundElevationM: number;
  /** Height clearance above terrain or sea level, metres. */
  readonly clearanceAglM: number;
}

export interface SlalomCourse {
  readonly courseId: string;
  readonly seed: bigint;
  readonly ringRadiusM: number;
  readonly circumferenceM: number;
  readonly widthM: number;
  readonly isCylinder: boolean;
  readonly bandPairs: number;
  readonly gates: readonly SlalomGate[];
  readonly totalLengthM: number;
  readonly parTimeS: number;
}

export interface SlalomSessionState {
  nextGateIndex: number;
  gatesCleared: number;
  gatesMissed: number;
  score: number;
  comboCount: number;
  bestCombo: number;
  comboTimerS: number;
  elapsedTimeS: number;
  finished: boolean;
  steps: number;
}

export interface SlalomStepInput {
  readonly pos: RingPos;
  readonly prevPos?: RingPos | null;
  readonly yawRad: number;
  readonly speedMps: number;
  readonly airDensity?: number;
  readonly reducedMotion?: boolean;
  readonly dtS: number;
}

export interface SlalomStepOutput {
  gateClearedThisStep: boolean;
  clearedGateIndex: number;
  gateMissedThisStep: boolean;
  missedGateIndex: number;
  courseCompletedThisStep: boolean;
  updraftMps: number;
  crosswindS: number;
  crosswindU: number;
  boostBonusMps: number;
  targetYawRad: number;
  targetAltM: number;
  distanceToNextM: number;
  inThermalVortex: boolean;
  comboCount: number;
  score: number;
  elapsedTimeS: number;
  finished: boolean;
}
