// Computes the SeasonLook at the camera's place and time (`#5211`, Design 62).
// Pure worldgen read: never mutates sim state, never moves a clock, never writes storage.
import {
  createSeasonLook,
  floorMod,
  type RingPos,
  type RingSpec,
  type SeasonLook,
  TILE_BASE_M,
} from '@arcward/core';
import {
  createSeasonPlace,
  deriveSeasonCycle,
  type SeasonCycle,
  seasonLookInto,
  seasonPlaceInto,
} from '@arcward/worldgen';
import { sharedMainRingContext } from '../shared-ring-context.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;

const cycleCache = new WeakMap<RingSpec, SeasonCycle>();
const scratchPlace = createSeasonPlace();

function cachedCycle(spec: RingSpec): SeasonCycle {
  let cycle = cycleCache.get(spec);
  if (!cycle) {
    cycle = deriveSeasonCycle(spec);
    cycleCache.set(spec, cycle);
  }
  return cycle;
}

/** Converts a ring position to `(sNorm [0, 1), uNorm [-1, 1], groundM)` matching `weatherInto`. */
export function ringPosToSeasonCoords(
  spec: RingSpec,
  pos: Readonly<RingPos>,
): readonly [number, number, number] {
  const ctx = sharedMainRingContext(spec);
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  const safeU = Number.isFinite(pos.u) ? pos.u : 0;
  const safeH = Number.isFinite(pos.h) ? pos.h : 0;

  let sNorm = 0;
  const tiles = ctx.tilesAround0;
  if (Number.isFinite(tiles) && tiles > 0) {
    const sum = safeTs0 + safeS * INV_TILE_BASE;
    const wrappedTiles = Number.isFinite(sum)
      ? floorMod(sum, tiles)
      : floorMod(floorMod(safeTs0, tiles) + floorMod(safeS * INV_TILE_BASE, tiles), tiles);
    const candidate = wrappedTiles * ctx.invTilesAround0;
    sNorm = Number.isFinite(candidate) && candidate >= 0 && candidate < 1 ? candidate : 0;
  }
  const uNorm = Math.max(-1, Math.min(1, safeU * ctx.invHalfWidthM));
  return [sNorm, uNorm, safeH];
}

/**
 * Samples the season look at `(spec, pos, timeS)` into `out` with zero steady-state allocations.
 */
export function sampleSeasonLookInto(
  spec: RingSpec,
  pos: Readonly<RingPos>,
  timeS: number,
  out: SeasonLook,
): SeasonLook {
  const ctx = sharedMainRingContext(spec);
  const cycle = cachedCycle(spec);
  const [sNorm, uNorm, groundM] = ringPosToSeasonCoords(spec, pos);
  seasonPlaceInto(ctx, sNorm, uNorm, groundM, scratchPlace);
  return seasonLookInto(cycle, timeS, scratchPlace, out);
}

/** Allocates and returns the season look at `(spec, pos, timeS)`. */
export function sampleSeasonLook(
  spec: RingSpec,
  pos: Readonly<RingPos>,
  timeS: number,
): SeasonLook {
  return sampleSeasonLookInto(spec, pos, timeS, createSeasonLook());
}
