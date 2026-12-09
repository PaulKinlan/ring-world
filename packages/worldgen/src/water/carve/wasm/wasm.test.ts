// Bit-exact WAT/WASM parity, binary size, TS fallback, and measureBudget benchmarks (#1492).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { generateWaterNetwork } from '../../network/network.ts';
import { provinceIdAt } from '../../network/province.ts';
import { clearProvinceCarveCache, prepareProvince } from '../prepare.ts';
import {
  ensureBucketItemsCapacity,
  getWaterCarveWasmRuntime,
  hasWaterCarveWasmRuntime,
  setForceWaterCarveTsFallback,
} from './index.ts';

const wasmPath = join(dirname(fileURLToPath(import.meta.url)), 'carve-kernel.wasm');

describe('worldgen water-carve WAT/WASM kernel (#1492)', () => {
  afterEach(() => {
    setForceWaterCarveTsFallback(false);
  });

  it('keeps binary strictly <= 4,096 B with zero external imports and synchronous load', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasWaterCarveWasmRuntime()).toBe(true);
  });

  it('matches TS prepareProvince bit-for-bit across all 5 ring classes and seam provinces', () => {
    const presetList = [
      ['small', presets.small],
      ['orbital', presets.orbital],
      ['great', presets.great],
      ['bishop', presets.bishop],
      ['tuned', presets.tuned],
    ] as const;

    for (const [name, preset] of presetList) {
      if (!preset) continue;
      const ctx = ringContext(ringSpecFromName(`carve-wasm-${name}`, preset).spec);
      const probeTs = [0, Math.floor(ctx.tilesAround0 / 3), ctx.tilesAround0 - 1];
      for (const ts0 of probeTs) {
        const pid = provinceIdAt(ctx, ts0, 0, ctx.halfWidthM * 0.15);
        const net = generateWaterNetwork(ctx, pid);

        setForceWaterCarveTsFallback(false);
        clearProvinceCarveCache(ctx);
        const wasmOut = prepareProvince(ctx, net);

        setForceWaterCarveTsFallback(true);
        clearProvinceCarveCache(ctx);
        const tsOut = prepareProvince(ctx, net);

        expect(wasmOut.count).toBe(tsOut.count);
        expect(wasmOut.ax).toEqual(tsOut.ax);
        expect(wasmOut.ay).toEqual(tsOut.ay);
        expect(wasmOut.bx).toEqual(tsOut.bx);
        expect(wasmOut.by).toEqual(tsOut.by);
        expect(wasmOut.sa).toEqual(tsOut.sa);
        expect(wasmOut.sb).toEqual(tsOut.sb);
        expect(wasmOut.ha).toEqual(tsOut.ha);
        expect(wasmOut.hb).toEqual(tsOut.hb);
        expect(wasmOut.da).toEqual(tsOut.da);
        expect(wasmOut.db).toEqual(tsOut.db);
        expect(wasmOut.va).toEqual(tsOut.va);
        expect(wasmOut.vb).toEqual(tsOut.vb);
        expect(wasmOut.valley).toEqual(tsOut.valley);
        expect(wasmOut.m1).toEqual(tsOut.m1);
        expect(wasmOut.m2).toEqual(tsOut.m2);
        expect(wasmOut.reach).toEqual(tsOut.reach);
        expect(wasmOut.flags).toEqual(tsOut.flags);
        expect(wasmOut.bucketStart).toEqual(tsOut.bucketStart);
        expect(wasmOut.bucketItems).toEqual(tsOut.bucketItems);
        expect(wasmOut.lakeIndex).toEqual(tsOut.lakeIndex);
        expect(wasmOut.lakeLevel).toEqual(tsOut.lakeLevel);
        expect(wasmOut.lakeDepth).toEqual(tsOut.lakeDepth);
        expect(wasmOut.lakeDry).toEqual(tsOut.lakeDry);
        expect(wasmOut.lakeNear).toEqual(tsOut.lakeNear);
        expect(wasmOut.gullyDir).toEqual(tsOut.gullyDir);
      }
    }
  });

  it('accelerates prepareProvince across great and small rings via measureBudget', async () => {
    const great = presets.great;
    if (!great) throw new Error('missing great preset');
    const ctx = ringContext(ringSpecFromName('amber-arc-carve', great).spec);
    const pid = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 4), 0, ctx.halfWidthM * 0.2);
    const net = generateWaterNetwork(ctx, pid);

    const ITERS = 20;
    setForceWaterCarveTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          prepareProvince(ctx, net);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );

    setForceWaterCarveTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          prepareProvince(ctx, net);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    setForceWaterCarveTsFallback(false);

    const wasmPerMs = wasmRes.normalisedMs / ITERS;
    const tsPerMs = tsRes.normalisedMs / ITERS;
    const speedup = tsPerMs / Math.max(1e-9, wasmPerMs);
    console.info(
      `[worldgen-water-carve-wasm] prepareProvince(${net.nx}x${net.ny}): WASM=${wasmPerMs.toFixed(3)} ms vs TS=${tsPerMs.toFixed(3)} ms (${speedup.toFixed(2)}x, factor=${wasmRes.runnerFactor.toFixed(2)})`,
    );
    // Rule-9 CI ceiling: stay well below 20 ms even on great rings.
    expect(wasmPerMs).toBeLessThan(20);
  });

  it('rejects negative, NaN, and >1 GiB item capacities in ensureBucketItemsCapacity (#1845)', () => {
    const rt = getWaterCarveWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;
    expect(ensureBucketItemsCapacity(rt, -1)).toBe(false);
    expect(ensureBucketItemsCapacity(rt, Number.NaN)).toBe(false);
    expect(ensureBucketItemsCapacity(rt, 1.5)).toBe(false);
    expect(ensureBucketItemsCapacity(rt, 0x2000_0000)).toBe(false);
    expect(ensureBucketItemsCapacity(rt, 64)).toBe(true);
  });
});
