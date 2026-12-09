// Types, constants, and zero-allocation scratch constructors for the No Man's Sky-inspired
// Starship Landing-Pad Lock-On, Approach-Funnel Guidance & Auto-Flare Docking Computer
// (`packages/sim/src/starship-nav/`), paired deterministically with `StarshipDocksPass`.
import type { RingPos, RingSpec } from '@arcward/core';

/** Lifecycle phase of the Starship Docking & Landing Computer. */
export type StarshipDockingPhase =
  | 'out-of-range'
  | 'acquiring'
  | 'funnel-aligned'
  | 'final-flare'
  | 'docked'
  | 'launch-boost';

/** Explicit reason for an automatic wave-off or lock release. */
export type StarshipWaveOffReason =
  | 'none'
  | 'overspeed'
  | 'overbank'
  | 'pad-obstructed'
  | 'underground'
  | 'aborted';

/** Placement grid cell size (m) — matches `STARSHIP_DOCKS_CELL_M` in `StarshipDocksPass`. */
export const STARSHIP_PAD_CELL_M = 760;

/** Default maximum horizontal/3D approach lock-on range (m). */
export const STARSHIP_PAD_APPROACH_RANGE_M = 650;

/** Lock release hysteresis range (m) to prevent boundary flickering near 650 m. */
export const STARSHIP_PAD_UNLOCK_RANGE_M = 720;

/** Minimum dry-land center elevation (m) for valid landing pads (`syntheticHeightRaw > 1.2 m`). */
export const STARSHIP_PAD_MIN_GROUND_H_M = 1.2;

/** Minimum perimeter elevation (m) at cardinal corners (`radiusM` N/S/E/W) to reject ocean pads. */
export const STARSHIP_PAD_MIN_PERIMETER_H_M = -0.5;

/** Maximum cardinal relief fraction (`(maxCorner - minCorner) / radiusM <= 0.55`). */
export const STARSHIP_PAD_MAX_RELIEF_RATIO = 0.55;

/** Underground margin (m) below local terrain that suppresses surface pad lock-on. */
export const STARSHIP_PAD_UNDERGROUND_MARGIN_M = 12;

/** Ideal glideslope tangent (`tan(24 deg) ≈ 0.4452`) down the holographic approach funnel. */
export const STARSHIP_GLIDESLOPE_TAN = 0.4452;

/** Maximum safe approach speed (m/s) in `funnel-aligned`. */
export const STARSHIP_FUNNEL_MAX_SPEED_MPS = 78;

/** Maximum safe flare speed (m/s) in `final-flare`. */
export const STARSHIP_FLARE_MAX_SPEED_MPS = 42;

/** Maximum safe reduced-motion flare speed (m/s). */
export const STARSHIP_FLARE_REDUCED_MAX_SPEED_MPS = 32;

/** Maximum safe bank angle (rad, ~55 deg) in `funnel-aligned`. */
export const STARSHIP_FUNNEL_MAX_BANK_RAD = 0.96;

/** Maximum safe bank angle (rad, ~30 deg) in `final-flare`. */
export const STARSHIP_FLARE_MAX_BANK_RAD = 0.52;

/** Touchdown sink-rate safety threshold (m/s). */
export const STARSHIP_TOUCHDOWN_MAX_SINK_MPS = 5.5;

/** Touchdown AGL capture height above pad deck (m). */
export const STARSHIP_TOUCHDOWN_AGL_M = 0.65;

/** Duration (s) of the active vertical + forward launch-boost departure phase. */
export const STARSHIP_LAUNCH_BOOST_DURATION_S = 1.6;

/** Re-acquisition lockout cooldown (s) on the just-launched pad so departure feels seamless. */
export const STARSHIP_LAUNCH_REACQUIRE_COOLDOWN_S = 4.0;

/** Signed raw terrain height sampler matching `StarshipDocksPass` (`negative` underwater). */
export type StarshipPadGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

/** Deterministic discovered starship landing pad matching `StarshipDocksPass` placement. */
export interface StarshipLandingPad {
  /** Deterministic packed cell identifier (`cellS` & `cellU` encoded cleanly as strings or ints). */
  valid: boolean;
  cellS: number;
  cellU: number;
  /** Exact pad deck center position on the ring (`pos.h === deckH`). */
  readonly pos: RingPos;
  /** Raw sampled terrain elevation beneath pad center (m). */
  groundH: number;
  /** Seated octagonal pad deck elevation (m). */
  deckH: number;
  /** Pad radius in metres (`14.0..18.5 m`). */
  radiusM: number;
  /** Pad orientation yaw (rad) matching `StarshipDocksPass`. */
  yawRad: number;
  /** Vertical height scale of the holographic approach funnel (`0.35..1.0`). */
  funnelScale: number;
  /** Effective holographic funnel height above deck (m). */
  funnelHeightM: number;
  /** Deterministic visual theme index (`0..3`). */
  themeIndex: number;
  /** Horizontal distance from craft at discovery time (m). */
  horizDistM: number;
  /** 3D distance from craft at discovery time (m). */
  dist3dM: number;
}

/** Per-tick flight & pilot inputs for `stepStarshipDockingInto`. */
export interface StarshipDockingInput {
  readonly pos: RingPos;
  /** Craft forward heading yaw in ring `(s, u)` plane (rad, `0` = `+s`, `+pi/2` = `+u`). */
  readonly yawRad?: number;
  /** Craft nose pitch angle (rad, positive = nose up). */
  readonly pitchRad?: number;
  /** Craft roll / bank angle (rad). */
  readonly bankRad?: number;
  /** Ground-relative forward/3D airspeed magnitude (m/s). */
  readonly speedMps?: number;
  /** Vertical velocity (`dh / dt`, m/s; negative = descending). */
  readonly verticalSpeedMps?: number;
  /** Ambient horizontal wind velocity along `+s` (m/s) for drift compensation. */
  readonly windSMps?: number;
  /** Ambient horizontal wind velocity along `+u` (m/s) for drift compensation. */
  readonly windUMps?: number;
  /** Fixed simulation tick duration (s). */
  readonly dtS: number;
  /** Pilot actively requesting landing / approach assist (default `true` for auto-flare). */
  readonly engageLanding?: boolean;
  /** Pilot pressing instant boost-launch release while docked. */
  readonly requestLaunch?: boolean;
  /** Pilot manually aborting / waving off an active approach. */
  readonly requestAbort?: boolean;
  /** External signal indicating the locked pad is obstructed (e.g., occupied by another craft). */
  readonly padObstructed?: boolean;
  /** Accessibility reduced-motion flag: clamps flare attitude rates & launch acceleration gently. */
  readonly reducedMotion?: boolean;
  /** Optional custom approach range cap (m, defaults to `650 m`). */
  readonly maxRangeM?: number;
}

/** Zero-allocation per-tick guidance, flare command, and telemetry snapshot. */
export interface StarshipDockingStepResult {
  phase: StarshipDockingPhase;
  hasLockedPad: boolean;
  readonly lockedPad: StarshipLandingPad;
  /** Signed wrap-safe offset from craft to pad deck center along `s`, `u`, `h` (m). */
  deltaSM: number;
  deltaUM: number;
  aglDeckM: number;
  horizDistM: number;
  dist3dM: number;
  /** Target bearing toward pad center (rad) & signed relative turn delta from craft yaw (rad). */
  bearingToPadRad: number;
  relativeBearingRad: number;
  /** Cross-track lateral error from pad approach centerline (m) and glideslope vertical error (m). */
  lateralErrorM: number;
  targetGlideslopeAglM: number;
  verticalErrorM: number;
  /** True when inside the safe holographic approach funnel envelope. */
  inFunnel: boolean;
  /** Approach proximity intensity `[0, 1]` matching `StarshipDocksPass` hologram ramp. */
  approachFactor01: number;
  /** Commanded target sink/climb rate (m/s; negative = gentle flare descent, positive = wave-off/launch). */
  cmdVerticalSpeedMps: number;
  /** Commanded horizontal velocity correction along `s` & `u` (m/s, includes wind-drift compensation). */
  cmdVelSMps: number;
  cmdVelUMps: number;
  /** Explicit wind-drift compensation terms applied along `s` & `u` (m/s). */
  windCompSMps: number;
  windCompUMps: number;
  /** Auto-level & pad-alignment attitude rate commands (rad/s, clamped when `reducedMotion` is true). */
  cmdYawRateRadps: number;
  cmdPitchRateRadps: number;
  cmdRollRateRadps: number;
  /** Commanded throttle `[0, 1]` and vertical launch-boost thrust impulse (m/s^2). */
  cmdThrottle01: number;
  launchBoostThrustMps2: number;
  /** One-tick event pulses & wave-off diagnostics. */
  waveOffTriggered: boolean;
  waveOffReason: StarshipWaveOffReason;
  touchdownJustNow: boolean;
  launchJustNow: boolean;
  launchReady: boolean;
  dockedDurationS: number;
}

/** Pre-allocated mutable runtime state for the Starship Docking Computer. */
export interface StarshipDockingState {
  phase: StarshipDockingPhase;
  hasLockedPad: boolean;
  readonly lockedPad: StarshipLandingPad;
  phaseElapsedS: number;
  dockedDurationS: number;
  launchBoostTimerS: number;
  reacquireCooldownS: number;
  lastLaunchedCellS: number;
  lastLaunchedCellU: number;
  hasLastLaunchedCell: boolean;
  lastWaveOffReason: StarshipWaveOffReason;
  totalTouchdowns: number;
  totalLaunches: number;
  totalWaveOffs: number;
}

/** Allocates a reusable empty `StarshipLandingPad` scratch struct. */
export function createEmptyStarshipLandingPad(): StarshipLandingPad {
  return {
    valid: false,
    cellS: 0,
    cellU: 0,
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    groundH: 0,
    deckH: 0,
    radiusM: 0,
    yawRad: 0,
    funnelScale: 1,
    funnelHeightM: 0,
    themeIndex: 0,
    horizDistM: 0,
    dist3dM: 0,
  };
}

/** Copies a `StarshipLandingPad` in-place with zero heap allocations. */
export function copyStarshipLandingPadInto(
  src: Readonly<StarshipLandingPad>,
  dst: StarshipLandingPad,
): void {
  dst.valid = src.valid;
  dst.cellS = src.cellS;
  dst.cellU = src.cellU;
  dst.pos.ts0 = src.pos.ts0;
  dst.pos.s = src.pos.s;
  dst.pos.u = src.pos.u;
  dst.pos.h = src.pos.h;
  dst.groundH = src.groundH;
  dst.deckH = src.deckH;
  dst.radiusM = src.radiusM;
  dst.yawRad = src.yawRad;
  dst.funnelScale = src.funnelScale;
  dst.funnelHeightM = src.funnelHeightM;
  dst.themeIndex = src.themeIndex;
  dst.horizDistM = src.horizDistM;
  dst.dist3dM = src.dist3dM;
}

/** Allocates a reusable empty `StarshipDockingStepResult` scratch struct. */
export function createEmptyStarshipDockingStepResult(): StarshipDockingStepResult {
  return {
    phase: 'out-of-range',
    hasLockedPad: false,
    lockedPad: createEmptyStarshipLandingPad(),
    deltaSM: 0,
    deltaUM: 0,
    aglDeckM: 0,
    horizDistM: 0,
    dist3dM: 0,
    bearingToPadRad: 0,
    relativeBearingRad: 0,
    lateralErrorM: 0,
    targetGlideslopeAglM: 0,
    verticalErrorM: 0,
    inFunnel: false,
    approachFactor01: 0,
    cmdVerticalSpeedMps: 0,
    cmdVelSMps: 0,
    cmdVelUMps: 0,
    windCompSMps: 0,
    windCompUMps: 0,
    cmdYawRateRadps: 0,
    cmdPitchRateRadps: 0,
    cmdRollRateRadps: 0,
    cmdThrottle01: 0,
    launchBoostThrustMps2: 0,
    waveOffTriggered: false,
    waveOffReason: 'none',
    touchdownJustNow: false,
    launchJustNow: false,
    launchReady: false,
    dockedDurationS: 0,
  };
}
