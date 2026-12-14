// Public exports for packages/sim/src/topopolis-sim.
export {
  createTopopolisLocalEntityBuffer,
  stepTopopolisLocalEntities,
  topopolisLocalEntityKindLabel,
} from './local.ts';
export {
  getTopopolisLocalEntities,
  getTopopolisSimSnapshot,
  jumpTopopolisSimYears,
  resetTopopolisSim,
  setTopopolisSimControls,
  setTopopolisSimScenario,
  stepTopopolisSim,
  topopolisSimEnabled,
} from './state.ts';
export {
  TOPOPOLIS_LOCAL_ENTITY_KINDS,
  TOPOPOLIS_SIM_FLAG,
  TOPOPOLIS_SIM_LOCAL_RADIUS_M,
  TOPOPOLIS_SIM_MAX_LOCAL_ENTITIES,
  TOPOPOLIS_SIM_ORDER,
  type TopopolisLocalEntityBuffer,
  type TopopolisLocalEntityKind,
  type TopopolisSimSnapshot,
} from './types.ts';
