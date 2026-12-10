import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createThermalEaglesScratch,
  packThermalEaglesInto,
  THERMAL_EAGLES_INSTANCE_FLOATS,
  type ThermalEaglesHeightSampler,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { RENDER_THERMAL_EAGLES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createThermalEaglesWasmViews,
  decodeThermalEaglesWasmBase64,
  getThermalEaglesWasmBytes,
  getThermalEaglesWasmModule,
  resetThermalEaglesWasmForTest,
  setThermalEaglesWasmDisabledForTest,
  THERMAL_EAGLES_BACKING_BYTES,
  THERMAL_EAGLES_WASM_MAX_BYTES,
  THERMAL_EAGLES_WASM_MAX_PAGES,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(wasmDir, '../../..');

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

const RIDGE_SAMPLER: ThermalEaglesHeightSampler = (_ring, _s, u) => 35 + Math.abs(u) * 0.45;
const FLAT_SAMPLER: ThermalEaglesHeightSampler = () => 1.5;

function assertPackedZeroUlp(
  actual: Float32Array,
  expected: Float32Array,
  visibleCount: number,
  label: string,
): void {
  const len = visibleCount * THERMAL_EAGLES_INSTANCE_FLOATS;
  const aBits = new Uint32Array(actual.buffer, actual.byteOffset, len);
  const bBits = new Uint32Array(expected.buffer, expected.byteOffset, len);
  for (let i = 0; i < len; i++) {
    expect(aBits[i], `${label} f32[${i}] bits (${actual[i]} vs ${expected[i]})`).toBe(bBits[i]);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  setThermalEaglesWasmDisabledForTest(false);
  resetThermalEaglesWasmForTest();
});

describe('render/thermal-eagles WAT/WASM placement kernel (#736, #3111)', () => {
  it('stays <= 4,096 B, 0 imports, static 1-page memory (0 memory.grow), atob/Buffer-free decoding, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'thermal-eagles-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 1 1)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    const placeSrc = stripTsComments(readFileSync(join(wasmDir, '../placement.ts'), 'utf8'));
    expect(placeSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const bytes = getThermalEaglesWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(THERMAL_EAGLES_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decodedLut = decodeThermalEaglesWasmBase64(RENDER_THERMAL_EAGLES_KERNEL_WASM_B64);
    expect(decodedLut).toEqual(bytes);
    expect(decodeThermalEaglesWasmBase64('!bad!').byteLength).toBe(0);
    expect(decodeThermalEaglesWasmBase64('').byteLength).toBe(0);

    const mod = getThermalEaglesWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) return;
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const views = createThermalEaglesWasmViews();
    expect(views.isWasm).toBe(true);
    expect(views.cfgF64.buffer.byteLength).toBe(
      THERMAL_EAGLES_WASM_MAX_PAGES * THERMAL_EAGLES_BACKING_BYTES,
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

  it('guards degenerate inputs and clamps without trapping', () => {
    const views = createThermalEaglesWasmViews();
    expect(views.isWasm).toBe(true);
    if (!views.prepareThermalProbes || !views.buildThermalRecords || !views.packThermalInstances) {
      return;
    }

    views.cfgI32[8] = 0;
    expect(views.packThermalInstances()).toBe(0);

    const mesaRing: RingSpec = { ...debugRing(), generator: 'mesa-buttes-v1' };
    const scratch = createThermalEaglesScratch();
    const resNaN = packThermalEaglesInto(
      mesaRing,
      Number.NaN,
      0,
      'high',
      true,
      scratch,
      RIDGE_SAMPLER,
    );
    expect(resNaN.visibleCount).toBe(0);

    const badCirc: RingSpec = { ...mesaRing, circumferenceM: 0 };
    const resZeroC = packThermalEaglesInto(badCirc, 0, 0, 'high', true, scratch, RIDGE_SAMPLER);
    expect(resZeroC.skipReason).toBe('no-thermals');
  });

  it('falls back transparently to pure TS / ArrayBuffer when WebAssembly is undefined or Module() throws', () => {
    const ring: RingSpec = { ...debugRing(), generator: 'mesa-buttes-v1' };
    const refScratch = createThermalEaglesScratch();
    const refRes = packThermalEaglesInto(ring, 1200, 0, 'high', true, refScratch, RIDGE_SAMPLER);
    const expectedVisible = refRes.visibleCount;
    expect(expectedVisible).toBeGreaterThan(20);

    resetThermalEaglesWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getThermalEaglesWasmModule()).toBeNull();
    const fbViews = createThermalEaglesWasmViews();
    expect(fbViews.isWasm).toBe(false);
    expect(fbViews.outPacked.buffer.byteLength).toBe(THERMAL_EAGLES_BACKING_BYTES);

    const fbScratch = createThermalEaglesScratch();
    const fbRes = packThermalEaglesInto(ring, 1200, 0, 'high', true, fbScratch, RIDGE_SAMPLER);
    expect(fbRes.visibleCount).toBe(expectedVisible);
    assertPackedZeroUlp(fbScratch.packed, refScratch.packed, expectedVisible, 'WebAssembly=undef');

    vi.unstubAllGlobals();
    resetThermalEaglesWasmForTest();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getThermalEaglesWasmModule()).toBeNull();
      const cspScratch = createThermalEaglesScratch();
      const cspRes = packThermalEaglesInto(ring, 1200, 0, 'high', true, cspScratch, RIDGE_SAMPLER);
      expect(cspRes.visibleCount).toBe(expectedVisible);
      assertPackedZeroUlp(cspScratch.packed, refScratch.packed, expectedVisible, 'Module throws');
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
      resetThermalEaglesWasmForTest();
    }
  });

  it('matches pure TS 0-ULP Uint32Array & Object.is across rich/standard rings, low/high caps, seam wraps, O’Neill Option B 6/3 bands, and flat gates', () => {
    const base = debugRing();
    const richRing: RingSpec = { ...base, seed: 0x1234_5678_9abcn, generator: 'mesa-buttes-v1' };
    const stdRing: RingSpec = { ...base, seed: 0xfedc_ba98_7654n, generator: 'terraced-garden-v1' };
    const cylEven: RingSpec = {
      ...base,
      seed: 0x3333n,
      circumferenceM: 20_480,
      radiusM: 20_480 / (Math.PI * 2),
      widthM: 32_000,
      ends: 'caps',
      bands: 6,
      generator: 'mesa-buttes-v1',
    };
    const cylOdd: RingSpec = { ...cylEven, seed: 0x7777n, bands: 3 };

    const scenarios: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      camS: number;
      camU: number;
      quality: 'low' | 'high';
      sampler?: ThermalEaglesHeightSampler;
    }> = [
      { name: 'rich high centered', ring: richRing, camS: 1200, camU: 0, quality: 'high' },
      { name: 'rich low cap=40 sort', ring: richRing, camS: 1200, camU: 0, quality: 'low' },
      {
        name: 'rich seam wrap -120',
        ring: richRing,
        camS: -120,
        camU: 180,
        quality: 'high',
      },
      {
        name: 'rich seam wrap C-30',
        ring: richRing,
        camS: richRing.circumferenceM - 30,
        camU: -220,
        quality: 'high',
      },
      { name: 'std generator high', ring: stdRing, camS: 2500, camU: -150, quality: 'high' },
      {
        name: 'oneill Option B 6 bands',
        ring: cylEven,
        camS: 2560,
        camU: 40,
        quality: 'high',
      },
      {
        name: 'oneill Option B 3 bands',
        ring: cylOdd,
        camS: 3400,
        camU: -60,
        quality: 'high',
      },
      {
        name: 'flat no-thermals',
        ring: richRing,
        camS: 1200,
        camU: 0,
        quality: 'high',
        sampler: FLAT_SAMPLER,
      },
      {
        name: 'default syntheticHeightRaw',
        ring: richRing,
        camS: 4800,
        camU: 350,
        quality: 'high',
        sampler: undefined,
      },
    ];

    for (const sc of scenarios) {
      const sW = createThermalEaglesScratch();
      const sT = createThermalEaglesScratch();
      const sampler = sc.sampler;

      setThermalEaglesWasmDisabledForTest(false);
      const rW = packThermalEaglesInto(sc.ring, sc.camS, sc.camU, sc.quality, true, sW, sampler);
      setThermalEaglesWasmDisabledForTest(true);
      const rT = packThermalEaglesInto(sc.ring, sc.camS, sc.camU, sc.quality, true, sT, sampler);
      setThermalEaglesWasmDisabledForTest(false);

      expect(rW.skipReason, sc.name).toBe(rT.skipReason);
      expect(rW.visibleCount, sc.name).toBe(rT.visibleCount);
      expect(sW.recordCount, sc.name).toBe(sT.recordCount);
      assertPackedZeroUlp(sW.packed, sT.packed, rW.visibleCount, sc.name);

      // Verify warm-frame parity at moved camera position inside same cell/next cell
      const rW2 = packThermalEaglesInto(
        sc.ring,
        sc.camS + 14.5,
        sc.camU - 9.25,
        sc.quality,
        true,
        sW,
        sampler,
      );
      setThermalEaglesWasmDisabledForTest(true);
      const rT2 = packThermalEaglesInto(
        sc.ring,
        sc.camS + 14.5,
        sc.camU - 9.25,
        sc.quality,
        true,
        sT,
        sampler,
      );
      setThermalEaglesWasmDisabledForTest(false);

      expect(rW2.cacheHit, `${sc.name} warm cacheHit`).toBe(rT2.cacheHit);
      expect(rW2.visibleCount, `${sc.name} warm count`).toBe(rT2.visibleCount);
      assertPackedZeroUlp(sW.packed, sT.packed, rW2.visibleCount, `${sc.name} warm`);
    }
  });

  it('isolates dual scratches and handles bidirectional TS <-> WASM mid-stream switching', () => {
    const ringA: RingSpec = { ...debugRing(), seed: 111n, generator: 'mesa-buttes-v1' };
    const ringB: RingSpec = { ...debugRing(), seed: 222n, generator: 'karst-towers-v1' };
    const sA = createThermalEaglesScratch();
    const sB = createThermalEaglesScratch();
    const refScratch = createThermalEaglesScratch();

    const rA1 = packThermalEaglesInto(ringA, 1200, 0, 'high', true, sA, RIDGE_SAMPLER);
    const snapA = new Float32Array(
      sA.packed.slice(0, rA1.visibleCount * THERMAL_EAGLES_INSTANCE_FLOATS),
    );
    packThermalEaglesInto(ringB, 3400, 200, 'high', true, sB, RIDGE_SAMPLER);
    expect(sA.packed.subarray(0, rA1.visibleCount * THERMAL_EAGLES_INSTANCE_FLOATS)).toEqual(snapA);

    // Build cache in TS fallback first, then switch mid-stream to WASM on warm hit and back.
    setThermalEaglesWasmDisabledForTest(true);
    const toggleScratch = createThermalEaglesScratch();
    const tsCold = packThermalEaglesInto(
      ringA,
      1500,
      0,
      'high',
      true,
      toggleScratch,
      RIDGE_SAMPLER,
    );
    expect(tsCold.cacheHit).toBe(false);

    setThermalEaglesWasmDisabledForTest(false);
    const wasmWarm = packThermalEaglesInto(
      ringA,
      1508.5,
      12,
      'high',
      true,
      toggleScratch,
      RIDGE_SAMPLER,
    );
    expect(wasmWarm.cacheHit).toBe(true);

    setThermalEaglesWasmDisabledForTest(true);
    const tsWarmRef = packThermalEaglesInto(
      ringA,
      1508.5,
      12,
      'high',
      true,
      refScratch,
      RIDGE_SAMPLER,
    );
    expect(wasmWarm.visibleCount).toBe(tsWarmRef.visibleCount);
    assertPackedZeroUlp(
      toggleScratch.packed,
      refScratch.packed,
      wasmWarm.visibleCount,
      'TS->WASM warm toggle',
    );
  });

  it('meets Rule-9 warm and cold CPU packing budgets via @arcward/perfkit measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'mesa-buttes-v1' };
    const warmWasmScratch = createThermalEaglesScratch();
    const warmTsScratch = createThermalEaglesScratch();
    const warmN = 100;

    setThermalEaglesWasmDisabledForTest(false);
    packThermalEaglesInto(ring, 1500, 0, 'high', true, warmWasmScratch, RIDGE_SAMPLER);
    const warmWasm = await measureBudget(() => {
      for (let i = 0; i < warmN; i++) {
        packThermalEaglesInto(
          ring,
          1500 + (i & 7) * 0.25,
          0,
          'high',
          true,
          warmWasmScratch,
          RIDGE_SAMPLER,
        );
      }
    });

    setThermalEaglesWasmDisabledForTest(true);
    packThermalEaglesInto(ring, 1500, 0, 'high', true, warmTsScratch, RIDGE_SAMPLER);
    const warmTs = await measureBudget(() => {
      for (let i = 0; i < warmN; i++) {
        packThermalEaglesInto(
          ring,
          1500 + (i & 7) * 0.25,
          0,
          'high',
          true,
          warmTsScratch,
          RIDGE_SAMPLER,
        );
      }
    });

    const coldScratch = createThermalEaglesScratch();
    let step = 0;
    setThermalEaglesWasmDisabledForTest(false);
    const coldWasm = await measureBudget(() => {
      packThermalEaglesInto(ring, 1500 + ++step * 400, 0, 'high', true, coldScratch, RIDGE_SAMPLER);
    });
    let stepTs = 0;
    setThermalEaglesWasmDisabledForTest(true);
    const coldTs = await measureBudget(() => {
      packThermalEaglesInto(
        ring,
        1500 + ++stepTs * 400,
        0,
        'high',
        true,
        coldScratch,
        RIDGE_SAMPLER,
      );
    });
    setThermalEaglesWasmDisabledForTest(false);

    const warmWasmNormMs = warmWasm.normalisedMs / warmN;
    const warmTsNormMs = warmTs.normalisedMs / warmN;
    const warmRatio = warmTsNormMs / Math.max(1e-9, warmWasmNormMs);
    const coldRatio = coldTs.ms / Math.max(1e-6, coldWasm.ms);
    console.info(
      `[render thermal-eagles wasm] warm=${(warmWasmNormMs * 1e3).toFixed(2)} us (norm=${warmWasmNormMs.toFixed(5)} ms) vs ts=${(warmTsNormMs * 1e3).toFixed(2)} us (${warmRatio.toFixed(2)}x); cold=${(coldWasm.ms * 1e3).toFixed(2)} us (norm=${coldWasm.normalisedMs.toFixed(5)} ms) vs ts=${(coldTs.ms * 1e3).toFixed(2)} us (${coldRatio.toFixed(2)}x)`,
    );

    // Real budgets: < 0.15 ms warm (CI 10x cap 1.5 ms), < 1.0 ms cold (CI 10x cap 10 ms) per Rule 9.
    expect(warmWasmNormMs).toBeLessThan(1.5);
    expect(coldWasm.normalisedMs).toBeLessThan(10.0);
  });
});
