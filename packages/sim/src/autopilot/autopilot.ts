// Deterministic Terrain-Following Cruise, Waypoint Intercept, Orbit Loiter &
// O'Neill Interior Corridor Autopilot (`packages/sim/src/autopilot/`, #331, #2219).
// Pure @arcward/detmath + @arcward/core IEEE-754 arithmetic, zero per-step heap allocations,
// exact wrap-safe `deltaPosS`, and strict O'Neill cylinder corridor & land-strip guards.
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-9, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const TWO_PI = 2 * Math.PI;
const HALF_PI = Math.PI * 0.5;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const G0_MPS2 = 9.80665;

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

export type FlightAutopilotMode = 'cruise' | 'intercept' | 'orbit' | 'circuit';
export type CruiseAltitudePreset = keyof typeof CRUISE_AGL_PRESETS_M;

export type FlightAutopilotSpec = Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM'> &
  Partial<Pick<RingSpec, 'ends' | 'bands'>>;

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

function wrapAngleDelta(deltaRad: number): number {
  return floorMod(deltaRad + Math.PI, TWO_PI) - Math.PI;
}

/**
 * Normalizes O'Neill Option B cylinder band pairs so both even (`bands: 6`) and odd (`bands: 3`)
 * configurations resolve identically to `3` pairs (`3L+3W`), capped at 12.
 */
export function resolveAutopilotBandPairs(spec: FlightAutopilotSpec): number {
  if (spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

function sampleHeightAtAbs(
  sampler: FlightAutopilotHeightSampler | null | undefined,
  sAbsM: number,
  uM: number,
  circumferenceM: number,
  halfWidthM: number,
): number {
  if (!sampler) return 0;
  const wrappedS = floorMod(sAbsM, circumferenceM);
  const ts0 = Math.floor(wrappedS * INV_TILE_BASE);
  const s = wrappedS - ts0 * TILE_BASE_M;
  const clampedU = clamp(uM, -halfWidthM, halfWidthM);
  const h = sampler(ts0, s, clampedU);
  return Number.isFinite(h) ? h : 0;
}

/**
 * Steps the deterministic terrain-following, waypoint intercept/orbit, and O'Neill cylinder
 * corridor autopilot in place with zero heap allocations.
 */
export function stepFlightAutopilot(
  state: FlightAutopilotState,
  input: FlightAutopilotInput,
  dtS: number,
): FlightAutopilotState {
  const safeDt = Number.isFinite(dtS) ? clamp(dtS, 1e-4, 0.5) : 1 / 60;
  const spec = input.spec;
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > TILE_BASE_M
      ? spec.circumferenceM
      : 262_144;
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 100 ? spec.radiusM : 3_200;
  const W = Number.isFinite(spec.widthM) && spec.widthM > 100 ? spec.widthM : 32_000;
  const halfW = W * 0.5;
  const isCylinder = spec.ends === 'caps';
  const bandPairs = resolveAutopilotBandPairs(spec);
  const reduced = Boolean(input.reducedMotion);

  const yaw = Number.isFinite(input.yawRad) ? input.yawRad : 0;
  const speed = Number.isFinite(input.speedMps) ? Math.max(1, input.speedMps) : 40;
  const preset: CruiseAltitudePreset = input.altitudePreset ?? 'scenic';
  let targetAgl =
    typeof input.targetAglM === 'number' && Number.isFinite(input.targetAglM)
      ? Math.max(10, input.targetAglM)
      : CRUISE_AGL_PRESETS_M[preset];
  let targetSpeed =
    typeof input.targetSpeedMps === 'number' && Number.isFinite(input.targetSpeedMps)
      ? Math.max(8, input.targetSpeedMps)
      : CRUISE_SPEED_PRESETS_MPS[preset];

  const posAbsS = floorMod(absS(input.pos), C);
  const posU = Number.isFinite(input.pos.u) ? input.pos.u : 0;
  const posH = Number.isFinite(input.pos.h) ? input.pos.h : targetAgl;

  // 1. Sync active mode (preserve automatic 'intercept' -> 'orbit' transition once arrived).
  if (input.mode === 'cruise') {
    state.activeMode = 'cruise';
    state.arrivedAtWaypoint = false;
    state.circuitCompleted = false;
  } else if (input.mode === 'orbit') {
    state.activeMode = 'orbit';
  } else if (input.mode === 'circuit') {
    state.activeMode = 'circuit';
  } else if (state.activeMode !== 'orbit' || !state.arrivedAtWaypoint) {
    state.activeMode = 'intercept';
  }

  // 2. Terrain-following 3-probe forward lookahead along current heading (`30 / 90 / 220 m`).
  const fwdS = Math.cos(yaw);
  const fwdU = Math.sin(yaw);
  const sampler = input.sampleHeightM ?? null;
  const h0 = sampleHeightAtAbs(sampler, posAbsS, posU, C, halfW);
  const h30 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 30, posU + fwdU * 30, C, halfW);
  const h90 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 90, posU + fwdU * 90, C, halfW);
  const h220 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 220, posU + fwdU * 220, C, halfW);

  const lookaheadMax = Math.max(h0, Math.max(h30, Math.max(h90, h220)));
  state.lookaheadMaxGroundM = lookaheadMax;

  // Ocean-surface floor guard (`max(groundH, 0) + targetAglM`) ensures deep ocean trenches never
  // pull a terrain-following craft below sea level + target AGL.
  const surfaceH0 = Math.max(0, h0);
  const surfaceAheadMax = Math.max(0, lookaheadMax);

  // 3. Determine nominal desired heading & altitude from active mode.
  let desiredYaw =
    typeof input.desiredHeadingRad === 'number' && Number.isFinite(input.desiredHeadingRad)
      ? input.desiredHeadingRad
      : yaw;
  let desiredAlt = Math.max(
    surfaceH0 + targetAgl,
    surfaceAheadMax + Math.max(25, targetAgl * 0.68),
  );
  state.distanceToTargetM = 0;

  const waypoints = input.waypoints ?? null;
  if (state.activeMode === 'circuit' && waypoints && waypoints.length > 0) {
    const count = waypoints.length;
    if (state.waypointIndex < 0 || state.waypointIndex >= count) {
      state.waypointIndex = 0;
    }
    const loopCircuit = input.loop !== false;
    let wp = waypoints[state.waypointIndex] as FlightAutopilotWaypoint;
    let ds = deltaPosS(input.pos, wp.pos, C);
    let du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
    let dist = Math.hypot(ds, du);
    const arrivalR =
      typeof wp.arrivalRadiusM === 'number' && Number.isFinite(wp.arrivalRadiusM)
        ? Math.max(25, wp.arrivalRadiusM)
        : clamp(speed * 2.2, 90, 260);

    if (!state.circuitCompleted && dist <= arrivalR) {
      if (state.waypointIndex + 1 < count) {
        state.waypointIndex += 1;
        wp = waypoints[state.waypointIndex] as FlightAutopilotWaypoint;
        ds = deltaPosS(input.pos, wp.pos, C);
        du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
        dist = Math.hypot(ds, du);
      } else if (loopCircuit) {
        state.waypointIndex = 0;
        state.completedLaps += 1;
        wp = waypoints[0] as FlightAutopilotWaypoint;
        ds = deltaPosS(input.pos, wp.pos, C);
        du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
        dist = Math.hypot(ds, du);
      } else {
        state.circuitCompleted = true;
        state.arrivedAtWaypoint = true;
      }
    }

    state.distanceToTargetM = dist;
    if (typeof wp.targetAglM === 'number' && Number.isFinite(wp.targetAglM)) {
      targetAgl = Math.max(10, wp.targetAglM);
    }
    if (typeof wp.targetSpeedMps === 'number' && Number.isFinite(wp.targetSpeedMps)) {
      targetSpeed = Math.max(8, wp.targetSpeedMps);
    }

    const wpFloorAlt = Math.max(
      surfaceH0 + targetAgl,
      surfaceAheadMax + Math.max(25, targetAgl * 0.68),
    );
    const wpExplicitH = Number.isFinite(wp.pos.h) && wp.pos.h > 0 ? wp.pos.h : wpFloorAlt;
    desiredAlt =
      input.contourFollow === false
        ? Math.max(wpExplicitH, surfaceAheadMax + 25)
        : Math.max(wpFloorAlt, wpExplicitH);

    if (state.circuitCompleted) {
      // Smooth orbit loiter around final waypoint when loop === false.
      const orbitR = isCylinder
        ? Math.min(clamp(arrivalR * 1.1, 140, 320), C * 0.12, halfW * 0.35)
        : clamp(arrivalR * 1.1, 140, 320);
      const radialAngle = dist > 1e-3 ? Math.atan2(-du, -ds) : 0;
      const tangentYaw = radialAngle + HALF_PI;
      const radialError = dist - orbitR;
      const convergeAngle = Math.atan2(radialError, Math.max(40, orbitR * 0.65));
      desiredYaw = tangentYaw + convergeAngle;
    } else if (dist > 1) {
      desiredYaw = Math.atan2(du, ds);
    }
  }

  const target = input.target ?? null;
  if (target && (state.activeMode === 'intercept' || state.activeMode === 'orbit')) {
    const ds = deltaPosS(input.pos, target.pos, C);
    const du = (Number.isFinite(target.pos.u) ? target.pos.u : 0) - posU;
    const dist = Math.hypot(ds, du);
    state.distanceToTargetM = dist;

    const rawOrbitR =
      typeof target.orbitRadiusM === 'number' && Number.isFinite(target.orbitRadiusM)
        ? Math.max(60, target.orbitRadiusM)
        : 320;
    const orbitR = isCylinder ? Math.min(rawOrbitR, C * 0.12, halfW * 0.35) : rawOrbitR;
    const arrivalR =
      typeof target.arrivalRadiusM === 'number' && Number.isFinite(target.arrivalRadiusM)
        ? Math.max(40, target.arrivalRadiusM)
        : Math.max(120, orbitR * 1.15);

    if (state.activeMode === 'intercept' && dist <= arrivalR) {
      state.activeMode = 'orbit';
      state.arrivedAtWaypoint = true;
    }

    const targetH = Number.isFinite(target.pos.h) ? target.pos.h : surfaceH0 + targetAgl;
    desiredAlt = Math.max(targetH, surfaceAheadMax + Math.max(25, targetAgl * 0.5));

    if (state.activeMode === 'intercept') {
      if (dist > 1) {
        desiredYaw = Math.atan2(du, ds);
      }
    } else {
      // Vector-field circular orbit loiter around target center.
      const dir = target.orbitDirection === -1 ? -1 : 1;
      // Vector from target center to craft: (-ds, -du).
      const radialAngle = dist > 1e-3 ? Math.atan2(-du, -ds) : 0;
      const tangentYaw = radialAngle + dir * HALF_PI;
      // Positive radialError (outside circle) turns inward (-dir); negative turns outward (+dir).
      const radialError = dist - orbitR;
      const convergeAngle = Math.atan2(radialError, Math.max(40, orbitR * 0.65));
      desiredYaw = tangentYaw + dir * convergeAngle;
    }
  }

  // 3b. Smooth Terrain-Contour Following: climbs immediately over rising ridges/mesas/tepuis
  // while smoothly gliding down into descending valleys/fjords without vertical oscillation.
  const contourFollowEnabled =
    sampler !== null &&
    (input.contourFollow === true ||
      (input.contourFollow !== false &&
        (state.activeMode === 'cruise' || state.activeMode === 'circuit')));
  state.contourFollowActive = contourFollowEnabled;
  if (contourFollowEnabled) {
    if (state.steps === 0) {
      state.contourTargetAltM = desiredAlt;
    } else if (desiredAlt >= state.contourTargetAltM) {
      // Rising terrain: raise target altitude immediately so cliff/mesa clearance never lags.
      state.contourTargetAltM = desiredAlt;
    } else {
      // Descending terrain: smooth exponential contour follow down to valley / sea-level floor.
      const contourAlpha = clamp(safeDt * (reduced ? 1.2 : 2.2), 0, 1);
      state.contourTargetAltM += (desiredAlt - state.contourTargetAltM) * contourAlpha;
    }
    desiredAlt = state.contourTargetAltM;
  } else {
    state.contourTargetAltM = desiredAlt;
  }

  // 4. O'Neill Cylinder Corridor Safety Guards (`ends === 'caps'`).
  state.cylinderCeilingGuardActive = false;
  state.cylinderCapGuardActive = false;
  state.landStripGuardActive = false;

  if (isCylinder) {
    const ceilingM = R * CYLINDER_MAX_ALTITUDE_FRAC;
    if (desiredAlt > ceilingM) {
      desiredAlt = ceilingM;
      state.contourTargetAltM = Math.min(state.contourTargetAltM, ceilingM);
      state.cylinderCeilingGuardActive = true;
    }

    // Softly bank away from hemispherical end caps before reaching ±0.42 * W.
    const absU = Math.abs(posU);
    const turnStartU = W * CYLINDER_CAP_TURN_START_FRAC;
    const limitU = W * CYLINDER_CAP_CORRIDOR_LIMIT_FRAC;
    if (absU > turnStartU) {
      const capUrgency = smoothstep(turnStartU, limitU, absU);
      const inwardYaw = posU > 0 ? -HALF_PI : HALF_PI;
      const dYawCap = wrapAngleDelta(inwardYaw - desiredYaw);
      desiredYaw += dYawCap * capUrgency;
      state.cylinderCapGuardActive = true;
    }

    // Optional Option B land-strip corridor guard (`bands >= 2`): steer gently back toward the
    // nearest land-strip center (phase 0.25) whenever approaching or entering a window strip.
    if (input.stayOnLandStrip && bandPairs > 0) {
      const f = posAbsS / C;
      const p = floorMod(f * bandPairs, 1);
      // Safe interior land band is p in [0.10, 0.40]. Window band is [0.50, 1.00).
      if (p < 0.1 || p > 0.4) {
        const steerSign = p >= 0.75 || p < 0.1 ? 1 : -1;
        // Blend strongly toward spinward (+0) or anti-spinward (pi) to re-enter the land strip.
        const returnYaw = steerSign > 0 ? 0 : Math.PI;
        const urgency = p >= 0.48 && p <= 0.98 ? 1 : 0.72;
        desiredYaw += wrapAngleDelta(returnYaw - desiredYaw) * urgency;
        state.landStripGuardActive = true;
      }
    }
  }

  state.targetAltitudeM = desiredAlt;

  // 5. Rate-limited heading, bank, climb, pitch, and throttle commands.
  const maxBankRad = reduced ? 0.28 : 0.56;
  const maxYawRate = reduced ? 0.45 : 0.95;
  const maxClimbMps = reduced ? 14 : 32;
  const maxPitchRad = reduced ? 0.22 : 0.42;

  const headingErr = wrapAngleDelta(desiredYaw - yaw);
  const rawYawRate = clamp(headingErr * 1.4, -maxYawRate, maxYawRate);
  // Smooth yaw-rate slewing for graceful banking turns.
  const slewAlpha = clamp(safeDt * (reduced ? 3.5 : 6.0), 0, 1);
  state.commandedYawRateRadS += (rawYawRate - state.commandedYawRateRadS) * slewAlpha;

  // Coordinated turn bank angle: atan2(v * omega_yaw, g0), clamped to comfort bank.
  const targetBank = clamp(
    Math.atan2(speed * state.commandedYawRateRadS, G0_MPS2),
    -maxBankRad,
    maxBankRad,
  );
  state.commandedBankRad += (targetBank - state.commandedBankRad) * slewAlpha;

  // Altitude & cliff-avoidance climb control.
  const altErr = desiredAlt - posH;
  const aheadMax = Math.max(h30, Math.max(h90, h220));
  state.cliffAvoidanceActive =
    aheadMax > h0 + 10 && aheadMax > posH - Math.max(20, Math.min(80, targetAgl));
  const effectiveMaxClimb = state.cliffAvoidanceActive
    ? Math.max(maxClimbMps, Math.min(speed * 1.6, reduced ? 28 : 85))
    : maxClimbMps;
  const climbGain = state.cliffAvoidanceActive ? 1.25 : 0.38;
  const slopeFeedforward = state.cliffAvoidanceActive
    ? Math.max(0, ((aheadMax - h0) * speed) / 140)
    : 0;
  const targetClimb = clamp(
    altErr * climbGain + slopeFeedforward,
    -maxClimbMps * 0.7,
    effectiveMaxClimb,
  );
  const climbAlpha = state.cliffAvoidanceActive ? clamp(safeDt * 14, 0, 1) : slewAlpha;
  state.commandedClimbMps += (targetClimb - state.commandedClimbMps) * climbAlpha;

  const targetPitch = clamp(Math.atan2(state.commandedClimbMps, speed), -maxPitchRad, maxPitchRad);
  state.commandedPitchRad += (targetPitch - state.commandedPitchRad) * slewAlpha;

  // Proportional throttle around nominal cruise speed + climb power compensation.
  const speedErr = targetSpeed - speed;
  const climbFeedforward = Math.max(0, state.commandedClimbMps) * 0.012;
  state.commandedThrottle01 = clamp(0.55 + speedErr * 0.015 + climbFeedforward, 0.1, 1.0);

  state.steps += 1;
  return state;
}
