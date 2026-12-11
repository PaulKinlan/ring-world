// The arch telescope's patch (idea G4, design 54, task `worldgen-telescope-patch`, #4930).
import type { RingKey } from '@arcward/core';

/** Feature flag of the arch telescope. */
export const TELESCOPE_FLAG = 'arch-telescope' as const;

/** A patch is this many texels along the ring and across it. */
export const TELESCOPE_PATCH_SIZE = 128;

/**
 * The widest level whose patch is cut from carved terrain tiles (rivers and lakes drawn).
 * Level 6 is 64 m a texel, an 8.2 km patch. Wider patches are sampled from the uncarved
 * terrain function, where a river is thinner than a texel.
 */
export const TELESCOPE_FINE_MAX_LEVEL = 6;

/** What covers the ground at a texel. Ids are stable: the eyepiece shader reads them. */
export const TELESCOPE_COVER = {
  /** Past the edge of the ring: nothing to draw. */
  offRing: 0,
  sea: 1,
  lake: 2,
  river: 3,
  sand: 4,
  /** Dry ground: grass country where the climate is too dry for it to close over. */
  dryland: 5,
  grass: 6,
  /** Wet ground: grass country where the climate lets forest close. */
  woodland: 7,
  rock: 8,
  snow: 9,
  /** Bare ring foundation. */
  foundation: 10,
  /** A material this list has no class for. */
  other: 11,
} as const;

export type TelescopeCoverName = keyof typeof TELESCOPE_COVER;

/** A place on the ring's surface: `RingPos` without the height. */
export interface TelescopePlace {
  ts0: number;
  s: number;
  u: number;
}

/** Where a patch sits: which texels it will have, before any of them is made. */
export interface TelescopeLayout {
  /** The ring's level 0 tile count round the ring, for the wrap. */
  tilesAround0: number;
  /** Texel spacing is 2 to the power `level` metres. Levels 0 to 12 are the terrain tile levels. */
  level: number;
  stepM: number;
  /** Metres the patch covers each way: `TELESCOPE_PATCH_SIZE * stepM`. */
  widthM: number;
  /** The place of texel (0, 0): the lowest s and the lowest u. Normalised. */
  origin: TelescopePlace;
  /** The place of texel (64, 64), the middle of the patch. Normalised. */
  centre: TelescopePlace;
  /** The middle of the patch in units of 64 texels: with `level`, the patch's identity. */
  blockS: number;
  blockU: number;
  /** True when the patch holds the whole square that was asked for. */
  covered: boolean;
}

/**
 * A small picture of one place on the ring, from the same functions as the ground.
 * Every array is row-major with rows across the ring: index `j * 128 + i`, `i` along s
 * (spinward), `j` along u. Texel (i, j) is at `telescopeTexelPos(patch, i, j)`.
 */
export interface TelescopePatch extends TelescopeLayout {
  ringKey: RingKey;
  size: typeof TELESCOPE_PATCH_SIZE;
  /** The width that was asked for; the patch covers at least this unless `covered` is false. */
  requestedWidthM: number;
  /** The ring time the cloud is for. */
  timeS: number;
  /** True when rivers and lakes are carved in (levels up to `TELESCOPE_FINE_MAX_LEVEL`). */
  carved: boolean;
  /** Ground height, metres above the datum. */
  heights: Float32Array;
  /** A `TELESCOPE_COVER` id per texel. */
  cover: Uint8Array;
  /** A `WATER_KIND_IDS` value per texel (0 is dry). */
  water: Uint8Array;
  /** Cloud cover at `timeS`, 0 to 255. */
  cloud: Uint8Array;
  /** RGBA8 linear albedo as the overview map has it; A is 255 on water. */
  albedo: Uint8Array;
  /** Lowest and highest ground on the ring inside the patch. */
  minHeightM: number;
  maxHeightM: number;
}

/** The worldgen worker job that makes a patch. A local type until `@arcward/core` names it. */
export interface TelescopePatchJob {
  kind: 'genTelescopePatch';
  ringKey: RingKey;
  centre: TelescopePlace;
  widthM: number;
  timeS: number;
}

export interface TelescopePatchResult {
  kind: 'telescopePatch';
  data: TelescopePatch;
}
