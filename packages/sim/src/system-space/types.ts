// Shared types, constants, and preallocated snapshot contract for Wave M6-A
// `sim-system-space` (`?flags=system-space`, docs/design/29-leaving-the-ring.md).
import type { RingPos } from '@arcward/core';

/** Feature flag enabling rim-wall launch ports, star-centered orbital space, and return entry. */
export const SYSTEM_SPACE_FLAG = 'system-space';

/** Astronomical unit in metres (matching @arcward/ringspec). */
export const SYSTEM_SPACE_AU_M = 1.495978707e11;

/** Solar radius in metres (matching @arcward/ringspec). */
export const SYSTEM_SPACE_SUN_RADIUS_M = 6.957e8;

/** Altitude clearance above the ring's rim wall lip where launch rails sit above air. */
export const SYSTEM_SPACE_PORT_ABOVE_RIM_M = 2_000;

/** Local surface capture radius around a rim launch port to start assisted departure. */
export const SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M = 25_000;

/** Fixed sample count in `SystemSpaceSnapshot.trajectoryPreview` (zero per-frame allocs). */
export const SYSTEM_SPACE_TRAJECTORY_SAMPLES = 16;

/** Duration of the rim-rail assisted departure sequence before free orbital flight (seconds). */
export const SYSTEM_SPACE_LAUNCH_DURATION_S = 6;

/** Duration of the assisted spin-matching return sequence back to a rim port (seconds). */
export const SYSTEM_SPACE_RETURN_DURATION_S = 5;

export type SystemSpacePhase = 'on-ring' | 'launching' | 'orbital' | 'returning';

/** 64-bit star-centered inertial coordinates (metres or metres/second). */
export interface StarVec3 {
  x: number;
  y: number;
  z: number;
}

/** Deterministic rim-wall launch facility perched above atmospheric scale height. */
export interface RimLaunchPort {
  readonly id: string;
  readonly name: string;
  readonly index: number;
  readonly rimSide: 'south' | 'north';
  readonly hasBuildersGate: boolean;
  readonly pos: Readonly<RingPos>;
  readonly dockPos: Readonly<RingPos>;
  readonly sNorm: number;
  readonly spinSpeedMps: number;
  readonly conditionFactor: number;
}

/** Live shadow-square plate ring orientation in star-centered coordinates (when present). */
export interface SystemSpaceShadowPlates {
  count: number;
  plateRadiusM: number;
  angularLength: number;
  phaseRad: number;
}

/** Assisted spin-matching and return-entry telemetry toward the target rim port. */
export interface SystemSpaceReturnGuidance {
  targetPortId: string | null;
  readonly targetPortStarPos: Readonly<StarVec3>;
  readonly targetPortStarVel: Readonly<StarVec3>;
  distanceM: number;
  relativeSpeedMps: number;
  spinMatched: boolean;
  alignedForEntry: boolean;
  etaS: number;
}

/** External/UI assisted flight controls for orbital system-space maneuvering. */
export interface SystemSpaceOrbitalControls {
  forward: number;
  strafe: number;
  up: number;
  boost: boolean;
  brake: boolean;
  matchRingSpin: boolean;
}

export interface BeginLaunchOptions {
  readonly portId?: string;
  /** Allows immediate port staging/launch even when initiating from UI/fast-travel. */
  readonly fastEngage?: boolean;
}

export interface LaunchOutcome {
  readonly ok: boolean;
  readonly reason?:
    | 'disabled'
    | 'no-ring'
    | 'already-launched'
    | 'no-port'
    | 'out-of-range'
    | 'port-not-found';
  readonly portId?: string;
}

export interface ReturnOutcome {
  readonly ok: boolean;
  readonly reason?: 'disabled' | 'no-ring' | 'not-in-space' | 'port-not-found' | 'no-port';
  readonly portId?: string;
}

export interface JumpRequestOutcome {
  readonly ok: boolean;
  readonly targetRingName?: string;
  readonly gatePortId?: string;
  readonly reason?: 'disabled' | 'no-ring' | 'invalid-target' | 'no-gate-in-range';
}

/**
 * Zero-allocation preallocated snapshot read each frame by `render-system-space` and
 * `ui-universe-chart` when `?flags=system-space` is active.
 */
export interface SystemSpaceSnapshot {
  active: boolean;
  phase: SystemSpacePhase;
  phaseElapsedS: number;
  phaseDurationS: number;
  phaseProgress: number;
  ringKey: string;
  starClass: string;
  readonly starColorRGB: readonly [number, number, number];
  starLuminositySun: number;
  starRadiusM: number;
  starOrbitDistanceM: number;
  ringRadiusM: number;
  ringWidthM: number;
  ringCircumferenceM: number;
  ringRimWallHeightM: number;
  ringSpinMps: number;
  readonly ringCenterStarPos: Readonly<StarVec3>;
  readonly ringAxisDir: Readonly<StarVec3>;
  ringPhaseRad: number;
  readonly shadowPlates: Readonly<SystemSpaceShadowPlates> | null;
  readonly shipStarPos: Readonly<StarVec3>;
  readonly shipStarVel: Readonly<StarVec3>;
  shipSpeedMps: number;
  shipLookYawRad: number;
  shipLookPitchRad: number;
  altitudeAboveFloorM: number;
  distanceFromRingAxisM: number;
  nearestPortId: string | null;
  nearestPortName: string | null;
  nearestPortDistM: number;
  nearestPortHasGate: boolean;
  canLaunchFromPort: boolean;
  inOrbitalSpace: boolean;
  readonly guidance: Readonly<SystemSpaceReturnGuidance>;
  readonly trajectoryPreview: readonly Readonly<StarVec3>[];
  trajectoryCount: number;
  lastJumpTarget: string | null;
  jumpRequestCount: number;
}
