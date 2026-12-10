// Public exports for packages/sim/src/craft (#1495, #2049).
export {
  CRAFT_MAX_GRAVITY_G,
  CRAFT_MIN_GRAVITY_G,
  CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
  CRAFT_OPTION_B_WINDOW_FLOOR_FLYCYCLE_M,
  CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M,
  CRAFT_OPTION_B_WINDOW_NUDGE_ACCEL_MPS2,
  CRAFT_ORBITAL_HANDOFF_MAX_ALT_M,
  type CraftCruiseSafetySample,
  type CraftFlightEnvelopeSample,
  type CraftFlightRegime,
  type CraftLandingRejectReason,
  type CraftLandingZoneAdvice,
  createCraftCruiseSafetySample,
  createCraftFlightEnvelopeSample,
  evaluateCraftCruiseSafetyInto,
  evaluateCraftFlightEnvelopeInto,
  evaluateCraftLandingZone,
  isCraftPosOverOptionBWindow,
  resolveCraftOptionBBandPairs,
  SHIP_CRUISE_CLEARANCE_FLOOR_M,
  SHIP_SUMMON_CLEARANCE_M,
} from './envelope.ts';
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
