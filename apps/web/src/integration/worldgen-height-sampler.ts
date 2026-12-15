// Real-terrain height sampler for render passes, fed by the lazily loaded render-worker
// worldgen surface (#6538; moved out of `worldgen-link.ts`). Until worldgen has loaded the
// sampler answers `NaN` (its existing "no answer" value); `worldgen-link.ts` only hands it to
// passes once worldgen is ready, so passes never see that window in practice.
import {
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingKey,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { RingContext, WorldGenerator } from '@arcward/worldgen';
import { lazyRenderWorldgen, type WorldgenSource } from './worldgen-lazy.ts';

/**
 * Polymorphic real-terrain height sampler matching both 3-arg `(ring, absS, uM)` and
 * 4-arg `(ring, ts0, sOffsetM, uM)` render-pass ground/height sampler contracts (follow-up to #3153).
 */
export type WorldgenHeightSampler = {
  (ring: RingSpec, absS: number, uM: number): number;
  (ring: RingSpec, ts0: number, sOffsetM: number, uM: number): number;
};
export interface WorldgenHeightSamplerHandle {
  readonly sample: WorldgenHeightSampler;
  reset(): void;
}

/**
 * Lazily cached, allocation-free worldgen terrain height sampler for render passes.
 * Uses zero-carve `baseHeightAt` on `ring-v1` (avoiding synchronous D8 river-network stalls on
 * the render worker) and `generator.heightAt` on all pluggable non-default world generators.
 */
export function createWorldgenHeightSampler(
  source: WorldgenSource = lazyRenderWorldgen,
): WorldgenHeightSamplerHandle {
  let cachedRing: RingSpec | null = null;
  let cachedKey: RingKey | null = null;
  let cachedGenId: string | null = null;
  let cachedCtx: RingContext | null = null;
  let cachedGen: WorldGenerator | null = null;

  const sample: WorldgenHeightSampler = (
    ring: RingSpec,
    a: number,
    b: number,
    c?: number,
  ): number => {
    if (
      !ring ||
      !Number.isFinite(ring.circumferenceM) ||
      ring.circumferenceM <= 0 ||
      !Number.isFinite(ring.widthM) ||
      ring.widthM <= 0
    ) {
      return Number.NaN;
    }
    const wg = source.now();
    if (!wg) return Number.NaN;

    let ctx: RingContext;
    let gen: WorldGenerator;
    const reqGenId = ring.generator ?? DEFAULT_WORLD_GENERATOR;
    if (
      ring === cachedRing &&
      cachedGenId === reqGenId &&
      cachedCtx !== null &&
      cachedGen !== null
    ) {
      ctx = cachedCtx;
      gen = cachedGen;
    } else {
      const rk = ringKey(ring);
      if (
        rk === cachedKey &&
        cachedGenId === reqGenId &&
        cachedCtx !== null &&
        cachedGen !== null
      ) {
        cachedRing = ring;
        ctx = cachedCtx;
        gen = cachedGen;
      } else {
        ctx = wg.ringContext(ring);
        gen = wg.generatorForSpec(ring);
        cachedRing = ring;
        cachedKey = rk;
        cachedGenId = reqGenId;
        cachedCtx = ctx;
        cachedGen = gen;
      }
    }

    let ts0: number;
    let sOff: number;
    let uM: number;
    if (c === undefined) {
      if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
      const wrappedS = floorMod(a, ring.circumferenceM);
      ts0 = Math.floor(wrappedS / TILE_BASE_M);
      sOff = wrappedS - ts0 * TILE_BASE_M;
      uM = b;
    } else {
      if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return Number.NaN;
      ts0 = a;
      sOff = b;
      uM = c;
    }

    if (sOff < 0 || sOff >= TILE_BASE_M) {
      const carry = Math.floor(sOff / TILE_BASE_M);
      sOff -= carry * TILE_BASE_M;
      if (sOff >= TILE_BASE_M) {
        sOff = 0;
        ts0 += carry + 1;
      } else if (sOff < 0) {
        sOff = 0;
        ts0 += carry;
      } else {
        ts0 += carry;
      }
    }
    const tilesAround0 = ctx.tilesAround0;
    if (ts0 < 0 || ts0 >= tilesAround0) {
      ts0 = floorMod(ts0, tilesAround0);
    }

    return gen.id === DEFAULT_WORLD_GENERATOR
      ? wg.baseHeightAt(ctx, ts0, sOff, uM)
      : gen.heightAt(ctx, ts0, sOff, uM);
  };

  return {
    sample,
    reset() {
      cachedRing = null;
      cachedKey = null;
      cachedGenId = null;
      cachedCtx = null;
      cachedGen = null;
    },
  };
}
