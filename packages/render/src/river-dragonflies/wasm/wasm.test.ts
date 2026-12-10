import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createRiverDragonfliesScratch,
  isRiverDragonfliesInOneillWindow,
  packRiverDragonfliesInto,
  RIVER_DRAGONFLIES_CAPS,
  RIVER_DRAGONFLIES_CELL_M,
  RIVER_DRAGONFLIES_CELL_RADIUS,
  RIVER_DRAGONFLIES_INSTANCE_FLOATS,
  RIVER_DRAGONFLIES_MAX_INSTANCES,
  type RiverDragonfliesHeightSampler,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { RIVER_DRAGONFLIES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createRiverDragonfliesWasmViews,
  decodeRiverDragonfliesKernelBytes,
  RD_F64_ACTUAL_CELL_S,
  RD_F64_CELL_M,
  RD_F64_CIRC_M,
  RD_I32_CELLS_AROUND,
  RD_I32_MAX_PER_CELL,
  resetRiverDragonfliesWasmModuleCache,
  setForceRiverDragonfliesTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

const BRAIDED_DELTA_SAMPLER: RiverDragonfliesHeightSampler = (_ring, s, u) =>
  Math.sin(u * 0.14 + Math.cos(s * 0.04) * 1.1) * 2.1;
const DEEP_OCEAN_SAMPLER: RiverDragonfliesHeightSampler = () => -22.0;

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x51a9d03f8c271b45n,
    generator: 'braided-delta-v1',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeOneillRing(bands: 3 | 6): RingSpec {
  const circumferenceM = 20_480;
  return makeRing({
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands,
  });
}

function expectZeroUlpPackedEqual(a: Float32Array, b: Float32Array, visibleCount: number): void {
  const floats = visibleCount * RIVER_DRAGONFLIES_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, floats);
  const ub = new Uint32Array(b.buffer, b.byteOffset, floats);
  for (let i = 0; i < floats; i++) {
    expect(ua[i], `f32 bit mismatch at float index ${i} (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

describe('river-dragonflies WASM placement kernel', () => {
  it('stays <= 4,096 B with 0 imports, static 1-page memory, pure-JS base64 decode, and matching WAT build', () => {
    const bytes = decodeRiverDragonfliesKernelBytes();
    const committedWasm = new Uint8Array(
      readFileSync(join(wasmDir, 'river-dragonflies-kernel.wasm')),
    );
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes).toEqual(committedWasm);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((entry) => entry.name)
      .sort();
    expect(exports).toEqual([
      'evalDragonflyCell',
      'mem',
      'packDragonflyInstances',
      'prepDragonflyCells',
    ]);

    const instance = new WebAssembly.Instance(mod, {});
    const mem = instance.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'river-dragonflies-kernel.wat'), 'utf8');
    expect(watSrc).toContain('(memory (export "mem") 1 1)');
    expect(watSrc).not.toContain(FORBIDDEN_MEM_OP);

    const runtimeSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    const placementSrc = readFileSync(join(wasmDir, '../placement.ts'), 'utf8');
    expect(runtimeSrc).not.toMatch(/\batob\b/);
    expect(runtimeSrc).not.toMatch(/\bBuffer\b/);
    expect(placementSrc).not.toMatch(/\batob\b/);
    expect(placementSrc).not.toMatch(/\bBuffer\b/);

    vi.stubGlobal('atob', undefined);
    try {
      const roundtrip = decodeRiverDragonfliesKernelBytes(RIVER_DRAGONFLIES_KERNEL_WASM_B64);
      expect(roundtrip).toEqual(committedWasm);
      expect(decodeRiverDragonfliesKernelBytes('').byteLength).toBe(0);
      expect(decodeRiverDragonfliesKernelBytes('A').byteLength).toBe(0);
      expect(decodeRiverDragonfliesKernelBytes('!!!!').byteLength).toBe(0);
      expect(decodeRiverDragonfliesKernelBytes('AB=C').byteLength).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }

    if (resolveWat2Wasm() !== null) {
      const stdout = execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], {
        encoding: 'utf8',
      });
      expect(stdout).toContain('wasm check passed');
    }
  });

  it('clamps invalid indices, counts, NaN heights, and zero circumferences safely without trapping', () => {
    const views = createRiverDragonfliesWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.prepDragonflyCells).not.toBeNull();
    expect(views.evalDragonflyCell).not.toBeNull();
    expect(views.packDragonflyInstances).not.toBeNull();

    views.cfgI32[RD_I32_CELLS_AROUND] = 0;
    views.cfgI32[RD_I32_MAX_PER_CELL] = 1;
    views.cfgF64[RD_F64_ACTUAL_CELL_S] = 0;
    views.cfgF64[RD_F64_CELL_M] = 0;
    views.cfgF64[RD_F64_CIRC_M] = Number.NaN;
    expect(views.prepDragonflyCells?.()).toBe(0);

    expect(views.evalDragonflyCell?.(-1, 0, 1, -1, 1, -1, 7)).toBe(7);
    expect(views.evalDragonflyCell?.(999, 0, 1, -1, 1, -1, -5)).toBe(0);
    expect(views.evalDragonflyCell?.(0, Number.NaN, 1, -1, 1, -1, 999)).toBe(288);
    expect(views.evalDragonflyCell?.(0, 0.5, Number.POSITIVE_INFINITY, -1, 1, -1, 4)).toBe(4);

    expect(views.packDragonflyInstances?.(0, 0, 0, 20_480, 144, 105)).toBe(0);
    expect(views.packDragonflyInstances?.(-5, 0, 0, 20_480, 144, 105)).toBe(0);
    expect(views.packDragonflyInstances?.(288, 0, 0, 20_480, -2, 105)).toBe(0);
    expect(views.packDragonflyInstances?.(999, Number.NaN, 0, 20_480, 999, 105)).toBe(0);
    expect(views.packDragonflyInstances?.(999, 0, 0, 0, 999, 105)).toBe(0);
    const clamped = views.packDragonflyInstances?.(999, 0, 0, 20_480, 999, -5) ?? Number.NaN;
    expect(clamped).toBeLessThanOrEqual(RIVER_DRAGONFLIES_MAX_INSTANCES);
    expect(clamped).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < clamped * RIVER_DRAGONFLIES_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(views.packed[i])).toBe(true);
    }
  });

  it('matches TS fallback with 0-ULP precision across open wetland, low/high caps, seam wrap, synthetic terrain, and O’Neill Option B bands (3 & 6)', () => {
    const wetland = makeRing();
    const nonWetlandRich = makeRing({ seed: 0x7711223344556677n, generator: 'coastal-plain-v1' });
    const coral = makeRing({ seed: 0xaabbccddeeff0011n, generator: 'coral-atoll-v1' });
    const oneill6 = makeOneillRing(6);
    const oneill3 = makeOneillRing(3);

    const scenarios: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      camAbsS: number;
      camU: number;
      camH: number;
      quality: 'low' | 'high';
      sampler?: RiverDragonfliesHeightSampler;
    }> = [
      {
        name: 'open-high-wetland',
        ring: wetland,
        camAbsS: 1200,
        camU: 0,
        camH: 4.5,
        quality: 'high',
        sampler: BRAIDED_DELTA_SAMPLER,
      },
      {
        name: 'open-low-64-sort',
        ring: wetland,
        camAbsS: 1200,
        camU: 0,
        camH: 4.5,
        quality: 'low',
        sampler: BRAIDED_DELTA_SAMPLER,
      },
      {
        name: 'seam-wrap-negative-s',
        ring: wetland,
        camAbsS: -145.25,
        camU: 18,
        camH: 5.0,
        quality: 'high',
        sampler: BRAIDED_DELTA_SAMPLER,
      },
      {
        name: 'default-synthetic-terrain',
        ring: coral,
        camAbsS: 4200,
        camU: -60,
        camH: 6.0,
        quality: 'high',
      },
      {
        name: 'non-wetland-threshold',
        ring: nonWetlandRich,
        camAbsS: 900,
        camU: 12,
        camH: 4.0,
        quality: 'high',
        sampler: BRAIDED_DELTA_SAMPLER,
      },
      {
        name: 'oneill-even-6-bands',
        ring: oneill6,
        camAbsS: oneill6.circumferenceM / 6,
        camU: 0,
        camH: 4.5,
        quality: 'high',
        sampler: BRAIDED_DELTA_SAMPLER,
      },
      {
        name: 'oneill-odd-3-bands',
        ring: oneill3,
        camAbsS: oneill3.circumferenceM / 3,
        camU: 0,
        camH: 4.5,
        quality: 'high',
        sampler: BRAIDED_DELTA_SAMPLER,
      },
      {
        name: 'deep-ocean-no-riverbanks',
        ring: wetland,
        camAbsS: 500,
        camU: 0,
        camH: 5.0,
        quality: 'high',
        sampler: DEEP_OCEAN_SAMPLER,
      },
    ];

    try {
      for (const sc of scenarios) {
        setForceRiverDragonfliesTsFallback(false);
        const wasmScratch = createRiverDragonfliesScratch();
        expect(wasmScratch.wasmViews.hasWasm).toBe(true);
        const wasmRes = packRiverDragonfliesInto(
          sc.ring,
          sc.camAbsS,
          sc.camU,
          sc.camH,
          sc.quality,
          true,
          wasmScratch,
          sc.sampler,
        );

        setForceRiverDragonfliesTsFallback(true);
        const tsScratch = createRiverDragonfliesScratch();
        const tsRes = packRiverDragonfliesInto(
          sc.ring,
          sc.camAbsS,
          sc.camU,
          sc.camH,
          sc.quality,
          true,
          tsScratch,
          sc.sampler,
        );

        expect(wasmRes.visibleCount).toBe(tsRes.visibleCount);
        expect(wasmRes.cacheHit).toBe(tsRes.cacheHit);
        expect(wasmRes.skipReason).toBe(tsRes.skipReason);
        expect(wasmScratch.recordCount).toBe(tsScratch.recordCount);

        if (wasmRes.visibleCount > 0) {
          expect(wasmRes.visibleCount).toBeLessThanOrEqual(RIVER_DRAGONFLIES_CAPS[sc.quality]);
          expectZeroUlpPackedEqual(wasmScratch.packed, tsScratch.packed, wasmRes.visibleCount);
        }

        for (let i = 0; i < wasmScratch.recordCount; i++) {
          const wr = wasmScratch.records[i];
          const tr = tsScratch.records[i];
          expect(wr).toBeDefined();
          expect(tr).toBeDefined();
          if (!wr || !tr) continue;
          expect(Object.is(wr.absS, tr.absS)).toBe(true);
          expect(Object.is(wr.u, tr.u)).toBe(true);
          expect(Object.is(wr.hoverHM, tr.hoverHM)).toBe(true);
          expect(Object.is(wr.dartSpanM, tr.dartSpanM)).toBe(true);
          expect(Object.is(wr.dartDirS, tr.dartDirS)).toBe(true);
          expect(Object.is(wr.dartDirU, tr.dartDirU)).toBe(true);
          expect(Object.is(wr.wingspanM, tr.wingspanM)).toBe(true);
          expect(Object.is(wr.phase, tr.phase)).toBe(true);
          expect(Object.is(wr.dartFreqHz, tr.dartFreqHz)).toBe(true);
          expect(Object.is(wr.paletteMix, tr.paletteMix)).toBe(true);
          if (sc.ring.ends === 'caps') {
            expect(isRiverDragonfliesInOneillWindow(sc.ring, wr.absS)).toBe(false);
            expect(isRiverDragonfliesInOneillWindow(sc.ring, wr.absS + wr.dartSpanM)).toBe(false);
            expect(isRiverDragonfliesInOneillWindow(sc.ring, wr.absS - wr.dartSpanM)).toBe(false);
          }
        }
      }
    } finally {
      setForceRiverDragonfliesTsFallback(false);
    }
  });

  it('keeps interleaved dual scratches and mid-stream TS fallback toggles bit-exact', () => {
    const ringA = makeRing({ seed: 0x0123456789abcdefn });
    const ringB = makeOneillRing(3);

    const scratchWasmA = createRiverDragonfliesScratch();
    const scratchWasmB = createRiverDragonfliesScratch();
    const scratchTsA = createRiverDragonfliesScratch();
    const scratchTsB = createRiverDragonfliesScratch();

    try {
      for (let step = 0; step < 6; step++) {
        const useA = (step & 1) === 0;
        const ring = useA ? ringA : ringB;
        const camS = (useA ? 1200 : 3413) + step * (RIVER_DRAGONFLIES_CELL_M * 0.55);

        setForceRiverDragonfliesTsFallback(step % 3 === 1);
        const wRes = packRiverDragonfliesInto(
          ring,
          camS,
          0,
          4.5,
          'high',
          true,
          useA ? scratchWasmA : scratchWasmB,
          BRAIDED_DELTA_SAMPLER,
        );

        setForceRiverDragonfliesTsFallback(true);
        const tRes = packRiverDragonfliesInto(
          ring,
          camS,
          0,
          4.5,
          'high',
          true,
          useA ? scratchTsA : scratchTsB,
          BRAIDED_DELTA_SAMPLER,
        );

        expect(wRes.visibleCount).toBe(tRes.visibleCount);
        expect(wRes.cacheHit).toBe(tRes.cacheHit);
        expect(wRes.skipReason).toBe(tRes.skipReason);
        expectZeroUlpPackedEqual(
          (useA ? scratchWasmA : scratchWasmB).packed,
          (useA ? scratchTsA : scratchTsB).packed,
          wRes.visibleCount,
        );
      }
    } finally {
      setForceRiverDragonfliesTsFallback(false);
    }
  });

  it('degrades cleanly to pure-TS ArrayBuffer backing when WebAssembly is missing or throws', () => {
    const ring = makeRing();

    setForceRiverDragonfliesTsFallback(false);
    const refScratch = createRiverDragonfliesScratch();
    const refRes = packRiverDragonfliesInto(
      ring,
      1200,
      0,
      4.5,
      'high',
      true,
      refScratch,
      BRAIDED_DELTA_SAMPLER,
    );
    expect(refRes.visibleCount).toBeGreaterThan(0);

    try {
      resetRiverDragonfliesWasmModuleCache();
      vi.stubGlobal('WebAssembly', undefined);
      const noWasmScratch = createRiverDragonfliesScratch();
      expect(noWasmScratch.wasmViews.hasWasm).toBe(false);
      expect(noWasmScratch.packed.buffer).toBeInstanceOf(ArrayBuffer);
      const noWasmRes = packRiverDragonfliesInto(
        ring,
        1200,
        0,
        4.5,
        'high',
        true,
        noWasmScratch,
        BRAIDED_DELTA_SAMPLER,
      );
      expect(noWasmRes.visibleCount).toBe(refRes.visibleCount);
      expectZeroUlpPackedEqual(noWasmScratch.packed, refScratch.packed, refRes.visibleCount);

      vi.unstubAllGlobals();
      resetRiverDragonfliesWasmModuleCache();
      vi.stubGlobal('WebAssembly', {
        ...globalThis.WebAssembly,
        Module: function ThrowingModule() {
          throw new Error('CSP blocked wasm-eval');
        },
      });
      const throwScratch = createRiverDragonfliesScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const throwRes = packRiverDragonfliesInto(
        ring,
        1200,
        0,
        4.5,
        'high',
        true,
        throwScratch,
        BRAIDED_DELTA_SAMPLER,
      );
      expect(throwRes.visibleCount).toBe(refRes.visibleCount);
      expectZeroUlpPackedEqual(throwScratch.packed, refScratch.packed, refRes.visibleCount);
    } finally {
      vi.unstubAllGlobals();
      resetRiverDragonfliesWasmModuleCache();
    }
  });

  it('meets Rule-9 WASM frame-packing and grid-rebuild performance budgets', async () => {
    const ring = makeRing();
    const wasmScratch = createRiverDragonfliesScratch();
    const tsScratch = createRiverDragonfliesScratch();

    try {
      setForceRiverDragonfliesTsFallback(false);
      packRiverDragonfliesInto(
        ring,
        1200,
        0,
        4.5,
        'high',
        true,
        wasmScratch,
        BRAIDED_DELTA_SAMPLER,
      );
      setForceRiverDragonfliesTsFallback(true);
      packRiverDragonfliesInto(ring, 1200, 0, 4.5, 'high', true, tsScratch, BRAIDED_DELTA_SAMPLER);

      const warmBatch = 100;
      let frame = 0;
      const warmBudgetMs = 0.05; // Real budget: 0.05 ms/frame; Rule-9 CI budget: 10x = 0.50 ms.
      setForceRiverDragonfliesTsFallback(false);
      const wasmWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const s = 1200 + ((frame++ & 7) - 3) * 0.25;
            packRiverDragonfliesInto(
              ring,
              s,
              0,
              4.5,
              'high',
              true,
              wasmScratch,
              BRAIDED_DELTA_SAMPLER,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      setForceRiverDragonfliesTsFallback(true);
      const tsWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const s = 1200 + ((frame++ & 7) - 3) * 0.25;
            packRiverDragonfliesInto(
              ring,
              s,
              0,
              4.5,
              'high',
              true,
              tsScratch,
              BRAIDED_DELTA_SAMPLER,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(tsWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      const coldBatch = 50;
      let coldStep = 0;
      const stride = RIVER_DRAGONFLIES_CELL_M * (RIVER_DRAGONFLIES_CELL_RADIUS + 2);
      const coldBudgetMs = 0.3; // Real budget: 0.30 ms/rebuild; Rule-9 CI budget: 10x = 3.0 ms.
      setForceRiverDragonfliesTsFallback(false);
      const wasmCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            packRiverDragonfliesInto(
              ring,
              1200 + coldStep++ * stride,
              0,
              4.5,
              'high',
              true,
              wasmScratch,
              BRAIDED_DELTA_SAMPLER,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmCold.normalisedMs / coldBatch).toBeLessThan(coldBudgetMs * 10);

      setForceRiverDragonfliesTsFallback(true);
      const tsCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            packRiverDragonfliesInto(
              ring,
              1200 + coldStep++ * stride,
              0,
              4.5,
              'high',
              true,
              tsScratch,
              BRAIDED_DELTA_SAMPLER,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(tsCold.normalisedMs / coldBatch).toBeLessThan(coldBudgetMs * 10);

      const wasmWarmUs = (wasmWarm.ms / warmBatch) * 1000;
      const tsWarmUs = (tsWarm.ms / warmBatch) * 1000;
      const wasmWarmNormUs = (wasmWarm.normalisedMs / warmBatch) * 1000;
      const wasmColdUs = (wasmCold.ms / coldBatch) * 1000;
      const tsColdUs = (tsCold.ms / coldBatch) * 1000;
      const wasmColdNormUs = (wasmCold.normalisedMs / coldBatch) * 1000;
      console.info(
        `[river-dragonflies-wasm] warmPack: WASM=${wasmWarmUs.toFixed(2)} us (norm=${wasmWarmNormUs.toFixed(2)} us) vs TS=${tsWarmUs.toFixed(2)} us (${(tsWarmUs / Math.max(wasmWarmUs, 1e-9)).toFixed(2)}x), coldRebuild: WASM=${wasmColdUs.toFixed(2)} us (norm=${wasmColdNormUs.toFixed(2)} us) vs TS=${tsColdUs.toFixed(2)} us (${(tsColdUs / Math.max(wasmColdUs, 1e-9)).toFixed(2)}x)`,
      );
    } finally {
      setForceRiverDragonfliesTsFallback(false);
    }
  });
});
