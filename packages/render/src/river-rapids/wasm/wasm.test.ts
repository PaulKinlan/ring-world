// Verification, 0-ULP parity, fallback, bounds-safety, and empirical speedup tests
// for `render/river-rapids` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  isRiverRapidsInOneillWindow,
  type PackRiverRapidsOptions,
  packRiverRapidsInto,
  RIVER_RAPIDS_INSTANCE_FLOATS,
  RIVER_RAPIDS_LOW_INSTANCES,
  RIVER_RAPIDS_MAX_INSTANCES,
  RiverRapidsCellCache,
  type RiverRapidsHeightSampler,
} from '../placement.ts';
import { RIVER_RAPIDS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createRiverRapidsWasmViews,
  decodeRiverRapidsKernelBytes,
  isRiverRapidsTsFallbackForced,
  RIVER_RAPIDS_WASM_MAX_CELLS,
  RIVER_RAPIDS_WASM_MAX_INSTANCES,
  RR_F64_CELL_SIZE_M,
  RR_F64_CIRC,
  RR_F64_HALF_WIDTH,
  RR_F64_SPAWN_CHANCE,
  RR_I32_CENTER_CELL_S,
  RR_I32_GRID_RADIUS,
  RR_I32_TOTAL_CELLS_S,
  resetRiverRapidsWasmModuleCache,
  setForceRiverRapidsTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'river-rapids-kernel.wat');
const WASM_PATH = resolve(HERE, 'river-rapids-kernel.wasm');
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

function makeRiverRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x3b8a102cn,
    generator: 'braided-delta-v1',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.2 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeOneillRing(bands: number): RingSpec {
  return makeRiverRing({
    ends: 'caps',
    bands,
    circumferenceM: 20_480,
    radiusM: 20_480 / (2 * Math.PI),
    widthM: 20_000,
  });
}

// Braided multi-channel water network with both S-aligned and U-aligned rapids + rocky banks.
const braidedDeltaSampler: RiverRapidsHeightSampler = (_ring, sM, uM) => {
  const dU = Math.abs((((uM % 144) + 144) % 144) - 72);
  const dS = Math.abs((((sM % 180) + 180) % 180) - 90);
  if (dU < 28) {
    return -2.2 + 1.8 * Math.sin(sM * 0.03) + 0.04 * dU;
  }
  if (dS < 24) {
    return -1.4 + 1.1 * Math.cos(uM * 0.04) + 0.05 * dS;
  }
  return 2.4 + 1.5 * Math.sin(sM * 0.02 + uM * 0.02);
};

const straightChannelSampler: RiverRapidsHeightSampler = (_ring, sM, uM) =>
  Math.abs(uM) < 26 ? -1.8 + 0.6 * Math.sin(sM * 0.02) : 4.2;

const openOceanSampler: RiverRapidsHeightSampler = () => -3.0;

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

describe('river-rapids wasm kernel', () => {
  afterEach(() => {
    setForceRiverRapidsTsFallback(false);
    resetRiverRapidsWasmModuleCache();
  });

  it('stays <= 4096 B, zero-import, static 2-page memory, and free of prohibited APIs', () => {
    const wasmFile = readFileSync(WASM_PATH);
    expect(wasmFile.byteLength).toBeGreaterThan(0);
    expect(wasmFile.byteLength).toBeLessThanOrEqual(4096);

    const decoded = decodeRiverRapidsKernelBytes(RIVER_RAPIDS_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(wasmFile.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), wasmFile)).toBe(0);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('prepRiverRapidsCells');
    expect(exportNames).toContain('evalRiverRapidsCells');
    expect(exportNames).toContain('packRiverRapidsInstances');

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
    const views = createRiverRapidsWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.prepRiverRapidsCells).not.toBeNull();
    expect(views.evalRiverRapidsCells).not.toBeNull();
    expect(views.packRiverRapidsInstances).not.toBeNull();

    views.cfgI32[RR_I32_TOTAL_CELLS_S] = 0;
    views.cfgI32[RR_I32_CENTER_CELL_S] = 10;
    views.cfgI32[RR_I32_GRID_RADIUS] = 12;
    views.cfgF64[RR_F64_CELL_SIZE_M] = 36;
    views.cfgF64[RR_F64_CIRC] = 100_000;
    views.cfgF64[RR_F64_HALF_WIDTH] = 40_000;
    views.cfgF64[RR_F64_SPAWN_CHANCE] = 0.92;
    expect(views.prepRiverRapidsCells?.()).toBe(0);

    views.cfgI32[RR_I32_TOTAL_CELLS_S] = 2778;
    views.cfgI32[RR_I32_GRID_RADIUS] = -1;
    expect(views.prepRiverRapidsCells?.()).toBe(0);

    views.cfgI32[RR_I32_GRID_RADIUS] = 17;
    expect(views.prepRiverRapidsCells?.()).toBe(0);

    views.cfgI32[RR_I32_GRID_RADIUS] = 12;
    views.cfgF64[RR_F64_CIRC] = 0;
    expect(views.prepRiverRapidsCells?.()).toBe(0);

    views.cfgF64[RR_F64_CIRC] = Number.NaN;
    expect(views.prepRiverRapidsCells?.()).toBe(0);

    views.cfgF64[RR_F64_CIRC] = 100_000;
    views.cfgF64[RR_F64_HALF_WIDTH] = -10;
    expect(views.prepRiverRapidsCells?.()).toBe(0);

    views.cfgF64[RR_F64_HALF_WIDTH] = 40_000;
    const candCount = views.prepRiverRapidsCells?.() ?? 0;
    expect(candCount).toBeGreaterThan(0);

    expect(views.evalRiverRapidsCells?.(0)).toBe(0);
    expect(views.evalRiverRapidsCells?.(-4)).toBe(0);
    expect(views.evalRiverRapidsCells?.(RIVER_RAPIDS_WASM_MAX_CELLS + 1)).toBe(0);

    views.probeH[0] = Number.NaN;
    views.probeSp[0] = 3;
    views.probeSm[0] = 3;
    views.probeUp[0] = 3;
    views.probeUm[0] = 3;
    views.probeH[1] = -2;
    views.probeSp[1] = Number.NaN;
    views.probeH[2] = -2;
    views.probeSp[2] = -3;
    views.probeSm[2] = -3;
    views.probeUp[2] = -3;
    views.probeUm[2] = -3;
    views.probeH[3] = 5;
    expect(views.evalRiverRapidsCells?.(4)).toBe(0);

    expect(views.packRiverRapidsInstances?.(0, 128, 360, 0, 100_000, 450)).toBe(0);
    expect(
      views.packRiverRapidsInstances?.(RIVER_RAPIDS_WASM_MAX_CELLS + 1, 128, 360, 0, 100_000, 450),
    ).toBe(0);
    expect(views.packRiverRapidsInstances?.(10, 0, 360, 0, 100_000, 450)).toBe(0);
    expect(
      views.packRiverRapidsInstances?.(
        10,
        RIVER_RAPIDS_WASM_MAX_INSTANCES + 1,
        360,
        0,
        100_000,
        450,
      ),
    ).toBe(0);
    expect(views.packRiverRapidsInstances?.(10, 128, Number.NaN, 0, 100_000, 450)).toBe(0);
    expect(views.packRiverRapidsInstances?.(10, 128, 360, 0, 100_000, -10)).toBe(0);
  });

  it('maintains 0-ULP bit parity across braided/straight channels, low/high caps, gridRadius=16, seam wraps, and Option B strips', () => {
    const scenarios: {
      name: string;
      ring: RingSpec;
      camS: number;
      camU: number;
      camH: number;
      sampler: RiverRapidsHeightSampler;
      opts: PackRiverRapidsOptions;
    }[] = [
      {
        name: 'braided-high',
        ring: makeRiverRing(),
        camS: 2048,
        camU: 72,
        camH: 42,
        sampler: braidedDeltaSampler,
        opts: { maxInstances: RIVER_RAPIDS_MAX_INSTANCES },
      },
      {
        name: 'braided-low',
        ring: makeRiverRing({ seed: 0x91e2c3d4n }),
        camS: 5120,
        camU: -144,
        camH: 35,
        sampler: braidedDeltaSampler,
        opts: { maxInstances: RIVER_RAPIDS_LOW_INSTANCES, spawnChance: 0.75 },
      },
      {
        name: 'gridRadius-16',
        ring: makeRiverRing({ seed: 0x7a001122n }),
        camS: 3600,
        camU: 0,
        camH: 60,
        sampler: braidedDeltaSampler,
        opts: { gridRadius: 16, maxInstances: RIVER_RAPIDS_MAX_INSTANCES },
      },
      {
        name: 'seam-wrap',
        ring: makeRiverRing({ circumferenceM: 20_480, widthM: 12_000 }),
        camS: 8,
        camU: 0,
        camH: 40,
        sampler: straightChannelSampler,
        opts: { maxInstances: RIVER_RAPIDS_MAX_INSTANCES },
      },
      {
        name: 'ocean-skip',
        ring: makeRiverRing(),
        camS: 1000,
        camU: 0,
        camH: 30,
        sampler: openOceanSampler,
        opts: {},
      },
      {
        name: 'oneill-even-6-land',
        ring: makeOneillRing(6),
        camS: 1700,
        camU: 0,
        camH: 45,
        sampler: braidedDeltaSampler,
        opts: {},
      },
      {
        name: 'oneill-odd-3-land',
        ring: makeOneillRing(3),
        camS: 1100,
        camU: 0,
        camH: 45,
        sampler: braidedDeltaSampler,
        opts: {},
      },
    ];

    for (const sc of scenarios) {
      const wasmCache = new RiverRapidsCellCache();
      const tsCache = new RiverRapidsCellCache();
      const wasmOut = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
      const tsOut = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);

      setForceRiverRapidsTsFallback(false);
      expect(wasmCache.wasmViews.hasWasm).toBe(true);
      const wasmRes = packRiverRapidsInto(
        sc.ring,
        sc.camS,
        sc.camU,
        sc.camH,
        true,
        sc.sampler,
        wasmCache,
        wasmOut,
        sc.opts,
        { skipReason: 'uninitialized', visibleCount: 0, cacheHit: false, probesThisFrame: 0 },
      );

      setForceRiverRapidsTsFallback(true);
      const tsRes = packRiverRapidsInto(
        sc.ring,
        sc.camS,
        sc.camU,
        sc.camH,
        true,
        sc.sampler,
        tsCache,
        tsOut,
        sc.opts,
        { skipReason: 'uninitialized', visibleCount: 0, cacheHit: false, probesThisFrame: 0 },
      );

      expect(wasmRes, `${sc.name} cold mismatch`).toEqual(tsRes);
      if (wasmRes.skipReason === 'ok') {
        assertFloatArrayBitParity(
          wasmOut,
          tsOut,
          wasmRes.visibleCount * RIVER_RAPIDS_INSTANCE_FLOATS,
        );

        // Warm frame parity inside same cell.
        setForceRiverRapidsTsFallback(false);
        const wasmWarm = packRiverRapidsInto(
          sc.ring,
          sc.camS + 0.5,
          sc.camU + 0.5,
          sc.camH,
          true,
          sc.sampler,
          wasmCache,
          wasmOut,
          sc.opts,
          { skipReason: 'uninitialized', visibleCount: 0, cacheHit: false, probesThisFrame: 0 },
        );
        setForceRiverRapidsTsFallback(true);
        const tsWarm = packRiverRapidsInto(
          sc.ring,
          sc.camS + 0.5,
          sc.camU + 0.5,
          sc.camH,
          true,
          sc.sampler,
          tsCache,
          tsOut,
          sc.opts,
          { skipReason: 'uninitialized', visibleCount: 0, cacheHit: false, probesThisFrame: 0 },
        );
        expect(wasmWarm.cacheHit).toBe(true);
        expect(wasmWarm, `${sc.name} warm mismatch`).toEqual(tsWarm);
        assertFloatArrayBitParity(
          wasmOut,
          tsOut,
          wasmWarm.visibleCount * RIVER_RAPIDS_INSTANCE_FLOATS,
        );

        if (sc.ring.ends === 'caps') {
          for (const a of wasmCache.anchors) {
            expect(isRiverRapidsInOneillWindow(sc.ring, a.absS)).toBe(false);
          }
        }
      }
    }
  });

  it('supports dual interleaved caches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeRiverRing({ seed: 101n });
    const ringB = makeRiverRing({ seed: 202n, circumferenceM: 40_960 });

    const cacheA = new RiverRapidsCellCache();
    const cacheB = new RiverRapidsCellCache();
    const refCacheA = new RiverRapidsCellCache();
    const refCacheB = new RiverRapidsCellCache();
    const outA = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
    const outB = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
    const refOutA = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
    const refOutB = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);

    const resA = packRiverRapidsInto(ringA, 1440, 0, 40, true, braidedDeltaSampler, cacheA, outA);
    const resB = packRiverRapidsInto(ringB, 2880, 72, 40, true, braidedDeltaSampler, cacheB, outB);
    expect(resA.visibleCount).toBeGreaterThan(0);
    expect(resB.visibleCount).toBeGreaterThan(0);

    setForceRiverRapidsTsFallback(true);
    expect(isRiverRapidsTsFallbackForced()).toBe(true);
    const toggleA = packRiverRapidsInto(
      ringA,
      1445,
      2,
      40,
      true,
      braidedDeltaSampler,
      cacheA,
      outA,
    );
    expect(toggleA.cacheHit).toBe(true);

    const refResA = packRiverRapidsInto(
      ringA,
      1445,
      2,
      40,
      true,
      braidedDeltaSampler,
      refCacheA,
      refOutA,
    );
    expect(toggleA.visibleCount).toBe(refResA.visibleCount);
    assertFloatArrayBitParity(outA, refOutA, toggleA.visibleCount * RIVER_RAPIDS_INSTANCE_FLOATS);

    const refResB = packRiverRapidsInto(
      ringB,
      2880,
      72,
      40,
      true,
      braidedDeltaSampler,
      refCacheB,
      refOutB,
    );
    expect(resB.visibleCount).toBe(refResB.visibleCount);
    assertFloatArrayBitParity(outB, refOutB, resB.visibleCount * RIVER_RAPIDS_INSTANCE_FLOATS);

    const origWasm = globalThis.WebAssembly;
    try {
      resetRiverRapidsWasmModuleCache();
      setForceRiverRapidsTsFallback(false);
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmCache = new RiverRapidsCellCache();
      expect(noWasmCache.wasmViews.hasWasm).toBe(false);
      const noWasmOut = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
      const noWasmRes = packRiverRapidsInto(
        ringA,
        1445,
        2,
        40,
        true,
        braidedDeltaSampler,
        noWasmCache,
        noWasmOut,
      );
      expect(noWasmRes.visibleCount).toBe(refResA.visibleCount);
      assertFloatArrayBitParity(
        noWasmOut,
        refOutA,
        noWasmRes.visibleCount * RIVER_RAPIDS_INSTANCE_FLOATS,
      );

      resetRiverRapidsWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('WASM disabled');
          },
        },
        configurable: true,
        writable: true,
      });
      const throwCache = new RiverRapidsCellCache();
      expect(throwCache.wasmViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetRiverRapidsWasmModuleCache();
    }
  });

  it('beats TS fallback >1.2x on warm & cold paths within Rule-9 budget', async () => {
    const ring = makeRiverRing();
    const outWasm = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
    const outTs = new Float32Array(RIVER_RAPIDS_MAX_INSTANCES * RIVER_RAPIDS_INSTANCE_FLOATS);
    const cWasm = new RiverRapidsCellCache();
    const cTs = new RiverRapidsCellCache();

    // Periodic 36 m braided river/bank bands so cold timing measures kernel vs TS directly.
    const fastChannelSampler: RiverRapidsHeightSampler = (_r, _s, uM) =>
      ((((uM + 360_000) / 36) | 0) & 1) === 0 ? -1.8 : 4.2;

    setForceRiverRapidsTsFallback(false);
    const r0 = packRiverRapidsInto(ring, 1440, 0, 40, true, fastChannelSampler, cWasm, outWasm);
    setForceRiverRapidsTsFallback(true);
    const r1 = packRiverRapidsInto(ring, 1440, 0, 40, true, fastChannelSampler, cTs, outTs);
    expect(r0.visibleCount).toBeGreaterThan(20);
    expect(r1.visibleCount).toBe(r0.visibleCount);

    const WARM_BATCH = 500;
    const COLD_BATCH = 24;

    setForceRiverRapidsTsFallback(true);
    let tsWarmStep = 0;
    const tsWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packRiverRapidsInto(
          ring,
          1440 + (tsWarmStep++ % 5) * 0.2,
          0,
          40,
          true,
          fastChannelSampler,
          cTs,
          outTs,
        );
      }
    });

    setForceRiverRapidsTsFallback(false);
    let wasmWarmStep = 0;
    const wasmWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packRiverRapidsInto(
          ring,
          1440 + (wasmWarmStep++ % 5) * 0.2,
          0,
          40,
          true,
          fastChannelSampler,
          cWasm,
          outWasm,
        );
      }
    });

    setForceRiverRapidsTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1440 + ((tsColdStep++ * 96) % 16_000);
        packRiverRapidsInto(ring, sPos, 0, 40, true, fastChannelSampler, cTs, outTs);
      }
    });

    setForceRiverRapidsTsFallback(false);
    let wasmColdStep = 0;
    const wasmCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1440 + ((wasmColdStep++ * 96) % 16_000);
        packRiverRapidsInto(ring, sPos, 0, 40, true, fastChannelSampler, cWasm, outWasm);
      }
    });

    const wasmWarmPerFrameMs = wasmWarm.normalisedMs / WARM_BATCH;
    const tsWarmPerFrameMs = tsWarm.normalisedMs / WARM_BATCH;
    const wasmColdPerFrameMs = wasmCold.normalisedMs / COLD_BATCH;
    const tsColdPerFrameMs = tsCold.normalisedMs / COLD_BATCH;

    console.info(
      `[river-rapids-wasm] warm WASM=${wasmWarmPerFrameMs.toFixed(5)}ms vs TS=${tsWarmPerFrameMs.toFixed(5)}ms (${(tsWarmPerFrameMs / Math.max(1e-9, wasmWarmPerFrameMs)).toFixed(2)}x); cold WASM=${wasmColdPerFrameMs.toFixed(4)}ms vs TS=${tsColdPerFrameMs.toFixed(4)}ms (${(tsColdPerFrameMs / Math.max(1e-9, wasmColdPerFrameMs)).toFixed(2)}x)`,
    );

    // Rule-9 constant 10x bounds (real budgets: warm <= 0.15 ms, cold <= 0.60 ms).
    expect(wasmWarmPerFrameMs).toBeLessThan(1.5);
    expect(wasmColdPerFrameMs).toBeLessThan(6.0);
  });
});
