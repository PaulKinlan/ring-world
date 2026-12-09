import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  CLOUD_LIGHTNING_CELL_M,
  CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC,
  CLOUD_LIGHTNING_GRID_RADIUS,
  CLOUD_LIGHTNING_INSTANCE_FLOATS,
  CLOUD_LIGHTNING_LOW_MAX_CELLS,
  CLOUD_LIGHTNING_MAX_CELLS,
  CLOUD_LIGHTNING_UNIFORM_FLOATS,
  type CloudLightningDebugOverride,
  type CloudLightningPackResult,
  type CloudLightningViewInput,
  createCloudLightningScratch,
  isCloudLightningInOneillWindow,
  packCloudLightningInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { CLOUD_LIGHTNING_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CL_F64_CELL_M,
  CL_F64_CIRC_M,
  CL_F64_MAX_DIST2,
  CL_F64_MIN_DIST2,
  CL_F64_SPAWN_THRESH,
  CL_I32_CAM_CELL_S,
  CL_I32_CAM_CELL_U,
  CL_I32_CELLS_AROUND,
  CL_I32_CELLS_SCANNED,
  CL_I32_MAX_CELLS,
  CL_I32_SEED_LO,
  createCloudLightningWasmViews,
  decodeCloudLightningKernelBytes,
  resetCloudLightningWasmModuleCache,
  setForceCloudLightningTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x7109c1a5n,
    oceanFraction: 0.58,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.35 },
    condition: 'pristine',
    ...overrides,
  };
}

function makeOneillRing(bands: 3 | 6): RingSpec {
  return makeRing({
    ends: 'caps',
    bands,
    radiusM: 3260,
    circumferenceM: 20_480,
    widthM: 8000,
    oceanFraction: 0.54,
  });
}

function makeView(overrides: Partial<CloudLightningViewInput> = {}): CloudLightningViewInput {
  return {
    ts0: 256,
    s: 12.5,
    u: 0,
    h: 120,
    yaw: 0,
    pitch: 0.14,
    fovRad: Math.PI / 3,
    ...overrides,
  };
}

function makePackOut(): CloudLightningPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    cellCount: 0,
    cacheHit: false,
    cellsScanned: 0,
    stormActivity: 0,
    visibilityGain: 0,
    ceilingAltM: 0,
  };
}

function expectZeroUlpBuffersEqual(a: Float32Array, b: Float32Array, count: number): void {
  const ua = new Uint32Array(a.buffer, a.byteOffset, count);
  const ub = new Uint32Array(b.buffer, b.byteOffset, count);
  for (let i = 0; i < count; i++) {
    expect(ua[i], `f32 bit mismatch at float index ${i} (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

function expectExactPackResultParity(
  a: CloudLightningPackResult,
  b: CloudLightningPackResult,
): void {
  expect(a.skip).toBe(b.skip);
  expect(a.reason).toBe(b.reason);
  expect(a.cellCount).toBe(b.cellCount);
  expect(a.cacheHit).toBe(b.cacheHit);
  expect(a.cellsScanned).toBe(b.cellsScanned);
  expect(Object.is(a.stormActivity, b.stormActivity)).toBe(true);
  expect(Object.is(a.visibilityGain, b.visibilityGain)).toBe(true);
  expect(Object.is(a.ceilingAltM, b.ceilingAltM)).toBe(true);
}

describe('cloud-lightning WASM placement kernel', () => {
  it('stays <= 4,096 B with 0 imports, static 1-page memory, pure-JS base64 decode, and matching WAT build', () => {
    const bytes = decodeCloudLightningKernelBytes();
    const committedWasm = new Uint8Array(
      readFileSync(join(wasmDir, 'cloud-lightning-kernel.wasm')),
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
    expect(exports).toEqual(['mem', 'packCloudCells', 'rebuildStormGrid']);

    const instance = new WebAssembly.Instance(mod, {});
    const mem = instance.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'cloud-lightning-kernel.wat'), 'utf8');
    expect(watSrc).toContain('(memory (export "mem") 1 1)');
    expect(watSrc).not.toContain(FORBIDDEN_MEM_OP);

    const runtimeSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    const placementSrc = readFileSync(join(wasmDir, '../placement.ts'), 'utf8');
    expect(runtimeSrc).not.toMatch(/\batob\b/);
    expect(runtimeSrc).not.toMatch(/\bBuffer\b/);
    expect(placementSrc).not.toMatch(/\batob\b/);
    expect(placementSrc).not.toMatch(/\bBuffer\b/);

    // Pure-JS lookup decoder must work without global `atob` and reject invalid inputs.
    vi.stubGlobal('atob', undefined);
    try {
      const roundtrip = decodeCloudLightningKernelBytes(CLOUD_LIGHTNING_KERNEL_WASM_B64);
      expect(roundtrip).toEqual(committedWasm);
      expect(decodeCloudLightningKernelBytes('').byteLength).toBe(0);
      expect(decodeCloudLightningKernelBytes('A').byteLength).toBe(0);
      expect(decodeCloudLightningKernelBytes('!!!!').byteLength).toBe(0);
      expect(decodeCloudLightningKernelBytes('AB=C').byteLength).toBe(0);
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

  it('clamps invalid counts, NaN coordinates, and zero circumferences safely without trapping', () => {
    const views = createCloudLightningWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.rebuildStormGrid).not.toBeNull();
    expect(views.packCloudCells).not.toBeNull();

    // Non-positive cellM / circM / maxCells in rebuildStormGrid must cleanly return 0 without trapping.
    views.cfgI32[CL_I32_CELLS_AROUND] = 0;
    views.cfgI32[CL_I32_MAX_CELLS] = 999;
    views.cfgF64[CL_F64_CELL_M] = 0;
    views.cfgF64[CL_F64_CIRC_M] = Number.NaN;
    expect(views.rebuildStormGrid?.()).toBe(0);
    expect(views.cfgI32[CL_I32_CELLS_SCANNED]).toBe(0);

    views.cfgI32[CL_I32_CELLS_AROUND] = 20;
    views.cfgI32[CL_I32_CAM_CELL_S] = 0;
    views.cfgI32[CL_I32_CAM_CELL_U] = 0;
    views.cfgI32[CL_I32_SEED_LO] = 12345;
    views.cfgI32[CL_I32_MAX_CELLS] = -4;
    views.cfgF64[CL_F64_CELL_M] = CLOUD_LIGHTNING_CELL_M;
    views.cfgF64[CL_F64_CIRC_M] = CLOUD_LIGHTNING_CELL_M * 20;
    views.cfgF64[CL_F64_MIN_DIST2] = 0;
    views.cfgF64[CL_F64_MAX_DIST2] = 1e9;
    views.cfgF64[CL_F64_SPAWN_THRESH] = 0.25;
    expect(views.rebuildStormGrid?.()).toBe(0);

    // Out-of-bounds cellCount or NaN camS/camU/circM in packCloudCells must safely clamp without NaNs/traps.
    expect(views.packCloudCells?.(0, 0, 0, 56_000, 1400, 14_000)).toBe(0);
    expect(views.packCloudCells?.(-7, 0, 0, 56_000, 1400, 14_000)).toBe(0);
    expect(views.packCloudCells?.(999, Number.NaN, Number.POSITIVE_INFINITY, 56_000, -5, -1)).toBe(
      0,
    );
    expect(views.packCloudCells?.(999, 0, 0, 0, 1400, 14_000)).toBe(0);
    expect(views.packCloudCells?.(999, 0, 0, 56_000, -5, -1)).toBe(CLOUD_LIGHTNING_MAX_CELLS);
    for (let i = 0; i < CLOUD_LIGHTNING_MAX_CELLS * CLOUD_LIGHTNING_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(views.instances[i])).toBe(true);
    }
  });

  it('matches TS fallback with 0-ULP precision across open, low/high quality, seam wrap, and O’Neill Option B bands (3 & 6)', () => {
    const openRing = makeRing();
    const oceanRing = makeRing({
      seed: 0x11223344n,
      oceanFraction: 0.72,
      atmosphere: { ...openRing.atmosphere, density: 1.15, haze: 0.55 },
    });
    const aridRing = makeRing({
      seed: 0x55667788n,
      oceanFraction: 0.01,
      atmosphere: { ...openRing.atmosphere, density: 0.85, haze: 0.04 },
    });
    const oneill3 = makeOneillRing(3);
    const oneill6 = makeOneillRing(6);

    const nightOverride: CloudLightningDebugOverride = {
      stormActivity: 0.92,
      cloudCover: 0.85,
      skyLight: 0.08,
      sunVisible: 0.0,
      glowGain: 1.25,
    };

    const scenarios: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      view: CloudLightningViewInput;
      quality: 'low' | 'high';
      timeS: number;
      reducedMotion: boolean;
      override?: CloudLightningDebugOverride | null;
      night?: boolean;
    }> = [
      {
        name: 'open-high-night',
        ring: openRing,
        view: makeView({ ts0: 256, s: 12.5, u: 0 }),
        quality: 'high',
        timeS: 42.35,
        reducedMotion: false,
        override: nightOverride,
      },
      {
        name: 'open-low-16-cap',
        ring: oceanRing,
        view: makeView({ ts0: 256, s: 12.5, u: 0 }),
        quality: 'low',
        timeS: 17.5,
        reducedMotion: false,
        override: { stormActivity: 0.98, skyLight: 0.1, cloudCover: 0.9 },
      },
      {
        name: 'open-seam-wrap-negative',
        ring: openRing,
        view: makeView({
          ts0: -2,
          s: -TILE_BASE_M * 0.25,
          u: 1800,
        }),
        quality: 'high',
        timeS: 9.25,
        reducedMotion: true,
        override: { stormActivity: 0.85, skyLight: 0.15, glowGain: 0.9 },
      },
      {
        name: 'oneill-even-6-bands',
        ring: oneill6,
        view: makeView({ ts0: 0, s: 1200, u: -400 }),
        quality: 'high',
        timeS: 33.1,
        reducedMotion: false,
        override: nightOverride,
      },
      {
        name: 'oneill-odd-3-bands',
        ring: oneill3,
        view: makeView({ ts0: 0, s: 4800, u: 350 }),
        quality: 'high',
        timeS: 33.1,
        reducedMotion: false,
        override: nightOverride,
      },
      {
        name: 'arid-clear-skip',
        ring: aridRing,
        view: makeView(),
        quality: 'high',
        timeS: 12.0,
        reducedMotion: false,
      },
      {
        name: 'vacuum-skip',
        ring: makeRing({ atmosphere: { ...openRing.atmosphere, density: 0.01 } }),
        view: makeView(),
        quality: 'high',
        timeS: 12.0,
        reducedMotion: false,
      },
    ];

    try {
      for (const sc of scenarios) {
        setForceCloudLightningTsFallback(false);
        const wasmScratch = createCloudLightningScratch();
        expect(wasmScratch.wasmViews.hasWasm).toBe(true);
        const wasmOut = makePackOut();
        packCloudLightningInto(
          wasmScratch,
          sc.ring,
          sc.view,
          sc.timeS,
          1280,
          720,
          true,
          sc.reducedMotion,
          sc.quality,
          sc.override ?? null,
          wasmOut,
        );

        setForceCloudLightningTsFallback(true);
        const tsScratch = createCloudLightningScratch();
        const tsOut = makePackOut();
        packCloudLightningInto(
          tsScratch,
          sc.ring,
          sc.view,
          sc.timeS,
          1280,
          720,
          true,
          sc.reducedMotion,
          sc.quality,
          sc.override ?? null,
          tsOut,
        );

        expectExactPackResultParity(wasmOut, tsOut);
        if (!wasmOut.skip) {
          expect(wasmOut.cellCount).toBeGreaterThan(0);
          const cap =
            sc.quality === 'low' ? CLOUD_LIGHTNING_LOW_MAX_CELLS : CLOUD_LIGHTNING_MAX_CELLS;
          expect(wasmOut.cellCount).toBeLessThanOrEqual(cap);
          expectZeroUlpBuffersEqual(
            wasmScratch.uniforms,
            tsScratch.uniforms,
            CLOUD_LIGHTNING_UNIFORM_FLOATS,
          );
          expectZeroUlpBuffersEqual(
            wasmScratch.instances,
            tsScratch.instances,
            wasmOut.cellCount * CLOUD_LIGHTNING_INSTANCE_FLOATS,
          );

          // Closed O'Neill checks: strict ceiling + Option B window exclusion + scratch.cells sync.
          for (let i = 0; i < wasmOut.cellCount; i++) {
            expect(wasmScratch.cells[i]?.worldS).toBe(tsScratch.cells[i]?.worldS);
            expect(wasmScratch.cells[i]?.centerAltM).toBe(tsScratch.cells[i]?.centerAltM);
          }
          if (sc.ring.ends === 'caps') {
            expect(wasmOut.ceilingAltM).toBeLessThanOrEqual(
              sc.ring.radiusM * CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC + 1e-6,
            );
            for (let i = 0; i < wasmOut.cellCount; i++) {
              const cell = wasmScratch.cells[i];
              expect(cell).toBeDefined();
              if (!cell) continue;
              expect(isCloudLightningInOneillWindow(sc.ring, cell.worldS, cell.halfWidthM)).toBe(
                false,
              );
            }
          }
        }
      }
    } finally {
      setForceCloudLightningTsFallback(false);
    }
  });

  it('keeps interleaved dual scratches and mid-stream TS fallback toggles bit-exact', () => {
    const ringA = makeRing({ seed: 0xaa11bb22n, oceanFraction: 0.62 });
    const ringB = makeOneillRing(3);
    const viewA = makeView({ ts0: 120, s: 15, u: -200 });
    const viewB = makeView({ ts0: 0, s: 3200, u: 100 });
    const ov: CloudLightningDebugOverride = { stormActivity: 0.9, skyLight: 0.1 };

    const scratchWasmA = createCloudLightningScratch();
    const scratchWasmB = createCloudLightningScratch();
    const scratchTsA = createCloudLightningScratch();
    const scratchTsB = createCloudLightningScratch();
    const outWasm = makePackOut();
    const outTs = makePackOut();

    try {
      for (let step = 0; step < 6; step++) {
        const useA = (step & 1) === 0;
        const ring = useA ? ringA : ringB;
        const baseView = useA ? viewA : viewB;
        const view: CloudLightningViewInput = {
          ...baseView,
          s: baseView.s + step * (CLOUD_LIGHTNING_CELL_M * 0.55),
        };
        const timeS = 10 + step * 1.75;

        // Alternate forcing TS fallback mid-stream on odd steps without clearing scratch cache.
        setForceCloudLightningTsFallback(step % 3 === 1);
        packCloudLightningInto(
          useA ? scratchWasmA : scratchWasmB,
          ring,
          view,
          timeS,
          1920,
          1080,
          true,
          false,
          'high',
          ov,
          outWasm,
        );

        setForceCloudLightningTsFallback(true);
        packCloudLightningInto(
          useA ? scratchTsA : scratchTsB,
          ring,
          view,
          timeS,
          1920,
          1080,
          true,
          false,
          'high',
          ov,
          outTs,
        );

        expectExactPackResultParity(outWasm, outTs);
        expectZeroUlpBuffersEqual(
          (useA ? scratchWasmA : scratchWasmB).uniforms,
          (useA ? scratchTsA : scratchTsB).uniforms,
          CLOUD_LIGHTNING_UNIFORM_FLOATS,
        );
        expectZeroUlpBuffersEqual(
          (useA ? scratchWasmA : scratchWasmB).instances,
          (useA ? scratchTsA : scratchTsB).instances,
          outWasm.cellCount * CLOUD_LIGHTNING_INSTANCE_FLOATS,
        );
      }
    } finally {
      setForceCloudLightningTsFallback(false);
    }
  });

  it('degrades cleanly to pure-TS ArrayBuffer backing when WebAssembly is missing or throws', () => {
    const ring = makeRing();
    const view = makeView();
    const ov: CloudLightningDebugOverride = { stormActivity: 0.9, skyLight: 0.12 };

    // Reference output from active WASM path.
    setForceCloudLightningTsFallback(false);
    const refScratch = createCloudLightningScratch();
    const refOut = makePackOut();
    packCloudLightningInto(
      refScratch,
      ring,
      view,
      24.5,
      1280,
      720,
      true,
      false,
      'high',
      ov,
      refOut,
    );
    expect(refOut.skip).toBe(false);
    expect(refOut.cellCount).toBeGreaterThan(0);

    try {
      // 1) WebAssembly completely unavailable.
      resetCloudLightningWasmModuleCache();
      vi.stubGlobal('WebAssembly', undefined);
      const noWasmScratch = createCloudLightningScratch();
      expect(noWasmScratch.wasmViews.hasWasm).toBe(false);
      expect(noWasmScratch.uniforms.buffer).toBeInstanceOf(ArrayBuffer);
      const noWasmOut = makePackOut();
      packCloudLightningInto(
        noWasmScratch,
        ring,
        view,
        24.5,
        1280,
        720,
        true,
        false,
        'high',
        ov,
        noWasmOut,
      );
      expectExactPackResultParity(noWasmOut, refOut);
      expectZeroUlpBuffersEqual(
        noWasmScratch.uniforms,
        refScratch.uniforms,
        CLOUD_LIGHTNING_UNIFORM_FLOATS,
      );
      expectZeroUlpBuffersEqual(
        noWasmScratch.instances,
        refScratch.instances,
        refOut.cellCount * CLOUD_LIGHTNING_INSTANCE_FLOATS,
      );

      // 2) WebAssembly.Module constructor throws (e.g. CSP unsafe-wasm-eval blocked).
      vi.unstubAllGlobals();
      resetCloudLightningWasmModuleCache();
      vi.stubGlobal('WebAssembly', {
        ...globalThis.WebAssembly,
        Module: function ThrowingModule() {
          throw new Error('CSP blocked wasm-eval');
        },
      });
      const throwScratch = createCloudLightningScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const throwOut = makePackOut();
      packCloudLightningInto(
        throwScratch,
        ring,
        view,
        24.5,
        1280,
        720,
        true,
        false,
        'high',
        ov,
        throwOut,
      );
      expectExactPackResultParity(throwOut, refOut);
      expectZeroUlpBuffersEqual(
        throwScratch.uniforms,
        refScratch.uniforms,
        CLOUD_LIGHTNING_UNIFORM_FLOATS,
      );
      expectZeroUlpBuffersEqual(
        throwScratch.instances,
        refScratch.instances,
        refOut.cellCount * CLOUD_LIGHTNING_INSTANCE_FLOATS,
      );
    } finally {
      vi.unstubAllGlobals();
      resetCloudLightningWasmModuleCache();
    }
  });

  it('meets Rule-9 WASM frame-packing and grid-rebuild performance budgets', async () => {
    const ring = makeRing({ seed: 0x44556677n, oceanFraction: 0.65 });
    const view = makeView({ ts0: 300, s: 500, u: 120 });
    const ov: CloudLightningDebugOverride = { stormActivity: 0.92, skyLight: 0.1 };

    const wasmScratch = createCloudLightningScratch();
    const tsScratch = createCloudLightningScratch();
    const out = makePackOut();

    try {
      // Prime caches for steady-state warm packing.
      setForceCloudLightningTsFallback(false);
      packCloudLightningInto(wasmScratch, ring, view, 10, 1920, 1080, true, false, 'high', ov, out);
      setForceCloudLightningTsFallback(true);
      packCloudLightningInto(tsScratch, ring, view, 10, 1920, 1080, true, false, 'high', ov, out);

      const warmBatch = 200;
      let frame = 0;
      const warmBudgetMs = 0.05; // Real budget: 0.05 ms/frame; Rule-9 CI budget: 10x = 0.50 ms.
      setForceCloudLightningTsFallback(false);
      const wasmWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const v = { ...view, s: view.s + ((frame++ & 7) - 3) * 15 };
            packCloudLightningInto(
              wasmScratch,
              ring,
              v,
              10 + frame * 0.016,
              1920,
              1080,
              true,
              false,
              'high',
              ov,
              out,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      setForceCloudLightningTsFallback(true);
      const tsWarm = await measureBudget(
        () => {
          for (let k = 0; k < warmBatch; k++) {
            const v = { ...view, s: view.s + ((frame++ & 7) - 3) * 15 };
            packCloudLightningInto(
              tsScratch,
              ring,
              v,
              10 + frame * 0.016,
              1920,
              1080,
              true,
              false,
              'high',
              ov,
              out,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(tsWarm.normalisedMs / warmBatch).toBeLessThan(warmBudgetMs * 10);

      // Cold storm-grid rebuild when crossing a cell boundary (`(2 * GRID_RADIUS + 1)^2 = 121` cells).
      const coldBatch = 100;
      let coldStep = 0;
      const stride = CLOUD_LIGHTNING_CELL_M * (CLOUD_LIGHTNING_GRID_RADIUS + 1);
      const coldBudgetMs = 0.25; // Real budget: 0.25 ms/rebuild; Rule-9 CI budget: 10x = 2.5 ms.
      setForceCloudLightningTsFallback(false);
      const wasmCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            const v = { ...view, s: view.s + coldStep++ * stride };
            packCloudLightningInto(
              wasmScratch,
              ring,
              v,
              10 + coldStep * 0.1,
              1920,
              1080,
              true,
              false,
              'high',
              ov,
              out,
            );
          }
        },
        { rounds: 8, warmups: 3, pauseMs: 0 },
      );
      expect(wasmCold.normalisedMs / coldBatch).toBeLessThan(coldBudgetMs * 10);

      setForceCloudLightningTsFallback(true);
      const tsCold = await measureBudget(
        () => {
          for (let k = 0; k < coldBatch; k++) {
            const v = { ...view, s: view.s + coldStep++ * stride };
            packCloudLightningInto(
              tsScratch,
              ring,
              v,
              10 + coldStep * 0.1,
              1920,
              1080,
              true,
              false,
              'high',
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
        `[cloud-lightning-wasm] warmPack: WASM=${wasmWarmUs.toFixed(2)} us (norm=${wasmWarmNormUs.toFixed(2)} us) vs TS=${tsWarmUs.toFixed(2)} us (${(tsWarmUs / Math.max(wasmWarmUs, 1e-9)).toFixed(2)}x), coldRebuild: WASM=${wasmColdUs.toFixed(2)} us (norm=${wasmColdNormUs.toFixed(2)} us) vs TS=${tsColdUs.toFixed(2)} us (${(tsColdUs / Math.max(wasmColdUs, 1e-9)).toFixed(2)}x)`,
      );
    } finally {
      setForceCloudLightningTsFallback(false);
    }
  });
});
