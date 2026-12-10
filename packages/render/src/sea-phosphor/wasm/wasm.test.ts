import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createSeaPhosphorScratch,
  packSeaPhosphorInto,
  SEA_PHOSPHOR_INSTANCE_FLOATS,
  SEA_PHOSPHOR_MAX_INSTANCES,
  type SeaPhosphorHeightSampler,
  type SeaPhosphorScratch,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { SEA_PHOSPHOR_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createSeaPhosphorWasmViews,
  decodeWasmBase64,
  isSeaPhosphorTsFallbackForced,
  resetSeaPhosphorWasmModuleCache,
  SEA_PHOSPHOR_WASM_MEM_BYTES,
  setForceSeaPhosphorTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'sea-phosphor-kernel.wat');
const WASM_PATH = resolve(HERE, 'sea-phosphor-kernel.wasm');
const RUNTIME_PATH = resolve(HERE, 'runtime.ts');
const PLACEMENT_PATH = resolve(HERE, '../placement.ts');
const BUILD_PATH = resolve(HERE, 'build.ts');

function testRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const circumferenceM = overrides.circumferenceM ?? 40_960;
  return {
    ...debugRing(),
    seed: 0x1234_5678_9abc_def0n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    oceanFraction: 0.4,
    ...overrides,
  };
}

function gentleCoastlineSampler(_ring: RingSpec, _absS: number, u: number): number {
  return -0.05 * u;
}

function flatShoalSampler(_ring: RingSpec, _absS: number, _u: number): number {
  // Slope = 0 <= 0.012 triggers Cody-Waite fallback tangent angle computation.
  return -2.2;
}

function wavySurfReefSampler(_ring: RingSpec, absS: number, u: number): number {
  // Varied shelf spanning breaking surf (-4.2..+2.5), shallow reef (-14..-4.2), and steep ridges.
  const band = (absS * 0.015) % 6.283185307179586;
  const shoreU = 40.0 * Math.sin(band);
  return -0.06 * (u - shoreU);
}

function fastBranchCoastSampler(_ring: RingSpec, absS: number, u: number): number {
  // Fast arithmetic shoreline height field so cold rebuild benchmarks measure kernel cost, not JS trig.
  const ripple = ((Math.trunc(absS) & 63) - 32) * 0.25;
  return -0.055 * (u - ripple);
}

function expectZeroUlpPackedParity(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camH: number,
  maxInstances: number,
  sampler: SeaPhosphorHeightSampler,
): void {
  setForceSeaPhosphorTsFallback(false);
  const wasmScratch = createSeaPhosphorScratch();
  const wasmRes = packSeaPhosphorInto(
    ring,
    camAbsS,
    camU,
    camH,
    maxInstances,
    sampler,
    wasmScratch,
  );
  const wasmVisible = wasmRes.visibleCount;
  const wasmAnchorCount = wasmScratch.anchorCount;
  const wasmFloatCopy = new Float32Array(
    wasmScratch.packed.slice(0, wasmVisible * SEA_PHOSPHOR_INSTANCE_FLOATS),
  );
  const wasmBits = new Uint32Array(
    wasmFloatCopy.buffer,
    wasmFloatCopy.byteOffset,
    wasmVisible * SEA_PHOSPHOR_INSTANCE_FLOATS,
  );

  setForceSeaPhosphorTsFallback(true);
  const tsScratch = createSeaPhosphorScratch();
  const tsRes = packSeaPhosphorInto(ring, camAbsS, camU, camH, maxInstances, sampler, tsScratch);
  const tsVisible = tsRes.visibleCount;
  const tsFloatCopy = new Float32Array(
    tsScratch.packed.slice(0, tsVisible * SEA_PHOSPHOR_INSTANCE_FLOATS),
  );
  const tsBits = new Uint32Array(
    tsFloatCopy.buffer,
    tsFloatCopy.byteOffset,
    tsVisible * SEA_PHOSPHOR_INSTANCE_FLOATS,
  );

  expect(wasmScratch.wasmViews.wasmEnabled).toBe(true);
  expect(tsScratch.wasmViews.wasmEnabled).toBe(false);
  expect(wasmAnchorCount).toBe(tsScratch.anchorCount);
  expect(wasmVisible).toBe(tsVisible);

  for (let i = 0; i < wasmFloatCopy.length; i++) {
    expect(wasmBits[i]).toBe(tsBits[i]);
    expect(Object.is(wasmFloatCopy[i], tsFloatCopy[i])).toBe(true);
  }
}

describe('sea-phosphor WASM placement kernel', () => {
  afterEach(() => {
    setForceSeaPhosphorTsFallback(false);
    resetSeaPhosphorWasmModuleCache();
  });

  it('meets <=4096B size, 0-import static 1-page memory, no-atob/Buffer/grow, and build --check contracts', () => {
    const wasmBytes = readFileSync(WASM_PATH);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);

    const decoded = decodeWasmBase64(SEA_PHOSPHOR_KERNEL_WASM_B64);
    expect(Buffer.compare(Buffer.from(decoded), wasmBytes)).toBe(0);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual([
      'evalSeaPhosphorCell0',
      'evalSeaPhosphorCell1',
      'mem',
      'packSeaPhosphorInstances',
      'prepSeaPhosphorCells',
    ]);

    const watSource = readFileSync(WAT_PATH, 'utf8');
    expect(watSource).not.toMatch(/\bmemory\.grow\b/);

    const runtimeSource = readFileSync(RUNTIME_PATH, 'utf8');
    expect(runtimeSource).not.toMatch(/\batob\b/);
    expect(runtimeSource).not.toMatch(/\bBuffer\b/);

    const placementSource = readFileSync(PLACEMENT_PATH, 'utf8');
    expect(placementSource).not.toMatch(/\batob\b/);
    expect(placementSource).not.toMatch(/\bBuffer\b/);
    expect(placementSource).not.toContain('performance.now(');

    const views = createSeaPhosphorWasmViews();
    expect(views.wasmEnabled).toBe(true);
    expect(views.buffer.byteLength).toBe(SEA_PHOSPHOR_WASM_MEM_BYTES);

    if (resolveWat2Wasm() !== null) {
      expect(() => {
        execFileSync('node', [BUILD_PATH, '--check'], { stdio: 'pipe' });
      }).not.toThrow();
    }
  });

  it('enforces NaN, negative, zero, and out-of-bounds guards across all 4 exports', () => {
    const views = createSeaPhosphorWasmViews();
    const exports = views.exports;
    expect(exports).not.toBeNull();
    if (!exports) return;

    // prepSeaPhosphorCells guards
    views.cfgI32.fill(0);
    views.cfgF64.fill(0);
    expect(exports.prepSeaPhosphorCells()).toBe(0);

    views.cfgI32[2] = 100;
    views.cfgI32[4] = -1;
    views.cfgF64[0] = 48;
    views.cfgF64[1] = 4800;
    views.cfgF64[3] = 2000;
    expect(exports.prepSeaPhosphorCells()).toBe(0);

    views.cfgI32[4] = 11;
    expect(exports.prepSeaPhosphorCells()).toBe(0);

    views.cfgI32[4] = 10;
    views.cfgF64[0] = Number.NaN;
    expect(exports.prepSeaPhosphorCells()).toBe(0);

    views.cfgF64[0] = 48;
    views.cfgF64[1] = -10;
    expect(exports.prepSeaPhosphorCells()).toBe(0);

    views.cfgF64[1] = 4800;
    views.cfgF64[3] = -1;
    expect(exports.prepSeaPhosphorCells()).toBe(0);

    // Prepare valid candidates for eval guards
    views.cfgF64[3] = 2000;
    const candCount = exports.prepSeaPhosphorCells();
    expect(candCount).toBeGreaterThan(0);

    // evalSeaPhosphorCell0 guards
    views.cfgI32[5] = 160;
    views.cfgF64[4] = 12;
    expect(exports.evalSeaPhosphorCell0(-1, -1, -1, -1, -1, -1, 0)).toBe(-1);
    expect(exports.evalSeaPhosphorCell0(448, -1, -1, -1, -1, -1, 0)).toBe(-1);
    expect(exports.evalSeaPhosphorCell0(0, -1, -1, -1, -1, -1, -1)).toBe(-1);
    expect(exports.evalSeaPhosphorCell0(0, -1, -1, -1, -1, -1, 160)).toBe(-1);
    expect(exports.evalSeaPhosphorCell0(0, Number.NaN, -1, -1, -1, -1, 0)).toBe(-1);
    expect(exports.evalSeaPhosphorCell0(0, -14.1, -1, -1, -1, -1, 0)).toBe(-1);
    expect(exports.evalSeaPhosphorCell0(0, 2.6, -1, -1, -1, -1, 0)).toBe(-1);
    expect(exports.evalSeaPhosphorCell0(0, -1, Number.POSITIVE_INFINITY, -1, -1, -1, 0)).toBe(-1);
    // Steep cliff > 0.65 rejected (-10 vs +10 across 24 m = 0.833 slope)
    expect(exports.evalSeaPhosphorCell0(0, -1, 10, -10, -1, -1, 0)).toBe(-1);
    // probeStepM <= 0 rejected
    views.cfgF64[4] = 0;
    expect(exports.evalSeaPhosphorCell0(0, -1, -1, -1, -1, -1, 0)).toBe(-1);
    views.cfgF64[4] = 12;

    // evalSeaPhosphorCell1 guards return count unchanged
    expect(exports.evalSeaPhosphorCell1(-1, -1, 5)).toBe(5);
    expect(exports.evalSeaPhosphorCell1(448, -1, 5)).toBe(5);
    expect(exports.evalSeaPhosphorCell1(0, Number.NaN, 5)).toBe(5);
    expect(exports.evalSeaPhosphorCell1(0, -15, 5)).toBe(5);
    expect(exports.evalSeaPhosphorCell1(0, 3, 5)).toBe(5);
    expect(exports.evalSeaPhosphorCell1(0, -1, 160)).toBe(160);

    // packSeaPhosphorInstances guards
    expect(exports.packSeaPhosphorInstances(0, 160, 0, 0, 4800, 0)).toBe(0);
    expect(exports.packSeaPhosphorInstances(161, 160, 0, 0, 4800, 0)).toBe(0);
    expect(exports.packSeaPhosphorInstances(10, 0, 0, 0, 4800, 0)).toBe(0);
    expect(exports.packSeaPhosphorInstances(10, 161, 0, 0, 4800, 0)).toBe(0);
    expect(exports.packSeaPhosphorInstances(10, 10, Number.NaN, 0, 4800, 0)).toBe(0);
    expect(exports.packSeaPhosphorInstances(10, 10, 0, Number.NaN, 4800, 0)).toBe(0);
    expect(exports.packSeaPhosphorInstances(10, 10, 0, 0, 0, 0)).toBe(0);
    expect(exports.packSeaPhosphorInstances(10, 10, 0, 0, 4800, Number.NaN)).toBe(0);
  });

  it('maintains 0-ULP Uint32Array and Object.is bit parity across coastline, flat shoals, seams, and O’Neill strips', () => {
    const openRing = testRing();
    // Scenario A: Gentle coastal slope with both surf & deep reef + warm repack shift
    expectZeroUlpPackedParity(openRing, 512, 20, 45, 160, gentleCoastlineSampler);
    expectZeroUlpPackedParity(openRing, 10_240, -10, 120, 160, wavySurfReefSampler);

    // Scenario B: Flat shoal fallback tangent trig polynomial
    expectZeroUlpPackedParity(openRing, 1_500, 0, 30, 160, flatShoalSampler);

    // Scenario C: Circumferential wrap seam + negative camAbsS
    expectZeroUlpPackedParity(
      openRing,
      openRing.circumferenceM - 12,
      10,
      35,
      160,
      gentleCoastlineSampler,
    );
    expectZeroUlpPackedParity(openRing, -35, 10, 35, 160, gentleCoastlineSampler);

    // Scenario D: Caps & non-finite safety on packSeaPhosphorInto
    expectZeroUlpPackedParity(openRing, 512, 20, 45, 12, gentleCoastlineSampler);
    expectZeroUlpPackedParity(openRing, 512, 20, 45, 0, gentleCoastlineSampler);

    // Scenario E: Option B O'Neill cylinder even (bands=6) & odd (bands=3)
    const evenBands = testRing({ ends: 'caps', bands: 6, circumferenceM: 20_480 });
    const oddBands = testRing({ ends: 'caps', bands: 3, circumferenceM: 20_480 });
    expectZeroUlpPackedParity(evenBands, 20_480 / 6, 15, 50, 160, wavySurfReefSampler);
    expectZeroUlpPackedParity(oddBands, 20_480 / 3, -5, 80, 160, wavySurfReefSampler);

    // Deep / inland / NaN / steep rejection scenarios
    expectZeroUlpPackedParity(openRing, 0, 0, 40, 160, () => -25);
    expectZeroUlpPackedParity(openRing, 0, 0, 40, 160, () => 8);
    expectZeroUlpPackedParity(openRing, 0, 0, 40, 160, (_r, absS) => (absS % 2 === 0 ? -1 : 10));
    expectZeroUlpPackedParity(openRing, 0, 0, 40, 160, () => Number.NaN);

    const guardScratch = createSeaPhosphorScratch();
    const badRes = packSeaPhosphorInto(
      openRing,
      Number.NaN,
      0,
      40,
      160,
      gentleCoastlineSampler,
      guardScratch,
    );
    expect(badRes.visibleCount).toBe(0);
    const badMax = packSeaPhosphorInto(
      openRing,
      0,
      0,
      40,
      Number.NaN,
      gentleCoastlineSampler,
      guardScratch,
    );
    expect(badMax.visibleCount).toBe(0);
  });

  it('isolates dual scratch instances and handles mid-stream TS toggle + missing/throwing WebAssembly', () => {
    const ringA = testRing({ seed: 0xaaaa_1111n, circumferenceM: 32_768 });
    const ringB = testRing({ seed: 0xbbbb_2222n, circumferenceM: 49_152, ends: 'caps', bands: 6 });

    const scratchA: SeaPhosphorScratch = createSeaPhosphorScratch();
    const scratchB: SeaPhosphorScratch = createSeaPhosphorScratch();
    expect(scratchA.wasmViews.buffer).not.toBe(scratchB.wasmViews.buffer);

    const resA1 = packSeaPhosphorInto(ringA, 400, 10, 40, 160, gentleCoastlineSampler, scratchA);
    const resB1 = packSeaPhosphorInto(ringB, 6000, -15, 70, 160, wavySurfReefSampler, scratchB);
    expect(resA1.visibleCount).toBeGreaterThan(0);
    expect(resB1.visibleCount).toBeGreaterThan(0);

    const snapshotA = new Uint32Array(
      scratchA.packed.slice(0, resA1.visibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS).buffer,
    );

    // Interleave B warm & cold frames; A must remain intact and warm-hit cleanly
    packSeaPhosphorInto(ringB, 6008, -14, 72, 160, wavySurfReefSampler, scratchB);
    const resA2 = packSeaPhosphorInto(ringA, 405, 11, 41, 160, gentleCoastlineSampler, scratchA);
    expect(resA2.cacheHit).toBe(true);
    expect(resA2.visibleCount).toBeGreaterThan(0);

    // Mid-stream toggle to TS fallback on existing scratchA at identical cam coords
    packSeaPhosphorInto(ringA, 400, 10, 40, 160, gentleCoastlineSampler, scratchA);
    const wasmBits = new Uint32Array(
      scratchA.packed.slice(0, scratchA.result.visibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS).buffer,
    );
    expect(wasmBits).toEqual(snapshotA);

    setForceSeaPhosphorTsFallback(true);
    expect(isSeaPhosphorTsFallbackForced()).toBe(true);
    const resTsWarm = packSeaPhosphorInto(
      ringA,
      400,
      10,
      40,
      160,
      gentleCoastlineSampler,
      scratchA,
    );
    expect(resTsWarm.cacheHit).toBe(true);
    const tsWarmBits = new Uint32Array(
      scratchA.packed.slice(0, resTsWarm.visibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS).buffer,
    );
    expect(tsWarmBits).toEqual(snapshotA);

    setForceSeaPhosphorTsFallback(false);

    // Simulate missing WebAssembly & throwing WebAssembly.Module
    const originalWasm = globalThis.WebAssembly;
    try {
      resetSeaPhosphorWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmScratch = createSeaPhosphorScratch();
      expect(noWasmScratch.wasmViews.wasmEnabled).toBe(false);
      const noWasmRes = packSeaPhosphorInto(
        ringA,
        400,
        10,
        40,
        160,
        gentleCoastlineSampler,
        noWasmScratch,
      );
      expect(noWasmRes.visibleCount).toBe(resA1.visibleCount);
      const noWasmBits = new Uint32Array(
        noWasmScratch.packed.slice(0, noWasmRes.visibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS).buffer,
      );
      expect(noWasmBits).toEqual(snapshotA);

      resetSeaPhosphorWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          ...originalWasm,
          Module: () => {
            throw new Error('WASM disabled by CSP');
          },
        },
        configurable: true,
        writable: true,
      });
      const throwScratch = createSeaPhosphorScratch();
      expect(throwScratch.wasmViews.wasmEnabled).toBe(false);
      const throwRes = packSeaPhosphorInto(
        ringA,
        400,
        10,
        40,
        160,
        gentleCoastlineSampler,
        throwScratch,
      );
      expect(throwRes.visibleCount).toBe(resA1.visibleCount);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: originalWasm,
        configurable: true,
        writable: true,
      });
      resetSeaPhosphorWasmModuleCache();
    }
  });

  it('meets Rule-9 warm and cold placement budgets via measureBudget with empirical WASM speedup', async () => {
    const ring = testRing();
    const wasmScratch = createSeaPhosphorScratch();
    const tsScratch: SeaPhosphorScratch = (() => {
      setForceSeaPhosphorTsFallback(true);
      const s = createSeaPhosphorScratch();
      setForceSeaPhosphorTsFallback(false);
      return s;
    })();

    // Prime warm cache in both scratches
    packSeaPhosphorInto(
      ring,
      200,
      10,
      45,
      SEA_PHOSPHOR_MAX_INSTANCES,
      gentleCoastlineSampler,
      wasmScratch,
    );
    setForceSeaPhosphorTsFallback(true);
    packSeaPhosphorInto(
      ring,
      200,
      10,
      45,
      SEA_PHOSPHOR_MAX_INSTANCES,
      gentleCoastlineSampler,
      tsScratch,
    );
    setForceSeaPhosphorTsFallback(false);

    const WARM_BATCH = 200;
    const COLD_BATCH = 8;

    let warmStep = 0;
    const wasmWarm = await measureBudget(
      () => {
        for (let i = 0; i < WARM_BATCH; i++) {
          warmStep = (warmStep + 1) & 15;
          packSeaPhosphorInto(
            ring,
            200 + warmStep * 0.5,
            10 + warmStep * 0.25,
            45,
            SEA_PHOSPHOR_MAX_INSTANCES,
            gentleCoastlineSampler,
            wasmScratch,
          );
        }
      },
      { warmups: 2, rounds: 7, pauseMs: 10 },
    );

    setForceSeaPhosphorTsFallback(true);
    let tsWarmStep = 0;
    const tsWarm = await measureBudget(
      () => {
        for (let i = 0; i < WARM_BATCH; i++) {
          tsWarmStep = (tsWarmStep + 1) & 15;
          packSeaPhosphorInto(
            ring,
            200 + tsWarmStep * 0.5,
            10 + tsWarmStep * 0.25,
            45,
            SEA_PHOSPHOR_MAX_INSTANCES,
            gentleCoastlineSampler,
            tsScratch,
          );
        }
      },
      { warmups: 2, rounds: 7, pauseMs: 10 },
    );
    setForceSeaPhosphorTsFallback(false);

    let coldStep = 0;
    const wasmCold = await measureBudget(
      () => {
        for (let i = 0; i < COLD_BATCH; i++) {
          coldStep += 256;
          wasmScratch.cacheValid = false;
          packSeaPhosphorInto(
            ring,
            coldStep,
            10,
            45,
            SEA_PHOSPHOR_MAX_INSTANCES,
            fastBranchCoastSampler,
            wasmScratch,
          );
        }
      },
      { warmups: 2, rounds: 7, pauseMs: 10 },
    );

    setForceSeaPhosphorTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(
      () => {
        for (let i = 0; i < COLD_BATCH; i++) {
          tsColdStep += 256;
          tsScratch.cacheValid = false;
          packSeaPhosphorInto(
            ring,
            tsColdStep,
            10,
            45,
            SEA_PHOSPHOR_MAX_INSTANCES,
            fastBranchCoastSampler,
            tsScratch,
          );
        }
      },
      { warmups: 2, rounds: 7, pauseMs: 10 },
    );
    setForceSeaPhosphorTsFallback(false);

    const wasmWarmMs = wasmWarm.ms / WARM_BATCH;
    const tsWarmMs = tsWarm.ms / WARM_BATCH;
    const wasmColdMs = wasmCold.ms / COLD_BATCH;
    const tsColdMs = tsCold.ms / COLD_BATCH;
    const warmRatio = wasmWarmMs > 0 ? tsWarmMs / wasmWarmMs : 0;
    const coldRatio = wasmColdMs > 0 ? tsColdMs / wasmColdMs : 0;
    console.info(
      `sea-phosphor WASM warm=${wasmWarmMs.toFixed(5)}ms vs TS=${tsWarmMs.toFixed(5)}ms (${warmRatio.toFixed(2)}x), ` +
        `cold=${wasmColdMs.toFixed(4)}ms vs TS=${tsColdMs.toFixed(4)}ms (${coldRatio.toFixed(2)}x)`,
    );

    // Rule-9 shared CI threshold: 10x real budgets (0.15 ms warm, 0.60 ms cold -> 1.5 ms, 6.0 ms)
    expect(wasmWarm.normalisedMs / WARM_BATCH).toBeLessThan(1.5);
    expect(wasmCold.normalisedMs / COLD_BATCH).toBeLessThan(6.0);
  });
});
