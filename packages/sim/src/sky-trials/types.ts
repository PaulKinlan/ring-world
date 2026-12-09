// Types & constants for the Niven Ringworld Feline Sky-Rider Formation Tag &
// Supersonic Slingshot Challenge Engine (`packages/sim/src/sky-trials/`).
import type { RingSpec } from '@arcward/core';

export type SkyTrialMedal = 'none' | 'bronze' | 'silver' | 'gold' | 'starlight';

export type SkyTrialSpec = Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM' | 'seed'> &
  Partial<Pick<RingSpec, 'ends' | 'bands' | 'gravityG'>>;

export interface SkyTrialGate {
  readonly index: number;
  /** Longitudinal position in metres along `[0, circumferenceM)`. */
  readonly absSM: number;
  /** Lateral/axial coordinate in metres `[-widthM/2, +widthM/2]`. */
  readonly uM: number;
  /** Target altitude in metres above hull/terrain. */
  readonly altM: number;
  /** Trigger capture radius in metres. */
  readonly radiusM: number;
  /** Expected tangent flight yaw heading in radians. */
  readonly headingRad: number;
}

export interface SkyTrialThermal {
  readonly index: number;
  readonly absSM: number;
  readonly uM: number;
  readonly baseAltM: number;
  readonly topAltM: number;
  readonly radiusM: number;
  readonly rechargeRatePerS: number;
}

export interface SkyRiderWingman {
  readonly index: number;
  readonly baseAbsSM: number;
  readonly baseUM: number;
  readonly altM: number;
  readonly speedMps: number;
  readonly headingRad: number;
  readonly phaseRad: number;
}

export interface SkyTrialMedalThresholds {
  readonly bronze: number;
  readonly silver: number;
  readonly gold: number;
  readonly starlight: number;
}

export interface SkyTrialCourse {
  readonly seed: bigint;
  readonly circumferenceM: number;
  readonly widthM: number;
  readonly radiusM: number;
  readonly isCylinder: boolean;
  readonly bandPairs: number;
  readonly maxCeilingM: number;
  readonly gates: readonly SkyTrialGate[];
  readonly thermals: readonly SkyTrialThermal[];
  readonly wingmen: readonly SkyRiderWingman[];
  readonly medalThresholds: SkyTrialMedalThresholds;
}

export interface SkyTrialCourseOptions {
  readonly gateCount?: number;
  readonly thermalCount?: number;
  readonly wingmanCount?: number;
  readonly centerAbsSM?: number;
  readonly centerUM?: number;
}

export interface SkyTrialStepInput {
  readonly dtS: number;
  readonly elapsedS: number;
  readonly playerAbsSM: number;
  readonly playerUM: number;
  readonly playerAltM: number;
  readonly playerSpeedMps: number;
  readonly playerHeadingRad: number;
  readonly airDensity: number;
  readonly speedOfSoundMps?: number;
  readonly reducedMotion?: boolean;
}

export interface SkyTrialState {
  timeS: number;
  nextGateIndex: number;
  gatesCleared: number;
  totalScore: number;
  comboMultiplier: number;
  comboTimerS: number;
  formationLockS: number;
  totalFormationLockS: number;
  capacitor01: number;
  machShockBonuses: number;
  machArmed: boolean;
  machCooldownS: number;
  medal: SkyTrialMedal;
  completed: boolean;
}

export interface SkyTrialStepResult {
  score: number;
  medal: SkyTrialMedal;
  comboMultiplier: number;
  comboTimerS: number;
  capacitor01: number;
  formationLocked: boolean;
  formationLockS: number;
  nearestWingmanDistM: number;
  gatePassed: boolean;
  nextGateIndex: number;
  nextGateDistM: number;
  inThermal: boolean;
  machNumber: number;
  machBonusTriggered: boolean;
  shakeScale: number;
  completed: boolean;
}

export const SKY_TRIAL_FORMATION_RADIUS_M = 85;
export const SKY_TRIAL_FORMATION_REL_SPEED_MPS = 90;
export const SKY_TRIAL_COMBO_WINDOW_S = 9.0;
export const SKY_TRIAL_MAX_COMBO = 5.0;
export const SKY_TRIAL_MACH_TRIGGER = 1.02;
export const SKY_TRIAL_MACH_REARM = 0.9;
export const SKY_TRIAL_MACH_COOLDOWN_S = 1.25;
export const SKY_TRIAL_SLINGSHOT_RADIUS_M = 240;
export const SKY_TRIAL_CYLINDER_CEILING_FRAC = 0.85;
export const SKY_TRIAL_VACUUM_AIR_DENSITY = 0.01;
