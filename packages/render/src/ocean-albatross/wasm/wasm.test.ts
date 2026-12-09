import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createOceanAlbatrossScratch,
  isOceanAlbatrossInOneillWindow,
  OCEAN_ALBATROSS_CAPS,
  OCEAN_ALBATROSS_CELL_M,
  OCEAN_ALBATROSS_CELL_RADIUS,
  OCEAN_ALBATROSS_INSTANCE_FLOATS,
  OCEAN_ALBATROSS_MAX_INSTANCES,
  type OceanAlbatrossHeightSampler,
  packOceanAlbatrossInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { OCEAN_ALBATROSS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createOceanAlbatrossWasmViews,
  decodeOceanAlbatrossKernelBytes,
  OA_F64_ACTUAL_CELL_S,
  OA_F64_CELL_M,
  OA_F64_CIRC_M,
  OA_I32_CELLS_AROUND,
  OA_I32_MAX_PER_CELL,
  resetOceanAlbatrossWasmModuleCache,
  setForceOceanAlbatrossTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

const OPEN_OCEAN_SAMPLER: OceanAlbatrossHeightSampler = () => -24.0;
const DRY_LAND_SAMPLER: OceanAlbatrossHeightSampler = () => 35.0;

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x123456789abcdef1n,
    generator: 'alpine-fjord-v1',
    oceanFraction: 0.65,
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
  const floats = visibleCount * OCEAN_ALBATROSS_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, floats);
  const ub = new Uint32Array(b.buffer, b.byteOffset, floats);
  for (let i = 0; i < floats; i++) {
    expect(ua[i], `f32 bit mismatch at float index ${i} (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

describe('ocean-albatross WASM placement kernel', () => {
  it('stays <= 4,096 B with 0 imports, static 1-page memory, pure-JS base64 decode, and matching WAT build', () => {
    const bytes = decodeOceanAlbatrossKernelBytes();
    const committedWasm = new Uint8Array(
      readFileSync(join(wasmDir, 'ocean-albatross-kernel.wasm')),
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
      'evalAlbatrossCell',
      'mem',
      'packAlbatrossInstances',
      'prepAlbatrossCells',
    ]);

    const instance = new WebAssembly.Instance(mod, {});
    const mem = instance.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'ocean-albatross-kernel.wat'), 'utf8');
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
      const roundtrip = decodeOceanAlbatrossKernelBytes(OCEAN_ALBATROSS_KERNEL_WASM_B64);
      expect(roundtrip).toEqual(committedWasm);
      expect(decodeOceanAlbatrossKernelBytes('').byteLength).toBe(0);
      expect(decodeOceanAlbatrossKernelBytes('A').byteLength).toBe(0);
      expect(decodeOceanAlbatrossKernelBytes('!!!!').byteLength).toBe(0);
      expect(decodeOceanAlbatrossKernelBytes('AB=C').byteLength).toBe(0);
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

  it('clamps invalid indices, counts, NaN coordinates, and zero circumferences safely without trapping', () => {
    const views = createOceanAlbatrossWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.prepAlbatrossCells).not.toBeNull();
    expect(views.evalAlbatrossCell).not.toBeNull();
    expect(views.packAlbatrossInstances).not.toBeNull();

    views.cfgI32[OA_I32_CELLS_AROUND] = 0;
    views.cfgI32[OA_I32_MAX_PER_CELL] = 0;
    views.cfgF64[OA_F64_ACTUAL_CELL_S] = 0;
    views.cfgF64[OA_F64_CELL_M] = 0;
    views.cfgF64[OA_F64_CIRC_M] = Number.NaN;
    expect(views.prepAlbatrossCells?.()).toBe(0);

    expect(views.evalAlbatrossCell?.(-1, 1, 0, 5)).toBe(5);
    expect(views.evalAlbatrossCell?.(999, 1, 0, -4)).toBe(0);
    expect(views.evalAlbatrossCell?.(0, 1, 0, 999)).toBe(160);

    expect(views.packAlbatrossInstances?.(0, 0, 0, 20_480, 80, 660)).toBe(0);
    expect(views.packAlbatrossInstances?.(-5, 0, 0, 20_480, 80, 660)).toBe(0);
    expect(views.packAlbatrossInstances?.(160, 0, 0, 20_480, -3, 660)).toBe(0);
    expect(views.packAlbatrossInstances?.(999, Number.NaN, 0, 20_480, 999, 660)).toBe(0);
    expect(views.packAlbatrossInstances?.(999, 0, 0, 0, 999, 660)).toBe(0);
    const clamped = views.packAlbatrossInstances?.(999, 0, 0, 20_480, 999, -10) ?? Number.NaN;
    expect(clamped).toBeLessThanOrEqual(OCEAN_ALBATROSS_MAX_INSTANCES);
    expect(clamped).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < clamped * OCEAN_ALBATROSS_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(views.packed[i])).toBe(true);
    }
  });

  it('matches TS fallback with 0-ULP precision across open, low/high caps, negative seam wrap, and O’Neill Option B bands (3 & 6)', () => {
    const alpine = makeRing();
    const coral = makeRing({ seed: 0xf0e1d2c3b4a59687n, generator: 'coral-atoll-v1' });
    const plains = makeRing({ seed: 0x0a1b2c3d4e5f6789n, generator: 'coastal-plain-v1' });
    const oneill6 = makeOneillRing(6);
    const oneill3 = makeOneillRing(3);

    const scenarios: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      camAbsS: number;
      camU: number;
      camH: number;
      quality: 'low' | 'high';
      sampler?: OceanAlbatrossHeightSampler;
    }> = [
      {
        name: 'open-high-pelagic',
        ring: alpine,
        camAbsS: 1500,
        camU: 0,
        camH: 24,
        quality: 'high',
        sampler: OPEN_OCEAN_SAMPLER,
      },
      {
        name: 'open-low-36-sort',
        ring: alpine,
        camAbsS: 1500,
        camU: 0,
        camH: 24,
        quality: 'low',
        sampler: OPEN_OCEAN_SAMPLER,
      },
      {
        name: 'seam-wrap-negative-s',
        ring: coral,
        camAbsS: -240.5,
        camU: 150,
        camH: 28,
        quality: 'high',
        sampler: OPEN_OCEAN_SAMPLER,
      },
      {
        name: 'default-synthetic-terrain',
        ring: coral,
        camAbsS: 4200,
        camU: -120,
        camH: 30,
        quality: 'high',
      },
      {
        name: 'non-pelagic-generator-threshold',
        ring: plains,
        camAbsS: 2100,
        camU: 40,
        camH: 18,
        quality: 'high',
        sampler: OPEN_OCEAN_SAMPLER,
      },
      {
        name: 'oneill-even-6-bands',
        ring: oneill6,
        camAbsS: oneill6.circumferenceM / 6,
        camU: 0,
        camH: 24,
        quality: 'high',
        sampler: () => -8.0,
      },
      {
        name: 'oneill-odd-3-bands',
        ring: oneill3,
        camAbsS: oneill3.circumferenceM / 3,
        camU: 0,
        camH: 24,
        quality: 'high',
        sampler: () => -8.0,
      },
      {
        name: 'dry-land-no-ocean',
        ring: alpine,
        camAbsS: 1000,
        camU: 0,
        camH: 40,
        quality: 'high',
        sampler: DRY_LAND_SAMPLER,
      },
    ];

    try {
      for (const sc of scenarios) {
        setForceOceanAlbatrossTsFallback(false);
        const wasmScratch = createOceanAlbatrossScratch();
        expect(wasmScratch.wasmViews.hasWasm).toBe(true);
        const wasmRes = packOceanAlbatrossInto(
          sc.ring,
          sc.camAbsS,
          sc.camU,
          sc.camH,
          sc.quality,
          true,
          wasmScratch,
          sc.sampler,
        );

        setForceOceanAlbatrossTsFallback(true);
        const tsScratch = createOceanAlbatrossScratch();
        const tsRes = packOceanAlbatrossInto(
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
          expect(wasmRes.visibleCount).toBeLessThanOrEqual(OCEAN_ALBATROSS_CAPS[sc.quality]);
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
          expect(Object.is(wr.meanAltHM, tr.meanAltHM)).toBe(true);
          expect(Object.is(wr.glideSpanM, tr.glideSpanM)).toBe(true);
          expect(Object.is(wr.diveAmpM, tr.diveAmpM)).toBe(true);
          expect(Object.is(wr.wingspanM, tr.wingspanM)).toBe(true);
          expect(Object.is(wr.phase, tr.phase)).toBe(true);
          expect(Object.is(wr.soarSpeed, tr.soarSpeed)).toBe(true);
          expect(Object.is(wr.axisS, tr.axisS)).toBe(true);
          expect(Object.is(wr.axisU, tr.axisU)).toBe(true);
          expect(Object.is(wr.variant, tr.variant)).toBe(true);
          if (sc.ring.ends === 'caps') {
            expect(isOceanAlbatrossInOneillWindow(sc.ring, wr.absS)).toBe(false);
            expect(isOceanAlbatrossInOneillWindow(sc.ring, wr.absS + wr.glideSpanM)).toBe(false);
            expect(isOceanAlbatrossInOneillWindow(sc.ring, wr.absS - wr.glideSpanM)).toBe(false);
          }
        }
      }
    } finally {
      setForceOceanAlbatrossTsFallback(false);
    }
  });

  it('keeps interleaved dual scratches and mid-stream TS fallback toggles bit-exact', () => {
    const ringA = makeRing({ seed: 0xa1b2c3d4e5f60718n });
    const ringB = makeOneillRing(3);

    const scratchWasmA = createOceanAlbatrossScratch();
    const scratchWasmB = createOceanAlbatrossScratch();
    const scratchTsA = createOceanAlbatrossScratch();
    const scratchTsB = createOceanAlbatrossScratch();

    try {
      for (let step = 0; step < 6; step++) {
        const useA = (step & 1) === 0;
        const ring = useA ? ringA : ringB;
        const camS = (useA ? 1200 : 3413) + step * (OCEAN_ALBATROSS_CELL_M * 0.55);

        setForceOceanAlbatrossTsFallback(step % 3 === 1);
        const wRes = packOceanAlbatrossInto(
          ring,
          camS,
          0,
          24,
          'high',
          true,
          useA ? scratchWasmA : scratchWasmB,
          OPEN_OCEAN_SAMPLER,
        );

        setForceOceanAlbatrossTsFallback(true);
        const tRes = packOceanAlbatrossInto(
          ring,
          camS,
          0,
          24,
          'high',
          true,
          useA ? scratchTsA : scratchTsB,
          OPEN_OCEAN_SAMPLER,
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
      setForceOceanAlbatrossTsFallback(false);
    }
  });

  it('degrades cleanly to pure-TS ArrayBuffer backing when WebAssembly is missing or throws', () => {
    const ring = makeRing();

    setForceOceanAlbatrossTsFallback(false);
    const refScratch = createOceanAlbatrossScratch();
    const refRes = packOceanAlbatrossInto(
      ring,
      1500,
      0,
      24,
      'high',
      true,
      refScratch,
      OPEN_OCEAN_SAMPLER,
    );
    expect(refRes.visibleCount).toBeGreaterThan(0);

    try {
      resetOceanAlbatrossWasmModuleCache();
      vi.stubGlobal('WebAssembly', undefined);
      const noWasmScratch = createOceanAlbatrossScratch();
      expect(noWasmScratch.wasmViews.hasWasm).toBe(false);
      expect(noWasmScratch.packed.buffer).toBeInstanceOf(ArrayBuffer);
      const noWasmRes = packOceanAlbatrossInto(
        ring,
        1500,
        0,
        24,
        'high',
        true,
        noWasmScratch,
        OPEN_OCEAN_SAMPLER,
      );
      expect(noWasmRes.visibleCount).toBe(refRes.visibleCount);
      expectZeroUlpPackedEqual(noWasmScratch.packed, refScratch.packed, refRes.visibleCount);

      vi.unstubAllGlobals();
      resetOceanAlbatrossWasmModuleCache();
      vi.stubGlobal('WebAssembly', {
        ...globalThis.WebAssembly,
        Module: function ThrowingModule() {
          throw new Error('CSP blocked wasm-eval');
        },
      });
      const throwScratch = createOceanAlbatrossScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const throwRes = packOceanAlbatrossInto(
        ring,
        1500,
        0,
        24,
        'high',
        true,
        throwScratch,
        OPEN_OCEAN_SAMPLER,
      );
      expect(throwRes.visibleCount).toBe(refRes.visibleCount);
      expectZeroUlpPackedEqual(throwScratch.packed, refScratch.packed, refRes.visibleCount);
    } finally {
      vi.unstubAllGlobals();
      resetOceanAlbatrossWasmModuleCache();
    }
  });

  it('meets Rule-9 WASM frame-packing and grid-rebuild performance budgets', async () => {
    const ring = makeRing();
    const wasmScratch = createOceanAlbatrossScratch();
    const tsScratch = createOceanAlbatrossScratch();

    try {
      setForceOceanAlbatrossTsFallback(false);
      packOceanAlbatrossInto(ring, 1500, 0, 24, 'high', true, wasmScratch, OPEN_OCEAN_SAMPLER);
      setForceOceanAlbatrossTsFallback(true);
      packOceanAlbatrossInto(ring, 1500, 0, 24, 'high', true, tsScratch, OPEN_OCEAN_SAMPLER);

      const warmBatch = 100;
      let frame = 0;
      const warmBudgetMs = 0.05; // Real budget: 0.05 ms/frame; Rule-9 CI budget: 10x = 0.50 ms.
      setForceOceanAlbatrossTsFallback(false);
      const wasmWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const s = 1500 + ((frame++ & 7) - 3) * 0.8;
            packOceanAlbatrossInto(ring, s, 0, 24, 'high', true, wasmScratch, OPEN_OCEAN_SAMPLER);
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      setForceOceanAlbatrossTsFallback(true);
      const tsWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const s = 1500 + ((frame++ & 7) - 3) * 0.8;
            packOceanAlbatrossInto(ring, s, 0, 24, 'high', true, tsScratch, OPEN_OCEAN_SAMPLER);
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(tsWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      const coldBatch = 50;
      let coldStep = 0;
      const stride = OCEAN_ALBATROSS_CELL_M * (OCEAN_ALBATROSS_CELL_RADIUS + 2);
      const coldBudgetMs = 0.3; // Real budget: 0.30 ms/rebuild; Rule-9 CI budget: 10x = 3.0 ms.
      setForceOceanAlbatrossTsFallback(false);
      const wasmCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            packOceanAlbatrossInto(
              ring,
              1500 + coldStep++ * stride,
              0,
              24,
              'high',
              true,
              wasmScratch,
              OPEN_OCEAN_SAMPLER,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmCold.normalisedMs / coldBatch).toBeLessThan(coldBudgetMs * 10);

      setForceOceanAlbatrossTsFallback(true);
      const tsCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            packOceanAlbatrossInto(
              ring,
              1500 + coldStep++ * stride,
              0,
              24,
              'high',
              true,
              tsScratch,
              OPEN_OCEAN_SAMPLER,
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
        `[ocean-albatross-wasm] warmPack: WASM=${wasmWarmUs.toFixed(2)} us (norm=${wasmWarmNormUs.toFixed(2)} us) vs TS=${tsWarmUs.toFixed(2)} us (${(tsWarmUs / Math.max(wasmWarmUs, 1e-9)).toFixed(2)}x), coldRebuild: WASM=${wasmColdUs.toFixed(2)} us (norm=${wasmColdNormUs.toFixed(2)} us) vs TS=${tsColdUs.toFixed(2)} us (${(tsColdUs / Math.max(wasmColdUs, 1e-9)).toFixed(2)}x)`,
      );
    } finally {
      setForceOceanAlbatrossTsFallback(false);
    }
  });
});
