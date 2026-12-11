// Types for planted groves (idea G6 seed carrying, design 56, task `worldgen-planted-groves`).
// A planting is plain data: which plant, where, when. Everything else (how well it fits, how
// far it has grown, which plants stand in a tile) is a pure function of the record and a time.
// Nothing ticks, so a grove looks the same to anyone who has the record.
import type { RingPos } from '@arcward/core';

/** Feature flag for everything that shows seed carrying (design 56). */
export const SEED_CARRYING_FLAG = 'seed-carrying' as const;

/** Where on the ring floor: `RingPos` without the height. */
export type GrovePos = Pick<RingPos, 'ts0' | 's' | 'u'>;

/**
 * What a grove is made of and what that plant tolerates. Built by `groveLineage` from a plant
 * species (`plantSpecies()` in `@arcward/content`) and the climate of the places it grows
 * wild on this ring.
 */
export interface GroveLineage {
  /** Index into `plantSpecies()`: the value plant instances carry in `PLANT_FIELD.species`. */
  readonly speciesIndex: number;
  readonly speciesId: string;
  /** Only trees are placed as instances today; ground cover has a fit but no instances. */
  readonly isTree: boolean;
  /** Mean air temperature it is comfortable in, °C: [low, high]. */
  readonly comfortTempC: readonly [number, number];
  /** Outside comfort the fit falls to nothing over this many °C. */
  readonly tempMarginC: number;
  /** Climate wetness (0..1) it is comfortable in: [low, high]. */
  readonly comfortWetness: readonly [number, number];
  /** Outside comfort the fit falls to nothing over this much wetness. */
  readonly wetnessMargin: number;
  /** True when the comfort bands were measured from its wild range on this ring. */
  readonly fromWildRange: boolean;
}

/** Why a grove is held back, in the order the survey tool reports them. */
export type GroveLimitingFactor =
  | 'none'
  | 'off-world'
  | 'under-water'
  | 'wrong-ground'
  | 'too-steep'
  | 'too-low'
  | 'too-high'
  | 'too-cold'
  | 'too-hot'
  | 'too-dry'
  | 'too-wet';

/** How well a lineage suits a place: 1 is perfect, 0 cannot live there. */
export interface GroveFit {
  readonly score: number;
  /** The factor with the lowest score; `'none'` when every factor is perfect. */
  readonly limitingFactor: GroveLimitingFactor;
}

/** A planting record: what the player creates when they plant seeds. */
export interface Planting {
  /** Unique among a player's plantings; seeds where each plant of the grove stands. */
  readonly id: string;
  /** Index into `plantSpecies()`. */
  readonly speciesIndex: number;
  readonly pos: GrovePos;
  /**
   * Ring time of planting, seconds: `ringTimeS` from the sim clock, never the previewed
   * clock (design 61), so a grove's age is real time.
   */
  readonly plantedAtS: number;
}

export type GroveStage = 'seeded' | 'saplings' | 'grove' | 'mature' | 'stunted' | 'failed';

/** How far a planting has grown at a time. */
export interface GroveExtent {
  /** Radius the grove covers now, metres. */
  readonly radiusM: number;
  /** Share of the grove's plant sites that hold a living plant now, 0..1. */
  readonly density: number;
  /** The radius this planting can ever reach here, metres. */
  readonly limitRadiusM: number;
  /** Seconds since planting (0 before it). */
  readonly ageS: number;
  readonly stage: GroveStage;
}
