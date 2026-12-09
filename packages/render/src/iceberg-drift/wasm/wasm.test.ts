import { readFileSync } from 'node:fs';
import { emptyViewState, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  ICEBERG_DRIFT_INSTANCE_FLOATS,
  ICEBERG_DRIFT_MAX_COUNT,
  IcebergDriftCellCache,
  type IcebergHeightSampler,
  type PackIcebergDriftResult,
  packIcebergDriftInto,
  packIcebergDriftIntoTs,
} from '../placement.ts';
import { ICEBERG_DRIFT_KERNEL_WASM_B64, ICEBERG_DRIFT_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  createIcebergDriftWasmKernel,
  decodeWasmBase64,
  getIcebergDriftWasmKernel,
  ICEBERG_WASM_PAGE_BYTES,
} from './index.ts';

function assertZeroUlpParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
  label: string,
): void {
  const nFloats = count * ICEBERG_DRIFT_INSTANCE_FLOATS;
  const uActual = new Uint32Array(actual.buffer, actual.byteOffset, nFloats);
  const uExpected = new Uint32Array(expected.buffer, expected.byteOffset, nFloats);
  for (let i = 0; i < nFloats; i++) {
    if (!Object.is(actual[i], expected[i]) || uActual[i] !== uExpected[i]) {
      throw new Error(
        `${label}: mismatch at float ${i}: actual=${actual[i]} (0x${uActual[i]?.toString(16)}) expected=${expected[i]} (0x${uExpected[i]?.toString(16)})`,
      );
    }
  }
}

describe('IcebergDrift WAT/WASM placement kernel', () => {
  it('enforces <= 4,096 B sync budget, zero imports, 1-page static memory, and pure-JS runtime', () => {
    expect(ICEBERG_DRIFT_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);
    const bytes = decodeWasmBase64(ICEBERG_DRIFT_KERNEL_WASM_B64);
    expect(bytes.byteLength).toBe(ICEBERG_DRIFT_KERNEL_WASM_BYTES);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual([
      'buildIcebergCache',
      'collectIcebergCells',
      'mem',
      'packIcebergFrame',
    ]);

    const kernel = createIcebergDriftWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.memoryBytes).toBe(ICEBERG_WASM_PAGE_BYTES);

    const watRaw = readFileSync(new URL('./iceberg-drift-kernel.wat', import.meta.url), 'utf8');
    const watNoComments = watRaw.replace(/;;.*$/gm, '');
    expect(watNoComments).toContain('(memory (export "mem") 1 1)');
    expect(watNoComments).not.toContain('memory.grow');

    const indexSrc = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(indexSrc).not.toMatch(/\batob\b/);
    expect(indexSrc).not.toMatch(/\bBuffer\b/);
    expect(indexSrc).not.toMatch(/\bfetch\b/);
    expect(indexSrc).not.toContain('performance.now');
  });

  it('matches TS reference bit-for-bit (0-ULP Uint32Array) across seam wraps, O’Neill Option B, and patchy bathymetry', () => {
    const base = debugRing();
    const bandedOneill: RingSpec = {
      ...base,
      seed: 9182736450123n,
      radiusM: 3_260,
      circumferenceM: 20_480,
      widthM: 8_000,
      ends: 'caps',
      bands: 3,
      star: { ...base.star, luminositySun: 0.4 },
    };
    const optionA: RingSpec = {
      ...base,
      seed: 424242n,
      ends: 'caps',
      bands: 1,
      circumferenceM: 12_288,
      widthM: 6_000,
    };
    const tinyCirc: RingSpec = {
      ...base,
      seed: 0n,
      circumferenceM: 900,
      widthM: 2_400,
    };

    const deepOcean: IcebergHeightSampler = () => -28.0;
    const patchyOcean: IcebergHeightSampler = (_ring, s, u) => {
      const wave = Math.sin(s * 0.0041) * Math.cos(u * 0.0037);
      if (wave > 0.72) return Number.NaN;
      return -8.5 + wave * 6.0;
    };

    const scenarios = [
      {
        name: 'open-seam-negative-s',
        ring: { ...base, seed: 287419n },
        view: { ...emptyViewState(), s: -42.25, u: -310.5 },
        sampler: deepOcean,
        maxFloats: ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS,
      },
      {
        name: 'open-seam-high-s-patchy',
        ring: { ...base, seed: 287419n },
        view: { ...emptyViewState(), s: base.circumferenceM - 17.5, u: 512.25 },
        sampler: patchyOcean,
        maxFloats: ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS,
      },
      {
        name: 'oneill-option-b-bands-3',
        ring: bandedOneill,
        view: { ...emptyViewState(), s: 3_413.33, u: -800 },
        sampler: patchyOcean,
        maxFloats: ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS,
      },
      {
        name: 'oneill-option-a-numeric-seed',
        ring: optionA,
        view: { ...emptyViewState(), s: 12_280, u: 1_900 },
        sampler: deepOcean,
        maxFloats: 12 * ICEBERG_DRIFT_INSTANCE_FLOATS,
      },
      {
        name: 'tiny-circ-default-seed',
        ring: tinyCirc,
        view: { ...emptyViewState(), s: 465, u: 25 },
        sampler: patchyOcean,
        maxFloats: ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS,
      },
    ];

    for (const sc of scenarios) {
      const cacheWasm = new IcebergDriftCellCache();
      const cacheTs = new IcebergDriftCellCache();
      const outWasm = new Float32Array(sc.maxFloats);
      const outTs = new Float32Array(sc.maxFloats);
      const resWasm: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
      const resTs: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };

      const nWasm = packIcebergDriftInto(sc.ring, sc.view, sc.sampler, cacheWasm, outWasm, resWasm);
      const nTs = packIcebergDriftIntoTs(sc.ring, sc.view, sc.sampler, cacheTs, outTs, resTs);
      expect(nWasm).toBe(nTs);
      expect(resWasm).toEqual(resTs);
      assertZeroUlpParity(outWasm, outTs, nWasm, `${sc.name}/cold`);

      // Warm sub-cell camera move
      const warmView = {
        ...sc.view,
        s: sc.view.s - 5.0,
        u: sc.view.u + 5.0,
      };
      const nWasmWarm = packIcebergDriftInto(
        sc.ring,
        warmView,
        sc.sampler,
        cacheWasm,
        outWasm,
        resWasm,
      );
      const nTsWarm = packIcebergDriftIntoTs(sc.ring, warmView, sc.sampler, cacheTs, outTs, resTs);
      expect(nWasmWarm).toBe(nTsWarm);
      expect(resWasm).toEqual({ count: nWasmWarm, cacheHit: true, probes: 0 });
      expect(resTs).toEqual(resWasm);
      assertZeroUlpParity(outWasm, outTs, nWasmWarm, `${sc.name}/warm`);
    }
  });

  it('keeps multi-cache alternation consistent, guards invalid/skip rings, and falls back when WebAssembly is unavailable', () => {
    const ringA = { ...debugRing(), seed: 101n };
    const ringB = { ...debugRing(), seed: 202n, ends: 'caps' as const, bands: 6 };
    const ocean: IcebergHeightSampler = () => -18.0;
    const cacheA = new IcebergDriftCellCache();
    const cacheB = new IcebergDriftCellCache();
    const refA = new IcebergDriftCellCache();
    const refB = new IcebergDriftCellCache();

    const len = ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS;
    const outWasm = new Float32Array(len);
    const outTs = new Float32Array(len);
    const resWasm: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
    const resTs: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };

    const viewA0 = { ...emptyViewState(), s: 1_200, u: 100 };
    const viewB0 = { ...emptyViewState(), s: 3_600, u: -400 };
    packIcebergDriftInto(ringA, viewA0, ocean, cacheA, outWasm, resWasm);
    packIcebergDriftInto(ringB, viewB0, ocean, cacheB, outWasm, resWasm);
    packIcebergDriftIntoTs(ringA, viewA0, ocean, refA, outTs, resTs);
    packIcebergDriftIntoTs(ringB, viewB0, ocean, refB, outTs, resTs);

    // Warm A again after B overwrote the shared WASM buffer
    const viewA1 = { ...viewA0, s: 1_215, u: 112 };
    const nA = packIcebergDriftInto(ringA, viewA1, ocean, cacheA, outWasm, resWasm);
    const nARef = packIcebergDriftIntoTs(ringA, viewA1, ocean, refA, outTs, resTs);
    expect(nA).toBe(nARef);
    expect(resWasm.cacheHit).toBe(true);
    expect(resWasm.probes).toBe(0);
    assertZeroUlpParity(outWasm, outTs, nA, 'multi-cache-reupload');

    // Invalid geometry & skip gates
    expect(
      packIcebergDriftInto(
        { ...ringA, circumferenceM: 0 },
        viewA0,
        ocean,
        cacheA,
        outWasm,
        resWasm,
      ),
    ).toBe(0);
    expect(
      packIcebergDriftInto({ ...ringA, oceanFraction: 0 }, viewA0, ocean, cacheA, outWasm, resWasm),
    ).toBe(0);
    expect(packIcebergDriftInto(ringA, viewA0, ocean, cacheA, new Float32Array(4), resWasm)).toBe(
      0,
    );

    // WebAssembly unavailable fallback -> restore seamlessly
    const savedWebAssembly = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    const cacheFallback = new IcebergDriftCellCache();
    const outFallback = new Float32Array(len);
    const resFallback: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(getIcebergDriftWasmKernel()).toBeNull();
      const nFbCold = packIcebergDriftInto(
        ringA,
        viewA0,
        ocean,
        cacheFallback,
        outFallback,
        resFallback,
      );
      expect(nFbCold).toBeGreaterThan(0);
      expect(resFallback.cacheHit).toBe(false);
      const nFbWarm = packIcebergDriftInto(
        ringA,
        viewA1,
        ocean,
        cacheFallback,
        outFallback,
        resFallback,
      );
      expect(nFbWarm).toBe(nARef);
      expect(resFallback).toEqual({ count: nARef, cacheHit: true, probes: 0 });
      assertZeroUlpParity(outFallback, outTs, nFbWarm, 'ts-fallback-matches-ref-same-cell');
    } finally {
      if (savedWebAssembly) {
        Object.defineProperty(globalThis, 'WebAssembly', savedWebAssembly);
      }
    }
    expect(getIcebergDriftWasmKernel()).not.toBeNull();
    const nAfterRestore = packIcebergDriftInto(
      ringA,
      viewA1,
      ocean,
      cacheFallback,
      outWasm,
      resWasm,
    );
    expect(nAfterRestore).toBe(nARef);
    expect(resWasm).toEqual({ count: nARef, cacheHit: true, probes: 0 });
    assertZeroUlpParity(outWasm, outTs, nAfterRestore, 'post-restore-wasm-sync');
  });

  it('meets Rule-9 10x warm (< 1.0 ms) and cold (< 5.0 ms) CPU budgets', async () => {
    const ring = { ...debugRing(), seed: 287419n };
    const ocean: IcebergHeightSampler = () => -28.0;
    const len = ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS;
    const outWasm = new Float32Array(len);
    const outTs = new Float32Array(len);
    const cacheWarm = new IcebergDriftCellCache();
    const cacheCold = new IcebergDriftCellCache();
    const cacheTs = new IcebergDriftCellCache();
    const res: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
    const view = { ...emptyViewState(), s: 2_048, u: 64 };

    packIcebergDriftInto(ring, view, ocean, cacheWarm, outWasm, res);
    packIcebergDriftIntoTs(ring, view, ocean, cacheTs, outTs, res);

    // Real warm budget: 0.10 ms (Rule-9 10x CI cap: 1.0 ms).
    const mWarm = await measureBudget(
      () => packIcebergDriftInto(ring, view, ocean, cacheWarm, outWasm, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    // Real cold budget: 0.50 ms (Rule-9 10x CI cap: 5.0 ms).
    const mCold = await measureBudget(
      () => {
        cacheCold.invalidate();
        return packIcebergDriftInto(ring, view, ocean, cacheCold, outWasm, res);
      },
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    const mTsWarm = await measureBudget(
      () => packIcebergDriftIntoTs(ring, view, ocean, cacheTs, outTs, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );

    console.info(
      `[iceberg-drift-wasm] warm=${mWarm.ms.toFixed(4)} ms (norm=${mWarm.normalisedMs.toFixed(4)} ms) vs ts=${mTsWarm.ms.toFixed(4)} ms; cold=${mCold.ms.toFixed(4)} ms (norm=${mCold.normalisedMs.toFixed(4)} ms, factor=${mCold.runnerFactor.toFixed(2)})`,
    );

    expect(mWarm.normalisedMs).toBeLessThan(1.0);
    expect(mCold.normalisedMs).toBeLessThan(5.0);
  });
});
