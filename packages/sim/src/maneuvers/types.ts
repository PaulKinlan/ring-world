// Types, tuning profiles, and telemetry contracts for high-speed craft boost overdrive,
// aerobatic maneuvers, thermal slingshots, and boost-gate/canyon-skim combo chains.
// Pure deterministic sim module (zero RNG, zero wall-clock dependencies).
import type { MountedCraftTier, RingPos } from '@arcward/core';

/** Optional feature-flag identifier for HUD/web integration of craft overdrive & maneuvers. */
export const CRAFT_MANEUVERS_FLAG = 'craft-maneuvers';

/** Mounted craft tiers supporting high-speed overdrive and aerobatic maneuvers. */
export type ManeuverCraftTier = MountedCraftTier;

/** Discrete overdrive visual/audio intensity tier (`0` idle -> `3` apex pulse/slingshot). */
export type OverdriveTier = 0 | 1 | 2 | 3;

/** Currently executing aerobatic or thermal maneuver. */
export type ActiveManeuverKind = 'none' | 'barrel-roll' | 'split-s' | 'thermal-slingshot';

/** Scoring / chain-extending maneuver event kinds. */
export type ManeuverComboEventKind =
  | 'boost-gate'
  | 'canyon-skim'
  | 'thermal-slingshot'
  | 'barrel-evade'
  | 'split-s-turn';

/** Maximum combo multiplier (`1x..8x`). */
export const MANEUVER_COMBO_MAX_MULTIPLIER = 8;

/** Maximum AGL for canyon-skim combo detection, metres (`agl < 35 m`). */
export const CANYON_SKIM_MAX_AGL_M = 35;

/** Minimum speed for canyon-skim combo detection, m/s (`speed > 90 m/s`). */
export const CANYON_SKIM_MIN_SPEED_MPS = 90;

/** Minimum relative air density required for atmospheric sonic cones and thermal slingshots. */
export const SONIC_CONE_MIN_AIR_DENSITY = 0.02;

/** Minimum Mach ratio at which transonic vapor / Mach cone effects appear. */
export const SONIC_CONE_MIN_MACH = 0.85;

/** Clamped `sin(alpha)` bounds matching `@arcward/render` `craft-sonic-cone` geometry. */
export const SONIC_CONE_MIN_SIN_ALPHA = 0.22;
export const SONIC_CONE_MAX_SIN_ALPHA = 0.82;

/** ISA sea-level speed of sound, m/s (at 288.15 K). */
export const SEA_LEVEL_SPEED_OF_SOUND_MPS = 340.3;

/** ISA tropopause minimum speed of sound, m/s (at 216.65 K, >= 11 km). */
export const TROPOPAUSE_SPEED_OF_SOUND_MPS = 295.07;

/** Maximum single-step `dtS` accepted by `stepCraftManeuvers*` to guard against lag spikes. */
export const MAX_MANEUVER_DT_S = 10;

/** Comfort roll cap under `reducedMotion` (matches `MAX_COMFORT_ROLL_RAD * 0.25`). */
export const REDUCED_MOTION_MANEUVER_ROLL_RAD = 0.055;

/** Per-tier tuning profile for overdrive, thermal cooling, aerobatics, and combos. */
export interface CraftManeuverProfile {
  readonly tier: ManeuverCraftTier;
  /** Baseline continuous boost speed reference (matches `DEFAULT_CRAFT_TUNING`), m/s. */
  readonly baseBoostSpeedMps: number;
  /** Maximum cruise/boost speed multiplier while overdrive is active. */
  readonly overdriveSpeedMultiplier: number;
  /** Peak instantaneous velocity surge from `triggerBoostPulse`, m/s. */
  readonly pulseImpulseMps: number;
  /** Duration of the boost-pulse surge envelope, seconds. */
  readonly pulseDurationS: number;
  /** Capacitor fraction consumed per boost pulse (`[0, 1]`). */
  readonly pulseEnergyCost: number;
  /** Thermal load spike added per boost pulse (`[0, 1]`). */
  readonly pulseHeatSpike: number;
  /** Cooldown between boost pulses, seconds. */
  readonly pulseCooldownS: number;
  /** Thermal load buildup rate during sustained boost, 1/s. */
  readonly boostHeatRatePerS: number;
  /** Capacitor drain rate during sustained atmospheric boost, 1/s. */
  readonly boostEnergyDrainPerS: number;
  /** Minimum capacitor charge needed to re-engage boost after full depletion. */
  readonly boostMinEnergy: number;
  /** Sea-level ambient cooling rate when not boosting, 1/s. */
  readonly baseCoolRatePerS: number;
  /** Additional convective cooling in cold high-altitude air (peak ~9-11 km), 1/s. */
  readonly highAltitudeCoolBonusPerS: number;
  /** Radiative cooling floor in exospheric vacuum (`airDensity = 0`), 1/s. */
  readonly vacuumRadiativeCoolRatePerS: number;
  /** Active thermal louver vent cooling rate during overheat lockout, 1/s. */
  readonly overheatVentRatePerS: number;
  /** Thermal load level at which overheat lockout clears (`[0, 1)`). */
  readonly overheatRecoveryThreshold: number;
  /** Capacitor recharge rate while not boosting, 1/s. */
  readonly energyRechargeRatePerS: number;
  /** Delay after boost/pulse ends before capacitor recharge resumes, seconds. */
  readonly energyRechargeDelayS: number;
  /** Duration of a full 360-degree barrel-roll evade, seconds. */
  readonly barrelRollDurationS: number;
  /** Cooldown after initiating a barrel-roll evade, seconds. */
  readonly barrelRollCooldownS: number;
  /** Capacitor fraction consumed by a barrel-roll evade. */
  readonly barrelRollEnergyCost: number;
  /** Normalised start/end fractions `[0, 1]` of the evade/invulnerability window. */
  readonly barrelRollEvadeStartFrac: number;
  readonly barrelRollEvadeEndFrac: number;
  /** Peak crosswind-turbulence shedding fraction `[0, 1]` during barrel-roll. */
  readonly barrelRollCrosswindShed: number;
  /** Peak lateral evasion velocity impulse during barrel-roll, m/s. */
  readonly barrelRollLateralDodgeMps: number;
  /** Duration of a high-G split-S pitch-pull reversal, seconds. */
  readonly splitSDurationS: number;
  /** Cooldown after initiating a split-S reversal, seconds. */
  readonly splitSCooldownS: number;
  /** Capacitor fraction consumed by a split-S reversal. */
  readonly splitSEnergyCost: number;
  /** Peak normal G-load during split-S pull-through. */
  readonly splitSMaxGLoad: number;
  /** Minimum safe height AGL required to initiate a split-S when `altAglM` is provided, metres. */
  readonly splitSMinAglM: number;
  /** Exit burst speed retained from diving through a split-S, m/s. */
  readonly splitSExitBurstMps: number;
  /** Minimum rising thermal updraft velocity to ignite a Thermal Slingshot, m/s. */
  readonly slingshotMinUpdraftMps: number;
  /** Cooldown between Thermal Slingshot ignitions, seconds. */
  readonly slingshotCooldownS: number;
  /** Base capacitor charge restored on Thermal Slingshot ignition. */
  readonly slingshotEnergyGain: number;
  /** Base thermal heat vented on Thermal Slingshot ignition. */
  readonly slingshotHeatVent: number;
  /** Base speed burst granted by a Thermal Slingshot, m/s. */
  readonly slingshotSpeedBurstMps: number;
  /** Duration of the Thermal Slingshot speed burst envelope, seconds. */
  readonly slingshotDurationS: number;
  /** Continuous canyon-skim interval required per combo tick, seconds. */
  readonly skimTickIntervalS: number;
  /** Combo chain decay timer duration after any scoring event, seconds. */
  readonly comboDecayDurationS: number;
}

/** Mutable overdrive thermal & capacitor runtime state. */
export interface OverdriveState {
  /** Thermal load in `[0, 1]` (`1.0` triggers overheat vent lockout). */
  heat: number;
  /** Overdrive capacitor energy in `[0, 1]`. */
  energy: number;
  /** True while forced overheat vent lockout is active. */
  overheated: boolean;
  /** True after energy reaches `0` until recharged past `boostMinEnergy`. */
  boostDepleted: boolean;
  /** Overheat vent recovery progress in `[0, 1]` (`0` when not overheated). */
  ventProgress: number;
  /** Remaining duration of active boost-pulse surge, seconds. */
  pulseRemainingS: number;
  /** Peak speed impulse locked in for the current boost-pulse / gate surge, m/s. */
  pulsePeakImpulseMps: number;
  /** Initial duration of the active pulse surge (for smooth taper), seconds. */
  pulseTotalDurationS: number;
  /** Remaining cooldown before next `triggerBoostPulse`, seconds. */
  pulseCooldownS: number;
  /** Remaining delay before capacitor recharge resumes, seconds. */
  rechargeDelayS: number;
  /** True when sustained boost is actively burning on the latest tick. */
  boostEffective: boolean;
  /** Current overdrive visual/audio intensity tier (`0..3`). */
  overdriveTier: OverdriveTier;
  /** Previous tick's Mach ratio for detecting atmospheric Mach-1 crossings. */
  prevMachRatio: number;
}

/** Mutable aerobatic maneuver & thermal-slingshot runtime state. */
export interface AerobaticState {
  /** Currently active maneuver (`'none'` when neutral). */
  activeKind: ActiveManeuverKind;
  /** Roll/turn direction (`-1` left, `+1` right, `0` neutral). */
  direction: -1 | 0 | 1;
  /** Elapsed time inside the active maneuver, seconds. */
  elapsedS: number;
  /** Total duration of the active maneuver, seconds. */
  durationS: number;
  /** Active visual roll rate, rad/s. */
  rollRateRadS: number;
  /** Active visual roll angle, radians. */
  rollAngleRad: number;
  /** Active high-G pitch-pull rate during split-S, rad/s. */
  pitchPullRateRadS: number;
  /** Normalised heading-reversal progress `[0, 1]` during split-S. */
  yawFlipProgress: number;
  /** Current maneuver G-load (`1.0` nominal). */
  gLoad: number;
  /** True inside the barrel-roll evade / invulnerability window. */
  evadeActive: boolean;
  /** Crosswind-turbulence shedding factor `[0, 1]` during barrel-roll. */
  crosswindShed: number;
  /** Lateral evasion velocity impulse, m/s. */
  lateralDodgeMps: number;
  /** Remaining duration of active Thermal Slingshot speed burst, seconds. */
  slingshotActiveS: number;
  /** Initial duration of active Thermal Slingshot speed burst, seconds. */
  slingshotTotalDurationS: number;
  /** Peak forward velocity burst of active Thermal Slingshot, m/s. */
  slingshotPeakBurstMps: number;
  /** Remaining cooldown before next barrel-roll, seconds. */
  barrelCooldownS: number;
  /** Remaining cooldown before next split-S reversal, seconds. */
  splitSCooldownS: number;
  /** Remaining cooldown before next Thermal Slingshot ignition, seconds. */
  slingshotCooldownS: number;
}

/** Mutable boost-gate, canyon-skim & aerobatic chain combo state. */
export interface ManeuverComboState {
  /** Current style/speed multiplier (`1..8`). */
  multiplier: number;
  /** Number of chained scoring events in the active combo window. */
  chainCount: number;
  /** Remaining seconds before active chain resets to `1x`. */
  comboTimerS: number;
  /** Configured combo decay duration, seconds. */
  comboMaxDurationS: number;
  /** Cumulative deterministic run score. */
  score: number;
  /** Points banked inside the currently active chain (resets on decay). */
  chainScore: number;
  /** Best cumulative run score achieved (persisted across soft resets). */
  bestScore: number;
  /** Best single-chain score achieved. */
  bestChainScore: number;
  /** Highest combo multiplier achieved (`1..8`). */
  bestComboMultiplier: number;
  /** Total uninterrupted seconds spent in the current canyon skim. */
  canyonSkimTimeS: number;
  /** Sub-tick accumulator toward the next `'canyon-skim'` combo award, seconds. */
  canyonSkimAccumulatorS: number;
  /** True while actively satisfying canyon-skim speed & AGL criteria. */
  canyonSkimming: boolean;
  /** Most recent combo event awarded (`null` if none yet in this run). */
  lastEventKind: ManeuverComboEventKind | null;
  /** Last gate ID scored (used with `lastGatePassTimeS` to prevent double-counting). */
  lastGateId: number;
  /** Simulation time of last boost-gate pass, seconds (`-Infinity` if none). */
  lastGatePassTimeS: number;
  /** Telemetry counters for HUD/achievements. */
  totalGatesCleared: number;
  totalSlingshots: number;
  totalBarrelEvades: number;
  totalSplitSTurns: number;
}

/**
 * Mach-ratio and sonic-cone telemetry directly consumable by `@arcward/render`'s
 * `craft-sonic-cone` pass and audio/HUD listeners.
 */
export interface SonicConeTelemetry {
  /** Speed divided by local atmospheric speed of sound (`speedMps / localSpeedOfSoundMps`). */
  machRatio: number;
  /** Mach cone half-angle `asin(clamp(1 / machRatio, 0.22, 0.82))`, radians (`0` when inactive). */
  coneHalfAngleRad: number;
  /** Decaying `[0, 1]` shockwave pulse triggered by boost pulses, Mach-1 crossings, and slingshots. */
  shockPulse: number;
  /** Active overdrive visual/audio intensity tier (`0..3`). */
  overdriveTier: OverdriveTier;
  /** Transonic Prandtl-Glauert vapor cone opacity `[0, 1]` (`0` in vacuum or subsonic flight). */
  condensationAlpha: number;
  /** Local atmospheric speed of sound at current altitude, m/s. */
  localSpeedOfSoundMps: number;
}

/** Top-level mutable craft maneuver & overdrive state. */
export interface CraftManeuverState {
  tier: ManeuverCraftTier;
  readonly overdrive: OverdriveState;
  readonly aerobatic: AerobaticState;
  readonly combo: ManeuverComboState;
  readonly sonic: SonicConeTelemetry;
  /** Accumulated simulation time, seconds. */
  totalTimeS: number;
}

/** Per-tick input snapshot for `stepCraftManeuvers` / `stepCraftManeuversInto`. */
export interface CraftManeuverInput {
  /** True while the boost button is held. */
  readonly boostHeld: boolean;
  /** Current total craft speed, m/s. */
  readonly speedMps: number;
  /** Current craft altitude above ring surface datum (`pos.h`), metres. */
  readonly altitudeM: number;
  /** Current height above ground/water surface (AGL), metres. */
  readonly altAglM: number;
  /** Relative atmospheric density (`1` = sea level, `0` = vacuum). */
  readonly airDensity: number;
  /** Rising thermal column updraft velocity at craft position, m/s (default `0`). */
  readonly thermalUpdraftMps?: number;
  /** When true, comfort-clamps visual roll outputs per `30-accessibility`. */
  readonly reducedMotion?: boolean;
  /** Optional rising-edge boost-pulse trigger evaluated inside step. */
  readonly boostPulsePressed?: boolean;
  /** Optional rising-edge barrel-roll trigger (`-1` left, `1` right, `0` none). */
  readonly barrelRollDir?: -1 | 0 | 1;
  /** Optional rising-edge split-S trigger evaluated inside step. */
  readonly splitSPressed?: boolean;
}

/**
 * Reusable per-tick step output consumed by craft flight physics, audio, HUD, and
 * `craft-sonic-cone` rendering (zero per-tick allocations with `stepCraftManeuversInto`).
 */
export interface CraftManeuverStepOutput {
  overdriveTier: OverdriveTier;
  overheated: boolean;
  boostEffective: boolean;
  /** Combined speed multiplier (`>= 1.0`) incorporating overdrive and combo momentum. */
  speedMultiplier: number;
  /** Additive instantaneous forward velocity surge (pulse + slingshot + split-S exit), m/s. */
  bonusForwardSpeedMps: number;
  /** Lateral evasion velocity impulse during barrel-roll, m/s. */
  lateralDodgeMps: number;
  /** Comfort-clamped visual roll rate, rad/s. */
  rollRateRadS: number;
  /** Comfort-clamped visual roll angle, radians. */
  rollAngleRad: number;
  /** High-G pitch-pull rate during split-S, rad/s. */
  pitchPullRateRadS: number;
  /** Normalised split-S heading reversal progress `[0, 1]`. */
  yawFlipProgress: number;
  /** Effective normal G-load (`1.0` nominal). */
  gLoad: number;
  /** True during the barrel-roll evade / invulnerability window. */
  evadeActive: boolean;
  /** Crosswind-turbulence shedding fraction `[0, 1]`. */
  crosswindShed: number;
  /** True on the tick a Thermal Slingshot ignites. */
  slingshotTriggered: boolean;
  /** True on the tick the craft crosses Mach 1.0 in atmosphere. */
  sonicBoomTriggered: boolean;
  /** Combo event awarded on this tick (`null` if none). */
  comboEvent: ManeuverComboEventKind | null;
  /** Active combo multiplier (`1..8`). */
  comboMultiplier: number;
  /** Current cumulative run score. */
  comboScore: number;
  /** Active Mach ratio (`speedMps / localSpeedOfSoundMps`). */
  machRatio: number;
  /** Mach cone half-angle, radians (`0` when inactive). */
  coneHalfAngleRad: number;
  /** Decaying shockwave pulse `[0, 1]`. */
  shockPulse: number;
  /** Transonic vapor cone opacity `[0, 1]` (`0` in vacuum or subsonic flight). */
  condensationAlpha: number;
}

/** Minimal wrap-safe boost-gate descriptor matching `BoostGateSpec` in `@arcward/render`. */
export interface BoostGateTarget {
  readonly id: number;
  readonly pos: Readonly<RingPos>;
  readonly radiusM: number;
  readonly fwdS: number;
  readonly fwdU: number;
}

/** Result of testing a ring-coordinate segment against a boost gate. */
export interface BoostGatePassCheck {
  readonly passed: boolean;
  /** Normalised bullseye accuracy in `[0, 1]` (`1` = dead centre, `0` = rim or miss). */
  readonly centerAccuracy: number;
  /** Radial distance from gate centre at plane crossing, metres (`Infinity` on miss). */
  readonly radialErrorM: number;
}

/** Optional options for `triggerSplitSTurn`. */
export interface SplitSTurnOptions {
  /** Current craft height AGL in metres; if below `profile.splitSMinAglM`, trigger is rejected. */
  readonly altAglM?: number;
}

/** Optional options for `resetCraftManeuverState`. */
export interface ResetManeuverStateOptions {
  /** Keep `bestScore`, `bestChainScore`, and `bestComboMultiplier` across resets (default `true`). */
  readonly preserveBest?: boolean;
}

/** Provisional tuning profiles for `flycycle` and `ship` tiers. */
export const CRAFT_MANEUVER_PROFILES: Readonly<Record<ManeuverCraftTier, CraftManeuverProfile>> = {
  flycycle: {
    tier: 'flycycle',
    baseBoostSpeedMps: 85,
    overdriveSpeedMultiplier: 1.35,
    pulseImpulseMps: 36,
    pulseDurationS: 0.85,
    pulseEnergyCost: 0.26,
    pulseHeatSpike: 0.2,
    pulseCooldownS: 1.4,
    boostHeatRatePerS: 0.28,
    boostEnergyDrainPerS: 0.24,
    boostMinEnergy: 0.12,
    baseCoolRatePerS: 0.26,
    highAltitudeCoolBonusPerS: 0.24,
    vacuumRadiativeCoolRatePerS: 0.16,
    overheatVentRatePerS: 0.38,
    overheatRecoveryThreshold: 0.35,
    energyRechargeRatePerS: 0.3,
    energyRechargeDelayS: 0.6,
    barrelRollDurationS: 0.55,
    barrelRollCooldownS: 1.2,
    barrelRollEnergyCost: 0.14,
    barrelRollEvadeStartFrac: 0.12,
    barrelRollEvadeEndFrac: 0.85,
    barrelRollCrosswindShed: 0.88,
    barrelRollLateralDodgeMps: 16,
    splitSDurationS: 0.75,
    splitSCooldownS: 2.2,
    splitSEnergyCost: 0.22,
    splitSMaxGLoad: 4.8,
    splitSMinAglM: 18,
    splitSExitBurstMps: 18,
    slingshotMinUpdraftMps: 2.2,
    slingshotCooldownS: 2.0,
    slingshotEnergyGain: 0.38,
    slingshotHeatVent: 0.25,
    slingshotSpeedBurstMps: 32,
    slingshotDurationS: 1.1,
    skimTickIntervalS: 0.75,
    comboDecayDurationS: 5.5,
  },
  ship: {
    tier: 'ship',
    baseBoostSpeedMps: 900,
    overdriveSpeedMultiplier: 1.45,
    pulseImpulseMps: 240,
    pulseDurationS: 1.25,
    pulseEnergyCost: 0.22,
    pulseHeatSpike: 0.18,
    pulseCooldownS: 1.6,
    boostHeatRatePerS: 0.22,
    boostEnergyDrainPerS: 0.16,
    boostMinEnergy: 0.12,
    baseCoolRatePerS: 0.24,
    highAltitudeCoolBonusPerS: 0.32,
    vacuumRadiativeCoolRatePerS: 0.22,
    overheatVentRatePerS: 0.42,
    overheatRecoveryThreshold: 0.35,
    energyRechargeRatePerS: 0.24,
    energyRechargeDelayS: 0.7,
    barrelRollDurationS: 0.65,
    barrelRollCooldownS: 1.45,
    barrelRollEnergyCost: 0.12,
    barrelRollEvadeStartFrac: 0.12,
    barrelRollEvadeEndFrac: 0.85,
    barrelRollCrosswindShed: 0.92,
    barrelRollLateralDodgeMps: 52,
    splitSDurationS: 0.95,
    splitSCooldownS: 2.6,
    splitSEnergyCost: 0.2,
    splitSMaxGLoad: 6.5,
    splitSMinAglM: 60,
    splitSExitBurstMps: 95,
    slingshotMinUpdraftMps: 2.5,
    slingshotCooldownS: 2.4,
    slingshotEnergyGain: 0.34,
    slingshotHeatVent: 0.22,
    slingshotSpeedBurstMps: 180,
    slingshotDurationS: 1.35,
    skimTickIntervalS: 0.75,
    comboDecayDurationS: 5.5,
  },
};
