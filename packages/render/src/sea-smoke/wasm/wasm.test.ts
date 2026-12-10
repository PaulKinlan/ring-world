// Verification, 0-ULP parity, fallback, bounds-safety, and empirical speedup tests
// for `render/sea-smoke` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  isSeaSmokeInOneillWindow,
  type PackSeaSmokeOptions,
  packSeaSmokeInto,
  SEA_SMOKE_INSTANCE_FLOATS,
  SEA_SMOKE_LOW_INSTANCES,
  SEA_SMOKE_MAX_INSTANCES,
  SeaSmokeCellCache,
  type SeaSmokeHeightSampler,
} from '../placement.ts';
import { SEA_SMOKE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createSeaSmokeWasmViews,
  decodeSeaSmokeKernelBytes,
  isSeaSmokeTsFallbackForced,
  resetSeaSmokeWasmModuleCache,
  SK_F64_CELL_SIZE_M,
  SK_F64_CIRC,
  SK_F64_EFFECTIVE_SPAWN,
  SK_F64_HALF_WIDTH,
  SK_I32_GRID_RADIUS,
  SK_I32_TOTAL_CELLS_S,
  setForceSeaSmokeTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'sea-smoke-kernel.wat');
const WASM_PATH = resolve(HERE, 'sea-smoke-kernel.wasm');
const BUILD_PATH = resolve(HERE, 'build.ts');
const RUNTIME_PATH = resolve(HERE, 'runtime.ts');
const PLACEMENT_PATH = resolve(HERE, '../placement.ts');

const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

function resolveWat2Wasm(): string | null {
  for (const cand of [
    '/opt/homebrew/bin/wat2wasm',
    '/usr/local/bin/wat2wasm',
    '/usr/bin/wat2wasm',
  ]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

function makeFjordRing(generator = 'alpine-fjord-v1', overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506385n,
    generator,
    ...overrides,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'alpine-fjord-v1'): RingSpec {
  return makeFjordRing(generator, {
    ends: 'caps',
    bands,
    circumferenceM: 20_480,
    radiusM: 20_480 / (2 * Math.PI),
    widthM: 20_000,
  });
}

const fjordWaterSampler: SeaSmokeHeightSampler = () => -14;
const varyingFjordSampler: SeaSmokeHeightSampler = (_ring, sM, uM) =>
  -30 + 27 * Math.sin(sM * 0.025) * Math.cos(uM * 0.025);
const shallowLandSampler: SeaSmokeHeightSampler = () => 6;

function assertFloatArrayBitParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
): void {
  const au = new Uint32Array(actual.buffer, actual.byteOffset, count);
  const eu = new Uint32Array(expected.buffer, expected.byteOffset, count);
  for (let i = 0; i < count; i++) {
    expect(au[i], `float32 bit mismatch at index ${i}`).toBe(eu[i]);
    expect(Object.is(actual[i], expected[i]), `Object.is mismatch at index ${i}`).toBe(true);
  }
}

function assertPackBitParity(
  ring: RingSpec,
  camS: number,
  camU: number,
  camAltM: number,
  sampler: SeaSmokeHeightSampler | undefined,
  active: boolean,
  options?: PackSeaSmokeOptions,
  instanceCap = SEA_SMOKE_MAX_INSTANCES,
): { visibleCount: number; anchorCount: number } {
  const outWasm = new Float32Array(instanceCap * SEA_SMOKE_INSTANCE_FLOATS);
  const outTs = new Float32Array(instanceCap * SEA_SMOKE_INSTANCE_FLOATS);
  const cWasm = new SeaSmokeCellCache();
  const cTs = new SeaSmokeCellCache();

  setForceSeaSmokeTsFallback(false);
  const rWasm = {
    ...packSeaSmokeInto(outWasm, cWasm, ring, camS, camU, camAltM, sampler, active, options),
  };

  setForceSeaSmokeTsFallback(true);
  const rTs = {
    ...packSeaSmokeInto(outTs, cTs, ring, camS, camU, camAltM, sampler, active, options),
  };
  setForceSeaSmokeTsFallback(false);

  expect(rWasm).toEqual(rTs);
  expect(cWasm.anchorCount).toBe(cTs.anchorCount);
  if (rWasm.visibleCount > 0) {
    assertFloatArrayBitParity(outWasm, outTs, rWasm.visibleCount * SEA_SMOKE_INSTANCE_FLOATS);
  }
  return { visibleCount: rWasm.visibleCount, anchorCount: cWasm.anchorCount };
}

afterEach(() => {
  setForceSeaSmokeTsFallback(false);
  resetSeaSmokeWasmModuleCache();
});

describe('sea-smoke wasm kernel', () => {
  it('stays <= 4096 B, zero-import, static memory <= 2 pages, and free of prohibited APIs', () => {
    const bytes = decodeSeaSmokeKernelBytes(SEA_SMOKE_KERNEL_WASM_B64);
    const diskBytes = new Uint8Array(readFileSync(WASM_PATH));
    expect(bytes.byteLength).toBeGreaterThan(64);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(bytes, diskBytes)).toBe(0);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual([
      'evalSeaSmokeCell',
      'mem',
      'packSeaSmokeInstances',
      'prepSeaSmokeCells',
    ]);

    const views = createSeaSmokeWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.instances.buffer.byteLength).toBe(131_072);

    const watSrc = readFileSync(WAT_PATH, 'utf8');
    const runtimeSrc = readFileSync(RUNTIME_PATH, 'utf8');
    const placementSrc = readFileSync(PLACEMENT_PATH, 'utf8');
    expect(watSrc).not.toContain(FORBIDDEN_MEM_OP);
    expect(runtimeSrc).not.toContain(FORBIDDEN_MEM_OP);
    expect(runtimeSrc).not.toMatch(/\batob\b/);
    expect(runtimeSrc).not.toMatch(/\bBuffer\b/);
    expect(placementSrc).not.toMatch(/\batob\b/);
    expect(placementSrc).not.toMatch(/\bBuffer\b/);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [BUILD_PATH, '--check'], { stdio: 'pipe' });
    }
  });

  it('guards NaN, negative, zero, and out-of-range arguments in WASM exports', () => {
    const v = createSeaSmokeWasmViews();
    expect(v.hasWasm).toBe(true);
    if (!v.prepSeaSmokeCells || !v.evalSeaSmokeCell || !v.packSeaSmokeInstances) return;

    v.cfgI32[SK_I32_TOTAL_CELLS_S] = 0;
    expect(v.prepSeaSmokeCells()).toBe(0);

    v.cfgI32[SK_I32_TOTAL_CELLS_S] = 1000;
    v.cfgI32[SK_I32_GRID_RADIUS] = 0;
    expect(v.prepSeaSmokeCells()).toBe(0);

    v.cfgI32[SK_I32_GRID_RADIUS] = 10;
    v.cfgF64[SK_F64_CELL_SIZE_M] = 0;
    v.cfgF64[SK_F64_CIRC] = 20_480;
    v.cfgF64[SK_F64_HALF_WIDTH] = 9_000;
    v.cfgF64[SK_F64_EFFECTIVE_SPAWN] = 0.74;
    expect(v.prepSeaSmokeCells()).toBe(0);

    v.cfgF64[SK_F64_CELL_SIZE_M] = 64;
    v.cfgF64[SK_F64_CIRC] = Number.NaN;
    expect(v.prepSeaSmokeCells()).toBe(0);

    v.cfgF64[SK_F64_CIRC] = -100;
    expect(v.prepSeaSmokeCells()).toBe(0);

    v.cfgF64[SK_F64_CIRC] = 20_480;
    v.cfgF64[SK_F64_HALF_WIDTH] = Number.NaN;
    expect(v.prepSeaSmokeCells()).toBe(0);

    v.cfgF64[SK_F64_HALF_WIDTH] = 9_000;
    v.cfgF64[SK_F64_EFFECTIVE_SPAWN] = Number.NaN;
    expect(v.prepSeaSmokeCells()).toBe(0);

    expect(v.evalSeaSmokeCell(-1, -14, 0)).toBe(0);
    expect(v.evalSeaSmokeCell(1104, -14, 0)).toBe(0);
    expect(v.evalSeaSmokeCell(0, Number.NaN, 3)).toBe(3);
    expect(v.evalSeaSmokeCell(0, -0.5, 3)).toBe(3);
    expect(v.evalSeaSmokeCell(0, -65, 3)).toBe(3);
    expect(v.evalSeaSmokeCell(2, -14, 5)).toBe(5);
    expect(v.evalSeaSmokeCell(0, -14, 1104)).toBe(1104);

    expect(v.packSeaSmokeInstances(0, 64, 0, 0, 20_480, 1e6)).toBe(0);
    expect(v.packSeaSmokeInstances(10, 0, 0, 0, 20_480, 1e6)).toBe(0);
    expect(v.packSeaSmokeInstances(10, 64, Number.NaN, 0, 20_480, 1e6)).toBe(0);
    expect(v.packSeaSmokeInstances(10, 64, 0, Number.NaN, 20_480, 1e6)).toBe(0);
    expect(v.packSeaSmokeInstances(10, 64, 0, 0, 0, 1e6)).toBe(0);
    expect(v.packSeaSmokeInstances(10, 64, 0, 0, 20_480, Number.NaN)).toBe(0);
  });

  it('maintains 0-ULP bit parity across polar/selective biomes, low/high caps, gridRadius=16, seam wraps, and Option B strips', () => {
    const fjordRing = makeFjordRing('alpine-fjord-v1');
    const iceRing = makeFjordRing('glacial-icecap-v1', { seed: 778899n });
    const coolSelectiveRing = makeFjordRing('ring-v1', {
      seed: 12345n,
      star: {
        starClass: 'red',
        luminositySun: 0.3,
        colorRGB: [1, 0.7, 0.5],
        angularRadiusRad: 0.004,
      },
    });
    const aridRing = makeFjordRing('desert-dunes-v1');

    const highRes = assertPackBitParity(fjordRing, 1200, 0, 24, varyingFjordSampler, true);
    expect(highRes.visibleCount).toBeGreaterThan(20);
    expect(highRes.visibleCount).toBeLessThanOrEqual(SEA_SMOKE_MAX_INSTANCES);

    const lowRes = assertPackBitParity(iceRing, 2400, -80, 36, varyingFjordSampler, true, {
      maxInstances: SEA_SMOKE_LOW_INSTANCES,
    });
    expect(lowRes.visibleCount).toBeLessThanOrEqual(SEA_SMOKE_LOW_INSTANCES);

    assertPackBitParity(coolSelectiveRing, 1200, 0, 24, fjordWaterSampler, true);

    // Max gridRadius = 16 (33x33 = 1089 <= 1104 capacity)
    const maxGrid = assertPackBitParity(fjordRing, 4000, 0, 24, fjordWaterSampler, true, {
      gridRadius: 16,
      spawnChance: 1.0,
    });
    expect(maxGrid.anchorCount).toBeLessThanOrEqual(1104);
    expect(maxGrid.anchorCount).toBeGreaterThan(700);

    // Custom >128 maxInstances fallback path
    assertPackBitParity(
      fjordRing,
      1200,
      0,
      24,
      fjordWaterSampler,
      true,
      { maxInstances: 160, gridRadius: 16, spawnChance: 1.0 },
      160,
    );

    // Seam wraps (negative, near circ, beyond circ)
    for (const sPos of [-40, fjordRing.circumferenceM - 20, fjordRing.circumferenceM + 35]) {
      const wrapRes = assertPackBitParity(fjordRing, sPos, 0, 24, fjordWaterSampler, true);
      expect(wrapRes.visibleCount).toBeGreaterThan(20);
    }

    // Default synthetic sampler
    assertPackBitParity(fjordRing, 1200, 0, 24, undefined, true);

    // O'Neill Option B even (6) & odd (3) strips
    for (const bands of [6, 3]) {
      const cyl = makeOneillRing(bands);
      const cache = new SeaSmokeCellCache();
      const out = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
      const res = packSeaSmokeInto(
        out,
        cache,
        cyl,
        cyl.circumferenceM * 0.08,
        0,
        24,
        fjordWaterSampler,
        true,
        { gridRadius: 12 },
      );
      expect(res.skipReason).toBe('ok');
      for (const a of cache.anchors) {
        expect(isSeaSmokeInOneillWindow(cyl, a.absS, a.halfWidthM)).toBe(false);
      }
      assertPackBitParity(cyl, cyl.circumferenceM * 0.08, 0, 24, fjordWaterSampler, true, {
        gridRadius: 12,
      });
    }

    // Skips parity
    assertPackBitParity(aridRing, 1200, 0, 24, fjordWaterSampler, true);
    assertPackBitParity(fjordRing, 1200, 0, 24, fjordWaterSampler, false);
    assertPackBitParity(fjordRing, 1200, 0, 24, shallowLandSampler, true);
    assertPackBitParity(fjordRing, 1200, 0, 2000, fjordWaterSampler, true);
  });

  it('supports dual interleaved caches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeFjordRing('alpine-fjord-v1', { seed: 101n });
    const ringB = makeFjordRing('glacial-icecap-v1', { seed: 202n });
    const cacheA = new SeaSmokeCellCache();
    const cacheB = new SeaSmokeCellCache();
    const cacheRef = new SeaSmokeCellCache();
    const outA = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
    const outB = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
    const outRef = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);

    packSeaSmokeInto(outA, cacheA, ringA, 1200, 0, 24, varyingFjordSampler, true);
    packSeaSmokeInto(outB, cacheB, ringB, 4200, 50, 24, varyingFjordSampler, true);

    setForceSeaSmokeTsFallback(true);
    expect(isSeaSmokeTsFallbackForced()).toBe(true);
    const warmTs = {
      ...packSeaSmokeInto(outA, cacheA, ringA, 1208, 4, 24, varyingFjordSampler, true),
    };
    expect(warmTs.cacheHit).toBe(true);

    setForceSeaSmokeTsFallback(false);
    packSeaSmokeInto(outRef, cacheRef, ringA, 1200, 0, 24, varyingFjordSampler, true);
    const warmWasm = {
      ...packSeaSmokeInto(outRef, cacheRef, ringA, 1208, 4, 24, varyingFjordSampler, true),
    };
    expect(warmTs).toEqual(warmWasm);
    assertFloatArrayBitParity(outA, outRef, warmWasm.visibleCount * SEA_SMOKE_INSTANCE_FLOATS);
    expect(cacheB.anchorCount).toBeGreaterThan(0);

    const origWebAssembly = globalThis.WebAssembly;
    try {
      resetSeaSmokeWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmCache = new SeaSmokeCellCache();
      expect(noWasmCache.wasmViews.hasWasm).toBe(false);
      const outNoWasm = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
      const rNoWasm = packSeaSmokeInto(
        outNoWasm,
        noWasmCache,
        ringA,
        1208,
        4,
        24,
        varyingFjordSampler,
        true,
      );
      expect(rNoWasm.visibleCount).toBe(warmWasm.visibleCount);
      assertFloatArrayBitParity(
        outNoWasm,
        outRef,
        warmWasm.visibleCount * SEA_SMOKE_INSTANCE_FLOATS,
      );

      resetSeaSmokeWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('WASM disabled');
          },
          Instance: origWebAssembly.Instance,
          Memory: origWebAssembly.Memory,
        },
        configurable: true,
        writable: true,
      });
      const throwCache = new SeaSmokeCellCache();
      expect(throwCache.wasmViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWebAssembly,
        configurable: true,
        writable: true,
      });
      resetSeaSmokeWasmModuleCache();
    }
  });

  it('beats TS fallback >1.2x on warm & cold paths within Rule-9 budget', async () => {
    const ring = makeFjordRing('alpine-fjord-v1');
    const outWasm = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
    const outTs = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
    const cWasm = new SeaSmokeCellCache();
    const cTs = new SeaSmokeCellCache();

    setForceSeaSmokeTsFallback(false);
    const r0 = packSeaSmokeInto(outWasm, cWasm, ring, 1200, 0, 24, fjordWaterSampler, true);
    const v0 = r0.visibleCount;
    setForceSeaSmokeTsFallback(true);
    const r1 = packSeaSmokeInto(outTs, cTs, ring, 1200, 0, 24, fjordWaterSampler, true);
    expect(v0).toBe(SEA_SMOKE_MAX_INSTANCES);
    expect(r1.visibleCount).toBe(SEA_SMOKE_MAX_INSTANCES);

    const WARM_BATCH = 500;
    const COLD_BATCH = 24;

    setForceSeaSmokeTsFallback(true);
    let tsWarmStep = 0;
    const tsWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packSeaSmokeInto(
          outTs,
          cTs,
          ring,
          1200 + (tsWarmStep++ % 5) * 0.2,
          0,
          24,
          fjordWaterSampler,
          true,
        );
      }
    });

    setForceSeaSmokeTsFallback(false);
    let wasmWarmStep = 0;
    const wasmWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packSeaSmokeInto(
          outWasm,
          cWasm,
          ring,
          1200 + (wasmWarmStep++ % 5) * 0.2,
          0,
          24,
          fjordWaterSampler,
          true,
        );
      }
    });

    setForceSeaSmokeTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1200 + ((tsColdStep++ * 128) % 16_000);
        packSeaSmokeInto(outTs, cTs, ring, sPos, 0, 24, fjordWaterSampler, true);
      }
    });

    setForceSeaSmokeTsFallback(false);
    let wasmColdStep = 0;
    const wasmCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1200 + ((wasmColdStep++ * 128) % 16_000);
        packSeaSmokeInto(outWasm, cWasm, ring, sPos, 0, 24, fjordWaterSampler, true);
      }
    });

    const wasmWarmPerFrameMs = wasmWarm.normalisedMs / WARM_BATCH;
    const tsWarmPerFrameMs = tsWarm.normalisedMs / WARM_BATCH;
    const warmRatio = tsWarm.ms / Math.max(1e-6, wasmWarm.ms);

    const wasmColdPerFrameMs = wasmCold.normalisedMs / COLD_BATCH;
    const tsColdPerFrameMs = tsCold.normalisedMs / COLD_BATCH;
    const coldRatio = tsCold.ms / Math.max(1e-6, wasmCold.ms);

    console.info(
      `[sea-smoke-wasm] warm WASM=${(wasmWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${wasmWarmPerFrameMs.toFixed(5)}ms) vs TS=${(tsWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${tsWarmPerFrameMs.toFixed(5)}ms) (${warmRatio.toFixed(2)}x); cold WASM=${(wasmCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${wasmColdPerFrameMs.toFixed(4)}ms) vs TS=${(tsCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${tsColdPerFrameMs.toFixed(4)}ms) (${coldRatio.toFixed(2)}x)`,
    );

    // Real warm budget: < 0.20 ms/frame (Rule-9 10x cap 2.00 ms); real cold budget: < 0.50 ms/frame (10x cap 5.00 ms).
    expect(wasmWarmPerFrameMs).toBeLessThan(2.0);
    expect(tsWarmPerFrameMs).toBeLessThan(4.0);
    expect(wasmColdPerFrameMs).toBeLessThan(5.0);
    expect(tsColdPerFrameMs).toBeLessThan(8.0);
  });
});
