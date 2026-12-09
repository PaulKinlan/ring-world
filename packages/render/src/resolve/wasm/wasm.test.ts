import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DynamicResolution } from '../dynres.ts';
import { applyJitter, halton } from '../jitter.ts';
import {
  accumulate,
  accumulateTs,
  cubicWeights,
  cubicWeightsBatch,
  cubicWeightsTs,
  fromWork,
  fromWorkBatch,
  fromWorkTs,
  reprojectFromDepth,
  reprojectFromDepthBatch,
  reprojectFromDepthTs,
  sampleWeight,
  sampleWeightBatch,
  sampleWeightTs,
  toWork,
  toWorkBatch,
  toWorkTs,
} from '../reproject.ts';
import { REPROJECT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getResolveWasmRuntime,
  isResolveWasmActive,
  resetResolveWasmForTest,
  setResolveWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmFileBytes = new Uint8Array(readFileSync(join(wasmDir, 'reproject-kernel.wasm')));

function makeDeterministicRng(seed = 0x5eed1234): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

function makeTestMatrices(): { invViewProj: Float64Array; prevViewProj: Float64Array } {
  const invViewProj = new Float64Array([
    1.12, 0.03, -0.02, 0.01, -0.04, 0.98, 0.05, -0.02, 0.06, -0.03, 0, 12.5, 0.15, -0.08, 0.5, 1.0,
  ]);
  const prevViewProj = new Float64Array([
    0.94, 0.02, 0.04, 0.02, -0.01, 1.04, -0.02, 0.01, -0.08, 0.03, 0.95, 1.0, 0.18, -0.11, 0.25,
    2.0,
  ]);
  return { invViewProj, prevViewProj };
}

afterEach(() => {
  setResolveWasmFallbackForTest(false);
  resetResolveWasmForTest();
});

describe('resolve/wasm reproject-kernel structure & fallback resilience', () => {
  it('stays <= 4,096 B, has 0 imports, fixed 1-page memory (0 memory.grow), and matches bytes.ts', () => {
    expect(wasmFileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmFileBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmFileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getResolveWasmRuntime();
    expect(rt).not.toBeNull();
    expect(isResolveWasmActive()).toBe(true);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);

    // Check decoded bytes match committed .wasm byte-for-byte.
    const fromB64 = Buffer.from(REPROJECT_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(fromB64, wasmFileBytes)).toBe(0);
  });

  it('decodes cleanly without globalThis.atob and degrades seamlessly when WebAssembly is missing', async () => {
    const origAtob = globalThis.atob;
    try {
      (globalThis as { atob?: typeof atob }).atob = undefined;
      vi.resetModules();
      const fresh = await import('./runtime.ts');
      fresh.resetResolveWasmForTest();
      expect(fresh.isResolveWasmActive()).toBe(true);
    } finally {
      (globalThis as { atob?: typeof atob }).atob = origAtob;
    }

    const origWasm = globalThis.WebAssembly;
    try {
      (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = undefined;
      resetResolveWasmForTest();
      expect(isResolveWasmActive()).toBe(false);

      const { invViewProj, prevViewProj } = makeTestMatrices();
      const outUv: [number, number] = [0, 0];
      expect(
        reprojectFromDepth(0.4, 0.6, 0.25, invViewProj, prevViewProj, 0.001, -0.002, outUv),
      ).toBe(true);
      const outWork: [number, number, number] = [0, 0, 0];
      toWork(1.5, 0.8, 0.2, 1.2, outWork);
      fromWork(outWork[0], outWork[1], outWork[2], 1 / 1.2, outWork);
      expect(Number.isFinite(outWork[0])).toBe(true);
      expect(halton(5, 3)).toBeCloseTo(halton(5, 3), 12);
    } finally {
      (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly = origWasm;
      resetResolveWasmForTest();
    }
  });
});

describe('resolve/wasm differential parity vs pure TS', () => {
  it('matches reprojectFromDepth & reprojectFromDepthBatch bit-for-bit across normal, sky, behind-camera, and non-finite inputs', () => {
    const { invViewProj, prevViewProj } = makeTestMatrices();
    const rng = makeDeterministicRng(0x1111_2222);
    const n = 2048; // Spans 4 x 512-item chunks in WASM arena
    const uvDepths = new Float64Array(n * 3);

    for (let i = 0; i < n; i++) {
      const uvX = i === 0 ? -0 : rng();
      const uvY = i === 1 ? -0 : rng();
      const depth = i % 17 === 0 ? 0 : i % 29 === 0 ? -10 : rng();
      uvDepths[i * 3] = uvX;
      uvDepths[i * 3 + 1] = uvY;
      uvDepths[i * 3 + 2] = depth;

      const wOut: [number, number] = [Number.NaN, Number.NaN];
      const tOut: [number, number] = [Number.NaN, Number.NaN];
      const wOk = reprojectFromDepth(
        uvX,
        uvY,
        depth,
        invViewProj,
        prevViewProj,
        0.002,
        -0.003,
        wOut,
      );
      const tOk = reprojectFromDepthTs(
        uvX,
        uvY,
        depth,
        invViewProj,
        prevViewProj,
        0.002,
        -0.003,
        tOut,
      );
      expect(wOk).toBe(tOk);
      if (tOk) {
        expect(Object.is(wOut[0], tOut[0])).toBe(true);
        expect(Object.is(wOut[1], tOut[1])).toBe(true);
      }
    }

    const wasmOut = new Float64Array(n * 3);
    const tsOut = new Float64Array(n * 3);
    const wasmValid = reprojectFromDepthBatch(
      uvDepths,
      n,
      invViewProj,
      prevViewProj,
      0.002,
      -0.003,
      wasmOut,
    );
    setResolveWasmFallbackForTest(true);
    const tsValid = reprojectFromDepthBatch(
      uvDepths,
      n,
      invViewProj,
      prevViewProj,
      0.002,
      -0.003,
      tsOut,
    );
    setResolveWasmFallbackForTest(false);

    expect(wasmValid).toBe(tsValid);
    for (let i = 0; i < n * 3; i++) {
      expect(Object.is(wasmOut[i], tsOut[i])).toBe(true);
    }
    expect(getResolveWasmRuntime()?.exports.mem.buffer.byteLength).toBe(65_536);
  });

  it('matches toWork, fromWork, cubicWeights, sampleWeight, and accumulate (scalar & multi-chunk batch)', () => {
    const rng = makeDeterministicRng(0x3333_4444);
    const n = 2500; // Spans multiple chunks in WASM arena
    const rgb = new Float64Array(n * 3);
    const fs = new Float64Array(n);
    const dists = new Float64Array(n);

    const edgeVals = [
      0,
      -0,
      0.5,
      1,
      8,
      60_000,
      1e6,
      -5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (let i = 0; i < n; i++) {
      const r = i < edgeVals.length ? (edgeVals[i] as number) : rng() * 120;
      const g = i < edgeVals.length ? (edgeVals[(i + 3) % edgeVals.length] as number) : rng() * 120;
      const b = i < edgeVals.length ? (edgeVals[(i + 7) % edgeVals.length] as number) : rng() * 120;
      rgb[i * 3] = r;
      rgb[i * 3 + 1] = g;
      rgb[i * 3 + 2] = b;

      const wWork: [number, number, number] = [0, 0, 0];
      const tWork: [number, number, number] = [0, 0, 0];
      toWork(r, g, b, 1.5, wWork);
      toWorkTs(r, g, b, 1.5, tWork);
      expect(Object.is(wWork[0], tWork[0])).toBe(true);
      expect(Object.is(wWork[1], tWork[1])).toBe(true);
      expect(Object.is(wWork[2], tWork[2])).toBe(true);

      const wLin: [number, number, number] = [0, 0, 0];
      const tLin: [number, number, number] = [0, 0, 0];
      fromWork(wWork[0], wWork[1], wWork[2], 1 / 1.5, wLin);
      fromWorkTs(tWork[0], tWork[1], tWork[2], 1 / 1.5, tLin);
      expect(Object.is(wLin[0], tLin[0])).toBe(true);
      expect(Object.is(wLin[1], tLin[1])).toBe(true);
      expect(Object.is(wLin[2], tLin[2])).toBe(true);

      const f = i === 0 ? -0 : rng();
      fs[i] = f;
      const ww: [number, number, number, number] = [0, 0, 0, 0];
      const tw: [number, number, number, number] = [0, 0, 0, 0];
      cubicWeights(f, 0.65, ww);
      cubicWeightsTs(f, 0.65, tw);
      for (let k = 0; k < 4; k++) expect(Object.is(ww[k], tw[k])).toBe(true);

      const d =
        i === 0
          ? 0
          : i === 1
            ? -0
            : i === 2
              ? Number.NaN
              : i === 3
                ? Number.POSITIVE_INFINITY
                : rng() * 8;
      dists[i] = d;
      const wSample = sampleWeight(d, 2.2);
      const tSample = sampleWeightTs(d, 2.2);
      if (tSample === 0) {
        expect(wSample).toBe(0);
      } else {
        expect(Math.abs(wSample - tSample)).toBeLessThanOrEqual(2e-15);
      }
    }

    // Check batch parity for toWorkBatch, fromWorkBatch, cubicWeightsBatch, sampleWeightBatch
    const wY = new Float64Array(n * 3);
    const tY = new Float64Array(n * 3);
    toWorkBatch(rgb, n, 1.5, wY);
    setResolveWasmFallbackForTest(true);
    toWorkBatch(rgb, n, 1.5, tY);
    setResolveWasmFallbackForTest(false);
    for (let i = 0; i < n * 3; i++) expect(Object.is(wY[i], tY[i])).toBe(true);

    const wRgb = new Float64Array(n * 3);
    const tRgb = new Float64Array(n * 3);
    fromWorkBatch(wY, n, 1 / 1.5, wRgb);
    setResolveWasmFallbackForTest(true);
    fromWorkBatch(tY, n, 1 / 1.5, tRgb);
    setResolveWasmFallbackForTest(false);
    for (let i = 0; i < n * 3; i++) expect(Object.is(wRgb[i], tRgb[i])).toBe(true);

    const wCubic = new Float64Array(n * 4);
    const tCubic = new Float64Array(n * 4);
    cubicWeightsBatch(fs, n, 0.7, wCubic);
    setResolveWasmFallbackForTest(true);
    cubicWeightsBatch(fs, n, 0.7, tCubic);
    setResolveWasmFallbackForTest(false);
    for (let i = 0; i < n * 4; i++) expect(Object.is(wCubic[i], tCubic[i])).toBe(true);

    const wWeights = new Float64Array(n);
    const tWeights = new Float64Array(n);
    sampleWeightBatch(dists, n, 2.2, wWeights);
    setResolveWasmFallbackForTest(true);
    sampleWeightBatch(dists, n, 2.2, tWeights);
    setResolveWasmFallbackForTest(false);
    for (let i = 0; i < n; i++) {
      expect(Math.abs((wWeights[i] as number) - (tWeights[i] as number))).toBeLessThanOrEqual(
        2e-15,
      );
    }
    expect(sampleWeight(0.5, 0)).toBe(1);
    expect(sampleWeight(0.5, -1)).toBe(1);
    expect(sampleWeight(Number.NaN, 2)).toBe(0);

    // accumulate parity
    const wAcc: [number] = [0];
    const tAcc: [number] = [0];
    for (const [w, s, maxW] of [
      [0, 0, 16],
      [4, 1, 16],
      [15.8, 1, 16],
      [-5, Number.NaN, 16],
    ] as const) {
      const wa = accumulate(w, s, maxW, wAcc);
      const ta = accumulateTs(w, s, maxW, tAcc);
      expect(Object.is(wa, ta)).toBe(true);
      expect(Object.is(wAcc[0], tAcc[0])).toBe(true);
    }
  });

  it('matches halton, applyJitter (with in-place aliasing), and DynamicResolution hysteresis step-for-step', () => {
    for (const base of [2, 3, 5, 7]) {
      for (const idx of [
        -3,
        -0,
        0,
        0.5,
        1,
        2,
        7,
        16,
        127,
        4096,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        const w = halton(idx, base);
        setResolveWasmFallbackForTest(true);
        const t = halton(idx, base);
        setResolveWasmFallbackForTest(false);
        expect(Object.is(w, t)).toBe(true);
      }
    }

    const { invViewProj } = makeTestMatrices();
    const wAliased = new Float64Array(invViewProj);
    const tAliased = new Float64Array(invViewProj);
    applyJitter(wAliased, 0.0025, -0.0015, wAliased);
    setResolveWasmFallbackForTest(true);
    applyJitter(tAliased, 0.0025, -0.0015, tAliased);
    setResolveWasmFallbackForTest(false);
    for (let i = 0; i < 16; i++) expect(Object.is(wAliased[i], tAliased[i])).toBe(true);

    // DynamicResolution sequence parity: GPU down-step + up-step + interval fallback
    const runSeq = (useWasm: boolean) => {
      setResolveWasmFallbackForTest(!useWasm);
      const d = new DynamicResolution({
        min: 0.5,
        max: 1.0,
        step: 0.05,
        budgetMs: 10,
        intervalFrames: 10,
        settleFrames: 2,
        minSamples: 4,
      });
      const trace: { scale: number; stat: number; down: number; up: number }[] = [];
      for (let f = 0; f < 45; f++) {
        if (f < 15) d.addGpuSample(14);
        else if (f >= 20) d.addGpuSample(3);
        const scale = d.frame(16);
        trace.push({ scale, stat: d.lastStatMs, down: d.steps[0], up: d.steps[1] });
      }
      return trace;
    };
    const wTrace = runSeq(true);
    const tTrace = runSeq(false);
    setResolveWasmFallbackForTest(false);
    expect(wTrace).toEqual(tTrace);
  });
});

describe('resolve/wasm perfkit Rule-9 budgets', () => {
  it('reprojectFromDepthBatch, toWorkBatch, and sampleWeightBatch execute within Rule-9 10x budgets', async () => {
    const { invViewProj, prevViewProj } = makeTestMatrices();
    const rng = makeDeterministicRng(0x5555_6666);
    const n = 4096;
    const uvDepths = new Float64Array(n * 3);
    const outReproj = new Float64Array(n * 3);
    const rgb = new Float64Array(n * 3);
    const outWork = new Float64Array(n * 3);
    const dists = new Float64Array(n);
    const outW = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      uvDepths[i * 3] = rng();
      uvDepths[i * 3 + 1] = rng();
      uvDepths[i * 3 + 2] = 0.05 + 0.9 * rng();
      rgb[i * 3] = rng() * 16;
      rgb[i * 3 + 1] = rng() * 16;
      rgb[i * 3 + 2] = rng() * 16;
      dists[i] = rng() * 4;
    }

    const rounds = 6;
    const realBudgetMs = 1.0; // Rule-9 10x CI limit = 10.0 ms
    const batchReps = 10;

    const reprojWasm = await measureBudget(
      () => {
        for (let r = 0; r < batchReps; r++) {
          reprojectFromDepthBatch(uvDepths, n, invViewProj, prevViewProj, 0.001, -0.001, outReproj);
        }
      },
      { rounds, warmups: 1, pauseMs: 5 },
    );
    setResolveWasmFallbackForTest(true);
    const reprojTs = await measureBudget(
      () => {
        for (let r = 0; r < batchReps; r++) {
          reprojectFromDepthBatch(uvDepths, n, invViewProj, prevViewProj, 0.001, -0.001, outReproj);
        }
      },
      { rounds, warmups: 1, pauseMs: 5 },
    );
    setResolveWasmFallbackForTest(false);

    const workWasm = await measureBudget(
      () => {
        for (let r = 0; r < batchReps; r++) {
          toWorkBatch(rgb, n, 1.5, outWork);
        }
      },
      { rounds, warmups: 1, pauseMs: 5 },
    );
    setResolveWasmFallbackForTest(true);
    const workTs = await measureBudget(
      () => {
        for (let r = 0; r < batchReps; r++) {
          toWorkBatch(rgb, n, 1.5, outWork);
        }
      },
      { rounds, warmups: 1, pauseMs: 5 },
    );
    setResolveWasmFallbackForTest(false);

    const weightWasm = await measureBudget(
      () => {
        for (let r = 0; r < batchReps; r++) {
          sampleWeightBatch(dists, n, 2.2, outW);
        }
      },
      { rounds, warmups: 1, pauseMs: 5 },
    );
    setResolveWasmFallbackForTest(true);
    const weightTs = await measureBudget(
      () => {
        for (let r = 0; r < batchReps; r++) {
          sampleWeightBatch(dists, n, 2.2, outW);
        }
      },
      { rounds, warmups: 1, pauseMs: 5 },
    );
    setResolveWasmFallbackForTest(false);

    const perBatch = (m: number) => m / batchReps;
    console.info(
      `resolve/wasm benchmarks (${n} items, runner=${reprojWasm.runnerFactor.toFixed(2)}): ` +
        `reproject=${perBatch(reprojWasm.normalisedMs).toFixed(4)}ms vs TS ${perBatch(reprojTs.normalisedMs).toFixed(4)}ms; ` +
        `toWork=${perBatch(workWasm.normalisedMs).toFixed(4)}ms vs TS ${perBatch(workTs.normalisedMs).toFixed(4)}ms; ` +
        `sampleWeight=${perBatch(weightWasm.normalisedMs).toFixed(4)}ms vs TS ${perBatch(weightTs.normalisedMs).toFixed(4)}ms`,
    );

    expect(reprojWasm.normalisedMs / batchReps).toBeLessThan(realBudgetMs * 10);
    expect(workWasm.normalisedMs / batchReps).toBeLessThan(realBudgetMs * 10);
    expect(weightWasm.normalisedMs / batchReps).toBeLessThan(realBudgetMs * 10);
  });
});
