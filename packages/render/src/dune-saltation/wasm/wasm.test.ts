// Verification, 0-ULP parity, fallback, bounds-safety, and empirical speedup tests
// for `render/dune-saltation` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createDuneSaltationScratch,
  DUNE_SALTATION_INSTANCE_FLOATS,
  DUNE_SALTATION_LOW_MAX_STREAMERS,
  DUNE_SALTATION_MAX_STREAMERS,
  DUNE_SALTATION_UNIFORM_FLOATS,
  type DuneHeightSampler,
  type DuneSaltationPackResult,
  type DuneSaltationViewInput,
  isDuneSaltationInOneillWindow,
  packDuneSaltationInto,
} from '../placement.ts';
import { DUNE_SALTATION_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createDuneSaltationWasmViews,
  DK_F64_CAM_S,
  DK_F64_CAM_U,
  DK_F64_CELL_SIZE_M,
  DK_F64_CIRC_M,
  DK_F64_HALF_WIDTH_LIMIT,
  DK_F64_MAX_RANGE2,
  DK_F64_WIDTH_M,
  DK_I32_CAM_CELL_S,
  DK_I32_CELLS_AROUND,
  DK_I32_GEN_MODE,
  DK_I32_GRID_RADIUS,
  DUNE_WASM_MAX_CANDS,
  DUNE_WASM_MAX_STREAMERS,
  decodeDuneSaltationKernelBytes,
  isDuneSaltationTsFallbackForced,
  resetDuneSaltationWasmModuleCache,
  setForceDuneSaltationTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'dune-saltation-kernel.wat');
const WASM_PATH = resolve(HERE, 'dune-saltation-kernel.wasm');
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

function makeDesertRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x5a17d01en,
    generator: 'desert-dunes-v1',
    oceanFraction: 0.05,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeOneillRing(bands: number, overrides: Partial<RingSpec> = {}): RingSpec {
  return makeDesertRing({
    ends: 'caps',
    bands,
    circumferenceM: 20_480,
    radiusM: 20_480 / (2 * Math.PI),
    widthM: 20_000,
    ...overrides,
  });
}

function makeView(overrides: Partial<DuneSaltationViewInput> = {}): DuneSaltationViewInput {
  return {
    ts0: 120,
    s: 16.0,
    u: 0,
    h: 58.0,
    yaw: 0,
    pitch: -0.05,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): DuneSaltationPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    streamerCount: 0,
    cacheHit: false,
    probes: 0,
    generatorMode: 'selective',
    camAglM: 0,
  };
}

const desertErgSampler: DuneHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ridgeA = Math.sin((ws / 48) * Math.PI * 2) * 14.0;
  const ridgeB = Math.cos((uM / 64) * Math.PI * 2 + ws * 0.015) * 9.0;
  return 28.0 + ridgeA + ridgeB;
};

const ridgeFieldSampler: DuneHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const pa = ws - Math.floor(ws / 48) * 48;
  const pb = uM + ws * 0.15 - Math.floor((uM + ws * 0.15) / 64) * 64;
  const rA = (pa < 24 ? pa / 12 - 1 : 3 - pa / 12) * 14;
  const rB = (pb < 32 ? 1 - pb / 16 : pb / 16 - 3) * 9;
  return 28 + rA + rB;
};

const flatSeaSampler: DuneHeightSampler = () => -12.0;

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

describe('dune-saltation wasm kernel', () => {
  afterEach(() => {
    setForceDuneSaltationTsFallback(false);
    resetDuneSaltationWasmModuleCache();
  });

  it('stays <= 4096 B, zero-import, static 1-page memory, and free of prohibited APIs', () => {
    const wasmFile = readFileSync(WASM_PATH);
    expect(wasmFile.byteLength).toBeGreaterThan(0);
    expect(wasmFile.byteLength).toBeLessThanOrEqual(4096);

    const decoded = decodeDuneSaltationKernelBytes(DUNE_SALTATION_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(wasmFile.byteLength);
    expect(Buffer.compare(Buffer.from(decoded), wasmFile)).toBe(0);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('prepDuneCells');
    expect(exportNames).toContain('evalDuneCells');
    expect(exportNames).toContain('packDuneSaltationInstances');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem).toBeInstanceOf(WebAssembly.Memory);
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);

    const watSrc = readFileSync(WAT_PATH, 'utf8');
    expect(watSrc).not.toContain(FORBIDDEN_MEM_OP);
    expect(watSrc).toContain('(memory (export "mem") 1 1)');

    const rtSrc = readFileSync(RUNTIME_PATH, 'utf8');
    const plSrc = readFileSync(PLACEMENT_PATH, 'utf8');
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    expect(plSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [BUILD_PATH, '--check'], { stdio: 'pipe' });
    }
  });

  it('guards NaN, negative, zero, and out-of-range arguments in WASM exports', () => {
    const views = createDuneSaltationWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.prepDuneCells).not.toBeNull();
    expect(views.evalDuneCells).not.toBeNull();
    expect(views.packDuneSaltationInstances).not.toBeNull();

    views.cfgI32[DK_I32_CAM_CELL_S] = 20;
    views.cfgI32[DK_I32_CELLS_AROUND] = 1000;
    views.cfgI32[DK_I32_GRID_RADIUS] = 8;
    views.cfgI32[DK_I32_GEN_MODE] = 0;
    views.cfgF64[DK_F64_CAM_S] = 1000;
    views.cfgF64[DK_F64_CAM_U] = 0;
    views.cfgF64[DK_F64_CIRC_M] = 100_000;
    views.cfgF64[DK_F64_WIDTH_M] = 50_000;
    views.cfgF64[DK_F64_HALF_WIDTH_LIMIT] = 24_880;
    views.cfgF64[DK_F64_CELL_SIZE_M] = 48;
    views.cfgF64[DK_F64_MAX_RANGE2] = 384 * 384;
    expect(views.prepDuneCells?.()).toBe(0);

    views.cfgI32[DK_I32_GEN_MODE] = 1;
    views.cfgI32[DK_I32_CELLS_AROUND] = 0;
    expect(views.prepDuneCells?.()).toBe(0);

    views.cfgI32[DK_I32_CELLS_AROUND] = 1000;
    views.cfgI32[DK_I32_GRID_RADIUS] = -1;
    expect(views.prepDuneCells?.()).toBe(0);

    views.cfgI32[DK_I32_GRID_RADIUS] = 9;
    expect(views.prepDuneCells?.()).toBe(0);

    views.cfgI32[DK_I32_GRID_RADIUS] = 8;
    views.cfgF64[DK_F64_CIRC_M] = 0;
    expect(views.prepDuneCells?.()).toBe(0);

    views.cfgF64[DK_F64_CIRC_M] = 100_000;
    views.cfgF64[DK_F64_CAM_S] = Number.NaN;
    expect(views.prepDuneCells?.()).toBe(0);

    views.cfgF64[DK_F64_CAM_S] = 1000;
    const candCount = views.prepDuneCells?.() ?? 0;
    expect(candCount).toBeGreaterThan(0);

    expect(views.evalDuneCells?.(0, 96)).toBe(0);
    expect(views.evalDuneCells?.(-1, 96)).toBe(0);
    expect(views.evalDuneCells?.(DUNE_WASM_MAX_CANDS + 1, 96)).toBe(0);
    expect(views.evalDuneCells?.(candCount, 0)).toBe(0);
    expect(views.evalDuneCells?.(candCount, DUNE_WASM_MAX_STREAMERS + 1)).toBe(0);

    views.candCenterH[0] = Number.NaN;
    views.candHDown[0] = 10;
    views.candHUp[0] = 12;
    views.candCenterH[1] = 20;
    views.candHDown[1] = -1;
    views.candHUp[1] = 12;
    views.candCenterH[2] = 20;
    views.candHDown[2] = 10;
    views.candHUp[2] = -2;
    views.candCenterH[3] = 20;
    views.candHDown[3] = 10;
    views.candHUp[3] = 90;
    views.candCenterH[4] = 0.5;
    views.candHDown[4] = 0.2;
    views.candHUp[4] = 0.3;
    expect(views.evalDuneCells?.(5, 96)).toBe(0);

    expect(views.packDuneSaltationInstances?.(0, 100, 0, 100_000)).toBe(0);
    expect(views.packDuneSaltationInstances?.(DUNE_WASM_MAX_STREAMERS + 1, 100, 0, 100_000)).toBe(
      0,
    );
    expect(views.packDuneSaltationInstances?.(4, Number.NaN, 0, 100_000)).toBe(0);
    expect(views.packDuneSaltationInstances?.(4, 100, 0, -5)).toBe(0);
  });

  it('maintains 0-ULP bit parity across arid-rich/selective biomes, low/high quality, seam wraps, and Option B strips', () => {
    const scenarios: {
      name: string;
      ring: RingSpec;
      view: DuneSaltationViewInput;
      quality: 'low' | 'high';
      reducedMotion: boolean;
      sampler: DuneHeightSampler;
      timeS: number;
      windBoost: number | null;
    }[] = [
      {
        name: 'desert-dunes-high',
        ring: makeDesertRing(),
        view: makeView(),
        quality: 'high',
        reducedMotion: false,
        sampler: desertErgSampler,
        timeS: 4.25,
        windBoost: null,
      },
      {
        name: 'mesa-buttes-low-boost',
        ring: makeDesertRing({ generator: 'mesa-buttes-v1', seed: 0xf0e1d2c3n }),
        view: makeView({ ts0: 25, s: 120.5, u: -1800, h: 48 }),
        quality: 'low',
        reducedMotion: true,
        sampler: desertErgSampler,
        timeS: 9.5,
        windBoost: 1.6,
      },
      {
        name: 'selective-temperate-high',
        ring: makeDesertRing({
          generator: 'temperate-plains-v1',
          oceanFraction: 0.45,
          seed: 0x80000001n,
        }),
        view: makeView({ ts0: 64, s: 33.25, u: 900, h: 64 }),
        quality: 'high',
        reducedMotion: false,
        sampler: desertErgSampler,
        timeS: 12.0,
        windBoost: 0.5,
      },
      {
        name: 'non-arid-skip',
        ring: makeDesertRing({ generator: 'glacial-icecap-v1' }),
        view: makeView(),
        quality: 'high',
        reducedMotion: false,
        sampler: desertErgSampler,
        timeS: 1.0,
        windBoost: null,
      },
      {
        name: 'no-dunes-ocean',
        ring: makeDesertRing(),
        view: makeView({ h: 20 }),
        quality: 'high',
        reducedMotion: false,
        sampler: flatSeaSampler,
        timeS: 1.0,
        windBoost: null,
      },
      {
        name: 'seam-wrap',
        ring: makeDesertRing({ circumferenceM: 20_480, widthM: 12_000 }),
        view: makeView({ ts0: 0, s: 4.5, u: 45, h: 52 }),
        quality: 'high',
        reducedMotion: false,
        sampler: desertErgSampler,
        timeS: 2.0,
        windBoost: null,
      },
      {
        name: 'oneill-even-6-land',
        ring: makeOneillRing(6),
        view: makeView({ ts0: 6, s: 170.0, u: 0, h: 54 }),
        quality: 'high',
        reducedMotion: false,
        sampler: desertErgSampler,
        timeS: 5.0,
        windBoost: null,
      },
      {
        name: 'oneill-odd-3-land',
        ring: makeOneillRing(3),
        view: makeView({ ts0: 4, s: 110.0, u: -200, h: 54 }),
        quality: 'high',
        reducedMotion: false,
        sampler: desertErgSampler,
        timeS: 5.0,
        windBoost: null,
      },
    ];

    for (const sc of scenarios) {
      setForceDuneSaltationTsFallback(false);
      const wasmScratch = createDuneSaltationScratch();
      expect(wasmScratch.wasmViews.hasWasm).toBe(true);
      const wasmOut = makePackOut();
      packDuneSaltationInto(
        wasmScratch,
        sc.ring,
        sc.view,
        sc.timeS,
        1280,
        720,
        true,
        sc.reducedMotion,
        sc.quality,
        sc.sampler,
        sc.windBoost !== null ? { sunVisible: 0.9, windBoost: sc.windBoost } : null,
        wasmOut,
      );

      setForceDuneSaltationTsFallback(true);
      const tsScratch = createDuneSaltationScratch();
      const tsOut = makePackOut();
      packDuneSaltationInto(
        tsScratch,
        sc.ring,
        sc.view,
        sc.timeS,
        1280,
        720,
        true,
        sc.reducedMotion,
        sc.quality,
        sc.sampler,
        sc.windBoost !== null ? { sunVisible: 0.9, windBoost: sc.windBoost } : null,
        tsOut,
      );

      expect(wasmOut, `${sc.name} cold out mismatch`).toEqual(tsOut);

      if (!wasmOut.skip) {
        const expectedCap =
          sc.quality === 'low' ? DUNE_SALTATION_LOW_MAX_STREAMERS : DUNE_SALTATION_MAX_STREAMERS;
        expect(wasmOut.streamerCount).toBeLessThanOrEqual(expectedCap);
        assertFloatArrayBitParity(
          wasmScratch.uniforms,
          tsScratch.uniforms,
          DUNE_SALTATION_UNIFORM_FLOATS,
        );
        assertFloatArrayBitParity(
          wasmScratch.instances,
          tsScratch.instances,
          wasmOut.streamerCount * DUNE_SALTATION_INSTANCE_FLOATS,
        );

        // Warm frame parity (cache hit moving smoothly inside the same cell).
        const warmView = makeView({ ...sc.view, s: sc.view.s + 3.25, u: sc.view.u + 1.5 });
        setForceDuneSaltationTsFallback(false);
        const wasmWarmOut = makePackOut();
        packDuneSaltationInto(
          wasmScratch,
          sc.ring,
          warmView,
          sc.timeS + 0.5,
          1280,
          720,
          true,
          sc.reducedMotion,
          sc.quality,
          sc.sampler,
          null,
          wasmWarmOut,
        );
        setForceDuneSaltationTsFallback(true);
        const tsWarmOut = makePackOut();
        packDuneSaltationInto(
          tsScratch,
          sc.ring,
          warmView,
          sc.timeS + 0.5,
          1280,
          720,
          true,
          sc.reducedMotion,
          sc.quality,
          sc.sampler,
          null,
          tsWarmOut,
        );
        expect(wasmWarmOut.cacheHit).toBe(true);
        expect(wasmWarmOut, `${sc.name} warm out mismatch`).toEqual(tsWarmOut);
        assertFloatArrayBitParity(
          wasmScratch.uniforms,
          tsScratch.uniforms,
          DUNE_SALTATION_UNIFORM_FLOATS,
        );
        assertFloatArrayBitParity(
          wasmScratch.instances,
          tsScratch.instances,
          wasmWarmOut.streamerCount * DUNE_SALTATION_INSTANCE_FLOATS,
        );

        if (sc.ring.ends === 'caps') {
          for (let i = 0; i < wasmOut.streamerCount; i++) {
            const st = wasmScratch.streamers[i];
            expect(st).toBeDefined();
            if (!st) continue;
            const tipS = st.worldS + st.windS * st.lengthM;
            expect(isDuneSaltationInOneillWindow(sc.ring, st.worldS, tipS)).toBe(false);
          }
        }
      }
    }
  });

  it('supports dual interleaved caches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeDesertRing({ seed: 101n });
    const ringB = makeDesertRing({ generator: 'mesa-buttes-v1', seed: 202n });
    const viewA = makeView({ ts0: 40, s: 10, u: 0, h: 55 });
    const viewB = makeView({ ts0: 85, s: 25, u: -400, h: 55 });

    const scratchA = createDuneSaltationScratch();
    const scratchB = createDuneSaltationScratch();
    const refA = createDuneSaltationScratch();
    const refB = createDuneSaltationScratch();

    const outA = makePackOut();
    const outB = makePackOut();
    packDuneSaltationInto(
      scratchA,
      ringA,
      viewA,
      1.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      outA,
    );
    packDuneSaltationInto(
      scratchB,
      ringB,
      viewB,
      2.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      outB,
    );
    expect(outA.streamerCount).toBeGreaterThan(0);
    expect(outB.streamerCount).toBeGreaterThan(0);

    // Toggle mid-stream onto TS fallback on the same warm cached scratch instances.
    setForceDuneSaltationTsFallback(true);
    expect(isDuneSaltationTsFallbackForced()).toBe(true);
    const toggleOutA = makePackOut();
    packDuneSaltationInto(
      scratchA,
      ringA,
      viewA,
      1.25,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      toggleOutA,
    );
    expect(toggleOutA.cacheHit).toBe(true);

    const refOutA = makePackOut();
    packDuneSaltationInto(
      refA,
      ringA,
      viewA,
      1.25,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      refOutA,
    );
    assertFloatArrayBitParity(
      scratchA.instances,
      refA.instances,
      toggleOutA.streamerCount * DUNE_SALTATION_INSTANCE_FLOATS,
    );

    const refOutB = makePackOut();
    packDuneSaltationInto(
      refB,
      ringB,
      viewB,
      2.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      refOutB,
    );
    assertFloatArrayBitParity(
      scratchB.instances,
      refB.instances,
      outB.streamerCount * DUNE_SALTATION_INSTANCE_FLOATS,
    );

    // Unavailable / throwing WebAssembly degrades cleanly to ArrayBuffer TS fallback.
    const origWasm = globalThis.WebAssembly;
    try {
      resetDuneSaltationWasmModuleCache();
      setForceDuneSaltationTsFallback(false);
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmScratch = createDuneSaltationScratch();
      expect(noWasmScratch.wasmViews.hasWasm).toBe(false);
      const noWasmOut = makePackOut();
      packDuneSaltationInto(
        noWasmScratch,
        ringA,
        viewA,
        1.25,
        1280,
        720,
        true,
        false,
        'high',
        desertErgSampler,
        null,
        noWasmOut,
      );
      expect(noWasmOut).toEqual(refOutA);
      assertFloatArrayBitParity(
        noWasmScratch.instances,
        refA.instances,
        noWasmOut.streamerCount * DUNE_SALTATION_INSTANCE_FLOATS,
      );

      resetDuneSaltationWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('WASM disabled');
          },
        },
        configurable: true,
        writable: true,
      });
      const throwScratch = createDuneSaltationScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetDuneSaltationWasmModuleCache();
    }
  });

  it('meets Rule-9 warm & cold CPU budgets via measureBudget with empirical WASM vs TS timings', async () => {
    const ring = makeDesertRing();
    const baseView = makeView();

    const wasmWarmScratch = createDuneSaltationScratch();
    const tsWarmScratch = createDuneSaltationScratch();
    const outW = makePackOut();
    const outT = makePackOut();

    setForceDuneSaltationTsFallback(false);
    packDuneSaltationInto(
      wasmWarmScratch,
      ring,
      baseView,
      0.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      outW,
    );
    expect(outW.streamerCount).toBe(DUNE_SALTATION_MAX_STREAMERS);

    setForceDuneSaltationTsFallback(true);
    packDuneSaltationInto(
      tsWarmScratch,
      ring,
      baseView,
      0.0,
      1280,
      720,
      true,
      false,
      'high',
      desertErgSampler,
      null,
      outT,
    );

    const warmIters = 500;
    const warmView: DuneSaltationViewInput = { ...baseView, s: baseView.s + 2.0 };

    setForceDuneSaltationTsFallback(true);
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < warmIters; i++) {
          packDuneSaltationInto(
            tsWarmScratch,
            ring,
            warmView,
            i * 0.016,
            1280,
            720,
            true,
            false,
            'high',
            desertErgSampler,
            null,
            outT,
          );
        }
      },
      { rounds: 10, warmups: 4, pauseMs: 1 },
    );

    setForceDuneSaltationTsFallback(false);
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < warmIters; i++) {
          packDuneSaltationInto(
            wasmWarmScratch,
            ring,
            warmView,
            i * 0.016,
            1280,
            720,
            true,
            false,
            'high',
            desertErgSampler,
            null,
            outW,
          );
        }
      },
      { rounds: 10, warmups: 4, pauseMs: 1 },
    );

    // Cold cell-rebuild timings moving across cells each invocation.
    const wasmColdScratch = createDuneSaltationScratch();
    const tsColdScratch = createDuneSaltationScratch();
    const coldView: DuneSaltationViewInput = { ...baseView };
    const coldIters = 32;
    let coldStep = 0;

    setForceDuneSaltationTsFallback(true);
    const coldTs = await measureBudget(
      () => {
        for (let i = 0; i < coldIters; i++) {
          coldView.s = 16.0 + (coldStep++ % 64) * 53.0;
          packDuneSaltationInto(
            tsColdScratch,
            ring,
            coldView,
            i * 0.016,
            1280,
            720,
            true,
            false,
            'high',
            ridgeFieldSampler,
            null,
            outT,
          );
        }
      },
      { rounds: 10, warmups: 4, pauseMs: 1 },
    );

    coldStep = 0;
    setForceDuneSaltationTsFallback(false);
    const coldWasm = await measureBudget(
      () => {
        for (let i = 0; i < coldIters; i++) {
          coldView.s = 16.0 + (coldStep++ % 64) * 53.0;
          packDuneSaltationInto(
            wasmColdScratch,
            ring,
            coldView,
            i * 0.016,
            1280,
            720,
            true,
            false,
            'high',
            ridgeFieldSampler,
            null,
            outW,
          );
        }
      },
      { rounds: 10, warmups: 4, pauseMs: 1 },
    );

    const warmWasmPerCall = warmWasm.normalisedMs / warmIters;
    const warmTsPerCall = warmTs.normalisedMs / warmIters;
    const coldWasmPerCall = coldWasm.normalisedMs / coldIters;
    const coldTsPerCall = coldTs.normalisedMs / coldIters;
    console.info(
      `[dune-saltation-wasm] warm WASM=${warmWasmPerCall.toFixed(5)}ms vs TS=${warmTsPerCall.toFixed(5)}ms (${(warmTsPerCall / Math.max(warmWasmPerCall, 1e-9)).toFixed(2)}x); cold WASM=${coldWasmPerCall.toFixed(4)}ms vs TS=${coldTsPerCall.toFixed(4)}ms (${(coldTsPerCall / Math.max(coldWasmPerCall, 1e-9)).toFixed(2)}x)`,
    );

    // Rule-9 constant 10x bounds (real budgets: warm <= 0.10 ms, cold <= 0.50 ms).
    expect(warmWasmPerCall).toBeLessThan(1.0);
    expect(coldWasmPerCall).toBeLessThan(5.0);
  });
});
