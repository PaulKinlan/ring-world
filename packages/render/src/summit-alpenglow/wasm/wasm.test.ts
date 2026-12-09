import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createSummitAlpenglowScratch,
  isSummitAlpenglowInOneillWindow,
  packSummitAlpenglowInto,
  SUMMIT_ALPENGLOW_CELL_M,
  SUMMIT_ALPENGLOW_GRID_RADIUS,
  SUMMIT_ALPENGLOW_INSTANCE_FLOATS,
  SUMMIT_ALPENGLOW_LOW_MAX_SUMMITS,
  SUMMIT_ALPENGLOW_MAX_RANGE_M,
  SUMMIT_ALPENGLOW_MAX_SUMMITS,
  SUMMIT_ALPENGLOW_MIN_ELEV_M,
  SUMMIT_ALPENGLOW_UNIFORM_FLOATS,
  type SummitAlpenglowDebugOverride,
  type SummitAlpenglowPackResult,
  type SummitAlpenglowViewInput,
  type SummitHeightSampler,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { SUMMIT_ALPENGLOW_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createSummitAlpenglowWasmViews,
  decodeSummitAlpenglowKernelBytes,
  resetSummitAlpenglowWasmModuleCache,
  SA_F64_CAM_S,
  SA_F64_CAM_U,
  SA_F64_CELL_M,
  SA_F64_CIRC_M,
  SA_F64_MAX_RANGE2,
  SA_F64_MIN_ELEV_M,
  SA_F64_MIN_RANGE2,
  SA_F64_SNAP_STEP,
  SA_I32_CELLS_AROUND,
  SA_I32_MAX_SUMMITS,
  setForceSummitAlpenglowTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

function makeAlpineRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0xa19e1060n,
    generator: 'alpine-fjord-v1',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeOneillRing(bands: 3 | 6): RingSpec {
  return makeAlpineRing({
    ends: 'caps',
    bands,
    radiusM: 3260,
    circumferenceM: 20_480,
    widthM: 8000,
  });
}

const alpinePeaksSampler: SummitHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ls = floorMod(ws, 240) - 120;
  const lu = floorMod(uM + 120, 240) - 120;
  return 110 + 470 * Math.exp(-(ls * ls + lu * lu) / (2 * 65 * 65));
};

const flatValleySampler: SummitHeightSampler = () => 60;

function makeView(overrides: Partial<SummitAlpenglowViewInput> = {}): SummitAlpenglowViewInput {
  return {
    ts0: 20,
    s: 10.0,
    u: 0,
    h: 220,
    yaw: 0,
    pitch: 0.14,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): SummitAlpenglowPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    summitCount: 0,
    cacheHit: false,
    probes: 0,
    sunElevRad: 0,
    twilightWeight: 0,
  };
}

function expectZeroUlpBuffersEqual(a: Float32Array, b: Float32Array, count: number): void {
  const ua = new Uint32Array(a.buffer, a.byteOffset, count);
  const ub = new Uint32Array(b.buffer, b.byteOffset, count);
  for (let i = 0; i < count; i++) {
    expect(ua[i], `f32 bit mismatch at index ${i} (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

function expectExactPackResultParity(
  a: SummitAlpenglowPackResult,
  b: SummitAlpenglowPackResult,
): void {
  expect(a.skip).toBe(b.skip);
  expect(a.reason).toBe(b.reason);
  expect(a.summitCount).toBe(b.summitCount);
  expect(a.cacheHit).toBe(b.cacheHit);
  expect(a.probes).toBe(b.probes);
  expect(Object.is(a.sunElevRad, b.sunElevRad)).toBe(true);
  expect(Object.is(a.twilightWeight, b.twilightWeight)).toBe(true);
}

describe('summit-alpenglow WASM placement kernel', () => {
  it('stays <= 4,096 B with 0 imports, static 1-page memory, pure-JS base64 decode, and matching WAT build', () => {
    const bytes = decodeSummitAlpenglowKernelBytes();
    const committedWasm = new Uint8Array(
      readFileSync(join(wasmDir, 'summit-alpenglow-kernel.wasm')),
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
    expect(exports).toEqual(['evalSummitCell', 'mem', 'packSummitHalos', 'prepSummitCells']);

    const instance = new WebAssembly.Instance(mod, {});
    const mem = instance.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'summit-alpenglow-kernel.wat'), 'utf8');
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
      const roundtrip = decodeSummitAlpenglowKernelBytes(SUMMIT_ALPENGLOW_KERNEL_WASM_B64);
      expect(roundtrip).toEqual(committedWasm);
      expect(decodeSummitAlpenglowKernelBytes('').byteLength).toBe(0);
      expect(decodeSummitAlpenglowKernelBytes('A').byteLength).toBe(0);
      expect(decodeSummitAlpenglowKernelBytes('!!!!').byteLength).toBe(0);
      expect(decodeSummitAlpenglowKernelBytes('AB=C').byteLength).toBe(0);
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

  it('clamps invalid indices, counts, NaN probes, and zero circumferences safely without trapping', () => {
    const views = createSummitAlpenglowWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.prepSummitCells).not.toBeNull();
    expect(views.evalSummitCell).not.toBeNull();
    expect(views.packSummitHalos).not.toBeNull();

    // Non-positive cellsAround / cellM / circM must safely return 0.
    views.cfgI32[SA_I32_CELLS_AROUND] = 0;
    views.cfgI32[SA_I32_MAX_SUMMITS] = 999;
    views.cfgF64[SA_F64_CELL_M] = 0;
    views.cfgF64[SA_F64_CIRC_M] = Number.NaN;
    expect(views.prepSummitCells?.()).toBe(0);

    // Out-of-bounds candidate indices, NaN heights, and clamped counts in evalSummitCell.
    views.cfgF64[SA_F64_CIRC_M] = 56_000;
    views.cfgF64[SA_F64_CAM_S] = 0;
    views.cfgF64[SA_F64_CAM_U] = 0;
    views.cfgF64[SA_F64_MIN_RANGE2] = 0;
    views.cfgF64[SA_F64_MAX_RANGE2] = 1e9;
    views.cfgF64[SA_F64_SNAP_STEP] = 45;
    views.cfgF64[SA_F64_MIN_ELEV_M] = SUMMIT_ALPENGLOW_MIN_ELEV_M;
    views.cfgI32[SA_I32_MAX_SUMMITS] = 999;
    expect(views.evalSummitCell?.(-1, 500, 400, 400, 400, 400, 3)).toBe(3);
    expect(views.evalSummitCell?.(999, 500, 400, 400, 400, 400, -4)).toBe(0);
    expect(
      views.evalSummitCell?.(
        0,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        0,
        0,
        99,
      ),
    ).toBe(SUMMIT_ALPENGLOW_MAX_SUMMITS);

    views.cfgI32[SA_I32_MAX_SUMMITS] = -2;
    expect(views.evalSummitCell?.(0, 500, 400, 400, 400, 400, 1)).toBe(0);

    // Out-of-bounds summitCount or NaN coordinates in packSummitHalos.
    expect(views.packSummitHalos?.(0, 0, 0, 56_000, SUMMIT_ALPENGLOW_MAX_RANGE_M)).toBe(0);
    expect(views.packSummitHalos?.(-5, 0, 0, 56_000, SUMMIT_ALPENGLOW_MAX_RANGE_M)).toBe(0);
    expect(views.packSummitHalos?.(999, Number.NaN, 0, 56_000, SUMMIT_ALPENGLOW_MAX_RANGE_M)).toBe(
      0,
    );
    expect(views.packSummitHalos?.(999, 0, 0, 0, SUMMIT_ALPENGLOW_MAX_RANGE_M)).toBe(0);
    expect(views.packSummitHalos?.(999, 0, 0, 56_000, -10)).toBe(SUMMIT_ALPENGLOW_MAX_SUMMITS);
    for (let i = 0; i < SUMMIT_ALPENGLOW_MAX_SUMMITS * SUMMIT_ALPENGLOW_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(views.instances[i])).toBe(true);
    }
  });

  it('matches TS fallback with 0-ULP precision across open, low/high quality, seam wrap, synthetic terrain, and O’Neill Option B bands (3 & 6)', () => {
    const alpineRing = makeAlpineRing();
    const oneill6 = makeOneillRing(6);
    const oneill3 = makeOneillRing(3);
    const twilightOverride: SummitAlpenglowDebugOverride = {
      sunDir: [0.998, 0.04, 0.025],
      strengthBoost: 1.2,
    };

    const scenarios: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      view: SummitAlpenglowViewInput;
      quality: 'low' | 'high';
      timeS: number;
      reducedMotion: boolean;
      sampler?: SummitHeightSampler;
      override?: SummitAlpenglowDebugOverride | null;
    }> = [
      {
        name: 'open-high-twilight',
        ring: alpineRing,
        view: makeView({ ts0: 20, s: 10, u: 0 }),
        quality: 'high',
        timeS: 8.5,
        reducedMotion: false,
        sampler: alpinePeaksSampler,
        override: twilightOverride,
      },
      {
        name: 'open-low-24-eviction',
        ring: alpineRing,
        view: makeView({ ts0: 20, s: 10, u: 0 }),
        quality: 'low',
        timeS: 14.2,
        reducedMotion: false,
        sampler: alpinePeaksSampler,
        override: twilightOverride,
      },
      {
        name: 'seam-wrap-negative-ts0',
        ring: alpineRing,
        view: makeView({ ts0: -2, s: -TILE_BASE_M * 0.25, u: 120 }),
        quality: 'high',
        timeS: 4.0,
        reducedMotion: true,
        sampler: alpinePeaksSampler,
        override: { sunDir: [0.996, -0.05, -0.02] },
      },
      {
        name: 'synthetic-height-terrain',
        ring: alpineRing,
        view: makeView({ ts0: 4, s: 150, u: 0 }),
        quality: 'high',
        timeS: 11.0,
        reducedMotion: false,
        override: twilightOverride,
      },
      {
        name: 'oneill-even-6-bands',
        ring: oneill6,
        view: makeView({ ts0: 0, s: 1024, u: -180 }),
        quality: 'high',
        timeS: 8.0,
        reducedMotion: false,
        sampler: alpinePeaksSampler,
        override: twilightOverride,
      },
      {
        name: 'oneill-odd-3-bands',
        ring: oneill3,
        view: makeView({ ts0: 0, s: 4096, u: 180 }),
        quality: 'high',
        timeS: 8.0,
        reducedMotion: false,
        sampler: alpinePeaksSampler,
        override: twilightOverride,
      },
      {
        name: 'flat-lowland-no-summits',
        ring: alpineRing,
        view: makeView(),
        quality: 'high',
        timeS: 8.0,
        reducedMotion: false,
        sampler: flatValleySampler,
        override: twilightOverride,
      },
      {
        name: 'midday-skip',
        ring: alpineRing,
        view: makeView(),
        quality: 'high',
        timeS: 8.0,
        reducedMotion: false,
        sampler: alpinePeaksSampler,
        override: { sunDir: [0.6, 0.2, 0.77] },
      },
      {
        name: 'deep-night-skip',
        ring: alpineRing,
        view: makeView(),
        quality: 'high',
        timeS: 8.0,
        reducedMotion: false,
        sampler: alpinePeaksSampler,
        override: { sunDir: [0.8, 0.0, -0.6] },
      },
    ];

    try {
      for (const sc of scenarios) {
        setForceSummitAlpenglowTsFallback(false);
        const wasmScratch = createSummitAlpenglowScratch();
        expect(wasmScratch.wasmViews.hasWasm).toBe(true);
        const wasmOut = makePackOut();
        packSummitAlpenglowInto(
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
          sc.override ?? null,
          wasmOut,
        );

        setForceSummitAlpenglowTsFallback(true);
        const tsScratch = createSummitAlpenglowScratch();
        const tsOut = makePackOut();
        packSummitAlpenglowInto(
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
          sc.override ?? null,
          tsOut,
        );

        expectExactPackResultParity(wasmOut, tsOut);
        if (!wasmOut.skip) {
          expect(wasmOut.summitCount).toBeGreaterThan(0);
          const cap =
            sc.quality === 'low' ? SUMMIT_ALPENGLOW_LOW_MAX_SUMMITS : SUMMIT_ALPENGLOW_MAX_SUMMITS;
          expect(wasmOut.summitCount).toBeLessThanOrEqual(cap);
          expectZeroUlpBuffersEqual(
            wasmScratch.uniforms,
            tsScratch.uniforms,
            SUMMIT_ALPENGLOW_UNIFORM_FLOATS,
          );
          expectZeroUlpBuffersEqual(
            wasmScratch.instances,
            tsScratch.instances,
            wasmOut.summitCount * SUMMIT_ALPENGLOW_INSTANCE_FLOATS,
          );

          for (let i = 0; i < wasmOut.summitCount; i++) {
            const ws = wasmScratch.summits[i];
            const ts = tsScratch.summits[i];
            expect(ws).toBeDefined();
            expect(ts).toBeDefined();
            if (!ws || !ts) continue;
            expect(Object.is(ws.worldS, ts.worldS)).toBe(true);
            expect(Object.is(ws.worldU, ts.worldU)).toBe(true);
            expect(Object.is(ws.summitH, ts.summitH)).toBe(true);
            expect(Object.is(ws.halfWidthM, ts.halfWidthM)).toBe(true);
            expect(Object.is(ws.halfHeightM, ts.halfHeightM)).toBe(true);
            expect(ws.summitH).toBeGreaterThanOrEqual(SUMMIT_ALPENGLOW_MIN_ELEV_M);
            if (sc.ring.ends === 'caps') {
              expect(isSummitAlpenglowInOneillWindow(sc.ring, ws.worldS, ws.halfWidthM)).toBe(
                false,
              );
            }
          }
        }
      }
    } finally {
      setForceSummitAlpenglowTsFallback(false);
    }
  });

  it('keeps interleaved dual scratches and mid-stream TS fallback toggles bit-exact', () => {
    const ringA = makeAlpineRing({ seed: 0xbb33cc44n });
    const ringB = makeOneillRing(3);
    const viewA = makeView({ ts0: 15, s: 25, u: -80 });
    const viewB = makeView({ ts0: 0, s: 3200, u: 60 });
    const ov: SummitAlpenglowDebugOverride = { sunDir: [0.998, 0.04, 0.02] };

    const scratchWasmA = createSummitAlpenglowScratch();
    const scratchWasmB = createSummitAlpenglowScratch();
    const scratchTsA = createSummitAlpenglowScratch();
    const scratchTsB = createSummitAlpenglowScratch();
    const outWasm = makePackOut();
    const outTs = makePackOut();

    try {
      for (let step = 0; step < 6; step++) {
        const useA = (step & 1) === 0;
        const ring = useA ? ringA : ringB;
        const baseView = useA ? viewA : viewB;
        const view: SummitAlpenglowViewInput = {
          ...baseView,
          s: baseView.s + step * (SUMMIT_ALPENGLOW_CELL_M * 0.65),
        };
        const timeS = 8 + step * 1.1;

        setForceSummitAlpenglowTsFallback(step % 3 === 1);
        packSummitAlpenglowInto(
          useA ? scratchWasmA : scratchWasmB,
          ring,
          view,
          timeS,
          1920,
          1080,
          true,
          false,
          'high',
          alpinePeaksSampler,
          ov,
          outWasm,
        );

        setForceSummitAlpenglowTsFallback(true);
        packSummitAlpenglowInto(
          useA ? scratchTsA : scratchTsB,
          ring,
          view,
          timeS,
          1920,
          1080,
          true,
          false,
          'high',
          alpinePeaksSampler,
          ov,
          outTs,
        );

        expectExactPackResultParity(outWasm, outTs);
        expectZeroUlpBuffersEqual(
          (useA ? scratchWasmA : scratchWasmB).uniforms,
          (useA ? scratchTsA : scratchTsB).uniforms,
          SUMMIT_ALPENGLOW_UNIFORM_FLOATS,
        );
        expectZeroUlpBuffersEqual(
          (useA ? scratchWasmA : scratchWasmB).instances,
          (useA ? scratchTsA : scratchTsB).instances,
          outWasm.summitCount * SUMMIT_ALPENGLOW_INSTANCE_FLOATS,
        );
      }
    } finally {
      setForceSummitAlpenglowTsFallback(false);
    }
  });

  it('degrades cleanly to pure-TS ArrayBuffer backing when WebAssembly is missing or throws', () => {
    const ring = makeAlpineRing();
    const view = makeView();
    const ov: SummitAlpenglowDebugOverride = { sunDir: [0.998, 0.04, 0.02] };

    setForceSummitAlpenglowTsFallback(false);
    const refScratch = createSummitAlpenglowScratch();
    const refOut = makePackOut();
    packSummitAlpenglowInto(
      refScratch,
      ring,
      view,
      8.0,
      1280,
      720,
      true,
      false,
      'high',
      alpinePeaksSampler,
      ov,
      refOut,
    );
    expect(refOut.skip).toBe(false);
    expect(refOut.summitCount).toBeGreaterThan(0);

    try {
      resetSummitAlpenglowWasmModuleCache();
      vi.stubGlobal('WebAssembly', undefined);
      const noWasmScratch = createSummitAlpenglowScratch();
      expect(noWasmScratch.wasmViews.hasWasm).toBe(false);
      expect(noWasmScratch.uniforms.buffer).toBeInstanceOf(ArrayBuffer);
      const noWasmOut = makePackOut();
      packSummitAlpenglowInto(
        noWasmScratch,
        ring,
        view,
        8.0,
        1280,
        720,
        true,
        false,
        'high',
        alpinePeaksSampler,
        ov,
        noWasmOut,
      );
      expectExactPackResultParity(noWasmOut, refOut);
      expectZeroUlpBuffersEqual(
        noWasmScratch.uniforms,
        refScratch.uniforms,
        SUMMIT_ALPENGLOW_UNIFORM_FLOATS,
      );
      expectZeroUlpBuffersEqual(
        noWasmScratch.instances,
        refScratch.instances,
        refOut.summitCount * SUMMIT_ALPENGLOW_INSTANCE_FLOATS,
      );

      vi.unstubAllGlobals();
      resetSummitAlpenglowWasmModuleCache();
      vi.stubGlobal('WebAssembly', {
        ...globalThis.WebAssembly,
        Module: function ThrowingModule() {
          throw new Error('CSP blocked wasm-eval');
        },
      });
      const throwScratch = createSummitAlpenglowScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const throwOut = makePackOut();
      packSummitAlpenglowInto(
        throwScratch,
        ring,
        view,
        8.0,
        1280,
        720,
        true,
        false,
        'high',
        alpinePeaksSampler,
        ov,
        throwOut,
      );
      expectExactPackResultParity(throwOut, refOut);
      expectZeroUlpBuffersEqual(
        throwScratch.uniforms,
        refScratch.uniforms,
        SUMMIT_ALPENGLOW_UNIFORM_FLOATS,
      );
      expectZeroUlpBuffersEqual(
        throwScratch.instances,
        refScratch.instances,
        refOut.summitCount * SUMMIT_ALPENGLOW_INSTANCE_FLOATS,
      );
    } finally {
      vi.unstubAllGlobals();
      resetSummitAlpenglowWasmModuleCache();
    }
  });

  it('meets Rule-9 WASM frame-packing and summit-grid rebuild budgets', async () => {
    const ring = makeAlpineRing();
    const view = makeView({ ts0: 20, s: 100, u: 0 });
    const ov: SummitAlpenglowDebugOverride = { sunDir: [0.998, 0.04, 0.02] };

    const wasmScratch = createSummitAlpenglowScratch();
    const tsScratch = createSummitAlpenglowScratch();
    const out = makePackOut();

    try {
      setForceSummitAlpenglowTsFallback(false);
      packSummitAlpenglowInto(
        wasmScratch,
        ring,
        view,
        8.0,
        1920,
        1080,
        true,
        false,
        'high',
        alpinePeaksSampler,
        ov,
        out,
      );
      setForceSummitAlpenglowTsFallback(true);
      packSummitAlpenglowInto(
        tsScratch,
        ring,
        view,
        8.0,
        1920,
        1080,
        true,
        false,
        'high',
        alpinePeaksSampler,
        ov,
        out,
      );

      const warmBatch = 200;
      let frame = 0;
      const warmBudgetMs = 0.05; // Real budget: 0.05 ms/frame; Rule-9 CI budget: 10x = 0.50 ms.
      setForceSummitAlpenglowTsFallback(false);
      const wasmWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const v = { ...view, s: view.s + ((frame++ & 7) - 3) * 8 };
            packSummitAlpenglowInto(
              wasmScratch,
              ring,
              v,
              8.0 + frame * 0.016,
              1920,
              1080,
              true,
              false,
              'high',
              alpinePeaksSampler,
              ov,
              out,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      setForceSummitAlpenglowTsFallback(true);
      const tsWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const v = { ...view, s: view.s + ((frame++ & 7) - 3) * 8 };
            packSummitAlpenglowInto(
              tsScratch,
              ring,
              v,
              8.0 + frame * 0.016,
              1920,
              1080,
              true,
              false,
              'high',
              alpinePeaksSampler,
              ov,
              out,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(tsWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      const coldBatch = 50;
      let coldStep = 0;
      const stride = SUMMIT_ALPENGLOW_CELL_M * (SUMMIT_ALPENGLOW_GRID_RADIUS + 1);
      const coldBudgetMs = 0.5; // Real budget: 0.50 ms/rebuild; Rule-9 CI budget: 10x = 5.0 ms.
      setForceSummitAlpenglowTsFallback(false);
      const wasmCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            const v = { ...view, s: view.s + coldStep++ * stride };
            packSummitAlpenglowInto(
              wasmScratch,
              ring,
              v,
              8.0 + coldStep * 0.1,
              1920,
              1080,
              true,
              false,
              'high',
              alpinePeaksSampler,
              ov,
              out,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmCold.normalisedMs / coldBatch).toBeLessThan(coldBudgetMs * 10);

      setForceSummitAlpenglowTsFallback(true);
      const tsCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            const v = { ...view, s: view.s + coldStep++ * stride };
            packSummitAlpenglowInto(
              tsScratch,
              ring,
              v,
              8.0 + coldStep * 0.1,
              1920,
              1080,
              true,
              false,
              'high',
              alpinePeaksSampler,
              ov,
              out,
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
        `[summit-alpenglow-wasm] warmPack: WASM=${wasmWarmUs.toFixed(2)} us (norm=${wasmWarmNormUs.toFixed(2)} us) vs TS=${tsWarmUs.toFixed(2)} us (${(tsWarmUs / Math.max(wasmWarmUs, 1e-9)).toFixed(2)}x), coldRebuild: WASM=${wasmColdUs.toFixed(2)} us (norm=${wasmColdNormUs.toFixed(2)} us) vs TS=${tsColdUs.toFixed(2)} us (${(tsColdUs / Math.max(wasmColdUs, 1e-9)).toFixed(2)}x)`,
      );
    } finally {
      setForceSummitAlpenglowTsFallback(false);
    }
  });
});
