// Glider Total-Energy Variometer, Final-Glide Computer & Cross-Country Session Tracker (#331, #2219).
// Pure deterministic IEEE-754 math (zero per-tick heap allocations in hot step functions).
// Pairs with Suit->Glider (#2467), thermals/, and O'Neill Cylinder low-g physics (#2505).
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import {
  CYLINDER_G0_MPS2,
  type CylinderPhysicsSpec,
  effectiveGravityAt,
} from '../cylinder-physics/physics.ts';
import {
  isSoaringPosOnOptionBWindow,
  isSoaringRingVacuum,
  wrapSoaringPosInto,
} from './option-b.ts';

function hypot2(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  if (!Number.isFinite(m)) return m;
  const sx = ax / m;
  const sy = ay / m;
  return m * Math.sqrt(sx * sx + sy * sy);
}

function wrapDeltaAngle(cur: number, prev: number): number {
  let d = cur - prev;
  if (Math.abs(d) <= Math.PI) return d;
  d = (d + Math.PI) % (2 * Math.PI);
  if (d < 0) d += 2 * Math.PI;
  return d - Math.PI;
}

/** Default sailplane nominal lift-to-drag ratio (matches `DEFAULT_THERMAL_TUNING.gliderNominalLD`). */
export const DEFAULT_GLIDER_NOMINAL_LD = 10;
/** Default sailplane cruise airspeed, m/s (matches `DEFAULT_THERMAL_TUNING.gliderCruiseSpeedMps`). */
export const DEFAULT_GLIDER_CRUISE_MPS = 16;
/** Maximum reported effective L/D near O'Neill Cylinder 0g axis (keeps reach finite & legible). */
export const MAX_EFFECTIVE_GLIDE_LD = 120;

const VARIO_SMOOTH_TAU_S = 0.6;
const VARIO_LIFT_THRESHOLD_MPS = 0.18;
const VARIO_SINK_THRESHOLD_MPS = -0.35;
const VARIO_MAX_SCALE_LIFT_MPS = 6.0;
const VARIO_MAX_SCALE_SINK_MPS = 5.0;
const VARIO_MIN_G_MPS2 = 0.5;
const MAX_STEP_JUMP_M = 2_000;

/** Vario acoustic state for HUD/audio consumers. */
export type VarioAudioMode = 'lift' | 'zero' | 'sink';

/** Thermal-core centering guidance cue. */
export type ThermalCenteringHint = 'turn-left' | 'turn-right' | 'centered' | 'search';

/** Audio synthesis parameters produced by `stepVariometer`. */
export interface VarioAudioCue {
  mode: VarioAudioMode;
  /** Target tone frequency in Hz (`0` in silent deadband). */
  pitchHz: number;
  /** Beep repetition rate in Hz (`0` for steady sink hum, silence, or `reducedMotion`). */
  cadenceHz: number;
  /** Pulse duty cycle in `[0, 1]`. */
  dutyCycle: number;
  /** True during the active beep phase (or continuous sink/reducedMotion tone). */
  beepOn: boolean;
}

/** Mutable per-glider variometer runtime state (reused in place with zero allocations). */
export interface VariometerState {
  initialized: boolean;
  prevAirspeedMps: number;
  prevYawRad: number;
  prevTeClimbMps: number;
  /** Smoothed Total-Energy climb/sink rate, m/s. */
  teClimbMps: number;
  /** Uncompensated vertical speed, m/s. */
  rawClimbMps: number;
  /** Smoothed yaw rate, rad/s (+left / -right). */
  yawRateRadS: number;
  /** Last turn direction that improved lift (`1` left, `-1` right). */
  lastGoodTurnDir: 1 | -1;
  /** Internal beep phase accumulator in `[0, 1)`. */
  beepPhase: number;
  /** Current thermal-core centering hint. */
  centeringHint: ThermalCenteringHint;
  /** Current acoustic cue (mutated in place). */
  readonly cue: VarioAudioCue;
}

/** Per-tick variometer input sample. */
export interface VariometerInput {
  readonly altitudeM: number;
  readonly velHMps: number;
  readonly airspeedMps: number;
  readonly yawRad: number;
  readonly reducedMotion?: boolean;
}

/** Input query for `computeGlideReach`. */
export interface GlideReachQuery {
  readonly from: Readonly<RingPos>;
  readonly target: Readonly<RingPos>;
  /** Nominal 1g glider L/D ratio (defaults to `10`). */
  readonly nominalLD?: number;
  /** Cruise airspeed, m/s (defaults to `16`). */
  readonly cruiseSpeedMps?: number;
  /** Headwind component along track in m/s (positive = headwind, negative = tailwind; default `0`). */
  readonly headwindMps?: number;
  /** Required arrival height margin above `target.h`, metres (defaults to `30`). */
  readonly safetyMarginM?: number;
}

/** Final-glide reach and arrival margin result. */
export interface GlideReachResult {
  /** Shortest wrap-safe horizontal distance along the ring/cylinder surface, metres. */
  readonly distanceM: number;
  /** Local effective gravity ratio relative to surface gravity (`< 1` high inside O'Neill cylinders). */
  readonly gravityRatio: number;
  /** Aerodynamic L/D boosted by low-g unloading (`nominalLD / gravityRatio`, capped at `120`). */
  readonly effectiveLD: number;
  /** Ground-relative L/D after accounting for headwind/tailwind. */
  readonly trackLD: number;
  /** Minimum starting altitude needed to reach `target.h + safetyMarginM`, metres. */
  readonly requiredAltitudeM: number;
  /** Final-glide altitude surplus (`from.h - requiredAltitudeM`), metres (`>= 0` reachable). */
  readonly altitudeMarginM: number;
  /** True when `altitudeMarginM >= 0`. */
  readonly reachable: boolean;
  /** Maximum horizontal distance reachable from current height above `target.h + safetyMarginM`, metres. */
  readonly maxReachM: number;
  /** Estimated arrival time at groundspeed along track, seconds. */
  readonly etaSeconds: number;
  /** True when the target landing coordinate sits over an O'Neill Option B recessed glass bay. */
  readonly targetOnOptionBWindow?: boolean;
}

/** Mutable cross-country unpowered flight session statistics. */
export interface CrossCountryState {
  activeFlight: boolean;
  hasLastPos: boolean;
  lastTs0: number;
  lastS: number;
  lastU: number;
  /** Distance covered during the current uninterrupted unpowered glide, metres. */
  currentFlightDistanceM: number;
  /** Longest uninterrupted unpowered flight distance recorded in this session, metres. */
  longestFlightDistanceM: number;
  /** Cumulative unpowered distance across all flights in this session, metres. */
  totalDistanceM: number;
  /** Cumulative unpowered flight time, seconds. */
  totalGlideTimeS: number;
  /** Peak altitude above datum reached during unpowered flight, metres. */
  maxAltitudeM: number;
  /** Peak AGL reached during unpowered flight, metres. */
  maxAglM: number;
  /** Peak smoothed TE climb rate recorded during unpowered flight, m/s. */
  peakClimbMps: number;
  /** Count of completed/started unpowered flights. */
  flightCount: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

/** Creates a fresh reusable `VariometerState`. */
export function createVariometerState(): VariometerState {
  return {
    initialized: false,
    prevAirspeedMps: 0,
    prevYawRad: 0,
    prevTeClimbMps: 0,
    teClimbMps: 0,
    rawClimbMps: 0,
    yawRateRadS: 0,
    lastGoodTurnDir: 1,
    beepPhase: 0,
    centeringHint: 'search',
    cue: {
      mode: 'zero',
      pitchHz: 0,
      cadenceHz: 0,
      dutyCycle: 0.5,
      beepOn: false,
    },
  };
}

/** Resets a `VariometerState` cleanly (e.g., on touchdown, teleport, or ring switch). */
export function resetVariometerState(state: VariometerState): void {
  state.initialized = false;
  state.prevAirspeedMps = 0;
  state.prevYawRad = 0;
  state.prevTeClimbMps = 0;
  state.teClimbMps = 0;
  state.rawClimbMps = 0;
  state.yawRateRadS = 0;
  state.lastGoodTurnDir = 1;
  state.beepPhase = 0;
  state.centeringHint = 'search';
  state.cue.mode = 'zero';
  state.cue.pitchHz = 0;
  state.cue.cadenceHz = 0;
  state.cue.dutyCycle = 0.5;
  state.cue.beepOn = false;
}

/**
 * Advances the Total-Energy Variometer in place (zero per-tick allocations):
 * - Compensates stick-thermal zoom climbs (`v_TE = v_h + (v_air * dv_air/dt) / g_eff`).
 * - Updates acoustic lift/sink cue (`pitchHz`, `cadenceHz`, `beepOn`, honoring `reducedMotion`).
 * - Emits a thermal-core centering hint (`turn-left`, `turn-right`, `centered`, `search`).
 */
export function stepVariometer(
  state: VariometerState,
  spec: (CylinderPhysicsSpec & Partial<Pick<RingSpec, 'atmosphere'>>) | null | undefined,
  input: Readonly<VariometerInput>,
  dtS: number,
): VariometerState {
  if (!state || !input || !Number.isFinite(dtS) || dtS <= 0) return state;

  const altM = safeFinite(input.altitudeM, 0);
  const velH = safeFinite(input.velHMps, 0);
  const airspeed = Math.max(0, safeFinite(input.airspeedMps, 0));
  const yaw = safeFinite(input.yawRad, 0);
  const reducedMotion = Boolean(input.reducedMotion);

  if (isSoaringRingVacuum(spec)) {
    state.initialized = true;
    state.prevAirspeedMps = airspeed;
    state.prevYawRad = yaw;
    state.prevTeClimbMps = 0;
    state.rawClimbMps = velH;
    state.teClimbMps = 0;
    state.yawRateRadS = 0;
    state.beepPhase = 0;
    state.centeringHint = 'search';
    state.cue.mode = 'zero';
    state.cue.pitchHz = 0;
    state.cue.cadenceHz = 0;
    state.cue.dutyCycle = 0.5;
    state.cue.beepOn = false;
    return state;
  }

  const localGMps2 = Math.max(VARIO_MIN_G_MPS2, effectiveGravityAt(spec, altM, 0));

  let dvAirDt = 0;
  let yawRate = 0;
  if (state.initialized) {
    const prevAir = safeFinite(state.prevAirspeedMps, airspeed);
    const prevYaw = safeFinite(state.prevYawRad, yaw);
    dvAirDt = clamp((airspeed - prevAir) / dtS, -30, 30);
    yawRate = clamp(wrapDeltaAngle(yaw, prevYaw) / dtS, -6, 6);
    state.prevAirspeedMps = prevAir;
  } else {
    state.initialized = true;
    state.prevAirspeedMps = airspeed;
    state.teClimbMps = velH;
    state.prevTeClimbMps = velH;
  }

  // Total-Energy climb rate: cancels pure airspeed-for-altitude zoom climbs.
  const avgAirspeed = 0.5 * (airspeed + state.prevAirspeedMps);
  const teInstant = velH + (avgAirspeed * dvAirDt) / localGMps2;

  const alpha = 1 - Math.exp(-dtS / VARIO_SMOOTH_TAU_S);
  const prevTe = safeFinite(state.teClimbMps, velH);
  const nextTe = prevTe + (teInstant - prevTe) * alpha;
  const dTeDt = (nextTe - prevTe) / dtS;
  const prevYawRate = safeFinite(state.yawRateRadS, 0);

  state.prevAirspeedMps = airspeed;
  state.prevYawRad = yaw;
  state.prevTeClimbMps = prevTe;
  state.rawClimbMps = velH;
  state.teClimbMps = nextTe;
  state.yawRateRadS = prevYawRate + (yawRate - prevYawRate) * alpha;

  // Thermal-core centering guidance.
  if (nextTe < VARIO_LIFT_THRESHOLD_MPS) {
    state.centeringHint = 'search';
  } else if (Math.abs(dTeDt) < 0.08 && nextTe >= 0.4) {
    state.centeringHint = 'centered';
  } else if (Math.abs(state.yawRateRadS) > 0.05) {
    const turningLeft = state.yawRateRadS > 0;
    const improving = dTeDt >= 0;
    const turnLeftBetter = turningLeft === improving;
    state.lastGoodTurnDir = turnLeftBetter ? 1 : -1;
    state.centeringHint = turnLeftBetter ? 'turn-left' : 'turn-right';
  } else if (dTeDt >= -0.02) {
    state.centeringHint = 'centered';
  } else {
    state.centeringHint = state.lastGoodTurnDir > 0 ? 'turn-left' : 'turn-right';
  }

  // Acoustic vario cue.
  const cue = state.cue;
  if (nextTe >= VARIO_LIFT_THRESHOLD_MPS) {
    const t = clamp(nextTe / VARIO_MAX_SCALE_LIFT_MPS, 0, 1);
    cue.mode = 'lift';
    cue.pitchHz = 520 + t * 760;
    cue.dutyCycle = 0.5;
    if (reducedMotion) {
      cue.cadenceHz = 0;
      cue.beepOn = true;
    } else {
      const cadence = 1.4 + t * 3.8;
      cue.cadenceHz = cadence;
      const curPhase = safeFinite(state.beepPhase, 0);
      state.beepPhase = (curPhase + cadence * dtS) % 1;
      cue.beepOn = state.beepPhase < cue.dutyCycle;
    }
  } else if (nextTe <= VARIO_SINK_THRESHOLD_MPS) {
    const t = clamp(
      (-nextTe - Math.abs(VARIO_SINK_THRESHOLD_MPS)) / VARIO_MAX_SCALE_SINK_MPS,
      0,
      1,
    );
    cue.mode = 'sink';
    cue.pitchHz = 360 - t * 160;
    cue.cadenceHz = 0;
    cue.dutyCycle = 1;
    cue.beepOn = true;
    state.beepPhase = 0;
  } else {
    cue.mode = 'zero';
    cue.pitchHz = 0;
    cue.cadenceHz = 0;
    cue.dutyCycle = 0.5;
    cue.beepOn = false;
    state.beepPhase = 0;
  }

  return state;
}

const reachFromScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const reachTargetScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/**
 * Computes final-glide arrival margin, effective L/D ratio (including O'Neill Cylinder low-g
 * glide-ratio boost), maximum horizontal reach, and ETA across wrap-safe ring coordinates.
 */
export function computeGlideReach(
  spec:
    | (Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'gravityG'> &
        Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'atmosphere'>>)
    | null
    | undefined,
  query: Readonly<GlideReachQuery>,
): GlideReachResult {
  const C =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 1;
  let ds = query?.from && query?.target ? deltaPosS(query.from, query.target, C) : 0;
  if (!Number.isFinite(ds)) {
    wrapSoaringPosInto(query?.from, C, reachFromScratch);
    wrapSoaringPosInto(query?.target, C, reachTargetScratch);
    const wrappedDs = deltaPosS(reachFromScratch, reachTargetScratch, C);
    ds = Number.isFinite(wrappedDs) ? wrappedDs : 0;
  }
  const du = safeFinite(query?.target?.u ?? 0, 0) - safeFinite(query?.from?.u ?? 0, 0);
  const distanceM = hypot2(ds, du);

  const nominalLD = Math.max(
    1,
    safeFinite(query?.nominalLD ?? DEFAULT_GLIDER_NOMINAL_LD, DEFAULT_GLIDER_NOMINAL_LD),
  );
  const cruiseMps = Math.max(
    2,
    safeFinite(query?.cruiseSpeedMps ?? DEFAULT_GLIDER_CRUISE_MPS, DEFAULT_GLIDER_CRUISE_MPS),
  );
  const headwindMps = safeFinite(query?.headwindMps ?? 0, 0);
  const safetyMarginM = Math.max(0, safeFinite(query?.safetyMarginM ?? 30, 30));

  const groundSpeedMps = Math.max(2, cruiseMps - headwindMps);
  const gSurface = Math.max(0.1 * CYLINDER_G0_MPS2, effectiveGravityAt(spec, 0));
  const fromH = safeFinite(query?.from?.h ?? 0, 0);
  const targetH = safeFinite(query?.target?.h ?? 0, 0);

  let gravityRatio = 1;
  if (spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    // The polar uses apparent weight at the planned ground velocity, not the
    // stationary observer's weight. Spinward flight can exceed one rim g.
    const vs = distanceM > 0 ? groundSpeedMps * (ds / distanceM) : 0;
    gravityRatio = effectiveGravityAt(spec, fromH, vs) / gSurface;
  }

  const targetOnOptionBWindow = isSoaringPosOnOptionBWindow(spec, query?.target);

  if (isSoaringRingVacuum(spec)) {
    const requiredAltitudeM = distanceM > 0 ? Number.POSITIVE_INFINITY : targetH + safetyMarginM;
    const altitudeMarginM = fromH - requiredAltitudeM;
    return {
      distanceM,
      gravityRatio,
      effectiveLD: 0,
      trackLD: 0,
      requiredAltitudeM,
      altitudeMarginM,
      reachable: distanceM === 0 && altitudeMarginM >= 0,
      maxReachM: 0,
      etaSeconds: distanceM > 0 ? Number.POSITIVE_INFINITY : 0,
      targetOnOptionBWindow,
    };
  }

  const effectiveLD =
    gravityRatio > 0
      ? Math.min(MAX_EFFECTIVE_GLIDE_LD, nominalLD / gravityRatio)
      : MAX_EFFECTIVE_GLIDE_LD;
  const trackLD = Math.min(MAX_EFFECTIVE_GLIDE_LD, effectiveLD * (groundSpeedMps / cruiseMps));

  const requiredAltitudeM = targetH + safetyMarginM + distanceM / Math.max(0.1, trackLD);
  const altitudeMarginM = fromH - requiredAltitudeM;
  const availableDropM = Math.max(0, fromH - (targetH + safetyMarginM));
  const maxReachM = availableDropM * trackLD;
  const etaSeconds = distanceM / groundSpeedMps;

  return {
    distanceM,
    gravityRatio,
    effectiveLD,
    trackLD,
    requiredAltitudeM,
    altitudeMarginM,
    reachable: altitudeMarginM >= 0,
    maxReachM,
    etaSeconds,
    targetOnOptionBWindow,
  };
}

/** Creates a fresh cross-country unpowered flight session tracker. */
export function createCrossCountryState(): CrossCountryState {
  return {
    activeFlight: false,
    hasLastPos: false,
    lastTs0: 0,
    lastS: 0,
    lastU: 0,
    currentFlightDistanceM: 0,
    longestFlightDistanceM: 0,
    totalDistanceM: 0,
    totalGlideTimeS: 0,
    maxAltitudeM: Number.NEGATIVE_INFINITY,
    maxAglM: 0,
    peakClimbMps: 0,
    flightCount: 0,
  };
}

const prevPosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const curPosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/**
 * Updates unpowered cross-country distance & altitude session stats in place (wrap-safe via
 * `deltaPosS`, overflow-safe for huge `ts0`, teleport-guarded against jumps > 2 km per tick).
 */
export function stepCrossCountrySession(
  state: CrossCountryState,
  pos: Readonly<RingPos>,
  circumferenceM: number,
  gliderActive: boolean,
  altAglM: number,
  teClimbMps: number,
  dtS: number,
): CrossCountryState {
  if (!state) return state;
  if (!gliderActive) {
    state.activeFlight = false;
    state.hasLastPos = false;
    state.currentFlightDistanceM = 0;
    return state;
  }

  const validC = Number.isFinite(circumferenceM) && circumferenceM > 0;
  if (validC) {
    wrapSoaringPosInto(pos, circumferenceM, curPosScratch);
  } else {
    curPosScratch.ts0 = safeFinite(pos?.ts0 ?? 0, 0);
    curPosScratch.s = safeFinite(pos?.s ?? 0, 0);
    curPosScratch.u = safeFinite(pos?.u ?? 0, 0);
    curPosScratch.h = safeFinite(pos?.h ?? 0, 0);
  }
  const ts0 = curPosScratch.ts0;
  const s = curPosScratch.s;
  const u = curPosScratch.u;
  const h = curPosScratch.h;

  if (!Number.isFinite(state.currentFlightDistanceM)) state.currentFlightDistanceM = 0;
  if (!Number.isFinite(state.longestFlightDistanceM)) state.longestFlightDistanceM = 0;
  if (!Number.isFinite(state.totalDistanceM)) state.totalDistanceM = 0;
  if (!Number.isFinite(state.totalGlideTimeS)) state.totalGlideTimeS = 0;
  if (!Number.isFinite(state.maxAglM)) state.maxAglM = 0;
  if (!Number.isFinite(state.peakClimbMps)) state.peakClimbMps = 0;

  if (!state.activeFlight) {
    state.activeFlight = true;
    state.flightCount += 1;
    state.currentFlightDistanceM = 0;
    state.hasLastPos = true;
    state.lastTs0 = ts0;
    state.lastS = s;
    state.lastU = u;
  } else if (state.hasLastPos && validC) {
    prevPosScratch.ts0 = safeFinite(state.lastTs0, ts0);
    prevPosScratch.s = safeFinite(state.lastS, s);
    prevPosScratch.u = safeFinite(state.lastU, u);
    prevPosScratch.h = h;
    const ds = deltaPosS(prevPosScratch, curPosScratch, circumferenceM);
    const du = u - prevPosScratch.u;
    const stepDist = hypot2(ds, du);
    if (Number.isFinite(stepDist) && stepDist <= MAX_STEP_JUMP_M) {
      state.currentFlightDistanceM += stepDist;
      state.totalDistanceM += stepDist;
      if (state.currentFlightDistanceM > state.longestFlightDistanceM) {
        state.longestFlightDistanceM = state.currentFlightDistanceM;
      }
    }
    state.lastTs0 = ts0;
    state.lastS = s;
    state.lastU = u;
  }

  if (Number.isFinite(dtS) && dtS > 0) state.totalGlideTimeS += dtS;
  if (h > state.maxAltitudeM) state.maxAltitudeM = h;
  const safeAgl = Math.max(0, safeFinite(altAglM, 0));
  if (safeAgl > state.maxAglM) state.maxAglM = safeAgl;
  const safeClimb = safeFinite(teClimbMps, 0);
  if (safeClimb > state.peakClimbMps) state.peakClimbMps = safeClimb;

  return state;
}
