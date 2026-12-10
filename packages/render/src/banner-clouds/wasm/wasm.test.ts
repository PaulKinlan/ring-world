import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  BannerCloudsCellCache,
  defaultBannerCloudsHeightSampler,
  packBannerCloudsInto,
} from '../placement.ts';
import {
  BANNER_CLOUDS_INSTANCE_FLOATS,
  BANNER_CLOUDS_MAX_INSTANCES,
  type BannerCloudsHeightSampler,
  type BannerCloudsPackOptions,
} from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import { RENDER_BANNER_CLOUDS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  BANNER_CLOUDS_BACKING_BYTES,
  BANNER_CLOUDS_WASM_MAX_BYTES,
  BANNER_CLOUDS_WASM_MAX_PAGES,
  createBannerCloudsWasmViews,
  decodeBannerCloudsWasmBase64,
  getBannerCloudsWasmBytes,
  getBannerCloudsWasmModule,
  resetBannerCloudsWasmForTest,
  setBannerCloudsWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(wasmDir, '../../..');

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

function islandThreeRing(bands: 1 | 3 | 6): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

const MULTI_PEAK_SAMPLER: BannerCloudsHeightSampler = (_ring, sM, uM) => {
  const cellBand = Math.sin(sM * 0.017) * Math.cos(uM * 0.019);
  const localCrest = Math.exp(-(((sM % 256) - 128) ** 2 + (uM % 256) ** 2) / 2400);
  return 410 + cellBand * 75 + localCrest * 165;
};

const ALPINE_FIELD_SAMPLER: BannerCloudsHeightSampler = (_ring, sM, uM) => {
  const p0 = Math.sin(sM * 0.023) + Math.cos(uM * 0.029);
  const ridge = Math.abs(Math.sin(sM * 0.049) * Math.cos(uM * 0.043));
  return 345 + p0 * 48 + ridge * 135;
};

const FLAT_PLATEAU_SAMPLER: BannerCloudsHeightSampler = () => 450;

function assertZeroUlpPacked(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
  label: string,
): void {
  const len = count * BANNER_CLOUDS_INSTANCE_FLOATS;
  const aBits = new Uint32Array(actual.buffer, actual.byteOffset, len);
  const bBits = new Uint32Array(expected.buffer, expected.byteOffset, len);
  for (let i = 0; i < len; i++) {
    expect(aBits[i], `${label} f32[${i}] (${actual[i]} vs ${expected[i]})`).toBe(bBits[i]);
  }
}

function assertResultEqual(
  actual: BannerCloudsCellCache['result'],
  expected: BannerCloudsCellCache['result'],
  label: string,
): void {
  expect(actual.skipReason, `${label} skipReason`).toBe(expected.skipReason);
  expect(actual.visibleCount, `${label} visibleCount`).toBe(expected.visibleCount);
  expect(actual.cacheHit, `${label} cacheHit`).toBe(expected.cacheHit);
  expect(actual.probesThisFrame, `${label} probesThisFrame`).toBe(expected.probesThisFrame);
  expect(Object.is(actual.windSpeedMps, expected.windSpeedMps), `${label} windSpeedMps`).toBe(true);
  expect(Object.is(actual.windDirS, expected.windDirS), `${label} windDirS`).toBe(true);
  expect(Object.is(actual.windDirU, expected.windDirU), `${label} windDirU`).toBe(true);
}

afterEach(() => {
  vi.unstubAllGlobals();
  setBannerCloudsWasmDisabledForTest(false);
  resetBannerCloudsWasmForTest();
});

describe('render/banner-clouds WAT/WASM cache & packing kernel (#736, #2219, #3111)', () => {
  it('stays <= 4,096 B, 0 imports, static 1-page memory (0 memory.grow), atob/Buffer-free decoding, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'banner-clouds-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 1 1)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    const placeSrc = stripTsComments(readFileSync(join(wasmDir, '../placement.ts'), 'utf8'));
    expect(placeSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getBannerCloudsWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(BANNER_CLOUDS_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = decodeBannerCloudsWasmBase64(RENDER_BANNER_CLOUDS_KERNEL_WASM_B64);
    expect(decoded).toEqual(bytes);
    expect(decodeBannerCloudsWasmBase64('!bad!').byteLength).toBe(0);
    expect(decodeBannerCloudsWasmBase64('').byteLength).toBe(0);

    const mod = getBannerCloudsWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) return;
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const views = createBannerCloudsWasmViews();
    expect(views.isWasm).toBe(true);
    expect(views.cfgF64.buffer.byteLength).toBe(
      BANNER_CLOUDS_WASM_MAX_PAGES * BANNER_CLOUDS_BACKING_BYTES,
    );

    if (resolveWat2Wasm() !== null) {
      expect(() =>
        execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
          cwd: pkgDir,
          stdio: 'pipe',
        }),
      ).not.toThrow();
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is missing or Module throws, matching outputs bit-exact', () => {
    const ring = debugRing();
    const outWasm = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const cacheWasm = new BannerCloudsCellCache();
    const resWasm = packBannerCloudsInto(
      ring,
      200,
      -40,
      500,
      1920,
      1080,
      true,
      0.85,
      11.5,
      0.32,
      ALPINE_FIELD_SAMPLER,
      cacheWasm,
      outWasm,
    );
    expect(resWasm.skipReason).toBe('ok');
    expect(resWasm.visibleCount).toBeGreaterThan(0);

    vi.stubGlobal('WebAssembly', undefined);
    resetBannerCloudsWasmForTest();
    expect(getBannerCloudsWasmModule()).toBeNull();
    const viewsNoWasm = createBannerCloudsWasmViews();
    expect(viewsNoWasm.isWasm).toBe(false);
    expect(viewsNoWasm.cfgF64.buffer.byteLength).toBe(BANNER_CLOUDS_BACKING_BYTES);

    const outNoWasm = new Float32Array(outWasm.length);
    const cacheNoWasm = new BannerCloudsCellCache();
    const resNoWasm = packBannerCloudsInto(
      ring,
      200,
      -40,
      500,
      1920,
      1080,
      true,
      0.85,
      11.5,
      0.32,
      ALPINE_FIELD_SAMPLER,
      cacheNoWasm,
      outNoWasm,
    );
    assertResultEqual(resNoWasm, resWasm, 'undefined WebAssembly');
    assertZeroUlpPacked(outNoWasm, outWasm, resWasm.visibleCount, 'undefined WebAssembly');

    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('blocked CSP wasm-eval');
      },
      Instance: () => {
        throw new Error('blocked');
      },
      validate: () => false,
    });
    resetBannerCloudsWasmForTest();
    expect(getBannerCloudsWasmModule()).toBeNull();
    const viewsThrow = createBannerCloudsWasmViews();
    expect(viewsThrow.isWasm).toBe(false);

    const outThrow = new Float32Array(outWasm.length);
    const cacheThrow = new BannerCloudsCellCache();
    const resThrow = packBannerCloudsInto(
      ring,
      200,
      -40,
      500,
      1920,
      1080,
      true,
      0.85,
      11.5,
      0.32,
      ALPINE_FIELD_SAMPLER,
      cacheThrow,
      outThrow,
    );
    assertResultEqual(resThrow, resWasm, 'throwing WebAssembly.Module');
    assertZeroUlpPacked(outThrow, outWasm, resWasm.visibleCount, 'throwing WebAssembly.Module');
  });

  it('matches TS reference 0-ULP across Option B bands 6/3, seam wraps, wind overrides, caps, and synthetic terrain', () => {
    const scenarios: Array<{
      readonly label: string;
      readonly ring: RingSpec;
      readonly camAbsS: number;
      readonly camU: number;
      readonly active: boolean;
      readonly strength: number;
      readonly windSpeed: number | undefined;
      readonly windDir: number | undefined;
      readonly sampler: BannerCloudsHeightSampler;
      readonly opts?: BannerCloudsPackOptions;
    }> = [
      {
        label: 'open alpine field cold+warm',
        ring: debugRing(),
        camAbsS: 2500,
        camU: 120,
        active: true,
        strength: 0.9,
        windSpeed: 12.5,
        windDir: 0.41,
        sampler: ALPINE_FIELD_SAMPLER,
      },
      {
        label: 'seam wrap near C',
        ring: debugRing(),
        camAbsS: debugRing().circumferenceM - 45,
        camU: -220,
        active: true,
        strength: 1.0,
        windSpeed: undefined,
        windDir: undefined,
        sampler: MULTI_PEAK_SAMPLER,
      },
      {
        label: 'Option B bands=6 seam wrap',
        ring: islandThreeRing(6),
        camAbsS: islandThreeRing(6).circumferenceM / 6 - 30,
        camU: 40,
        active: true,
        strength: 0.75,
        windSpeed: 9.0,
        windDir: 0.0,
        sampler: ALPINE_FIELD_SAMPLER,
      },
      {
        label: 'Option B bands=3 land/window border',
        ring: islandThreeRing(3),
        camAbsS: islandThreeRing(3).circumferenceM / 3 - 50,
        camU: -80,
        active: true,
        strength: 1.0,
        windSpeed: 14.0,
        windDir: Math.PI,
        sampler: ALPINE_FIELD_SAMPLER,
      },
      {
        label: 'low cap (24) & custom cell/probe options',
        ring: { ...debugRing(), generator: 'mesa-buttes-v1', seed: 98765432101234567n },
        camAbsS: 4100,
        camU: 0,
        active: true,
        strength: 0.6,
        windSpeed: 6.0,
        windDir: -0.7,
        sampler: ALPINE_FIELD_SAMPLER,
        opts: { cellSizeM: 96, gridRadius: 8, maxInstances: 24, probeStepM: 32, minSummitM: 340 },
      },
      {
        label: 'flat plateau no-summits',
        ring: debugRing(),
        camAbsS: 0,
        camU: 0,
        active: true,
        strength: 1.0,
        windSpeed: 10.0,
        windDir: 0.0,
        sampler: FLAT_PLATEAU_SAMPLER,
      },
      {
        label: 'synthetic glacial-lagoons terrain',
        ring: { ...debugRing(), generator: 'glacial-lagoons-v1' },
        camAbsS: 12000,
        camU: 350,
        active: true,
        strength: 1.0,
        windSpeed: 8.5,
        windDir: 0.25,
        sampler: defaultBannerCloudsHeightSampler,
      },
      {
        label: 'tiny self-wrapping ring (circCells = 5, sequential mode)',
        ring: { ...debugRing(), circumferenceM: 640 },
        camAbsS: 200,
        camU: 0,
        active: true,
        strength: 1.0,
        windSpeed: 10.0,
        windDir: 0.0,
        sampler: ALPINE_FIELD_SAMPLER,
      },
      {
        label: 'gridRadius > 17 fallback (>1024 pairs)',
        ring: debugRing(),
        camAbsS: 0,
        camU: 0,
        active: true,
        strength: 1.0,
        windSpeed: 10.0,
        windDir: 0.0,
        sampler: FLAT_PLATEAU_SAMPLER,
        opts: { gridRadius: 19 },
      },
    ];

    for (const s of scenarios) {
      const wasmCache = new BannerCloudsCellCache();
      const tsCache = new BannerCloudsCellCache();
      const wasmOut = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
      const tsOut = new Float32Array(wasmOut.length);

      setBannerCloudsWasmDisabledForTest(false);
      const rWasmCold = packBannerCloudsInto(
        s.ring,
        s.camAbsS,
        s.camU,
        500,
        1920,
        1080,
        s.active,
        s.strength,
        s.windSpeed,
        s.windDir,
        s.sampler,
        wasmCache,
        wasmOut,
        s.opts,
      );
      setBannerCloudsWasmDisabledForTest(true);
      const rTsCold = packBannerCloudsInto(
        s.ring,
        s.camAbsS,
        s.camU,
        500,
        1920,
        1080,
        s.active,
        s.strength,
        s.windSpeed,
        s.windDir,
        s.sampler,
        tsCache,
        tsOut,
        s.opts,
      );
      assertResultEqual(rWasmCold, rTsCold, `${s.label} cold`);
      assertZeroUlpPacked(wasmOut, tsOut, rWasmCold.visibleCount, `${s.label} cold`);

      // Warm pass with slight camera motion
      setBannerCloudsWasmDisabledForTest(false);
      const rWasmWarm = packBannerCloudsInto(
        s.ring,
        s.camAbsS + 14.5,
        s.camU - 7.25,
        500,
        1920,
        1080,
        s.active,
        s.strength,
        s.windSpeed,
        s.windDir,
        s.sampler,
        wasmCache,
        wasmOut,
        s.opts,
      );
      setBannerCloudsWasmDisabledForTest(true);
      const rTsWarm = packBannerCloudsInto(
        s.ring,
        s.camAbsS + 14.5,
        s.camU - 7.25,
        500,
        1920,
        1080,
        s.active,
        s.strength,
        s.windSpeed,
        s.windDir,
        s.sampler,
        tsCache,
        tsOut,
        s.opts,
      );
      assertResultEqual(rWasmWarm, rTsWarm, `${s.label} warm`);
      assertZeroUlpPacked(wasmOut, tsOut, rWasmWarm.visibleCount, `${s.label} warm`);
      expect(wasmCache.size).toBe(tsCache.size);

      // Mixed hit + miss pan (+384 m along S) preserves exact concentric order and probesThisFrame
      setBannerCloudsWasmDisabledForTest(false);
      const rWasmPan = packBannerCloudsInto(
        s.ring,
        s.camAbsS + 384,
        s.camU + 128,
        500,
        1920,
        1080,
        s.active,
        s.strength,
        s.windSpeed,
        s.windDir,
        s.sampler,
        wasmCache,
        wasmOut,
        s.opts,
      );
      setBannerCloudsWasmDisabledForTest(true);
      const rTsPan = packBannerCloudsInto(
        s.ring,
        s.camAbsS + 384,
        s.camU + 128,
        500,
        1920,
        1080,
        s.active,
        s.strength,
        s.windSpeed,
        s.windDir,
        s.sampler,
        tsCache,
        tsOut,
        s.opts,
      );
      assertResultEqual(rWasmPan, rTsPan, `${s.label} pan`);
      assertZeroUlpPacked(wasmOut, tsOut, rWasmPan.visibleCount, `${s.label} pan`);
      expect(wasmCache.size).toBe(tsCache.size);
    }
  });

  it('guards NaN/non-finite probes, invalid inputs, and all strict 0-draw skip reasons identically to TS', () => {
    const ring = debugRing();
    const outWasm = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const outTs = new Float32Array(outWasm.length);

    let toggle = 0;
    const mixedNaNSampler: BannerCloudsHeightSampler = (_ring, sM) => {
      toggle++;
      if (toggle % 11 === 0) return Number.NaN;
      if (toggle % 7 === 0) return Number.POSITIVE_INFINITY;
      return 430 + Math.sin(sM * 0.05) * 90;
    };

    const cacheW = new BannerCloudsCellCache();
    const cacheT = new BannerCloudsCellCache();
    setBannerCloudsWasmDisabledForTest(false);
    toggle = 0;
    const rW = packBannerCloudsInto(
      ring,
      500,
      10,
      500,
      1280,
      720,
      true,
      1.0,
      10,
      0.1,
      mixedNaNSampler,
      cacheW,
      outWasm,
    );
    setBannerCloudsWasmDisabledForTest(true);
    toggle = 0;
    const rT = packBannerCloudsInto(
      ring,
      500,
      10,
      500,
      1280,
      720,
      true,
      1.0,
      10,
      0.1,
      mixedNaNSampler,
      cacheT,
      outTs,
    );
    assertResultEqual(rW, rT, 'mixed NaN/Infinity probes');
    assertZeroUlpPacked(outWasm, outTs, rW.visibleCount, 'mixed NaN/Infinity probes');

    // Extreme camU (> 0x3fff0000 cells) falls back to TS cleanly
    setBannerCloudsWasmDisabledForTest(false);
    const rExtreme = packBannerCloudsInto(
      ring,
      0,
      1e13,
      500,
      1280,
      720,
      true,
      1.0,
      10,
      0.0,
      ALPINE_FIELD_SAMPLER,
      new BannerCloudsCellCache(),
      outWasm,
    );
    expect(rExtreme.skipReason).toBe('no-summits');

    // Skip reasons
    const skipCases: Array<Parameters<typeof packBannerCloudsInto>> = [
      [null, 0, 0, 500, 1280, 720, true, 1, 10, 0, ALPINE_FIELD_SAMPLER, cacheW, outWasm],
      [ring, 0, 0, 500, 1280, 720, false, 1, 10, 0, ALPINE_FIELD_SAMPLER, cacheW, outWasm],
      [
        { ...ring, condition: 'wrecked' } as RingSpec,
        0,
        0,
        500,
        1280,
        720,
        true,
        1,
        10,
        0,
        ALPINE_FIELD_SAMPLER,
        cacheW,
        outWasm,
      ],
      [
        { ...ring, atmosphere: { ...ring.atmosphere, density: 0.02 } },
        0,
        0,
        500,
        1280,
        720,
        true,
        1,
        10,
        0,
        ALPINE_FIELD_SAMPLER,
        cacheW,
        outWasm,
      ],
      [ring, 0, 0, 500, 0, 720, true, 1, 10, 0, ALPINE_FIELD_SAMPLER, cacheW, outWasm],
      [ring, Number.NaN, 0, 500, 1280, 720, true, 1, 10, 0, ALPINE_FIELD_SAMPLER, cacheW, outWasm],
      [ring, 0, 0, 500, 1280, 720, true, 1, 2.0, 0, ALPINE_FIELD_SAMPLER, cacheW, outWasm],
    ];
    for (const args of skipCases) {
      setBannerCloudsWasmDisabledForTest(false);
      const rw = packBannerCloudsInto(...args);
      setBannerCloudsWasmDisabledForTest(true);
      const rt = packBannerCloudsInto(...args);
      assertResultEqual(rw, rt, `skip ${rt.skipReason}`);
    }
  });

  it('isolates independent BannerCloudsCellCache instances and supports mid-stream WASM <-> TS toggles', () => {
    const ringA = debugRing();
    const ringB = { ...debugRing(), seed: 424242n, generator: 'badlands-hoodoos-v1' };
    const cacheA = new BannerCloudsCellCache();
    const cacheB = new BannerCloudsCellCache();
    const outA = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const outB = new Float32Array(outA.length);
    const refOut = new Float32Array(outA.length);
    const refCache = new BannerCloudsCellCache();

    setBannerCloudsWasmDisabledForTest(false);
    const coldA = packBannerCloudsInto(
      ringA,
      600,
      20,
      500,
      1280,
      720,
      true,
      1.0,
      10,
      0.2,
      ALPINE_FIELD_SAMPLER,
      cacheA,
      outA,
    );
    const coldB = packBannerCloudsInto(
      ringB,
      9000,
      -50,
      500,
      1280,
      720,
      true,
      0.8,
      12,
      0.6,
      MULTI_PEAK_SAMPLER,
      cacheB,
      outB,
    );
    expect(coldA.visibleCount).toBeGreaterThan(0);
    expect(coldB.visibleCount).toBeGreaterThan(0);

    // Flip WASM -> TS reusing cacheA (must stay a warm 0-probe hit and 0-ULP match!)
    setBannerCloudsWasmDisabledForTest(true);
    const toggledToTs = packBannerCloudsInto(
      ringA,
      604,
      21,
      500,
      1280,
      720,
      true,
      1.0,
      10,
      0.2,
      ALPINE_FIELD_SAMPLER,
      cacheA,
      outA,
    );
    expect(toggledToTs.cacheHit).toBe(true);
    expect(toggledToTs.probesThisFrame).toBe(0);

    // Populate refCache purely in TS, then toggle refCache TS -> WASM and compare!
    packBannerCloudsInto(
      ringA,
      600,
      20,
      500,
      1280,
      720,
      true,
      1.0,
      10,
      0.2,
      ALPINE_FIELD_SAMPLER,
      refCache,
      refOut,
    );
    setBannerCloudsWasmDisabledForTest(false);
    const toggledToWasm = packBannerCloudsInto(
      ringA,
      604,
      21,
      500,
      1280,
      720,
      true,
      1.0,
      10,
      0.2,
      ALPINE_FIELD_SAMPLER,
      refCache,
      refOut,
    );
    expect(toggledToWasm.cacheHit).toBe(true);
    expect(toggledToWasm.probesThisFrame).toBe(0);
    assertResultEqual(toggledToWasm, toggledToTs, 'TS <-> WASM mid-stream toggle');
    assertZeroUlpPacked(refOut, outA, toggledToWasm.visibleCount, 'TS <-> WASM mid-stream toggle');

    // cacheB remains warm in WASM mode
    const warmB = packBannerCloudsInto(
      ringB,
      9003,
      -49,
      500,
      1280,
      720,
      true,
      0.8,
      12,
      0.6,
      MULTI_PEAK_SAMPLER,
      cacheB,
      outB,
    );
    expect(warmB.cacheHit).toBe(true);
    expect(warmB.probesThisFrame).toBe(0);
  });

  it('meets Rule-9 warm and cold CPU packing budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const warmWasmCache = new BannerCloudsCellCache();
    const warmTsCache = new BannerCloudsCellCache();
    const out = new Float32Array(BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS);
    const warmN = 200;

    setBannerCloudsWasmDisabledForTest(false);
    packBannerCloudsInto(
      ring,
      2000,
      0,
      500,
      1920,
      1080,
      true,
      1.0,
      10.0,
      0.0,
      ALPINE_FIELD_SAMPLER,
      warmWasmCache,
      out,
    );
    const warmWasm = await measureBudget(() => {
      for (let i = 0; i < warmN; i++) {
        packBannerCloudsInto(
          ring,
          2000 + (i & 7) * 0.25,
          0,
          500,
          1920,
          1080,
          true,
          1.0,
          10.0,
          0.0,
          ALPINE_FIELD_SAMPLER,
          warmWasmCache,
          out,
        );
      }
    });

    setBannerCloudsWasmDisabledForTest(true);
    packBannerCloudsInto(
      ring,
      2000,
      0,
      500,
      1920,
      1080,
      true,
      1.0,
      10.0,
      0.0,
      ALPINE_FIELD_SAMPLER,
      warmTsCache,
      out,
    );
    const warmTs = await measureBudget(() => {
      for (let i = 0; i < warmN; i++) {
        packBannerCloudsInto(
          ring,
          2000 + (i & 7) * 0.25,
          0,
          500,
          1920,
          1080,
          true,
          1.0,
          10.0,
          0.0,
          ALPINE_FIELD_SAMPLER,
          warmTsCache,
          out,
        );
      }
    });

    const coldWasmCache = new BannerCloudsCellCache();
    const coldTsCache = new BannerCloudsCellCache();
    const coldN = 20;
    let stepW = 0;
    setBannerCloudsWasmDisabledForTest(false);
    const coldWasm = await measureBudget(() => {
      for (let i = 0; i < coldN; i++) {
        coldWasmCache.clear();
        packBannerCloudsInto(
          ring,
          2000 + ++stepW * 128,
          0,
          500,
          1920,
          1080,
          true,
          1.0,
          10.0,
          0.0,
          ALPINE_FIELD_SAMPLER,
          coldWasmCache,
          out,
        );
      }
    });

    let stepT = 0;
    setBannerCloudsWasmDisabledForTest(true);
    const coldTs = await measureBudget(() => {
      for (let i = 0; i < coldN; i++) {
        coldTsCache.clear();
        packBannerCloudsInto(
          ring,
          2000 + ++stepT * 128,
          0,
          500,
          1920,
          1080,
          true,
          1.0,
          10.0,
          0.0,
          ALPINE_FIELD_SAMPLER,
          coldTsCache,
          out,
        );
      }
    });
    setBannerCloudsWasmDisabledForTest(false);

    const warmWasmNormMs = warmWasm.normalisedMs / warmN;
    const warmTsNormMs = warmTs.normalisedMs / warmN;
    const coldWasmNormMs = coldWasm.normalisedMs / coldN;
    const coldTsNormMs = coldTs.normalisedMs / coldN;
    const warmRatio = warmTsNormMs / Math.max(1e-9, warmWasmNormMs);
    const coldRatio = coldTsNormMs / Math.max(1e-9, coldWasmNormMs);
    console.info(
      `[render banner-clouds wasm] warm=${(warmWasmNormMs * 1e3).toFixed(2)} us (norm=${warmWasmNormMs.toFixed(5)} ms) vs ts=${(warmTsNormMs * 1e3).toFixed(2)} us (${warmRatio.toFixed(2)}x); cold=${(coldWasmNormMs * 1e3).toFixed(2)} us (norm=${coldWasmNormMs.toFixed(5)} ms) vs ts=${(coldTsNormMs * 1e3).toFixed(2)} us (${coldRatio.toFixed(2)}x)`,
    );

    // Real budgets: < 0.05 ms warm (CI 10x cap 0.5 ms), < 1.0 ms cold (CI 10x cap 10 ms) per Rule 9.
    expect(warmWasmNormMs).toBeLessThan(0.5);
    expect(coldWasmNormMs).toBeLessThan(10.0);
  });
});
