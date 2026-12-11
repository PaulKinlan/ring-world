// Planted groves (idea G6 seed carrying, design 56, task `contract-planted-groves`).
// A planting is plain data: which plant, where, when. The page owns the list today (local
// storage, one save per ring) and sends the whole list to the render worker with
// `setPlantings`, so planted trees can be drawn. Everything else (fit, growth, which plants
// stand in a tile) is a pure function of the record and a time, in `@arcward/worldgen`.
import type { RingPos, TileKey } from './coords.ts';
import type { RingKey } from './ring-spec.ts';

/** Where on the ring floor: `RingPos` without the height. */
export type GrovePos = Pick<RingPos, 'ts0' | 's' | 'u'>;

/** A planting record: what the player creates when they plant seeds. */
export interface Planting {
  /** Unique among a player's plantings; seeds where each plant of the grove stands. */
  readonly id: string;
  /** Index into `plantSpecies()` (`@arcward/content`). */
  readonly speciesIndex: number;
  readonly pos: GrovePos;
  /**
   * Ring time of planting, seconds: `ringTimeS` from the sim clock, never the previewed
   * clock (design 61), so a grove's age is real time.
   */
  readonly plantedAtS: number;
}

/** Most plantings one ring holds, and so the most one `setPlantings` carries (design 56). */
export const MAX_PLANTINGS_PER_RING = 256;

/**
 * Furthest a planted grove can ever reach from its centre, metres: a hard limit, whatever the
 * fit or age. A plant tile farther than this from every planting never changes. Equal to
 * `GROVE_MAX_RADIUS_M` in `@arcward/worldgen` (its test holds them together).
 */
export const GROVE_REACH_M = 96;

/** Payload of `setPlantings` (main -> render). */
export interface PlantingsUpdate {
  readonly ringKey: RingKey;
  /** The whole list, at most `MAX_PLANTINGS_PER_RING` records. */
  readonly plantings: readonly Planting[];
  /**
   * Ring time to grow the groves to, seconds. Real ring time, never the Time panel's
   * previewed clock; the Seeds panel's look-ahead may send a later time on purpose.
   */
  readonly ringTimeS: number;
}

/**
 * Worldgen job (render -> worldgen): the plant tile `key` with the planted groves `plantings`
 * grown to ring time `timeS` laid over the wild plants. Resolves to the same `plants` result
 * as `genPlants`. Render sends it instead of `genPlants` only for tiles a planting can reach,
 * with only those plantings.
 */
export interface GrovePlantsJob {
  kind: 'genGrovePlants';
  ringKey: RingKey;
  key: TileKey;
  plantings: readonly Planting[];
  timeS: number;
}

/**
 * The first `MAX_PLANTINGS_PER_RING` plantings, in order: what a sender puts in
 * `setPlantings`. Returns the same array when it is already within the cap.
 */
export function capPlantings(plantings: readonly Planting[]): readonly Planting[] {
  return plantings.length <= MAX_PLANTINGS_PER_RING
    ? plantings
    : plantings.slice(0, MAX_PLANTINGS_PER_RING);
}
