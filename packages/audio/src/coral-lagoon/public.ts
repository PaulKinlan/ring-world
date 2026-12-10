export { CoralLagoonEngine } from './engine.ts';
export {
  type CoralLagoonHandle,
  type StartCoralLagoonOptions,
  startCoralLagoon,
} from './start.ts';
export {
  CORAL_LAGOON_BUDGET_MS,
  CORAL_LAGOON_MAX_VOICES,
  CORAL_LAGOON_MIN_PRESENCE,
  CORAL_LAGOON_MODE_PROFILES,
  CORAL_LAGOON_MODES,
  CORAL_LAGOON_PROCESSOR_NAME,
  CORAL_LAGOON_VACUUM_DENSITY,
  type CoralLagoonMode,
  type CoralLagoonModeProfile,
  type CoralLagoonSample,
  type CoralLagoonSampleInput,
  type CoralLagoonStats,
  type CoralLagoonTargets,
  computeCoralLagoonTargets,
  DEFAULT_CORAL_LAGOON_SAMPLE,
  emptyCoralLagoonSample,
  isCoralLagoonMode,
  mergeCoralLagoonSample,
  normalizeCoralLagoonSeed,
} from './types.ts';
export {
  isCoralLagoonWasmAvailable,
  isCoralLagoonWasmEnabled,
  setCoralLagoonWasmEnabled,
} from './wasm/index.ts';
