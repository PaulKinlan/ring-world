// Shared constants, contracts, and coordinate wrap helper for river/lake valley carving.
import type { RingContext } from '../../context/ring-context.ts';
import { createFineCarveGrid, type FineCarveGrid } from '../fine/carve.ts';
import type { ProvinceCarve } from './prepare.ts';

/** Banks stand at least this far above the water beside a channel, metres. */
export const BANK_M = 0.3;
/**
 * Inner face of a bank, metres per metre: under the 45 degree walkable limit, so a player can
 * step down into a river and climb back out (#374; it was 2, which the capsule took for a wall).
 */
export const BANK_INNER_SLOPE = 0.8;
/** Valley floor rise per metre from the channel edge, before it blends into the terrain. */
export const VALLEY_FLOOR_SLOPE = 0.08;
/** Outer face of a bank (levee), metres per metre. */
export const LEVEE_SLOPE = 0.6;
/** Used to sink a fading levee far below any ground (continuous, never chosen). */
export const SINK_M = 1e5;
/** Lake shores: rise from the waterline, and bed slope under the water (metres per metre). */
export const SHORE_SLOPE = 0.3;
export const LAKE_BED_SLOPE = 0.15;
/** Lake shore band kept exactly to the shore profile before blending back, share of a cell. */
export const SHORE_HOLD_SHARE = 0.15;
/** Width of the band beside a channel or lake inside which other banks are damped, metres. */
export const DAMP_MIN_M = 2;

/** Shoreline wobble: noise wavelength (share of a cell, capped), amplitude, fade near L = 0. */
export const SHORE_WAVE_SHARE = 0.3;
export const SHORE_WAVE_MAX_M = 400;
export const SHORE_NOISE_SHARE = 0.35;
export const SHORE_NOISE_FADE_L = 0.2;

/** What `carve*` reports about the water at the place (when asked). */
export interface WaterInfo {
  /** A `WATER_KIND_IDS` value. */
  kind: number;
  surfaceM: number;
  flowS: number;
  flowU: number;
}

export function emptyWaterInfo(): WaterInfo {
  return { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };
}

/**
 * The provinces whose water can reach a region, in ascending id order. Reused; filled by
 * `gatherRegion`. Each place then reads only its own lattice cell's bucket in each, so a
 * tile and a single place see the same segments in the same order.
 */
export interface CarveSet {
  ctx: RingContext | null;
  provinces: ProvinceCarve[];
  /** Non-null when gathered from the nested fine lattice; enables O(1) block and cross-block lake lookup. */
  fineGrid: FineCarveGrid | null;
  /** Reusable backing buffer for `fineGrid` so warm `gatherRegion` calls allocate nothing. */
  fineGridBuf: FineCarveGrid;
}

export function createCarveSet(): CarveSet {
  return { ctx: null, provinces: [], fineGrid: null, fineGridBuf: createFineCarveGrid() };
}

/** s relative to a province's lattice origin, on the same wrap as the lattice. */
export function relS(p: ProvinceCarve, sAbs: number, C: number): number {
  let r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) r -= C;
  else if (r < (p.spanS - C) * 0.5) r += C;
  return r;
}
