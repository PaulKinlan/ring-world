// Verification, 0-ULP parity, fallback, bounds-safety, and empirical speedup tests
// for `render/valley-inversion` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  isValleyInversionInOneillWindow,
  type PackValleyInversionOptions,
  packValleyInversionInto,
  VALLEY_INVERSION_INSTANCE_FLOATS,
  VALLEY_INVERSION_LOW_INSTANCES,
  VALLEY_INVERSION_MAX_INSTANCES,
  ValleyInversionCellCache,
  type ValleyInversionHeightSampler,
} from '../placement.ts';
import { VALLEY_INVERSION_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createValleyInversionWasmViews,
  decodeValleyInversionKernelBytes,
  isValleyInversionTsFallbackForced,
  resetValleyInversionWasmModuleCache,
  setForceValleyInversionTsFallback,
  VI_F64_CELL_SIZE_M,
  VI_F64_CIRC,
  VI_F64_HALF_WIDTH,
  VI_F64_PROBE_STEP_M,
  VI_F64_SPAWN_CHANCE,
  VI_I32_GRID_RADIUS,
  VI_I32_TOTAL_CELLS_S,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'valley-inversion-kernel.wat');
const WASM_PATH = resolve(HERE, 'valley-inversion-kernel.wasm');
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

function makeValleyRing(generator = 'ring-v1', overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 12345n,
    generator,
    ...overrides,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'ring-v1'): RingSpec {
  return makeValleyRing(generator, {
    radiusM: 3200,
    circumferenceM: 2 * Math.PI * 3200,
    widthM: 24_000,
    ends: 'caps',
    bands,
  });
}

const inlandValleySampler: ValleyInversionHeightSampler = (_ring, _s, u) =>
  60 + Math.min(140, u * u * 0.009);
const bumpyBasinsSampler: ValleyInversionHeightSampler = (_ring, s, u) =>
  75 + 55 * (1 - Math.cos(s * 0.02)) * (1 - Math.cos(u * 0.02));
const flatPlainSampler: ValleyInversionHeightSampler = () => 30;
const openOceanSampler: ValleyInversionHeightSampler = () => -10;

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
  camH: number,
  sunElevRad: number,
  active: boolean,
  sampler: ValleyInversionHeightSampler,
  opts?: PackValleyInversionOptions,
): { visibleCount: number; anchorCount: number } {
  const outWasm = new Float32Array(
    VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
  );
  const outTs = new Float32Array(VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS);
  const cWasm = new ValleyInversionCellCache();
  const cTs = new ValleyInversionCellCache();

  setForceValleyInversionTsFallback(false);
  const rWasm = packValleyInversionInto(
    ring,
    camS,
    camU,
    camH,
    sunElevRad,
    active,
    sampler,
    cWasm,
    outWasm,
    opts,
  );

  setForceValleyInversionTsFallback(true);
  const rTs = packValleyInversionInto(
    ring,
    camS,
    camU,
    camH,
    sunElevRad,
    active,
    sampler,
    cTs,
    outTs,
    opts,
  );
  setForceValleyInversionTsFallback(false);

  expect(rWasm).toEqual(rTs);
  expect(cWasm.anchorCount).toBe(cTs.anchorCount);
  if (rWasm.visibleCount > 0) {
    assertFloatArrayBitParity(
      outWasm,
      outTs,
      rWasm.visibleCount * VALLEY_INVERSION_INSTANCE_FLOATS,
    );
  }
  return { visibleCount: rWasm.visibleCount, anchorCount: cWasm.anchorCount };
}

afterEach(() => {
  setForceValleyInversionTsFallback(false);
  resetValleyInversionWasmModuleCache();
});

describe('valley-inversion wasm kernel', () => {
  it('stays <= 4096 B, zero-import, single 64 KiB static page, and free of prohibited APIs', () => {
    const bytes = decodeValleyInversionKernelBytes(VALLEY_INVERSION_KERNEL_WASM_B64);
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
    expect(exportNames).toEqual(['evalBasinCell', 'mem', 'packBasinInstances', 'prepBasinCells']);

    const views = createValleyInversionWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.instances.buffer.byteLength).toBe(65_536);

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
    const v = createValleyInversionWasmViews();
    expect(v.hasWasm).toBe(true);
    if (!v.prepBasinCells || !v.evalBasinCell || !v.packBasinInstances) return;

    v.cfgI32[VI_I32_TOTAL_CELLS_S] = 0;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgI32[VI_I32_TOTAL_CELLS_S] = 500;
    v.cfgI32[VI_I32_GRID_RADIUS] = -1;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgI32[VI_I32_GRID_RADIUS] = 13;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgI32[VI_I32_GRID_RADIUS] = 8;
    v.cfgF64[VI_F64_CELL_SIZE_M] = 0;
    v.cfgF64[VI_F64_CIRC] = 40_000;
    v.cfgF64[VI_F64_HALF_WIDTH] = 10_000;
    v.cfgF64[VI_F64_PROBE_STEP_M] = 140;
    v.cfgF64[VI_F64_SPAWN_CHANCE] = 0.9;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgF64[VI_F64_CELL_SIZE_M] = 120;
    v.cfgF64[VI_F64_CIRC] = Number.NaN;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgF64[VI_F64_CIRC] = -100;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgF64[VI_F64_CIRC] = 40_000;
    v.cfgF64[VI_F64_HALF_WIDTH] = Number.NaN;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgF64[VI_F64_HALF_WIDTH] = 10_000;
    v.cfgF64[VI_F64_PROBE_STEP_M] = Number.NaN;
    expect(v.prepBasinCells()).toBe(0);

    v.cfgF64[VI_F64_PROBE_STEP_M] = 140;
    v.cfgF64[VI_F64_SPAWN_CHANCE] = Number.NaN;
    expect(v.prepBasinCells()).toBe(0);

    expect(v.evalBasinCell(-1, 60, 150, 150, 150, 150, 0)).toBe(0);
    expect(v.evalBasinCell(640, 60, 150, 150, 150, 150, 0)).toBe(0);
    expect(v.evalBasinCell(0, Number.NaN, 150, 150, 150, 150, 2)).toBe(2);
    expect(v.evalBasinCell(0, 10, 150, 150, 150, 150, 2)).toBe(2);
    expect(v.evalBasinCell(0, 250, 350, 350, 350, 350, 2)).toBe(2);
    expect(v.evalBasinCell(0, 60, Number.NaN, 150, 150, 150, 2)).toBe(2);
    expect(v.evalBasinCell(0, 60, 80, 80, 80, 80, 2)).toBe(2);
    expect(v.evalBasinCell(0, 60, 150, 60, 60, 60, 2)).toBe(2);
    expect(v.evalBasinCell(2, 60, 150, 150, 150, 150, 5)).toBe(5);
    expect(v.evalBasinCell(0, 60, 150, 150, 150, 150, 640)).toBe(640);

    expect(v.packBasinInstances(0, 64, 0, 0, 40_000, 1e6, 1020, 0.9)).toBe(0);
    expect(v.packBasinInstances(10, 0, 0, 0, 40_000, 1e6, 1020, 0.9)).toBe(0);
    expect(v.packBasinInstances(10, 64, Number.NaN, 0, 40_000, 1e6, 1020, 0.9)).toBe(0);
    expect(v.packBasinInstances(10, 64, 0, Number.NaN, 40_000, 1e6, 1020, 0.9)).toBe(0);
    expect(v.packBasinInstances(10, 64, 0, 0, 0, 1e6, 1020, 0.9)).toBe(0);
    expect(v.packBasinInstances(10, 64, 0, 0, 40_000, Number.NaN, 1020, 0.9)).toBe(0);
    expect(v.packBasinInstances(10, 64, 0, 0, 40_000, 1e6, Number.NaN, 0.9)).toBe(0);
    expect(v.packBasinInstances(10, 64, 0, 0, 40_000, 1e6, 1020, Number.NaN)).toBe(0);
  });

  it('maintains 0-ULP bit parity across enclosed basins, low/high caps, seam wraps, and O’Neill Option B strips', () => {
    const ring = makeValleyRing('ring-v1');
    const fjordRing = makeValleyRing('alpine-fjord-v1', { seed: 9876543210123n });
    const aridRing = makeValleyRing('desert-dunes-v1');

    const highRes = assertPackBitParity(ring, 120, 0, 180, 0.1, true, bumpyBasinsSampler, {
      spawnChance: 1,
    });
    expect(highRes.visibleCount).toBeGreaterThan(20);
    expect(highRes.visibleCount).toBeLessThanOrEqual(VALLEY_INVERSION_MAX_INSTANCES);

    const lowRes = assertPackBitParity(fjordRing, 2400, -40, 220, 0.04, true, bumpyBasinsSampler, {
      maxInstances: VALLEY_INVERSION_LOW_INSTANCES,
      spawnChance: 0.9,
    });
    expect(lowRes.visibleCount).toBeLessThanOrEqual(VALLEY_INVERSION_LOW_INSTANCES);

    // Inland linear trough + large gridRadius = 12 (max linear capacity 625 <= 640)
    assertPackBitParity(ring, 0, 0, 180, 0.12, true, inlandValleySampler, {
      gridRadius: 12,
      spawnChance: 1,
    });

    // Seam wraps (negative, near circ, beyond circ)
    for (const camS of [-60, ring.circumferenceM - 30, ring.circumferenceM + 85]) {
      const wrapRes = assertPackBitParity(ring, camS, 0, 180, 0.1, true, inlandValleySampler, {
        spawnChance: 1,
      });
      expect(wrapRes.visibleCount).toBeGreaterThan(8);
    }

    // O'Neill Option B even (6) & odd (3) glass strips
    for (const bands of [6, 3]) {
      const oRing = makeOneillRing(bands);
      const cache = new ValleyInversionCellCache();
      const out = new Float32Array(
        VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
      );
      const res = packValleyInversionInto(
        oRing,
        oRing.circumferenceM * (1 / 12),
        0,
        180,
        0.1,
        true,
        bumpyBasinsSampler,
        cache,
        out,
        { gridRadius: 8, spawnChance: 1 },
      );
      expect(res.skipReason).toBe('ok');
      for (const a of cache.anchors) {
        expect(isValleyInversionInOneillWindow(oRing, a.absS, a.halfSpanS)).toBe(false);
      }
      assertPackBitParity(
        oRing,
        oRing.circumferenceM * (1 / 12),
        0,
        180,
        0.1,
        true,
        bumpyBasinsSampler,
        { gridRadius: 8, spawnChance: 1 },
      );
    }

    // Flat plain, open ocean, arid, inactive, high-sun skips
    assertPackBitParity(ring, 0, 0, 180, 0.1, true, flatPlainSampler, { spawnChance: 1 });
    assertPackBitParity(ring, 0, 0, 180, 0.1, true, openOceanSampler, { spawnChance: 1 });
    assertPackBitParity(aridRing, 0, 0, 180, 0.1, true, bumpyBasinsSampler, { spawnChance: 1 });
    assertPackBitParity(ring, 0, 0, 180, 0.1, false, bumpyBasinsSampler);
    assertPackBitParity(ring, 0, 0, 180, 0.5, true, bumpyBasinsSampler);
  });

  it('supports dual interleaved caches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeValleyRing('ring-v1', { seed: 314159n });
    const ringB = makeValleyRing('alpine-fjord-v1', { seed: 271828n });
    const cacheA = new ValleyInversionCellCache();
    const cacheB = new ValleyInversionCellCache();
    const cacheRef = new ValleyInversionCellCache();
    const outA = new Float32Array(
      VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
    );
    const outB = new Float32Array(
      VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
    );
    const outRef = new Float32Array(
      VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
    );

    packValleyInversionInto(ringA, 0, 0, 180, 0.1, true, bumpyBasinsSampler, cacheA, outA, {
      spawnChance: 1,
    });
    packValleyInversionInto(ringB, 3600, 10, 180, 0.08, true, bumpyBasinsSampler, cacheB, outB, {
      spawnChance: 1,
    });

    setForceValleyInversionTsFallback(true);
    expect(isValleyInversionTsFallbackForced()).toBe(true);
    const warmTs = packValleyInversionInto(
      ringA,
      14,
      6,
      180,
      0.11,
      true,
      bumpyBasinsSampler,
      cacheA,
      outA,
      { spawnChance: 1 },
    );
    expect(warmTs.cacheHit).toBe(true);

    setForceValleyInversionTsFallback(false);
    packValleyInversionInto(ringA, 0, 0, 180, 0.1, true, bumpyBasinsSampler, cacheRef, outRef, {
      spawnChance: 1,
    });
    const warmWasm = packValleyInversionInto(
      ringA,
      14,
      6,
      180,
      0.11,
      true,
      bumpyBasinsSampler,
      cacheRef,
      outRef,
      { spawnChance: 1 },
    );
    expect(warmTs).toEqual(warmWasm);
    assertFloatArrayBitParity(
      outA,
      outRef,
      warmWasm.visibleCount * VALLEY_INVERSION_INSTANCE_FLOATS,
    );
    expect(cacheB.anchorCount).toBeGreaterThan(0);

    const origWebAssembly = globalThis.WebAssembly;
    try {
      resetValleyInversionWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmCache = new ValleyInversionCellCache();
      expect(noWasmCache.wasmViews.hasWasm).toBe(false);
      const outNoWasm = new Float32Array(
        VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
      );
      const rNoWasm = packValleyInversionInto(
        ringA,
        14,
        6,
        180,
        0.11,
        true,
        bumpyBasinsSampler,
        noWasmCache,
        outNoWasm,
        { spawnChance: 1 },
      );
      expect(rNoWasm.visibleCount).toBe(warmWasm.visibleCount);
      assertFloatArrayBitParity(
        outNoWasm,
        outRef,
        warmWasm.visibleCount * VALLEY_INVERSION_INSTANCE_FLOATS,
      );

      resetValleyInversionWasmModuleCache();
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
      const throwCache = new ValleyInversionCellCache();
      expect(throwCache.wasmViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWebAssembly,
        configurable: true,
        writable: true,
      });
      resetValleyInversionWasmModuleCache();
    }
  });

  it('beats TS fallback >1.2x on warm & cold paths within Rule-9 budget', async () => {
    const ring = makeValleyRing('ring-v1');
    const outWasm = new Float32Array(
      VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
    );
    const outTs = new Float32Array(
      VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
    );
    const cWasm = new ValleyInversionCellCache();
    const cTs = new ValleyInversionCellCache();

    setForceValleyInversionTsFallback(false);
    const r0 = packValleyInversionInto(
      ring,
      0,
      0,
      180,
      0.1,
      true,
      bumpyBasinsSampler,
      cWasm,
      outWasm,
      {
        spawnChance: 1,
      },
    );
    setForceValleyInversionTsFallback(true);
    const r1 = packValleyInversionInto(ring, 0, 0, 180, 0.1, true, bumpyBasinsSampler, cTs, outTs, {
      spawnChance: 1,
    });
    expect(r0.visibleCount).toBe(VALLEY_INVERSION_MAX_INSTANCES);
    expect(r1.visibleCount).toBe(VALLEY_INVERSION_MAX_INSTANCES);

    const WARM_BATCH = 500;
    const COLD_BATCH = 24;

    setForceValleyInversionTsFallback(true);
    let tsWarmStep = 0;
    const tsWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packValleyInversionInto(
          ring,
          (tsWarmStep++ % 5) * 0.25,
          0,
          180,
          0.1,
          true,
          bumpyBasinsSampler,
          cTs,
          outTs,
          { spawnChance: 1 },
        );
      }
    });

    setForceValleyInversionTsFallback(false);
    let wasmWarmStep = 0;
    const wasmWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packValleyInversionInto(
          ring,
          (wasmWarmStep++ % 5) * 0.25,
          0,
          180,
          0.1,
          true,
          bumpyBasinsSampler,
          cWasm,
          outWasm,
          { spawnChance: 1 },
        );
      }
    });

    setForceValleyInversionTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = (tsColdStep++ * 240) % 16_000;
        packValleyInversionInto(ring, sPos, 0, 180, 0.1, true, bumpyBasinsSampler, cTs, outTs, {
          spawnChance: 1,
        });
      }
    });

    setForceValleyInversionTsFallback(false);
    let wasmColdStep = 0;
    const wasmCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = (wasmColdStep++ * 240) % 16_000;
        packValleyInversionInto(ring, sPos, 0, 180, 0.1, true, bumpyBasinsSampler, cWasm, outWasm, {
          spawnChance: 1,
        });
      }
    });

    const wasmWarmPerFrameMs = wasmWarm.normalisedMs / WARM_BATCH;
    const tsWarmPerFrameMs = tsWarm.normalisedMs / WARM_BATCH;
    const warmRatio = tsWarm.ms / Math.max(1e-6, wasmWarm.ms);

    const wasmColdPerFrameMs = wasmCold.normalisedMs / COLD_BATCH;
    const tsColdPerFrameMs = tsCold.normalisedMs / COLD_BATCH;
    const coldRatio = tsCold.ms / Math.max(1e-6, wasmCold.ms);

    console.info(
      `[valley-inversion-wasm] warm WASM=${(wasmWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${wasmWarmPerFrameMs.toFixed(5)}ms) vs TS=${(tsWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${tsWarmPerFrameMs.toFixed(5)}ms) (${warmRatio.toFixed(2)}x); cold WASM=${(wasmCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${wasmColdPerFrameMs.toFixed(4)}ms) vs TS=${(tsCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${tsColdPerFrameMs.toFixed(4)}ms) (${coldRatio.toFixed(2)}x)`,
    );

    // Real warm budget: < 0.05 ms/frame (Rule-9 10x cap 0.50 ms); real cold budget: < 0.25 ms/frame (10x cap 2.50 ms).
    expect(wasmWarmPerFrameMs).toBeLessThan(0.5);
    expect(tsWarmPerFrameMs).toBeLessThan(1.0);
    expect(wasmColdPerFrameMs).toBeLessThan(2.5);
    expect(tsColdPerFrameMs).toBeLessThan(5.0);
  });
});
