// Public exports for packages/audio/src/habitat-acoustics (O'Neill vs Ringworld acoustic space
// & ring-seeded procedural biome micro-soundscape DSP).
export { HabitatAcousticsEngine, type HabitatAcousticsEngineOptions } from './engine.ts';
export {
  type HabitatAcousticsHandle,
  type StartHabitatAcousticsOptions,
  startHabitatAcoustics,
} from './start.ts';
export {
  emptyHabitatAcousticsParams,
  HABITAT_ACOUSTICS_PROCESSOR_NAME,
  HABITAT_BIOME_KINDS,
  type HabitatAcousticProfile,
  type HabitatAcousticsParams,
  type HabitatAcousticsStats,
  type HabitatAcousticsWorkletMessage,
  type HabitatBiomeKind,
  type HabitatRingInput,
  habitatProfileFromRing,
  isHabitatBiomeKind,
  sanitizeHabitatAcousticsParams,
  sanitizeHabitatProfile,
} from './types.ts';
