// Public exports for packages/sim/src/fauna (#1495, #2049, M3 Living Ring interactive herds).
export {
  FAUNA_ONEILL_WINDOW_MARGIN_FRAC,
  isFaunaPosInOptionBWindow,
  isFaunaRingSterile,
  isFaunaWindowStripS,
  resolveFaunaOptionBBandPairs,
} from './option-b.ts';
export {
  faunaEnabled,
  getFaunaState,
  queryNearbyFauna,
  setFaunaEcologyProvider,
  setFaunaGroundProvider,
  setFaunaWeatherProvider,
  stepFauna,
  triggerFaunaCall,
  triggerFaunaScatter,
} from './state.ts';
export {
  type ActiveHerdBuffer,
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BECKON_STANDOFF_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DEFAULT_BECKON_RADIUS_M,
  FAUNA_DEFAULT_SOOTHE_RADIUS_M,
  FAUNA_DESPAWN_RADIUS_M,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaBehaviorState,
  type FaunaCallKind,
  type FaunaCreatureBuffer,
  type FaunaSeasonQuarter,
  type FaunaStateSnapshot,
  type FaunaWeatherProvider,
  type FaunaWeatherSample,
  type NearbyFaunaHerd,
  SIM_FAUNA_FLAG,
} from './types.ts';
