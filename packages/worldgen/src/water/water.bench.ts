// Paired pure-JS/TS-first vs. WASM benchmark suite for `@arcward/worldgen` water, carving,
// fine sub-lattice, and water-network generation (#5637, Design 70).
//
// Specifically surfaces ROI + 96-page (6.0 MiB/worker, 36.0 MiB desktop) lifecycle cost on
// `carve-kernel.wasm`, plus `waterAt`, `gatherRegion`/`carveInSet`, `carvePoint` (hit & seam),
// `carveTileGridWasm`, and `generateWaterNetworkForCarve` against BUDGETS.
import { BUDGETS, type RingSpec, TILE_BASE_M, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import { provinceBlendAt, ringContext } from '../context/ring-context.ts';
import { setForceTerrainScalarTsFallback } from '../terrain/wasm/scalar-runtime.ts';
import { clearProvinceCarveCache, provinceCarve } from './carve/prepare.ts';
import { carveTileGridWasm, setForceTileCarveTsFallback } from './carve/tile-wasm/runtime.ts';
import {
  carveInSet,
  carvePoint,
  createCarveSet,
  emptyWaterInfo,
  gatherRegion,
} from './carve/valley.ts';
import { setForceWaterCarveTsFallback } from './carve/wasm/index.ts';
import { setWaterFineWasmFallbackForTest } from './fine/wasm/index.ts';
import { generateWaterNetworkForCarve } from './network/network.ts';
import { provinceIdOf, ringWaterGraph } from './network/province.ts';
import { setWaterFloodWasmDisabledForTest } from './network/wasm/flood.ts';
import { createWater } from './water-at.ts';

const BENCH_OPTS = { time: 45, warmupTime: 10 } as const;
const SMALL_SPEC: RingSpec = ringSpecFromSeed(0x2026_5637n, 'small', presets.small).spec;
const GREAT_SPEC: RingSpec = ringSpecFromSeed(0x2026_5638n, 'great', presets.great).spec;

let sink = 0;

function printWaterRow(
  label: string,
  tsUs: number,
  wasmUs: number,
  ramNote: string,
  budgetNote: string,
): void {
  const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
  const verdict =
    speedup < 1.35 ? 'JS_WINS_REVERT' : speedup < 2.5 ? 'CONSOLIDATE_SHARED' : 'WAT_KEEP';
  console.log(
    `worldgen-water\t${label.padEnd(26)}\tts ${tsUs.toFixed(1).padStart(8)} us\twasm ${wasmUs.toFixed(1).padStart(8)} us\t${speedup.toFixed(2).padStart(5)}x\t${ramNote.padEnd(16)}\t${budgetNote}\t-> ${verdict}`,
  );
}

test('water: waterAt, carvePoint (cached & seam), gatherRegion + carveInSet (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const ctx = ringContext(SMALL_SPEC);
  const water = createWater(ctx);
  const carveSet = createCarveSet();
  const info = emptyWaterInfo();
  const midTs0 = Math.floor(ctx.tilesAround0 * 0.25);
  const sAbsCenter = midTs0 * TILE_BASE_M + 12.5;
  const seamTs0 = ctx.tilesAround0 - 1;

  // Warm province caches before steady-state query measurement.
  sink += water.waterAt(midTs0, 12.5, 420).depthM;
  gatherRegion(ctx, sAbsCenter, 128, -512, 512, carveSet);

  let stepIdx = 0;
  try {
    const r = await bench.compare(
      bench('waterAt pure-ts', () => {
        setForceTerrainScalarTsFallback(true);
        setForceWaterCarveTsFallback(true);
        setWaterFineWasmFallbackForTest(true);
        const w = water.waterAt(midTs0, 12.5 + (stepIdx++ & 7) * 2.5, 420);
        sink += w.depthM;
      }),
      bench('waterAt wasm', () => {
        setForceTerrainScalarTsFallback(false);
        setForceWaterCarveTsFallback(false);
        setWaterFineWasmFallbackForTest(false);
        const w = water.waterAt(midTs0, 12.5 + (stepIdx++ & 7) * 2.5, 420);
        sink += w.depthM;
      }),
      bench('carvePoint same-block pure-ts', () => {
        setForceWaterCarveTsFallback(true);
        setWaterFineWasmFallbackForTest(true);
        sink += carvePoint(ctx, midTs0, 18.0, 250, 40.0, true, info);
      }),
      bench('carvePoint same-block wasm', () => {
        setForceWaterCarveTsFallback(false);
        setWaterFineWasmFallbackForTest(false);
        sink += carvePoint(ctx, midTs0, 18.0, 250, 40.0, true, info);
      }),
      bench('carvePoint seam-straddle', () => {
        setForceWaterCarveTsFallback(false);
        sink += carvePoint(ctx, seamTs0, 63.9, 180, 42.0, true, info);
      }),
      bench('gather+carveInSet64 pure-ts', () => {
        setForceWaterCarveTsFallback(true);
        setWaterFineWasmFallbackForTest(true);
        gatherRegion(ctx, sAbsCenter, 256, -512, 512, carveSet);
        for (let i = 0; i < 64; i++) {
          sink += carveInSet(carveSet, sAbsCenter + i * 8, (i - 32) * 16, 40, true, info);
        }
      }),
      bench('gather+carveInSet64 wasm', () => {
        setForceWaterCarveTsFallback(false);
        setWaterFineWasmFallbackForTest(false);
        gatherRegion(ctx, sAbsCenter, 256, -512, 512, carveSet);
        for (let i = 0; i < 64; i++) {
          sink += carveInSet(carveSet, sAbsCenter + i * 8, (i - 32) * 16, 40, true, info);
        }
      }),
      BENCH_OPTS,
    );

    printWaterRow(
      'water/waterAt',
      r.get('waterAt pure-ts').latency.mean * 1000,
      r.get('waterAt wasm').latency.mean * 1000,
      'carve-96pg',
      `budget=${BUDGETS.waterAtUs}us`,
    );
    printWaterRow(
      'water/carvePoint(hit)',
      r.get('carvePoint same-block pure-ts').latency.mean * 1000,
      r.get('carvePoint same-block wasm').latency.mean * 1000,
      'carve-96pg',
      'cache-hit',
    );
    printWaterRow(
      'water/gather+carve64',
      r.get('gather+carveInSet64 pure-ts').latency.mean * 1000,
      r.get('gather+carveInSet64 wasm').latency.mean * 1000,
      'carve-96pg',
      'tile-carve-64',
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceTerrainScalarTsFallback(false);
    setForceWaterCarveTsFallback(false);
    setWaterFineWasmFallbackForTest(false);
  }
});

test('water: cold provinceCarve (carve-kernel 96-page lifecycle), tile carve & water network (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const ctx = ringContext(SMALL_SPEC);
  const greatCtx = ringContext(GREAT_SPEC);
  ringWaterGraph(ctx);
  const midTs0 = Math.floor(ctx.tilesAround0 * 0.25);
  const pb = provinceBlendAt(ctx, midTs0, 12.5, 0);
  const provId = provinceIdOf(pb.cellS, pb.cellU);
  const gpb = provinceBlendAt(greatCtx, Math.floor(greatCtx.tilesAround0 * 0.25), 12.5, 0);
  const greatProvId = provinceIdOf(gpb.cellS, gpb.cellU);

  const tileSet = createCarveSet();
  const sAbs = Math.floor(ctx.tilesAround0 * 0.25) * TILE_BASE_M;
  gatherRegion(ctx, sAbs + 32, 64, -64, 64, tileSet);

  const colSAbs = new Float64Array(TILE_HEIGHT_SAMPLES);
  for (let i = 0; i < TILE_HEIGHT_SAMPLES; i++) colSAbs[i] = sAbs + (i - 1);
  const baseH = new Float64Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(45);
  const outHeights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);

  try {
    const r = await bench.compare(
      bench('provinceCarve(cold) pure-ts', () => {
        setForceWaterCarveTsFallback(true);
        clearProvinceCarveCache(ctx);
        sink += provinceCarve(ctx, provId).count;
      }),
      bench('provinceCarve(cold) wasm', () => {
        setForceWaterCarveTsFallback(false);
        clearProvinceCarveCache(ctx);
        sink += provinceCarve(ctx, provId).count;
      }),
      bench('carveTileGrid pure-ts', () => {
        setForceTileCarveTsFallback(true);
        const res = carveTileGridWasm(ctx, tileSet, colSAbs, -32, 1, baseH, true, outHeights);
        if (!res) {
          const info = emptyWaterInfo();
          for (let j = 0; j < TILE_HEIGHT_SAMPLES; j++) {
            for (let i = 0; i < TILE_HEIGHT_SAMPLES; i++) {
              const h = carveInSet(tileSet, colSAbs[i] ?? 0, -32 + j, 45, true, info);
              outHeights[j * TILE_HEIGHT_SAMPLES + i] = h;
              sink += h;
            }
          }
        }
      }),
      bench('carveTileGrid wasm', () => {
        setForceTileCarveTsFallback(false);
        const res = carveTileGridWasm(ctx, tileSet, colSAbs, -32, 1, baseH, true, outHeights);
        sink += res ? (outHeights[0] ?? 0) : 0;
      }),
      bench('waterNetwork(small) pure-ts', () => {
        setWaterFloodWasmDisabledForTest(true);
        const net = generateWaterNetworkForCarve(ctx, provId);
        sink += net.flags.length;
      }),
      bench('waterNetwork(small) wasm', () => {
        setWaterFloodWasmDisabledForTest(false);
        const net = generateWaterNetworkForCarve(ctx, provId);
        sink += net.flags.length;
      }),
      BENCH_OPTS,
    );

    printWaterRow(
      'water/provinceCarve-cold',
      r.get('provinceCarve(cold) pure-ts').latency.mean * 1000,
      r.get('provinceCarve(cold) wasm').latency.mean * 1000,
      '96pg=6.00MiB/w',
      'carve-kernel-roi',
    );
    printWaterRow(
      'water/carveTileGrid-67x67',
      r.get('carveTileGrid pure-ts').latency.mean * 1000,
      r.get('carveTileGrid wasm').latency.mean * 1000,
      'tile-carve-6pg',
      'tile-batch',
    );
    printWaterRow(
      'water/network(small)',
      r.get('waterNetwork(small) pure-ts').latency.mean * 1000,
      r.get('waterNetwork(small) wasm').latency.mean * 1000,
      'flood+net-wasm',
      `budget=${BUDGETS.waterNetworkMs * 1000}us`,
    );
    // Single-shot fine sublattice prepare check on great ring
    const f0 = Number(process.hrtime.bigint());
    clearProvinceCarveCache(greatCtx);
    const greatProv = provinceCarve(greatCtx, greatProvId);
    const f1 = Number(process.hrtime.bigint());
    console.log(
      `worldgen-water\tgreat provinceCarve cold=${((f1 - f0) / 1e6).toFixed(2)} ms (segs=${greatProv.count})`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceWaterCarveTsFallback(false);
    setForceTileCarveTsFallback(false);
    setWaterFloodWasmDisabledForTest(false);
  }
});
