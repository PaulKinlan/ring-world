// Shared coordinates, constants, fast terrain/stencil evaluators, and naming seed helpers.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { evalBaseHeightNormalised, heightAt } from '../terrain/layers.ts';
import { evalBaseHeightAbsWasm, evalStencil8Wasm } from './wasm/runtime.ts';

export const EYE_HEIGHT_M = 1.7;
export const WALK_CELL_M = 256;
export const MAX_STANDABLE_SLOPE = 0.88; // < tan(45 deg) = 1.0 walkable limit with margin
export const SECTOR_ID_OFFSET = 1_000_000;
export const WALK_ROW_STRIDE = 40_960;

export const INV_TILE_BASE = 1 / TILE_BASE_M;
export const SLOPE_EPS_M = 0.5;
export const INV_TWO_SLOPE_EPS = 1 / (2 * SLOPE_EPS_M);
export const DRY_CLEARANCE_M = 0.08;
export const MAX_U_MARGIN_M = 2.0;

export const DIR8_COS = [1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2, 0, Math.SQRT1_2];
export const DIR8_SIN = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];
export const DIR4_COS = [1, 0, -1, 0];
export const DIR4_SIN = [0, 1, 0, -1];

export interface StandableProbe {
  readonly pos: RingPos;
  readonly absS: number;
  readonly slope: number;
  readonly matId: number;
  readonly maxAmpM: number;
  readonly ridgeWeight: number;
}

/** Normalise `(ts0, s, u, h)` safely without overflowing `ts0 * TILE_BASE_M` on large finite `ts0` or `s`. */
export function normaliseRingPos(ctx: RingContext, pos: RingPos): RingPos {
  if (!pos) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const safeU = Number.isFinite(pos.u) ? pos.u : 0;
  const safeH = Number.isFinite(pos.h) ? pos.h : 0;
  const tiles = ctx?.tilesAround0;
  const C = ctx?.spec?.circumferenceM;
  if (!Number.isFinite(tiles) || tiles <= 0 || !Number.isFinite(C) || C <= 0) {
    return { ts0: 0, s: 0, u: safeU, h: safeH };
  }
  const rawTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  let nTs0 = rawTs0 < 0 || rawTs0 >= tiles ? floorMod(rawTs0, tiles) : rawTs0;
  let nS = Number.isFinite(pos.s) ? pos.s : 0;
  if (!Number.isInteger(nTs0)) {
    const whole = Math.floor(nTs0);
    nS += (nTs0 - whole) * TILE_BASE_M;
    nTs0 = whole;
  }
  if (nS < 0 || nS >= TILE_BASE_M) {
    if (Math.abs(nS) >= C) {
      nS = floorMod(nS, C);
    }
    let carry = Math.floor(nS * INV_TILE_BASE);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    nTs0 += carry < 0 || carry >= tiles ? floorMod(carry, tiles) : carry;
  }
  if (nTs0 < 0 || nTs0 >= tiles) {
    nTs0 = floorMod(nTs0, tiles);
  }
  return { ts0: nTs0, s: nS, u: safeU, h: safeH };
}

/** Normalise absolute `(absS, u, h)` onto `[0, C) x [-halfW, halfW]` as a canonical `RingPos`. */
export function makeNormPos(ctx: RingContext, absS: number, u: number, h: number): RingPos {
  const safeU = Number.isFinite(u) ? u : 0;
  const safeH = Number.isFinite(h) ? h : 0;
  const C = ctx?.spec?.circumferenceM;
  const tiles = ctx?.tilesAround0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(tiles) || tiles <= 0) {
    return { ts0: 0, s: 0, u: safeU, h: safeH };
  }
  const safeAbsS = Number.isFinite(absS) ? absS : 0;
  const wrappedAbsS = safeAbsS >= 0 && safeAbsS < C ? safeAbsS : floorMod(safeAbsS, C);
  let ts0 = Math.floor(wrappedAbsS * INV_TILE_BASE);
  let s = wrappedAbsS - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= tiles) {
    ts0 = floorMod(ts0, tiles);
  }
  return { ts0, s, u: safeU, h: safeH };
}

/** Convert a `RingPos` to continuous `[0, C)` along-ring distance. */
export function posToAbsS(pos: RingPos): number {
  return pos.ts0 * TILE_BASE_M + pos.s;
}

/** Shortest signed cylindrical delta along `s` from `absA` to `absB`. */
export function shortestDeltaS(absA: number, absB: number, circumferenceM: number): number {
  if (
    !Number.isFinite(absA) ||
    !Number.isFinite(absB) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  let d = absB - absA;
  if (!Number.isFinite(d)) {
    d = floorMod(absB, circumferenceM) - floorMod(absA, circumferenceM);
  }
  const half = circumferenceM * 0.5;
  if (d > half) {
    d = d <= circumferenceM + half ? d - circumferenceM : floorMod(d + half, circumferenceM) - half;
  } else if (d < -half) {
    d =
      d >= -(circumferenceM + half)
        ? d + circumferenceM
        : floorMod(d + half, circumferenceM) - half;
  }
  return d;
}

/** Evaluate full-detail ground height at continuous absolute `(absS, u)`, safely wrapping `s`. */
export function heightAtAbs(ctx: RingContext, absS: number, u: number): number {
  const n = makeNormPos(ctx, absS, u, 0);
  return heightAt(ctx, n.ts0, n.s, n.u);
}

/** Pure-TS coarse base-terrain sample at continuous `(absS, u)`, clamped inside ring width. */
export function baseHeightAtAbsTs(
  ctx: RingContext,
  absS: number,
  u: number,
  octaveEnd: number,
): number {
  const C = ctx.spec.circumferenceM;
  const wrapped = absS >= 0 && absS < C ? absS : floorMod(absS, C);
  let ts0 = Math.floor(wrapped * INV_TILE_BASE);
  let s = wrapped - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= ctx.tilesAround0) {
    ts0 = floorMod(ts0, ctx.tilesAround0);
  }
  const uClamped = clamp(u, -ctx.halfWidthM, ctx.halfWidthM);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  if (customGen !== null) {
    return customGen.heightAt(ctx, ts0, s, uClamped);
  }
  return evalBaseHeightNormalised(ctx, ts0, s, uClamped, octaveEnd);
}

/** Fast coarse base-terrain sample at continuous `(absS, u)`, clamped inside ring width. */
export function baseHeightAtAbs(
  ctx: RingContext,
  absS: number,
  u: number,
  octaveEnd: number,
): number {
  if (resolveNonDefaultGenerator(ctx.spec) === null) {
    const wasmVal = evalBaseHeightAbsWasm(ctx, absS, u, octaveEnd);
    if (wasmVal !== null) return wasmVal;
  }
  return baseHeightAtAbsTs(ctx, absS, u, octaveEnd);
}

/**
 * Sample 8-neighbour stencil `(hE, hW, hN, hS, hNE, hNW, hSE, hSW)` around `(ps, pu)` at `spanM`,
 * using the synchronous WAT/WASM probe kernel when available and pure TS fallback otherwise.
 */
export function evalStencilHeightsInto(
  ctx: RingContext,
  ps: number,
  pu: number,
  spanM: number,
  octaveEnd: number,
  outHeights: Float64Array,
): void {
  if (!outHeights || outHeights.length < 8) {
    throw new RangeError(
      `evalStencilHeightsInto: outHeights length (${outHeights?.length ?? 0}) must be >= 8`,
    );
  }
  if (
    resolveNonDefaultGenerator(ctx.spec) === null &&
    evalStencil8Wasm(ctx, ps, pu, spanM, octaveEnd, outHeights)
  ) {
    return;
  }
  outHeights[0] = baseHeightAtAbsTs(ctx, ps + spanM, pu, octaveEnd);
  outHeights[1] = baseHeightAtAbsTs(ctx, ps - spanM, pu, octaveEnd);
  outHeights[2] = baseHeightAtAbsTs(ctx, ps, pu + spanM, octaveEnd);
  outHeights[3] = baseHeightAtAbsTs(ctx, ps, pu - spanM, octaveEnd);
  outHeights[4] = baseHeightAtAbsTs(ctx, ps + spanM, pu + spanM, octaveEnd);
  outHeights[5] = baseHeightAtAbsTs(ctx, ps - spanM, pu + spanM, octaveEnd);
  outHeights[6] = baseHeightAtAbsTs(ctx, ps + spanM, pu - spanM, octaveEnd);
  outHeights[7] = baseHeightAtAbsTs(ctx, ps - spanM, pu - spanM, octaveEnd);
}

/** Deterministic unsigned 32-bit `nameSeed` for `@arcward/address`'s `featureName(kind, nameSeed)`. */
export function computeNameSeed(baseSeed: number, ax: number, ay: number, kindId: number): number {
  const h = hash2(baseSeed ^ (kindId * 0x9e3779b9), ax | 0, ay | 0);
  return h >>> 0;
}
