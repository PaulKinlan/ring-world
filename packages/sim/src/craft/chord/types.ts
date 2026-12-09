// Types and constants for Tier 4 Sub-Orbital Pulse / Ballistic Chord Drive
// (docs/tasks/sim-suborbital-chord-drive.md, Refs #331).
import type { RingPos } from '@arcward/core';

/** Feature flag token enabling the Tier 4 Sub-Orbital Pulse / Chord Drive (`?flags=chord-drive`). */
export const CHORD_DRIVE_FLAG = 'chord-drive';

/** Fixed sample count for deterministic HUD/reticle chord arc previews. */
export const CHORD_ARC_SAMPLES = 32;

/** Minimum altitude AGL preserved at automatic re-entry flare handoff back to ship hover, metres. */
export const CHORD_REENTRY_HANDOFF_AGL_M = 150;

/** Nominal sea-level reference speed of sound used for `peakMachApprox`, m/s. */
export const CHORD_SPEED_OF_SOUND_MPS = 340.29;

/** Minimum horizontal hop distance accepted by `planChordHop`, metres. */
export const CHORD_MIN_HOP_DISTANCE_M = 1;

/** Minimum regional flight duration for `50–2,000 km` hops, seconds. */
export const CHORD_REGIONAL_MIN_TIME_S = 15;

/** Maximum regional flight duration for `50–2,000 km` hops, seconds. */
export const CHORD_REGIONAL_MAX_TIME_S = 90;

/** Minimum floor for chord speed cap so `2,000 km` regional hops finish within 90 s on every ring, m/s. */
export const CHORD_MIN_SPEED_CAP_MPS = 25_000;

/** Spin-speed multiplier for high-radius ring chord speed cap (`max(25 km/s, 1.05 * vSpin)`). */
export const CHORD_SPIN_SPEED_CAP_FACTOR = 1.05;

/** Nominal pulse-climb burn duration to accelerate smoothly into ballistic coast, seconds. */
export const CHORD_PULSE_CLIMB_S = 2.0;

/** Lifecycle phase of the Tier 4 Sub-Orbital Chord Drive state machine. */
export type ChordPhase =
  | 'idle'
  | 'pulse-climb'
  | 'ballistic-coast'
  | 'reentry-flare'
  | 'handoff'
  | 'aborted';

/** Deterministic rejection reason when `planChordHop` produces `valid: false`. */
export type ChordRejectReason =
  | 'invalid-ring'
  | 'invalid-pos'
  | 'axis-clearance'
  | 'target-out-of-bounds'
  | 'target-too-close';

/** One deterministic preview point along a planned vacuum ballistic chord. */
export interface ChordArcSample {
  /** Normalised progress along the ballistic coast in `[0, 1]`. */
  tNorm: number;
  /** Elapsed time from ballistic coast release, seconds. */
  timeS: number;
  /** Normalised ring position (`0 <= s < TILE_BASE_M`). */
  pos: RingPos;
  /** Ring-relative tangential velocity `v_s`, m/s. */
  velS: number;
  /** Axial velocity `v_u`, m/s. */
  velU: number;
  /** Radial-inward ("up") velocity `v_h`, m/s. */
  velH: number;
  /** Apparent outward acceleration magnitude in units of `STANDARD_GRAVITY_MPS2`. */
  effectiveG: number;
}

/** Optional controls and zero-allocation scratch targets for `planChordHop`. */
export interface ChordPlanOptions {
  /**
   * Optional explicit ballistic flight duration in seconds (`> 0`).
   * Overrides the ring-scaled duration formula (still validated against `MIN_AXIS_CLEARANCE_M`).
   */
  flightTimeS?: number;
  /**
   * Optional ballistic release altitude above datum, metres.
   * Defaults to `max(start.h, craftAirThicknessM(ring))` so vacuum coast stays drag-free.
   */
  releaseAltM?: number;
  /** Optional pre-allocated 32-element sample buffer populated in-place to avoid heap allocations. */
  samplesOut?: ChordArcSample[];
  /** Optional pre-allocated `ChordHopPlan` populated in-place to avoid heap allocations. */
  out?: ChordHopPlan;
}

/** Deterministic ballistic chord flight plan and 32-point trajectory preview. */
export interface ChordHopPlan {
  /** False when the ring, endpoints, rim bounds, or axis clearance cannot support a safe chord. */
  valid: boolean;
  /** Populated when `valid === false`. */
  rejectReason?: ChordRejectReason;
  /** Normalised vacuum release anchor `(ts0, s, u, releaseAltM)`. */
  launchPos: RingPos;
  /** Normalised destination coordinates `(ts0, s, u, targetH)`. */
  targetPos: RingPos;
  /** Shortest signed circumferential arc from launch to target via `deltaPosS`, metres. */
  deltaS_m: number;
  /** Axial displacement `targetPos.u - launchPos.u`, metres. */
  deltaU_m: number;
  /** Peak radial-inward altitude above datum, strictly `< ring.radiusM - MIN_AXIS_CLEARANCE_M`, metres. */
  apexAltM: number;
  /** Ballistic coast flight duration, seconds. */
  flightTimeS: number;
  /** Initial ring-relative tangential launch velocity, m/s. */
  launchVelS: number;
  /** Initial axial launch velocity, m/s. */
  launchVelU: number;
  /** Initial radial-inward launch velocity, m/s. */
  launchVelH: number;
  /** Approximate peak Mach number (`peakSpeed / CHORD_SPEED_OF_SOUND_MPS`) along the chord. */
  peakMachApprox: number;
  /** Minimum apparent outward gravity in `g` units along the chord (`0` on exact anti-spinward chords). */
  minEffectiveG: number;
  /** Fixed 32-point deterministic trajectory preview for HUD/reticle projection. */
  samples: readonly ChordArcSample[];
}

/** Float64 kinematic and lifecycle state for `stepChordDrive`. */
export interface ChordDriveState {
  phase: ChordPhase;
  /** Active validated hop plan (`null` when idle or aborted). */
  plan: ChordHopPlan | null;
  /** Normalised current ring position (`0 <= s < TILE_BASE_M`). */
  pos: RingPos;
  /** Local tangential velocity relative to the spinning ring, m/s. */
  velS: number;
  /** Axial velocity along `u`, m/s. */
  velU: number;
  /** Radial-inward ("up") velocity along `h`, m/s. */
  velH: number;
  /** Elapsed time inside the current phase, seconds. */
  phaseElapsedS: number;
  /** Elapsed time inside `ballistic-coast`, seconds. */
  coastElapsedS: number;
  /** Active total ballistic coast duration (updated cleanly on pulse-climb exit), seconds. */
  coastTotalS: number;
  /** Coast elapsed time at which automatic re-entry braking flare engages, seconds. */
  coastStopS: number;
  /** Remaining ETA until calm ship-hover handoff, seconds. */
  etaS: number;
  /** Height above effective support surface / target ground elevation, metres. */
  altAglM: number;
  /** Relative atmospheric density at `pos.h` (`0` above `craftAirThicknessM`). */
  airDensity: number;
  /** Apparent outward acceleration magnitude in units of `STANDARD_GRAVITY_MPS2`. */
  effectiveG: number;
  /** Destination ground elevation for safe `>= 150 m` AGL re-entry handoff, metres. */
  targetGroundH: number;
  /** Smooth flight invariant (`false` throughout chord flight so floating-origin rebases stay seam-free). */
  discontinuity: boolean;
  /** Internal flat pulse-climb parameters (JSON-serialisable, zero WeakMap allocations). */
  pulseDurationS: number;
  pulseStartH: number;
  pulseStartVelS: number;
  pulseStartVelU: number;
  pulseStartVelH: number;
  /** Internal flat re-entry flare anchor parameters (zero WeakMap allocations). */
  flareDurationS: number;
  flareStartTs0: number;
  flareStartS: number;
  flareStartU: number;
  flareStartH: number;
  flareRemS: number;
  flareRemU: number;
  flareRemH: number;
  flareInitDsDt: number;
  flareInitVelU: number;
  flareInitVelH: number;
}
