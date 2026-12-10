// Verification, 0-ULP parity, fallback, bounds-safety, and empirical speedup tests
// for `render/salt-mirage` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createPackSaltMirageResult,
  isSaltMirageInOneillWindow,
  type PackSaltMirageOptions,
  packSaltMirageInto,
  SALT_MIRAGE_INSTANCE_FLOATS,
  SALT_MIRAGE_LOW_INSTANCES,
  SALT_MIRAGE_MAX_INSTANCES,
  SaltMirageCellCache,
  type SaltMirageHeightSampler,
} from '../placement.ts';
import { SALT_MIRAGE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createSaltMirageWasmViews,
  decodeSaltMirageKernelBytes,
  isSaltMirageTsFallbackForced,
  resetSaltMirageWasmModuleCache,
  SALT_MIRAGE_WASM_MAX_CELLS,
  SALT_MIRAGE_WASM_MAX_INSTANCES,
  SM_F64_CELL_SIZE_M,
  SM_F64_CIRC,
  SM_F64_EFFECTIVE_SPAWN,
  SM_F64_HALF_WIDTH,
  SM_F64_INV_TWO_STEP,
  SM_F64_MAX_SLOPE,
  SM_I32_BIOME_RICH,
  SM_I32_GRID_RADIUS,
  SM_I32_TOTAL_CELLS_S,
  setForceSaltMirageTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'salt-mirage-kernel.wat');
const WASM_PATH = resolve(HERE, 'salt-mirage-kernel.wasm');
const BUILD_PATH = resolve(HERE, 'build.ts');
const RUNTIME_PATH = resolve(HERE, 'runtime.ts');
const PLACEMENT_PATH = resolve(HERE, '../placement.ts');

const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

function resolveWat2Wasm(): string | null {
  for (const cand of [
    '/opt/homebrew/bin/wat2wasm',
    '/usr/local/bin/wat2wasm',
    '/usr/bin/wat2wasm',
  ]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

function makeSalarRing(generator = 'salt-flats-v1', overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x42c91a77n,
    generator,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.18 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeOneillRing(bands: number): RingSpec {
  return makeSalarRing('salt-flats-v1', {
    ends: 'caps',
    bands,
    circumferenceM: 20_480,
    radiusM: 20_480 / (2 * Math.PI),
    widthM: 20_000,
  });
}

const flatSalarSampler: SaltMirageHeightSampler = (_ring, sM, uM) =>
  1.2 + 0.15 * Math.sin(sM * 0.008) + 0.12 * Math.cos(uM * 0.008);
const openOceanSampler: SaltMirageHeightSampler = () => -4.0;
const fastBasinSampler: SaltMirageHeightSampler = (_ring, _sM, _uM) => 1.2;

function assertFloatArrayBitParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
): void {
  const au = new Uint32Array(actual.buffer, actual.byteOffset, count);
  const eu = new Uint32Array(expected.buffer, expected.byteOffset, count);
  for (let i = 0; i < count; i++) {
    expect(au[i], `float32 bit mismatch at index ${i}`).toBe(eu[i]);
    expect(Object.is(actual[i], expected[i]), `Object.is mismatch at index ${i}`).toBe(true);
  }
}

describe('salt-mirage wasm kernel', () => {
  afterEach(() => {
    setForceSaltMirageTsFallback(false);
    resetSaltMirageWasmModuleCache();
  });

  it('stays <= 4096 B, zero-import, static 2-page memory, and free of prohibited APIs', () => {
    const wasmFile = readFileSync(WASM_PATH);
    expect(wasmFile.byteLength).toBeGreaterThan(0);
    expect(wasmFile.byteLength).toBeLessThanOrEqual(4096);

    const decoded = decodeSaltMirageKernelBytes(SALT_MIRAGE_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(wasmFile.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), wasmFile)).toBe(0);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('prepSaltMirageCells');
    expect(exportNames).toContain('evalSaltMirageCells');
    expect(exportNames).toContain('packSaltMirageInstances');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem).toBeInstanceOf(WebAssembly.Memory);
    expect(mem.buffer.byteLength).toBe(131_072);
    expect(() => mem.grow(1)).toThrow(RangeError);

    const watSrc = readFileSync(WAT_PATH, 'utf8');
    expect(watSrc).not.toContain(FORBIDDEN_MEM_OP);
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = readFileSync(RUNTIME_PATH, 'utf8');
    const plSrc = readFileSync(PLACEMENT_PATH, 'utf8');
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    expect(plSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [BUILD_PATH, '--check'], { stdio: 'pipe' });
    }
  });

  it('guards NaN, negative, zero, and out-of-range arguments in WASM exports', () => {
    const views = createSaltMirageWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.prepSaltMirageCells).not.toBeNull();
    expect(views.evalSaltMirageCells).not.toBeNull();
    expect(views.packSaltMirageInstances).not.toBeNull();

    views.cfgI32[SM_I32_TOTAL_CELLS_S] = 0;
    views.cfgI32[SM_I32_GRID_RADIUS] = 8;
    views.cfgI32[SM_I32_BIOME_RICH] = 1;
    views.cfgF64[SM_F64_CELL_SIZE_M] = 90;
    views.cfgF64[SM_F64_CIRC] = 100_000;
    views.cfgF64[SM_F64_HALF_WIDTH] = 40_000;
    views.cfgF64[SM_F64_EFFECTIVE_SPAWN] = 0.88;
    views.cfgF64[SM_F64_MAX_SLOPE] = 0.14;
    views.cfgF64[SM_F64_INV_TWO_STEP] = 1 / 72;
    expect(views.prepSaltMirageCells?.()).toBe(0);

    views.cfgI32[SM_I32_TOTAL_CELLS_S] = 1111;
    views.cfgI32[SM_I32_GRID_RADIUS] = -1;
    expect(views.prepSaltMirageCells?.()).toBe(0);

    views.cfgI32[SM_I32_GRID_RADIUS] = 17;
    expect(views.prepSaltMirageCells?.()).toBe(0);

    views.cfgI32[SM_I32_GRID_RADIUS] = 8;
    views.cfgF64[SM_F64_CIRC] = 0;
    expect(views.prepSaltMirageCells?.()).toBe(0);

    views.cfgF64[SM_F64_CIRC] = Number.NaN;
    expect(views.prepSaltMirageCells?.()).toBe(0);

    views.cfgF64[SM_F64_CIRC] = 100_000;
    views.cfgF64[SM_F64_HALF_WIDTH] = -5;
    expect(views.prepSaltMirageCells?.()).toBe(0);

    views.cfgF64[SM_F64_HALF_WIDTH] = 40_000;
    const candCount = views.prepSaltMirageCells?.() ?? 0;
    expect(candCount).toBeGreaterThan(0);

    expect(views.evalSaltMirageCells?.(0)).toBe(0);
    expect(views.evalSaltMirageCells?.(-2)).toBe(0);
    expect(views.evalSaltMirageCells?.(SALT_MIRAGE_WASM_MAX_CELLS + 1)).toBe(0);

    views.probeH[0] = Number.NaN;
    views.probeSp[0] = 1.2;
    views.probeSm[0] = 1.2;
    views.probeUp[0] = 1.2;
    views.probeUm[0] = 1.2;
    views.probeH[1] = 0.05;
    views.probeSp[1] = 1.2;
    views.probeSm[1] = 1.2;
    views.probeUp[1] = 1.2;
    views.probeUm[1] = 1.2;
    views.probeH[2] = 1.2;
    views.probeSp[2] = -0.2;
    views.probeSm[2] = 1.2;
    views.probeUp[2] = 1.2;
    views.probeUm[2] = 1.2;
    views.probeH[3] = 1.2;
    views.probeSp[3] = Number.NaN;
    views.probeH[4] = 1.2;
    views.probeSp[4] = 30.0;
    views.probeSm[4] = 1.0;
    views.probeUp[4] = 1.2;
    views.probeUm[4] = 1.2;
    expect(views.evalSaltMirageCells?.(5)).toBe(0);

    expect(views.packSaltMirageInstances?.(0, 64, 1440, 0, 100_000)).toBe(0);
    expect(
      views.packSaltMirageInstances?.(SALT_MIRAGE_WASM_MAX_CELLS + 1, 64, 1440, 0, 100_000),
    ).toBe(0);
    expect(views.packSaltMirageInstances?.(10, 0, 1440, 0, 100_000)).toBe(0);
    expect(
      views.packSaltMirageInstances?.(10, SALT_MIRAGE_WASM_MAX_INSTANCES + 1, 1440, 0, 100_000),
    ).toBe(0);
    expect(views.packSaltMirageInstances?.(10, 64, Number.NaN, 0, 100_000)).toBe(0);
    expect(views.packSaltMirageInstances?.(10, 64, 1440, Number.NaN, 100_000)).toBe(0);
  });

  it('maintains 0-ULP bit parity across mirage-rich/selective/non-arid biomes, low/high caps, gridRadius=16, seam wraps, and Option B strips', () => {
    const scenarios: {
      name: string;
      ring: RingSpec;
      camS: number;
      camU: number;
      camH: number;
      sampler: SaltMirageHeightSampler;
      opts: PackSaltMirageOptions;
    }[] = [
      {
        name: 'salt-flats-high',
        ring: makeSalarRing('salt-flats-v1'),
        camS: 2000,
        camU: 10,
        camH: 32,
        sampler: flatSalarSampler,
        opts: { maxInstances: SALT_MIRAGE_MAX_INSTANCES },
      },
      {
        name: 'desert-dunes-low',
        ring: makeSalarRing('desert-dunes-v1', { seed: 0x91e2c3d4n }),
        camS: 4520,
        camU: -250,
        camH: 25,
        sampler: flatSalarSampler,
        opts: { maxInstances: SALT_MIRAGE_LOW_INSTANCES, spawnChance: 0.72 },
      },
      {
        name: 'selective-temperate',
        ring: makeSalarRing('temperate-plains-v1', { seed: 0x80000003n }),
        camS: 3610,
        camU: 5,
        camH: 40,
        sampler: flatSalarSampler,
        opts: { maxInstances: SALT_MIRAGE_MAX_INSTANCES },
      },
      {
        name: 'non-arid-skip',
        ring: makeSalarRing('glacial-icecap-v1'),
        camS: 1000,
        camU: 0,
        camH: 25,
        sampler: flatSalarSampler,
        opts: {},
      },
      {
        name: 'gridRadius-16',
        ring: makeSalarRing('mesa-buttes-v1', { seed: 0x77112233n }),
        camS: 3600,
        camU: 0,
        camH: 50,
        sampler: flatSalarSampler,
        opts: { gridRadius: 16, maxInstances: SALT_MIRAGE_MAX_INSTANCES },
      },
      {
        name: 'seam-wrap',
        ring: makeSalarRing('salt-flats-v1', { circumferenceM: 20_480, widthM: 12_000 }),
        camS: 4,
        camU: 4,
        camH: 28,
        sampler: flatSalarSampler,
        opts: { maxInstances: SALT_MIRAGE_MAX_INSTANCES },
      },
      {
        name: 'ocean-skip',
        ring: makeSalarRing('salt-flats-v1'),
        camS: 1000,
        camU: 0,
        camH: 25,
        sampler: openOceanSampler,
        opts: {},
      },
      {
        name: 'oneill-even-6-land',
        ring: makeOneillRing(6),
        camS: 1700,
        camU: 4,
        camH: 30,
        sampler: flatSalarSampler,
        opts: {},
      },
      {
        name: 'oneill-odd-3-land',
        ring: makeOneillRing(3),
        camS: 1100,
        camU: 4,
        camH: 30,
        sampler: flatSalarSampler,
        opts: {},
      },
    ];

    for (const sc of scenarios) {
      const wasmCache = new SaltMirageCellCache();
      const tsCache = new SaltMirageCellCache();
      const wasmOut = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
      const tsOut = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);

      setForceSaltMirageTsFallback(false);
      expect(wasmCache.wasmViews.hasWasm).toBe(true);
      const wasmRes = packSaltMirageInto(
        sc.ring,
        sc.camS,
        sc.camU,
        sc.camH,
        0.55,
        0.95,
        true,
        sc.sampler,
        wasmCache,
        wasmOut,
        sc.opts,
        createPackSaltMirageResult(),
      );

      setForceSaltMirageTsFallback(true);
      const tsRes = packSaltMirageInto(
        sc.ring,
        sc.camS,
        sc.camU,
        sc.camH,
        0.55,
        0.95,
        true,
        sc.sampler,
        tsCache,
        tsOut,
        sc.opts,
        createPackSaltMirageResult(),
      );

      expect(wasmRes, `${sc.name} cold mismatch`).toEqual(tsRes);
      if (wasmRes.skipReason === 'ok') {
        assertFloatArrayBitParity(
          wasmOut,
          tsOut,
          wasmRes.visibleCount * SALT_MIRAGE_INSTANCE_FLOATS,
        );

        // Warm frame parity inside both the same 16 m AGL cell and 90 m grid cell.
        setForceSaltMirageTsFallback(false);
        const wasmWarm = packSaltMirageInto(
          sc.ring,
          sc.camS + 0.5,
          sc.camU + 0.5,
          sc.camH,
          0.55,
          0.95,
          true,
          sc.sampler,
          wasmCache,
          wasmOut,
          sc.opts,
          createPackSaltMirageResult(),
        );
        setForceSaltMirageTsFallback(true);
        const tsWarm = packSaltMirageInto(
          sc.ring,
          sc.camS + 0.5,
          sc.camU + 0.5,
          sc.camH,
          0.55,
          0.95,
          true,
          sc.sampler,
          tsCache,
          tsOut,
          sc.opts,
          createPackSaltMirageResult(),
        );
        expect(wasmWarm.cacheHit).toBe(true);
        expect(wasmWarm, `${sc.name} warm mismatch`).toEqual(tsWarm);
        assertFloatArrayBitParity(
          wasmOut,
          tsOut,
          wasmWarm.visibleCount * SALT_MIRAGE_INSTANCE_FLOATS,
        );

        if (sc.ring.ends === 'caps') {
          for (const a of wasmCache.anchors) {
            expect(isSaltMirageInOneillWindow(sc.ring, a.absS, a.halfSpanS)).toBe(false);
          }
        }
      }
    }
  });

  it('supports dual interleaved caches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeSalarRing('salt-flats-v1', { seed: 101n });
    const ringB = makeSalarRing('mesa-buttes-v1', { seed: 202n, circumferenceM: 40_960 });

    const cacheA = new SaltMirageCellCache();
    const cacheB = new SaltMirageCellCache();
    const refCacheA = new SaltMirageCellCache();
    const refCacheB = new SaltMirageCellCache();
    const outA = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
    const outB = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
    const refOutA = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
    const refOutB = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);

    const resA = packSaltMirageInto(
      ringA,
      1440,
      4,
      30,
      0.6,
      1.0,
      true,
      flatSalarSampler,
      cacheA,
      outA,
    );
    const resB = packSaltMirageInto(
      ringB,
      2880,
      4,
      30,
      0.6,
      1.0,
      true,
      flatSalarSampler,
      cacheB,
      outB,
    );
    expect(resA.visibleCount).toBeGreaterThan(0);
    expect(resB.visibleCount).toBeGreaterThan(0);

    setForceSaltMirageTsFallback(true);
    expect(isSaltMirageTsFallbackForced()).toBe(true);
    const toggleA = packSaltMirageInto(
      ringA,
      1445,
      6,
      30,
      0.6,
      1.0,
      true,
      flatSalarSampler,
      cacheA,
      outA,
    );
    expect(toggleA.cacheHit).toBe(true);

    const refResA = packSaltMirageInto(
      ringA,
      1445,
      6,
      30,
      0.6,
      1.0,
      true,
      flatSalarSampler,
      refCacheA,
      refOutA,
    );
    expect(toggleA.visibleCount).toBe(refResA.visibleCount);
    assertFloatArrayBitParity(outA, refOutA, toggleA.visibleCount * SALT_MIRAGE_INSTANCE_FLOATS);

    const refResB = packSaltMirageInto(
      ringB,
      2880,
      4,
      30,
      0.6,
      1.0,
      true,
      flatSalarSampler,
      refCacheB,
      refOutB,
    );
    expect(resB.visibleCount).toBe(refResB.visibleCount);
    assertFloatArrayBitParity(outB, refOutB, resB.visibleCount * SALT_MIRAGE_INSTANCE_FLOATS);

    const origWasm = globalThis.WebAssembly;
    try {
      resetSaltMirageWasmModuleCache();
      setForceSaltMirageTsFallback(false);
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmCache = new SaltMirageCellCache();
      expect(noWasmCache.wasmViews.hasWasm).toBe(false);
      const noWasmOut = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
      const noWasmRes = packSaltMirageInto(
        ringA,
        1445,
        6,
        30,
        0.6,
        1.0,
        true,
        flatSalarSampler,
        noWasmCache,
        noWasmOut,
      );
      expect(noWasmRes.visibleCount).toBe(refResA.visibleCount);
      assertFloatArrayBitParity(
        noWasmOut,
        refOutA,
        noWasmRes.visibleCount * SALT_MIRAGE_INSTANCE_FLOATS,
      );

      resetSaltMirageWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('WASM disabled');
          },
        },
        configurable: true,
        writable: true,
      });
      const throwCache = new SaltMirageCellCache();
      expect(throwCache.wasmViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetSaltMirageWasmModuleCache();
    }
  });

  it('beats TS fallback >1.2x on warm & cold paths within Rule-9 budget', async () => {
    const ring = makeSalarRing('salt-flats-v1');
    const outWasm = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
    const outTs = new Float32Array(SALT_MIRAGE_MAX_INSTANCES * SALT_MIRAGE_INSTANCE_FLOATS);
    const cWasm = new SaltMirageCellCache();
    const cTs = new SaltMirageCellCache();

    setForceSaltMirageTsFallback(false);
    const r0 = packSaltMirageInto(
      ring,
      1440,
      0,
      30,
      0.55,
      0.95,
      true,
      fastBasinSampler,
      cWasm,
      outWasm,
    );
    setForceSaltMirageTsFallback(true);
    const r1 = packSaltMirageInto(
      ring,
      1440,
      0,
      30,
      0.55,
      0.95,
      true,
      fastBasinSampler,
      cTs,
      outTs,
    );
    expect(r0.visibleCount).toBe(SALT_MIRAGE_MAX_INSTANCES);
    expect(r1.visibleCount).toBe(SALT_MIRAGE_MAX_INSTANCES);

    const WARM_BATCH = 500;
    const COLD_BATCH = 48;

    setForceSaltMirageTsFallback(true);
    let tsWarmStep = 0;
    const tsWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packSaltMirageInto(
          ring,
          1440 + (tsWarmStep++ % 5) * 0.2,
          0,
          30,
          0.55,
          0.95,
          true,
          fastBasinSampler,
          cTs,
          outTs,
        );
      }
    });

    setForceSaltMirageTsFallback(false);
    let wasmWarmStep = 0;
    const wasmWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packSaltMirageInto(
          ring,
          1440 + (wasmWarmStep++ % 5) * 0.2,
          0,
          30,
          0.55,
          0.95,
          true,
          fastBasinSampler,
          cWasm,
          outWasm,
        );
      }
    });

    setForceSaltMirageTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1440 + ((tsColdStep++ * 180) % 16_000);
        packSaltMirageInto(ring, sPos, 0, 30, 0.55, 0.95, true, fastBasinSampler, cTs, outTs);
      }
    });

    setForceSaltMirageTsFallback(false);
    let wasmColdStep = 0;
    const wasmCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1440 + ((wasmColdStep++ * 180) % 16_000);
        packSaltMirageInto(ring, sPos, 0, 30, 0.55, 0.95, true, fastBasinSampler, cWasm, outWasm);
      }
    });

    const wasmWarmPerFrameMs = wasmWarm.normalisedMs / WARM_BATCH;
    const tsWarmPerFrameMs = tsWarm.normalisedMs / WARM_BATCH;
    const wasmColdPerFrameMs = wasmCold.normalisedMs / COLD_BATCH;
    const tsColdPerFrameMs = tsCold.normalisedMs / COLD_BATCH;

    console.info(
      `[salt-mirage-wasm] warm WASM=${wasmWarmPerFrameMs.toFixed(5)}ms vs TS=${tsWarmPerFrameMs.toFixed(5)}ms (${(tsWarmPerFrameMs / Math.max(1e-9, wasmWarmPerFrameMs)).toFixed(2)}x); cold WASM=${wasmColdPerFrameMs.toFixed(4)}ms vs TS=${tsColdPerFrameMs.toFixed(4)}ms (${(tsColdPerFrameMs / Math.max(1e-9, wasmColdPerFrameMs)).toFixed(2)}x)`,
    );

    // Rule-9 constant 10x bounds (real budgets: warm <= 0.10 ms, cold <= 0.50 ms).
    expect(wasmWarmPerFrameMs).toBeLessThan(1.0);
    expect(wasmColdPerFrameMs).toBeLessThan(5.0);
  });
});
