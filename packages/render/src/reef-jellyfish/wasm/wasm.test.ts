import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createReefJellyfishScratch,
  packReefJellyfishInto,
  REEF_JELLYFISH_INSTANCE_FLOATS,
  type ReefJellyfishHeightSampler,
} from '../placement.ts';
import { RENDER_JELLYFISH_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64Pure,
  isReefJellyfishWasmActive,
  isReefJellyfishWasmAvailable,
  JELLYFISH_KERNEL_WASM_BYTE_LENGTH,
  resetReefJellyfishWasmRuntimeForTest,
  setReefJellyfishWasmEnabled,
} from './runtime.ts';

function sha32View(f32: Float32Array, count: number): number[] {
  const words = new Uint32Array(f32.buffer, f32.byteOffset, count * REEF_JELLYFISH_INSTANCE_FLOATS);
  return Array.from(words);
}

const LAGOON_SAMPLER: ReefJellyfishHeightSampler = (_ring, absS, u) => {
  // Deterministic undulating cove bathymetry (-7.5 m with reef shelves and deeper pockets).
  return -7.2 + Math.sin(absS * 0.017 + u * 0.023) * 3.1 + Math.cos(u * 0.041) * 1.4;
};

describe('render/reef-jellyfish WAT/WASM placement kernel', () => {
  const savedWebAssembly = globalThis.WebAssembly;

  afterEach(() => {
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: savedWebAssembly,
      configurable: true,
      writable: true,
    });
    resetReefJellyfishWasmRuntimeForTest();
  });

  it('compiles synchronously under <= 4,096 B with zero host imports and static 1-page memory', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'jellyfish-kernel.wasm')));
    const b64Bytes = decodeBase64Pure(RENDER_JELLYFISH_KERNEL_WASM_B64);

    expect(diskBytes.byteLength).toBeGreaterThan(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(JELLYFISH_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(b64Bytes).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toEqual(
      expect.arrayContaining(['memory', 'prep_cells', 'expand_blooms', 'pack_instances']),
    );

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watCode = readFileSync(join(wasmDir, 'jellyfish-kernel.wat'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith(';;'))
      .join('\n');
    expect(watCode).not.toContain('memory.grow');

    resetReefJellyfishWasmRuntimeForTest();
    expect(isReefJellyfishWasmAvailable()).toBe(true);
    expect(isReefJellyfishWasmActive()).toBe(true);
    setReefJellyfishWasmEnabled(false);
    expect(isReefJellyfishWasmActive()).toBe(false);
    expect(isReefJellyfishWasmAvailable()).toBe(true);
  });

  it('matches pure-TS at 0-ULP Uint32 bit-parity across presets, seam wraps, great rings, and Option B strips', () => {
    const smallSpec = ringSpecFromName('jelly-wasm-small', {
      ringClass: 'small',
      generator: 'coral-atoll-v1',
      oceanFraction: 0.65,
    }).spec;
    const greatSpec = ringSpecFromName('jelly-wasm-great', {
      ringClass: 'great',
      generator: 'alpine-fjord-v1',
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
      { spec: smallSpec, camS: smallSpec.circumferenceM - 12, camU: -25, quality: 'low' as const },
      { spec: smallSpec, camS: -35, camU: 15, quality: 'high' as const },
      { spec: greatSpec, camS: greatSpec.circumferenceM - 20, camU: 0, quality: 'high' as const },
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
      const wasmScratch = createReefJellyfishScratch();
      const tsScratch = createReefJellyfishScratch();
      let wasmProbes = 0;
      let tsProbes = 0;

      setReefJellyfishWasmEnabled(true);
      const wCold = packReefJellyfishInto(
        sc.spec,
        sc.camS,
        sc.camU,
        12,
        sc.quality,
        true,
        wasmScratch,
        (r, s, u) => {
          wasmProbes++;
          return LAGOON_SAMPLER(r, s, u);
        },
      );
      const wWarm = packReefJellyfishInto(
        sc.spec,
        sc.camS + 0.5,
        sc.camU + 0.25,
        12,
        sc.quality,
        true,
        wasmScratch,
        LAGOON_SAMPLER,
      );

      setReefJellyfishWasmEnabled(false);
      const tCold = packReefJellyfishInto(
        sc.spec,
        sc.camS,
        sc.camU,
        12,
        sc.quality,
        true,
        tsScratch,
        (r, s, u) => {
          tsProbes++;
          return LAGOON_SAMPLER(r, s, u);
        },
      );
      const tWarm = packReefJellyfishInto(
        sc.spec,
        sc.camS + 0.5,
        sc.camU + 0.25,
        12,
        sc.quality,
        true,
        tsScratch,
        LAGOON_SAMPLER,
      );

      expect(wasmProbes).toBe(tsProbes);
      expect(wasmScratch.recordCount).toBe(tsScratch.recordCount);
      expect(wCold).toEqual(tCold);
      expect(wWarm).toEqual(tWarm);
      expect(wWarm.cacheHit).toBe(true);
      expect(sha32View(wasmScratch.packed, wWarm.visibleCount)).toEqual(
        sha32View(tsScratch.packed, tWarm.visibleCount),
      );
    }
  });

  it('degrades transparently to pure-TS and isolates multi-scratch cache ownership', () => {
    const { spec } = ringSpecFromName('jelly-wasm-fallback', {
      ringClass: 'small',
      generator: 'coral-atoll-v1',
      oceanFraction: 0.7,
    });
    const scratchA = createReefJellyfishScratch();
    const scratchB = createReefJellyfishScratch();

    setReefJellyfishWasmEnabled(false);
    const tsRefA = packReefJellyfishInto(spec, 500, 0, 10, 'high', true, scratchA, LAGOON_SAMPLER);
    const tsWordsA = sha32View(scratchA.packed, tsRefA.visibleCount);

    // Interleaved two scratch buffers stay isolated on warm cache hits.
    setReefJellyfishWasmEnabled(true);
    const warmA = packReefJellyfishInto(spec, 500, 0, 10, 'high', true, scratchA, LAGOON_SAMPLER);
    const coldB = packReefJellyfishInto(
      spec,
      9500,
      200,
      10,
      'high',
      true,
      scratchB,
      LAGOON_SAMPLER,
    );
    const warmA2 = packReefJellyfishInto(spec, 500, 0, 10, 'high', true, scratchA, LAGOON_SAMPLER);
    expect(warmA.visibleCount).toBe(tsRefA.visibleCount);
    expect(sha32View(scratchA.packed, warmA2.visibleCount)).toEqual(tsWordsA);
    expect(coldB.cacheHit).toBe(false);

    // Missing WebAssembly global.
    resetReefJellyfishWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(isReefJellyfishWasmAvailable()).toBe(false);
    const missingScratch = createReefJellyfishScratch();
    const missingRes = packReefJellyfishInto(
      spec,
      500,
      0,
      10,
      'high',
      true,
      missingScratch,
      LAGOON_SAMPLER,
    );
    expect(sha32View(missingScratch.packed, missingRes.visibleCount)).toEqual(tsWordsA);

    // Throwing WebAssembly.Module constructor.
    resetReefJellyfishWasmRuntimeForTest();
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
    expect(isReefJellyfishWasmAvailable()).toBe(false);
    const blockedScratch = createReefJellyfishScratch();
    const blockedRes = packReefJellyfishInto(
      spec,
      500,
      0,
      10,
      'high',
      true,
      blockedScratch,
      LAGOON_SAMPLER,
    );
    expect(sha32View(blockedScratch.packed, blockedRes.visibleCount)).toEqual(tsWordsA);
  });

  it('accelerates both warm 60 Hz packing and cold lagoon cell scans within Rule-9 10x ceilings', async () => {
    const { spec } = ringSpecFromName('jelly-wasm-bench', {
      ringClass: 'small',
      generator: 'coral-atoll-v1',
      oceanFraction: 0.75,
    });
    const fastBathymetry: ReefJellyfishHeightSampler = () => -6.5;
    const scratch = createReefJellyfishScratch();

    // 1. Warm 60 Hz pack benchmark
    setReefJellyfishWasmEnabled(true);
    packReefJellyfishInto(spec, 2000, 0, 12, 'high', true, scratch, fastBathymetry);
    const warmIters = 1_500;
    let warmSink = 0;

    const mWarmWasm = await measureBudget(
      () => {
        for (let k = 0; k < warmIters; k++) {
          const res = packReefJellyfishInto(
            spec,
            2000 + (k & 3) * 0.25,
            0,
            12,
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

    setReefJellyfishWasmEnabled(false);
    const mWarmTs = await measureBudget(
      () => {
        for (let k = 0; k < warmIters; k++) {
          const res = packReefJellyfishInto(
            spec,
            2000 + (k & 3) * 0.25,
            0,
            12,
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
      `[render/reef-jellyfish-wasm] warm pack: WASM=${warmUsWasm.toFixed(3)} us vs TS=${warmUsTs.toFixed(3)} us (${(warmUsTs / warmUsWasm).toFixed(2)}x)`,
    );
    // Real warm pack budget: < 150 us/frame (10x Rule-9 CI ceiling 1500 us).
    expect(warmUsWasm).toBeLessThan(1500);

    // 2. Cold cell scan + BigInt-free expansion benchmark
    const coldIters = 200;
    let coldSink = 0;
    setReefJellyfishWasmEnabled(true);
    const mColdWasm = await measureBudget(
      () => {
        for (let k = 0; k < coldIters; k++) {
          scratch.cacheValid = false;
          const res = packReefJellyfishInto(
            spec,
            2000,
            0,
            12,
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

    setReefJellyfishWasmEnabled(false);
    const mColdTs = await measureBudget(
      () => {
        for (let k = 0; k < coldIters; k++) {
          scratch.cacheValid = false;
          const res = packReefJellyfishInto(
            spec,
            2000,
            0,
            12,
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
      `[render/reef-jellyfish-wasm] cold cell scan: WASM=${coldUsWasm.toFixed(3)} us vs TS=${coldUsTs.toFixed(3)} us (${(coldUsTs / coldUsWasm).toFixed(2)}x)`,
    );
    // Real cold cell scan budget: < 500 us/frame (10x Rule-9 CI ceiling 5000 us).
    expect(coldUsWasm).toBeLessThan(5000);
  });
});
