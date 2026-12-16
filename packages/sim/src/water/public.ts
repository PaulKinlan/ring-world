// Public exports for packages/sim/src/water (#1495, #2049).
export { boardShoreHull, leaveShoreHull } from './berth.ts';
export {
  FLOAT_FEET_DEPTH_M,
  SIM_WATER_METRIC,
  SWIM_DEPTH_M,
  SWIM_EXIT_DEPTH_M,
  WADE_DEPTH_M,
} from './controller.ts';
export { type ShoreModel, shoreHull } from './hull.ts';
export {
  getWaterState,
  isSimWaterPosInOneillWindow,
  isSimWaterVacuumRing,
  MAX_SIM_WATER_OPTION_B_PAIRS,
  NO_SIM_WATER_FLAG,
  registerSharedRingContext,
  resolveSimWaterOptionBBandPairs,
  SIM_WATER_FLAG,
  SIM_WATER_OPTION_B_MARGIN_FRAC,
  setWorldWater,
  type WaterMode,
  type WaterState,
  waterEnabled,
  wrapSimWaterAbsS,
} from './state.ts';
