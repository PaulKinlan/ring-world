// Public surface of `packages/audio/src/water-acoustics/`.
export { WaterAcousticsEngine } from './engine.ts';
export {
  type StartWaterAcousticsOptions,
  startWaterAcoustics,
  type WaterAcousticsHandle,
} from './start.ts';
export {
  computeWaterAcousticsTargets,
  DEFAULT_WATER_ACOUSTICS_SAMPLE,
  emptyWaterAcousticsSample,
  mergeWaterAcousticsSample,
  sanitizeWaterAcousticsSample,
  WATER_ACOUSTICS_PROCESSOR_NAME,
  WATER_ACOUSTICS_SUBMERGED_ALT_M,
  WATER_ACOUSTICS_VACUUM_DENSITY,
  type WaterAcousticsSample,
  type WaterAcousticsStats,
  type WaterAcousticsTargets,
} from './types.ts';
