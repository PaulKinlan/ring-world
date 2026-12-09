// Public exports for packages/sim/src/craft/chord (#1495, #2049).
export {
  type BallisticLaunchVel,
  createChordArcSamples,
  createChordHopPlan,
  isFiniteRingPos,
  isValidChordRing,
  maxChordSpeedMps,
  offsetPosSInPlace,
  planChordHop,
  sinMinusX,
  solveBallisticChord,
} from './solver.ts';
export {
  abortChordDrive,
  applyChordDriveToCraft,
  createChordDriveState,
  engageChordDrive,
  stepChordDrive,
} from './step.ts';
export {
  CHORD_ARC_SAMPLES,
  CHORD_DRIVE_FLAG,
  CHORD_MIN_HOP_DISTANCE_M,
  CHORD_MIN_SPEED_CAP_MPS,
  CHORD_PULSE_CLIMB_S,
  CHORD_REENTRY_HANDOFF_AGL_M,
  CHORD_REGIONAL_MAX_TIME_S,
  CHORD_REGIONAL_MIN_TIME_S,
  CHORD_SPEED_OF_SOUND_MPS,
  CHORD_SPIN_SPEED_CAP_FACTOR,
  type ChordArcSample,
  type ChordDriveState,
  type ChordHopPlan,
  type ChordPhase,
  type ChordPlanOptions,
  type ChordRejectReason,
} from './types.ts';
