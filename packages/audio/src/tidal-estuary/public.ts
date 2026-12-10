export { TidalEstuaryEngine } from './engine.ts';
export {
  type StartTidalEstuaryOptions,
  startTidalEstuary,
  type TidalEstuaryHandle,
} from './start.ts';
export {
  computeTidalEstuaryTargets,
  DEFAULT_TIDAL_ESTUARY_SAMPLE,
  emptyTidalEstuarySample,
  isTidalEstuaryMode,
  mergeTidalEstuarySample,
  normalizeTidalEstuarySeed,
  TIDAL_ESTUARY_BUDGET_MS,
  TIDAL_ESTUARY_MAX_VOICES,
  TIDAL_ESTUARY_MIN_PRESENCE,
  TIDAL_ESTUARY_MODE_PROFILES,
  TIDAL_ESTUARY_MODES,
  TIDAL_ESTUARY_PROCESSOR_NAME,
  TIDAL_ESTUARY_VACUUM_DENSITY,
  type TidalEstuaryMode,
  type TidalEstuaryModeProfile,
  type TidalEstuarySample,
  type TidalEstuarySampleInput,
  type TidalEstuaryStats,
  type TidalEstuaryTargets,
} from './types.ts';
export {
  isTidalEstuaryWasmAvailable,
  isTidalEstuaryWasmEnabled,
  setTidalEstuaryWasmEnabled,
} from './wasm/index.ts';
