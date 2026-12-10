// Public types & physical constants for packages/sim/src/hydro-skimmer (Refs #173 Mechanic #5).
import type { RingPos } from '@arcward/core';

/** Feature flag id for river hydro-skimmers & continental river-current physics. */
export const HYDRO_SKIMMER_FLAG = 'hydro-skimmer';

/** Standard Earth gravity (`m/s^2`) used to convert `gravityG` (docs/design/01-physics-and-scale.md). */
export const HYDRO_SKIMMER_STANDARD_G_MPS2 = 9.80665;

/** Fresh continental river water density (`kg/m^3`). */
export const HYDRO_SKIMMER_WATER_DENSITY_KGM3 = 1000;

/** Reference sea-level air density (`kg/m^3`) for superstructure aerodynamic drag. */
export const HYDRO_SKIMMER_AIR_DENSITY_KGM3 = 1.225;

/** Standard atmospheric surface pressure (`Pa`) for foil cavitation onset. */
export const HYDRO_SKIMMER_ATM_PRESSURE_PA = 101_325;

/** Water vapor pressure at ~20 C (`Pa`) for cavitation margin. */
export const HYDRO_SKIMMER_VAPOR_PRESSURE_PA = 2338;

/** Default hydro-skimmer mass (`kg`) including rider and folding glider wing. */
export const HYDRO_SKIMMER_DEFAULT_MASS_KG = 320;

/** Default submerged hydrofoil planform area (`m^2`, ~0.8 m span x 0.10 m chord). */
export const HYDRO_SKIMMER_DEFAULT_FOIL_AREA_M2 = 0.08;

/** Default hydrofoil maximum lift coefficient `Cl_max` at takeoff (~8.6 m/s at 1 g). */
export const HYDRO_SKIMMER_DEFAULT_FOIL_CL_MAX = 1.05;

/** Default submerged foil depth below river surface (`m`). */
export const HYDRO_SKIMMER_DEFAULT_FOIL_DEPTH_M = 0.8;

/** Critical incipient cavitation index for sleek ring-craft hydrofoils. */
export const HYDRO_SKIMMER_DEFAULT_CAVITATION_INDEX = 0.14;

/** Default displacement hull wetted area (`m^2`). */
export const HYDRO_SKIMMER_DEFAULT_HULL_AREA_M2 = 1.8;

/** Default above-water aerodynamic drag area `Cd * A` (`m^2`). */
export const HYDRO_SKIMMER_DEFAULT_AERO_DRAG_AREA_M2 = 0.28;

/** Default glider wing minimum airspeed (`m/s`) at `1 g` for rim-cascade mist-thermal handoff. */
export const HYDRO_SKIMMER_DEFAULT_GLIDER_LAUNCH_MPS = 14.0;

/** Minimum cascade updraft (`m/s`) required for sustained hydro-to-glider climb handoff. */
export const HYDRO_SKIMMER_MIN_CASCADE_UPDRAFT_MPS = 3.0;

/** Minimum radial distance from the ring spin axis (`m`) to avoid singularities. */
export const HYDRO_SKIMMER_MIN_AXIS_CLEARANCE_M = 1;

/** Hydrodynamic hull lift regime. */
export type HydroSkimmerRegime = 'displacement' | 'planing' | 'foil-borne';

/** Travel heading along a ring-aligned river channel. */
export type HydroSkimmerDirection = 'anti-spin' | 'spinward';

/** Minimal structural subset of `RingSpec` required by hydro-skimmer physics. */
export interface HydroSkimmerRingInput {
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
}

/** Local continental river channel, current, bend, and rim-cascade mist-thermal environment. */
export interface RiverChannelInput {
  /** Downstream river current speed (`m/s`, `>= 0`). */
  readonly currentSpeedMps: number;
  /** Circumferential (`s`) component of flow direction (normalized internally). */
  readonly flowDirS?: number;
  /** Cross-ring (`u`) component of flow direction (normalized internally). */
  readonly flowDirU?: number;
  /** Downhill river bed slope grade (`dh/ds`, positive downhill, e.g. `0.002`). */
  readonly slopeGrade?: number;
  /** Local river channel width (`m`, e.g. `80..2000`). */
  readonly channelWidthM?: number;
  /** Signed channel bend curvature `1 / R_bend` (`m^-1`, `0` = straight). */
  readonly bendCurvatureInvM?: number;
  /** Rim-cascade / waterfall vertical mist-thermal updraft (`m/s`, `0` away from cascades). */
  readonly cascadeUpdraftMps?: number;
  /** Rim-cascade mist density `[0, 1]`. */
  readonly cascadeMistDensity?: number;
}

/** Vehicle configuration parameters for a river hydro-skimmer. */
export interface HydroSkimmerCraftConfig {
  readonly massKg?: number;
  readonly foilAreaM2?: number;
  readonly foilClMax?: number;
  readonly foilDepthM?: number;
  readonly cavitationIndex?: number;
  readonly hullAreaM2?: number;
  readonly aeroDragAreaM2?: number;
  readonly maxSafeBankRatio?: number;
  readonly gliderLaunchSpeed1GMps?: number;
}

/** Instantaneous hydrodynamic, Coriolis bank, cavitation, and glider-handoff telemetry. */
export interface HydroSkimmerTelemetry {
  readonly valid: boolean;
  readonly regime: HydroSkimmerRegime;
  readonly velSMps: number;
  readonly velUMps: number;
  readonly groundSpeedMps: number;
  readonly waterRelativeSpeedMps: number;
  readonly currentSpeedMps: number;
  readonly heightM: number;
  readonly gEffMps2: number;
  readonly gRatio: number;
  readonly foilTakeoffSpeedMps: number;
  readonly foilFraction: number;
  readonly planingBlend: number;
  readonly effectiveDragCoeff: number;
  readonly hullDragForceN: number;
  readonly foilDragForceN: number;
  readonly aeroDragForceN: number;
  readonly totalDragForceN: number;
  /** Equivalent pure-displacement drag at the same water-relative speed (`N`, for drag-drop check). */
  readonly referenceDisplacementDragN: number;
  /** Ratio `totalDragForceN / max(referenceDisplacementDragN, 1e-6)` (`< 0.5` when foil-borne). */
  readonly foilDragDropRatio: number;
  readonly downhillAssistForceN: number;
  readonly wakePowerW: number;
  readonly sprayIntensity: number;
  readonly cavitationSpeedMps: number;
  readonly cavitationRatio: number;
  readonly cavitating: boolean;
  /** Characteristic ring Coriolis lateral acceleration (`2 * omega * v_ground`, `m/s^2`). */
  readonly coriolisLateralAccelMps2: number;
  /** Lateral bank pressure (`N/m^2` on submerged foil) induced by Coriolis acceleration. */
  readonly coriolisBankPressurePa: number;
  readonly bendCentripetalAccelMps2: number;
  readonly totalLateralAccelMps2: number;
  /** Required bank tangent `totalLateralAccel / g_eff` (`0` = level). */
  readonly bankAngleRatio: number;
  readonly minSafeTurnRadiusM: number;
  readonly withinTurnLimit: boolean;
  readonly gliderLaunchSpeedMps: number;
  readonly gliderHandoffReady: boolean;
  readonly gliderHandoffScore: number;
  readonly gliderClimbRateMps: number;
}

/** Mutable scratch target for zero-allocation `evaluateHydroSkimmerInto`. */
export type MutableHydroSkimmerTelemetry = {
  -readonly [K in keyof HydroSkimmerTelemetry]: HydroSkimmerTelemetry[K];
};

/** Mutable state for zero-allocation fixed-step `stepHydroSkimmer` integration. */
export interface HydroSkimmerStepState {
  valid: boolean;
  timeS: number;
  distanceM: number;
  velSMps: number;
  velUMps: number;
  groundSpeedMps: number;
  waterRelativeSpeedMps: number;
  regime: HydroSkimmerRegime;
  foilFraction: number;
  cavitating: boolean;
  gliderHandoffReady: boolean;
  gliderClimbRateMps: number;
  totalPropulsionWorkJ: number;
  totalWakeEnergyJ: number;
  peakSpeedMps: number;
  peakCoriolisAccelMps2: number;
  foilTimeS: number;
  pos: RingPos;
}

/** Input for solving a deterministic continental river hydro-skimmer run. */
export interface RiverSkimRunInput {
  readonly startPos?: Readonly<RingPos>;
  readonly channel: RiverChannelInput;
  readonly craft?: HydroSkimmerCraftConfig;
  readonly initialSpeedMps?: number;
  /** Constant forward propulsion thrust (`N`, default `1600`). */
  readonly thrustN?: number;
  /** Whether the craft rides `'downstream'` (`+flow`) or `'upstream'` (`-flow`). */
  readonly rideMode?: 'downstream' | 'upstream';
  /** Total run duration (`s`, clamped to `[1, 600]`, default `30`). */
  readonly durationS?: number;
  /** Fixed integration step (`s`, clamped to `[0.02, 2]`, default `0.25`). */
  readonly stepS?: number;
  /** Optional sampled telemetry count (`0` omits samples). */
  readonly recordSamples?: number;
}

/** Sampled point along a solved river hydro-skimmer run. */
export interface RiverSkimSample {
  readonly timeS: number;
  readonly distanceM: number;
  readonly groundSpeedMps: number;
  readonly waterRelativeSpeedMps: number;
  readonly regime: HydroSkimmerRegime;
  readonly foilFraction: number;
  readonly totalDragForceN: number;
  readonly wakePowerW: number;
  readonly gliderHandoffReady: boolean;
}

/** Result of solving a full continental river hydro-skimmer run. */
export interface RiverSkimRunResult {
  readonly valid: boolean;
  readonly rideMode: 'downstream' | 'upstream';
  readonly durationS: number;
  readonly distanceM: number;
  readonly finalSpeedMps: number;
  readonly peakSpeedMps: number;
  readonly finalRegime: HydroSkimmerRegime;
  readonly reachedFoilBorne: boolean;
  readonly foilTakeoffTimeS: number;
  readonly foilTimeFraction: number;
  readonly cavitated: boolean;
  readonly gliderHandoffAchieved: boolean;
  readonly peakGliderClimbRateMps: number;
  readonly peakCoriolisAccelMps2: number;
  readonly minFoilDragDropRatio: number;
  readonly totalPropulsionWorkJ: number;
  readonly totalWakeEnergyJ: number;
  readonly energyPerKmJ: number;
  readonly endPos: RingPos;
  readonly samples: readonly RiverSkimSample[];
}

/** Comparison of anti-spinward vs spinward hydrofoil takeoff and lateral Coriolis on a ring. */
export interface HydroSkimmerDirectionComparison {
  readonly valid: boolean;
  readonly testSpeedMps: number;
  readonly antiSpin: HydroSkimmerTelemetry;
  readonly spinward: HydroSkimmerTelemetry;
  /** Ratio `spinward.foilTakeoffSpeedMps / antiSpin.foilTakeoffSpeedMps` (`> 1` favors anti-spin). */
  readonly antiSpinTakeoffAdvantageRatio: number;
  readonly antiSpinGRatio: number;
  readonly spinwardGRatio: number;
}
