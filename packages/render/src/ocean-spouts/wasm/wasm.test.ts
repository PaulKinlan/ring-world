import { readFileSync } from 'node:fs';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createOceanSpoutsScratch,
  OCEAN_SPOUTS_INSTANCE_FLOATS,
  type OceanSpoutsHeightSampler,
  type OceanSpoutsScratch,
  packOceanSpoutsInto,
  packOceanSpoutsIntoTs,
} from '../placement.ts';
import { OCEAN_SPOUTS_KERNEL_WASM_B64, OCEAN_SPOUTS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  createOceanSpoutsWasmKernel,
  decodeWasmBase64,
  getOceanSpoutsWasmKernel,
  OCEAN_SPOUTS_WASM_PAGE_BYTES,
} from './index.ts';

function assertZeroUlpArrayParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
  label: string,
): void {
  const uActual = new Uint32Array(actual.buffer, actual.byteOffset, count);
  const uExpected = new Uint32Array(expected.buffer, expected.byteOffset, count);
  for (let i = 0; i < count; i++) {
    if (!Object.is(actual[i], expected[i]) || uActual[i] !== uExpected[i]) {
      throw new Error(
        `${label}: mismatch at float ${i}: actual=${actual[i]} (0x${uActual[i]?.toString(16)}) expected=${expected[i]} (0x${uExpected[i]?.toString(16)})`,
      );
    }
  }
}

function assertScratchParity(
  actual: OceanSpoutsScratch,
  expected: OceanSpoutsScratch,
  label: string,
) {
  expect(actual.podCount, `${label} podCount`).toBe(expected.podCount);
  expect(actual.lastCacheHit, `${label} lastCacheHit`).toBe(expected.lastCacheHit);
  expect(actual.lastProbeCount, `${label} lastProbeCount`).toBe(expected.lastProbeCount);
  expect(actual.lastActivePods, `${label} lastActivePods`).toBe(expected.lastActivePods);
  for (let i = 0; i < actual.podCount; i++) {
    expect(actual.podAbsS[i], `${label} podAbsS[${i}]`).toBe(expected.podAbsS[i]);
  }
}

describe('OceanSpouts WAT/WASM placement kernel', () => {
  it('enforces <= 4,096 B sync budget, zero imports, 1-page static memory, and pure-JS runtime', () => {
    expect(OCEAN_SPOUTS_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);
    const bytes = decodeWasmBase64(OCEAN_SPOUTS_KERNEL_WASM_B64);
    expect(bytes.byteLength).toBe(OCEAN_SPOUTS_KERNEL_WASM_BYTES);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual([
      'buildSpoutCache',
      'collectSpoutCandidates',
      'mem',
      'packSpoutFrame',
    ]);

    const kernel = createOceanSpoutsWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.memoryBytes).toBe(OCEAN_SPOUTS_WASM_PAGE_BYTES);

    const watRaw = readFileSync(new URL('./ocean-spouts-kernel.wat', import.meta.url), 'utf8');
    const watNoComments = watRaw.replace(/;;.*$/gm, '');
    expect(watNoComments).toContain('(memory (export "mem") 1 1)');
    expect(watNoComments).not.toContain('memory.grow');

    const indexSrc = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(indexSrc).not.toMatch(/\batob\b/);
    expect(indexSrc).not.toMatch(/\bBuffer\b/);
    expect(indexSrc).not.toMatch(/\bfetch\b/);
    expect(indexSrc).not.toContain('performance.now');
  });

  it('matches TS reference bit-for-bit (0-ULP Uint32Array) across 64-bit seeds, seam wraps, O’Neill Option B, and patchy bathymetry', () => {
    const base = debugRing();
    const bandedOneill: RingSpec = {
      ...base,
      seed: 0x4f4e45494c4c9911n,
      radiusM: 3_260,
      circumferenceM: 20_480,
      widthM: 32_000,
      ends: 'caps',
      bands: 6,
    };
    const optionA: RingSpec = {
      ...base,
      seed: 0xfedcba9876543210n,
      ends: 'caps',
      bands: 1,
      circumferenceM: 12_288,
      widthM: 8_000,
    };
    const tinyCirc: RingSpec = {
      ...base,
      seed: 0x1122334455667788n,
      circumferenceM: 600,
      widthM: 4_000,
    };

    const deepOcean: OceanSpoutsHeightSampler = () => -32.0;
    const patchyOcean: OceanSpoutsHeightSampler = (_ring, absS, u) => {
      const wave = Math.sin(absS * 0.0023) * Math.cos(u * 0.0029);
      if (wave > 0.78) return Number.NaN;
      if (wave < -0.82) return Number.NEGATIVE_INFINITY;
      return -17.0 + wave * 6.0; // exercises -14.0 m cutoff cleanly
    };

    const scenarios = [
      {
        name: 'open-seam-negative-s-64bit-seed',
        ring: { ...base, seed: 0x123456789abcdef0n },
        camS: -45.5,
        camU: -512.25,
        simTimeS: 26.5,
        sampler: deepOcean,
        capacity: 48,
      },
      {
        name: 'open-seam-high-s-patchy',
        ring: { ...base, seed: 0x9e3779b97f4a7c15n },
        camS: base.circumferenceM - 30.25,
        camU: 480.75,
        simTimeS: 103.4,
        sampler: patchyOcean,
        capacity: 48,
      },
      {
        name: 'oneill-option-b-bands-6',
        ring: bandedOneill,
        camS: 3_400,
        camU: -950,
        simTimeS: 14.2,
        sampler: patchyOcean,
        capacity: 48,
      },
      {
        name: 'oneill-option-a-capped-small-cap',
        ring: optionA,
        camS: 6_100,
        camU: 1_200,
        simTimeS: 38.75,
        sampler: deepOcean,
        capacity: 8,
      },
      {
        name: 'tiny-circ-wrap',
        ring: tinyCirc,
        camS: 410,
        camU: 120,
        simTimeS: 19.8,
        sampler: deepOcean,
        capacity: 48,
      },
    ];

    for (const sc of scenarios) {
      const scratchWasm = createOceanSpoutsScratch(sc.capacity);
      const scratchTs = createOceanSpoutsScratch(sc.capacity);

      const nWasm = packOceanSpoutsInto(
        sc.ring,
        sc.camS,
        sc.camU,
        sc.simTimeS,
        sc.sampler,
        scratchWasm,
      );
      const nTs = packOceanSpoutsIntoTs(
        sc.ring,
        sc.camS,
        sc.camU,
        sc.simTimeS,
        sc.sampler,
        scratchTs,
      );

      expect(nWasm).toBe(nTs);
      assertScratchParity(scratchWasm, scratchTs, `${sc.name}/cold`);
      assertZeroUlpArrayParity(
        scratchWasm.instances,
        scratchTs.instances,
        nWasm * OCEAN_SPOUTS_INSTANCE_FLOATS,
        `${sc.name}/cold-instances`,
      );

      // Warm sub-cell move + time advance
      const nWasmWarm = packOceanSpoutsInto(
        sc.ring,
        sc.camS - 4.5,
        sc.camU + 3.25,
        sc.simTimeS + 2.35,
        sc.sampler,
        scratchWasm,
      );
      const nTsWarm = packOceanSpoutsIntoTs(
        sc.ring,
        sc.camS - 4.5,
        sc.camU + 3.25,
        sc.simTimeS + 2.35,
        sc.sampler,
        scratchTs,
      );

      expect(nWasmWarm).toBe(nTsWarm);
      expect(scratchWasm.lastCacheHit).toBe(true);
      expect(scratchWasm.lastProbeCount).toBe(0);
      assertScratchParity(scratchWasm, scratchTs, `${sc.name}/warm`);
      assertZeroUlpArrayParity(
        scratchWasm.instances,
        scratchTs.instances,
        nWasmWarm * OCEAN_SPOUTS_INSTANCE_FLOATS,
        `${sc.name}/warm-instances`,
      );
    }
  });

  it('keeps multi-scratch alternation consistent, guards invalid geometry, and falls back when WebAssembly is unavailable', () => {
    const ringA = { ...debugRing(), seed: 0xaaaa1111bbbb2222n };
    const ringB = { ...debugRing(), seed: 0xcccc3333dddd4444n, ends: 'caps' as const, bands: 6 };
    const ocean: OceanSpoutsHeightSampler = () => -28.0;

    const scratchA = createOceanSpoutsScratch();
    const scratchB = createOceanSpoutsScratch();
    const refA = createOceanSpoutsScratch();

    packOceanSpoutsInto(ringA, 2_000, 100, 18.5, ocean, scratchA);
    packOceanSpoutsInto(ringB, 4_200, -300, 18.5, ocean, scratchB);
    packOceanSpoutsIntoTs(ringA, 2_000, 100, 18.5, ocean, refA);

    const nA = packOceanSpoutsInto(ringA, 2_015, 110, 21.0, ocean, scratchA);
    const nRef = packOceanSpoutsIntoTs(ringA, 2_015, 110, 21.0, ocean, refA);
    expect(nA).toBe(nRef);
    expect(scratchA.lastCacheHit).toBe(true);
    expect(scratchA.lastProbeCount).toBe(0);
    assertScratchParity(scratchA, refA, 'multi-scratch-reupload');
    assertZeroUlpArrayParity(
      scratchA.instances,
      refA.instances,
      nA * OCEAN_SPOUTS_INSTANCE_FLOATS,
      'multi-scratch-instances',
    );

    // Invalid circumference & dry land
    expect(packOceanSpoutsInto({ ...ringA, circumferenceM: 0 }, 0, 0, 10, ocean, scratchA)).toBe(0);
    expect(packOceanSpoutsInto(ringA, 0, 0, 10, () => 5, createOceanSpoutsScratch())).toBe(0);

    // WebAssembly unavailable fallback -> restore seamlessly
    const savedWebAssembly = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    const scratchFb = createOceanSpoutsScratch();
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(getOceanSpoutsWasmKernel()).toBeNull();
      const nColdFb = packOceanSpoutsInto(ringA, 2_000, 100, 18.5, ocean, scratchFb);
      expect(nColdFb).toBeGreaterThanOrEqual(0);
      expect(scratchFb.lastCacheHit).toBe(false);

      const nWarmFb = packOceanSpoutsInto(ringA, 2_015, 110, 21.0, ocean, scratchFb);
      expect(nWarmFb).toBe(nRef);
      expect(scratchFb.lastCacheHit).toBe(true);
      expect(scratchFb.lastProbeCount).toBe(0);
      assertZeroUlpArrayParity(
        scratchFb.instances,
        refA.instances,
        nWarmFb * OCEAN_SPOUTS_INSTANCE_FLOATS,
        'ts-fallback-warm-parity',
      );
    } finally {
      if (savedWebAssembly) {
        Object.defineProperty(globalThis, 'WebAssembly', savedWebAssembly);
      }
    }
    expect(getOceanSpoutsWasmKernel()).not.toBeNull();
    const nAfterRestore = packOceanSpoutsInto(ringA, 2_015, 110, 21.0, ocean, scratchFb);
    expect(nAfterRestore).toBe(nRef);
    expect(scratchFb.lastCacheHit).toBe(true);
    expect(scratchFb.lastProbeCount).toBe(0);
    assertZeroUlpArrayParity(
      scratchFb.instances,
      refA.instances,
      nAfterRestore * OCEAN_SPOUTS_INSTANCE_FLOATS,
      'post-restore-wasm-sync',
    );
  });

  it('meets Rule-9 10x warm (< 1.0 ms) and cold (< 5.0 ms) CPU budgets', async () => {
    const ring = { ...debugRing(), seed: 287419n };
    const ocean: OceanSpoutsHeightSampler = () => -28.0;
    const scratchWarm = createOceanSpoutsScratch();
    const scratchCold = createOceanSpoutsScratch();
    const scratchTs = createOceanSpoutsScratch();

    packOceanSpoutsInto(ring, 2_048, 64, 26.5, ocean, scratchWarm);
    packOceanSpoutsIntoTs(ring, 2_048, 64, 26.5, ocean, scratchTs);

    // Real warm budget: 0.10 ms (Rule-9 10x CI cap: 1.0 ms).
    const mWarm = await measureBudget(
      () => packOceanSpoutsInto(ring, 2_048, 64, 26.5, ocean, scratchWarm),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    // Real cold budget: 0.50 ms (Rule-9 10x CI cap: 5.0 ms).
    const mCold = await measureBudget(
      () => {
        scratchCold.cachedRing = null;
        return packOceanSpoutsInto(ring, 2_048, 64, 26.5, ocean, scratchCold);
      },
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    const mTsWarm = await measureBudget(
      () => packOceanSpoutsIntoTs(ring, 2_048, 64, 26.5, ocean, scratchTs),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );

    console.info(
      `[ocean-spouts-wasm] warm=${mWarm.ms.toFixed(4)} ms (norm=${mWarm.normalisedMs.toFixed(4)} ms) vs ts=${mTsWarm.ms.toFixed(4)} ms; cold=${mCold.ms.toFixed(4)} ms (norm=${mCold.normalisedMs.toFixed(4)} ms, factor=${mCold.runnerFactor.toFixed(2)})`,
    );

    expect(mWarm.normalisedMs).toBeLessThan(1.0);
    expect(mCold.normalisedMs).toBeLessThan(5.0);
  });
});
