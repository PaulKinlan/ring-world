// Defensive edge-case guards for @arcward/worldgen terrain modules (#1644): nullish/bad
// RingContext, degenerate dimensions, non-function height samplers, NaN material/height
// inputs, wrong-type WASM buffers, and WebAssembly-absent environments. Valid finite inputs
// remain bit-for-bit identical (covered by golden.test.ts, wasm.test.ts, wasm-scalar.test.ts).
import {
  type GenJob,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileKey,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { groundFor, groundFromHeight } from './ground.ts';
import { jobHandler } from './job.ts';
import {
  classifyMaterialAtSnowLine,
  evalBaseHeightNormalised,
  evalBaseHeightNormalisedTs,
} from './layers.ts';
import { raycastGround } from './raycast.ts';
import { generateTile } from './tile.ts';
import {
  classifyTileMaterialsWasm,
  fillTileBaseHeightsWasm,
  seedTerrainKernelWasmModule,
} from './wasm/runtime.ts';
import { evalBaseHeightScalarWasm, seedTerrainScalarWasmModule } from './wasm/scalar-runtime.ts';

const { spec } = ringSpecFromName('terrain-guards', presets.small);
const ctx = ringContext(spec);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('worldgen terrain defensive guards (#1644)', () => {
  it('raycastGround returns a finite miss on nullish ctx, missing ctx.spec, degenerate inv scales, or short dir', () => {
    for (const badCtx of [
      null,
      undefined,
      {},
      { ...ctx, spec: null },
      { ...ctx, invTilesAround0: Number.NaN },
      { ...ctx, invHalfWidthM: 0 },
    ]) {
      const hit = raycastGround(badCtx as never, { ts0: 0, s: 10, u: 0, h: 100 }, [0, 0, -1], 100);
      expect(hit.hit).toBe(false);
      expect(Number.isFinite(hit.pos.s)).toBe(true);
      expect(Number.isFinite(hit.distM)).toBe(true);
    }

    const shortDir = raycastGround(
      ctx,
      { ts0: 0, s: 10, u: 0, h: 100 },
      [0, -1] as unknown as readonly [number, number, number],
      100,
    );
    expect(shortDir.hit).toBe(false);
  });

  it('groundFor and groundFromHeight survive nullish RingContext, non-callable samplers, and extreme underground heights', () => {
    for (const badCtx of [null, undefined, {}, { ...ctx, spec: null }]) {
      const g = groundFor(badCtx as never);
      expect(g.heightAt(0, 0, 0)).toBe(0);
      const hit = g.sweepCapsule(
        { ts0: 0, s: 10, u: 0, h: 5 },
        { ts0: 0, s: 11, u: 0, h: 5 },
        0.35,
        1.8,
      );
      expect(Number.isFinite(hit.pos.s)).toBe(true);
    }

    const fnFallback = groundFromHeight(
      spec.circumferenceM,
      ctx.halfWidthM,
      null as never,
      undefined,
    );
    expect(fnFallback.heightAt(0, 0, 0)).toBe(0);
    const fnHit = fnFallback.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 2 },
      { ts0: 0, s: 11, u: 0, h: -2 },
      0.35,
      1.8,
    );
    expect(Number.isFinite(fnHit.pos.h)).toBe(true);
  });

  it('validates RingContext in evalBaseHeightNormalisedTs/generateTile and handles NaN height or slope in material classification', () => {
    const badInvCtx = { ...ctx, invTilesAround0: 0 };
    expect(() => evalBaseHeightNormalisedTs(badInvCtx, 0, 0, 0, TERRAIN_OCTAVES)).toThrow(
      RangeError,
    );
    expect(() => evalBaseHeightNormalised(badInvCtx, 0, 0, 0, TERRAIN_OCTAVES)).toThrow(RangeError);

    expect(() => generateTile({ ...ctx, provinceStyles: [] }, { level: 0, ts: 0, tu: 0 })).toThrow(
      RangeError,
    );
    expect(() => generateTile({ ...ctx, invHalfWidthM: 0 }, { level: 0, ts: 0, tu: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      jobHandler.handle(ctx, null as unknown as Extract<GenJob, { kind: 'genTile' }>),
    ).toThrow(RangeError);
    expect(() =>
      jobHandler.handle(ctx, { kind: 'genTile', key: null as unknown as TileKey } as Extract<
        GenJob,
        { kind: 'genTile' }
      >),
    ).toThrow(RangeError);

    expect(classifyMaterialAtSnowLine(ctx, Number.NaN, 0.1, 1100)).toBe(ctx.materialIds.water);
    expect(classifyMaterialAtSnowLine(ctx, 1500, Number.NaN, 1100)).toBe(ctx.materialIds.rock);
  });

  it('rejects wrong typed-array classes, negative tile coords, NaN province styles, and missing WebAssembly global in WASM runtimes', () => {
    const colTs0 = new Float64Array(TILE_HEIGHT_SAMPLES);
    const colS = new Float64Array(TILE_HEIGHT_SAMPLES);
    const plainArr = new Array<number>(TILE_HEIGHT_SAMPLES).fill(0);

    expect(
      fillTileBaseHeightsWasm(ctx, plainArr as unknown as Float64Array, colS, 0, 1, 12),
    ).toBeNull();
    expect(
      fillTileBaseHeightsWasm(ctx, colTs0, plainArr as unknown as Float64Array, 0, 1, 12),
    ).toBeNull();

    const negTs0 = new Float64Array(colTs0);
    negTs0[0] = -1;
    expect(fillTileBaseHeightsWasm(ctx, negTs0, colS, 0, 1, 12)).toBeNull();

    const nanCdf = new Float64Array(ctx.provinceCdf);
    nanCdf[0] = Number.NaN;
    expect(
      fillTileBaseHeightsWasm({ ...ctx, provinceCdf: nanCdf }, colTs0, colS, 0, 1, 12),
    ).toBeNull();
    expect(
      evalBaseHeightScalarWasm({ ...ctx, provinceCdf: nanCdf }, 0, 0, 0, TERRAIN_OCTAVES),
    ).toBeNull();
    expect(
      evalBaseHeightScalarWasm({ ...ctx, provinceStyles: null as never }, 0, 0, 0, TERRAIN_OCTAVES),
    ).toBeNull();

    const hCount = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mCount = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    const okH = new Float32Array(hCount);
    const okW = new Float32Array(mCount);
    const okOut = new Uint8Array(mCount);
    expect(
      classifyTileMaterialsWasm(
        ctx,
        new Float64Array(hCount) as unknown as Float32Array,
        okW,
        false,
        0,
        1,
        okOut,
      ),
    ).toBe(false);
    expect(
      classifyTileMaterialsWasm(
        ctx,
        okH,
        new Array<number>(mCount).fill(0) as unknown as Float32Array,
        true,
        0,
        1,
        okOut,
      ),
    ).toBe(false);
    expect(
      classifyTileMaterialsWasm(
        ctx,
        okH,
        okW,
        false,
        0,
        1,
        new Int8Array(mCount) as unknown as Uint8Array,
      ),
    ).toBe(false);
    expect(
      classifyTileMaterialsWasm(
        { ...ctx, materialIds: null as never },
        okH,
        okW,
        false,
        0,
        1,
        okOut,
      ),
    ).toBe(false);

    vi.stubGlobal('WebAssembly', undefined);
    expect(() => seedTerrainKernelWasmModule({} as WebAssembly.Module)).not.toThrow();
    expect(() => seedTerrainScalarWasmModule({} as WebAssembly.Module)).not.toThrow();
  });

  it('rejects array contexts/keys/positions, string ray dirs, and NaN sky ceilings cleanly', () => {
    expect(
      raycastGround([] as unknown as typeof ctx, { ts0: 0, s: 0, u: 0, h: 100 }, [0, 0, -1], 500)
        .hit,
    ).toBe(false);
    expect(
      raycastGround(
        ctx,
        [] as unknown as { ts0: number; s: number; u: number; h: number },
        [0, 0, -1],
        500,
      ).hit,
    ).toBe(false);
    expect(
      raycastGround(
        ctx,
        { ts0: 0, s: 0, u: 0, h: 1000 },
        '001' as unknown as readonly [number, number, number],
        500,
      ).hit,
    ).toBe(false);
    // NaN maxPossibleHeightM must not stall upward rays for 200k steps.
    const nanCeiling = raycastGround(
      { ...ctx, maxPossibleHeightM: Number.NaN },
      { ts0: 0, s: 0, u: 0, h: 10_000 },
      [0, 0, 1],
      10_000,
    );
    expect(nanCeiling.hit).toBe(false);

    expect(() => generateTile([] as unknown as typeof ctx, { level: 0, ts: 0, tu: 0 })).toThrow(
      RangeError,
    );
    expect(() => generateTile(ctx, [] as unknown as TileKey)).toThrow(RangeError);

    const gArr = groundFor([] as unknown as typeof ctx);
    expect(gArr.heightAt(0, 0, 0)).toBe(0);
    const gValid = groundFor(ctx);
    const sweepBad = gValid.sweepCapsule(
      [] as unknown as { ts0: number; s: number; u: number; h: number },
      { ts0: 0, s: 1, u: 0, h: 10 },
      0.5,
      1.8,
    );
    expect(sweepBad.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
  });
});
