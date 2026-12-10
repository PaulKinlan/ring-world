export { RedwoodCanopyEngine } from './engine.ts';
export {
  type RedwoodCanopyHandle,
  type StartRedwoodCanopyOptions,
  startRedwoodCanopy,
} from './start.ts';
export {
  computeRedwoodCanopyTargets,
  DEFAULT_REDWOOD_CANOPY_SAMPLE,
  emptyRedwoodCanopySample,
  isRedwoodCanopyMode,
  mergeRedwoodCanopySample,
  normalizeRedwoodCanopySeed,
  REDWOOD_CANOPY_BUDGET_MS,
  REDWOOD_CANOPY_MAX_VOICES,
  REDWOOD_CANOPY_MIN_DENSITY,
  REDWOOD_CANOPY_MODE_PROFILES,
  REDWOOD_CANOPY_MODES,
  REDWOOD_CANOPY_PROCESSOR_NAME,
  REDWOOD_CANOPY_VACUUM_DENSITY,
  type RedwoodCanopyMode,
  type RedwoodCanopyModeProfile,
  type RedwoodCanopySample,
  type RedwoodCanopySampleInput,
  type RedwoodCanopyStats,
  type RedwoodCanopyTargets,
} from './types.ts';
export {
  isRedwoodCanopyWasmAvailable,
  isRedwoodCanopyWasmEnabled,
  setRedwoodCanopyWasmEnabled,
} from './wasm/index.ts';
