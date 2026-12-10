export { AuroraChoirEngine } from './engine.ts';
export {
  type AuroraChoirHandle,
  type StartAuroraChoirOptions,
  startAuroraChoir,
} from './start.ts';
export {
  AURORA_CHOIR_BUDGET_MS,
  AURORA_CHOIR_MAX_VOICES,
  AURORA_CHOIR_MIN_ACTIVITY,
  AURORA_CHOIR_MODES,
  AURORA_CHOIR_PROCESSOR_NAME,
  AURORA_CHOIR_VACUUM_DENSITY,
  AURORA_MODE_PROFILES,
  type AuroraChoirMode,
  type AuroraChoirSample,
  type AuroraChoirSampleInput,
  type AuroraChoirStats,
  type AuroraChoirTargets,
  type AuroraModeProfile,
  computeAuroraChoirTargets,
  DEFAULT_AURORA_CHOIR_SAMPLE,
  emptyAuroraChoirSample,
  isAuroraChoirMode,
  mergeAuroraChoirSample,
  normalizeAuroraChoirSeed,
} from './types.ts';
export {
  isAuroraChoirWasmAvailable,
  isAuroraChoirWasmEnabled,
  setAuroraChoirWasmEnabled,
} from './wasm/index.ts';
