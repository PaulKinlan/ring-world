// In-place position wrapping for sim. Wraps core's normalisePos with one fix: a tiny
// negative s (say -1e-15) normalises to 64 - 1e-15, which rounds to exactly 64 and so
// leaves s outside [0, 64). TODO(core): fold this into normalisePos; reported to the
// core steward. Then this file becomes a one-line call.
import { normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';

/** Brings `pos.s` into [0, 64) by carrying whole tiles into ts0, wrapping round the ring. */
export function wrapPos(pos: RingPos, circumferenceM: number): RingPos {
  if (pos.s >= 0 && pos.s < TILE_BASE_M) return pos;
  const p = normalisePos(pos, circumferenceM);
  pos.ts0 = p.ts0;
  pos.s = p.s;
  if (pos.s >= TILE_BASE_M) {
    pos.s = 0;
    pos.ts0 = (pos.ts0 + 1) % (circumferenceM / TILE_BASE_M);
  }
  return pos;
}
