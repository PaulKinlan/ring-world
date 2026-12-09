// Public exports for packages/sim/src/fauna (#1495, #2049).
export {
  faunaEnabled,
  getFaunaState,
  setFaunaEcologyProvider,
  setFaunaGroundProvider,
  stepFauna,
  triggerFaunaScatter,
} from './state.ts';
export {
  type ActiveHerdBuffer,
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DESPAWN_RADIUS_M,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaBehaviorState,
  type FaunaCreatureBuffer,
  type FaunaStateSnapshot,
  SIM_FAUNA_FLAG,
} from './types.ts';
