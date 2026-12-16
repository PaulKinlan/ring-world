// Per-world WeakMap runtime state, 3x3 cell herd streaming, and `stepFauna` entrypoint
// (docs/tasks/sim-fauna.md). Strictly O(1) no-op unless `?flags=fauna` is active.
export {
  faunaEnabled,
  getFaunaState,
  queryNearbyFauna,
  setFaunaEcologyProvider,
  setFaunaGroundProvider,
  setFaunaWeatherProvider,
  triggerFaunaCall,
  triggerFaunaScatter,
} from './state-queries.ts';
export {
  getFaunaHerdsBufferForTest,
  steerFaunaHerdsForTest,
  steerResidentHerdsSeasonalAndBeckonTs,
} from './state-steer.ts';
export { exportCatalogSummary, stepFauna } from './state-step.ts';
export {
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_MAX_CREATURES,
  SIM_FAUNA_FLAG,
} from './types.ts';
