// Types for migration journeys (idea G8, design 58, task `worldgen-migration-journeys`). A
// journey is plain data: it crosses threads as a message and is stored with a joined journey.
import type { FeatureKind, FeatureRef, RingKey, RingPos } from '@arcward/core';

/** Feature flag for everything that shows a journey (design 58). */
export const FOLLOW_MIGRATION_FLAG = 'follow-migration' as const;

/** "With the herd" means within this distance of it (design 58: a couple of kilometres). */
export const JOURNEY_WITH_HERD_M = 2000;

/**
 * What a stage is. The first is always `wintering` (the lowlands the herd leaves in spring) and
 * the last `winter-refuge`; one in between is the `summer-grounds`. The others are named for
 * what is there: water on the way in (`crossing`), high ground (`pass`), or good forage
 * (`gathering`).
 */
export type JourneyStageKind =
  | 'wintering'
  | 'crossing'
  | 'pass'
  | 'gathering'
  | 'summer-grounds'
  | 'winter-refuge';

/** One named stop: where the herd stays, and when. */
export interface JourneyStage {
  readonly index: number;
  readonly kind: JourneyStageKind;
  /** Where the herd gathers (ground level, standable). */
  readonly pos: RingPos;
  /** The herd is here from `startS` to `endS`, ring time in seconds. */
  readonly startS: number;
  readonly endS: number;
  /** Name of the province style the place lies in. */
  readonly province: string;
  /** True when the way here from the stage before crosses water. */
  readonly crossesWater: boolean;
  /** The notable feature the herd gathers at, when there is one. */
  readonly feature?: FeatureRef;
  readonly featureKind?: FeatureKind;
  /** Seed for `@arcward/address`'s `featureName(kind, nameSeed)`. */
  readonly nameSeed?: number;
}

/** One lineage's migration for one year of a ring. */
export interface Journey {
  readonly v: 1;
  /** Unique within the ring: the year and the species. */
  readonly id: string;
  readonly ringKey: RingKey;
  /** Whole seasonal cycles since ring time 0; a year starts when spring starts. */
  readonly year: number;
  /** The species that travels: its id in the ring's tree of life and ecology grid. */
  readonly speciesId: string;
  readonly lineageIndex: number;
  /** The year this journey fills, ring time in seconds. `endS - startS` is `periodS`. */
  readonly startS: number;
  readonly endS: number;
  /** Length of the ring's year (one full cycle of seasons), seconds. */
  readonly periodS: number;
  /** For wrapping positions along the ring without a `RingSpec`. */
  readonly circumferenceM: number;
  /** How close counts as being with the herd, metres. */
  readonly withinM: number;
  /** In time order. The herd walks straight from each to the next between their windows. */
  readonly stages: readonly JourneyStage[];
}

/** Where the herd is. */
export interface JourneyHerd {
  /** Centre of the herd. Between stages `h` is blended from the stages: ask the ground. */
  readonly pos: RingPos;
  /** How far from the centre the animals range, metres: tight at a stage, strung out on the way. */
  readonly spreadM: number;
  /** The stage the herd is at, or -1 while it travels. */
  readonly stageIndex: number;
}

export interface MigrationJourneysOptions {
  /** Journeys start near here. Default: the ring's origin on the centre line (the landing ground). */
  readonly near?: RingPos;
  /** At most this many journeys, 1 or 2 (choice FM2). Default 2. */
  readonly maxJourneys?: number;
}
