// Constants and zero-allocation typed SoA buffer shapes for `sim-fauna` (docs/tasks/sim-fauna.md).
import type { RingKey } from '@arcward/core';
import type { FaunaCatalog } from '@arcward/worldgen';

/** Runtime URL flag enabling local fauna simulation behind `?flags=fauna`. */
export const SIM_FAUNA_FLAG = 'fauna';

/** Local simulation / behavioral steering radius around the player, metres. */
export const FAUNA_ACTIVE_RADIUS_M = 400;

/** Despawn hysteresis outer radius preventing boundary thrashing, metres. */
export const FAUNA_DESPAWN_RADIUS_M = 460;

/** Fixed per-world active creature pool capacity (zero per-frame heap allocations). */
export const FAUNA_MAX_CREATURES = 192;

/** Maximum baseline herds kept resident across the local 3×3 cell window. */
export const FAUNA_MAX_ACTIVE_HERDS = 72;

export type FaunaBehaviorState =
  | 'graze'
  | 'roam'
  | 'flee'
  | 'curious'
  | 'roost'
  | 'swim'
  | 'glide'
  | 'burrow'
  | 'patrol';

/** Compact uint8 codes stored in `FaunaCreatureBuffer.behaviorId`. */
export const FAUNA_BEHAVIOR_ID: Readonly<Record<FaunaBehaviorState, number>> = {
  graze: 0,
  roam: 1,
  flee: 2,
  curious: 3,
  roost: 4,
  swim: 5,
  glide: 6,
  burrow: 7,
  patrol: 8,
};

/**
 * Fixed-capacity struct-of-arrays holding every locally simulated creature within
 * `FAUNA_ACTIVE_RADIUS_M` of the player. Updated in place every tick with zero allocations.
 */
export interface FaunaCreatureBuffer {
  readonly capacity: number;
  count: number;
  /** Level-0 tile index along the ring (`0 <= ts0 < tilesAround(0, C)`), preserving sub-mm precision. */
  readonly ts0: Float64Array;
  /** Offset inside level-0 tile (`0 <= s < 64`), metres. */
  readonly s: Float32Array;
  /** Coordinate across the ring (`-W/2 <= u <= +W/2`), metres. */
  readonly u: Float64Array;
  /** Elevation above foundation datum (`sea level = 0 m`), metres. */
  readonly h: Float32Array;
  /** Current velocity along `+s`, m/s. */
  readonly velS: Float32Array;
  /** Current velocity along `+u`, m/s. */
  readonly velU: Float32Array;
  /** Vertical velocity, m/s. */
  readonly velH: Float32Array;
  /** Yaw heading in radians (`[-pi, pi)`), 0 = `+s`, `+pi/2 = +u`. */
  readonly yawRad: Float32Array;
  /** Normalized locomotion gait cycle angle in `[0, 2*pi)` for procedural vertex animation. */
  readonly gaitPhase: Float32Array;
  /** Dense species index into `FaunaCatalog.species`. */
  readonly speciesId: Uint16Array;
  /** Behavioral state enum code (`FAUNA_BEHAVIOR_ID`). */
  readonly behaviorId: Uint8Array;
  /** Index into active resident herd table (`0..FAUNA_MAX_ACTIVE_HERDS - 1`). */
  readonly herdIndex: Uint16Array;
  /** Deterministic uint32 per-creature seed. */
  readonly seed: Uint32Array;
}

/** Resident baseline herd slot tracked inside the local 3×3 cell window. */
export interface ActiveHerdBuffer {
  count: number;
  readonly anchorTs0: Float64Array;
  readonly anchorS: Float32Array;
  readonly anchorU: Float64Array;
  readonly baseH: Float32Array;
  readonly headingRad: Float32Array;
  readonly targetCount: Uint8Array;
  readonly speciesId: Uint16Array;
  readonly seed: Uint32Array;
  /** Spawned flag (`0` = outside active radius, `1` = creatures materialized in pool). */
  readonly materialized: Uint8Array;
  /** Non-negative cooldown (seconds) while the herd is startled/dispersing before re-forming. */
  readonly fleeTimerS: Float32Array;
}

/** Read-only snapshot exposing active local fauna state for diagnostics, HUD, or render wiring. */
export interface FaunaStateSnapshot {
  readonly active: boolean;
  readonly ringKey: RingKey;
  readonly activeRadiusM: number;
  readonly speciesCount: number;
  readonly activeHerdCount: number;
  readonly creatureCount: number;
  readonly scatterCount: number;
  readonly sunDotUp: number;
  readonly catalog: FaunaCatalog | null;
  readonly creatures: Readonly<FaunaCreatureBuffer>;
}
