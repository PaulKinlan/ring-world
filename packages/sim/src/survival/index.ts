// Barrel exports for opt-in M5 Survival (`?flags=survival`, #1329).
export { computeAlertLevel, createSurvivalState, stepSurvivalState } from './model.ts';
export {
  consumeNativeFood,
  drinkFreshwater,
  getSurvivalState,
  respawnAtShelter,
  restAtShelter,
  setSurvivalEnabled,
  setSurvivalEnvironment,
  setSurvivalShelterPos,
  survivalEnabled,
  system,
} from './system.ts';
export { DEFAULT_SURVIVAL_TUNING } from './tuning.ts';
export {
  BUDGET_SURVIVAL_TICK_MS,
  SIM_SURVIVAL_FLAG,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_ACTIONS,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalAction,
  type SurvivalActionDetail,
  type SurvivalAlertLevel,
  type SurvivalEnvironmentInput,
  type SurvivalHazardFlags,
  type SurvivalHudDetail,
  type SurvivalState,
  type SurvivalStepInputs,
  type SurvivalTuning,
} from './types.ts';
