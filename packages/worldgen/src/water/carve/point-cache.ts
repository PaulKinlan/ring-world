// Direct-mapped 4x4 (16-slot) sliding-window CarveSet block cache for `carvePoint` (#5376).
// Eliminates 1-slot cache thrashing across 64 m tile seams during finite-difference surface
// normals (`ground.ts`), `sweepCapsule`, `raycastGround`, and `waterAt` without altering bits.
import { floorMod } from '@arcward/core';
import type { RingContext } from '../../context/ring-context.ts';
import type { CarveSet } from './valley.ts';

/** Block size in metres for single-place queries: one level-0 tile. */
export const POINT_BLOCK_M = 64;
const CACHE_SIDE = 4;
const CACHE_SLOTS = CACHE_SIDE * CACHE_SIDE;
const SAFE_BITMASK_LIMIT = 0x8000_0000;

interface CacheSlot {
  ctx: RingContext | null;
  ts0: number;
  ub: number;
  set: CarveSet;
}

export interface PointBlockCache {
  get(ctx: RingContext, ts0: number, u: number): CarveSet;
  reset(): void;
}

function mod4Safe(n: number): number {
  return n >= 0 && n < SAFE_BITMASK_LIMIT ? n & 3 : floorMod(n, CACHE_SIDE);
}

/**
 * Creates a 16-slot (`4x4` block torus) cache of `CarveSet`s keyed by `(ctx, ts0, floor(u / 64))`.
 * Slots allocate lazily on first use and reset `ctx = null` before `gatherBlock` so exceptions
 * never leave partial data aliased by a valid cache tag.
 */
export function createPointBlockCache(
  createSet: () => CarveSet,
  gatherBlock: (
    ctx: RingContext,
    sMid: number,
    halfS: number,
    u0: number,
    u1: number,
    set: CarveSet,
  ) => void,
): PointBlockCache {
  const slots: Array<CacheSlot | undefined> = new Array(CACHE_SLOTS);

  return {
    get(ctx: RingContext, ts0: number, u: number): CarveSet {
      const ub = Math.floor(u / POINT_BLOCK_M);
      const nTs0 = ts0 === 0 ? 0 : ts0;
      const nUb = ub === 0 ? 0 : ub;
      const idx = (mod4Safe(nTs0) << 2) | mod4Safe(nUb);
      let slot = slots[idx];
      if (!slot) {
        slot = { ctx: null, ts0: Number.NaN, ub: Number.NaN, set: createSet() };
        slots[idx] = slot;
      }
      if (slot.ctx !== ctx || slot.ts0 !== nTs0 || slot.ub !== nUb) {
        slot.ctx = null;
        gatherBlock(
          ctx,
          nTs0 * POINT_BLOCK_M + POINT_BLOCK_M * 0.5,
          POINT_BLOCK_M * 0.5,
          nUb * POINT_BLOCK_M,
          (nUb + 1) * POINT_BLOCK_M,
          slot.set,
        );
        slot.ctx = ctx;
        slot.ts0 = nTs0;
        slot.ub = nUb;
      }
      return slot.set;
    },

    reset(): void {
      for (let i = 0; i < CACHE_SLOTS; i++) {
        const slot = slots[i];
        if (slot) slot.ctx = null;
      }
    },
  };
}
