// Allocation-free per-sweep probe cache and region-gathered carve sampler for `ground.ts`
// (Design 64 auto-research iter #3, Refs #5376): preserves 0-ULP bit-exact parity.
import { type CapsuleHit, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { carveInSet, carvePoint, createCarveSet, gatherRegion } from '../water/carve/valley.ts';
import { evalBaseHeightNormalised } from './layers.ts';

const PROBE_CACHE_CAP = 128;
const PROBE_CACHE_MASK = PROBE_CACHE_CAP - 1;
const MAX_GATHER_SPAN_M = 256;

export type HeightSampler = (ts0: number, s: number, u: number) => number;

/**
 * Fixed-size 2-way associative `(ts0, s, u) -> z` float64 cache cleared in O(1) via generation
 * counter so vertical/repeated sweep probes skip redundant height evaluations with 0-ULP parity.
 */
export interface SweepProbeCache {
  readonly cachedNormalised: HeightSampler;
  readonly cachedWrapped: HeightSampler;
  beginSweep(): void;
}

export function createSweepProbeCache(
  sampleNormalised: HeightSampler,
  sampleWrapped: HeightSampler,
): SweepProbeCache {
  const gen = new Uint32Array(PROBE_CACHE_CAP);
  const kTs0 = new Float64Array(PROBE_CACHE_CAP);
  const kS = new Float64Array(PROBE_CACHE_CAP);
  const kU = new Float64Array(PROBE_CACHE_CAP);
  const valZ = new Float64Array(PROBE_CACHE_CAP);
  let sweepGen = 1;

  const lookupOrEval = (ts0: number, s: number, u: number, fn: HeightSampler): number => {
    const idx =
      (Math.imul((ts0 | 0) ^ ((s * 1024) | 0), 0x9e37_79b1) ^ ((u * 1024) | 0)) & PROBE_CACHE_MASK;
    const g = sweepGen;
    if (
      gen[idx] === g &&
      kTs0[idx] === ts0 &&
      kS[idx] === s &&
      kU[idx] === u &&
      (s !== 0 || Object.is(kS[idx], s)) &&
      (u !== 0 || Object.is(kU[idx], u))
    ) {
      return valZ[idx] as number;
    }
    const alt = idx ^ 1;
    if (
      gen[alt] === g &&
      kTs0[alt] === ts0 &&
      kS[alt] === s &&
      kU[alt] === u &&
      (s !== 0 || Object.is(kS[alt], s)) &&
      (u !== 0 || Object.is(kU[alt], u))
    ) {
      return valZ[alt] as number;
    }
    const z = fn(ts0, s, u);
    const dst = gen[idx] !== g ? idx : gen[alt] !== g ? alt : idx;
    gen[dst] = g;
    kTs0[dst] = ts0;
    kS[dst] = s;
    kU[dst] = u;
    valZ[dst] = z;
    return z;
  };

  return {
    beginSweep(): void {
      sweepGen = (sweepGen + 1) >>> 0;
      if (sweepGen === 0) {
        gen.fill(0);
        sweepGen = 1;
      }
    },
    cachedNormalised(ts0: number, s: number, u: number): number {
      return lookupOrEval(ts0, s, u, sampleNormalised);
    },
    cachedWrapped(ts0: number, s: number, u: number): number {
      return lookupOrEval(ts0, s, u, sampleWrapped);
    },
  };
}

export function computeRimBounds(
  origin: RingPos,
  destU: number,
  du: number,
  uLimit: number,
): { blocked?: CapsuleHit; tMax: number; rimNormal?: readonly [number, number, number] } {
  if (origin.u > uLimit && du >= 0) {
    return {
      blocked: {
        pos: { ts0: origin.ts0, s: origin.s, u: uLimit, h: origin.h },
        hitNormal: [0, -1, 0],
      },
      tMax: 0,
    };
  }
  if (origin.u < -uLimit && du <= 0) {
    return {
      blocked: {
        pos: { ts0: origin.ts0, s: origin.s, u: -uLimit, h: origin.h },
        hitNormal: [0, 1, 0],
      },
      tMax: 0,
    };
  }
  if (destU > uLimit && du > 0) {
    return { tMax: Math.max(0, (uLimit - origin.u) / du), rimNormal: [0, -1, 0] };
  }
  if (destU < -uLimit && du < 0) {
    return { tMax: Math.max(0, (-uLimit - origin.u) / du), rimNormal: [0, 1, 0] };
  }
  return { tMax: 1 };
}

export interface RingSweepSampler {
  readonly sampleNormalised: HeightSampler;
  readonly sampleWrapped: HeightSampler;
  beginSweep(start: RingPos, ds: number, du: number, radiusM: number): void;
  endSweep(): void;
}

/**
 * Gathers river/lake/gully carve contributors once per capsule sweep over `[from, to] +- radiusM`
 * instead of thrashing `carvePoint`'s 64 m block cache across tile/u boundaries.
 */
export function createRingSweepSampler(ctx: RingContext): RingSweepSampler {
  const tilesAround0 = ctx.tilesAround0;
  const halfTiles = tilesAround0 * 0.5;
  const sweepCarveSet = createCarveSet();
  let active = false;
  let emptyCarve = false;
  let boxTs0 = 0;
  let minSRel = 0;
  let maxSRel = 0;
  let minU = 0;
  let maxU = 0;

  const evalHeightAtNormalised = (ts0: number, s: number, u: number): number => {
    const uSafe = Number.isFinite(u) ? u : 0;
    const base = evalBaseHeightNormalised(ctx, ts0, s, uSafe, TERRAIN_OCTAVES);
    if (active && uSafe >= minU && uSafe <= maxU) {
      let dTile = ts0 - boxTs0;
      if (dTile > halfTiles) dTile -= tilesAround0;
      else if (dTile < -halfTiles) dTile += tilesAround0;
      const sRel = dTile * TILE_BASE_M + s;
      if (sRel >= minSRel && sRel <= maxSRel) {
        if (emptyCarve) return base;
        return carveInSet(sweepCarveSet, ts0 * TILE_BASE_M + s, uSafe, base, true, null);
      }
    }
    return carvePoint(ctx, ts0, s, uSafe, base, true, null);
  };

  const evalHeightWrapped = (ts0: number, s: number, u: number): number => {
    if (ts0 >= 0 && ts0 < tilesAround0 && Number.isInteger(ts0) && s >= 0 && s < TILE_BASE_M) {
      return evalHeightAtNormalised(ts0, s, u);
    }
    let nTs0 = Number.isFinite(ts0) ? ts0 : 0;
    let nS = Number.isFinite(s) ? s : 0;
    if (nS < 0 || nS >= TILE_BASE_M) {
      let carry = Math.floor(nS / TILE_BASE_M);
      nS -= carry * TILE_BASE_M;
      if (nS >= TILE_BASE_M) {
        nS = 0;
        carry += 1;
      } else if (nS < 0) {
        nS = 0;
      }
      if (carry < 0 || carry >= tilesAround0) carry = floorMod(carry, tilesAround0);
      if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
      nTs0 += carry;
    }
    if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
    return evalHeightAtNormalised(nTs0, nS, u);
  };

  return {
    sampleNormalised: evalHeightAtNormalised,
    sampleWrapped: evalHeightWrapped,
    beginSweep(start: RingPos, ds: number, du: number, radiusM: number): void {
      const margin = radiusM + 1.5;
      const sLo = Math.min(start.s, start.s + ds) - margin;
      const sHi = Math.max(start.s, start.s + ds) + margin;
      const uLo = Math.min(start.u, start.u + du) - margin;
      const uHi = Math.max(start.u, start.u + du) + margin;
      if (
        !Number.isFinite(sLo) ||
        !Number.isFinite(sHi) ||
        !Number.isFinite(uLo) ||
        !Number.isFinite(uHi) ||
        sHi - sLo > MAX_GATHER_SPAN_M ||
        uHi - uLo > MAX_GATHER_SPAN_M
      ) {
        active = false;
        return;
      }
      boxTs0 = start.ts0;
      minSRel = sLo;
      maxSRel = sHi;
      minU = uLo;
      maxU = uHi;
      gatherRegion(
        ctx,
        start.ts0 * TILE_BASE_M + (sLo + sHi) * 0.5,
        (sHi - sLo) * 0.5,
        uLo,
        uHi,
        sweepCarveSet,
      );
      emptyCarve = sweepCarveSet.provinces.length === 0 && sweepCarveSet.fineGrid === null;
      active = true;
    },
    endSweep(): void {
      active = false;
    },
  };
}
