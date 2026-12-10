// Public types & physical constants for packages/sim/src/rim-ascender (Refs #173 Mechanic #3).
import type { RingEnds, RingPos } from '@arcward/core';

/** Feature flag id for rim-wall vacuum sky-tracks & spill-mountain ascenders. */
export const RIM_ASCENDER_FLAG = 'rim-ascender';

/** Standard Earth gravity used to convert `gravityG` to m/s^2 (docs/design/01-physics-and-scale.md). */
export const RIM_ASCENDER_STANDARD_G_MPS2 = 9.80665;

/** Earth-like barometric scale height at 1 g (`H_0 = 8.5 km`, `H = H_0 / gravityG`). */
export const RIM_ASCENDER_BASE_SCALE_HEIGHT_M = 8500;

/** Earth sea-level air density (`kg/m^3`) at `atmosphere.density = 1`. */
export const RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 = 1.225;

/** Relative atmospheric density threshold (`rho / rho_0 < 0.01`) defining vacuum entry. */
export const RIM_ASCENDER_VACUUM_RATIO = 0.01;

/** Relative atmospheric density threshold (`rho / rho_0 <= 0.65`) requiring cabin pressurization. */
export const RIM_ASCENDER_PRESSURIZATION_RATIO = 0.65;

/** Default vehicle mass (`kg`) for a pressurized rim-ascender carriage / sky-track pod. */
export const RIM_ASCENDER_DEFAULT_MASS_KG = 4200;

/** Default effective aerodynamic drag area `Cd * A` (`m^2`) for a streamlined pod. */
export const RIM_ASCENDER_DEFAULT_DRAG_AREA_M2 = 0.45;

/** Default magnetic funicular cruise climb speed (`m/s`). */
export const RIM_ASCENDER_DEFAULT_CLIMB_SPEED_MPS = 180;

/** Default peak passenger comfort g-load ceiling (`g_0` units) for launch, climb, and re-entry. */
export const RIM_ASCENDER_DEFAULT_MAX_COMFORT_G = 3.0;

/** Default regenerative magnetic braking recovery efficiency `[0, 1]`. */
export const RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY = 0.7;

/** Default electrical drive efficiency `[0.1, 1]` for magnetic funicular climb. */
export const RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY = 0.9;

/** Default maglev eddy-current rolling resistance coefficient. */
export const RIM_ASCENDER_DEFAULT_MAGLEV_DRAG_COEFF = 0.002;

/** Minimum radial distance from the ring spin axis (`m`) to prevent singularities. */
export const RIM_ASCENDER_MIN_AXIS_CLEARANCE_M = 1;

/** Which rim wall / spill-mountain edge (`u = +widthM/2` or `-widthM/2`) the ascender climbs. */
export type RimWallSide = 'north' | 'south';

/** Travel direction along the rim-wall vacuum sky-track. */
export type SkyTrackDirection = 'anti-spin' | 'spinward';

/** Minimal structural subset of `RingSpec` required by rim-ascender & sky-track physics. */
export interface RimAscenderRingInput {
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly rimWallHeightM: number;
  readonly atmosphere?: { readonly density?: number } | null;
  readonly ends?: RingEnds;
}

/** Instantaneous barometric atmosphere & aerodynamic drag state at altitude `h`. */
export interface RimAtmosphereState {
  readonly valid: boolean;
  readonly altitudeM: number;
  readonly rimWallHeightM: number;
  readonly scaleHeightM: number;
  readonly surfaceDensityScale: number;
  readonly surfaceDensityKgM3: number;
  /** `exp(-h / H)` relative to local surface air (`0` on airless rings). */
  readonly densityRatio: number;
  /** Earth-sea-level-relative density (`surfaceDensityScale * densityRatio`). */
  readonly earthRelativeDensity: number;
  readonly densityKgM3: number;
  readonly localGravityMps2: number;
  readonly dynamicPressurePa: number;
  readonly dragForceN: number;
  /** Altitude (`m`) at which `earthRelativeDensity` drops to `0.65` (`0` if already thin). */
  readonly cabinPressurizationAltitudeM: number;
  /** Altitude (`m`) at which `earthRelativeDensity` drops to `0.01` (`0` if already vacuum). */
  readonly vacuumEntryAltitudeM: number;
  readonly requiresPressurization: boolean;
  readonly inVacuum: boolean;
  readonly aboveRimWall: boolean;
}

/** Mutable scratch target for zero-allocation `evaluateRimAtmosphereInto`. */
export type MutableRimAtmosphereState = {
  -readonly [K in keyof RimAtmosphereState]: RimAtmosphereState[K];
};

/** Instantaneous inputs for magnetic funicular climb evaluation along a rim wall. */
export interface RimClimbInstantInput {
  readonly altitudeM: number;
  readonly climbSpeedMps: number;
  /** Along-track acceleration (`m/s^2`, positive accelerating upward, negative braking). */
  readonly climbAccelMps2?: number;
  /** Track inclination sine (`1` = vertical rim wall rail, `0.25..0.95` = spill-mountain ramp). */
  readonly trackSinTheta?: number;
  readonly rimSide?: RimWallSide;
  readonly massKg?: number;
  readonly dragAreaM2?: number;
  readonly driveEfficiency?: number;
  readonly maglevDragCoeff?: number;
}

/** Instantaneous mechanical, Coriolis, drag, and power state during a rim-wall climb. */
export interface RimClimbState {
  readonly valid: boolean;
  readonly rimWallUM: number;
  readonly altitudeM: number;
  readonly climbSpeedMps: number;
  readonly climbAccelMps2: number;
  readonly trackSinTheta: number;
  readonly localGravityMps2: number;
  readonly coriolisLateralAccelMps2: number;
  /** Combined passenger felt acceleration load in standard Earth `g` (`9.80665 m/s^2`). */
  readonly feltGLoad: number;
  readonly gravityForceN: number;
  readonly inertialForceN: number;
  readonly aeroDragForceN: number;
  readonly maglevDragForceN: number;
  readonly totalThrustN: number;
  readonly mechanicalPowerW: number;
  readonly electricalPowerW: number;
  readonly dynamicPressurePa: number;
  readonly earthRelativeDensity: number;
  readonly requiresPressurization: boolean;
  readonly inVacuum: boolean;
}

/** Mutable scratch target for zero-allocation `evaluateRimClimbInto`. */
export type MutableRimClimbState = {
  -readonly [K in keyof RimClimbState]: RimClimbState[K];
};

/** Configuration for solving a full magnetic funicular climb up a rim wall / spill mountain. */
export interface RimClimbProfileInput {
  readonly rimSide?: RimWallSide;
  readonly startAltitudeM?: number;
  readonly targetAltitudeM?: number;
  readonly cruiseSpeedMps?: number;
  readonly maxAccelMps2?: number;
  /** Track inclination sine (`1` = vertical wall, `0.3..0.9` = spill-mountain slope). */
  readonly trackSinTheta?: number;
  readonly massKg?: number;
  readonly dragAreaM2?: number;
  readonly driveEfficiency?: number;
  readonly maglevDragCoeff?: number;
  readonly maxComfortG?: number;
  /** Number of integration segments (clamped to `[16, 128]`, default `48`). */
  readonly segments?: number;
  /** Optional sampled telemetry count (`0` omits samples). */
  readonly recordSamples?: number;
}

/** Sampled point along a rim-wall climb profile. */
export interface RimClimbSample {
  readonly timeS: number;
  readonly altitudeM: number;
  readonly speedMps: number;
  readonly feltGLoad: number;
  readonly electricalPowerW: number;
  readonly earthRelativeDensity: number;
  readonly requiresPressurization: boolean;
  readonly inVacuum: boolean;
}

/** Full solved magnetic funicular climb profile up a rim wall / spill mountain. */
export interface RimClimbProfileResult {
  readonly valid: boolean;
  readonly rimSide: RimWallSide;
  readonly rimWallUM: number;
  readonly startAltitudeM: number;
  readonly targetAltitudeM: number;
  readonly verticalGainM: number;
  readonly trackLengthM: number;
  readonly totalTimeS: number;
  readonly peakSpeedMps: number;
  readonly peakGLoad: number;
  readonly peakCoriolisAccelMps2: number;
  readonly peakMechanicalPowerW: number;
  readonly peakElectricalPowerW: number;
  readonly peakDynamicPressurePa: number;
  readonly totalGravityWorkJ: number;
  readonly totalDragEnergyJ: number;
  readonly totalElectricalEnergyJ: number;
  readonly cabinPressurizationAltitudeM: number;
  readonly cabinPressurizationTimeS: number;
  readonly vacuumEntryAltitudeM: number;
  readonly vacuumEntryTimeS: number;
  readonly reachesVacuum: boolean;
  readonly withinComfortLimit: boolean;
  /** Relative discrepancy between integrated gravity work and closed-form `m*g_0*dh*(1 - h_avg/r)`. */
  readonly potentialEnergyRelErr: number;
  readonly samples: readonly RimClimbSample[];
}

/** Input for rim-wall near-vacuum magnetic sky-track launch & ballistic coasting analysis. */
export interface RimSkyTrackLaunchInput {
  readonly startPos?: Readonly<RingPos>;
  readonly rimSide?: RimWallSide;
  readonly direction?: SkyTrackDirection;
  /** Launch altitude on the rim wall (`m`, defaults to `ring.rimWallHeightM`). */
  readonly launchAltitudeM?: number;
  /** Target tangential sky-track cruise speed (`m/s`, positive magnitude). */
  readonly cruiseSpeedMps: number;
  /** Target circumferential arc distance to travel (`m`). */
  readonly targetArcDistanceM: number;
  readonly massKg?: number;
  readonly dragAreaM2?: number;
  readonly maxLaunchG?: number;
  readonly regenEfficiency?: number;
  readonly driveEfficiency?: number;
}

/** Solved rim-wall near-vacuum sky-track launch, ballistic coasting, and sea-level comparison. */
export interface RimSkyTrackLaunchResult {
  readonly valid: boolean;
  readonly rimSide: RimWallSide;
  readonly rimWallUM: number;
  readonly direction: SkyTrackDirection;
  readonly launchAltitudeM: number;
  readonly cruiseSpeedMps: number;
  readonly signedVelSMps: number;
  readonly targetArcDistanceM: number;
  readonly localSpinSpeedMps: number;
  readonly cruiseEffectiveG: number;
  readonly weightReductionFraction: number;
  readonly isWeightlessCruise: boolean;
  readonly launchAccelMps2: number;
  readonly launchPeakGLoad: number;
  readonly launchTrackLengthM: number;
  readonly launchDurationS: number;
  readonly coastDurationS: number;
  readonly totalTransitTimeS: number;
  readonly rimDensityKgM3: number;
  readonly rimDynamicPressurePa: number;
  readonly rimAeroDragForceN: number;
  readonly seaLevelAeroDragForceN: number;
  /** Ratio `F_drag(h = 0) / max(F_drag(h = launchAltitude), 1e-18)` (drag savings factor). */
  readonly aeroDragReductionFactor: number;
  /** Free ballistic half-speed coasting distance at rim altitude (capped at `circumferenceM`). */
  readonly rimBallisticCoastRangeM: number;
  /** Free ballistic half-speed coasting distance at sea level (`h = 0`). */
  readonly seaLevelBallisticCoastRangeM: number;
  /** Ratio `rimBallisticCoastRangeM / max(seaLevelBallisticCoastRangeM, 1e-6)`. */
  readonly ballisticRangeMultiplier: number;
  readonly climbEnergyJ: number;
  readonly launchKineticEnergyJ: number;
  readonly rimCoastDragEnergyJ: number;
  /** Net rim-track mission energy after magnetic regenerative recovery on braking/descent. */
  readonly rimNetMissionEnergyJ: number;
  /** Total energy for an equivalent sea-level aerodynamic cruise at `cruiseSpeedMps`. */
  readonly seaLevelMissionEnergyJ: number;
  /** `(seaLevelMissionEnergyJ - rimNetMissionEnergyJ) / seaLevelMissionEnergyJ` (`> 0` saves energy). */
  readonly energySavingsFraction: number;
  readonly endPos: RingPos;
}

/** Input for controlled rim-to-surface re-entry deceleration profile. */
export interface RimReentryInput {
  readonly startPos?: Readonly<RingPos>;
  readonly rimSide?: RimWallSide;
  readonly direction?: SkyTrackDirection;
  /** Starting altitude (`m`, defaults to `ring.rimWallHeightM`). */
  readonly startAltitudeM?: number;
  /** Target touchdown / surface capture altitude (`m`, default `0`). */
  readonly targetAltitudeM?: number;
  /** Initial tangential speed (`m/s`, positive magnitude). */
  readonly entrySpeedMps: number;
  /** Final surface capture speed (`m/s`, default `40`). */
  readonly targetSpeedMps?: number;
  /** Peak allowed combined passenger g-load (`g_0` units, default `3.0`). */
  readonly maxComfortG?: number;
  /** Nominal vertical descent speed once aero-load permits (`m/s`, default `160`). */
  readonly maxDescentSpeedMps?: number;
  readonly massKg?: number;
  readonly dragAreaM2?: number;
  readonly regenEfficiency?: number;
  /** Fixed integration time step (`s`, clamped to `[0.05, 5]`, default `0.5`). */
  readonly stepS?: number;
  /** Optional sampled telemetry count (`0` omits samples). */
  readonly recordSamples?: number;
}

/** Sampled point along a controlled re-entry deceleration trajectory. */
export interface RimReentrySample {
  readonly timeS: number;
  readonly altitudeM: number;
  readonly speedMps: number;
  readonly descentSpeedMps: number;
  readonly feltGLoad: number;
  readonly aeroDecelMps2: number;
  readonly retroDecelMps2: number;
  readonly dynamicPressurePa: number;
  readonly heatFluxProxyWm2: number;
}

/** Mutable state for zero-allocation incremental `stepRimReentry`. */
export interface RimReentryStepState {
  valid: boolean;
  active: boolean;
  timeS: number;
  altitudeM: number;
  speedMps: number;
  descentSpeedMps: number;
  arcDistanceM: number;
  feltGLoad: number;
  aeroDecelMps2: number;
  retroDecelMps2: number;
  dynamicPressurePa: number;
  heatFluxProxyWm2: number;
  regenEnergyJ: number;
  aeroDissipatedEnergyJ: number;
  peakGLoad: number;
  peakDynamicPressurePa: number;
  peakHeatFluxProxyWm2: number;
  pos: RingPos;
}

/** Full solved controlled rim-to-surface re-entry deceleration profile. */
export interface RimReentryResult {
  readonly valid: boolean;
  readonly completed: boolean;
  readonly rimSide: RimWallSide;
  readonly direction: SkyTrackDirection;
  readonly startAltitudeM: number;
  readonly targetAltitudeM: number;
  readonly entrySpeedMps: number;
  readonly finalSpeedMps: number;
  readonly maxComfortG: number;
  readonly withinComfortLimit: boolean;
  readonly durationS: number;
  readonly arcDistanceM: number;
  readonly peakGLoad: number;
  readonly peakDynamicPressurePa: number;
  readonly peakHeatFluxProxyWm2: number;
  readonly regenEnergyRecoveredJ: number;
  readonly aeroDissipatedEnergyJ: number;
  readonly landedPos: RingPos;
  readonly samples: readonly RimReentrySample[];
}

/** Summary comparing rim-wall vacuum sky-tracks vs sea-level flight on a ring preset. */
export interface RimVsSeaLevelComparison {
  readonly valid: boolean;
  readonly ringRadiusM: number;
  readonly rimWallHeightM: number;
  readonly scaleHeightM: number;
  readonly vacuumEntryAltitudeM: number;
  readonly cabinPressurizationAltitudeM: number;
  readonly climb: RimClimbProfileResult;
  readonly skyTrack: RimSkyTrackLaunchResult;
  readonly reentry: RimReentryResult;
  readonly aeroDragReductionFactor: number;
  readonly ballisticRangeMultiplier: number;
  readonly energySavingsFraction: number;
}
