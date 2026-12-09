// Provisional craft tuning constants and safety envelopes (docs/tasks/sim-flycycle-and-boost.md,
// Refs #331). Pending final feel sign-off once interactive web/HUD controls land.
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import type { CraftTier, CraftTierParams } from './types.ts';

/** Minimum radial distance kept from the ring spin axis (`r_eff = R - h`), metres. */
export const MIN_AXIS_CLEARANCE_M = 1_000;
/** Soft axial safety margin inside each rim wall (`|u| <= widthM / 2 - RIM_MARGIN_M`), metres. */
export const RIM_MARGIN_M = 50;
/** Earth sea-level exponential atmosphere scale height at 1 g, metres. */
export const EARTH_SCALE_HEIGHT_M = 8_500;
/**
 * Atmosphere slab thickness at 1 g, metres (local mirror of `packages/render/src/sky/geometry.ts:15`
 * so Layer-5 `@arcward/sim` does not import sibling Layer-5 `@arcward/render`).
 */
export const AIR_THICKNESS_1G_M = 30_000;
/** Top fraction of atmosphere slab over which density tapers smoothly via cubic Hermite to 0. */
export const ATMOSPHERE_FADE_FRACTION = 0.15;
/** Hard first-person roll comfort ceiling, radians (~12.6 deg). */
export const MAX_COMFORT_ROLL_RAD = 0.22;
/** Roll attenuation multiplier when `controls.reducedMotion` is enabled. */
export const REDUCED_MOTION_ROLL_SCALE = 0.25;
/** Instantaneous speed change threshold flagging `CraftState.discontinuity`, m/s. */
export const DISCONTINUITY_DELTA_SPEED_MPS = 15;
/** Constant upward launch velocity boost for suit mid-air dash (~2.5 m apex gain at 1 g), m/s. */
export const SUIT_DASH_UP_MPS = 7.0;
/** Minimum hard speed cap for personal ships even on very slow rings, m/s. */
export const SHIP_MIN_SPEED_CAP_MPS = 2_000;
/** Spin-speed multiplier for personal ship speed ceiling (`max(2000, 1.05 * vSpin)`). */
export const SHIP_SPIN_SPEED_CAP_FACTOR = 1.05;
/** Altitude above hover target where flycycle ground-effect cushion begins feathering smoothly, metres. */
export const FLYCYCLE_CUSHION_FULL_M = 2.5;
/** Altitude above hover target where flycycle ground-effect cushion reaches exact 0, metres. */
export const FLYCYCLE_CUSHION_FADE_END_M = 6.5;
/** Predictive terrain look-ahead time horizon for fast flycycle slope anticipation, seconds. */
export const FLYCYCLE_LOOKAHEAD_S = 0.16;
/** Maximum horizontal distance for flycycle predictive terrain look-ahead, metres. */
export const FLYCYCLE_LOOKAHEAD_MAX_M = 14;
/** Maximum upward support preview added by flycycle predictive look-ahead, metres. */
export const FLYCYCLE_LOOKAHEAD_MAX_RISE_M = 6.0;
/** Vertical velocity damping during hands-off personal ship atmospheric VTOL hover, 1/s. */
export const SHIP_ATMO_HOVER_DAMP_PER_S = 2.4;
/** Air density threshold below which personal ship boost transitions smoothly into Exospheric Pulse Drive. */
export const SHIP_PULSE_AIR_THRESHOLD = 0.05;
/** Minimum exospheric pulse-drive acceleration in vacuum, m/s^2. */
export const SHIP_PULSE_MIN_ACCEL_MPS2 = 600;
/** Maximum exospheric pulse-drive acceleration on orbital/great rings, m/s^2. */
export const SHIP_PULSE_MAX_ACCEL_MPS2 = 6_000;
/** Ring spin-speed scaling factor for exospheric pulse-drive acceleration (`vSpin * factor`). */
export const SHIP_PULSE_SPIN_ACCEL_FACTOR = 0.1;
/** Capacitor drain multiplier while burning boost in exospheric vacuum (`rho < SHIP_PULSE_AIR_THRESHOLD`). */
export const SHIP_PULSE_DRAIN_SCALE = 0.55;

/**
 * Provisional default tuning for all active craft tiers.
 *
 * - `suit`: on-foot mid-air jet dash (~18 m/s horizontal, 7.0 m/s vertical kick).
 * - `flycycle`: damped ground-effect hover craft (1.8 m nominal hover, 35 m/s cruise, 85 m/s boost).
 * - `ship`: atmospheric-to-ballistic cruiser (250 m/s cruise / 900 m/s boost at `rho = 1`,
 *   exact zero drag above atmosphere top for rotating-frame ballistic chords).
 */
export const DEFAULT_CRAFT_TUNING: Readonly<Record<Exclude<CraftTier, 'none'>, CraftTierParams>> = {
  suit: {
    eyeOffsetM: EYE_HEIGHT_M,
    minClearanceM: 0,
    cruiseSpeedMps: 18,
    boostSpeedMps: 18,
    thrustAccelMps2: 18,
    boostThrustAccelMps2: 18,
    climbAccelMps2: 0,
    hoverTargetM: 0,
    hoverMinTrimM: 0,
    hoverMaxTrimM: 0,
    hoverTrimRateMps: 0,
    hoverOmegaRadS: 0,
    hoverDampingRatio: 1,
    ridgeHopVelMps: 0,
    lateralGripPerS: 0,
    dragPerS: 0,
    maxRollRad: 0,
    boostDrainPerS: 0.5,
    boostMinEnergy: 0.35,
    rechargeDelayS: 0.45,
    rechargeRateGroundedPerS: 1 / 1.8,
    rechargeRateAirbornePerS: 1 / 3.6,
    suitDashUpMps: SUIT_DASH_UP_MPS,
  },
  flycycle: {
    eyeOffsetM: 1.35,
    minClearanceM: 0.5,
    cruiseSpeedMps: 35,
    boostSpeedMps: 85,
    thrustAccelMps2: 28,
    boostThrustAccelMps2: 70,
    climbAccelMps2: 0,
    hoverTargetM: 1.8,
    hoverMinTrimM: 1.0,
    hoverMaxTrimM: 3.5,
    hoverTrimRateMps: 1.5,
    hoverOmegaRadS: 7.0,
    hoverDampingRatio: 1.0,
    ridgeHopVelMps: 7.5,
    lateralGripPerS: 7.5,
    dragPerS: 1.2,
    maxRollRad: 0.2,
    boostDrainPerS: 0.28,
    boostMinEnergy: 0.15,
    rechargeDelayS: 0.7,
    rechargeRateGroundedPerS: 0.35,
    rechargeRateAirbornePerS: 0.25,
    suitDashUpMps: 0,
  },
  ship: {
    eyeOffsetM: 1.8,
    minClearanceM: 1.2,
    cruiseSpeedMps: 250,
    boostSpeedMps: 900,
    // At rho = 1 with dragPerS = 0.12: 30 / 0.12 = 250 m/s cruise, 108 / 0.12 = 900 m/s boost.
    thrustAccelMps2: 30,
    boostThrustAccelMps2: 108,
    climbAccelMps2: 30,
    hoverTargetM: 0,
    hoverMinTrimM: 0,
    hoverMaxTrimM: 0,
    hoverTrimRateMps: 0,
    hoverOmegaRadS: 0,
    hoverDampingRatio: 1,
    ridgeHopVelMps: 0,
    lateralGripPerS: 0.4,
    dragPerS: 0.12,
    maxRollRad: MAX_COMFORT_ROLL_RAD,
    boostDrainPerS: 0.16,
    boostMinEnergy: 0.15,
    rechargeDelayS: 0.8,
    rechargeRateGroundedPerS: 0.25,
    rechargeRateAirbornePerS: 0.22,
    suitDashUpMps: 0,
  },
};
