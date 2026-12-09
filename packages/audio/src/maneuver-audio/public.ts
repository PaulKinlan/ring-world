// Public exports for `packages/audio/src/maneuver-audio/`.
export { createManeuverAudioEngine, ManeuverAudioEngine } from './engine.ts';
export { computeManeuverAudioParams, computeManeuverAudioParamsInto } from './params.ts';
export {
  createEmptyManeuverAudioParams,
  createManeuverAudioState,
  MANEUVER_BOOM_COOLDOWN_S,
  MANEUVER_FLYCYCLE_BASE_FREQ_HZ,
  MANEUVER_FLYCYCLE_MAX_RANGE_M,
  MANEUVER_MACH_BOOM_REARM,
  MANEUVER_MACH_BOOM_TRIGGER,
  MANEUVER_MAX_FREQ_HZ,
  MANEUVER_MAX_GAIN,
  MANEUVER_MIN_FREQ_HZ,
  MANEUVER_SPEED_OF_SOUND_MPS,
  MANEUVER_TRANSONIC_END_MACH,
  MANEUVER_TRANSONIC_START_MACH,
  MANEUVER_VACUUM_DENSITY_CUTOFF,
  type ManeuverAudioEngineOptions,
  type ManeuverAudioInput,
  type ManeuverAudioParams,
  type ManeuverAudioState,
  type ManeuverAudioStats,
} from './types.ts';
