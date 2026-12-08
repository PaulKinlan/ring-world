// Types and flag token for personal craft, suit boost, and rotating-ring flight physics
// (docs/tasks/sim-flycycle-and-boost.md, Refs #331).
import type { RingPos } from '@arcward/core';

/** Feature flag token checked in `world.flags` (`?flags=craft`). */
export const CRAFT_FLAG = 'craft';

/** Active craft tier for the player. */
export type CraftTier = 'none' | 'suit' | 'flycycle' | 'ship';

/** Craft tiers that mount the player and take over movement kinematics. */
export type MountedCraftTier = 'flycycle' | 'ship';

/** Pure per-tick control inputs decoupled from `World` for tests and prediction. */
export interface CraftControls {
  /** Forward/reverse throttle in `[-1, 1]`. */
  forward: number;
  /** Right/left strafe or carve input in `[-1, 1]`. */
  strafe: number;
  /** Ascend / raise hover trim / ridge-hop (jump button). */
  ascend: boolean;
  /** Descend / lower hover trim (crouch button). */
  descend: boolean;
  /** Boost held continuously (run button on mounted craft). */
  boost: boolean;
  /** Rising-edge boost / dash trigger for this tick. */
  boostPressed: boolean;
  /** View heading in radians (`0` = `+s` spinward, `+pi/2` = `+u`). */
  yaw: number;
  /** View pitch in radians (positive up toward ring axis). */
  pitch: number;
  /** When true, attenuates first-person banking roll for motion comfort (30-accessibility). */
  reducedMotion?: boolean;
}

/** Float64 kinematic and telemetry snapshot for the active craft. */
export interface CraftState {
  tier: CraftTier;
  mounted: boolean;
  /** Normalised ring position (`0 <= s < TILE_BASE_M`) at the craft/feet datum. */
  pos: RingPos;
  /** Local tangential velocity `r_eff * dtheta/dt` relative to the spinning ring, m/s. */
  velS: number;
  /** Axial velocity along `u`, m/s. */
  velU: number;
  /** Radial-inward ("up") velocity along `h`, m/s. */
  velH: number;
  /** First-person comfort-clamped bank angle readout (positive into right turns, <= 0.22 rad). */
  rollRad: number;
  /** Boost capacitor charge in `[0, 1]`. */
  energy: number;
  /** True while boost or suit dash is actively burning. */
  boostActive: boolean;
  /** Remaining delay before capacitor begins recharging, seconds. */
  rechargeDelayS: number;
  /** Height above effective support surface (`max(groundH, waterSurfaceM)` over water), metres. */
  altAglM: number;
  /** True when the effective support surface under the craft is surface water. */
  overWater: boolean;
  /** True when supported on the ground or within the hover cushion envelope. */
  grounded: boolean;
  /** Relative air density (1 = Earth sea level, 0 = vacuum or above atmosphere top). */
  airDensity: number;
  /** Apparent outward acceleration in units of `STANDARD_GRAVITY_MPS2`. */
  effectiveG: number;
  /** Single-tick reset cue on mount/dismount, teleport, ring switch, or sudden speed jump. */
  discontinuity: boolean;
}

/** Mutable scratch output for rotating-frame cylindrical acceleration, m/s^2. */
export interface CraftAccel {
  aS: number;
  aU: number;
  aH: number;
}

/** Provisional per-tier tuning parameters (subject to final tuning sign-off in #331). */
export interface CraftTierParams {
  /** Camera eye height above craft/feet anchor datum, metres. */
  eyeOffsetM: number;
  /** Minimum hard clearance above effective support surface, metres. */
  minClearanceM: number;
  /** Target cruise speed (or suit horizontal dash impulse), m/s. */
  cruiseSpeedMps: number;
  /** Target atmospheric boost equilibrium speed, m/s. */
  boostSpeedMps: number;
  /** Nominal cruise thrust acceleration, m/s^2. */
  thrustAccelMps2: number;
  /** Boost thrust acceleration, m/s^2. */
  boostThrustAccelMps2: number;
  /** Minimum vertical climb authority baseline, m/s^2. */
  climbAccelMps2: number;
  /** Default flycycle hover clearance target, metres (0 for non-hover tiers). */
  hoverTargetM: number;
  /** Minimum adjustable hover trim clearance, metres. */
  hoverMinTrimM: number;
  /** Maximum adjustable hover trim clearance, metres. */
  hoverMaxTrimM: number;
  /** Rate at which ascend/descend adjusts hover trim, m/s. */
  hoverTrimRateMps: number;
  /** Hover spring-damper natural angular frequency, rad/s. */
  hoverOmegaRadS: number;
  /** Hover damping ratio (`1.0` = critically damped). */
  hoverDampingRatio: number;
  /** Brief upward ridge-hop launch velocity on flycycle, m/s. */
  ridgeHopVelMps: number;
  /** Lateral velocity decay / carving grip rate, 1/s. */
  lateralGripPerS: number;
  /** Linear atmospheric drag coefficient at `rho = 1`, 1/s. */
  dragPerS: number;
  /** Maximum comfort-clamped roll angle before reduced-motion attenuation, radians. */
  maxRollRad: number;
  /** Capacitor drain rate (per second for continuous boost, or per dash for suit). */
  boostDrainPerS: number;
  /** Minimum capacitor charge required to initiate a boost or dash. */
  boostMinEnergy: number;
  /** Pause after boost/dash ends before capacitor recharge resumes, seconds. */
  rechargeDelayS: number;
  /** Capacitor recharge rate while grounded / on hover cushion, 1/s. */
  rechargeRateGroundedPerS: number;
  /** Capacitor recharge rate while airborne / aloft, 1/s. */
  rechargeRateAirbornePerS: number;
  /** Constant upward launch velocity kick for suit mid-air dash, m/s. */
  suitDashUpMps: number;
}
