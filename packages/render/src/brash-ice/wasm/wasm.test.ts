import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BRASH_ICE_INSTANCE_FLOATS,
  BRASH_ICE_MAX_INSTANCES,
  BrashIceCellCache,
  type BrashIceHeightSampler,
  packBrashIceInto,
} from '../placement.ts';
import { RENDER_BRASH_KERNEL_WASM_B64 } from './bytes.ts';
import {
  BRASH_KERNEL_WASM_BYTE_LENGTH,
  decodeBase64Pure,
  isBrashIceWasmActive,
  isBrashIceWasmAvailable,
  resetBrashIceWasmRuntimeForTest,
  setBrashIceWasmEnabled,
} from './runtime.ts';

function uint32Words(f32: Float32Array, count: number): number[] {
  const words = new Uint32Array(f32.buffer, f32.byteOffset, count * BRASH_ICE_INSTANCE_FLOATS);
  return Array.from(words);
}

const GLACIAL_SAMPLER: BrashIceHeightSampler = (_ring, absS, u) => {
  return -14.0 + Math.sin(absS * 0.011 + u * 0.013) * 10.0 + Math.cos(u * 0.029) * 5.0;
};

describe('render/brash-ice WAT/WASM placement kernel', () => {
  const savedWebAssembly = globalThis.WebAssembly;

  afterEach(() => {
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: savedWebAssembly,
      configurable: true,
      writable: true,
    });
    resetBrashIceWasmRuntimeForTest();
  });

  it('compiles synchronously under <= 4,096 B with zero host imports and static 2-page memory', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'brash-kernel.wasm')));
    const b64Bytes = decodeBase64Pure(RENDER_BRASH_KERNEL_WASM_B64);

    expect(diskBytes.byteLength).toBeGreaterThan(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(BRASH_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(b64Bytes).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toEqual(
      expect.arrayContaining(['memory', 'prep_cells', 'eval_cells', 'pack_instances']),
    );

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(131_072);

    const watCode = readFileSync(join(wasmDir, 'brash-kernel.wat'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith(';;'))
      .join('\n');
    expect(watCode).not.toContain('memory.grow');

    resetBrashIceWasmRuntimeForTest();
    expect(isBrashIceWasmAvailable()).toBe(true);
    expect(isBrashIceWasmActive()).toBe(true);
    setBrashIceWasmEnabled(false);
    expect(isBrashIceWasmActive()).toBe(false);
    expect(isBrashIceWasmAvailable()).toBe(true);
  });

  it('matches pure-TS across presets, seam wraps, great rings, and Option B strips', () => {
    const glacialSpec = ringSpecFromName('brash-wasm-glacial', {
      ringClass: 'small',
      generator: 'glacial-lagoons-v1',
      oceanFraction: 0.7,
    }).spec;
    const greatSpec = ringSpecFromName('brash-wasm-great', {
      ringClass: 'great',
      generator: 'glacial-icecap-v1',
      oceanFraction: 0.6,
    }).spec;
    const cylEvenSpec: RingSpec = {
      ...glacialSpec,
      ends: 'caps',
      bands: 6,
      generator: 'glacial-lagoons-v1',
    };
    const cylOddSpec: RingSpec = {
      ...glacialSpec,
      ends: 'caps',
      bands: 3,
      generator: 'glacial-lagoons-v1',
    };

    const scenarios = [
      { spec: glacialSpec, camS: 1400, camU: 60, expectGlass: false },
      { spec: glacialSpec, camS: glacialSpec.circumferenceM - 24, camU: -50, expectGlass: false },
      { spec: glacialSpec, camS: -90, camU: 20, expectGlass: false },
      { spec: greatSpec, camS: greatSpec.circumferenceM - 30, camU: 0, expectGlass: false },
      { spec: cylEvenSpec, camS: cylEvenSpec.circumferenceM * 0.08, camU: 0, expectGlass: false },
      { spec: cylEvenSpec, camS: cylEvenSpec.circumferenceM * 0.25, camU: 0, expectGlass: true },
      { spec: cylOddSpec, camS: cylOddSpec.circumferenceM * 0.08, camU: 0, expectGlass: false },
    ];

    const outWasm = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);
    const outTs = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);

    for (const sc of scenarios) {
      const wasmCache = new BrashIceCellCache();
      const tsCache = new BrashIceCellCache();

      setBrashIceWasmEnabled(true);
      const wCold = packBrashIceInto(
        outWasm,
        wasmCache,
        sc.spec,
        sc.camS,
        sc.camU,
        55,
        GLACIAL_SAMPLER,
        true,
      );
      const wWarm = packBrashIceInto(
        outWasm,
        wasmCache,
        sc.spec,
        sc.camS + 1.5,
        sc.camU + 0.5,
        55,
        GLACIAL_SAMPLER,
        true,
      );

      setBrashIceWasmEnabled(false);
      const tCold = packBrashIceInto(
        outTs,
        tsCache,
        sc.spec,
        sc.camS,
        sc.camU,
        55,
        GLACIAL_SAMPLER,
        true,
      );
      const tWarm = packBrashIceInto(
        outTs,
        tsCache,
        sc.spec,
        sc.camS + 1.5,
        sc.camU + 0.5,
        55,
        GLACIAL_SAMPLER,
        true,
      );

      expect(wCold).toEqual(tCold);
      expect(wWarm).toEqual(tWarm);
      expect(wWarm.cacheHit).toBe(true);
      if (sc.expectGlass) {
        expect(wWarm.visibleCount).toBe(0);
      } else {
        expect(wWarm.visibleCount).toBeGreaterThan(0);
      }
      expect(wasmCache.anchors.length).toBe(tsCache.anchors.length);
      expect(uint32Words(outWasm, wWarm.visibleCount)).toEqual(
        uint32Words(outTs, tWarm.visibleCount),
      );
    }
  });

  it('degrades transparently to pure-TS and isolates multi-cache ownership', () => {
    const { spec } = ringSpecFromName('brash-wasm-fallback', {
      ringClass: 'small',
      generator: 'glacial-lagoons-v1',
      oceanFraction: 0.7,
    });
    const cacheA = new BrashIceCellCache();
    const cacheB = new BrashIceCellCache();
    const outA = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);
    const outB = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);

    setBrashIceWasmEnabled(false);
    const tsRef = packBrashIceInto(outA, cacheA, spec, 800, 0, 50, GLACIAL_SAMPLER, true);
    const tsWords = uint32Words(outA, tsRef.visibleCount);

    setBrashIceWasmEnabled(true);
    const warmA = packBrashIceInto(outA, cacheA, spec, 800, 0, 50, GLACIAL_SAMPLER, true);
    const coldB = packBrashIceInto(outB, cacheB, spec, 15000, 120, 50, GLACIAL_SAMPLER, true);
    const warmA2 = packBrashIceInto(outA, cacheA, spec, 800, 0, 50, GLACIAL_SAMPLER, true);
    expect(warmA.visibleCount).toBe(tsRef.visibleCount);
    expect(uint32Words(outA, warmA2.visibleCount)).toEqual(tsWords);
    expect(coldB.cacheHit).toBe(false);

    // Missing WebAssembly global.
    resetBrashIceWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(isBrashIceWasmAvailable()).toBe(false);
    const missingCache = new BrashIceCellCache();
    const missingRes = packBrashIceInto(
      outA,
      missingCache,
      spec,
      800,
      0,
      50,
      GLACIAL_SAMPLER,
      true,
    );
    expect(uint32Words(outA, missingRes.visibleCount)).toEqual(tsWords);

    // Throwing WebAssembly.Module constructor.
    resetBrashIceWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: {
        Module: () => {
          throw new Error('CSP blocked wasm');
        },
        Instance: savedWebAssembly.Instance,
        Memory: savedWebAssembly.Memory,
      },
      configurable: true,
      writable: true,
    });
    expect(isBrashIceWasmAvailable()).toBe(false);
    const blockedCache = new BrashIceCellCache();
    const blockedRes = packBrashIceInto(
      outA,
      blockedCache,
      spec,
      800,
      0,
      50,
      GLACIAL_SAMPLER,
      true,
    );
    expect(uint32Words(outA, blockedRes.visibleCount)).toEqual(tsWords);
  });

  it('benchmarks warm 60 Hz packing and cold 441-cell spiral scans within Rule-9 10x ceilings', async () => {
    const { spec } = ringSpecFromName('brash-wasm-bench', {
      ringClass: 'small',
      generator: 'glacial-lagoons-v1',
      oceanFraction: 0.75,
    });
    const fastSampler: BrashIceHeightSampler = () => -8.0;
    const cache = new BrashIceCellCache();
    const out = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);

    // 1. Warm 60 Hz pack benchmark
    setBrashIceWasmEnabled(true);
    packBrashIceInto(out, cache, spec, 2000, 0, 55, fastSampler, true);
    const warmIters = 1_500;
    let warmSink = 0;

    const mWarmWasm = await measureBudget(
      () => {
        for (let k = 0; k < warmIters; k++) {
          const res = packBrashIceInto(
            out,
            cache,
            spec,
            2000 + (k & 3) * 0.25,
            0,
            55,
            fastSampler,
            true,
          );
          warmSink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 8 },
    );

    setBrashIceWasmEnabled(false);
    const mWarmTs = await measureBudget(
      () => {
        for (let k = 0; k < warmIters; k++) {
          const res = packBrashIceInto(
            out,
            cache,
            spec,
            2000 + (k & 3) * 0.25,
            0,
            55,
            fastSampler,
            true,
          );
          warmSink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 8 },
    );
    expect(warmSink).toBeGreaterThan(0);

    const warmUsWasm = (mWarmWasm.normalisedMs * 1000) / warmIters;
    const warmUsTs = (mWarmTs.normalisedMs * 1000) / warmIters;
    console.info(
      `[render/brash-ice-wasm] warm pack: WASM=${warmUsWasm.toFixed(3)} us vs TS=${warmUsTs.toFixed(3)} us (${(warmUsTs / warmUsWasm).toFixed(2)}x)`,
    );
    // Real warm pack budget: < 200 us/frame (10x Rule-9 CI ceiling 2000 us).
    expect(warmUsWasm).toBeLessThan(2000);

    // 2. Cold 441-cell scan benchmark
    const coldIters = 200;
    let coldSink = 0;
    setBrashIceWasmEnabled(true);
    const mColdWasm = await measureBudget(
      () => {
        for (let k = 0; k < coldIters; k++) {
          cache.clear();
          const res = packBrashIceInto(out, cache, spec, 2000, 0, 55, fastSampler, true);
          coldSink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 6 },
    );

    setBrashIceWasmEnabled(false);
    const mColdTs = await measureBudget(
      () => {
        for (let k = 0; k < coldIters; k++) {
          cache.clear();
          const res = packBrashIceInto(out, cache, spec, 2000, 0, 55, fastSampler, true);
          coldSink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 6 },
    );
    expect(coldSink).toBeGreaterThan(0);

    const coldUsWasm = (mColdWasm.normalisedMs * 1000) / coldIters;
    const coldUsTs = (mColdTs.normalisedMs * 1000) / coldIters;
    console.info(
      `[render/brash-ice-wasm] cold cell scan: WASM=${coldUsWasm.toFixed(3)} us vs TS=${coldUsTs.toFixed(3)} us (${(coldUsTs / coldUsWasm).toFixed(2)}x)`,
    );
    // Real cold cell scan budget: < 500 us/frame (10x Rule-9 CI ceiling 5000 us).
    expect(coldUsWasm).toBeLessThan(5000);
  });
});
