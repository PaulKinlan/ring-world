// Public exports for packages/sim/src/system-space (#1495, #2049).
export { ringPosToStarPosVelInto, starPosToRingPosInto } from './orbit.ts';
export {
  findRimPort,
  type NearestRimPortOut,
  nearestRimPortInto,
  rimPortsForRing,
} from './ports.ts';
export {
  abortSystemSpaceToSurface,
  beginReturnEntry,
  beginRimLaunch,
  getSystemSpaceState,
  requestInterRingJump,
  setOrbitalControls,
  systemSpaceEnabled,
} from './state.ts';
export {
  type BeginLaunchOptions,
  type JumpRequestOutcome,
  type LaunchOutcome,
  type ReturnOutcome,
  type RimLaunchPort,
  type StarVec3,
  SYSTEM_SPACE_AU_M,
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M,
  SYSTEM_SPACE_PORT_ABOVE_RIM_M,
  SYSTEM_SPACE_RETURN_DURATION_S,
  SYSTEM_SPACE_SUN_RADIUS_M,
  SYSTEM_SPACE_TRAJECTORY_SAMPLES,
  type SystemSpaceOrbitalControls,
  type SystemSpacePhase,
  type SystemSpaceReturnGuidance,
  type SystemSpaceShadowPlates,
  type SystemSpaceSnapshot,
} from './types.ts';
