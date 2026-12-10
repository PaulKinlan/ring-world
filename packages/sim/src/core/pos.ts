// In-place position wrapping for sim: core's normalisePos, written back into the same object
// so hot paths allocate nothing when no wrap is needed.
import { floorMod, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import { CORE_WASM_MAX_BATCH, getCoreMathWasmRuntime } from './wasm/runtime.ts';

/** Pure-TS reference for `wrapPos`. */
export function wrapPosTs(pos: RingPos, circumferenceM: number): RingPos {
  if (
    !pos ||
    typeof pos !== 'object' ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return pos;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || !(tilesAround > 0)) {
    return pos;
  }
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
  ts0 = floorMod(ts0, tilesAround);
  if (s >= 0 && s < TILE_BASE_M) {
    pos.ts0 = ts0;
    pos.s = s;
    return pos;
  }
  if (!Number.isFinite(s) || Math.abs(s) >= circumferenceM) {
    s = floorMod(s, circumferenceM);
  }
  const p = normalisePos({ ts0, s, u: pos.u, h: pos.h }, circumferenceM);
  if (Number.isFinite(p.ts0) && Number.isFinite(p.s)) {
    pos.ts0 = p.ts0;
    pos.s = p.s;
  }
  return pos;
}

/** Brings `pos.s` into [0, 64) by carrying whole tiles into ts0, wrapping round the ring. */
export function wrapPos(pos: RingPos, circumferenceM: number): RingPos {
  if (
    !pos ||
    typeof pos !== 'object' ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return pos;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || !(tilesAround > 0)) {
    return pos;
  }
  if (
    pos.s >= 0 &&
    pos.s < TILE_BASE_M &&
    Number.isInteger(pos.ts0) &&
    pos.ts0 >= 0 &&
    pos.ts0 < tilesAround
  ) {
    return pos;
  }
  const rt = getCoreMathWasmRuntime();
  if (rt) {
    rt.exports.wrapPos(pos.ts0, pos.s, circumferenceM);
    pos.ts0 = rt.out0[0] ?? pos.ts0;
    pos.s = rt.out1[0] ?? pos.s;
    return pos;
  }
  return wrapPosTs(pos, circumferenceM);
}

/**
 * Wraps `count` `(ts0, s)` coordinate pairs in chunks up to 512 into caller typed arrays.
 * Returns the number of processed items.
 */
export function wrapPosBatch(
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  count: number,
  circumferenceM: number,
  outTs0: Float64Array,
  outS: Float64Array,
): number {
  if (!ts0s || !ss || !outTs0 || !outS) return 0;
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const n = Math.min(safeCount, ts0s.length, ss.length, outTs0.length, outS.length);
  if (n <= 0) return 0;
  const rt = getCoreMathWasmRuntime();
  if (rt) {
    const { exports, in0, in1, out0, out1 } = rt;
    for (let base = 0; base < n; base += CORE_WASM_MAX_BATCH) {
      const chunk = Math.min(CORE_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        in0[i] = ts0s[base + i] ?? Number.NaN;
        in1[i] = ss[base + i] ?? Number.NaN;
      }
      exports.wrapPosBatch(chunk, circumferenceM);
      outTs0.set(out0.subarray(0, chunk), base);
      outS.set(out1.subarray(0, chunk), base);
    }
    return n;
  }

  const scratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  for (let i = 0; i < n; i++) {
    scratch.ts0 = ts0s[i] ?? Number.NaN;
    scratch.s = ss[i] ?? Number.NaN;
    wrapPosTs(scratch, circumferenceM);
    outTs0[i] = scratch.ts0;
    outS[i] = scratch.s;
  }
  return n;
}
