import { readFileSync } from 'node:fs';
import { emptyViewState, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createSunGlitterScratch,
  packSunGlitterInto,
  packSunGlitterIntoTs,
  SUN_GLITTER_INSTANCE_FLOATS,
  SUN_GLITTER_UNIFORM_FLOATS,
  type SunGlitterDebugOverride,
  type SunGlitterHeightSampler,
  type SunGlitterPackResult,
  type SunGlitterViewInput,
} from '../placement.ts';
import { SUN_GLITTER_KERNEL_WASM_B64, SUN_GLITTER_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  createSunGlitterWasmKernel,
  decodeWasmBase64,
  getSunGlitterWasmKernel,
  SUN_GLITTER_WASM_PAGE_BYTES,
} from './index.ts';

function makeResult(): SunGlitterPackResult {
  return {
    skip: false,
    reason: 'ok',
    patchCount: 0,
    strength: 0,
    sunElevRad: 0,
    cacheHit: false,
    probes: 0,
  };
}

function makeView(overrides: Partial<SunGlitterViewInput> = {}): SunGlitterViewInput {
  return {
    ...emptyViewState(),
    s: 1_200,
    u: 0,
    h: 220,
    yaw: 0,
    pitch: -0.18,
    fovRad: (60 * Math.PI) / 180,
    ...overrides,
  };
}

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

describe('SunGlitter WAT/WASM placement kernel', () => {
  it('enforces <= 4,096 B sync budget, zero imports, 1-page static memory, and pure-JS runtime', () => {
    expect(SUN_GLITTER_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);
    const bytes = decodeWasmBase64(SUN_GLITTER_KERNEL_WASM_B64);
    expect(bytes.byteLength).toBe(SUN_GLITTER_KERNEL_WASM_BYTES);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual([
      'buildGlitterCache',
      'collectGlitterCandidates',
      'mem',
      'packGlitterFrame',
    ]);

    const kernel = createSunGlitterWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.memoryBytes).toBe(SUN_GLITTER_WASM_PAGE_BYTES);

    const watRaw = readFileSync(new URL('./sun-glitter-kernel.wat', import.meta.url), 'utf8');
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
      seed: 99123456n,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
      ends: 'caps',
      bands: 6,
    };
    const optionA: RingSpec = {
      ...base,
      seed: 551122n,
      ends: 'caps',
      bands: 1,
      circumferenceM: 12_288,
      widthM: 8_000,
    };

    const deepOcean: SunGlitterHeightSampler = () => -24.0;
    const patchyOcean: SunGlitterHeightSampler = (_ring, ts0, sOff, u) => {
      const s = ts0 * 128 + sOff;
      const w = Math.sin(s * 0.0029) * Math.cos(u * 0.0031);
      if (w > 0.78) return Number.NaN;
      if (w < -0.78) return Number.NEGATIVE_INFINITY;
      if (w > 0.65) return Number.POSITIVE_INFINITY;
      return -2.2 + w * 2.1; // exercises -0.5 m cutoff and smoothstep depthGain
    };

    const scenarios: Array<{
      readonly name: string;
      readonly ring: RingSpec;
      readonly view: SunGlitterViewInput;
      readonly sampler: SunGlitterHeightSampler;
      readonly override: SunGlitterDebugOverride | null;
      readonly reducedMotion: boolean;
    }> = [
      {
        name: 'open-seam-negative-s',
        ring: { ...base, seed: 287419n },
        view: makeView({ s: -42.25, u: -310.5, yaw: 0.35 }),
        sampler: deepOcean,
        override: { sunDir: [0.85, 0.25, 0.45], sunVisible: 1 },
        reducedMotion: false,
      },
      {
        name: 'open-seam-high-s-patchy',
        ring: { ...base, seed: 287419n },
        view: makeView({ s: base.circumferenceM - 25.5, u: 420.25, yaw: -0.2 }),
        sampler: patchyOcean,
        override: { sunDir: [0.92, -0.18, 0.34], sunVisible: 0.9 },
        reducedMotion: true,
      },
      {
        name: 'oneill-option-b-bands-6',
        ring: bandedOneill,
        view: makeView({ s: 2_100.5, u: -1_200, yaw: 0.1 }),
        sampler: patchyOcean,
        override: { sunDir: [0.88, 0.12, 0.46], sunVisible: 1 },
        reducedMotion: false,
      },
      {
        name: 'oneill-option-a-zenith-yaw-fallback',
        ring: optionA,
        view: makeView({ s: 6_120, u: 1_100, yaw: 0.95 }),
        sampler: deepOcean,
        override: { sunDir: [0, 0, 1], sunVisible: 1 },
        reducedMotion: false,
      },
      {
        name: 'live-lightAtInto-default',
        ring: { ...base, seed: 777n },
        view: makeView({ s: 3_010, u: 25, yaw: 0 }),
        sampler: patchyOcean,
        override: null,
        reducedMotion: false,
      },
    ];

    for (const sc of scenarios) {
      const scratchWasm = createSunGlitterScratch();
      const scratchTs = createSunGlitterScratch();
      const resWasm = makeResult();
      const resTs = makeResult();

      packSunGlitterInto(
        scratchWasm,
        sc.ring,
        sc.view,
        1920,
        1080,
        24.5,
        sc.reducedMotion,
        sc.sampler,
        sc.override,
        resWasm,
      );
      packSunGlitterIntoTs(
        scratchTs,
        sc.ring,
        sc.view,
        1920,
        1080,
        24.5,
        sc.reducedMotion,
        sc.sampler,
        sc.override,
        resTs,
      );

      expect(resWasm).toEqual(resTs);
      assertZeroUlpArrayParity(
        scratchWasm.uniforms,
        scratchTs.uniforms,
        SUN_GLITTER_UNIFORM_FLOATS,
        `${sc.name}/cold-uniforms`,
      );
      assertZeroUlpArrayParity(
        scratchWasm.instances,
        scratchTs.instances,
        resWasm.patchCount * SUN_GLITTER_INSTANCE_FLOATS,
        `${sc.name}/cold-instances`,
      );

      if (!resWasm.skip) {
        const warmView = makeView({
          ...sc.view,
          s: sc.view.s - 3.25,
          u: sc.view.u + 2.5,
        });
        packSunGlitterInto(
          scratchWasm,
          sc.ring,
          warmView,
          1920,
          1080,
          25.0,
          sc.reducedMotion,
          sc.sampler,
          sc.override,
          resWasm,
        );
        packSunGlitterIntoTs(
          scratchTs,
          sc.ring,
          warmView,
          1920,
          1080,
          25.0,
          sc.reducedMotion,
          sc.sampler,
          sc.override,
          resTs,
        );
        expect(resWasm.cacheHit).toBe(true);
        expect(resWasm.probes).toBe(0);
        expect(resWasm).toEqual(resTs);
        assertZeroUlpArrayParity(
          scratchWasm.instances,
          scratchTs.instances,
          resWasm.patchCount * SUN_GLITTER_INSTANCE_FLOATS,
          `${sc.name}/warm-instances`,
        );
      }
    }
  });

  it('keeps multi-scratch alternation consistent, guards skips, and falls back when WebAssembly is unavailable', () => {
    const ringA = { ...debugRing(), seed: 111n };
    const ringB = { ...debugRing(), seed: 222n, ends: 'caps' as const, bands: 6 };
    const ocean: SunGlitterHeightSampler = () => -18.0;
    const override: SunGlitterDebugOverride = { sunDir: [0.9, 0.2, 0.39], sunVisible: 1 };

    const scratchA = createSunGlitterScratch();
    const scratchB = createSunGlitterScratch();
    const refA = createSunGlitterScratch();
    const resWasm = makeResult();
    const resRef = makeResult();

    const viewA0 = makeView({ s: 2_000, u: 50, yaw: 0.2 });
    const viewA1 = makeView({ s: 2_015, u: 62, yaw: 0.2 });
    const viewB0 = makeView({ s: 4_500, u: -400, yaw: 0.1 });

    packSunGlitterInto(scratchA, ringA, viewA0, 1280, 720, 10, false, ocean, override, resWasm);
    packSunGlitterInto(scratchB, ringB, viewB0, 1280, 720, 10, false, ocean, override, resWasm);
    packSunGlitterIntoTs(refA, ringA, viewA0, 1280, 720, 10, false, ocean, override, resRef);

    packSunGlitterInto(scratchA, ringA, viewA1, 1280, 720, 11, false, ocean, override, resWasm);
    packSunGlitterIntoTs(refA, ringA, viewA1, 1280, 720, 11, false, ocean, override, resRef);
    expect(resWasm.cacheHit).toBe(true);
    expect(resWasm.probes).toBe(0);
    expect(resWasm).toEqual(resRef);
    assertZeroUlpArrayParity(
      scratchA.instances,
      refA.instances,
      resWasm.patchCount * SUN_GLITTER_INSTANCE_FLOATS,
      'multi-scratch-reupload',
    );

    // Dry land -> no-ocean
    const resDry = makeResult();
    packSunGlitterInto(
      createSunGlitterScratch(),
      ringA,
      viewA0,
      1280,
      720,
      10,
      false,
      () => 12,
      override,
      resDry,
    );
    expect(resDry.skip).toBe(true);
    expect(resDry.reason).toBe('no-ocean');

    // WebAssembly unavailable fallback -> restore seamlessly
    const savedWebAssembly = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    const scratchFb = createSunGlitterScratch();
    const resFb = makeResult();
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(getSunGlitterWasmKernel()).toBeNull();
      packSunGlitterInto(scratchFb, ringA, viewA0, 1280, 720, 10, false, ocean, override, resFb);
      expect(resFb.skip).toBe(false);
      expect(resFb.cacheHit).toBe(false);

      packSunGlitterInto(scratchFb, ringA, viewA1, 1280, 720, 11, false, ocean, override, resFb);
      expect(resFb.cacheHit).toBe(true);
      expect(resFb.probes).toBe(0);
      assertZeroUlpArrayParity(
        scratchFb.instances,
        refA.instances,
        resFb.patchCount * SUN_GLITTER_INSTANCE_FLOATS,
        'ts-fallback-warm-parity',
      );
    } finally {
      if (savedWebAssembly) {
        Object.defineProperty(globalThis, 'WebAssembly', savedWebAssembly);
      }
    }
    expect(getSunGlitterWasmKernel()).not.toBeNull();
    packSunGlitterInto(scratchFb, ringA, viewA1, 1280, 720, 11, false, ocean, override, resWasm);
    expect(resWasm.cacheHit).toBe(true);
    expect(resWasm.probes).toBe(0);
    assertZeroUlpArrayParity(
      scratchFb.instances,
      refA.instances,
      resWasm.patchCount * SUN_GLITTER_INSTANCE_FLOATS,
      'post-restore-wasm-sync',
    );
  });

  it('meets Rule-9 10x warm (< 1.0 ms) and cold (< 5.0 ms) CPU budgets', async () => {
    const ring = { ...debugRing(), seed: 287419n };
    const ocean: SunGlitterHeightSampler = () => -20.0;
    const override: SunGlitterDebugOverride = { sunDir: [0.9, 0.2, 0.39], sunVisible: 1 };
    const view = makeView({ s: 2_048, u: 64, yaw: 0.22 });

    const scratchWarm = createSunGlitterScratch();
    const scratchCold = createSunGlitterScratch();
    const scratchTs = createSunGlitterScratch();
    const res = makeResult();

    packSunGlitterInto(scratchWarm, ring, view, 1920, 1080, 12, false, ocean, override, res);
    packSunGlitterIntoTs(scratchTs, ring, view, 1920, 1080, 12, false, ocean, override, res);

    // Real warm budget: 0.10 ms (Rule-9 10x CI cap: 1.0 ms).
    const mWarm = await measureBudget(
      () =>
        packSunGlitterInto(scratchWarm, ring, view, 1920, 1080, 12, false, ocean, override, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    // Real cold budget: 0.50 ms (Rule-9 10x CI cap: 5.0 ms).
    const mCold = await measureBudget(
      () => {
        scratchCold.hasCache = false;
        return packSunGlitterInto(
          scratchCold,
          ring,
          view,
          1920,
          1080,
          12,
          false,
          ocean,
          override,
          res,
        );
      },
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );
    const mTsWarm = await measureBudget(
      () =>
        packSunGlitterIntoTs(scratchTs, ring, view, 1920, 1080, 12, false, ocean, override, res),
      { rounds: 20, warmups: 5, pauseMs: 2 },
    );

    console.info(
      `[sun-glitter-wasm] warm=${mWarm.ms.toFixed(4)} ms (norm=${mWarm.normalisedMs.toFixed(4)} ms) vs ts=${mTsWarm.ms.toFixed(4)} ms; cold=${mCold.ms.toFixed(4)} ms (norm=${mCold.normalisedMs.toFixed(4)} ms, factor=${mCold.runnerFactor.toFixed(2)})`,
    );

    expect(mWarm.normalisedMs).toBeLessThan(1.0);
    expect(mCold.normalisedMs).toBeLessThan(5.0);
  });
});
