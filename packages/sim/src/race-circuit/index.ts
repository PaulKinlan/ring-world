// Barrel exports for `packages/sim/src/race-circuit/` (Flycycle & Starship Aerial Gate Race Circuit
// + Ghost Split Telemetry Engine).
export {
  generateAllRaceCourses,
  generateRaceCourse,
  isRaceOneillWindowStrip,
  resolveRaceBandPairs,
} from './courses.ts';
export {
  abortRaceRun,
  createRaceCircuitState,
  evaluateRaceMedal,
  resetRaceRun,
  sampleGhostAtInto,
  stepRaceCircuitInto,
} from './engine.ts';
export {
  createEmptyRaceGhostSample,
  createEmptyRaceStepResult,
  createRaceGhostTrack,
  type GenerateRaceCourseOptions,
  RACE_COURSE_KINDS,
  RACE_CYLINDER_MAX_ALT_FRAC,
  RACE_CYLINDER_MAX_U_FRAC,
  RACE_GHOST_COORDS_STRIDE,
  RACE_GHOST_MOTION_STRIDE,
  RACE_GHOST_SAMPLE_INTERVAL_S,
  RACE_MAX_GATES,
  RACE_MAX_GHOST_SAMPLES,
  RACE_MIN_CLEARANCE_M,
  RACE_MIN_GATES,
  RACE_TELEPORT_GUARD_M,
  type RaceCircuitInput,
  type RaceCircuitState,
  type RaceCourse,
  type RaceCourseKind,
  type RaceGate,
  type RaceGhostSample,
  type RaceGhostTrack,
  type RaceGroundSampler,
  type RaceMedal,
  type RacePhase,
  type RaceStepResult,
} from './types.ts';
