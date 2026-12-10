export { SalarSaltflatsEngine } from './engine.ts';
export {
  type SalarSaltflatsHandle,
  type StartSalarSaltflatsOptions,
  startSalarSaltflats,
} from './start.ts';
export {
  computeSalarSaltflatsTargets,
  DEFAULT_SALAR_SALTFLATS_SAMPLE,
  emptySalarSaltflatsSample,
  isSalarSaltflatsMode,
  mergeSalarSaltflatsSample,
  normalizeSalarSaltflatsSeed,
  SALAR_SALTFLATS_BUDGET_MS,
  SALAR_SALTFLATS_MAX_VOICES,
  SALAR_SALTFLATS_MIN_PRESENCE,
  SALAR_SALTFLATS_MODE_PROFILES,
  SALAR_SALTFLATS_MODES,
  SALAR_SALTFLATS_PROCESSOR_NAME,
  SALAR_SALTFLATS_VACUUM_DENSITY,
  type SalarSaltflatsMode,
  type SalarSaltflatsModeProfile,
  type SalarSaltflatsSample,
  type SalarSaltflatsSampleInput,
  type SalarSaltflatsStats,
  type SalarSaltflatsTargets,
} from './types.ts';
export {
  isSalarSaltflatsWasmAvailable,
  isSalarSaltflatsWasmEnabled,
  setSalarSaltflatsWasmEnabled,
} from './wasm/index.ts';
