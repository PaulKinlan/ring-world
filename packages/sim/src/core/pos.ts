// In-place position wrapping for sim: core's normalisePos, written back into the same object
// so hot paths allocate nothing when no wrap is needed.
import { normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';

/** Brings `pos.s` into [0, 64) by carrying whole tiles into ts0, wrapping round the ring. */
export function wrapPos(pos: RingPos, circumferenceM: number): RingPos {
  if (pos.s >= 0 && pos.s < TILE_BASE_M) return pos;
  const p = normalisePos(pos, circumferenceM);
  pos.ts0 = p.ts0;
  pos.s = p.s;
  return pos;
}
