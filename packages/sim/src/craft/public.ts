// Public exports for packages/sim/src/craft (#1495, #2049).
export {
  airDensityAt,
  craftAirThicknessM,
  ringGravityMps2,
  ringOmegaRadS,
  rotatingFrameAccel,
} from './physics.ts';
export {
  dismountCraft,
  getCraftReducedMotion,
  getCraftState,
  isCraftMounted,
  mountCraft,
  setCraftGround,
  setCraftReducedMotion,
  setCraftTier,
} from './state.ts';
export { createCraftState, stepCraft } from './step.ts';
export {
  AIR_THICKNESS_1G_M,
  ATMOSPHERE_FADE_FRACTION,
  DEFAULT_CRAFT_TUNING,
  DISCONTINUITY_DELTA_SPEED_MPS,
  EARTH_SCALE_HEIGHT_M,
  MAX_COMFORT_ROLL_RAD,
  MIN_AXIS_CLEARANCE_M,
  REDUCED_MOTION_ROLL_SCALE,
  RIM_MARGIN_M,
  SUIT_DASH_UP_MPS,
} from './tuning.ts';
export {
  CRAFT_FLAG,
  type CraftAccel,
  type CraftControls,
  type CraftState,
  type CraftTier,
  type CraftTierParams,
  type MountedCraftTier,
} from './types.ts';
