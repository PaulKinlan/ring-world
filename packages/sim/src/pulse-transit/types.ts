// Types & physical constants for the No Man's Sky Pulse-Drive & Great-Ring Orbital
// Chord-Jump Trajectory Planner (`packages/sim/src/pulse-transit/`).
import type { RingSpec } from '@arcward/core';

export type PulseTransitPhase = 'idle' | 'accel' | 'cruise' | 'flip' | 'brake' | 'arrived';

export type PulseTransitMode = 'atmospheric-arc' | 'orbital-chord';

export type PulseTransitSpec = Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM'> &
  Partial<Pick<RingSpec, 'ends' | 'bands' | 'gravityG' | 'spinMps' | 'rotationS'>>;

export interface PulseTransitRequest {
  readonly startAbsSM: number;
  readonly startUM: number;
  readonly startAltM: number;
  readonly targetAbsSM: number;
  readonly targetUM: number;
  readonly targetAltM: number;
  readonly maxAccelMps2?: number;
  readonly maxCruiseMps?: number;
  readonly airDensity?: number;
  readonly speedOfSoundMps?: number;
  readonly enforceLandStripGuard?: boolean;
  readonly allowOrbitalChord?: boolean;
}

export interface PulseTransitPlan {
  readonly mode: PulseTransitMode;
  readonly isCylinder: boolean;
  readonly bandPairs: number;
  readonly landStripGuardApplied: boolean;
  readonly startAbsSM: number;
  readonly startUM: number;
  readonly startAltM: number;
  readonly targetAbsSM: number;
  readonly targetUM: number;
  readonly targetAltM: number;
  readonly deltaAbsSM: number;
  readonly surfaceDistanceM: number;
  readonly transitDistanceM: number;
  readonly arcAngleRad: number;
  readonly peakChordDipM: number;
  readonly cruiseAltM: number;
  readonly maxAccelMps2: number;
  readonly peakSpeedMps: number;
  readonly peakMach: number;
  readonly tAccelEndS: number;
  readonly tCruiseEndS: number;
  readonly tFlipStartS: number;
  readonly tFlipEndS: number;
  readonly totalDurationS: number;
  readonly spinVelocityMps: number;
  readonly apparentWeightPeakG: number;
  readonly coriolisDriftEstimateM: number;
  readonly capacitorPeakLoad01: number;
  readonly thermalWarning: boolean;
  readonly circumferenceM: number;
  readonly widthM: number;
  readonly radiusM: number;
  readonly maxCeilingM: number;
}

export interface PulseTransitState {
  elapsedS: number;
  phase: PulseTransitPhase;
  absSM: number;
  uM: number;
  altM: number;
  speedMps: number;
  capacitorLoad01: number;
  progress01: number;
}

export interface PulseTransitStepInput {
  readonly airDensity?: number;
  readonly speedOfSoundMps?: number;
  readonly reducedMotion?: boolean;
}

export interface PulseTransitStepResult {
  phase: PulseTransitPhase;
  progress01: number;
  absSM: number;
  uM: number;
  altM: number;
  speedMps: number;
  machNumber: number;
  etaRemainingS: number;
  apparentWeightG: number;
  coriolisDriftM: number;
  capacitorLoad01: number;
  shakeScale: number;
  arrived: boolean;
}

export const GREAT_RING_CIRCUMFERENCE_M = 942_477_796_076;
export const PULSE_TRANSIT_DEFAULT_ACCEL_MPS2 = 420;
export const PULSE_TRANSIT_DEFAULT_CRUISE_MPS = 12_000;
export const PULSE_TRANSIT_FLIP_DURATION_S = 1.2;
export const PULSE_TRANSIT_SOUND_SPEED_MPS = 340.29;
export const PULSE_TRANSIT_CYLINDER_CEILING_FRAC = 0.85;
export const PULSE_TRANSIT_CYLINDER_CAP_MARGIN_FRAC = 0.42;
export const PULSE_TRANSIT_VACUUM_AIR_DENSITY = 0.01;
