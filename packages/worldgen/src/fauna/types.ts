// Public types and constants for `worldgen-fauna` (docs/tasks/worldgen-fauna.md).
import type { Condition, Rgb, RingKey, Seed } from '@arcward/core';
import type { MorphologyGenome } from './morphology-genome.ts';

/** Runtime URL flag gating activation of procedural fauna in downstream simulation/render passes. */
export const FAUNA_FLAG = 'fauna';

/** Edge length in metres of one terrain-level-3 fauna placement cell (`8 × TILE_BASE_M`). */
export const FAUNA_CELL_SIZE_M = 512;

/** Maximum deterministic herd/flock anchors emitted per `512 m × 512 m` cell. */
export const FAUNA_CELL_CAP = 16;

/** Locomotion / ecological body-plan archetype shared by procedural fauna and maintenance constructs. */
export type FaunaBodyPlan = 'grazer' | 'glider' | 'shoaler' | 'burrower' | 'construct';

/** Material surface finish paired with grounded linear PBR albedos (`<= 0.65`). */
export type FaunaSurface = 'fur' | 'scale' | 'chitin' | 'feather' | 'ceramic';

/** Circadian activity pattern aligned to the ring's light mechanism. */
export type ActivityCycle = 'diurnal' | 'crepuscular' | 'nocturnal' | 'continuous';

/** One ring-native fauna species or autonomous builder maintenance construct in a catalog. */
export interface FaunaSpecies {
  /** Compact dense species index `[0 .. catalog.species.length - 1]` fitting `Uint16Array`. */
  readonly id: number;
  /** Stable identifier linking back to the parent `TreeOfLife` species or fallback clade. */
  readonly speciesKey: string;
  /** Parent lineage index inside the ring's tree of life. */
  readonly lineageId: number;
  /** Deterministic uint32 seed passed to `@arcward/address` in higher layers for ring-consistent names. */
  readonly nameSeed: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly morphology: MorphologyGenome;
  readonly surface: FaunaSurface;
  readonly limbCount: 0 | 2 | 4 | 6 | 8;
  readonly bodyLengthM: number;
  /** Shoulder/body clearance height scaled by `(g / g_0)^(-1/3)` via `gravityHeightScale`. */
  readonly shoulderHeightM: number;
  readonly cruiseSpeedMps: number;
  readonly herdSize: readonly [number, number];
  /** Grounded linear PBR base albedo (`[0.02, 0.65]`). */
  readonly baseRgb: Rgb;
  /** Grounded linear PBR accent albedo (`[0.02, 0.65]`). */
  readonly accentRgb: Rgb;
  readonly activityCycle: ActivityCycle;
  readonly preferredTemp: number;
  readonly preferredMoisture: number;
  readonly seasonPeak: number;
  /** Matching `TreeOfLife` / `EcologyGrid` species id when backed by the food web, else `null`. */
  readonly ecologySpeciesId: string | null;
}

/** Optional parameters for `generateFaunaCatalog`. */
export interface FaunaCatalogOptions {
  /** Optional `[0, 1]` strangeness override forwarded to `generateTreeOfLife`. */
  readonly strangenessOverride?: number;
}

/** Complete ring-level fauna catalog descended from the ring's biosphere & tree of life. */
export interface FaunaCatalog {
  readonly ringKey: RingKey;
  readonly seed: Seed;
  readonly strangeness: number;
  readonly gravityG: number;
  readonly gravityScale: number;
  readonly condition: Condition;
  readonly species: readonly FaunaSpecies[];
  readonly landIds: readonly number[];
  readonly seaIds: readonly number[];
  readonly airIds: readonly number[];
  readonly constructIds: readonly number[];
}

/**
 * Compact struct-of-arrays holding deterministic spawn anchors for one `512 m × 512 m` cell.
 * Every array has exact length `herdCount` (`0..FAUNA_CELL_CAP`) with zero per-instance objects.
 */
export interface HerdTile {
  readonly ringKey: RingKey;
  /** Wrapped level-3 cell index along the ring (`floorMod(cellS, tilesAround(3, C))`). */
  readonly cellS: number;
  /** Across-ring cell index (`u = cellU * FAUNA_CELL_SIZE_M + localU`). */
  readonly cellU: number;
  /** Number of herds/flocks placed in this cell. */
  readonly herdCount: number;
  /** Offset along `+s` in metres inside `[0, FAUNA_CELL_SIZE_M)`. Pair with `ts0 = cellS * 8`. */
  readonly s: Float64Array;
  /** Across-ring coordinate `+u` in metres relative to ring centre line. */
  readonly u: Float64Array;
  /** Vertical elevation in metres above datum (`sea level = 0 m`). */
  readonly h: Float32Array;
  /** Dense species index into `FaunaCatalog.species`. */
  readonly speciesId: Uint16Array;
  /** Individual creature count in each herd/flock (`[min, max]`, max `<= 255`). */
  readonly count: Uint8Array;
  /** Heading in radians inside `[-pi, pi)`. */
  readonly headingRad: Float32Array;
  /** Deterministic uint32 per-herd seed (`> 0`). */
  readonly seed: Uint32Array;
}
