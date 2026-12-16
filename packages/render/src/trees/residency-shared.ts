// Shared tree residency constants, O'Neill Option B glass-bay exclusion predicates, and quality configs.
import {
  floorMod,
  PLANT_TILE_LEVEL,
  type Quality,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tileEdgeM,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Edge length of a level-2 plant tile, metres (256 m). */
export const PLANT_TILE_EDGE_M = tileEdgeM(PLANT_TILE_LEVEL);
export const LEVEL0_PER_PLANT_TILE = 1 << PLANT_TILE_LEVEL;
/** Hard cap matching worldgen-plants (4,096 instances per 256 m tile). */
export const MAX_INSTANCES_PER_TILE = 4096;
export const PACKED_TREE_INSTANCE_U32S = 4;
export const PACKED_TREE_INSTANCE_BYTES = PACKED_TREE_INSTANCE_U32S * 4;
export const MAX_PACKED_TREE_SCALE = 16;

export const INV_TWO_PI = 1 / (Math.PI * 2);
export const TWO_PI = Math.PI * 2;
export const NEAR_KEEP_RADIUS_M = 512;
export const FAILURE_RETRY_MS = 2000;

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

/**
 * Number of O'Neill Option B `(land + window)` strip pairs for tree placement and culling.
 * Handles explicit `bands` (`6` -> `3` pairs, odd `3` -> `3` pairs) as well as defaulted
 * `ends: 'caps'` + `generator: 'oneill-banded-v1'` specs where `bands` is omitted (`3` pairs).
 * Returns `0` for open rings and Option A continuous-land cylinders.
 */
export function treeOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!isCappedCylinder(ring)) return 0;
  const rawBands = ring && 'bands' in ring ? ring.bands : undefined;
  if (
    rawBands === undefined &&
    ring &&
    'generator' in ring &&
    ring.generator === 'oneill-banded-v1'
  ) {
    return windowBandPairCount(DEFAULT_BANDED_STRIP);
  }
  return windowBandPairCount(ring);
}

/**
 * Multi-tile wrap-safe O'Neill Option B glass-bay predicate matching `oneill-banded-v1`
 * (`absS = pos.ts0 * TILE_BASE_M + pos.s`, wrapped over `ring.circumferenceM`).
 */
export function isTreePosInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const pairs = treeOneillBandPairCount(ring);
  if (pairs <= 0 || !ring) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    return false;
  }
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  const sNorm = floorMod(absS, C) / C;
  if (ring.bands === undefined && ring.generator === 'oneill-banded-v1') {
    return isOneillWindowStrip(DEFAULT_BANDED_STRIP, sNorm);
  }
  return isOneillWindowStrip(ring, sNorm);
}

/** Optional O'Neill Option B window-strip exclusion parameters for `packPlantTile`. */
export interface PlantOneillWindowFilter {
  readonly circumferenceM: number;
  readonly bandPairs: number;
}

/**
 * True when an entire circumferential span `[s0, s1]` lies strictly inside a single O'Neill
 * Option B transparent window strip (`p = fract(sNorm * bandPairs) >= 0.5`).
 */
export function isPlantSpanStrictlyInOneillWindow(
  s0: number,
  s1: number,
  circumferenceM: number,
  bandPairs: number,
): boolean {
  if (
    !Number.isFinite(bandPairs) ||
    bandPairs <= 0 ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(s0) ||
    !Number.isFinite(s1)
  ) {
    return false;
  }
  const span = s1 - s0;
  if (!(span >= 0)) return false;
  const stripWidthM = circumferenceM / (2 * bandPairs);
  if (span >= stripWidthM) return false;
  const p0 = floorMod((floorMod(s0, circumferenceM) / circumferenceM) * bandPairs, 1);
  const pSpan = (span / circumferenceM) * bandPairs;
  return p0 >= 0.5 && p0 + pSpan <= 1.0;
}

/**
 * True when an entire circumferential span `[s0, s1]` lies strictly inside a single O'Neill
 * Option B land strip (`p < 0.5`), or when Option B window strips are inactive (`bandPairs <= 0`).
 */
export function isPlantSpanStrictlyInOneillLand(
  s0: number,
  s1: number,
  circumferenceM: number,
  bandPairs: number,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return true;
  if (
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(s0) ||
    !Number.isFinite(s1)
  ) {
    return false;
  }
  const span = s1 - s0;
  if (!(span >= 0)) return false;
  const stripWidthM = circumferenceM / (2 * bandPairs);
  if (span >= stripWidthM) return false;
  const p0 = floorMod((floorMod(s0, circumferenceM) / circumferenceM) * bandPairs, 1);
  const pSpan = (span / circumferenceM) * bandPairs;
  return p0 < 0.5 && p0 + pSpan <= 0.5;
}

export interface TreeResidencyConfig {
  capacity: number;
  uploadBytesPerFrame: number;
  maxOutstanding: number;
}

/** Fixed pool capacity and upload cap sized so the full flying view wedge fits without thrashing. */
export function qualityTreeResidencyConfig(quality: Quality): TreeResidencyConfig {
  if (quality === 'high') {
    return {
      capacity: 512,
      uploadBytesPerFrame: 1024 * 1024,
      maxOutstanding: 128,
    };
  }
  return {
    capacity: 224,
    uploadBytesPerFrame: 384 * 1024,
    maxOutstanding: 64,
  };
}
