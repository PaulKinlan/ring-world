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
  ctxRef: WeakRef<RingContext> | null;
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
 * Release references held by a reusable `CarveSet` (the active `RingContext`, gathered
 * provinces, and fine-carve block grid) so ring switches never pin previous rings.
 */
export function clearCarveSet(set: CarveSet | null | undefined): void {
  if (!set) return;
  set.ctx = null;
  set.provinces.length = 0;
  set.fineGrid = null;
  const grid = set.fineGridBuf;
  grid.cols = 0;
  grid.rows = 0;
  grid.hasSegments = false;
  grid.hasLakes = false;
  grid.blocks.length = 0;
}

/**
 * Creates a 16-slot (`4x4` block torus) cache of `CarveSet`s keyed by `(ctx, ts0, floor(u / 64))`.
 * Slots allocate lazily on first use, clear prior rings via `WeakRef` on context switch, and
 * reset `ctxRef = null` before `gatherBlock` so exceptions never alias partial data.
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
  clearSet: (set: CarveSet) => void = clearCarveSet,
): PointBlockCache {
  const slots: Array<CacheSlot | undefined> = new Array(CACHE_SLOTS);
  let lastCtxRef: WeakRef<RingContext> | null = null;

  function reset(): void {
    lastCtxRef = null;
    for (let i = 0; i < CACHE_SLOTS; i++) {
      const slot = slots[i];
      if (!slot) continue;
      slot.ctxRef = null;
      clearSet(slot.set);
    }
  }

  return {
    get(ctx: RingContext, ts0: number, u: number): CarveSet {
      let activeRef = lastCtxRef;
      if (activeRef === null || activeRef.deref() !== ctx) {
        if (activeRef !== null) reset();
        activeRef = new WeakRef(ctx);
        lastCtxRef = activeRef;
      }
      const ub = Math.floor(u / POINT_BLOCK_M);
      const nTs0 = ts0 === 0 ? 0 : ts0;
      const nUb = ub === 0 ? 0 : ub;
      const idx = (mod4Safe(nTs0) << 2) | mod4Safe(nUb);
      let slot = slots[idx];
      if (!slot) {
        slot = { ctxRef: null, ts0: Number.NaN, ub: Number.NaN, set: createSet() };
        slots[idx] = slot;
      }
      if (slot.ctxRef?.deref() !== ctx || slot.ts0 !== nTs0 || slot.ub !== nUb) {
        slot.ctxRef = null;
        clearSet(slot.set);
        gatherBlock(
          ctx,
          nTs0 * POINT_BLOCK_M + POINT_BLOCK_M * 0.5,
          POINT_BLOCK_M * 0.5,
          nUb * POINT_BLOCK_M,
          (nUb + 1) * POINT_BLOCK_M,
          slot.set,
        );
        slot.ctxRef = activeRef;
        slot.ts0 = nTs0;
        slot.ub = nUb;
      }
      return slot.set;
    },

    reset,
  };
}
