// Public surface of `packages/audio/src/biome-ambience/`.
export { BiomeAmbienceEngine } from './engine.ts';
export {
  type BiomeAmbienceHandle,
  type StartBiomeAmbienceOptions,
  startBiomeAmbience,
} from './start.ts';
export {
  BIOME_ALPINE_START_M,
  BIOME_AMBIENCE_PROCESSOR_NAME,
  BIOME_AMBIENCE_VACUUM_DENSITY,
  BIOME_AXIAL_HUM_MIN_FRAC,
  BIOME_COASTAL_BAND_M,
  type BiomeAmbienceSample,
  type BiomeAmbienceStats,
  type BiomeAmbienceTargets,
  computeBiomeAmbienceTargets,
  DEFAULT_BIOME_AMBIENCE_SAMPLE,
  emptyBiomeAmbienceSample,
  mergeBiomeAmbienceSample,
  sanitizeBiomeAmbienceSample,
} from './types.ts';
