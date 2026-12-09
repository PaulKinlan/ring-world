// Differential parity, static-memory/B64_LUT/fallback invariants, and Rule-9 measureBudget
// verification for packages/render/src/vegetation-look/wasm/veg-kernel.wat (#162, #736).
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { foliageClumpDetail, foliageClumpDetailTs } from '../foliage.ts';
import {
  DEFAULT_WIND,
  type Vec3Tuple,
  type WindUniform,
  windAt,
  windAtTs,
  windBladeDisplacement,
  windOffset,
  windOffsetTs,
  windTreeDisplacement,
  windTreeDisplacementTs,
} from '../wind.ts';
import {
  foliageClumpDetailBatchWasm,
  getVegKernelWasmBytes,
  getVegKernelWasmModule,
  isVegWasmAvailable,
  resetVegWasmRuntimeForTest,
  setVegWasmForceFallbackForTest,
  windAtBatchWasm,
  windTreeDisplacementBatchWasm,
} from './runtime.ts';

function assertVec3Close(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  label: string,
  tol = 1e-13,
): void {
  expect(Math.abs(a[0] - b[0]), `${label}[0]`).toBeLessThanOrEqual(tol);
  expect(Math.abs(a[1] - b[1]), `${label}[1]`).toBeLessThanOrEqual(tol);
  expect(Math.abs(a[2] - b[2]), `${label}[2]`).toBeLessThanOrEqual(tol);
}

describe('render vegetation-look WAT/WASM kernel', () => {
  it('ships <= 4,096 B zero-import static-memory WASM with atob-free B64_LUT decode and WebAssembly === undefined TS fallback', () => {
    resetVegWasmRuntimeForTest();
    try {
      vi.stubGlobal('atob', undefined);
      const bytes = getVegKernelWasmBytes();
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(bytes.byteLength).toBeLessThanOrEqual(4096);
      expect(WebAssembly.validate(bytes)).toBe(true);

      const mod = getVegKernelWasmModule();
      expect(mod).toBeInstanceOf(WebAssembly.Module);
      if (mod) {
        expect(WebAssembly.Module.imports(mod)).toEqual([]);
      }
      expect(isVegWasmAvailable()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }

    // Verify cold-boot pure-TS fallback when global WebAssembly is unavailable.
    resetVegWasmRuntimeForTest();
    try {
      vi.stubGlobal('WebAssembly', undefined);
      expect(getVegKernelWasmModule()).toBeNull();
      expect(isVegWasmAvailable()).toBe(false);

      const clump = foliageClumpDetail(
        [0.18, 0.42, 0.14],
        [0, 0.2, 0.98],
        [12.3, -4.5, 6.7],
        0.6,
        0.35,
        22,
      );
      const clumpRef = foliageClumpDetailTs(
        [0.18, 0.42, 0.14],
        [0, 0.2, 0.98],
        [12.3, -4.5, 6.7],
        0.6,
        0.35,
        22,
      );
      expect(clump).toEqual(clumpRef);

      const w = windAt(100, -50, DEFAULT_WIND);
      expect(w).toEqual(windAtTs(100, -50, DEFAULT_WIND));

      const tree = windTreeDisplacement(100, -50, 0.5, -0.3, 6.0, 0.85, 1.0, 1.2, DEFAULT_WIND);
      expect(tree).toEqual(
        windTreeDisplacementTs(100, -50, 0.5, -0.3, 6.0, 0.85, 1.0, 1.2, DEFAULT_WIND),
      );
    } finally {
      vi.unstubAllGlobals();
      resetVegWasmRuntimeForTest();
    }
    expect(isVegWasmAvailable()).toBe(true);
  });

  it('matches pure-TS foliageClumpDetail, windAt, windOffset, windTreeDisplacement, and windBladeDisplacement across edge cases & >512 batches', () => {
    // 1. Scalar foliageClumpDetail parity (normal, seasonal tint, far fade, -0, NaN, Infinity, 1e200 normal).
    const clumpCases = [
      {
        a: [0.22, 0.48, 0.15] as const,
        n: [0.1, -0.2, 0.97] as const,
        p: [3.2, -17.4, 8.9] as const,
        tint: 0.75,
        th: 0.35,
        d: 12,
      },
      {
        a: [0.45, 0.31, 0.08] as const,
        n: [0, 0, 1] as const,
        p: [63.9, -64.1, 128.25] as const,
        tint: 1.0,
        th: 0.6,
        d: 80,
      },
      {
        a: [0.2, 0.4, 0.1] as const,
        n: [1e200, 0, 0] as const,
        p: [1, 2, 3] as const,
        tint: 0.2,
        th: 0.5,
        d: 300,
      },
      {
        a: [-0, -0.5, Number.NaN] as const,
        n: [Number.NaN, 0, 1] as const,
        p: [Number.POSITIVE_INFINITY, -0, Number.NaN] as const,
        tint: Number.NaN,
        th: Number.POSITIVE_INFINITY,
        d: 20,
      },
      {
        a: [0.1, 0.3, 0.1] as const,
        n: [0, 0, 1] as const,
        p: [0, 0, 0] as const,
        tint: 0.5,
        th: 0.4,
        d: Number.NaN,
      },
    ];
    for (const c of clumpCases) {
      const w = foliageClumpDetail(c.a, c.n, c.p, c.tint, c.th, c.d);
      const t = foliageClumpDetailTs(c.a, c.n, c.p, c.tint, c.th, c.d);
      assertVec3Close(w.albedo, t.albedo, 'clump.albedo', 1e-14);
      assertVec3Close(w.normal, t.normal, 'clump.normal', 1e-14);
      expect(Math.abs(w.clump - t.clump)).toBeLessThanOrEqual(1e-14);
      expect(Math.abs(w.thickness - t.thickness)).toBeLessThanOrEqual(1e-14);
    }

    // 2. Scalar windAt / windOffset / windTreeDisplacement / windBladeDisplacement parity incl. seams, -0, NaN, 1e308, large phase.
    const winds: readonly WindUniform[] = [
      DEFAULT_WIND,
      [0, 0, 0, 12],
      [11.5, -4.2, 0.92, 43_200.5],
      [Number.NaN, 2, 0.5, 1],
      [4, 2, Number.POSITIVE_INFINITY, Number.NaN],
      [1e200, 0, 0.5, 1],
      [1e308, 0, 1, 1],
    ];
    const coords = [
      [0, 0, 2, 0.2, 0.5],
      [-0, -0, -0, 0.0, -0],
      [1023.9, -1024.1, 8.5, 0.35, 2.3],
      [Number.NaN, Number.POSITIVE_INFINITY, 4, 0.2, 2e9],
      [15, 25, 6, 0.1, 1e308],
    ] as const;

    for (const wind of winds) {
      for (const [s, u, h, stiff, phase] of coords) {
        assertVec3Close(windAt(s, u, wind), windAtTs(s, u, wind), 'windAt', 1e-13);
        assertVec3Close(
          windOffset(s, u, h, stiff, phase, wind),
          windOffsetTs(s, u, h, stiff, phase, wind),
          'windOffset',
          1e-13,
        );
        assertVec3Close(
          windTreeDisplacement(s, u, 1.1, -0.6, h, 0.85, 1.0, phase, wind),
          windTreeDisplacementTs(s, u, 1.1, -0.6, h, 0.85, 1.0, phase, wind),
          'windTree',
          1e-13,
        );
        try {
          setVegWasmForceFallbackForTest(false);
          const bladeW = windBladeDisplacement(s, u, 0.75, 0.9, 0.8, phase, wind);
          setVegWasmForceFallbackForTest(true);
          const bladeT = windBladeDisplacement(s, u, 0.75, 0.9, 0.8, phase, wind);
          assertVec3Close(bladeW, bladeT, 'windBlade', 1e-13);
        } finally {
          setVegWasmForceFallbackForTest(false);
        }
      }
    }

    // 2b. Mode isolation & stiffness edge cases (negative/NaN isLeaf must keep windTree bend=sway*sqrt(sway)).
    for (const stiff of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -0.5,
      0,
      1,
      1.5,
    ]) {
      assertVec3Close(
        windOffset(12.5, -8.3, 4.2, stiff, 0.9, DEFAULT_WIND),
        windOffsetTs(12.5, -8.3, 4.2, stiff, 0.9, DEFAULT_WIND),
        `windOffset(stiff=${String(stiff)})`,
        1e-13,
      );
    }
    for (const isLeaf of [-1, -0, 0, Number.NaN, Number.POSITIVE_INFINITY, 0.5, 2]) {
      assertVec3Close(
        windTreeDisplacement(12.5, -8.3, 0.7, -0.4, 5.5, 0.64, isLeaf, 0.9, DEFAULT_WIND),
        windTreeDisplacementTs(12.5, -8.3, 0.7, -0.4, 5.5, 0.64, isLeaf, 0.9, DEFAULT_WIND),
        `windTree(isLeaf=${String(isLeaf)})`,
        1e-13,
      );
    }

    // 3. Chunked batches (> 512 static arena boundary -> 1,037 items).
    const count = 1037;
    const clumpIn = new Float64Array(count * 12);
    const clumpOut = new Float64Array(count * 8);
    const suIn = new Float64Array(count * 2);
    const windOut = new Float64Array(count * 3);
    const treeIn = new Float64Array(count * 8);
    const treeOut = new Float64Array(count * 3);

    for (let i = 0; i < count; i++) {
      const cb = i * 12;
      clumpIn[cb] = 0.18 + (i % 5) * 0.04;
      clumpIn[cb + 1] = 0.38 + (i % 7) * 0.03;
      clumpIn[cb + 2] = 0.12 + (i % 3) * 0.02;
      clumpIn[cb + 3] = ((i % 9) - 4) * 0.1;
      clumpIn[cb + 4] = ((i % 5) - 2) * 0.1;
      clumpIn[cb + 5] = 0.95;
      clumpIn[cb + 6] = i * 1.73 - 500;
      clumpIn[cb + 7] = i * 2.11 - 400;
      clumpIn[cb + 8] = (i % 40) * 0.65;
      clumpIn[cb + 9] = (i % 10) * 0.1;
      clumpIn[cb + 10] = 0.3 + (i % 5) * 0.1;
      clumpIn[cb + 11] = (i % 250) + 1;

      suIn[i * 2] = i * 3.7 - 200;
      suIn[i * 2 + 1] = i * 2.9 - 300;

      const tb = i * 8;
      treeIn[tb] = suIn[i * 2] as number;
      treeIn[tb + 1] = suIn[i * 2 + 1] as number;
      treeIn[tb + 2] = ((i % 7) - 3) * 0.4;
      treeIn[tb + 3] = ((i % 5) - 2) * 0.4;
      treeIn[tb + 4] = 2 + (i % 12);
      treeIn[tb + 5] = (i % 10) * 0.1;
      treeIn[tb + 6] = i % 2 === 0 ? 1 : 0;
      treeIn[tb + 7] = i === 777 ? 2e9 : (i % 20) * 0.3;
    }

    const wUniform: WindUniform = [6.4, -2.3, 0.78, 19.25];
    expect(foliageClumpDetailBatchWasm(clumpIn, 0, clumpOut)).toBe(false);
    expect(foliageClumpDetailBatchWasm(clumpIn.subarray(0, 8), 1, clumpOut)).toBe(false);
    expect(windAtBatchWasm(suIn.subarray(0, 1), wUniform, 1, windOut)).toBe(false);
    expect(windTreeDisplacementBatchWasm(treeIn.subarray(0, 4), wUniform, 1, treeOut)).toBe(false);
    // Without fallbackFn, a batch containing a |phase| >= 1e9 item (idx 777) returns false cleanly.
    expect(windTreeDisplacementBatchWasm(treeIn, wUniform, count, treeOut)).toBe(false);

    expect(foliageClumpDetailBatchWasm(clumpIn, count, clumpOut)).toBe(true);
    expect(windAtBatchWasm(suIn, wUniform, count, windOut)).toBe(true);
    expect(
      windTreeDisplacementBatchWasm(treeIn, wUniform, count, treeOut, windTreeDisplacementTs),
    ).toBe(true);

    const scratch: Vec3Tuple = [0, 0, 0];
    for (const idx of [0, 1, 511, 512, 777, count - 1]) {
      const cb = idx * 12;
      const refC = foliageClumpDetailTs(
        [clumpIn[cb] as number, clumpIn[cb + 1] as number, clumpIn[cb + 2] as number],
        [clumpIn[cb + 3] as number, clumpIn[cb + 4] as number, clumpIn[cb + 5] as number],
        [clumpIn[cb + 6] as number, clumpIn[cb + 7] as number, clumpIn[cb + 8] as number],
        clumpIn[cb + 9] as number,
        clumpIn[cb + 10] as number,
        clumpIn[cb + 11] as number,
      );
      const ob = idx * 8;
      assertVec3Close(
        [clumpOut[ob] as number, clumpOut[ob + 1] as number, clumpOut[ob + 2] as number],
        refC.albedo,
        `batchClump[${idx}].a`,
        1e-14,
      );
      assertVec3Close(
        [clumpOut[ob + 3] as number, clumpOut[ob + 4] as number, clumpOut[ob + 5] as number],
        refC.normal,
        `batchClump[${idx}].n`,
        1e-14,
      );
      expect(Math.abs((clumpOut[ob + 6] as number) - refC.clump)).toBeLessThanOrEqual(1e-14);
      expect(Math.abs((clumpOut[ob + 7] as number) - refC.thickness)).toBeLessThanOrEqual(1e-14);

      windAtTs(suIn[idx * 2] as number, suIn[idx * 2 + 1] as number, wUniform, scratch);
      assertVec3Close(
        [
          windOut[idx * 3] as number,
          windOut[idx * 3 + 1] as number,
          windOut[idx * 3 + 2] as number,
        ],
        scratch,
        `batchWind[${idx}]`,
        1e-13,
      );

      const tb = idx * 8;
      windTreeDisplacementTs(
        treeIn[tb] as number,
        treeIn[tb + 1] as number,
        treeIn[tb + 2] as number,
        treeIn[tb + 3] as number,
        treeIn[tb + 4] as number,
        treeIn[tb + 5] as number,
        treeIn[tb + 6] as number,
        treeIn[tb + 7] as number,
        wUniform,
        scratch,
      );
      assertVec3Close(
        [
          treeOut[idx * 3] as number,
          treeOut[idx * 3 + 1] as number,
          treeOut[idx * 3 + 2] as number,
        ],
        scratch,
        `batchTree[${idx}]`,
        1e-13,
      );
    }
  });

  it('meets Rule-9 measureBudget caps and prints WASM vs Pure-TS speedups for 512-item batches', async () => {
    const N = 512;
    const clumpIn = new Float64Array(N * 12);
    const clumpOut = new Float64Array(N * 8);
    const suIn = new Float64Array(N * 2);
    const windOut = new Float64Array(N * 3);
    const treeIn = new Float64Array(N * 8);
    const treeOut = new Float64Array(N * 3);
    const wind: WindUniform = [6.4, -2.3, 0.78, 19.25];
    for (let i = 0; i < N; i++) {
      const cb = i * 12;
      clumpIn[cb] = 0.22;
      clumpIn[cb + 1] = 0.46;
      clumpIn[cb + 2] = 0.14;
      clumpIn[cb + 3] = 0.1;
      clumpIn[cb + 4] = -0.15;
      clumpIn[cb + 5] = 0.98;
      clumpIn[cb + 6] = i * 1.1;
      clumpIn[cb + 7] = i * 0.9;
      clumpIn[cb + 8] = 4.5;
      clumpIn[cb + 9] = 0.5;
      clumpIn[cb + 10] = 0.35;
      clumpIn[cb + 11] = 18;

      suIn[i * 2] = i * 2.5;
      suIn[i * 2 + 1] = i * 1.7 - 120;

      const tb = i * 8;
      treeIn[tb] = suIn[i * 2] as number;
      treeIn[tb + 1] = suIn[i * 2 + 1] as number;
      treeIn[tb + 2] = 0.6;
      treeIn[tb + 3] = -0.4;
      treeIn[tb + 4] = 7.2;
      treeIn[tb + 5] = 0.85;
      treeIn[tb + 6] = 1.0;
      treeIn[tb + 7] = i * 0.2;
    }

    const scratch: Vec3Tuple = [0, 0, 0];
    let sink = 0;

    const mClumpTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          const b = i * 12;
          const r = foliageClumpDetailTs(
            [clumpIn[b] as number, clumpIn[b + 1] as number, clumpIn[b + 2] as number],
            [clumpIn[b + 3] as number, clumpIn[b + 4] as number, clumpIn[b + 5] as number],
            [clumpIn[b + 6] as number, clumpIn[b + 7] as number, clumpIn[b + 8] as number],
            clumpIn[b + 9] as number,
            clumpIn[b + 10] as number,
            clumpIn[b + 11] as number,
          );
          sink += r.clump;
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mClumpWasm = await measureBudget(
      () => {
        if (!foliageClumpDetailBatchWasm(clumpIn, N, clumpOut)) {
          throw new Error('WASM clumpBatch unexpectedly unavailable');
        }
        sink += clumpOut[6] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    const mWindTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          windAtTs(suIn[i * 2] as number, suIn[i * 2 + 1] as number, wind, scratch);
          sink += scratch[2];
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mWindWasm = await measureBudget(
      () => {
        if (!windAtBatchWasm(suIn, wind, N, windOut)) {
          throw new Error('WASM windAtBatch unexpectedly unavailable');
        }
        sink += windOut[2] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    const mTreeTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          const b = i * 8;
          windTreeDisplacementTs(
            treeIn[b] as number,
            treeIn[b + 1] as number,
            treeIn[b + 2] as number,
            treeIn[b + 3] as number,
            treeIn[b + 4] as number,
            treeIn[b + 5] as number,
            treeIn[b + 6] as number,
            treeIn[b + 7] as number,
            wind,
            scratch,
          );
          sink += scratch[0];
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    const mTreeWasm = await measureBudget(
      () => {
        if (!windTreeDisplacementBatchWasm(treeIn, wind, N, treeOut, windTreeDisplacementTs)) {
          throw new Error('WASM windTreeBatch unexpectedly unavailable');
        }
        sink += treeOut[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    console.info(
      `[veg-wasm] clumpBatch(512): wasm=${mClumpWasm.normalisedMs.toFixed(4)} ms vs ts=${mClumpTs.normalisedMs.toFixed(4)} ms (${(mClumpTs.normalisedMs / Math.max(mClumpWasm.normalisedMs, 1e-9)).toFixed(2)}x, factor=${mClumpWasm.runnerFactor.toFixed(2)})`,
    );
    console.info(
      `[veg-wasm] windAtBatch(512): wasm=${mWindWasm.normalisedMs.toFixed(4)} ms vs ts=${mWindTs.normalisedMs.toFixed(4)} ms (${(mWindTs.normalisedMs / Math.max(mWindWasm.normalisedMs, 1e-9)).toFixed(2)}x, factor=${mWindWasm.runnerFactor.toFixed(2)})`,
    );
    console.info(
      `[veg-wasm] windTreeBatch(512): wasm=${mTreeWasm.normalisedMs.toFixed(4)} ms vs ts=${mTreeTs.normalisedMs.toFixed(4)} ms (${(mTreeTs.normalisedMs / Math.max(mTreeWasm.normalisedMs, 1e-9)).toFixed(2)}x, factor=${mTreeWasm.runnerFactor.toFixed(2)})`,
    );

    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: <= 0.35 ms for 512-item foliageClumpDetailBatch (CI 10x cap = 3.5 ms per AGENTS.md rule 9).
    expect(mClumpWasm.normalisedMs).toBeLessThan(3.5);
    // Real budget: <= 0.15 ms for 512-item windAtBatch (CI 10x cap = 1.5 ms per AGENTS.md rule 9).
    expect(mWindWasm.normalisedMs).toBeLessThan(1.5);
    // Real budget: <= 0.25 ms for 512-item windTreeBatch (CI 10x cap = 2.5 ms per AGENTS.md rule 9).
    expect(mTreeWasm.normalisedMs).toBeLessThan(2.5);
  });
});
