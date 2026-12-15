// Constants and zero-allocation typed SoA buffer shapes for `sim-fauna` (docs/tasks/sim-fauna.md).
import type { RingKey, RingPos } from '@arcward/core';
import type { FaunaBodyPlan, FaunaCatalog, FaunaSurface } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import type { TerminatorWeatherPhase } from '../weather-terminator/types.ts';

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

/** Minimum standoff radius (m) kept by beckoned herds so wildlife approaches respectfully without colliding. */
export const FAUNA_BECKON_STANDOFF_M = 12;

/** Default acoustic beckon radius (m) for non-combat wildlife calls. */
export const FAUNA_DEFAULT_BECKON_RADIUS_M = 120;

/** Default calm soothe radius (m) for quieting startled herds. */
export const FAUNA_DEFAULT_SOOTHE_RADIUS_M = 140;

/** Radial bound on local terrain slope magnitude `hypot(dh/ds, dh/du)` (`1.0` = `45°`, matching walkable slope). */
export const FAUNA_MAX_GROUND_SLOPE = 1.0;

/** Finite-difference stencil spacing (metres) used to sample terrestrial local ground gradients. */
export const FAUNA_SLOPE_PROBE_M = 0.5;

/** Non-combat wildlife interaction call kinds supported by `triggerFaunaCall`. */
export type FaunaCallKind = 'beckon' | 'soothe' | 'scatter';

/** Canonical seasonal quarter aligned with `@arcward/worldgen`'s ecology `SeasonCycle`. */
export type FaunaSeasonQuarter = 'spring-bloom' | 'summer-peak' | 'autumn-drift' | 'winter-refuge';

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
  /** Optional bounded local terrain gradient `dh/ds` (terrestrial plans only; `0` for airborne/aquatic or flat fallback). */
  readonly groundSlopeS?: Float32Array;
  /** Optional bounded local terrain gradient `dh/du` (terrestrial plans only; `0` for airborne/aquatic or flat fallback). */
  readonly groundSlopeU?: Float32Array;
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
  /** Non-negative cooldown (seconds) while the herd gently approaches a non-combat beckon call. */
  readonly beckonTimerS?: Float32Array;
}

/** Compact observation summary of a nearby active herd/flock returned by `queryNearbyFauna`. */
export interface NearbyFaunaHerd {
  readonly herdIndex: number;
  readonly speciesId: number;
  readonly speciesKey: string;
  readonly bodyPlan: FaunaBodyPlan;
  readonly surface: FaunaSurface;
  readonly distanceM: number;
  readonly bearingRad: number;
  readonly altitudeM: number;
  readonly headingRad: number;
  readonly creatureCount: number;
  readonly dominantBehavior: FaunaBehaviorState;
  readonly startled: boolean;
  readonly beckoned: boolean;
}

/** Mutable scratch microclimate/weather sample consumed by local fauna migration and roosting logic. */
export interface FaunaWeatherSample {
  tempC?: number;
  wetness?: number;
  rainIntensity?: number;
  stormIntensity?: number;
  windS?: number;
  windU?: number;
  terminatorPhase?: TerminatorWeatherPhase;
  penumbra?: number;
  mistDensity?: number;
  gustS?: number;
  gustU?: number;
  gustMps?: number;
}

/** Optional custom local weather provider injected via `setFaunaWeatherProvider`. */
export type FaunaWeatherProvider = (
  world: World,
  pos: Readonly<RingPos>,
  out: FaunaWeatherSample,
) => void;

/** Read-only snapshot exposing active local fauna state for diagnostics, HUD, or render wiring. */
export interface FaunaStateSnapshot {
  readonly active: boolean;
  readonly ringKey: RingKey;
  readonly activeRadiusM: number;
  readonly speciesCount: number;
  readonly activeHerdCount: number;
  readonly creatureCount: number;
  readonly scatterCount: number;
  readonly beckonCount: number;
  readonly sootheCount: number;
  readonly seasonPhase: number;
  readonly seasonQuarter: FaunaSeasonQuarter;
  readonly ecologyLinked: boolean;
  readonly weatherLinked: boolean;
  readonly terminatorPhase: TerminatorWeatherPhase;
  readonly migrationBiasRad: number;
  readonly sunDotUp: number;
  readonly catalog: FaunaCatalog | null;
  readonly creatures: Readonly<FaunaCreatureBuffer>;
}
