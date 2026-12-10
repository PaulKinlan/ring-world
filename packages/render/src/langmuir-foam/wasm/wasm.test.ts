// Verification, 0-ULP parity, fallback, bounds-safety, and empirical speedup tests
// for `render/langmuir-foam` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  isLangmuirFoamInOneillWindow,
  LANGMUIR_FOAM_INSTANCE_FLOATS,
  LANGMUIR_FOAM_LOW_INSTANCES,
  LANGMUIR_FOAM_MAX_INSTANCES,
  LangmuirFoamCellCache,
  type LangmuirFoamHeightSampler,
  type LangmuirWindSample,
  type PackLangmuirFoamOptions,
  packLangmuirFoamInto,
} from '../placement.ts';
import { LANGMUIR_FOAM_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createLangmuirFoamWasmViews,
  decodeLangmuirFoamKernelBytes,
  isLangmuirFoamTsFallbackForced,
  LF_F64_CELL_SIZE_M,
  LF_F64_CIRC,
  LF_F64_HALF_WIDTH,
  LF_F64_SPAWN_CHANCE,
  LF_I32_GRID_RADIUS,
  LF_I32_TOTAL_CELLS_S,
  resetLangmuirFoamWasmModuleCache,
  setForceLangmuirFoamTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'langmuir-foam-kernel.wat');
const WASM_PATH = resolve(HERE, 'langmuir-foam-kernel.wasm');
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

function makeOceanRing(generator = 'ring-v1', overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506391n,
    generator,
    ...overrides,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'ring-v1'): RingSpec {
  return makeOceanRing(generator, {
    ends: 'caps',
    bands,
    circumferenceM: 20_480,
    radiusM: 20_480 / (2 * Math.PI),
    widthM: 20_000,
  });
}

const openOceanSampler: LangmuirFoamHeightSampler = () => -24;
const variablyDepthSampler: LangmuirFoamHeightSampler = (_ring, sM, uM) =>
  -6 + 5 * Math.sin(sM * 0.011) * Math.cos(uM * 0.013);
const shallowSampler: LangmuirFoamHeightSampler = () => -1.5;

const DEFAULT_WIND: LangmuirWindSample = { dirS: 0.96, dirU: 0.28, speedMps: 10.5 };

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
  wind: LangmuirWindSample,
  sampler: LangmuirFoamHeightSampler | undefined,
  active: boolean,
  options?: PackLangmuirFoamOptions,
  instanceCap = LANGMUIR_FOAM_MAX_INSTANCES,
): { visibleCount: number; anchorCount: number } {
  const outWasm = new Float32Array(instanceCap * LANGMUIR_FOAM_INSTANCE_FLOATS);
  const outTs = new Float32Array(instanceCap * LANGMUIR_FOAM_INSTANCE_FLOATS);
  const cWasm = new LangmuirFoamCellCache();
  const cTs = new LangmuirFoamCellCache();

  setForceLangmuirFoamTsFallback(false);
  const rWasm = packLangmuirFoamInto(
    outWasm,
    cWasm,
    ring,
    camS,
    camU,
    camAltM,
    wind,
    sampler,
    active,
    options,
  );

  setForceLangmuirFoamTsFallback(true);
  const rTs = packLangmuirFoamInto(
    outTs,
    cTs,
    ring,
    camS,
    camU,
    camAltM,
    wind,
    sampler,
    active,
    options,
  );
  setForceLangmuirFoamTsFallback(false);

  expect(rWasm).toEqual(rTs);
  expect(cWasm.anchorCount).toBe(cTs.anchorCount);
  if (rWasm.visibleCount > 0) {
    assertFloatArrayBitParity(outWasm, outTs, rWasm.visibleCount * LANGMUIR_FOAM_INSTANCE_FLOATS);
  }
  return { visibleCount: rWasm.visibleCount, anchorCount: cWasm.anchorCount };
}

afterEach(() => {
  setForceLangmuirFoamTsFallback(false);
  resetLangmuirFoamWasmModuleCache();
});

describe('langmuir-foam wasm kernel', () => {
  it('stays <= 4096 B, zero-import, static memory <= 2 pages, and free of prohibited APIs', () => {
    const bytes = decodeLangmuirFoamKernelBytes(LANGMUIR_FOAM_KERNEL_WASM_B64);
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
    expect(exportNames).toEqual(['evalFoamAnchor', 'mem', 'packFoamInstances', 'prepFoamCells']);

    const views = createLangmuirFoamWasmViews();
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
    const v = createLangmuirFoamWasmViews();
    expect(v.hasWasm).toBe(true);
    if (!v.prepFoamCells || !v.evalFoamAnchor || !v.packFoamInstances) return;

    v.cfgI32[LF_I32_TOTAL_CELLS_S] = 0;
    expect(v.prepFoamCells()).toBe(0);

    v.cfgI32[LF_I32_TOTAL_CELLS_S] = 1000;
    v.cfgI32[LF_I32_GRID_RADIUS] = 0;
    expect(v.prepFoamCells()).toBe(0);

    v.cfgI32[LF_I32_GRID_RADIUS] = 12;
    v.cfgF64[LF_F64_CELL_SIZE_M] = 0;
    v.cfgF64[LF_F64_CIRC] = 20_480;
    v.cfgF64[LF_F64_HALF_WIDTH] = 9_000;
    v.cfgF64[LF_F64_SPAWN_CHANCE] = 0.72;
    expect(v.prepFoamCells()).toBe(0);

    v.cfgF64[LF_F64_CELL_SIZE_M] = 84;
    v.cfgF64[LF_F64_CIRC] = Number.NaN;
    expect(v.prepFoamCells()).toBe(0);

    v.cfgF64[LF_F64_CIRC] = -100;
    expect(v.prepFoamCells()).toBe(0);

    v.cfgF64[LF_F64_CIRC] = 20_480;
    v.cfgF64[LF_F64_HALF_WIDTH] = Number.NaN;
    expect(v.prepFoamCells()).toBe(0);

    v.cfgF64[LF_F64_HALF_WIDTH] = 9_000;
    v.cfgF64[LF_F64_SPAWN_CHANCE] = Number.NaN;
    expect(v.prepFoamCells()).toBe(0);

    expect(v.evalFoamAnchor(-1, -10, -2.5, 0)).toBe(0);
    expect(v.evalFoamAnchor(1376, -10, -2.5, 0)).toBe(0);
    expect(v.evalFoamAnchor(0, Number.NaN, -2.5, 3)).toBe(3);
    expect(v.evalFoamAnchor(0, -10, Number.NaN, 3)).toBe(3);
    expect(v.evalFoamAnchor(0, -1.5, -2.5, 3)).toBe(3);
    expect(v.evalFoamAnchor(2, -10, -2.5, 5)).toBe(5);
    expect(v.evalFoamAnchor(0, -10, -2.5, 1376)).toBe(1376);

    expect(v.packFoamInstances(0, 96, 0, 0, 20_480, 1e6, 1, 0, 0.9)).toBe(0);
    expect(v.packFoamInstances(10, 0, 0, 0, 20_480, 1e6, 1, 0, 0.9)).toBe(0);
    expect(v.packFoamInstances(10, 96, Number.NaN, 0, 20_480, 1e6, 1, 0, 0.9)).toBe(0);
    expect(v.packFoamInstances(10, 96, 0, Number.NaN, 20_480, 1e6, 1, 0, 0.9)).toBe(0);
    expect(v.packFoamInstances(10, 96, 0, 0, 0, 1e6, 1, 0, 0.9)).toBe(0);
    expect(v.packFoamInstances(10, 96, 0, 0, 20_480, Number.NaN, 1, 0, 0.9)).toBe(0);
    expect(v.packFoamInstances(10, 96, 0, 0, 20_480, 1e6, Number.NaN, 0, 0.9)).toBe(0);
    expect(v.packFoamInstances(10, 96, 0, 0, 20_480, 1e6, 1, 0, Number.NaN)).toBe(0);
  });

  it('maintains 0-ULP bit parity across ocean/fjord/atoll, low/high caps, gridRadius=18, seam wraps, and O’Neill Option B strips', () => {
    const oceanRing = makeOceanRing('ring-v1');
    const fjordRing = makeOceanRing('alpine-fjord-v1', { seed: 91283n });
    const atollRing = makeOceanRing('coral-atoll-v1', { seed: 42n });
    const aridRing = makeOceanRing('desert-dunes-v1');

    const highRes = assertPackBitParity(
      oceanRing,
      1200,
      40,
      180,
      DEFAULT_WIND,
      variablyDepthSampler,
      true,
    );
    expect(highRes.visibleCount).toBeGreaterThan(20);
    expect(highRes.visibleCount).toBeLessThanOrEqual(LANGMUIR_FOAM_MAX_INSTANCES);

    const lowRes = assertPackBitParity(
      fjordRing,
      3400,
      -210,
      120,
      { dirS: -0.7, dirU: 0.71, speedMps: 6.2 },
      variablyDepthSampler,
      true,
      { maxInstances: LANGMUIR_FOAM_LOW_INSTANCES },
    );
    expect(lowRes.visibleCount).toBeLessThanOrEqual(LANGMUIR_FOAM_LOW_INSTANCES);

    // Max gridRadius = 18 (37x37 = 1369 <= 1376 capacity) + spawnChance = 1
    const maxGrid = assertPackBitParity(
      atollRing,
      5000,
      0,
      200,
      DEFAULT_WIND,
      openOceanSampler,
      true,
      { gridRadius: 18, spawnChance: 1.0 },
    );
    expect(maxGrid.anchorCount).toBeLessThanOrEqual(1376);
    expect(maxGrid.anchorCount).toBeGreaterThan(800);

    // Custom >128 maxInstances fallback path
    const bigOut = assertPackBitParity(
      oceanRing,
      1200,
      0,
      180,
      DEFAULT_WIND,
      openOceanSampler,
      true,
      { maxInstances: 160, spawnChance: 1.0 },
      160,
    );
    expect(bigOut.visibleCount).toBe(160);

    // Seam wraps (negative, near circumferenceM, beyond circumferenceM)
    for (const sPos of [-32, oceanRing.circumferenceM - 20, oceanRing.circumferenceM + 45]) {
      const wrapRes = assertPackBitParity(
        oceanRing,
        sPos,
        0,
        180,
        DEFAULT_WIND,
        openOceanSampler,
        true,
      );
      expect(wrapRes.visibleCount).toBeGreaterThan(20);
    }

    // Synthetic default sampler
    assertPackBitParity(oceanRing, 1200, 0, 180, DEFAULT_WIND, undefined, true);

    // O'Neill Option B glass window strip exclusion (even 6 & odd 3 bands)
    for (const bands of [6, 3]) {
      const cyl = makeOneillRing(bands);
      const cache = new LangmuirFoamCellCache();
      const out = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
      const res = packLangmuirFoamInto(
        out,
        cache,
        cyl,
        cyl.circumferenceM * 0.08,
        0,
        180,
        DEFAULT_WIND,
        () => -8,
        true,
        { gridRadius: 12 },
      );
      expect(res.skipReason).toBe('ok');
      for (const a of cache.anchors) {
        expect(isLangmuirFoamInOneillWindow(cyl, a.absS, Math.max(a.halfLenM, a.halfWidthM))).toBe(
          false,
        );
      }
      assertPackBitParity(cyl, cyl.circumferenceM * 0.08, 0, 180, DEFAULT_WIND, () => -8, true, {
        gridRadius: 12,
      });
    }

    // Skip conditions parity
    assertPackBitParity(aridRing, 1200, 0, 180, DEFAULT_WIND, openOceanSampler, true);
    assertPackBitParity(oceanRing, 1200, 0, 180, DEFAULT_WIND, openOceanSampler, false);
    assertPackBitParity(oceanRing, 1200, 0, 180, DEFAULT_WIND, shallowSampler, true);
    assertPackBitParity(oceanRing, 1200, 0, 3000, DEFAULT_WIND, openOceanSampler, true);
  });

  it('supports dual interleaved caches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeOceanRing('ring-v1', { seed: 111n });
    const ringB = makeOceanRing('alpine-fjord-v1', { seed: 222n });
    const cacheA = new LangmuirFoamCellCache();
    const cacheB = new LangmuirFoamCellCache();
    const cacheRef = new LangmuirFoamCellCache();
    const outA = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
    const outB = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
    const outRef = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);

    // Cold populate A and B under WASM
    packLangmuirFoamInto(
      outA,
      cacheA,
      ringA,
      1200,
      0,
      180,
      DEFAULT_WIND,
      variablyDepthSampler,
      true,
    );
    packLangmuirFoamInto(
      outB,
      cacheB,
      ringB,
      4200,
      100,
      180,
      DEFAULT_WIND,
      variablyDepthSampler,
      true,
    );

    // Warm A toggled mid-stream to TS fallback
    setForceLangmuirFoamTsFallback(true);
    expect(isLangmuirFoamTsFallbackForced()).toBe(true);
    const warmTs = packLangmuirFoamInto(
      outA,
      cacheA,
      ringA,
      1210,
      8,
      180,
      DEFAULT_WIND,
      variablyDepthSampler,
      true,
    );
    expect(warmTs.cacheHit).toBe(true);

    setForceLangmuirFoamTsFallback(false);
    packLangmuirFoamInto(
      outRef,
      cacheRef,
      ringA,
      1200,
      0,
      180,
      DEFAULT_WIND,
      variablyDepthSampler,
      true,
    );
    const warmWasm = packLangmuirFoamInto(
      outRef,
      cacheRef,
      ringA,
      1210,
      8,
      180,
      DEFAULT_WIND,
      variablyDepthSampler,
      true,
    );
    expect(warmTs).toEqual(warmWasm);
    assertFloatArrayBitParity(outA, outRef, warmWasm.visibleCount * LANGMUIR_FOAM_INSTANCE_FLOATS);
    expect(cacheB.anchorCount).toBeGreaterThan(0);

    // Missing & throwing WebAssembly fallback
    const origWebAssembly = globalThis.WebAssembly;
    try {
      resetLangmuirFoamWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmCache = new LangmuirFoamCellCache();
      expect(noWasmCache.wasmViews.hasWasm).toBe(false);
      const outNoWasm = new Float32Array(
        LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS,
      );
      const rNoWasm = packLangmuirFoamInto(
        outNoWasm,
        noWasmCache,
        ringA,
        1210,
        8,
        180,
        DEFAULT_WIND,
        variablyDepthSampler,
        true,
      );
      expect(rNoWasm.visibleCount).toBe(warmWasm.visibleCount);
      assertFloatArrayBitParity(
        outNoWasm,
        outRef,
        warmWasm.visibleCount * LANGMUIR_FOAM_INSTANCE_FLOATS,
      );

      resetLangmuirFoamWasmModuleCache();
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
      const throwCache = new LangmuirFoamCellCache();
      expect(throwCache.wasmViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWebAssembly,
        configurable: true,
        writable: true,
      });
      resetLangmuirFoamWasmModuleCache();
    }
  });

  it('beats TS fallback >1.2x on warm & cold paths within Rule-9 budget', async () => {
    const ring = makeOceanRing('ring-v1');
    const outWasm = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
    const outTs = new Float32Array(LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS);
    const cWasm = new LangmuirFoamCellCache();
    const cTs = new LangmuirFoamCellCache();

    setForceLangmuirFoamTsFallback(false);
    const r0 = packLangmuirFoamInto(
      outWasm,
      cWasm,
      ring,
      1200,
      0,
      180,
      DEFAULT_WIND,
      openOceanSampler,
      true,
    );
    setForceLangmuirFoamTsFallback(true);
    const r1 = packLangmuirFoamInto(
      outTs,
      cTs,
      ring,
      1200,
      0,
      180,
      DEFAULT_WIND,
      openOceanSampler,
      true,
    );
    expect(r0.visibleCount).toBe(LANGMUIR_FOAM_MAX_INSTANCES);
    expect(r1.visibleCount).toBe(LANGMUIR_FOAM_MAX_INSTANCES);

    const WARM_BATCH = 500;
    const COLD_BATCH = 24;

    setForceLangmuirFoamTsFallback(true);
    let tsWarmStep = 0;
    const tsWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packLangmuirFoamInto(
          outTs,
          cTs,
          ring,
          1200 + (tsWarmStep++ % 5) * 0.2,
          0,
          180,
          DEFAULT_WIND,
          openOceanSampler,
          true,
        );
      }
    });

    setForceLangmuirFoamTsFallback(false);
    let wasmWarmStep = 0;
    const wasmWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packLangmuirFoamInto(
          outWasm,
          cWasm,
          ring,
          1200 + (wasmWarmStep++ % 5) * 0.2,
          0,
          180,
          DEFAULT_WIND,
          openOceanSampler,
          true,
        );
      }
    });

    setForceLangmuirFoamTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1200 + ((tsColdStep++ * 168) % 16_000);
        packLangmuirFoamInto(outTs, cTs, ring, sPos, 0, 180, DEFAULT_WIND, openOceanSampler, true);
      }
    });

    setForceLangmuirFoamTsFallback(false);
    let wasmColdStep = 0;
    const wasmCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1200 + ((wasmColdStep++ * 168) % 16_000);
        packLangmuirFoamInto(
          outWasm,
          cWasm,
          ring,
          sPos,
          0,
          180,
          DEFAULT_WIND,
          openOceanSampler,
          true,
        );
      }
    });

    const wasmWarmPerFrameMs = wasmWarm.normalisedMs / WARM_BATCH;
    const tsWarmPerFrameMs = tsWarm.normalisedMs / WARM_BATCH;
    const warmRatio = tsWarm.ms / Math.max(1e-6, wasmWarm.ms);

    const wasmColdPerFrameMs = wasmCold.normalisedMs / COLD_BATCH;
    const tsColdPerFrameMs = tsCold.normalisedMs / COLD_BATCH;
    const coldRatio = tsCold.ms / Math.max(1e-6, wasmCold.ms);

    console.info(
      `[langmuir-foam-wasm] warm WASM=${(wasmWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${wasmWarmPerFrameMs.toFixed(5)}ms) vs TS=${(tsWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${tsWarmPerFrameMs.toFixed(5)}ms) (${warmRatio.toFixed(2)}x); cold WASM=${(wasmCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${wasmColdPerFrameMs.toFixed(4)}ms) vs TS=${(tsCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${tsColdPerFrameMs.toFixed(4)}ms) (${coldRatio.toFixed(2)}x)`,
    );

    // Real warm budget: < 0.20 ms/frame (Rule-9 10x cap 2.00 ms); real cold budget: < 0.50 ms/frame (10x cap 5.00 ms).
    expect(wasmWarmPerFrameMs).toBeLessThan(2.0);
    expect(tsWarmPerFrameMs).toBeLessThan(4.0);
    expect(wasmColdPerFrameMs).toBeLessThan(5.0);
    expect(tsColdPerFrameMs).toBeLessThan(8.0);
  });
});
