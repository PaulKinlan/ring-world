// Types and physical defaults for hull-walk movement, magnetic boot limits, free-drift trajectory,
// and automatic tether return (docs/tasks/sim-hull-walk.md, docs/design/60-the-hull-walk.md).
import type { RingPos } from '@arcward/core';
import type { HullFeatureKind, HullHatch, HullMaterial } from './hull-surface-mirror.ts';

/** Execution order for `hullWalkSystem` (runs cleanly after `fly`, `player`, `craft`, `system-space`). */
export const HULL_WALK_SYSTEM_ORDER = 245;

/** Camera eye distance outward (`-h`) from magnetic boots standing on the underside hull, metres. */
export const HULL_EYE_HEIGHT_M = 1.65;

/** Active lifecycle phase of the hull-walk controller. */
export type HullWalkPhase = 'inside' | 'walking' | 'drifting' | 'tether-returning';

/** Cause of magnetic boot release on the underside hull. */
export type HullReleaseReason = 'jump' | 'speed' | 'gap' | 'overload' | 'manual';

/** Ring-relative linear velocity `(vS, vU, vH)` at the body's current radius `r = R - h`, m/s. */
export interface HullVelocity {
  vS: number;
  vU: number;
  vH: number;
}

/** Magnetic boot locomotion & clamping thresholds on the outer hull. */
export interface HullBootConfig {
  /** Slow magnetic-boot walk speed (always safely below hold limits on walkable plates), m/s. */
  readonly walkSpeedMps: number;
  /** Run speed when holding `INPUT_BUTTONS.run` (exceeds magnetic boot hold limit), m/s. */
  readonly runSpeedMps: number;
  /** Acceleration rate of tangential boot locomotion toward target wish velocity, m/s^2. */
  readonly accelMps2: number;
  /** Maximum tangential speed magnetic boots can hold on a full-grip (`grip = 1`) hull plate, m/s. */
  readonly baseHoldSpeedMps: number;
  /** Minimum surface `grip` required for magnetic boot adhesion (below this counts as a gap/glass). */
  readonly minGripForHold: number;
  /** Maximum outward apparent spin gravity (Earth g) magnetic boots can clamp against at full grip. */
  readonly maxHoldGravityG: number;
  /** Maximum single-step height discontinuity (m) boots can step across before releasing as a gap. */
  readonly maxStepGapM: number;
  /** Outward radial push-off speed (`-h` direction, m/s) imparted when jumping off the hull. */
  readonly jumpPushOffMps: number;
}

/** Default magnetic boot hold parameters: slow walking (2.4 m/s) holds everywhere; running/jumping/gaps let go. */
export const DEFAULT_HULL_BOOT_CONFIG: HullBootConfig = {
  walkSpeedMps: 2.4,
  runSpeedMps: 6.2,
  accelMps2: 18.0,
  baseHoldSpeedMps: 4.5,
  minGripForHold: 0.15,
  maxHoldGravityG: 2.5,
  maxStepGapM: 1.8,
  jumpPushOffMps: 1.6,
};

/** Automatic safety tether catch and return parameters. */
export interface HullTetherConfig {
  /** Maximum 3D drift distance from release point (m) before the tether catches automatically. */
  readonly maxDriftDistanceM: number;
  /** Maximum free-drift duration (s) before the tether catches automatically. */
  readonly maxDriftDurationS: number;
  /** Duration of the smooth return reel back to `lastHatch` (s). */
  readonly returnDurationS: number;
  /** Proximity radius (m) around another hatch that updates `lastHatch` and permits cycling inside. */
  readonly hatchCheckpointRadiusM: number;
}

/** Standard tether parameters (design 60 HU1: tether catches and returns to the last hatch). */
export const DEFAULT_HULL_TETHER_CONFIG: HullTetherConfig = {
  maxDriftDistanceM: 120,
  maxDriftDurationS: 8.0,
  returnDurationS: 2.8,
  hatchCheckpointRadiusM: 14,
};

/** Comfort tether parameters when `reducedMotion` is enabled (design 60: shortens the fall). */
export const REDUCED_MOTION_HULL_TETHER_CONFIG: HullTetherConfig = {
  maxDriftDistanceM: 32,
  maxDriftDurationS: 2.5,
  returnDurationS: 1.2,
  hatchCheckpointRadiusM: 14,
};

/** Comfort settings exposed for `#4954` (`web-hull-walk`, design 60). */
export interface HullWalkComfort {
  readonly reducedMotion: boolean;
  readonly showFloorGrid: boolean;
  readonly fixedHorizon: boolean;
}

/** Analytic free-drift trajectory sample at `elapsedS` in the rotating ring frame. */
export interface FreeDriftSample {
  pos: RingPos;
  vel: HullVelocity;
  elapsedS: number;
  /** Distance from spin axis `r = R - h`, metres. */
  radialRadiusM: number;
  /** Outward radial separation `r(t) - r(0) = h(0) - h(t)`, metres. */
  radialSeparationM: number;
  /** Approximate 3D distance from release point in the rotating ring frame, metres. */
  driftDistanceM: number;
  /** Cumulative datum-arc displacement `R * deltaTheta`, metres (negative = anti-spinward lag). */
  deltaS: number;
  /** Cumulative axial displacement `u(t) - u(0)`, metres. */
  deltaU: number;
  /** Cumulative height change `h(t) - h(0)`, metres (negative = outward into space). */
  deltaH: number;
}

/** Result of evaluating magnetic boot hold limits on a hull walk tick. */
export interface BootHoldEvaluation {
  held: boolean;
  reason: HullReleaseReason | null;
  effectiveHoldSpeedMps: number;
  effectiveMaxGravityG: number;
  outwardGravityMps2: number;
  outwardGravityG: number;
  speedLoad: number;
  gravityLoad: number;
  /** Normalized combined magnetic clamp load (`0` unloaded .. `>= 1` release). */
  holdLoad: number;
}

/** Emitted when the player's boots let go of the outer hull and free drift begins. */
export interface HullReleasedEvent {
  readonly type: 'released';
  readonly tick: number;
  readonly timeS: number;
  readonly reason: HullReleaseReason;
  readonly hatchId: string;
  readonly pos: RingPos;
  readonly vel: HullVelocity;
  readonly outwardGravityMps2: number;
  readonly speedMps: number;
}

/** Emitted when the safety tether engages to catch a drifting player and when it arrives back at `lastHatch`. */
export interface HullTetherReturnEvent {
  readonly type: 'tetherReturn';
  readonly stage: 'engaged' | 'arrived';
  readonly tick: number;
  readonly timeS: number;
  readonly hatchId: string;
  readonly fromPos: RingPos;
  readonly toPos: RingPos;
  readonly maxDriftDistanceM: number;
  readonly driftDurationS: number;
  readonly reducedMotion: boolean;
}

/** Union of all events emitted by `sim-hull-walk`. */
export type HullWalkEvent = HullReleasedEvent | HullTetherReturnEvent;

/** Provider returning deterministic hatches near `pos` (wired to `hullHatchesNear` or test fixtures). */
export type HullHatchesProvider = (pos: RingPos, radiusM: number) => readonly HullHatch[];

/** Read-only snapshot of live hull-walk state for UI/render consumers (`#4953`, `#4954`). */
export interface HullWalkSnapshot {
  readonly active: boolean;
  readonly phase: HullWalkPhase;
  readonly footPos: RingPos;
  readonly eyePos: RingPos;
  readonly vel: HullVelocity;
  readonly speedMps: number;
  readonly outwardGravityMps2: number;
  readonly outwardGravityG: number;
  readonly holdLoad: number;
  readonly surfaceMaterial: HullMaterial;
  readonly surfaceGrip: number;
  readonly surfaceFeatureKind: HullFeatureKind | null;
  readonly lastHatchId: string | null;
  readonly lastHatchPos: RingPos | null;
  readonly canExitAtHatch: boolean;
  readonly driftElapsedS: number;
  readonly driftDistanceM: number;
  readonly radialSeparationM: number;
  readonly tetherProgress: number;
  readonly lastReleaseReason: HullReleaseReason | null;
  readonly comfort: HullWalkComfort;
}
