// Types and limits for seed carrying in the sim (docs/tasks/sim-seed-carrying.md, design 56).
// A planting is a record; how its grove is doing is a function of time (`@arcward/worldgen`
// groves), so nothing here ticks. All times are ring time in seconds (`ringNowS` of the sim
// clock, design 61), never the previewed clock: a grove's age is real time.
import type { RingKey } from '@arcward/core';
import type {
  GroveFit,
  GroveLimitingFactor,
  GrovePos,
  GroveStage,
  Planting,
} from '@arcward/worldgen';

/** Snapshot format version for local saves. */
export const SEED_SNAPSHOT_VERSION = 1;
/**
 * Author label for plantings made in single-player. A label, not an identity: plantings in a
 * shared world must carry the server-issued one (#4859, design 40), so nothing here is sent
 * anywhere.
 */
export const SEED_AUTHOR_LOCAL = 'local';
export const SEED_AUTHOR_MAX_LENGTH = 64;

/** Seeds one gathering takes from a mature plant. */
export const SEEDS_PER_GATHER = 3;
/** Seeds of one plant the pouch holds, and seeds of all plants together. */
export const SEED_POUCH_MAX_PER_SPECIES = 12;
export const SEED_POUCH_MAX_TOTAL = 36;
/** How close to a plant the player must stand to gather from it, metres. */
export const SEED_REACH_M = 4;
/** A plant at or above this share of its full size is mature. Wild trees always are. */
export const SEED_MATURE_SCALE = 0.7;
/** Design 56: "a few plantings per player per day". Counted over the last 24 hours. */
export const MAX_PLANTINGS_PER_DAY = 3;
export const PLANTING_DAY_S = 86_400;
/** No planting within this distance of another, metres. */
export const PLANTING_MIN_SPACING_M = 32;
/** Planting records one ring's log holds. */
export const MAX_PLANTINGS_PER_RING = 256;

/** A planting record as the sim keeps it: the worldgen record plus who and in what order. */
export interface SeedPlanting extends Planting {
  /** The plant's content id, so a save survives the species list changing order. */
  readonly speciesId: string;
  readonly author: string;
  readonly seq: number;
}

/** One line of the seed pouch. */
export interface SeedPouchEntry {
  readonly speciesIndex: number;
  readonly speciesId: string;
  readonly count: number;
}

/** A plant within reach that seeds could come from. */
export interface SeedSource {
  readonly speciesIndex: number;
  readonly speciesId: string;
  /** Where the plant stands. */
  readonly pos: GrovePos;
  readonly distanceM: number;
  /** The plant's size against full size; wild trees are 0.75 to 1.25. */
  readonly scale: number;
  readonly mature: boolean;
  /** False when the plant belongs to a planted grove. */
  readonly wild: boolean;
}

export type SeedRejectReason =
  | 'invalid-pos'
  | 'invalid-time'
  | 'invalid-author'
  | 'unknown-plant'
  /** Nothing to gather from within reach of the place given. */
  | 'no-plant'
  /** The plant is still growing. */
  | 'not-mature'
  | 'pouch-full'
  /** No seeds of that plant in the pouch. */
  | 'no-seeds'
  | 'out-of-bounds'
  | 'under-water'
  /** Bare rock or the ring's foundation: nothing roots there. */
  | 'on-rock'
  /** Ground this plant never roots in (for example sand or snow). */
  | 'wrong-ground'
  /** Another planting is within 32 m. */
  | 'too-close'
  /** Three plantings in the last 24 hours already. */
  | 'daily-limit'
  | 'ring-full'
  | 'unknown-planting'
  /** Only the planter can remove a planting (design 56, SC3). */
  | 'not-yours';

export interface GatherOutcome {
  readonly ok: boolean;
  readonly reason?: SeedRejectReason;
  /** Seeds added to the pouch (may be fewer than `SEEDS_PER_GATHER` when it is nearly full). */
  readonly gathered: number;
  readonly source: SeedSource | null;
}

export interface PlantOutcome {
  readonly ok: boolean;
  readonly reason?: SeedRejectReason;
  readonly planting: SeedPlanting | null;
  /** How well the place suits the plant, when it got as far as being judged. */
  readonly fit: GroveFit | null;
}

/** What the survey tool says about a planting. */
export interface PlantingReadout {
  readonly planting: SeedPlanting;
  /** 0 to 1. */
  readonly fit: number;
  readonly limitingFactor: GroveLimitingFactor;
  readonly ageS: number;
  readonly stage: GroveStage;
  readonly radiusM: number;
  readonly limitRadiusM: number;
}

export interface SeedSnapshot {
  readonly version: typeof SEED_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  /** [speciesId, count], in species order. */
  readonly pouch: readonly (readonly [string, number])[];
  readonly plantings: readonly SeedSnapshotPlanting[];
}

export interface SeedSnapshotPlanting {
  readonly id: string;
  readonly speciesId: string;
  readonly pos: GrovePos;
  readonly plantedAtS: number;
  readonly author: string;
  readonly seq: number;
}

/** The calls that change a seed log, as data: a recorded session can be replayed. */
export type SeedOp =
  | { readonly op: 'gather'; readonly at: GrovePos; readonly nowS: number }
  | {
      readonly op: 'plant';
      readonly speciesIndex: number;
      readonly pos: GrovePos;
      readonly nowS: number;
      readonly author?: string;
    }
  | { readonly op: 'remove'; readonly id: string; readonly author?: string };
