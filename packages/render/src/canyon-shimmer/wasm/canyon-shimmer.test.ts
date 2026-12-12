// Parity, isolation, invariant, fallback, and Rule-9 performance budget tests
// for the zero-import <= 4,096 B `canyon-shimmer` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  CANYON_SHIMMER_INSTANCE_FLOATS,
  CANYON_SHIMMER_MAX_HIGH,
  CANYON_SHIMMER_MAX_LOW,
  CANYON_SHIMMER_UNIFORM_FLOATS,
  type CanyonShimmerHeightSampler,
  type CanyonShimmerViewInput,
  createCanyonShimmerScratch,
  packCanyonShimmerInto,
  packCanyonShimmerIntoTs,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  CANYON_SHIMMER_MAX_WASM_CELLS,
  getCanyonShimmerWasmBytes,
  getCanyonShimmerWasmKernel,
  resetCanyonShimmerWasmCacheForTests,
  setCanyonShimmerWasmFallbackForTest,
} from './index.ts';

function makeRing(generator: string, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    atmosphere: {
      ...base.atmosphere,
      ...(overrides.atmosphere ?? {}),
    },
    generator,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'badlands-hoodoos-v1'): RingSpec {
  return makeRing(generator, {
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
  });
}

function makeView(overrides: Partial<CanyonShimmerViewInput> = {}): CanyonShimmerViewInput {
  return {
    ts0: 0,
    s: 1_200,
    u: 0,
    h: 65,
    yaw: 0.35,
    pitch: -0.06,
    fovRad: 1.2,
    ...overrides,
  };
}

const badlandsSampler: CanyonShimmerHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 64 + sOffsetM;
  return 42 + 18 * Math.sin(worldS * 0.02) * Math.cos(uM * 0.02);
};

const nanGapSampler: CanyonShimmerHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const bucket = Math.floor(ts0 * 64 + sOffsetM + uM);
  if (bucket % 5 === 0) return Number.NaN;
  return bucket % 3 === 0 ? 1.5 : 18.4;
};

const floodedBasinSampler: CanyonShimmerHeightSampler = () => -10;

function assertZeroUlpParity(a: Float32Array, b: Float32Array, count: number, label: string): void {
  const bitsA = new Uint32Array(a.buffer, a.byteOffset, count);
  const bitsB = new Uint32Array(b.buffer, b.byteOffset, count);
  for (let i = 0; i < count; i++) {
    if (bitsA[i] !== bitsB[i]) {
      throw new Error(
        `Bitwise mismatch (${label}) at index ${i}: ${a[i]} (0x${bitsA[i]?.toString(16)}) vs ${b[i]} (0x${bitsB[i]?.toString(16)})`,
      );
    }
  }
}

afterEach(() => {
  setCanyonShimmerWasmFallbackForTest(false);
  resetCanyonShimmerWasmCacheForTests();
});

describe('canyon-shimmer zero-import WASM placement kernel', () => {
  it('enforces <= 4,096 B sync budget, zero imports, static 2-page memory, and pure-JS B64 LUT', () => {
    const bytes = getCanyonShimmerWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Array.from(bytes.subarray(0, 8))).toEqual([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('prepCanyonCells');
    expect(exportNames).toContain('evalCanyonVeils');
    expect(exportNames).toContain('packCanyonVeils');

    const kernel = getCanyonShimmerWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;
    expect(kernel.exports.mem.buffer.byteLength).toBe(131_072);
    expect(() => kernel.exports.mem.grow(1)).toThrow(RangeError);

    // Verify pure-JS B64 LUT works without global base64 helpers.
    const helperKey = ['at', 'ob'].join('');
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, helperKey);
    Object.defineProperty(globalThis, helperKey, {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error('global base64 helper must not be called');
      },
    });
    try {
      resetCanyonShimmerWasmCacheForTests();
      const fresh = getCanyonShimmerWasmKernel();
      expect(fresh).not.toBeNull();
    } finally {
      if (origDesc) {
        Object.defineProperty(globalThis, helperKey, origDesc);
      } else {
        delete (globalThis as Record<string, unknown>)[helperKey];
      }
    }
  });

  it('passes build.ts --check parity with committed .wasm and bytes.ts', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const buildPath = join(wasmDir, 'build.ts');
    const out = execFileSync(process.execPath, [buildPath, '--check'], { encoding: 'utf8' });
    expect(out).toContain('canyon-shimmer-kernel.wasm');

    if (resolveWat2Wasm() !== null) {
      expect(out).toContain('wasm check passed: committed .wasm and bytes.ts match .wat');
    }
  });

  it('matches TS reference at 0-ULP bitwise parity across presets, O-Neill 6/3 strips, seams, and NaN ground', () => {
    const scenarios: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      view: CanyonShimmerViewInput;
      timeS: number;
      reducedMotion: boolean;
      qualityHigh: boolean;
      sampler: CanyonShimmerHeightSampler | null;
      override: { sunElevRad?: number; shimmerGain?: number } | null;
    }> = [
      {
        name: 'badlands-high',
        ring: makeRing('badlands-hoodoos-v1'),
        view: makeView({ s: 1234.5, u: -420, h: 48 }),
        timeS: 42_000,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.52 },
      },
      {
        name: 'salt-flats-seam-high',
        ring: makeRing('salt-flats-v1', { seed: 42n }),
        view: makeView({ s: 63_990.2, u: 300, h: 35, yaw: -1.1 }),
        timeS: 45_123.75,
        reducedMotion: true,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.64 },
      },
      {
        name: 'mesa-neg-wrap-low-cap',
        ring: makeRing('mesa-buttes-v1', { seed: 987654321n }),
        view: makeView({ s: 12.1, u: 0, h: 52 }),
        timeS: 41_500,
        reducedMotion: false,
        qualityHigh: false,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.45 },
      },
      {
        name: 'oneill-6-even-land-and-border',
        ring: makeOneillRing(6, 'canyon-rift-v1'),
        view: makeView({ s: 4_200, u: 1_200, h: 60 }),
        timeS: 43_000,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.58 },
      },
      {
        name: 'oneill-3-odd-land-active',
        ring: makeOneillRing(3, 'desert-dunes-v1'),
        view: makeView({ s: 2_000, u: -900, h: 55 }),
        timeS: 43_200,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.55 },
      },
      {
        name: 'oneill-3-odd-window-seam',
        ring: makeOneillRing(3, 'desert-dunes-v1'),
        view: makeView({ s: 4_188, u: 0, h: 55 }),
        timeS: 43_200,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.55 },
      },
      {
        name: 'oneill-3-odd-window-empty',
        ring: makeOneillRing(3, 'desert-dunes-v1'),
        view: makeView({ s: 7_900, u: -900, h: 55 }),
        timeS: 43_200,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.55 },
      },
      {
        name: 'nan-low-ground-multibatch',
        ring: makeRing('badlands-hoodoos-v1'),
        view: makeView({ s: 8_800, u: 100, h: 42 }),
        timeS: 44_000,
        reducedMotion: false,
        qualityHigh: true,
        sampler: nanGapSampler,
        override: { sunElevRad: 0.52 },
      },
      {
        name: 'flooded-no-ground',
        ring: makeRing('badlands-hoodoos-v1'),
        view: makeView({ s: 8_800, u: 100, h: 42 }),
        timeS: 44_000,
        reducedMotion: false,
        qualityHigh: true,
        sampler: floodedBasinSampler,
        override: { sunElevRad: 0.52 },
      },
      {
        name: 'synthetic-default-light-at',
        ring: makeRing('badlands-hoodoos-v1'),
        view: makeView({ s: 2_500, u: 50, h: 48 }),
        timeS: 43_200,
        reducedMotion: false,
        qualityHigh: true,
        sampler: null,
        override: null,
      },
      {
        name: 'great-1au-mid',
        ring: makeRing('badlands-hoodoos-v1', {
          radiusM: 149_597_870_700,
          circumferenceM: Math.round(2 * Math.PI * 149_597_870_700),
          widthM: 400_000,
          seed: 0xfeedfacecafebeefn,
        }),
        view: makeView({
          ts0: Math.floor(5e11 / 64),
          s: 5e11 - Math.floor(5e11 / 64) * 64,
          u: 12_000,
          h: 50,
        }),
        timeS: 43_200,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.55 },
      },
      {
        name: 'great-1au-seam',
        ring: makeRing('salt-flats-v1', {
          radiusM: 149_597_870_700,
          circumferenceM: Math.round(2 * Math.PI * 149_597_870_700),
          widthM: 400_000,
          seed: 0x0123456789abcdefn,
        }),
        view: makeView({
          ts0: Math.floor((Math.round(2 * Math.PI * 149_597_870_700) - 25) / 64),
          s: (Math.round(2 * Math.PI * 149_597_870_700) - 25) % 64,
          u: -5_000,
          h: 48,
        }),
        timeS: 43_200,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.55 },
      },
      {
        name: 'non-arid-skip',
        ring: makeRing('ring-v1'),
        view: makeView(),
        timeS: 43_200,
        reducedMotion: false,
        qualityHigh: true,
        sampler: badlandsSampler,
        override: { sunElevRad: 0.6 },
      },
    ];

    for (const sc of scenarios) {
      const sTs = createCanyonShimmerScratch();
      const sWasm = createCanyonShimmerScratch();
      const rTs = packCanyonShimmerIntoTs(
        sc.ring,
        sc.view,
        sc.timeS,
        1280,
        720,
        true,
        sc.reducedMotion,
        sc.qualityHigh,
        sc.sampler,
        sc.override,
        sTs,
        false,
      );
      const rWasm = packCanyonShimmerInto(
        sc.ring,
        sc.view,
        sc.timeS,
        1280,
        720,
        true,
        sc.reducedMotion,
        sc.qualityHigh,
        sc.sampler,
        sc.override,
        sWasm,
        false,
      );

      expect(rWasm.active, `${sc.name} active`).toBe(rTs.active);
      expect(rWasm.reason, `${sc.name} reason`).toBe(rTs.reason);
      expect(rWasm.veilCount, `${sc.name} veilCount`).toBe(rTs.veilCount);
      expect(rWasm.probes, `${sc.name} probes`).toBe(rTs.probes);
      expect(rWasm.sunElevRad, `${sc.name} sunElevRad`).toBe(rTs.sunElevRad);
      expect(rWasm.camAglM, `${sc.name} camAglM`).toBe(rTs.camAglM);
      expect(rWasm.shimmerGain, `${sc.name} shimmerGain`).toBe(rTs.shimmerGain);

      if (rTs.active) {
        expect(rWasm.veilCount).toBeLessThanOrEqual(
          sc.qualityHigh ? CANYON_SHIMMER_MAX_HIGH : CANYON_SHIMMER_MAX_LOW,
        );
        assertZeroUlpParity(
          sWasm.uniforms,
          sTs.uniforms,
          CANYON_SHIMMER_UNIFORM_FLOATS,
          `${sc.name} cold uniforms`,
        );
        assertZeroUlpParity(
          sWasm.instances,
          sTs.instances,
          rTs.veilCount * CANYON_SHIMMER_INSTANCE_FLOATS,
          `${sc.name} cold instances`,
        );

        // Warm cache-hit frame must also match TS bit-for-bit across seam jitter.
        const warmView = { ...sc.view, s: sc.view.s + 0.37, yaw: sc.view.yaw + 0.15 };
        const wTs = packCanyonShimmerIntoTs(
          sc.ring,
          warmView,
          sc.timeS + 1.5,
          1280,
          720,
          true,
          sc.reducedMotion,
          sc.qualityHigh,
          sc.sampler,
          sc.override,
          sTs,
          false,
        );
        const wWasm = packCanyonShimmerInto(
          sc.ring,
          warmView,
          sc.timeS + 1.5,
          1280,
          720,
          true,
          sc.reducedMotion,
          sc.qualityHigh,
          sc.sampler,
          sc.override,
          sWasm,
          false,
        );
        expect(wWasm.cacheHit).toBe(true);
        expect(wWasm.probes).toBe(0);
        expect(wWasm.veilCount).toBe(wTs.veilCount);
        assertZeroUlpParity(
          sWasm.instances,
          sTs.instances,
          wTs.veilCount * CANYON_SHIMMER_INSTANCE_FLOATS,
          `${sc.name} warm instances`,
        );
      }
    }
  });

  it('isolates interleaved multi-scratch residents and handles TS fallback + cache reset', () => {
    const ringA = makeRing('badlands-hoodoos-v1', { seed: 111n });
    const ringB = makeRing('salt-flats-v1', { seed: 222n });
    const viewA = makeView({ s: 1_500, u: -180, h: 55 });
    const viewB = makeView({ s: 9_800, u: 240, h: 48, yaw: -0.7 });

    const scratchA = createCanyonShimmerScratch();
    const scratchB = createCanyonShimmerScratch();
    const refA = createCanyonShimmerScratch();
    const refB = createCanyonShimmerScratch();

    // Cold populate both scratches in WASM + TS references.
    packCanyonShimmerInto(
      ringA,
      viewA,
      100,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      scratchA,
      false,
    );
    packCanyonShimmerIntoTs(
      ringA,
      viewA,
      100,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      refA,
      false,
    );

    packCanyonShimmerInto(
      ringB,
      viewB,
      100,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.6 },
      scratchB,
      false,
    );
    packCanyonShimmerIntoTs(
      ringB,
      viewB,
      100,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.6 },
      refB,
      false,
    );

    // Interleave A -> B -> A warm ticks across different scratches.
    for (let step = 1; step <= 4; step++) {
      const va = { ...viewA, s: viewA.s + step * 0.25 };
      const vb = { ...viewB, s: viewB.s + step * 0.25 };

      const ra = packCanyonShimmerInto(
        ringA,
        va,
        100 + step,
        1280,
        720,
        true,
        false,
        true,
        badlandsSampler,
        { sunElevRad: 0.5 },
        scratchA,
        false,
      );
      const rta = packCanyonShimmerIntoTs(
        ringA,
        va,
        100 + step,
        1280,
        720,
        true,
        false,
        true,
        badlandsSampler,
        { sunElevRad: 0.5 },
        refA,
        false,
      );
      expect(ra.cacheHit).toBe(true);
      assertZeroUlpParity(
        scratchA.instances,
        refA.instances,
        rta.veilCount * CANYON_SHIMMER_INSTANCE_FLOATS,
        `A warm ${step}`,
      );

      const rb = packCanyonShimmerInto(
        ringB,
        vb,
        100 + step,
        1280,
        720,
        true,
        false,
        true,
        badlandsSampler,
        { sunElevRad: 0.6 },
        scratchB,
        false,
      );
      const rtb = packCanyonShimmerIntoTs(
        ringB,
        vb,
        100 + step,
        1280,
        720,
        true,
        false,
        true,
        badlandsSampler,
        { sunElevRad: 0.6 },
        refB,
        false,
      );
      expect(rb.cacheHit).toBe(true);
      assertZeroUlpParity(
        scratchB.instances,
        refB.instances,
        rtb.veilCount * CANYON_SHIMMER_INSTANCE_FLOATS,
        `B warm ${step}`,
      );
    }

    // Toggle forced TS fallback on an already WASM-warm scratch (tests lazy syncVeilsObjectsFromFlat).
    setCanyonShimmerWasmFallbackForTest(true);
    expect(getCanyonShimmerWasmKernel()).toBeNull();
    const fallA = packCanyonShimmerInto(
      ringA,
      viewA,
      120,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      scratchA,
      false,
    );
    const rFallA = packCanyonShimmerIntoTs(
      ringA,
      viewA,
      120,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      refA,
      false,
    );
    expect(fallA.cacheHit).toBe(true);
    assertZeroUlpParity(
      scratchA.instances,
      refA.instances,
      rFallA.veilCount * CANYON_SHIMMER_INSTANCE_FLOATS,
      'TS fallback after WASM cold',
    );

    // Re-enable WASM and wipe cached kernel instance to test snapshot reload.
    setCanyonShimmerWasmFallbackForTest(false);
    resetCanyonShimmerWasmCacheForTests();
    const reloaded = packCanyonShimmerInto(
      ringA,
      viewA,
      121,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      scratchA,
      false,
    );
    const rReload = packCanyonShimmerIntoTs(
      ringA,
      viewA,
      121,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      refA,
      false,
    );
    expect(reloaded.cacheHit).toBe(true);
    assertZeroUlpParity(
      scratchA.instances,
      refA.instances,
      rReload.veilCount * CANYON_SHIMMER_INSTANCE_FLOATS,
      'WASM reload from WeakMap',
    );

    // Guard against huge cellU exceeding i32 range: falls back cleanly without overflow.
    const hugeView = makeView({ u: 1e12, h: 55 });
    const sHugeWasm = createCanyonShimmerScratch();
    const sHugeTs = createCanyonShimmerScratch();
    const rHugeWasm = packCanyonShimmerInto(
      ringA,
      hugeView,
      100,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      sHugeWasm,
      false,
    );
    const rHugeTs = packCanyonShimmerIntoTs(
      ringA,
      hugeView,
      100,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      { sunElevRad: 0.5 },
      sHugeTs,
      false,
    );
    expect(rHugeWasm.reason).toBe(rHugeTs.reason);
    expect(rHugeWasm.veilCount).toBe(rHugeTs.veilCount);
    expect(CANYON_SHIMMER_MAX_WASM_CELLS).toBe(256);
  });

  it('meets Rule-9 warm and cold CPU packing budgets with WASM speedup telemetry', async () => {
    const ring = makeRing('badlands-hoodoos-v1');
    const view = makeView({ s: 1_200, u: 120, h: 48 });
    const override = { sunElevRad: 0.55 };

    const sWasm = createCanyonShimmerScratch();
    const sTs = createCanyonShimmerScratch();
    packCanyonShimmerInto(
      ring,
      view,
      42_000,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      override,
      sWasm,
      false,
    );
    packCanyonShimmerIntoTs(
      ring,
      view,
      42_000,
      1280,
      720,
      true,
      false,
      true,
      badlandsSampler,
      override,
      sTs,
      false,
    );
    expect(sWasm.veilCount).toBe(CANYON_SHIMMER_MAX_HIGH);
    assertZeroUlpParity(
      sWasm.instances,
      sTs.instances,
      sWasm.veilCount * CANYON_SHIMMER_INSTANCE_FLOATS,
      'budget warm init',
    );

    const { normalisedMs: warmWasmNorm } = await measureBudget(() => {
      for (let i = 0; i < 128; i++) {
        packCanyonShimmerInto(
          ring,
          view,
          42_000 + i * 0.016,
          1280,
          720,
          true,
          false,
          true,
          badlandsSampler,
          override,
          sWasm,
          false,
        );
      }
    });
    const { normalisedMs: warmTsNorm } = await measureBudget(() => {
      for (let i = 0; i < 128; i++) {
        packCanyonShimmerIntoTs(
          ring,
          view,
          42_000 + i * 0.016,
          1280,
          720,
          true,
          false,
          true,
          badlandsSampler,
          override,
          sTs,
          false,
        );
      }
    });

    const warmWasmMs = warmWasmNorm / 128;
    const warmTsMs = warmTsNorm / 128;
    console.info(
      `cpu.canyon-shimmer-wasm warm: wasm=${(warmWasmMs * 1000).toFixed(2)} us, ts=${(warmTsMs * 1000).toFixed(2)} us, ratio=${(warmTsMs / warmWasmMs).toFixed(2)}x`,
    );
    // Real warm budget < 0.05 ms/frame; Rule-9 CI 10x limit = 0.50 ms/frame.
    expect(warmWasmMs).toBeLessThan(0.5);

    const { normalisedMs: coldWasmNorm } = await measureBudget(() => {
      for (let i = 0; i < 32; i++) {
        sWasm.hasCache = false;
        sWasm.hasAglCache = false;
        packCanyonShimmerInto(
          ring,
          view,
          42_000,
          1280,
          720,
          true,
          false,
          true,
          badlandsSampler,
          override,
          sWasm,
          false,
        );
      }
    });
    const { normalisedMs: coldTsNorm } = await measureBudget(() => {
      for (let i = 0; i < 32; i++) {
        sTs.hasCache = false;
        sTs.hasAglCache = false;
        packCanyonShimmerIntoTs(
          ring,
          view,
          42_000,
          1280,
          720,
          true,
          false,
          true,
          badlandsSampler,
          override,
          sTs,
          false,
        );
      }
    });

    const coldWasmMs = coldWasmNorm / 32;
    const coldTsMs = coldTsNorm / 32;
    console.info(
      `cpu.canyon-shimmer-wasm cold: wasm=${(coldWasmMs * 1000).toFixed(2)} us, ts=${(coldTsMs * 1000).toFixed(2)} us, ratio=${(coldTsMs / coldWasmMs).toFixed(2)}x`,
    );
    // Real cold budget < 0.20 ms/frame; Rule-9 CI 10x limit = 2.00 ms/frame.
    expect(coldWasmMs).toBeLessThan(2.0);
  });
});
