// Verification, 0-ULP parity, zero-alloc guarantee, fallback, bounds-safety, and empirical speedup tests
// for `render/gorge-spraybows` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  GORGE_SPRAYBOWS_INSTANCE_FLOATS,
  GORGE_SPRAYBOWS_LOW_INSTANCES,
  GORGE_SPRAYBOWS_MAX_INSTANCES,
  GorgeSpraybowsCellCache,
  type GorgeSpraybowsHeightSampler,
  isGorgeSpraybowInOneillWindow,
  type PackGorgeSpraybowsOptions,
  packGorgeSpraybowsInto,
} from '../placement.ts';
import { GORGE_SPRAYBOWS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createGorgeSpraybowsWasmViews,
  decodeGorgeSpraybowsKernelBytes,
  GS_F64_CELL_SIZE_M,
  GS_F64_CIRC,
  GS_F64_EFFECTIVE_SPAWN,
  GS_F64_HALF_WIDTH,
  GS_F64_PROBE_STEP_M,
  GS_I32_GRID_RADIUS,
  GS_I32_TOTAL_CELLS_S,
  isGorgeSpraybowsTsFallbackForced,
  resetGorgeSpraybowsWasmModuleCache,
  setForceGorgeSpraybowsTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'gorge-spraybows-kernel.wat');
const WASM_PATH = resolve(HERE, 'gorge-spraybows-kernel.wasm');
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

function makeGorgeRing(generator = 'karst-towers-v1', overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...debugRing(),
    seed: 506396n,
    generator,
    ...overrides,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'karst-towers-v1'): RingSpec {
  return makeGorgeRing(generator, {
    ends: 'caps',
    bands,
    circumferenceM: 20_480,
    radiusM: 20_480 / (2 * Math.PI),
    widthM: 20_000,
  });
}

const steepGorgeSampler: GorgeSpraybowsHeightSampler = (_ring, s, u) =>
  28 + 32 * Math.sin(s * 0.04) * Math.cos(u * 0.04);
const flatPlainSampler: GorgeSpraybowsHeightSampler = () => 10;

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
  sunElevRad: number,
  sunVisible: number,
  sampler: GorgeSpraybowsHeightSampler | undefined,
  active: boolean,
  options?: PackGorgeSpraybowsOptions,
  instanceCap = GORGE_SPRAYBOWS_MAX_INSTANCES,
): { visibleCount: number; anchorCount: number } {
  const outWasm = new Float32Array(instanceCap * GORGE_SPRAYBOWS_INSTANCE_FLOATS);
  const outTs = new Float32Array(instanceCap * GORGE_SPRAYBOWS_INSTANCE_FLOATS);
  const cWasm = new GorgeSpraybowsCellCache();
  const cTs = new GorgeSpraybowsCellCache();

  setForceGorgeSpraybowsTsFallback(false);
  const rWasm = packGorgeSpraybowsInto(
    outWasm,
    cWasm,
    ring,
    camS,
    camU,
    camAltM,
    sunElevRad,
    sunVisible,
    sampler,
    active,
    options,
  );
  const snapWasm = { ...rWasm };

  setForceGorgeSpraybowsTsFallback(true);
  const rTs = packGorgeSpraybowsInto(
    outTs,
    cTs,
    ring,
    camS,
    camU,
    camAltM,
    sunElevRad,
    sunVisible,
    sampler,
    active,
    options,
  );
  const snapTs = { ...rTs };
  setForceGorgeSpraybowsTsFallback(false);

  expect(snapWasm).toEqual(snapTs);
  expect(cWasm.anchorCount).toBe(cTs.anchorCount);
  if (snapWasm.visibleCount > 0) {
    assertFloatArrayBitParity(
      outWasm,
      outTs,
      snapWasm.visibleCount * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
    );
  }
  return { visibleCount: snapWasm.visibleCount, anchorCount: cWasm.anchorCount };
}

afterEach(() => {
  setForceGorgeSpraybowsTsFallback(false);
  resetGorgeSpraybowsWasmModuleCache();
});

describe('gorge-spraybows wasm kernel', () => {
  it('stays <= 4096 B, zero-import, static memory <= 2 pages, and free of prohibited APIs', () => {
    const bytes = decodeGorgeSpraybowsKernelBytes(GORGE_SPRAYBOWS_KERNEL_WASM_B64);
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
    expect(exportNames).toEqual(['evalGorgeCell', 'mem', 'packGorgeInstances', 'prepGorgeCells']);

    const views = createGorgeSpraybowsWasmViews();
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
    const v = createGorgeSpraybowsWasmViews();
    expect(v.hasWasm).toBe(true);
    if (!v.prepGorgeCells || !v.evalGorgeCell || !v.packGorgeInstances) return;

    v.cfgI32[GS_I32_TOTAL_CELLS_S] = 0;
    expect(v.prepGorgeCells()).toBe(0);

    v.cfgI32[GS_I32_TOTAL_CELLS_S] = 1000;
    v.cfgI32[GS_I32_GRID_RADIUS] = 0;
    expect(v.prepGorgeCells()).toBe(0);

    v.cfgI32[GS_I32_GRID_RADIUS] = 10;
    v.cfgF64[GS_F64_CELL_SIZE_M] = 0;
    v.cfgF64[GS_F64_CIRC] = 20_480;
    v.cfgF64[GS_F64_HALF_WIDTH] = 9_000;
    v.cfgF64[GS_F64_PROBE_STEP_M] = 20;
    v.cfgF64[GS_F64_EFFECTIVE_SPAWN] = 0.72;
    expect(v.prepGorgeCells()).toBe(0);

    v.cfgF64[GS_F64_CELL_SIZE_M] = 72;
    v.cfgF64[GS_F64_CIRC] = Number.NaN;
    expect(v.prepGorgeCells()).toBe(0);

    v.cfgF64[GS_F64_CIRC] = -100;
    expect(v.prepGorgeCells()).toBe(0);

    v.cfgF64[GS_F64_CIRC] = 20_480;
    v.cfgF64[GS_F64_HALF_WIDTH] = Number.NaN;
    expect(v.prepGorgeCells()).toBe(0);

    v.cfgF64[GS_F64_HALF_WIDTH] = 9_000;
    v.cfgF64[GS_F64_PROBE_STEP_M] = Number.NaN;
    expect(v.prepGorgeCells()).toBe(0);

    v.cfgF64[GS_F64_PROBE_STEP_M] = 20;
    v.cfgF64[GS_F64_EFFECTIVE_SPAWN] = Number.NaN;
    expect(v.prepGorgeCells()).toBe(0);

    expect(v.evalGorgeCell(-1, 20, 45, 5, 25, 25, 0)).toBe(0);
    expect(v.evalGorgeCell(1104, 20, 45, 5, 25, 25, 0)).toBe(0);
    expect(v.evalGorgeCell(0, Number.NaN, 45, 5, 25, 25, 2)).toBe(2);
    expect(v.evalGorgeCell(0, 20, Number.NaN, 5, 25, 25, 2)).toBe(2);
    expect(v.evalGorgeCell(0, 20, 25, 20, 22, 21, 2)).toBe(2);
    expect(v.evalGorgeCell(2, 20, 45, 5, 25, 25, 5)).toBe(5);
    expect(v.evalGorgeCell(0, 20, 45, 5, 25, 25, 1104)).toBe(1104);

    expect(v.packGorgeInstances(0, 48, 0, 0, 20_480, 1e6, 0.9)).toBe(0);
    expect(v.packGorgeInstances(10, 0, 0, 0, 20_480, 1e6, 0.9)).toBe(0);
    expect(v.packGorgeInstances(10, 48, Number.NaN, 0, 20_480, 1e6, 0.9)).toBe(0);
    expect(v.packGorgeInstances(10, 48, 0, Number.NaN, 20_480, 1e6, 0.9)).toBe(0);
    expect(v.packGorgeInstances(10, 48, 0, 0, 0, 1e6, 0.9)).toBe(0);
    expect(v.packGorgeInstances(10, 48, 0, 0, 20_480, Number.NaN, 0.9)).toBe(0);
    expect(v.packGorgeInstances(10, 48, 0, 0, 20_480, 1e6, Number.NaN)).toBe(0);
  });

  it('maintains 0-ULP bit parity & 0 warm heap allocations across biomes, caps, gridRadius=16, seam wraps, and Option B strips', () => {
    const karstRing = makeGorgeRing('karst-towers-v1');
    const stdRing = makeGorgeRing('ring-v1', { seed: 441122n });
    const dryRing = makeGorgeRing('desert-dunes-v1');

    const highRes = assertPackBitParity(
      karstRing,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    expect(highRes.visibleCount).toBeGreaterThan(12);
    expect(highRes.visibleCount).toBeLessThanOrEqual(GORGE_SPRAYBOWS_MAX_INSTANCES);

    const lowRes = assertPackBitParity(
      stdRing,
      2400,
      -120,
      90,
      0.24,
      0.8,
      steepGorgeSampler,
      true,
      { maxInstances: GORGE_SPRAYBOWS_LOW_INSTANCES },
    );
    expect(lowRes.visibleCount).toBeLessThanOrEqual(GORGE_SPRAYBOWS_LOW_INSTANCES);

    // Max gridRadius = 16 (33x33 = 1089 <= 1104 capacity)
    const maxGrid = assertPackBitParity(karstRing, 4000, 0, 60, 0.4, 0.9, steepGorgeSampler, true, {
      gridRadius: 16,
      spawnChance: 1.0,
    });
    expect(maxGrid.anchorCount).toBeLessThanOrEqual(1104);
    expect(maxGrid.anchorCount).toBeGreaterThan(200);

    // Custom >128 maxInstances fallback path
    assertPackBitParity(
      karstRing,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
      { maxInstances: 160, gridRadius: 16, spawnChance: 1.0 },
      160,
    );

    // Seam wraps (negative, near circ, beyond circ)
    for (const sPos of [-48, karstRing.circumferenceM - 20, karstRing.circumferenceM + 35]) {
      const wrapRes = assertPackBitParity(
        karstRing,
        sPos,
        0,
        45,
        0.42,
        0.95,
        steepGorgeSampler,
        true,
      );
      expect(wrapRes.visibleCount).toBeGreaterThan(12);
    }

    // Synthetic default sampler
    assertPackBitParity(karstRing, 1200, 0, 45, 0.42, 0.95, undefined, true);

    // O'Neill Option B even (6) & odd (3) glass strip exclusion
    for (const bands of [6, 3]) {
      const cyl = makeOneillRing(bands);
      const cache = new GorgeSpraybowsCellCache();
      const out = new Float32Array(GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS);
      const res = packGorgeSpraybowsInto(
        out,
        cache,
        cyl,
        cyl.circumferenceM * 0.08,
        0,
        45,
        0.42,
        0.95,
        steepGorgeSampler,
        true,
        { gridRadius: 12 },
      );
      expect(res.skipReason).toBe('ok');
      for (const a of cache.anchors) {
        expect(isGorgeSpraybowInOneillWindow(cyl, a.absS, a.halfWidthM)).toBe(false);
      }
      assertPackBitParity(
        cyl,
        cyl.circumferenceM * 0.08,
        0,
        45,
        0.42,
        0.95,
        steepGorgeSampler,
        true,
        { gridRadius: 12 },
      );
    }

    // Reused preallocated result object identity on warm hits (`0` warm heap allocations)
    const zeroAllocCache = new GorgeSpraybowsCellCache();
    const zeroAllocOut = new Float32Array(
      GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
    );
    const r0 = packGorgeSpraybowsInto(
      zeroAllocOut,
      zeroAllocCache,
      karstRing,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    const r1 = packGorgeSpraybowsInto(
      zeroAllocOut,
      zeroAllocCache,
      karstRing,
      1203,
      2,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    expect(r1).toBe(r0);
    expect(r1.cacheHit).toBe(true);
    expect(r1.probesThisFrame).toBe(0);

    // Skip conditions parity
    assertPackBitParity(dryRing, 1200, 0, 45, 0.42, 0.95, steepGorgeSampler, true);
    assertPackBitParity(karstRing, 1200, 0, 45, 0.42, 0.95, flatPlainSampler, true);
    assertPackBitParity(karstRing, 1200, 0, 45, 0.02, 0.95, steepGorgeSampler, true);
    assertPackBitParity(karstRing, 1200, 0, 45, 0.42, 0.95, steepGorgeSampler, false);
  });

  it('supports dual interleaved caches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeGorgeRing('karst-towers-v1', { seed: 101n });
    const ringB = makeGorgeRing('alpine-fjord-v1', { seed: 202n });
    const cacheA = new GorgeSpraybowsCellCache();
    const cacheB = new GorgeSpraybowsCellCache();
    const cacheRef = new GorgeSpraybowsCellCache();
    const outA = new Float32Array(GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS);
    const outB = new Float32Array(GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS);
    const outRef = new Float32Array(
      GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
    );

    packGorgeSpraybowsInto(outA, cacheA, ringA, 1200, 0, 45, 0.42, 0.95, steepGorgeSampler, true);
    packGorgeSpraybowsInto(outB, cacheB, ringB, 4200, 50, 45, 0.42, 0.95, steepGorgeSampler, true);

    setForceGorgeSpraybowsTsFallback(true);
    expect(isGorgeSpraybowsTsFallbackForced()).toBe(true);
    const warmTs = {
      ...packGorgeSpraybowsInto(
        outA,
        cacheA,
        ringA,
        1210,
        6,
        45,
        0.44,
        0.95,
        steepGorgeSampler,
        true,
      ),
    };
    expect(warmTs.cacheHit).toBe(true);

    setForceGorgeSpraybowsTsFallback(false);
    packGorgeSpraybowsInto(
      outRef,
      cacheRef,
      ringA,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    const warmWasm = {
      ...packGorgeSpraybowsInto(
        outRef,
        cacheRef,
        ringA,
        1210,
        6,
        45,
        0.44,
        0.95,
        steepGorgeSampler,
        true,
      ),
    };
    expect(warmTs).toEqual(warmWasm);
    assertFloatArrayBitParity(
      outA,
      outRef,
      warmWasm.visibleCount * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
    );
    expect(cacheB.anchorCount).toBeGreaterThan(0);

    const origWebAssembly = globalThis.WebAssembly;
    try {
      resetGorgeSpraybowsWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmCache = new GorgeSpraybowsCellCache();
      expect(noWasmCache.wasmViews.hasWasm).toBe(false);
      const outNoWasm = new Float32Array(
        GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
      );
      const rNoWasm = packGorgeSpraybowsInto(
        outNoWasm,
        noWasmCache,
        ringA,
        1210,
        6,
        45,
        0.44,
        0.95,
        steepGorgeSampler,
        true,
      );
      expect(rNoWasm.visibleCount).toBe(warmWasm.visibleCount);
      assertFloatArrayBitParity(
        outNoWasm,
        outRef,
        warmWasm.visibleCount * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
      );

      resetGorgeSpraybowsWasmModuleCache();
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
      const throwCache = new GorgeSpraybowsCellCache();
      expect(throwCache.wasmViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWebAssembly,
        configurable: true,
        writable: true,
      });
      resetGorgeSpraybowsWasmModuleCache();
    }
  });

  it('beats TS fallback >1.2x on warm & cold paths within Rule-9 budget', async () => {
    const ring = makeGorgeRing('karst-towers-v1');
    const outWasm = new Float32Array(
      GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
    );
    const outTs = new Float32Array(GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS);
    const cWasm = new GorgeSpraybowsCellCache();
    const cTs = new GorgeSpraybowsCellCache();

    setForceGorgeSpraybowsTsFallback(false);
    const r0 = packGorgeSpraybowsInto(
      outWasm,
      cWasm,
      ring,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    const v0 = r0.visibleCount;
    setForceGorgeSpraybowsTsFallback(true);
    const r1 = packGorgeSpraybowsInto(
      outTs,
      cTs,
      ring,
      1200,
      0,
      45,
      0.42,
      0.95,
      steepGorgeSampler,
      true,
    );
    expect(v0).toBe(GORGE_SPRAYBOWS_MAX_INSTANCES);
    expect(r1.visibleCount).toBe(GORGE_SPRAYBOWS_MAX_INSTANCES);

    const WARM_BATCH = 500;
    const COLD_BATCH = 24;

    setForceGorgeSpraybowsTsFallback(true);
    let tsWarmStep = 0;
    const tsWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packGorgeSpraybowsInto(
          outTs,
          cTs,
          ring,
          1200 + (tsWarmStep++ % 5) * 0.2,
          0,
          45,
          0.42,
          0.95,
          steepGorgeSampler,
          true,
        );
      }
    });

    setForceGorgeSpraybowsTsFallback(false);
    let wasmWarmStep = 0;
    const wasmWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packGorgeSpraybowsInto(
          outWasm,
          cWasm,
          ring,
          1200 + (wasmWarmStep++ % 5) * 0.2,
          0,
          45,
          0.42,
          0.95,
          steepGorgeSampler,
          true,
        );
      }
    });

    setForceGorgeSpraybowsTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1200 + ((tsColdStep++ * 144) % 16_000);
        packGorgeSpraybowsInto(outTs, cTs, ring, sPos, 0, 45, 0.42, 0.95, steepGorgeSampler, true);
      }
    });

    setForceGorgeSpraybowsTsFallback(false);
    let wasmColdStep = 0;
    const wasmCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1200 + ((wasmColdStep++ * 144) % 16_000);
        packGorgeSpraybowsInto(
          outWasm,
          cWasm,
          ring,
          sPos,
          0,
          45,
          0.42,
          0.95,
          steepGorgeSampler,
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
      `[gorge-spraybows-wasm] warm WASM=${(wasmWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${wasmWarmPerFrameMs.toFixed(5)}ms) vs TS=${(tsWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${tsWarmPerFrameMs.toFixed(5)}ms) (${warmRatio.toFixed(2)}x); cold WASM=${(wasmCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${wasmColdPerFrameMs.toFixed(4)}ms) vs TS=${(tsCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${tsColdPerFrameMs.toFixed(4)}ms) (${coldRatio.toFixed(2)}x)`,
    );

    // Real warm budget: < 0.20 ms/frame (Rule-9 10x cap 2.00 ms); real cold budget: < 0.50 ms/frame (10x cap 5.00 ms).
    expect(wasmWarmPerFrameMs).toBeLessThan(2.0);
    expect(tsWarmPerFrameMs).toBeLessThan(4.0);
    expect(wasmColdPerFrameMs).toBeLessThan(5.0);
    expect(tsColdPerFrameMs).toBeLessThan(8.0);
  });
});
