// Bit-exact WAT/WASM parity, binary size, TS fallback, and measureBudget benchmarks (#1492).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { generateWaterNetwork, generateWaterNetworkForCarve } from '../../network/network.ts';
import { provinceIdAt } from '../../network/province.ts';
import {
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  DOWN_NONE,
  DOWN_OUTFLOW,
  type WaterNetwork,
} from '../../network/tree.ts';
import {
  clearProvinceCarveCache,
  type ProvinceCarve,
  prepareProvince,
  provinceCarve,
} from '../prepare.ts';
import { CARVE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CARVE_WASM_MAX_N,
  disposeCarveWasmInstance,
  ensureBucketItemsCapacity,
  getWaterCarveWasmRuntime,
  hasWaterCarveWasmRuntime,
  setForceWaterCarveTsFallback,
} from './index.ts';

const wasmPath = join(dirname(fileURLToPath(import.meta.url)), 'carve-kernel.wasm');

function expectCarveEqual(a: ProvinceCarve, b: ProvinceCarve): void {
  expect(a.provinceId).toBe(b.provinceId);
  expect(a.originS).toBe(b.originS);
  expect(a.originU).toBe(b.originU);
  expect(a.cellM).toBe(b.cellM);
  expect(a.nx).toBe(b.nx);
  expect(a.ny).toBe(b.ny);
  expect(a.spanS).toBe(b.spanS);
  expect(a.count).toBe(b.count);
  expect(a.ax).toEqual(b.ax);
  expect(a.ay).toEqual(b.ay);
  expect(a.bx).toEqual(b.bx);
  expect(a.by).toEqual(b.by);
  expect(a.sa).toEqual(b.sa);
  expect(a.sb).toEqual(b.sb);
  expect(a.ha).toEqual(b.ha);
  expect(a.hb).toEqual(b.hb);
  expect(a.da).toEqual(b.da);
  expect(a.db).toEqual(b.db);
  expect(a.va).toEqual(b.va);
  expect(a.vb).toEqual(b.vb);
  expect(a.valley).toEqual(b.valley);
  expect(a.m1).toEqual(b.m1);
  expect(a.m2).toEqual(b.m2);
  expect(a.reach).toEqual(b.reach);
  expect(a.flags).toEqual(b.flags);
  expect(a.bucketStart).toEqual(b.bucketStart);
  expect(a.bucketItems).toEqual(b.bucketItems);
  expect(a.lakeIndex).toEqual(b.lakeIndex);
  expect(a.lakeLevel).toEqual(b.lakeLevel);
  expect(a.lakeDepth).toEqual(b.lakeDepth);
  expect(a.lakeDry).toEqual(b.lakeDry);
  expect(a.lakeNear).toEqual(b.lakeNear);
  expect(a.gullyDir).toEqual(b.gullyDir);
}

describe('worldgen water-carve WAT/WASM kernel (#1492)', () => {
  afterEach(() => {
    setForceWaterCarveTsFallback(false);
  });

  it('keeps binary strictly <= 4,096 B with zero external imports, matching bytes.ts, and synchronous load', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.from(bytes).toString('base64')).toBe(CARVE_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasWaterCarveWasmRuntime()).toBe(true);
  });

  it('matches TS prepareProvince and full generateWaterNetwork bit-for-bit across all 5 ring classes and seam provinces', () => {
    const presetList = [
      ['small', presets.small],
      ['orbital', presets.orbital],
      ['great', presets.great],
      ['bishop', presets.bishop],
      ['tuned', presets.tuned],
    ] as const;

    let outflowProvincesChecked = 0;

    for (const [name, preset] of presetList) {
      if (!preset) continue;
      const ctx = ringContext(ringSpecFromName(`carve-wasm-${name}`, preset).spec);
      const probeTs = [0, Math.floor(ctx.tilesAround0 / 3), ctx.tilesAround0 - 1];
      for (const ts0 of probeTs) {
        const pid = provinceIdAt(ctx, ts0, 0, ctx.halfWidthM * 0.15);
        const fullNet = generateWaterNetwork(ctx, pid);
        const carveNet = generateWaterNetworkForCarve(ctx, pid);
        if (fullNet.crossings.some((x) => x.dir === 1)) outflowProvincesChecked++;

        setForceWaterCarveTsFallback(false);
        clearProvinceCarveCache(ctx);
        const wasmFull = prepareProvince(ctx, fullNet);
        const wasmCarve = prepareProvince(ctx, carveNet);

        setForceWaterCarveTsFallback(true);
        clearProvinceCarveCache(ctx);
        const tsFull = prepareProvince(ctx, fullNet);
        const tsCarve = prepareProvince(ctx, carveNet);

        expectCarveEqual(wasmFull, tsFull);
        expectCarveEqual(wasmCarve, tsFull);
        expectCarveEqual(tsCarve, tsFull);
      }
    }

    expect(outflowProvincesChecked).toBeGreaterThan(0);
  });

  it('clamps prepareCellMasksAndActive bounds safely and matches TS on synthetic DOWN_OUTFLOW, lake, and sea cells', () => {
    const rt = getWaterCarveWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;

    // Non-positive lengths return 0 cleanly and clear outflowMeta[0].
    rt.outflowMeta[0] = 77;
    expect(rt.exports.prepareCellMasksAndActive(0)).toBe(0);
    expect(rt.outflowMeta[0]).toBe(0);
    rt.outflowMeta[0] = 99;
    expect(rt.exports.prepareCellMasksAndActive(-8)).toBe(0);
    expect(rt.outflowMeta[0]).toBe(0);

    // Oversized n clamps cleanly to CARVE_WASM_MAX_N without trapping.
    rt.netFlags.fill(0);
    rt.netDown.fill(DOWN_NONE);
    rt.lakeIndex.fill(12);
    expect(rt.exports.prepareCellMasksAndActive(CARVE_WASM_MAX_N + 500)).toBe(0);
    expect(rt.outflowMeta[0]).toBe(0);
    expect(rt.lakeIndex[CARVE_WASM_MAX_N - 1]).toBe(0xffff);

    // Synthetic 4x3 grid with outside, sea, lake, river, stream, and multiple DOWN_OUTFLOW cells.
    const small = presets.small;
    if (!small) throw new Error('missing small preset');
    const ctx = ringContext(ringSpecFromName('carve-wasm-synth', small).spec);
    const nx = 4;
    const ny = 3;
    const n = nx * ny;
    const flags = new Uint8Array(n);
    const down = new Uint8Array(n).fill(DOWN_NONE);
    const lakeIndex = new Uint16Array(n).fill(3); // non-lake cells must be masked to 0xffff
    const levelM = new Float32Array(n).fill(100);
    const dischargeM3s = new Float32Array(n);
    const widthM = new Float32Array(n);
    const depthM = new Float32Array(n);
    const speedMps = new Float32Array(n);

    // Cell 0: outside (flags = 0), Cell 1: sea, Cell 2: lake (idx 0) -> flows to river cell 6
    flags[1] = CELL_IN | CELL_SEA;
    flags[2] = CELL_IN | CELL_LAKE;
    lakeIndex[2] = 0;
    down[2] = 2; // south -> cell 6
    // Cell 5: land with DOWN_OUTFLOW (non-river), Cell 6: river with DOWN_OUTFLOW, Cell 7: dry stream -> cell 6
    flags[5] = CELL_IN;
    down[5] = DOWN_OUTFLOW;
    flags[6] = CELL_IN | CELL_RIVER;
    down[6] = DOWN_OUTFLOW;
    dischargeM3s[6] = 25;
    widthM[6] = 20;
    depthM[6] = 2.5;
    speedMps[6] = 1.4;
    flags[7] = CELL_IN | CELL_STREAM;
    down[7] = 4; // west -> cell 6
    dischargeM3s[7] = 2;
    widthM[7] = 5;
    depthM[7] = 0.8;
    speedMps[7] = 0.7;
    // Cell 9: land flowing east -> cell 10 (DOWN_NONE closed basin)
    flags[9] = CELL_IN;
    down[9] = 0;
    flags[10] = CELL_IN;
    down[10] = DOWN_NONE;

    const synthNet: WaterNetwork = {
      provinceId: 42,
      originS: 1000,
      originU: -500,
      cellM: 1024,
      nx,
      ny,
      rainMm: 900,
      dry: false,
      terminal: false,
      flags,
      down,
      groundM: new Float32Array(0),
      levelM,
      dischargeM3s,
      widthM,
      depthM,
      speedMps,
      lakeIndex,
      crossings: [
        {
          from: 42,
          to: 43,
          sM: 1000 + 3.8 * 1024,
          uM: -500 + 2.7 * 1024,
          heightM: 88,
          dischargeM3s: 30,
          ephemeral: false,
          dir: 1,
          cell: 6,
        },
      ],
      lakes: [
        {
          levelM: 102,
          areaM2: 1024 * 1024,
          maxDepthM: 12,
          outletCell: 2,
          cellCount: 1,
          flags: 0,
          polygon: new Float32Array(0),
        },
      ],
      features: [],
    };

    setForceWaterCarveTsFallback(false);
    const wasmOut = prepareProvince(ctx, synthNet);
    setForceWaterCarveTsFallback(true);
    const tsOut = prepareProvince(ctx, synthNet);
    setForceWaterCarveTsFallback(false);

    expectCarveEqual(wasmOut, tsOut);
    expect(wasmOut.gullyDir[0]).toBe(255);
    expect(wasmOut.gullyDir[1]).toBe(255);
    expect(wasmOut.gullyDir[2]).toBe(255);
    expect(wasmOut.gullyDir[5]).toBeLessThan(8);
    expect(wasmOut.gullyDir[6]).toBeLessThan(8);
    expect(wasmOut.gullyDir[9]).toBe(0);
    expect(wasmOut.gullyDir[10]).toBe(255);
    expect(wasmOut.lakeIndex[2]).toBe(0);
    expect(wasmOut.lakeIndex[5]).toBe(0xffff);
  });

  it('accelerates prepareProvince and cold provinceCarve across great and small rings via measureBudget', async () => {
    const great = presets.great;
    const small = presets.small;
    if (!great || !small) throw new Error('missing presets');

    const greatCtx = ringContext(ringSpecFromName('amber-arc-carve', great).spec);
    const greatPid = provinceIdAt(
      greatCtx,
      Math.floor(greatCtx.tilesAround0 / 4),
      0,
      greatCtx.halfWidthM * 0.2,
    );
    const greatNet = generateWaterNetworkForCarve(greatCtx, greatPid);

    const ITERS = 20;
    setForceWaterCarveTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          prepareProvince(greatCtx, greatNet);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );

    setForceWaterCarveTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          prepareProvince(greatCtx, greatNet);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    setForceWaterCarveTsFallback(false);

    const wasmPerMs = wasmRes.normalisedMs / ITERS;
    const tsPerMs = tsRes.normalisedMs / ITERS;
    const speedup = tsPerMs / Math.max(1e-9, wasmPerMs);
    console.info(
      `[worldgen-water-carve-wasm] prepareProvince(${greatNet.nx}x${greatNet.ny}): WASM=${wasmPerMs.toFixed(3)} ms vs TS=${tsPerMs.toFixed(3)} ms (${speedup.toFixed(2)}x, factor=${wasmRes.runnerFactor.toFixed(2)})`,
    );
    // Rule-9 CI ceiling: stay well below 20 ms even on great rings.
    expect(wasmPerMs).toBeLessThan(20);

    // Cold provinceCarve on small ring (~166x180 lattices): full network + TS prep vs carve network + WASM prep.
    const smallCtx = ringContext(ringSpecFromName('small-carve-bench', small).spec);
    const smallPids: number[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < 40 && smallPids.length < 12; i++) {
      const pid = provinceIdAt(
        smallCtx,
        (i * 5) % smallCtx.tilesAround0,
        0,
        ((i % 5) - 2) * smallCtx.halfWidthM * 0.35,
      );
      if (!seen.has(pid)) {
        seen.add(pid);
        smallPids.push(pid);
      }
    }

    setForceWaterCarveTsFallback(false);
    const coldCarveRes = await measureBudget(
      () => {
        clearProvinceCarveCache(smallCtx);
        for (const pid of smallPids) {
          provinceCarve(smallCtx, pid);
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 10 },
    );
    const coldCarvePerMs = coldCarveRes.normalisedMs / smallPids.length;
    const sampleSmallNet = generateWaterNetworkForCarve(smallCtx, smallPids[0] as number);
    const smallPrepWasmRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          prepareProvince(smallCtx, sampleSmallNet);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    setForceWaterCarveTsFallback(true);
    const smallPrepTsRes = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          prepareProvince(smallCtx, sampleSmallNet);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    setForceWaterCarveTsFallback(false);

    const smallPrepWasmMs = smallPrepWasmRes.normalisedMs / ITERS;
    const smallPrepTsMs = smallPrepTsRes.normalisedMs / ITERS;
    console.info(
      `[worldgen-water-carve-wasm] small(${sampleSmallNet.nx}x${sampleSmallNet.ny}): prepareProvince WASM=${smallPrepWasmMs.toFixed(3)} ms vs TS=${smallPrepTsMs.toFixed(3)} ms (${(smallPrepTsMs / Math.max(1e-9, smallPrepWasmMs)).toFixed(2)}x) | cold provinceCarve=${coldCarvePerMs.toFixed(3)} ms/prov (factor=${coldCarveRes.runnerFactor.toFixed(2)})`,
    );
    // Rule-9 CI ceiling: cold provinceCarve stays well under 50 ms/prov even on slow runners.
    expect(coldCarvePerMs).toBeLessThan(50);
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

  it('disposes linear WASM memory without dropping compiled module and keeps bit-exact parity after re-instantiation', () => {
    const { spec } = ringSpecFromName('carve-dispose-test', presets.small);
    const ctx = ringContext(spec);
    const pid = provinceIdAt(ctx, 0, 0, ctx.halfWidthM * 0.15);
    const net = generateWaterNetworkForCarve(ctx, pid);

    const before = prepareProvince(ctx, net);
    const rt1 = getWaterCarveWasmRuntime();
    expect(rt1).not.toBeNull();

    disposeCarveWasmInstance();
    expect(hasWaterCarveWasmRuntime()).toBe(true);

    const after = prepareProvince(ctx, net);
    const rt2 = getWaterCarveWasmRuntime();
    expect(rt2).not.toBeNull();
    expect(rt2).not.toBe(rt1);
    expectCarveEqual(after, before);
  });

  it('matches TS bit-for-bit across odd/even segment tails, SIMD grid boundaries, and non-aliasing slabs (#6130)', () => {
    const small = presets.small;
    if (!small) throw new Error('missing small preset');
    const ctx = ringContext(ringSpecFromName('carve-simd-tails', small).spec);

    // Non-aligned dimensions (nx=19 => 8-cell SIMD + 3-col tail; ny=3 => 2 SIMD rows + 1 bottom row; n=57 => 3x16 + 9 tail)
    const configs = [
      { nx: 19, ny: 3, activeCols: [0, 7, 8, 9, 17, 18], lakeCols: [0, 8, 9, 18] },
      { nx: 17, ny: 2, activeCols: [1, 15, 16], lakeCols: [16] },
      { nx: 7, ny: 2, activeCols: [0, 2, 4, 6], lakeCols: [6] },
    ] as const;

    const snaps: ProvinceCarve[] = [];
    for (const cfg of configs) {
      const n = cfg.nx * cfg.ny;
      const flags = new Uint8Array(n);
      const down = new Uint8Array(n).fill(DOWN_NONE);
      const lakeIndex = new Uint16Array(n).fill(0xffff);
      const levelM = new Float32Array(n).fill(50);
      const dischargeM3s = new Float32Array(n);
      const widthM = new Float32Array(n);
      const depthM = new Float32Array(n);
      const speedMps = new Float32Array(n);

      // Odd number of river segments draining into a sink cell or lake on bottom row
      const sinkCell = (cfg.ny - 1) * cfg.nx + (cfg.nx - 1);
      flags[sinkCell] = CELL_IN | CELL_SEA;
      for (const col of cfg.activeCols) {
        const c = col;
        if (c === sinkCell) continue;
        flags[c] = CELL_IN | CELL_RIVER;
        down[c] = col + 1 < cfg.nx ? 0 : 2;
        levelM[c] = 60 + col;
        dischargeM3s[c] = 15 + col;
        widthM[c] = 12 + col * 0.5;
        depthM[c] = 1.5;
        speedMps[c] = 1.1;
      }
      for (const lcol of cfg.lakeCols) {
        const lc = (cfg.ny - 1) * cfg.nx + lcol;
        flags[lc] = CELL_IN | CELL_LAKE;
        lakeIndex[lc] = 0;
        down[lc] = DOWN_NONE;
      }

      const net: WaterNetwork = {
        provinceId: 100 + cfg.nx,
        originS: 500,
        originU: -250,
        cellM: 1024,
        nx: cfg.nx,
        ny: cfg.ny,
        rainMm: 800,
        dry: false,
        terminal: false,
        flags,
        down,
        groundM: new Float32Array(0),
        levelM,
        dischargeM3s,
        widthM,
        depthM,
        speedMps,
        lakeIndex,
        crossings: [],
        lakes: [
          {
            levelM: 55,
            areaM2: 1024 * 1024,
            maxDepthM: 10,
            outletCell: -1,
            cellCount: cfg.lakeCols.length,
            flags: 0,
            polygon: new Float32Array(0),
          },
        ],
        features: [],
      };

      setForceWaterCarveTsFallback(false);
      const wasmOut = prepareProvince(ctx, net);
      setForceWaterCarveTsFallback(true);
      const tsOut = prepareProvince(ctx, net);
      setForceWaterCarveTsFallback(false);
      expectCarveEqual(wasmOut, tsOut);
      snaps.push(wasmOut);
    }

    // Verify returned ProvinceCarve slabs do not alias WASM linear memory or each other.
    disposeCarveWasmInstance();
    expect(snaps[0]?.ax.length).toBe(snaps[0]?.count);
    expect(snaps[0]?.lakeNear.length).toBe(19 * 3);
    expect(snaps[1]?.lakeNear.length).toBe(17 * 2);
  });
});
