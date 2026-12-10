import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  CALDERA_GLOW_CELL_M,
  CALDERA_GLOW_GRID_RADIUS,
  CALDERA_GLOW_INSTANCE_FLOATS,
  CALDERA_GLOW_MAX_VENTS_HIGH,
  CALDERA_GLOW_MAX_VENTS_LOW,
  CALDERA_GLOW_UNIFORM_FLOATS,
  type CalderaGlowDebugOverride,
  type CalderaGlowHeightSampler,
  type CalderaGlowViewInput,
  createCalderaGlowScratch,
  isCalderaGlowInOneillWindow,
  packCalderaGlowInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { CALDERA_GLOW_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CG_F64_CELL_M,
  CG_F64_CIRC,
  CG_F64_HALF_W,
  CG_I32_CAP,
  CG_I32_OFFSET_COUNT,
  CG_I32_TOTAL_CELLS_S,
  createCalderaGlowWasmViews,
  decodeCalderaGlowKernelBytes,
  resetCalderaGlowWasmModuleCache,
  setForceCalderaGlowTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

const volcanicCalderaSampler: CalderaGlowHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * TILE_BASE_M + sOffsetM;
  const craterBowl = 48 + 26 * Math.sin(worldS * 0.035) * Math.cos(uM * 0.035);
  const fissureTrough = 12 * Math.cos((worldS - uM) * 0.08);
  return craterBowl + fissureTrough;
};

const flatOceanSampler: CalderaGlowHeightSampler = () => -20;

function makeRing(generator: string, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x3b719e42a1d850f3n,
    ...overrides,
    generator,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: 3 | 6, generator = 'volcanic-caldera-v1'): RingSpec {
  return makeRing(generator, {
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
  });
}

function makeView(overrides: Partial<CalderaGlowViewInput> = {}): CalderaGlowViewInput {
  return {
    ts0: 0,
    s: 1_200,
    u: 0,
    h: 95,
    yaw: 0,
    pitch: -0.1,
    fovRad: 1.2,
    ...overrides,
  };
}

function expectZeroUlpBuffersEqual(a: Float32Array, b: Float32Array, count: number): void {
  const ua = new Uint32Array(a.buffer, a.byteOffset, count);
  const ub = new Uint32Array(b.buffer, b.byteOffset, count);
  for (let i = 0; i < count; i++) {
    expect(ua[i], `f32 bit mismatch at float index ${i} (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

describe('caldera-glow WASM placement kernel', () => {
  it('stays <= 4,096 B with 0 imports, static 1-page memory, pure-JS base64 decode, and matching WAT build', () => {
    const bytes = decodeCalderaGlowKernelBytes();
    const committedWasm = new Uint8Array(readFileSync(join(wasmDir, 'caldera-glow-kernel.wasm')));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes).toEqual(committedWasm);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exports = WebAssembly.Module.exports(mod)
      .map((entry) => entry.name)
      .sort();
    expect(exports).toEqual(['evalCalderaCell', 'mem', 'packCalderaVents', 'prepCalderaCells']);

    const instance = new WebAssembly.Instance(mod, {});
    const mem = instance.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'caldera-glow-kernel.wat'), 'utf8');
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
      const roundtrip = decodeCalderaGlowKernelBytes(CALDERA_GLOW_KERNEL_WASM_B64);
      expect(roundtrip).toEqual(committedWasm);
      expect(decodeCalderaGlowKernelBytes('').byteLength).toBe(0);
      expect(decodeCalderaGlowKernelBytes('A').byteLength).toBe(0);
      expect(decodeCalderaGlowKernelBytes('!!!!').byteLength).toBe(0);
      expect(decodeCalderaGlowKernelBytes('AB=C').byteLength).toBe(0);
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
    const views = createCalderaGlowWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.prepCalderaCells).not.toBeNull();
    expect(views.evalCalderaCell).not.toBeNull();
    expect(views.packCalderaVents).not.toBeNull();

    views.cfgI32[CG_I32_TOTAL_CELLS_S] = 0;
    views.cfgI32[CG_I32_OFFSET_COUNT] = 999;
    views.cfgF64[CG_F64_CELL_M] = 0;
    views.cfgF64[CG_F64_CIRC] = Number.NaN;
    views.cfgF64[CG_F64_HALF_W] = Number.POSITIVE_INFINITY;
    expect(views.prepCalderaCells?.()).toBe(0);

    views.cfgI32[CG_I32_CAP] = 999;
    expect(views.evalCalderaCell?.(-1, 20, 30, 10, 25, 15, 3)).toBe(3);
    expect(views.evalCalderaCell?.(999, 20, 30, 10, 25, 15, -4)).toBe(0);
    expect(views.evalCalderaCell?.(0, Number.NaN, 30, 10, 25, 15, 2)).toBe(2);
    expect(views.evalCalderaCell?.(0, 20, Number.POSITIVE_INFINITY, 10, 25, 15, 2)).toBe(2);
    expect(views.evalCalderaCell?.(0, 20, 30, 10, 25, 15, 999)).toBe(CALDERA_GLOW_MAX_VENTS_HIGH);

    views.cfgI32[CG_I32_CAP] = -2;
    expect(views.evalCalderaCell?.(0, 20, 30, 10, 25, 15, 1)).toBe(0);

    expect(views.packCalderaVents?.(0, 0, 0, 20_480)).toBe(0);
    expect(views.packCalderaVents?.(-5, 0, 0, 20_480)).toBe(0);
    expect(views.packCalderaVents?.(999, Number.NaN, 0, 20_480)).toBe(0);
    expect(views.packCalderaVents?.(999, 0, 0, 0)).toBe(0);
    expect(views.packCalderaVents?.(999, 0, 0, 20_480)).toBe(CALDERA_GLOW_MAX_VENTS_HIGH);
    for (let i = 0; i < CALDERA_GLOW_MAX_VENTS_HIGH * CALDERA_GLOW_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(views.instances[i])).toBe(true);
    }
  });

  it('matches TS fallback with 0-ULP precision across volcanic/fissure generators, low/high caps, seam wrap, and O’Neill Option B bands (3 & 6)', () => {
    const volcanicRing = makeRing('volcanic-caldera-v1');
    const basaltRing = makeRing('basalt-columns-v1', { seed: 0x44aa771122993355n });
    const canyonRing = makeRing('canyon-rift-v1', { seed: 0x88cc224466aaee01n });
    const oneill6 = makeOneillRing(6);
    const oneill3 = makeOneillRing(3);

    const nightOv: CalderaGlowDebugOverride = { sunElevRad: -0.18, glowGain: 0.92 };

    const scenarios: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      view: CalderaGlowViewInput;
      qualityHigh: boolean;
      timeS: number;
      reducedMotion: boolean;
      sampler: CalderaGlowHeightSampler | null;
      override: CalderaGlowDebugOverride | null;
    }> = [
      {
        name: 'volcanic-high-night',
        ring: volcanicRing,
        view: makeView({ ts0: 0, s: 1_200, u: 0 }),
        qualityHigh: true,
        timeS: 14.5,
        reducedMotion: false,
        sampler: volcanicCalderaSampler,
        override: nightOv,
      },
      {
        name: 'volcanic-low-32-cap',
        ring: volcanicRing,
        view: makeView({ ts0: 0, s: 1_200, u: 0 }),
        qualityHigh: false,
        timeS: 14.5,
        reducedMotion: true,
        sampler: volcanicCalderaSampler,
        override: nightOv,
      },
      {
        name: 'basalt-fissure-selective',
        ring: basaltRing,
        view: makeView({ ts0: 3, s: 800, u: -150 }),
        qualityHigh: true,
        timeS: 21.0,
        reducedMotion: false,
        sampler: volcanicCalderaSampler,
        override: nightOv,
      },
      {
        name: 'canyon-seam-wrap-negative',
        ring: canyonRing,
        view: makeView({ ts0: -1, s: -250, u: 120 }),
        qualityHigh: true,
        timeS: 5.25,
        reducedMotion: false,
        sampler: volcanicCalderaSampler,
        override: { sunElevRad: 0.05 },
      },
      {
        name: 'synthetic-default-terrain',
        ring: volcanicRing,
        view: makeView({ ts0: 2, s: 320, u: 0 }),
        qualityHigh: true,
        timeS: 9.0,
        reducedMotion: false,
        sampler: null,
        override: nightOv,
      },
      {
        name: 'oneill-even-6-bands',
        ring: oneill6,
        view: makeView({ ts0: 0, s: oneill6.circumferenceM / 12, u: 0 }),
        qualityHigh: true,
        timeS: 8.0,
        reducedMotion: false,
        sampler: volcanicCalderaSampler,
        override: nightOv,
      },
      {
        name: 'oneill-odd-3-bands',
        ring: oneill3,
        view: makeView({ ts0: 0, s: oneill3.circumferenceM / 6, u: 0 }),
        qualityHigh: true,
        timeS: 8.0,
        reducedMotion: false,
        sampler: volcanicCalderaSampler,
        override: nightOv,
      },
      {
        name: 'flat-ocean-no-vents',
        ring: volcanicRing,
        view: makeView(),
        qualityHigh: true,
        timeS: 8.0,
        reducedMotion: false,
        sampler: flatOceanSampler,
        override: nightOv,
      },
    ];

    try {
      for (const sc of scenarios) {
        setForceCalderaGlowTsFallback(false);
        const wasmScratch = createCalderaGlowScratch();
        expect(wasmScratch.wasmViews.hasWasm).toBe(true);
        const wasmRes = packCalderaGlowInto(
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
          wasmScratch,
        );

        setForceCalderaGlowTsFallback(true);
        const tsScratch = createCalderaGlowScratch();
        const tsRes = packCalderaGlowInto(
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
          tsScratch,
        );

        expect(wasmRes.active).toBe(tsRes.active);
        expect(wasmRes.reason).toBe(tsRes.reason);
        expect(wasmRes.biomeMode).toBe(tsRes.biomeMode);
        expect(wasmRes.ventCount).toBe(tsRes.ventCount);
        expect(wasmRes.probes).toBe(tsRes.probes);
        expect(wasmRes.cacheHit).toBe(tsRes.cacheHit);
        expect(Object.is(wasmRes.glowGain, tsRes.glowGain)).toBe(true);
        expect(Object.is(wasmRes.sunElevRad, tsRes.sunElevRad)).toBe(true);

        if (wasmRes.active) {
          expect(wasmRes.ventCount).toBeGreaterThan(0);
          const cap = sc.qualityHigh ? CALDERA_GLOW_MAX_VENTS_HIGH : CALDERA_GLOW_MAX_VENTS_LOW;
          expect(wasmRes.ventCount).toBeLessThanOrEqual(cap);
          expectZeroUlpBuffersEqual(
            wasmScratch.uniforms,
            tsScratch.uniforms,
            CALDERA_GLOW_UNIFORM_FLOATS,
          );
          expectZeroUlpBuffersEqual(
            wasmScratch.instances,
            tsScratch.instances,
            wasmRes.ventCount * CALDERA_GLOW_INSTANCE_FLOATS,
          );

          for (let i = 0; i < wasmRes.ventCount; i++) {
            const wv = wasmScratch.vents[i];
            const tv = tsScratch.vents[i];
            expect(wv).toBeDefined();
            expect(tv).toBeDefined();
            if (!wv || !tv) continue;
            expect(Object.is(wv.worldS, tv.worldS)).toBe(true);
            expect(Object.is(wv.worldU, tv.worldU)).toBe(true);
            expect(Object.is(wv.baseH, tv.baseH)).toBe(true);
            expect(Object.is(wv.halfWidthM, tv.halfWidthM)).toBe(true);
            expect(Object.is(wv.heightM, tv.heightM)).toBe(true);
            expect(Object.is(wv.heatCore, tv.heatCore)).toBe(true);
            expect(Object.is(wv.phase, tv.phase)).toBe(true);
            expect(Object.is(wv.pulseHz, tv.pulseHz)).toBe(true);
            if (sc.ring.ends === 'caps') {
              expect(isCalderaGlowInOneillWindow(sc.ring, wv.worldS, wv.halfWidthM)).toBe(false);
            }
          }
        }
      }
    } finally {
      setForceCalderaGlowTsFallback(false);
    }
  });

  it('keeps interleaved dual scratches and mid-stream TS fallback toggles bit-exact', () => {
    const ringA = makeRing('volcanic-caldera-v1');
    const ringB = makeOneillRing(3);
    const ov: CalderaGlowDebugOverride = { sunElevRad: -0.15 };

    const scratchWasmA = createCalderaGlowScratch();
    const scratchWasmB = createCalderaGlowScratch();
    const scratchTsA = createCalderaGlowScratch();
    const scratchTsB = createCalderaGlowScratch();

    try {
      for (let step = 0; step < 6; step++) {
        const useA = (step & 1) === 0;
        const ring = useA ? ringA : ringB;
        const s = (useA ? 1200 : ringB.circumferenceM / 12) + step * (CALDERA_GLOW_CELL_M * 0.6);
        const view = makeView({ s, yaw: step * 0.2 });
        const timeS = 10 + step * 1.3;

        setForceCalderaGlowTsFallback(step % 3 === 1);
        const wRes = packCalderaGlowInto(
          ring,
          view,
          timeS,
          1920,
          1080,
          true,
          false,
          true,
          volcanicCalderaSampler,
          ov,
          useA ? scratchWasmA : scratchWasmB,
        );

        setForceCalderaGlowTsFallback(true);
        const tRes = packCalderaGlowInto(
          ring,
          view,
          timeS,
          1920,
          1080,
          true,
          false,
          true,
          volcanicCalderaSampler,
          ov,
          useA ? scratchTsA : scratchTsB,
        );

        expect(wRes.ventCount).toBe(tRes.ventCount);
        expect(wRes.cacheHit).toBe(tRes.cacheHit);
        expectZeroUlpBuffersEqual(
          (useA ? scratchWasmA : scratchWasmB).uniforms,
          (useA ? scratchTsA : scratchTsB).uniforms,
          CALDERA_GLOW_UNIFORM_FLOATS,
        );
        expectZeroUlpBuffersEqual(
          (useA ? scratchWasmA : scratchWasmB).instances,
          (useA ? scratchTsA : scratchTsB).instances,
          wRes.ventCount * CALDERA_GLOW_INSTANCE_FLOATS,
        );
      }
    } finally {
      setForceCalderaGlowTsFallback(false);
    }
  });

  it('degrades cleanly to pure-TS ArrayBuffer backing when WebAssembly is missing or throws', () => {
    const ring = makeRing('volcanic-caldera-v1');
    const view = makeView();
    const ov: CalderaGlowDebugOverride = { sunElevRad: -0.2 };

    setForceCalderaGlowTsFallback(false);
    const refScratch = createCalderaGlowScratch();
    const refRes = packCalderaGlowInto(
      ring,
      view,
      12.0,
      1280,
      720,
      true,
      false,
      true,
      volcanicCalderaSampler,
      ov,
      refScratch,
    );
    expect(refRes.active).toBe(true);
    expect(refRes.ventCount).toBeGreaterThan(0);

    try {
      resetCalderaGlowWasmModuleCache();
      vi.stubGlobal('WebAssembly', undefined);
      const noWasmScratch = createCalderaGlowScratch();
      expect(noWasmScratch.wasmViews.hasWasm).toBe(false);
      expect(noWasmScratch.uniforms.buffer).toBeInstanceOf(ArrayBuffer);
      const noWasmRes = packCalderaGlowInto(
        ring,
        view,
        12.0,
        1280,
        720,
        true,
        false,
        true,
        volcanicCalderaSampler,
        ov,
        noWasmScratch,
      );
      expect(noWasmRes.ventCount).toBe(refRes.ventCount);
      expectZeroUlpBuffersEqual(
        noWasmScratch.uniforms,
        refScratch.uniforms,
        CALDERA_GLOW_UNIFORM_FLOATS,
      );
      expectZeroUlpBuffersEqual(
        noWasmScratch.instances,
        refScratch.instances,
        refRes.ventCount * CALDERA_GLOW_INSTANCE_FLOATS,
      );

      vi.unstubAllGlobals();
      resetCalderaGlowWasmModuleCache();
      vi.stubGlobal('WebAssembly', {
        ...globalThis.WebAssembly,
        Module: function ThrowingModule() {
          throw new Error('CSP blocked wasm-eval');
        },
      });
      const throwScratch = createCalderaGlowScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const throwRes = packCalderaGlowInto(
        ring,
        view,
        12.0,
        1280,
        720,
        true,
        false,
        true,
        volcanicCalderaSampler,
        ov,
        throwScratch,
      );
      expect(throwRes.ventCount).toBe(refRes.ventCount);
      expectZeroUlpBuffersEqual(
        throwScratch.uniforms,
        refScratch.uniforms,
        CALDERA_GLOW_UNIFORM_FLOATS,
      );
      expectZeroUlpBuffersEqual(
        throwScratch.instances,
        refScratch.instances,
        refRes.ventCount * CALDERA_GLOW_INSTANCE_FLOATS,
      );
    } finally {
      vi.unstubAllGlobals();
      resetCalderaGlowWasmModuleCache();
    }
  });

  it('meets Rule-9 WASM frame-packing and caldera-grid rebuild budgets', async () => {
    const ring = makeRing('volcanic-caldera-v1');
    const view = makeView();
    const ov: CalderaGlowDebugOverride = { sunElevRad: -0.2 };

    const wasmScratch = createCalderaGlowScratch();
    const tsScratch = createCalderaGlowScratch();

    try {
      setForceCalderaGlowTsFallback(false);
      packCalderaGlowInto(
        ring,
        view,
        10.0,
        1920,
        1080,
        true,
        false,
        true,
        volcanicCalderaSampler,
        ov,
        wasmScratch,
      );
      setForceCalderaGlowTsFallback(true);
      packCalderaGlowInto(
        ring,
        view,
        10.0,
        1920,
        1080,
        true,
        false,
        true,
        volcanicCalderaSampler,
        ov,
        tsScratch,
      );

      const warmBatch = 200;
      let frame = 0;
      const warmBudgetMs = 0.05; // Real budget: 0.05 ms/frame; Rule-9 CI budget: 10x = 0.50 ms.
      setForceCalderaGlowTsFallback(false);
      const wasmWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const v = { ...view, s: view.s + ((frame++ & 7) - 3) * 4 };
            packCalderaGlowInto(
              ring,
              v,
              10.0 + frame * 0.016,
              1920,
              1080,
              true,
              false,
              true,
              volcanicCalderaSampler,
              ov,
              wasmScratch,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      setForceCalderaGlowTsFallback(true);
      const tsWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const v = { ...view, s: view.s + ((frame++ & 7) - 3) * 4 };
            packCalderaGlowInto(
              ring,
              v,
              10.0 + frame * 0.016,
              1920,
              1080,
              true,
              false,
              true,
              volcanicCalderaSampler,
              ov,
              tsScratch,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(tsWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      const coldBatch = 50;
      let coldStep = 0;
      const stride = CALDERA_GLOW_CELL_M * (CALDERA_GLOW_GRID_RADIUS + 1);
      const coldBudgetMs = 0.25; // Real budget: 0.25 ms/rebuild; Rule-9 CI budget: 10x = 2.5 ms.
      setForceCalderaGlowTsFallback(false);
      const wasmCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            const v = { ...view, s: view.s + coldStep++ * stride };
            packCalderaGlowInto(
              ring,
              v,
              10.0 + coldStep * 0.1,
              1920,
              1080,
              true,
              false,
              true,
              volcanicCalderaSampler,
              ov,
              wasmScratch,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmCold.normalisedMs / coldBatch).toBeLessThan(coldBudgetMs * 10);

      setForceCalderaGlowTsFallback(true);
      const tsCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            const v = { ...view, s: view.s + coldStep++ * stride };
            packCalderaGlowInto(
              ring,
              v,
              10.0 + coldStep * 0.1,
              1920,
              1080,
              true,
              false,
              true,
              volcanicCalderaSampler,
              ov,
              tsScratch,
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
        `[caldera-glow-wasm] warmPack: WASM=${wasmWarmUs.toFixed(2)} us (norm=${wasmWarmNormUs.toFixed(2)} us) vs TS=${tsWarmUs.toFixed(2)} us (${(tsWarmUs / Math.max(wasmWarmUs, 1e-9)).toFixed(2)}x), coldRebuild: WASM=${wasmColdUs.toFixed(2)} us (norm=${wasmColdNormUs.toFixed(2)} us) vs TS=${tsColdUs.toFixed(2)} us (${(tsColdUs / Math.max(wasmColdUs, 1e-9)).toFixed(2)}x)`,
      );
    } finally {
      setForceCalderaGlowTsFallback(false);
    }
  });
});
