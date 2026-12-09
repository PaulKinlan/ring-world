// Deterministic simulation types and constants for Larry Niven's Ringworld Feline Sky-Rider
// Patrol Encounters & Adaptive Wingman Escort (`packages/sim/src/sky-riders/`).
// Pure deterministic sim module (zero RNG, zero wall-clock dependencies, zero @arcward/render imports).
import type { RingPos, RingSpec } from '@arcward/core';

/** Feature flag identifier for Sky-Rider Patrol Encounters & Wingman Escort. */
export const SKY_RIDER_ENCOUNTERS_FLAG = 'sky-rider-encounters';

/** Interactive encounter state machine phases (`patrol -> greet -> escort -> race -> disperse`). */
export type SkyRiderEncounterState =
  | 'dormant'
  | 'patrol'
  | 'greet'
  | 'escort'
  | 'race'
  | 'disperse';

/** Active player locomotion mode fed into the encounter brain. */
export type SkyRiderPilotMode = 'walk' | 'suit' | 'flycycle' | 'ship' | 'fly';

/** Numeric role code stored in `riderPoseF32[i * 8 + 7]` for render/audio consumers. */
export const SKY_RIDER_ROLE_PATROL = 0;
export const SKY_RIDER_ROLE_GREET = 1;
export const SKY_RIDER_ROLE_ESCORT_LEFT = 2;
export const SKY_RIDER_ROLE_ESCORT_RIGHT = 3;
export const SKY_RIDER_ROLE_RACE = 4;
export const SKY_RIDER_ROLE_DISPERSE = 5;

/** Fixed maximum number of active simulated sky-riders (zero-alloc typed buffer capacity). */
export const SKY_RIDER_MAX_ACTIVE = 16;

/** Regional patrol squad size bounds (`3..5` riders per patrol squad). */
export const SKY_RIDER_SQUAD_MIN = 3;
export const SKY_RIDER_SQUAD_MAX = 5;

/** Minimum terrain/water clearance height maintained by all sky-riders, metres (`>= 35 m`). */
export const SKY_RIDER_MIN_CLEARANCE_M = 35;

/** Maximum O'Neill cylinder altitude ceiling as a fraction of cylinder radius (`<= 0.80 * R`). */
export const SKY_RIDER_CYLINDER_CEILING_FRAC = 0.8;

/** Approach radius within which a patrol squad breaks into a friendly greeting (`< 450 m`). */
export const SKY_RIDER_ENGAGE_RADIUS_M = 450;

/** Distance beyond which an active escort sheds and disperses cleanly, metres. */
export const SKY_RIDER_DISENGAGE_RADIUS_M = 1_250;

/** Duration of the synchronized wing-rock greeting before slotting into V-formation, seconds. */
export const SKY_RIDER_GREET_DURATION_S = 1.6;

/** Duration of the coordinated peel-off disperse maneuver before returning to patrol, seconds. */
export const SKY_RIDER_DISPERSE_DURATION_S = 3.0;

/** Player speed threshold transitioning an active escort into high-speed canyon `'race'`, m/s. */
export const SKY_RIDER_RACE_SPEED_MPS = 120;

/** Hysteresis speed threshold returning `'race'` back to `'escort'`, m/s. */
export const SKY_RIDER_RACE_EXIT_SPEED_MPS = 95;

/** Supersonic / near-Mach speed ceiling above which flycycle wingmen peel off cleanly, m/s. */
export const SKY_RIDER_SUPERSONIC_SHED_MPS = 320;

/** Minimum relative air density required for sky-rider patrols (`<= 0.05` = airless dormant). */
export const SKY_RIDER_MIN_AIR_DENSITY = 0.05;

/** Minimum player AGL required to maintain aerial escort (landing below sheds escort), metres. */
export const SKY_RIDER_MIN_PLAYER_AGL_M = 4.0;

/** Flanking V-formation lateral offset bounds (`±18..40 m`). */
export const SKY_RIDER_ESCORT_MIN_LAT_M = 18;
export const SKY_RIDER_ESCORT_MAX_LAT_M = 40;

/** Normal and reduced-motion bank angle caps, radians. */
export const SKY_RIDER_MAX_BANK_RAD = 0.55;
export const SKY_RIDER_REDUCED_MOTION_MAX_BANK_RAD = 0.14;

/** Maximum single-step `dtS` clamped to protect against tab-pause lag spikes, seconds. */
export const SKY_RIDER_MAX_DT_S = 0.5;

/** Stride of `riderPosF64`: `[ts0, s, u, h]` per active rider. */
export const SKY_RIDER_POS_STRIDE_F64 = 4;

/** Stride of `riderPoseF32`: `[velS, velU, velH, yawRad, pitchRad, bankRad, wingRockRad, roleCode]`. */
export const SKY_RIDER_POSE_STRIDE_F32 = 8;

/**
 * Signed terrain elevation sampler matching `syntheticHeightRaw(ring, ts0, s, u)` / `heightAt`.
 * Negative values represent water basins (riders keep clearance above `Math.max(0, groundH)`).
 */
export type SkyRiderGroundSampler = (
  ring: Readonly<RingSpec>,
  ts0: number,
  s: number,
  u: number,
) => number;

/** Per-tick player & habitat input snapshot for `stepSkyRiderEncountersInto`. */
export interface SkyRiderEncounterInput {
  readonly ring: Readonly<RingSpec>;
  readonly playerPos: Readonly<RingPos>;
  readonly playerVelS: number;
  readonly playerVelU: number;
  readonly playerVelH: number;
  /** View heading in radians (`0 = +s` spinward, `+pi/2 = +u` right). */
  readonly playerYawRad: number;
  readonly pilotMode: SkyRiderPilotMode;
  /** Optional player height AGL; landing below `4 m` sheds escort cleanly. */
  readonly playerAglM?: number;
  /** Optional grounded flag; grounded players shed escort cleanly. */
  readonly playerGrounded?: boolean;
  /** Optional underground/cave flag; entering caves sheds escort cleanly. */
  readonly playerUnderground?: boolean;
  /** Optional local atmospheric density override (`<= 0.05` forces airless dormancy). */
  readonly playerAirDensity?: number;
  /** When true, clamps wingman banking and wing-rock amplitudes for motion comfort. */
  readonly reducedMotion?: boolean;
  /** Optional custom signed ground elevation sampler (e.g. `syntheticHeightRaw`). */
  readonly groundSampler?: SkyRiderGroundSampler;
}

/**
 * Reusable zero-allocation output snapshot driving both `SkyRidersPass` (`#2786`) and
 * `ManeuverAudioEngine`'s flycycle harmonic choir (`fbbb97bc`).
 */
export interface SkyRiderEncounterOutput {
  encounterState: SkyRiderEncounterState;
  activeRiderCount: number;
  escortCount: number;
  /** Distance from player to nearest active sky-rider, metres (`Infinity` when dormant). */
  nearestRiderDistM: number;
  /** Closing speed of nearest rider toward player, m/s (`+` approaching, `-` receding). */
  closingSpeedMps: number;
  /** Stereo azimuth pan of nearest rider relative to `playerYawRad` in `[-1, 1]` (`+1` right). */
  riderAzimuthPan: number;
  /** Normalised `[0, 1]` wing-rock greeting amplitude. */
  wingRockIntensity: number;
  /** Normalised `[0, 1]` proximity/escort harmonic choir intensity for audio synthesis. */
  harmonicChoirIntensity: number;
  /** Stable regional squad identifier (`-1` when dormant). */
  squadId: number;
  /** Fixed-capacity Float64 position buffer (`SKY_RIDER_MAX_ACTIVE * 4`: `[ts0, s, u, h]`). */
  readonly riderPosF64: Float64Array;
  /** Fixed-capacity Float32 pose buffer (`SKY_RIDER_MAX_ACTIVE * 8`: `[velS, velU, velH, yaw, pitch, bank, wingRock, roleCode]`). */
  readonly riderPoseF32: Float32Array;
  /** Fixed-capacity deterministic rider IDs (`SKY_RIDER_MAX_ACTIVE`). */
  readonly riderIds: Int32Array;
}

/** Internal mutable rider slot (pre-allocated once inside `SkyRiderEncounterBrain`). */
export interface SkyRiderSlot {
  active: boolean;
  id: number;
  squadId: number;
  memberIndex: number;
  squadSize: number;
  cellIndex: number;
  ts0: number;
  s: number;
  u: number;
  h: number;
  anchorTs0: number;
  anchorS: number;
  anchorU: number;
  cruiseAglM: number;
  cruiseSpeedMps: number;
  patrolRadiusM: number;
  patrolPhaseRad: number;
  velS: number;
  velU: number;
  velH: number;
  yawRad: number;
  pitchRad: number;
  bankRad: number;
  wingRockRad: number;
  roleCode: number;
}

/** Reusable mutable brain state holding pre-allocated rider pool and cached ring context. */
export interface SkyRiderEncounterBrain {
  encounterState: SkyRiderEncounterState;
  engagedSquadId: number;
  stateElapsedS: number;
  totalTimeS: number;
  seededCellCenter: number;
  seededRingSeedLo: number;
  seededRingSeedHi: number;
  seededCircM: number;
  activeCount: number;
  readonly slots: readonly SkyRiderSlot[];
  /** Internal opaque cache slot for `@arcward/worldgen` `RingContext` (avoids per-tick allocs). */
  cachedRing: Readonly<RingSpec> | null;
  cachedRingCtx: unknown;
  /** Reusable zero-alloc internal coordinate scratch objects. */
  readonly scratchStep: { ts0: number; s: number };
  readonly scratchPosA: { ts0: number; s: number; u: number; h: number };
  readonly scratchPosB: { ts0: number; s: number; u: number; h: number };
  readonly scratchPosC: { ts0: number; s: number; u: number; h: number };
  readonly scratchCells: Float64Array;
  readonly scratchRelDs: Float64Array;
  cachedSeed: unknown;
}
