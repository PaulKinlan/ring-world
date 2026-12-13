// Public entrypoint for Wave 40 Pillar 4B Signature World Experiences & diegetic horizon pull (#5678).
export {
  createWorldExperienceController,
  type ExperienceStepResult,
  WorldExperienceController,
} from './controller.ts';
export {
  buildWorldExperienceDiscoveryDetail,
  buildWorldExperienceSharePath,
  dispatchRingSpecimenDiscovery,
  dispatchWorldExperienceDiscovery,
  normalizePersistedExperiences,
  readDiscoveredExperiences,
  writeDiscoveredExperiences,
} from './field-guide-bridge.ts';
export {
  dispatchHarmonicCue,
  evaluateHarmonicResonance,
  SILENT_HARMONIC_CUE,
  shouldEmitHarmonicUpdate,
} from './harmonic-cue.ts';
export {
  type BuilderStyleFamily,
  DEFAULT_EXPERIENCE_CUE_RGB,
  type EventTargetLike,
  EXPERIENCE_HARMONIC_EVENT,
  EXPERIENCE_PROXIMITY_INTERVAL_MS,
  EXPERIENCES_STORAGE_KEY,
  type ExperiencePeakWindow,
  HARMONIC_CUE_RANGE_M,
  type HarmonicCueDetail,
  type HorizonCueKind,
  type HorizonCueSiteInput,
  type HorizonCuesSink,
  MAX_EXPERIENCE_RECORDS,
  MAX_EXPERIENCES_STORAGE_BYTES,
  type PersistedExperienceRecord,
  RING_SPECIMEN_EVENT,
  type RingSpecimenCategory,
  type RingSpecimenDiscoveryDetail,
  type StorageLike,
  WORLD_EXPERIENCE_EVENT,
  type WorldExperienceControllerOptions,
  type WorldExperienceDeck,
  type WorldExperienceDiscoveryDetail,
  type WorldExperienceKind,
  type WorldExperienceSite,
} from './types.ts';
