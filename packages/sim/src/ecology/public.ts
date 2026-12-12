// Public exports for packages/sim/src/ecology (#1495, #2049).
export {
  isEcologyNormSInOptionBWindow,
  isEcologyPosInOptionBWindow,
  isEcologyRingSterile,
  resolveEcologyOptionBBandPairs,
} from './option-b.ts';
export {
  ecologySimEnabled,
  exportEcologySnapshot,
  getEcologyDriverStatus,
  getEcologyGrid,
  getEcologyGridTimeS,
  getEcologyTreeOfLife,
  getLocalEcologySample,
  importEcologySnapshot,
  queueEcologyDamage,
  queueEcologyDelta,
  sampleLocalEcologyAt,
  setEcologySimOptions,
  stepEcologySim,
} from './state.ts';
export {
  createEcologyLocalSample,
  ECOLOGY_SIM_DEFAULT_COLS_PER_TICK,
  ECOLOGY_SIM_DEFAULT_MAX_CELLS,
  ECOLOGY_SIM_DEFAULT_WARMUP_STEPS,
  ECOLOGY_SIM_FLAG,
  ECOLOGY_SIM_MAX_QUEUED_IMPULSES,
  type EcologyDriverStatus,
  type EcologyLocalSample,
  type EcologySimOptions,
} from './types.ts';
