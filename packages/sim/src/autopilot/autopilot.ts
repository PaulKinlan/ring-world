// Deterministic Terrain-Following Cruise, Waypoint Intercept, Orbit Loiter &
// O'Neill Interior Corridor Autopilot (`packages/sim/src/autopilot/`, #331, #2219).
// Pure @arcward/detmath + @arcward/core IEEE-754 arithmetic, zero per-step heap allocations,
// exact wrap-safe `deltaPosS`, and strict O'Neill cylinder corridor & land-strip guards.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  AUTOPILOT_MAX_BATCH,
  AUTOPILOT_SLOT_STRIDE_F64,
  getAutopilotWasmRuntime,
} from './wasm/runtime.ts';

function clamp(v: number, lo: number, hi: number): number {
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-9, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Overflow-safe deterministic IEEE-754 hypot2 matching `autopilot-kernel.wat` bit-for-bit. */
export function detHypot2(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry);
}

/** Deterministic IEEE-754 atan2 via octant symmetry + pi/6 split + degree-25 Taylor (<= 2 ULP vs libm, 0 ULP vs WAT). */
export function detAtan2(y: number, x: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax === 0 && ay === 0) return y;
  const swap = ay > ax;
  const t = swap ? ax / ay : ay / ax;
  let u: number;
  let off: number;
  if (t > 0.2679491924311227) {
    u = (t * 1.7320508075688772 - 1) / (t + 1.7320508075688772);
    off = 0.5235987755982989;
  } else {
    u = t;
    off = 0;
  }
  const u2 = u * u;
  let p = 0.04;
  p = -0.043478260869565216 + u2 * p;
  p = 0.047619047619047616 + u2 * p;
  p = -0.05263157894736842 + u2 * p;
  p = 0.058823529411764705 + u2 * p;
  p = -0.06666666666666667 + u2 * p;
  p = 0.07692307692307693 + u2 * p;
  p = -0.09090909090909091 + u2 * p;
  p = 0.1111111111111111 + u2 * p;
  p = -0.14285714285714285 + u2 * p;
  p = 0.2 + u2 * p;
  p = -0.3333333333333333 + u2 * p;
  let ang = off + (u + u * (u2 * p));
  if (swap) ang = HALF_PI - ang;
  if (x < 0) ang = Math.PI - ang;
  return y < 0 ? -ang : ang;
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

function wrapAngleDelta(deltaRad: number): number {
  return floorMod(deltaRad + Math.PI, TWO_PI) - Math.PI;
}

/**
 * Normalizes O'Neill Option B cylinder band pairs so even (`bands: 6`), odd (`bands: 3`),
 * and defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` (omitted/non-finite
 * `bands`) resolve identically to `3` pairs (`3L+3W`), capped at 12. Returns `0` on open
 * Ringworlds and explicit Option A (`bands < 2`) cylinders.
 */
export function resolveAutopilotBandPairs(
  spec: Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return spec.generator === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 * Pre-wraps `pos.ts0` modulo `circumferenceM / TILE_BASE_M` so large tile indices never lose
 * sub-metre precision or overflow `f64`.
 */
export function wrapAutopilotAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const tilesPerRing = circumferenceM * INV_TILE_BASE;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : pos.ts0;
  const wrappedS = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.5 - margin`
 * or `p < margin` retaining-wall seam margin). Strictly `false` on open rings and Option A cylinders.
 */
export function isAutopilotPosOnOptionBWindow(
  spec: FlightAutopilotSpec | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = AUTOPILOT_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!spec || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const pairs = resolveAutopilotBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : AUTOPILOT_OPTION_B_WINDOW_MARGIN;
  const wrappedAbsS = wrapAutopilotAbsS(pos, C);
  const p = floorMod((wrappedAbsS / C) * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}

const posScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wp0Scratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wp1Scratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function wrapPosIntoScratch(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    out.ts0 = 0;
    out.s = 0;
    out.u = pos && Number.isFinite(pos.u) ? pos.u : 0;
    out.h = pos && Number.isFinite(pos.h) ? pos.h : 0;
    return out;
  }
  const tilesPerRing = circumferenceM * INV_TILE_BASE;
  if (
    pos.ts0 >= 0 &&
    pos.ts0 < tilesPerRing &&
    Number.isInteger(pos.ts0) &&
    pos.s >= 0 &&
    pos.s < TILE_BASE_M
  ) {
    out.ts0 = pos.ts0;
    out.s = pos.s;
    out.u = Number.isFinite(pos.u) ? pos.u : 0;
    out.h = Number.isFinite(pos.h) ? pos.h : 0;
    return out;
  }
  const wrappedAbsS = wrapAutopilotAbsS(pos, circumferenceM);
  const ts0 = Math.floor(wrappedAbsS * INV_TILE_BASE);
  out.ts0 = ts0;
  out.s = wrappedAbsS - ts0 * TILE_BASE_M;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
  return out;
}

function resolveCruisePreset(preset: CruiseAltitudePreset | undefined): CruiseAltitudePreset {
  return typeof preset === 'string' && Object.hasOwn(CRUISE_AGL_PRESETS_M, preset)
    ? preset
    : 'scenic';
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
  try {
    const h = sampler(ts0, s, clampedU);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

/**
 * Pure-TS deterministic fallback for `stepFlightAutopilot` (0-ULP bit-identical to `autopilot-kernel.wat`).
 */
function stepFlightAutopilotTs(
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
  const preset = resolveCruisePreset(input.altitudePreset);
  let targetAgl =
    typeof input.targetAglM === 'number' && Number.isFinite(input.targetAglM)
      ? Math.max(10, input.targetAglM)
      : CRUISE_AGL_PRESETS_M[preset];
  let targetSpeed =
    typeof input.targetSpeedMps === 'number' && Number.isFinite(input.targetSpeedMps)
      ? Math.max(8, input.targetSpeedMps)
      : CRUISE_SPEED_PRESETS_MPS[preset];

  const normPos = wrapPosIntoScratch(input.pos, C, posScratch);
  const posAbsS = wrapAutopilotAbsS(normPos, C);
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
    let wp = waypoints[state.waypointIndex] as FlightAutopilotWaypoint | undefined;
    if (wp?.pos) {
      let normWp = wrapPosIntoScratch(wp.pos, C, wp0Scratch);
      let ds = deltaPosS(normPos, normWp, C);
      let du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
      let dist = detHypot2(ds, du);
      const arrivalR =
        typeof wp.arrivalRadiusM === 'number' && Number.isFinite(wp.arrivalRadiusM)
          ? Math.max(25, wp.arrivalRadiusM)
          : clamp(speed * 2.2, 90, 260);

      if (!state.circuitCompleted && dist <= arrivalR) {
        if (state.waypointIndex + 1 < count) {
          state.waypointIndex += 1;
          wp = waypoints[state.waypointIndex] as FlightAutopilotWaypoint | undefined;
          if (wp?.pos) {
            normWp = wrapPosIntoScratch(wp.pos, C, wp1Scratch);
            ds = deltaPosS(normPos, normWp, C);
            du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
            dist = detHypot2(ds, du);
          }
        } else if (loopCircuit) {
          state.waypointIndex = 0;
          state.completedLaps += 1;
          wp = waypoints[0] as FlightAutopilotWaypoint | undefined;
          if (wp?.pos) {
            normWp = wrapPosIntoScratch(wp.pos, C, wp1Scratch);
            ds = deltaPosS(normPos, normWp, C);
            du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
            dist = detHypot2(ds, du);
          }
        } else {
          state.circuitCompleted = true;
          state.arrivedAtWaypoint = true;
        }
      }

      if (wp?.pos) {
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
            ? Math.min(clamp(arrivalR * 1.1, 140, 320), Math.min(C * 0.12, halfW * 0.35))
            : clamp(arrivalR * 1.1, 140, 320);
          const radialAngle = dist > 1e-3 ? detAtan2(-du, -ds) : 0;
          const tangentYaw = radialAngle + HALF_PI;
          const radialError = dist - orbitR;
          const convergeAngle = detAtan2(radialError, Math.max(40, orbitR * 0.65));
          desiredYaw = tangentYaw + convergeAngle;
        } else if (dist > 1) {
          desiredYaw = detAtan2(du, ds);
        }
      }
    }
  }

  const target = input.target ?? null;
  if (target?.pos && (state.activeMode === 'intercept' || state.activeMode === 'orbit')) {
    const normTarget = wrapPosIntoScratch(target.pos, C, wp0Scratch);
    const ds = deltaPosS(normPos, normTarget, C);
    const du = (Number.isFinite(target.pos.u) ? target.pos.u : 0) - posU;
    const dist = detHypot2(ds, du);
    state.distanceToTargetM = dist;

    const rawOrbitR =
      typeof target.orbitRadiusM === 'number' && Number.isFinite(target.orbitRadiusM)
        ? Math.max(60, target.orbitRadiusM)
        : 320;
    const orbitR = isCylinder ? Math.min(rawOrbitR, Math.min(C * 0.12, halfW * 0.35)) : rawOrbitR;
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
        desiredYaw = detAtan2(du, ds);
      }
    } else {
      // Vector-field circular orbit loiter around target center.
      const dir = target.orbitDirection === -1 ? -1 : 1;
      // Vector from target center to craft: (-ds, -du).
      const radialAngle = dist > 1e-3 ? detAtan2(-du, -ds) : 0;
      const tangentYaw = radialAngle + dir * HALF_PI;
      // Positive radialError (outside circle) turns inward (-dir); negative turns outward (+dir).
      const radialError = dist - orbitR;
      const convergeAngle = detAtan2(radialError, Math.max(40, orbitR * 0.65));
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
    detAtan2(speed * state.commandedYawRateRadS, G0_MPS2),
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

  const targetPitch = clamp(detAtan2(state.commandedClimbMps, speed), -maxPitchRad, maxPitchRad);
  state.commandedPitchRad += (targetPitch - state.commandedPitchRad) * slewAlpha;

  // Proportional throttle around nominal cruise speed + climb power compensation.
  const speedErr = targetSpeed - speed;
  const climbFeedforward = Math.max(0, state.commandedClimbMps) * 0.012;
  state.commandedThrottle01 = clamp(0.55 + speedErr * 0.015 + climbFeedforward, 0.1, 1.0);

  state.steps += 1;
  return state;
}

const MODE_LIST: readonly FlightAutopilotMode[] = ['cruise', 'intercept', 'orbit', 'circuit'];

function modeToCode(mode: FlightAutopilotMode): number {
  if (mode === 'intercept') return 1;
  if (mode === 'orbit') return 2;
  if (mode === 'circuit') return 3;
  return 0;
}

function packAutopilotSlot(
  f64: Float64Array,
  base: number,
  state: FlightAutopilotState,
  input: FlightAutopilotInput,
  dtS: number,
): void {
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
  const preset = resolveCruisePreset(input.altitudePreset);
  const targetAgl =
    typeof input.targetAglM === 'number' && Number.isFinite(input.targetAglM)
      ? Math.max(10, input.targetAglM)
      : CRUISE_AGL_PRESETS_M[preset];
  const targetSpeed =
    typeof input.targetSpeedMps === 'number' && Number.isFinite(input.targetSpeedMps)
      ? Math.max(8, input.targetSpeedMps)
      : CRUISE_SPEED_PRESETS_MPS[preset];
  const desiredHeading =
    typeof input.desiredHeadingRad === 'number' && Number.isFinite(input.desiredHeadingRad)
      ? input.desiredHeadingRad
      : yaw;

  const normPos = wrapPosIntoScratch(input.pos, C, posScratch);
  const posU = Number.isFinite(input.pos.u) ? input.pos.u : 0;
  const posH = Number.isFinite(input.pos.h) ? input.pos.h : targetAgl;
  const sampler = input.sampleHeightM ?? null;

  let h0 = 0;
  let h30 = 0;
  let h90 = 0;
  let h220 = 0;
  if (sampler !== null) {
    const posAbsS = wrapAutopilotAbsS(normPos, C);
    const fwdS = Math.cos(yaw);
    const fwdU = Math.sin(yaw);
    h0 = sampleHeightAtAbs(sampler, posAbsS, posU, C, halfW);
    h30 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 30, posU + fwdU * 30, C, halfW);
    h90 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 90, posU + fwdU * 90, C, halfW);
    h220 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 220, posU + fwdU * 220, C, halfW);
  }

  let flagsIn = 0;
  if (isCylinder) flagsIn |= 1;
  if (reduced) flagsIn |= 2;
  if (input.stayOnLandStrip) flagsIn |= 4;
  if (sampler !== null) flagsIn |= 8;
  if (input.contourFollow === true) flagsIn |= 16;
  if (input.contourFollow === false) flagsIn |= 32;
  const loopCircuit = input.loop !== false;
  if (loopCircuit) flagsIn |= 64;

  const reqMode = modeToCode(input.mode);
  const waypoints = input.waypoints ?? null;
  const target = input.target ?? null;

  let wpCount = 0;
  let wp0Ts0 = 0;
  let wp0S = 0;
  let wp0U = 0;
  let wp0H = 0;
  let wp0ArrivalR = 0;
  let wp0OrbitR = 320;
  let wp0TargetAgl = 0;
  let wp0TargetSpeed = 0;
  let wp1Ts0 = 0;
  let wp1S = 0;
  let wp1U = 0;
  let wp1H = 0;
  let wp1TargetAgl = 0;
  let wp1TargetSpeed = 0;

  if (reqMode === 3 && waypoints && waypoints.length > 0) {
    wpCount = waypoints.length;
    const idx = state.waypointIndex < 0 || state.waypointIndex >= wpCount ? 0 : state.waypointIndex;
    const wp0 = waypoints[idx] as FlightAutopilotWaypoint | undefined;
    if (wp0?.pos) {
      flagsIn |= 256;
      const normWp0 = wrapPosIntoScratch(wp0.pos, C, wp0Scratch);
      wp0Ts0 = normWp0.ts0;
      wp0S = normWp0.s;
      wp0U = Number.isFinite(wp0.pos.u) ? wp0.pos.u : 0;
      if (Number.isFinite(wp0.pos.h) && wp0.pos.h > 0) {
        wp0H = wp0.pos.h;
        flagsIn |= 1024;
      }
      wp0ArrivalR =
        typeof wp0.arrivalRadiusM === 'number' && Number.isFinite(wp0.arrivalRadiusM)
          ? Math.max(25, wp0.arrivalRadiusM)
          : clamp(speed * 2.2, 90, 260);
      if (typeof wp0.targetAglM === 'number' && Number.isFinite(wp0.targetAglM)) {
        wp0TargetAgl = wp0.targetAglM;
        flagsIn |= 8192;
      }
      if (typeof wp0.targetSpeedMps === 'number' && Number.isFinite(wp0.targetSpeedMps)) {
        wp0TargetSpeed = wp0.targetSpeedMps;
        flagsIn |= 16384;
      }
      const nextIdx = idx + 1 < wpCount ? idx + 1 : loopCircuit ? 0 : -1;
      if (nextIdx >= 0) {
        const wp1 = waypoints[nextIdx] as FlightAutopilotWaypoint | undefined;
        if (wp1?.pos) {
          flagsIn |= 131072;
          const normWp1 = wrapPosIntoScratch(wp1.pos, C, wp1Scratch);
          wp1Ts0 = normWp1.ts0;
          wp1S = normWp1.s;
          wp1U = Number.isFinite(wp1.pos.u) ? wp1.pos.u : 0;
          if (Number.isFinite(wp1.pos.h) && wp1.pos.h > 0) {
            wp1H = wp1.pos.h;
            flagsIn |= 2048;
          }
          if (typeof wp1.targetAglM === 'number' && Number.isFinite(wp1.targetAglM)) {
            wp1TargetAgl = wp1.targetAglM;
            flagsIn |= 32768;
          }
          if (typeof wp1.targetSpeedMps === 'number' && Number.isFinite(wp1.targetSpeedMps)) {
            wp1TargetSpeed = wp1.targetSpeedMps;
            flagsIn |= 65536;
          }
        }
      }
    }
  } else if (target?.pos && reqMode !== 0 && reqMode !== 3) {
    flagsIn |= 128;
    if (target.orbitDirection === -1) flagsIn |= 512;
    const normTarget = wrapPosIntoScratch(target.pos, C, wp0Scratch);
    wp0Ts0 = normTarget.ts0;
    wp0S = normTarget.s;
    wp0U = Number.isFinite(target.pos.u) ? target.pos.u : 0;
    if (Number.isFinite(target.pos.h)) {
      wp0H = target.pos.h;
      flagsIn |= 4096;
    }
    const rawOrbitR =
      typeof target.orbitRadiusM === 'number' && Number.isFinite(target.orbitRadiusM)
        ? Math.max(60, target.orbitRadiusM)
        : 320;
    const cylOrbitR = isCylinder
      ? Math.min(rawOrbitR, Math.min(C * 0.12, halfW * 0.35))
      : rawOrbitR;
    wp0OrbitR = rawOrbitR;
    wp0ArrivalR =
      typeof target.arrivalRadiusM === 'number' && Number.isFinite(target.arrivalRadiusM)
        ? Math.max(40, target.arrivalRadiusM)
        : Math.max(120, cylOrbitR * 1.15);
  }

  let stateFlags = 0;
  if (state.contourFollowActive) stateFlags |= 1;
  if (state.circuitCompleted) stateFlags |= 2;
  if (state.cylinderCapGuardActive) stateFlags |= 4;
  if (state.cylinderCeilingGuardActive) stateFlags |= 8;
  if (state.landStripGuardActive) stateFlags |= 16;
  if (state.cliffAvoidanceActive) stateFlags |= 32;
  if (state.arrivedAtWaypoint) stateFlags |= 64;

  f64[base + 0] = safeDt;
  f64[base + 1] = C;
  f64[base + 2] = R;
  f64[base + 3] = W;
  f64[base + 4] = normPos.ts0;
  f64[base + 5] = normPos.s;
  f64[base + 6] = posU;
  f64[base + 7] = posH;
  f64[base + 8] = yaw;
  f64[base + 9] = speed;
  f64[base + 10] = targetAgl;
  f64[base + 11] = targetSpeed;
  f64[base + 12] = desiredHeading;
  f64[base + 13] = h0;
  f64[base + 14] = h30;
  f64[base + 15] = h90;
  f64[base + 16] = h220;
  f64[base + 17] = flagsIn;
  f64[base + 18] = bandPairs;
  f64[base + 19] = reqMode;
  f64[base + 20] = wpCount;
  f64[base + 21] = wp0Ts0;
  f64[base + 22] = wp0S;
  f64[base + 23] = wp0U;
  f64[base + 24] = wp0H;
  f64[base + 25] = wp0ArrivalR;
  f64[base + 26] = wp0OrbitR;
  f64[base + 27] = wp0TargetAgl;
  f64[base + 28] = wp0TargetSpeed;
  f64[base + 29] = wp1Ts0;
  f64[base + 30] = wp1S;
  f64[base + 31] = wp1U;
  f64[base + 32] = wp1H;
  f64[base + 33] = wp1TargetAgl;
  f64[base + 34] = wp1TargetSpeed;
  f64[base + 35] = modeToCode(state.activeMode);
  f64[base + 36] = state.commandedYawRateRadS;
  f64[base + 37] = state.commandedBankRad;
  f64[base + 38] = state.commandedPitchRad;
  f64[base + 39] = state.commandedClimbMps;
  f64[base + 40] = state.commandedThrottle01;
  f64[base + 41] = state.targetAltitudeM;
  f64[base + 42] = state.contourTargetAltM;
  f64[base + 43] = state.lookaheadMaxGroundM;
  f64[base + 44] = state.distanceToTargetM;
  f64[base + 45] = state.waypointIndex;
  f64[base + 46] = state.completedLaps;
  f64[base + 47] = stateFlags;
  f64[base + 48] = state.steps;
}

function unpackAutopilotSlot(f64: Float64Array, base: number, state: FlightAutopilotState): void {
  const modeIdx = (f64[base + 35] ?? 0) | 0;
  state.activeMode = MODE_LIST[modeIdx] ?? 'cruise';
  state.commandedYawRateRadS = f64[base + 36] ?? 0;
  state.commandedBankRad = f64[base + 37] ?? 0;
  state.commandedPitchRad = f64[base + 38] ?? 0;
  state.commandedClimbMps = f64[base + 39] ?? 0;
  state.commandedThrottle01 = f64[base + 40] ?? 0.5;
  state.targetAltitudeM = f64[base + 41] ?? 0;
  state.contourTargetAltM = f64[base + 42] ?? 0;
  state.lookaheadMaxGroundM = f64[base + 43] ?? 0;
  state.distanceToTargetM = f64[base + 44] ?? 0;
  state.waypointIndex = (f64[base + 45] ?? 0) | 0;
  state.completedLaps = f64[base + 46] ?? 0;
  const stateFlags = (f64[base + 47] ?? 0) | 0;
  state.contourFollowActive = (stateFlags & 1) !== 0;
  state.circuitCompleted = (stateFlags & 2) !== 0;
  state.cylinderCapGuardActive = (stateFlags & 4) !== 0;
  state.cylinderCeilingGuardActive = (stateFlags & 8) !== 0;
  state.landStripGuardActive = (stateFlags & 16) !== 0;
  state.cliffAvoidanceActive = (stateFlags & 32) !== 0;
  state.arrivedAtWaypoint = (stateFlags & 64) !== 0;
  state.steps = f64[base + 48] ?? 0;
}

/**
 * Steps the deterministic terrain-following, waypoint intercept/orbit, and O'Neill cylinder
 * corridor autopilot in place with zero heap allocations. Uses the zero-import WAT/WASM
 * kernel when available and falls back transparently to bit-identical pure TS otherwise.
 */
export function stepFlightAutopilot(
  state: FlightAutopilotState,
  input: FlightAutopilotInput,
  dtS: number,
): FlightAutopilotState {
  if (!state || !input?.spec || !input.pos) return state;
  const rt = getAutopilotWasmRuntime();
  if (rt !== null) {
    packAutopilotSlot(rt.f64, 0, state, input, dtS);
    rt.exports.stepSlot(0);
    unpackAutopilotSlot(rt.f64, 0, state);
    return state;
  }
  return stepFlightAutopilotTs(state, input, dtS);
}

const batchValidIndices = new Int32Array(AUTOPILOT_MAX_BATCH);

/**
 * Steps a batch of autopilot states in place, chunking across up to `144` slots per WASM
 * `stepBatch` invocation (falling back transparently to bit-identical pure TS when unavailable).
 */
export function stepFlightAutopilotBatch(
  states: readonly FlightAutopilotState[],
  inputs: readonly FlightAutopilotInput[],
  dtS: number,
): void {
  if (!Array.isArray(states) || !Array.isArray(inputs)) return;
  const count = Math.min(states.length, inputs.length);
  if (count <= 0) return;
  const rt = getAutopilotWasmRuntime();
  if (rt === null) {
    for (let i = 0; i < count; i++) {
      const st = states[i];
      const inp = inputs[i];
      if (!st || !inp?.spec || !inp.pos) continue;
      stepFlightAutopilotTs(st, inp, dtS);
    }
    return;
  }
  const f64 = rt.f64;
  let packed = 0;
  for (let i = 0; i < count; i++) {
    const st = states[i];
    const inp = inputs[i];
    if (!st || !inp?.spec || !inp.pos) continue;
    packAutopilotSlot(f64, packed * AUTOPILOT_SLOT_STRIDE_F64, st, inp, dtS);
    batchValidIndices[packed] = i;
    packed++;
    if (packed === AUTOPILOT_MAX_BATCH) {
      rt.exports.stepBatch(packed);
      for (let j = 0; j < packed; j++) {
        unpackAutopilotSlot(
          f64,
          j * AUTOPILOT_SLOT_STRIDE_F64,
          states[batchValidIndices[j] as number] as FlightAutopilotState,
        );
      }
      packed = 0;
    }
  }
  if (packed > 0) {
    rt.exports.stepBatch(packed);
    for (let j = 0; j < packed; j++) {
      unpackAutopilotSlot(
        f64,
        j * AUTOPILOT_SLOT_STRIDE_F64,
        states[batchValidIndices[j] as number] as FlightAutopilotState,
      );
    }
  }
}
