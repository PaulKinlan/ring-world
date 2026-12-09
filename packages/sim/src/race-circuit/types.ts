// Types, constants, and zero-allocation scratch constructors for the deterministic Ringworld
// & O'Neill Flycycle / Starship Aerial Gate Race Circuit & Ghost Telemetry Engine
// (`packages/sim/src/race-circuit/`).
import type { RingPos } from '@arcward/core';

/** Built-in procedural flight race circuit archetypes generated per ring seed. */
export const RACE_COURSE_KINDS = ['coastal-skimmer', 'canyon-slalom', 'arch-sprint'] as const;

export type RaceCourseKind = (typeof RACE_COURSE_KINDS)[number];

/** Awarded finish medal tiers against deterministic course par times. */
export type RaceMedal = 'none' | 'bronze' | 'silver' | 'gold';

/** Lifecycle phase of an active race run. */
export type RacePhase = 'ready' | 'racing' | 'finished' | 'aborted';

/** Minimum number of boost gates per generated course. */
export const RACE_MIN_GATES = 8;

/** Maximum number of boost gates per generated course. */
export const RACE_MAX_GATES = 14;

/** Minimum vertical clearance (m) above land or sea level for every gate center. */
export const RACE_MIN_CLEARANCE_M = 22;

/** Maximum altitude fraction of O'Neill cylinder radius (`h <= 0.82 * R`). */
export const RACE_CYLINDER_MAX_ALT_FRAC = 0.82;

/** Maximum lateral corridor half-width fraction (`|u| <= 0.38 * W`). */
export const RACE_CYLINDER_MAX_U_FRAC = 0.38;

/** Single-tick movement distance (m) above which plane crossings are ignored as teleports/antipodes. */
export const RACE_TELEPORT_GUARD_M = 1_500;

/** Default fixed-capacity ghost telemetry sample slots (10 Hz => 204.8 s run capacity). */
export const RACE_MAX_GHOST_SAMPLES = 2_048;

/** Fixed recording cadence in seconds for compact ghost telemetry samples (10 Hz). */
export const RACE_GHOST_SAMPLE_INTERVAL_S = 0.1;

/** Stride in `Float64Array` per ghost sample: `[ts0, s, u, timeS]`. */
export const RACE_GHOST_COORDS_STRIDE = 4;

/** Stride in `Float32Array` per ghost sample: `[hM, yawRad, pitchRad, speedMps]`. */
export const RACE_GHOST_MOTION_STRIDE = 4;

/** Terrain elevation sampler returning signed metres (negative under sea level). */
export type RaceGroundSampler = (ts0: number, sOffsetM: number, uM: number) => number;

/** A single 3D aerial boost gate hoop along a race circuit. */
export interface RaceGate {
  readonly index: number;
  readonly pos: RingPos;
  /** Unit forward flight-plane normal along circumferential `s`. */
  readonly normalS: number;
  /** Unit forward flight-plane normal along axial `u`. */
  readonly normalU: number;
  /** Unit forward flight-plane normal along altitude `h`. */
  readonly normalH: number;
  /** Hoop pass-through radius in metres. */
  readonly radiusM: number;
  /** Forward speed boost impulse (m/s) granted upon clean passage. */
  readonly boostImpulseMps: number;
  /** Sampled terrain/sea elevation beneath the gate (m). */
  readonly groundH: number;
  /** Distance from the previous gate in metres (`0` for gate 0). */
  readonly sectorDistanceM: number;
  /** Cumulative Gold par split timestamp at this gate (s). */
  readonly parSplitS: number;
}

/** Deterministic generated aerial race circuit for a specific ring & archetype. */
export interface RaceCourse {
  readonly id: string;
  readonly kind: RaceCourseKind;
  readonly title: string;
  readonly ringName: string;
  readonly seedU32: number;
  readonly circumferenceM: number;
  readonly isCylinder: boolean;
  readonly bandPairs: number;
  readonly gates: readonly RaceGate[];
  readonly totalLengthM: number;
  readonly goldTimeS: number;
  readonly silverTimeS: number;
  readonly bronzeTimeS: number;
}

/** Options controlling procedural race circuit placement. */
export interface GenerateRaceCourseOptions {
  /** Optional starting anchor on the ring (defaults to deterministic seed-derived anchor). */
  readonly origin?: RingPos;
  /** Optional custom signed ground elevation sampler (defaults to `@arcward/worldgen` `heightAt`). */
  readonly groundSampler?: RaceGroundSampler;
}

/** Compact fixed-capacity ghost recording buffer (zero heap allocations during stepping). */
export interface RaceGhostTrack {
  readonly capacity: number;
  /** Packed `[ts0, s, u, timeS]` float64 tuples preserving sub-millimeter Great Ring precision. */
  readonly coordsF64: Float64Array;
  /** Packed `[hM, yawRad, pitchRad, speedMps]` float32 tuples. */
  readonly motionF32: Float32Array;
  sampleCount: number;
  totalTimeS: number;
  courseId: string;
  completed: boolean;
}

/** Mutable playback sample populated in-place by `sampleGhostAtInto`. */
export interface RaceGhostSample {
  valid: boolean;
  readonly pos: RingPos;
  yawRad: number;
  pitchRad: number;
  speedMps: number;
  timeS: number;
}

/** Per-tick player flight state passed to `stepRaceCircuitInto`. */
export interface RaceCircuitInput {
  readonly pos: RingPos;
  readonly yawRad?: number;
  readonly pitchRad?: number;
  readonly speedMps?: number;
  readonly dtS: number;
}

/** Mutable per-tick telemetry & guidance snapshot populated in-place with zero allocations. */
export interface RaceStepResult {
  phase: RacePhase;
  elapsedS: number;
  nextGateIndex: number;
  gatesCleared: number;
  totalGates: number;
  gateJustCleared: boolean;
  clearedGateIndex: number;
  boostImpulseMps: number;
  lastSplitDeltaParS: number;
  lastSplitDeltaBestS: number;
  distanceToNextGateM: number;
  bearingToNextGateRad: number;
  relativeBearingRad: number;
  elevationDeltaM: number;
  elevationAngleRad: number;
  medal: RaceMedal;
  finishedJustNow: boolean;
  newPersonalBest: boolean;
  teleportedSkipped: boolean;
  readonly ghostSample: RaceGhostSample;
}

/** Pre-allocated mutable runtime state for a race circuit session. */
export interface RaceCircuitState {
  course: RaceCourse;
  phase: RacePhase;
  elapsedS: number;
  nextGateIndex: number;
  gatesCleared: number;
  hasPrevPos: boolean;
  readonly prevPos: RingPos;
  readonly sectorSplitsS: Float64Array;
  readonly bestSectorSplitsS: Float64Array;
  bestTimeS: number;
  lastSplitDeltaParS: number;
  lastSplitDeltaBestS: number;
  medal: RaceMedal;
  ghostSampleAccumS: number;
  readonly activeGhost: RaceGhostTrack;
  readonly bestGhost: RaceGhostTrack;
}

/** Allocates a fixed-capacity compact ghost track once (reused across runs with zero allocs). */
export function createRaceGhostTrack(
  capacity: number = RACE_MAX_GHOST_SAMPLES,
  courseId = '',
): RaceGhostTrack {
  const safeCap = Math.max(
    8,
    Math.min(16_384, Number.isFinite(capacity) ? Math.floor(capacity) : RACE_MAX_GHOST_SAMPLES),
  );
  return {
    capacity: safeCap,
    coordsF64: new Float64Array(safeCap * RACE_GHOST_COORDS_STRIDE),
    motionF32: new Float32Array(safeCap * RACE_GHOST_MOTION_STRIDE),
    sampleCount: 0,
    totalTimeS: 0,
    courseId,
    completed: false,
  };
}

/** Allocates a reusable `RaceGhostSample` scratch object. */
export function createEmptyRaceGhostSample(): RaceGhostSample {
  return {
    valid: false,
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    yawRad: 0,
    pitchRad: 0,
    speedMps: 0,
    timeS: 0,
  };
}

/** Allocates a reusable `RaceStepResult` scratch object for zero-alloc `stepRaceCircuitInto`. */
export function createEmptyRaceStepResult(): RaceStepResult {
  return {
    phase: 'ready',
    elapsedS: 0,
    nextGateIndex: 0,
    gatesCleared: 0,
    totalGates: 0,
    gateJustCleared: false,
    clearedGateIndex: -1,
    boostImpulseMps: 0,
    lastSplitDeltaParS: 0,
    lastSplitDeltaBestS: 0,
    distanceToNextGateM: 0,
    bearingToNextGateRad: 0,
    relativeBearingRad: 0,
    elevationDeltaM: 0,
    elevationAngleRad: 0,
    medal: 'none',
    finishedJustNow: false,
    newPersonalBest: false,
    teleportedSkipped: false,
    ghostSample: createEmptyRaceGhostSample(),
  };
}
