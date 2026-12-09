// Public surface of `packages/audio/src/beacon-chimes/`.
export { BeaconChimesEngine } from './engine.ts';
export {
  type BeaconChimesHandle,
  type StartBeaconChimesOptions,
  startBeaconChimes,
} from './start.ts';
export {
  BEACON_CHIME_CATEGORIES,
  BEACON_CHIME_PENTATONIC_RATIOS,
  BEACON_CHIMES_MAX_DISTANCE_M,
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_PROCESSOR_NAME,
  BEACON_CHIMES_SPEED_OF_SOUND_MPS,
  BEACON_CHIMES_VACUUM_DENSITY,
  type BeaconChimeCategory,
  type BeaconChimeParams,
  type BeaconChimeResolvedVoice,
  type BeaconChimeSourceInput,
  type BeaconChimesStats,
  computeBeaconChimeVoice,
  DEFAULT_BEACON_CHIME_PARAMS,
  emptyBeaconChimeParams,
  isBeaconChimeCategory,
  mergeBeaconChimeParams,
  type SanitizedBeaconChimeSource,
  sanitizeBeaconChimeParams,
  sanitizeBeaconChimeSource,
} from './types.ts';
