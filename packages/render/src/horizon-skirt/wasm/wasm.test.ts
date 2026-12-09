import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSkirtIndices,
  buildSkirtIndicesInto,
  buildSkirtIndicesIntoTs,
  buildSkirtIndicesTs,
  computeSkirtRange,
  computeSkirtRangeBatch,
  computeSkirtRangeTs,
  packSkirtUniforms,
  packSkirtUniformsBatch,
  packSkirtUniformsTs,
  SKIRT_INDEX_COUNT,
  SKIRT_UNIFORM_FLOATS,
} from '../geometry.ts';
import { SKIRT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64,
  getSkirtKernel,
  MAX_SKIRT_BATCH,
  MAX_SYNC_SKIRT_WASM_BYTES,
  resetSkirtWasmForTest,
  SKIRT_BATCH_ARG_STRIDE,
  SKIRT_WASM_MEMORY_PAGES,
  setSkirtWasmDisabledForTest,
} from './runtime.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectBitExactF32(
  actual: Float32Array,
  expected: Float32Array,
  len = actual.length,
): void {
  for (let i = 0; i < len; i++) {
    expect(Object.is(actual[i], expected[i])).toBe(true);
  }
}

describe('horizon-skirt WASM kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetSkirtWasmForTest();
  });

  it('binary matches disk, stays <= 4,096 B, has 0 imports and fixed 2-page static memory', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(dir, 'skirt-kernel.wasm')));
    const decoded = decodeBase64(SKIRT_KERNEL_WASM_B64);

    expect(decoded.byteLength).toBe(diskBytes.byteLength);
    expect(Buffer.compare(decoded, diskBytes)).toBe(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(MAX_SYNC_SKIRT_WASM_BYTES);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const kernel = getSkirtKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(decoded.byteLength);
    expect(kernel?.exports.mem.buffer.byteLength).toBe(SKIRT_WASM_MEMORY_PAGES * 65536);
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    resetSkirtWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getSkirtKernel()).toBeNull();

    const rangeFallback = computeSkirtRange(spec);
    const rangeRef = computeSkirtRangeTs(spec);
    expect(rangeFallback).toEqual(rangeRef);

    const outFallback = new Float32Array(SKIRT_UNIFORM_FLOATS);
    const outRef = new Float32Array(SKIRT_UNIFORM_FLOATS);
    const pos: RingPos = { ts0: 12345, s: 17.5, u: -4000, h: 320 };
    packSkirtUniforms(spec, pos, 8192, 32, 13, outFallback);
    packSkirtUniformsTs(spec, pos, 8192, 32, 13, outRef);
    expectBitExactF32(outFallback, outRef);

    const idxFallback = buildSkirtIndices();
    const idxRef = buildSkirtIndicesTs();
    expect(Buffer.compare(Buffer.from(idxFallback.buffer), Buffer.from(idxRef.buffer))).toBe(0);
  });

  it('matches computeSkirtRangeTs and packSkirtUniformsTs across all ring/cylinder presets, seam wraps, and edge guards', () => {
    expect(getSkirtKernel()).not.toBeNull();

    const allSpecs: RingSpec[] = [
      ...Object.values(presets).map((p) => ringSpecFromName('amber-hollow', p).spec),
      ...Object.values(cylinderPresets).map((p) => ringSpecFromName('amber-hollow', p).spec),
    ];

    const outWasm = new Float32Array(SKIRT_UNIFORM_FLOATS);
    const outTs = new Float32Array(SKIRT_UNIFORM_FLOATS);

    for (const spec of allSpecs) {
      const rWasm = computeSkirtRange(spec);
      const rTs = computeSkirtRangeTs(spec);
      expect(Object.is(rWasm.innerM, rTs.innerM)).toBe(true);
      expect(Object.is(rWasm.outerM, rTs.outerM)).toBe(true);
      expect(Math.abs(rWasm.logRatio - rTs.logRatio)).toBeLessThanOrEqual(1e-14);

      const tiles = Math.round(spec.circumferenceM / 64);
      const positions: RingPos[] = [
        { ts0: 0, s: 0, u: 0, h: 0 },
        { ts0: -0, s: -0, u: -0, h: -0 },
        { ts0: tiles, s: 0, u: 0.5 * spec.widthM - 50, h: 420 },
        { ts0: tiles - 1, s: 63.999999, u: -0.5 * spec.widthM + 12.5, h: -5 },
        { ts0: -1, s: -0.125, u: 1234.5, h: 1500 },
        // Extreme ts0 overflow forcing exact IEEE-754 fmod path in ringFraction
        { ts0: 1e307, s: 17.25, u: 0, h: 10 },
        { ts0: -1e307, s: -17.25, u: 0, h: 10 },
      ];
      for (const pos of positions) {
        packSkirtUniforms(spec, pos, 16_384, 32, 14, outWasm);
        packSkirtUniformsTs(spec, pos, 16_384, 32, 14, outTs);
        expectBitExactF32(outWasm, outTs);
      }
    }

    // Non-finite, nullish, negative, and tiny circumference edge cases.
    const base = allSpecs[0] as RingSpec;
    const edgeSpecs: RingSpec[] = [
      null as never,
      { ...base, circumferenceM: 500, widthM: 1 },
      { ...base, circumferenceM: Number.NaN, widthM: -10 },
      { ...base, circumferenceM: Number.POSITIVE_INFINITY, widthM: Number.POSITIVE_INFINITY },
      {
        ...base,
        atmosphere: {
          ...base.atmosphere,
          density: 0,
          tintRGB: [-1, -0, Number.NaN] as [number, number, number],
        },
      },
    ];
    for (const spec of edgeSpecs) {
      const rWasm = computeSkirtRange(spec);
      const rTs = computeSkirtRangeTs(spec);
      expect(Object.is(rWasm.innerM, rTs.innerM)).toBe(true);
      expect(Object.is(rWasm.outerM, rTs.outerM)).toBe(true);
      expect(Math.abs(rWasm.logRatio - rTs.logRatio)).toBeLessThanOrEqual(1e-14);

      packSkirtUniforms(
        spec,
        {
          ts0: Number.NaN,
          s: Number.POSITIVE_INFINITY,
          u: Number.NEGATIVE_INFINITY,
          h: -0,
        },
        0,
        Number.NaN,
        -0,
        outWasm,
        { biasBaseM: Number.NaN, biasSlope: Number.NEGATIVE_INFINITY },
      );
      packSkirtUniformsTs(
        spec,
        {
          ts0: Number.NaN,
          s: Number.POSITIVE_INFINITY,
          u: Number.NEGATIVE_INFINITY,
          h: -0,
        },
        0,
        Number.NaN,
        -0,
        outTs,
        { biasBaseM: Number.NaN, biasSlope: Number.NEGATIVE_INFINITY },
      );
      expectBitExactF32(outWasm, outTs);
    }
  });

  it('builds uint16 index buffer bit-for-bit identically to pure TS', () => {
    expect(getSkirtKernel()).not.toBeNull();
    const wasmIdx = buildSkirtIndices();
    const tsIdx = buildSkirtIndicesTs();
    expect(wasmIdx.length).toBe(SKIRT_INDEX_COUNT);
    expect(Buffer.compare(Buffer.from(wasmIdx.buffer), Buffer.from(tsIdx.buffer))).toBe(0);

    const intoWasm = new Uint16Array(SKIRT_INDEX_COUNT);
    buildSkirtIndicesInto(intoWasm);
    expect(Buffer.compare(Buffer.from(intoWasm.buffer), Buffer.from(tsIdx.buffer))).toBe(0);
  });

  it('executes multi-chunk batch helpers identically to pure TS', () => {
    const count = MAX_SKIRT_BATCH + 41; // crosses static 256-item chunk boundary
    const rng = mulberry32(0x77ccaa11);
    const circs = new Float64Array(count);
    const args = new Float64Array(count * SKIRT_BATCH_ARG_STRIDE);
    for (let i = 0; i < count; i++) {
      const circ = i % 19 === 0 ? Number.NaN : 1_000 + rng() * 1e10;
      circs[i] = circ;
      const a = i * SKIRT_BATCH_ARG_STRIDE;
      args[a] = circ;
      args[a + 1] = i % 23 === 0 ? 0 : 1_000 + rng() * 5e6;
      args[a + 2] = i === 7 ? 1e307 : Math.floor((rng() - 0.5) * 1e8);
      args[a + 3] = (rng() - 0.5) * 64;
      args[a + 4] = (rng() - 0.5) * 50_000;
      args[a + 5] = (rng() - 0.5) * 4_000;
      args[a + 6] = 4096;
      args[a + 7] = 32;
      args[a + 8] = i % 11 === 0 ? -5 : 12;
      args[a + 9] = i % 13 === 0 ? Number.NaN : 18 + rng() * 10;
      args[a + 10] = 0.008;
      args[a + 11] = i % 5 === 0 ? 0 : 1.2;
      args[a + 12] = rng() - 0.2;
      args[a + 13] = rng();
      args[a + 14] = rng();
    }

    const rWasm = new Float64Array(count * 3);
    const rTs = new Float64Array(count * 3);
    computeSkirtRangeBatch(circs, rWasm, count);
    setSkirtWasmDisabledForTest(true);
    computeSkirtRangeBatch(circs, rTs, count);
    setSkirtWasmDisabledForTest(false);
    for (let i = 0; i < count; i++) {
      expect(Object.is(rWasm[i * 3], rTs[i * 3])).toBe(true);
      expect(Object.is(rWasm[i * 3 + 1], rTs[i * 3 + 1])).toBe(true);
      expect(Math.abs((rWasm[i * 3 + 2] ?? 0) - (rTs[i * 3 + 2] ?? 0))).toBeLessThanOrEqual(1e-14);
    }

    const uWasm = new Float32Array(count * SKIRT_UNIFORM_FLOATS);
    const uTs = new Float32Array(count * SKIRT_UNIFORM_FLOATS);
    packSkirtUniformsBatch(args, uWasm, count);
    setSkirtWasmDisabledForTest(true);
    packSkirtUniformsBatch(args, uTs, count);
    setSkirtWasmDisabledForTest(false);
    expectBitExactF32(uWasm, uTs);
  });

  it('meets @arcward/perfkit wall-clock budgets for index generation and batch uniform packing', async () => {
    const idxBuf = new Uint16Array(SKIRT_INDEX_COUNT);
    const count = MAX_SKIRT_BATCH;
    const args = new Float64Array(count * SKIRT_BATCH_ARG_STRIDE);
    const outUniforms = new Float32Array(count * SKIRT_UNIFORM_FLOATS);
    for (let i = 0; i < count; i++) {
      const a = i * SKIRT_BATCH_ARG_STRIDE;
      args[a] = 6.0e9;
      args[a + 1] = 1.6e6;
      args[a + 2] = i * 1000;
      args[a + 3] = 12.5;
      args[a + 4] = i * 10 - 1280;
      args[a + 5] = 420;
      args[a + 6] = 16_384;
      args[a + 7] = 32;
      args[a + 8] = 14;
      args[a + 9] = 18;
      args[a + 10] = 0.008;
      args[a + 11] = 1.2;
      args[a + 12] = 0.2;
      args[a + 13] = 0.4;
      args[a + 14] = 0.8;
    }

    // Real budget (20x 30,720-index tiled grid generation): 2 ms
    setSkirtWasmDisabledForTest(false);
    const idxWasm = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) buildSkirtIndicesInto(idxBuf);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    const idxTs = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) buildSkirtIndicesIntoTs(idxBuf);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    // Real budget (16x 256-frame packSkirtUniformsBatch): 2 ms
    setSkirtWasmDisabledForTest(false);
    const packWasm = await measureBudget(
      () => {
        for (let r = 0; r < 16; r++) packSkirtUniformsBatch(args, outUniforms, count);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setSkirtWasmDisabledForTest(true);
    const packTs = await measureBudget(
      () => {
        for (let r = 0; r < 16; r++) packSkirtUniformsBatch(args, outUniforms, count);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    setSkirtWasmDisabledForTest(false);

    const idxSpeedup = idxTs.normalisedMs / Math.max(idxWasm.normalisedMs, 1e-6);
    const packSpeedup = packTs.normalisedMs / Math.max(packWasm.normalisedMs, 1e-6);
    console.info(
      `horizon-skirt WASM indices(20x30720): ${idxWasm.ms.toFixed(3)}ms (norm=${idxWasm.normalisedMs.toFixed(3)}ms vs TS ${idxTs.normalisedMs.toFixed(3)}ms, ${idxSpeedup.toFixed(2)}x) | ` +
        `packBatch(16x256): ${packWasm.ms.toFixed(3)}ms (norm=${packWasm.normalisedMs.toFixed(3)}ms vs TS ${packTs.normalisedMs.toFixed(3)}ms, ${packSpeedup.toFixed(2)}x)`,
    );

    // AGENTS.md Rule 9: assert constant 10x upper bound against real 2 ms budgets (no relative ratio assertions).
    expect(idxWasm.normalisedMs).toBeLessThan(2 * 10);
    expect(packWasm.normalisedMs).toBeLessThan(2 * 10);
  });
});
