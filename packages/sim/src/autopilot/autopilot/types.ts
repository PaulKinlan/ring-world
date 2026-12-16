// Constants, public types, and zero-allocation state constructors for `packages/sim/src/autopilot/` (#331, #2219).
import type { RingPos, RingSpec } from '@arcward/core';

/** Lookahead probe distances along velocity heading for terrain-following clearance, metres. */
export const AUTOPILOT_LOOKAHEAD_PROBES_M = Object.freeze([30, 90, 220] as const);

/** Default target altitudes above ground level (AGL) for sightseeing cruise presets, metres. */
export const CRUISE_AGL_PRESETS_M = Object.freeze({
  'low-skim': 35,
  scenic: 240,
  horizon: 900,
} as const);

/** Default target cruise speeds for sightseeing presets, m/s. */
export const CRUISE_SPEED_PRESETS_MPS = Object.freeze({
  'low-skim': 45,
  scenic: 85,
  horizon: 180,
} as const);

/** Closed O'Neill cylinder ceiling fraction (`<= 0.85 * R`) preventing accidental spin-axis crossing. */
export const CYLINDER_MAX_ALTITUDE_FRAC = 0.85;
/** Closed O'Neill cylinder axial turn-back onset (`0.36 * W`) and corridor limit (`0.42 * W`). */
export const CYLINDER_CAP_TURN_START_FRAC = 0.36;
export const CYLINDER_CAP_CORRIDOR_LIMIT_FRAC = 0.42;
/** Retaining-wall seam margin on either edge of an Option B land strip. */
export const AUTOPILOT_OPTION_B_WINDOW_MARGIN = 0.04;

export type FlightAutopilotMode = 'cruise' | 'intercept' | 'orbit' | 'circuit';
export type CruiseAltitudePreset = keyof typeof CRUISE_AGL_PRESETS_M;

export type FlightAutopilotSpec = Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM'> &
  Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>;

export type FlightAutopilotHeightSampler = (ts0: number, s: number, u: number) => number;

export interface FlightAutopilotTarget {
  readonly pos: RingPos;
  /** Desired loiter orbit radius once arrived, metres (defaults to `320 m`). */
  readonly orbitRadiusM?: number;
  /** Orbit direction: `+1` CCW, `-1` CW (defaults to `+1`). */
  readonly orbitDirection?: 1 | -1;
  /** Horizontal distance threshold transitioning `'intercept'` -> `'orbit'` (defaults to `max(120, orbitRadiusM * 1.15)`). */
  readonly arrivalRadiusM?: number;
}

export interface FlightAutopilotWaypoint {
  readonly pos: RingPos;
  /** Optional arrival radius advancing to the next waypoint, metres (defaults to `clamp(speed * 2.2, 90, 260)`). */
  readonly arrivalRadiusM?: number;
  /** Optional target AGL clearance override for this leg, metres. */
  readonly targetAglM?: number;
  /** Optional target forward airspeed override for this leg, m/s. */
  readonly targetSpeedMps?: number;
}

export interface FlightAutopilotInput {
  readonly spec: FlightAutopilotSpec;
  readonly pos: RingPos;
  /** Current heading yaw in radians (`0` = `+s` spinward, `+pi/2` = `+u` axial/north). */
  readonly yawRad: number;
  /** Current forward airspeed, m/s. */
  readonly speedMps: number;
  /** Current vertical climb/sink speed, m/s. */
  readonly verticalSpeedMps?: number;
  /** Requested guidance mode (`'intercept'` transitions to `'orbit'`; `'circuit'` follows `waypoints`). */
  readonly mode: FlightAutopilotMode;
  readonly altitudePreset?: CruiseAltitudePreset;
  /** Explicit target AGL override in metres (takes precedence over `altitudePreset` when finite). */
  readonly targetAglM?: number;
  /** Explicit target forward airspeed override in m/s. */
  readonly targetSpeedMps?: number;
  /** Heading hold for `'cruise'` mode (defaults to current `yawRad`). */
  readonly desiredHeadingRad?: number;
  /** Waypoint / landmark center for `'intercept'` and `'orbit'` modes. */
  readonly target?: FlightAutopilotTarget | null;
  /** Sequential multi-waypoint circuit path for `'circuit'` mode (wrap-safe across `s = 0 / C`). */
  readonly waypoints?: readonly FlightAutopilotWaypoint[] | null;
  /** When true (default in `'circuit'`), wraps from the final waypoint back to index `0`; when false, orbits final waypoint. */
  readonly loop?: boolean;
  /**
   * Enables smooth terrain-contour AGL following with ocean-surface floor guard (`max(groundH, 0) + targetAglM`)
   * and rate-limited descent over valleys/fjords/canyons (defaults to `true` when `sampleHeightM` is provided).
   */
  readonly contourFollow?: boolean;
  /** When true on O'Neill Option B cylinders (`bands >= 2`), gently keeps craft inside habitable land strips. */
  readonly stayOnLandStrip?: boolean;
  /** Calms bank, pitch, and climb rates for comfortable reduced-motion flight. */
  readonly reducedMotion?: boolean;
  /** Optional deterministic ground height probe `(ts0, s, u) -> groundH`. */
  readonly sampleHeightM?: FlightAutopilotHeightSampler | null;
}

export interface FlightAutopilotState {
  activeMode: FlightAutopilotMode;
  commandedYawRateRadS: number;
  commandedBankRad: number;
  commandedPitchRad: number;
  commandedClimbMps: number;
  commandedThrottle01: number;
  targetAltitudeM: number;
  contourTargetAltM: number;
  contourFollowActive: boolean;
  lookaheadMaxGroundM: number;
  distanceToTargetM: number;
  waypointIndex: number;
  completedLaps: number;
  circuitCompleted: boolean;
  cylinderCapGuardActive: boolean;
  cylinderCeilingGuardActive: boolean;
  landStripGuardActive: boolean;
  cliffAvoidanceActive: boolean;
  arrivedAtWaypoint: boolean;
  steps: number;
}

/** Creates a fresh mutable `FlightAutopilotState` (reused in place across ticks for zero allocations). */
export function createFlightAutopilotState(
  initialMode: FlightAutopilotMode = 'cruise',
): FlightAutopilotState {
  return {
    activeMode: initialMode,
    commandedYawRateRadS: 0,
    commandedBankRad: 0,
    commandedPitchRad: 0,
    commandedClimbMps: 0,
    commandedThrottle01: 0.5,
    targetAltitudeM: CRUISE_AGL_PRESETS_M.scenic,
    contourTargetAltM: CRUISE_AGL_PRESETS_M.scenic,
    contourFollowActive: false,
    lookaheadMaxGroundM: 0,
    distanceToTargetM: 0,
    waypointIndex: 0,
    completedLaps: 0,
    circuitCompleted: false,
    cylinderCapGuardActive: false,
    cylinderCeilingGuardActive: false,
    landStripGuardActive: false,
    cliffAvoidanceActive: false,
    arrivedAtWaypoint: false,
    steps: 0,
  };
}

/** Resets an existing `FlightAutopilotState` cleanly without allocating. */
export function resetFlightAutopilotState(
  state: FlightAutopilotState,
  mode: FlightAutopilotMode = 'cruise',
): FlightAutopilotState {
  state.activeMode = mode;
  state.commandedYawRateRadS = 0;
  state.commandedBankRad = 0;
  state.commandedPitchRad = 0;
  state.commandedClimbMps = 0;
  state.commandedThrottle01 = 0.5;
  state.targetAltitudeM = CRUISE_AGL_PRESETS_M.scenic;
  state.contourTargetAltM = CRUISE_AGL_PRESETS_M.scenic;
  state.contourFollowActive = false;
  state.lookaheadMaxGroundM = 0;
  state.distanceToTargetM = 0;
  state.waypointIndex = 0;
  state.completedLaps = 0;
  state.circuitCompleted = false;
  state.cylinderCapGuardActive = false;
  state.cylinderCeilingGuardActive = false;
  state.landStripGuardActive = false;
  state.cliffAvoidanceActive = false;
  state.arrivedAtWaypoint = false;
  state.steps = 0;
  return state;
}
