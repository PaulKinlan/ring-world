import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLagoonTurtlesScratch,
  LAGOON_TURTLES_INSTANCE_FLOATS,
  type LagoonTurtlesHeightSampler,
  packLagoonTurtlesInto,
} from '../placement.ts';
import { RENDER_TURTLES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64Pure,
  isLagoonTurtlesWasmActive,
  isLagoonTurtlesWasmAvailable,
  resetLagoonTurtlesWasmRuntimeForTest,
  setLagoonTurtlesWasmEnabled,
  TURTLES_KERNEL_WASM_BYTE_LENGTH,
} from './runtime.ts';

function uint32Words(f32: Float32Array, count: number): number[] {
  const words = new Uint32Array(f32.buffer, f32.byteOffset, count * LAGOON_TURTLES_INSTANCE_FLOATS);
  return Array.from(words);
}

const REEF_SAMPLER: LagoonTurtlesHeightSampler = (_ring, absS, u) => {
  return -6.5 + Math.sin(absS * 0.015 + u * 0.021) * 2.8 + Math.cos(u * 0.037) * 1.3;
};

describe('render/lagoon-turtles WAT/WASM placement kernel', () => {
  const savedWebAssembly = globalThis.WebAssembly;

  afterEach(() => {
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: savedWebAssembly,
      configurable: true,
      writable: true,
    });
    resetLagoonTurtlesWasmRuntimeForTest();
  });

  it('compiles synchronously under <= 4,096 B with zero host imports and static 1-page memory', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'turtles-kernel.wasm')));
    const b64Bytes = decodeBase64Pure(RENDER_TURTLES_KERNEL_WASM_B64);

    expect(diskBytes.byteLength).toBeGreaterThan(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(TURTLES_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(b64Bytes).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toEqual(
      expect.arrayContaining(['memory', 'prep_cells', 'expand_cells', 'pack_instances']),
    );

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watCode = readFileSync(join(wasmDir, 'turtles-kernel.wat'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith(';;'))
      .join('\n');
    expect(watCode).not.toContain('memory.grow');

    resetLagoonTurtlesWasmRuntimeForTest();
    expect(isLagoonTurtlesWasmAvailable()).toBe(true);
    expect(isLagoonTurtlesWasmActive()).toBe(true);
    setLagoonTurtlesWasmEnabled(false);
    expect(isLagoonTurtlesWasmActive()).toBe(false);
    expect(isLagoonTurtlesWasmAvailable()).toBe(true);
  });

  it('matches pure-TS at 0-ULP Uint32 bit-parity across presets, seam wraps, great rings, and Option B strips', () => {
    const smallSpec = ringSpecFromName('turtles-wasm-small', {
      ringClass: 'small',
      generator: 'coral-atoll-v1',
      oceanFraction: 0.65,
    }).spec;
    const greatSpec = ringSpecFromName('turtles-wasm-great', {
      ringClass: 'great',
      generator: 'archipelago-v1',
      oceanFraction: 0.55,
    }).spec;
    const cylEvenSpec: RingSpec = {
      ...smallSpec,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const cylOddSpec: RingSpec = {
      ...smallSpec,
      ends: 'caps',
      bands: 3,
      generator: 'oneill-banded-v1',
    };

    const scenarios = [
      { spec: smallSpec, camS: 1200, camU: 40, quality: 'high' as const },
      { spec: smallSpec, camS: smallSpec.circumferenceM - 15, camU: -30, quality: 'low' as const },
      { spec: smallSpec, camS: -40, camU: 10, quality: 'high' as const },
      { spec: greatSpec, camS: greatSpec.circumferenceM - 25, camU: 0, quality: 'high' as const },
      {
        spec: cylEvenSpec,
        camS: cylEvenSpec.circumferenceM * 0.25,
        camU: 0,
        quality: 'high' as const,
      },
      {
        spec: cylOddSpec,
        camS: cylOddSpec.circumferenceM * 0.16,
        camU: 0,
        quality: 'high' as const,
      },
    ];

    for (const sc of scenarios) {
      const wasmScratch = createLagoonTurtlesScratch();
      const tsScratch = createLagoonTurtlesScratch();
      let wasmProbes = 0;
      let tsProbes = 0;

      setLagoonTurtlesWasmEnabled(true);
      const wCold = packLagoonTurtlesInto(
        sc.spec,
        sc.camS,
        sc.camU,
        14,
        sc.quality,
        true,
        wasmScratch,
        (r, s, u) => {
          wasmProbes++;
          return REEF_SAMPLER(r, s, u);
        },
      );
      const wWarm = packLagoonTurtlesInto(
        sc.spec,
        sc.camS + 0.5,
        sc.camU + 0.25,
        14,
        sc.quality,
        true,
        wasmScratch,
        REEF_SAMPLER,
      );

      setLagoonTurtlesWasmEnabled(false);
      const tCold = packLagoonTurtlesInto(
        sc.spec,
        sc.camS,
        sc.camU,
        14,
        sc.quality,
        true,
        tsScratch,
        (r, s, u) => {
          tsProbes++;
          return REEF_SAMPLER(r, s, u);
        },
      );
      const tWarm = packLagoonTurtlesInto(
        sc.spec,
        sc.camS + 0.5,
        sc.camU + 0.25,
        14,
        sc.quality,
        true,
        tsScratch,
        REEF_SAMPLER,
      );

      expect(wasmProbes).toBe(tsProbes);
      expect(wasmScratch.recordCount).toBe(tsScratch.recordCount);
      expect(wCold).toEqual(tCold);
      expect(wWarm).toEqual(tWarm);
      expect(wWarm.cacheHit).toBe(true);
      expect(uint32Words(wasmScratch.packed, wWarm.visibleCount)).toEqual(
        uint32Words(tsScratch.packed, tWarm.visibleCount),
      );
    }
  });

  it('degrades transparently to pure-TS and isolates multi-scratch cache ownership', () => {
    const { spec } = ringSpecFromName('turtles-wasm-fallback', {
      ringClass: 'small',
      generator: 'coral-atoll-v1',
      oceanFraction: 0.7,
    });
    const scratchA = createLagoonTurtlesScratch();
    const scratchB = createLagoonTurtlesScratch();

    setLagoonTurtlesWasmEnabled(false);
    const tsRefA = packLagoonTurtlesInto(spec, 600, 0, 12, 'high', true, scratchA, REEF_SAMPLER);
    const tsWordsA = uint32Words(scratchA.packed, tsRefA.visibleCount);

    setLagoonTurtlesWasmEnabled(true);
    const warmA = packLagoonTurtlesInto(spec, 600, 0, 12, 'high', true, scratchA, REEF_SAMPLER);
    const coldB = packLagoonTurtlesInto(spec, 9800, 200, 12, 'high', true, scratchB, REEF_SAMPLER);
    const warmA2 = packLagoonTurtlesInto(spec, 600, 0, 12, 'high', true, scratchA, REEF_SAMPLER);
    expect(warmA.visibleCount).toBe(tsRefA.visibleCount);
    expect(uint32Words(scratchA.packed, warmA2.visibleCount)).toEqual(tsWordsA);
    expect(coldB.cacheHit).toBe(false);

    // Missing WebAssembly global.
    resetLagoonTurtlesWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(isLagoonTurtlesWasmAvailable()).toBe(false);
    const missingScratch = createLagoonTurtlesScratch();
    const missingRes = packLagoonTurtlesInto(
      spec,
      600,
      0,
      12,
      'high',
      true,
      missingScratch,
      REEF_SAMPLER,
    );
    expect(uint32Words(missingScratch.packed, missingRes.visibleCount)).toEqual(tsWordsA);

    // Throwing WebAssembly.Module constructor.
    resetLagoonTurtlesWasmRuntimeForTest();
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
    expect(isLagoonTurtlesWasmAvailable()).toBe(false);
    const blockedScratch = createLagoonTurtlesScratch();
    const blockedRes = packLagoonTurtlesInto(
      spec,
      600,
      0,
      12,
      'high',
      true,
      blockedScratch,
      REEF_SAMPLER,
    );
    expect(uint32Words(blockedScratch.packed, blockedRes.visibleCount)).toEqual(tsWordsA);
  });

  it('accelerates both warm 60 Hz packing and cold shallow-reef cell scans within Rule-9 10x ceilings', async () => {
    const { spec } = ringSpecFromName('turtles-wasm-bench', {
      ringClass: 'small',
      generator: 'coral-atoll-v1',
      oceanFraction: 0.75,
    });
    const fastBathymetry: LagoonTurtlesHeightSampler = () => -6.0;
    const scratch = createLagoonTurtlesScratch();

    // 1. Warm 60 Hz pack benchmark
    setLagoonTurtlesWasmEnabled(true);
    packLagoonTurtlesInto(spec, 2000, 0, 14, 'high', true, scratch, fastBathymetry);
    const warmIters = 1_500;
    let warmSink = 0;

    const mWarmWasm = await measureBudget(
      () => {
        for (let k = 0; k < warmIters; k++) {
          const res = packLagoonTurtlesInto(
            spec,
            2000 + (k & 3) * 0.25,
            0,
            14,
            'high',
            true,
            scratch,
            fastBathymetry,
          );
          warmSink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 8 },
    );

    setLagoonTurtlesWasmEnabled(false);
    const mWarmTs = await measureBudget(
      () => {
        for (let k = 0; k < warmIters; k++) {
          const res = packLagoonTurtlesInto(
            spec,
            2000 + (k & 3) * 0.25,
            0,
            14,
            'high',
            true,
            scratch,
            fastBathymetry,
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
      `[render/lagoon-turtles-wasm] warm pack: WASM=${warmUsWasm.toFixed(3)} us vs TS=${warmUsTs.toFixed(3)} us (${(warmUsTs / warmUsWasm).toFixed(2)}x)`,
    );
    // Real warm pack budget: < 150 us/frame (10x Rule-9 CI ceiling 1500 us).
    expect(warmUsWasm).toBeLessThan(1500);

    // 2. Cold cell scan + BigInt-free expansion benchmark
    const coldIters = 200;
    let coldSink = 0;
    setLagoonTurtlesWasmEnabled(true);
    const mColdWasm = await measureBudget(
      () => {
        for (let k = 0; k < coldIters; k++) {
          scratch.cacheValid = false;
          const res = packLagoonTurtlesInto(
            spec,
            2000,
            0,
            14,
            'high',
            true,
            scratch,
            fastBathymetry,
          );
          coldSink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 6 },
    );

    setLagoonTurtlesWasmEnabled(false);
    const mColdTs = await measureBudget(
      () => {
        for (let k = 0; k < coldIters; k++) {
          scratch.cacheValid = false;
          const res = packLagoonTurtlesInto(
            spec,
            2000,
            0,
            14,
            'high',
            true,
            scratch,
            fastBathymetry,
          );
          coldSink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 6 },
    );
    expect(coldSink).toBeGreaterThan(0);

    const coldUsWasm = (mColdWasm.normalisedMs * 1000) / coldIters;
    const coldUsTs = (mColdTs.normalisedMs * 1000) / coldIters;
    console.info(
      `[render/lagoon-turtles-wasm] cold cell scan: WASM=${coldUsWasm.toFixed(3)} us vs TS=${coldUsTs.toFixed(3)} us (${(coldUsTs / coldUsWasm).toFixed(2)}x)`,
    );
    // Real cold cell scan budget: < 500 us/frame (10x Rule-9 CI ceiling 5000 us).
    expect(coldUsWasm).toBeLessThan(5000);
  });
});
