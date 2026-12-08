// In-place position wrapping for sim: core's normalisePos, written back into the same object
// so hot paths allocate nothing when no wrap is needed.
import { floorMod, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';

/** Brings `pos.s` into [0, 64) by carrying whole tiles into ts0, wrapping round the ring. */
export function wrapPos(pos: RingPos, circumferenceM: number): RingPos {
  if (
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return pos;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (
    pos.s >= 0 &&
    pos.s < TILE_BASE_M &&
    Number.isInteger(pos.ts0) &&
    pos.ts0 >= 0 &&
    pos.ts0 < tilesAround
  ) {
    return pos;
  }
  let ts0 = pos.ts0;
  let s = pos.s;
  if (!Number.isInteger(ts0)) {
    const whole = Math.floor(ts0);
    s += (ts0 - whole) * TILE_BASE_M;
    ts0 = whole;
  }
  if (s >= 0 && s < TILE_BASE_M) {
    pos.ts0 = floorMod(ts0, tilesAround);
    pos.s = s;
    return pos;
  }
  const p = normalisePos({ ts0, s, u: pos.u, h: pos.h }, circumferenceM);
  pos.ts0 = p.ts0;
  pos.s = p.s;
  return pos;
}
