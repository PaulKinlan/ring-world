import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyJitter,
  applyJitterBatch,
  applyJitterTs,
  buildPrevViewProj,
  buildPrevViewProjBatch,
  buildPrevViewProjTs,
  invert,
  invertBatch,
  invertTs,
  mat4,
  NEAR_M,
  transform,
  transformBatch,
  transformTs,
  viewProjection,
  viewProjectionBatch,
  viewProjectionTs,
} from '../camera.ts';
import { CAMERA_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CAMERA_WASM_MEMORY_PAGES,
  decodeBase64,
  getCameraKernel,
  MAX_BATCH_MAT4,
  MAX_BATCH_VEC4,
  MAX_SYNC_CAMERA_WASM_BYTES,
  resetCameraWasmForTest,
  setCameraWasmDisabledForTest,
} from './runtime.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectBitExactF64(
  actual: Float64Array,
  expected: Float64Array,
  len = actual.length,
): void {
  for (let i = 0; i < len; i++) {
    expect(Object.is(actual[i], expected[i])).toBe(true);
  }
}

describe('frame/camera WASM kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetCameraWasmForTest();
  });

  it('binary matches disk, stays <= 4,096 B, has 0 imports and static memory', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(dir, 'camera-kernel.wasm')));
    const decoded = decodeBase64(CAMERA_KERNEL_WASM_B64);

    expect(decoded.byteLength).toBe(diskBytes.byteLength);
    expect(Buffer.compare(decoded, diskBytes)).toBe(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(MAX_SYNC_CAMERA_WASM_BYTES);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const kernel = getCameraKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(decoded.byteLength);
    expect(kernel?.exports.mem.buffer.byteLength).toBe(CAMERA_WASM_MEMORY_PAGES * 65536);
  });

  it('falls back cleanly when WebAssembly is undefined or compilation fails', () => {
    resetCameraWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getCameraKernel()).toBeNull();

    const vpWasmDisabled = mat4();
    const vpRef = mat4();
    viewProjection(0.4, -0.25, 1.1, 16 / 9, vpWasmDisabled);
    viewProjectionTs(0.4, -0.25, 1.1, 16 / 9, vpRef);
    expectBitExactF64(vpWasmDisabled, vpRef);

    const invOut = mat4();
    expect(invert(vpWasmDisabled, invOut)).toBe(true);

    const batchSrc = new Float64Array(16 * 3);
    const batchOut = new Float64Array(16 * 3);
    for (let i = 0; i < 3; i++) {
      batchSrc.set(vpRef, i * 16);
    }
    const ok = new Uint8Array(3);
    expect(invertBatch(batchSrc, batchOut, ok, 3)).toBe(3);
    expect(Array.from(ok)).toEqual([1, 1, 1]);
  });

  it('matches viewProjectionTs across full angular/fov/aspect sweeps and edge guards', () => {
    const kernel = getCameraKernel();
    expect(kernel).not.toBeNull();

    const rng = mulberry32(0xc0ffee01);
    const edgeCases: [number, number, number, number][] = [
      [0, 0, 1.2, 16 / 9],
      [-0, -0, 0.001, 1],
      [Math.PI, Math.PI / 2, Math.PI - 0.001, 0.5],
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, 0],
      [Number.NEGATIVE_INFINITY, -0.5, -1, -2],
      [1e7 + 0.125, -1e7 - 0.25, 1.4, Number.POSITIVE_INFINITY],
    ];
    for (let i = 0; i < 300; i++) {
      edgeCases.push([(rng() - 0.5) * 400, (rng() - 0.5) * 400, rng() * 3.5, 0.2 + rng() * 3.5]);
    }

    const outWasm = mat4();
    const outTs = mat4();
    let maxErr = 0;
    for (const [yaw, pitch, fovY, aspect] of edgeCases) {
      viewProjection(yaw, pitch, fovY, aspect, outWasm);
      viewProjectionTs(yaw, pitch, fovY, aspect, outTs);
      expect(outWasm[14]).toBe(NEAR_M);
      for (let i = 0; i < 16; i++) {
        const w = outWasm[i] ?? Number.NaN;
        const t = outTs[i] ?? Number.NaN;
        expect(Number.isFinite(w)).toBe(Number.isFinite(t));
        const err = Math.abs(w - t);
        if (err > maxErr) maxErr = err;
        expect(err).toBeLessThanOrEqual(1e-12);
      }
    }
    expect(maxErr).toBeLessThanOrEqual(1e-12);
  });

  it('matches invertTs bit-for-bit, preserves untouched out on failure, and handles aliasing', () => {
    const rng = mulberry32(0x1234abcd);
    const m = mat4();
    const outWasm = mat4();
    const outTs = mat4();

    for (let s = 0; s < 200; s++) {
      for (let i = 0; i < 16; i++) {
        m[i] = (rng() - 0.5) * 20;
      }
      const okWasm = invert(m, outWasm);
      const okTs = invertTs(m, outTs);
      expect(okWasm).toBe(okTs);
      if (okWasm) {
        expectBitExactF64(outWasm, outTs);
        // In-place aliasing: out === m
        const alias = new Float64Array(m);
        expect(invert(alias, alias)).toBe(true);
        expectBitExactF64(alias, outTs);
      }
    }

    // Singular, subnormal det, and cofactor overflow leave `out` untouched.
    const sentinel = new Float64Array(16).fill(42.5);
    const subnormal = mat4();
    subnormal[0] = 1e-100;
    subnormal[5] = 1e-100;
    subnormal[10] = 1e-100;
    subnormal[15] = 1e-100;
    expect(invert(subnormal, sentinel)).toBe(false);
    expect(sentinel.every((v) => v === 42.5)).toBe(true);

    const overflow = mat4();
    overflow[0] = 1e150;
    overflow[5] = 1e150;
    overflow[10] = 1e150;
    overflow[15] = 1e-150;
    expect(invert(overflow, sentinel)).toBe(false);
    expect(sentinel.every((v) => v === 42.5)).toBe(true);

    const hasNaN = new Float64Array(16).fill(1);
    hasNaN[7] = Number.NaN;
    expect(invert(hasNaN, sentinel)).toBe(false);
    expect(sentinel.every((v) => v === 42.5)).toBe(true);
  });

  it('matches transformTs and applyJitterTs bit-for-bit including aliasing and non-finite inputs', () => {
    const rng = mulberry32(0x99887766);
    const m = mat4();
    const vecWasm = new Float64Array(4);
    const vecTs = new Float64Array(4);
    const jWasm = mat4();
    const jTs = mat4();

    for (let s = 0; s < 100; s++) {
      for (let i = 0; i < 16; i++) m[i] = (rng() - 0.5) * 100;
      const x = (rng() - 0.5) * 100;
      const y = (rng() - 0.5) * 100;
      const z = (rng() - 0.5) * 100;
      const w = (rng() - 0.5) * 10;
      transform(m, x, y, z, w, vecWasm);
      transformTs(m, x, y, z, w, vecTs);
      expectBitExactF64(vecWasm, vecTs);

      const jx = s % 10 === 0 ? Number.NaN : (rng() - 0.5) * 0.01;
      const jy = s % 15 === 0 ? Number.POSITIVE_INFINITY : (rng() - 0.5) * 0.01;
      applyJitter(m, jx, jy, jWasm);
      applyJitterTs(m, jx, jy, jTs);
      expectBitExactF64(jWasm, jTs);

      const aliased = new Float64Array(m);
      applyJitter(aliased, jx, jy, aliased);
      expectBitExactF64(aliased, jTs);
    }
  });

  it('matches buildPrevViewProjTs across ring radii, Taylor regime, overflow guards, and aliasing', () => {
    const prev = mat4();
    const outWasm = mat4();
    const outTs = mat4();

    const cases: [number, number, number, number, number, number][] = [
      [0, 0, 0, Number.POSITIVE_INFINITY, 0, 0],
      [12.5, -3.25, 7.5, Number.POSITIVE_INFINITY, 100, 1],
      [0.01, 0.02, -0.03, 9.6e11, 500, 2],
      [500, -12, 34, 1e4, 250, 3],
      [1e308, 1, 2, 1, 0, 4],
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e5, Number.NaN, 5],
      [5e9, 1, -2, 1000, 10, 6], // dTheta = 5e6 -> triggers exact TS fallback cleanly
    ];
    for (const [dx, dy, dz, R, curH, idx] of cases) {
      viewProjection(0.3 + idx * 0.2, -0.15, 1.15, 1.77, prev);
      buildPrevViewProj(prev, dx, dy, dz, outWasm, R, curH);
      buildPrevViewProjTs(prev, dx, dy, dz, outTs, R, curH);
      for (let i = 0; i < 16; i++) {
        expect(Math.abs((outWasm[i] ?? 0) - (outTs[i] ?? 0))).toBeLessThanOrEqual(1e-13);
      }

      const aliased = new Float64Array(prev);
      buildPrevViewProj(aliased, dx, dy, dz, aliased, R, curH);
      for (let i = 0; i < 16; i++) {
        expect(Math.abs((aliased[i] ?? 0) - (outTs[i] ?? 0))).toBeLessThanOrEqual(1e-13);
      }
    }
  });

  it('executes chunked multi-chunk batch entry points identically to TS', () => {
    const count = MAX_BATCH_MAT4 + 47; // forces > 1 WASM chunk
    const rng = mulberry32(0x55aa3311);
    const yaws = new Float64Array(count);
    const pitches = new Float64Array(count);
    const fovs = new Float64Array(count);
    const aspects = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      yaws[i] = i === 13 ? 2e6 : (rng() - 0.5) * 10;
      pitches[i] = (rng() - 0.5) * 2.5;
      fovs[i] = 0.5 + rng() * 1.5;
      aspects[i] = 0.8 + rng() * 1.5;
    }

    const vpWasm = new Float64Array(count * 16);
    const vpTs = new Float64Array(count * 16);
    viewProjectionBatch(yaws, pitches, fovs, aspects, vpWasm, count);
    setCameraWasmDisabledForTest(true);
    viewProjectionBatch(yaws, pitches, fovs, aspects, vpTs, count);
    setCameraWasmDisabledForTest(false);
    for (let i = 0; i < vpWasm.length; i++) {
      expect(Math.abs((vpWasm[i] ?? 0) - (vpTs[i] ?? 0))).toBeLessThanOrEqual(1e-12);
    }

    // Include one singular matrix inside invertBatch and verify sentinel preservation + status bits.
    const invSrc = new Float64Array(vpTs);
    invSrc.fill(0, 17 * 16, 18 * 16);
    const invWasm = new Float64Array(count * 16).fill(-999);
    const invTsOut = new Float64Array(count * 16).fill(-999);
    const okWasm = new Uint8Array(count);
    const okTs = new Uint8Array(count);
    const nWasm = invertBatch(invSrc, invWasm, okWasm, count);
    setCameraWasmDisabledForTest(true);
    const nTs = invertBatch(invSrc, invTsOut, okTs, count);
    setCameraWasmDisabledForTest(false);
    expect(nWasm).toBe(count - 1);
    expect(nTs).toBe(nWasm);
    expect(Array.from(okWasm)).toEqual(Array.from(okTs));
    expect(okWasm[17]).toBe(0);
    expect(invWasm.subarray(17 * 16, 18 * 16).every((v) => v === -999)).toBe(true);
    expectBitExactF64(invWasm, invTsOut);

    // transformBatch across > MAX_BATCH_VEC4 vec4s
    const vecCount = MAX_BATCH_VEC4 + 123;
    const vecIn = new Float64Array(vecCount * 4);
    for (let i = 0; i < vecIn.length; i++) vecIn[i] = (rng() - 0.5) * 100;
    const vecWasm = new Float64Array(vecCount * 4);
    const vecTs = new Float64Array(vecCount * 4);
    const mat = vpTs.subarray(0, 16);
    transformBatch(mat, vecIn, vecWasm, vecCount);
    setCameraWasmDisabledForTest(true);
    transformBatch(mat, vecIn, vecTs, vecCount);
    setCameraWasmDisabledForTest(false);
    expectBitExactF64(vecWasm, vecTs);

    // applyJitterBatch + buildPrevViewProjBatch
    const jitWasm = new Float64Array(count * 16);
    const jitTs = new Float64Array(count * 16);
    applyJitterBatch(vpTs, 0.002, -0.003, jitWasm, count);
    setCameraWasmDisabledForTest(true);
    applyJitterBatch(vpTs, 0.002, -0.003, jitTs, count);
    setCameraWasmDisabledForTest(false);
    expectBitExactF64(jitWasm, jitTs);

    const deltas = new Float64Array(count * 5);
    for (let i = 0; i < count; i++) {
      deltas[i * 5] = i === 9 ? 5e9 : (rng() - 0.5) * 20;
      deltas[i * 5 + 1] = (rng() - 0.5) * 5;
      deltas[i * 5 + 2] = (rng() - 0.5) * 10;
      deltas[i * 5 + 3] = i === 9 ? 1000 : i % 7 === 0 ? Number.POSITIVE_INFINITY : 1e6;
      deltas[i * 5 + 4] = rng() * 50;
    }
    const prevWasm = new Float64Array(count * 16);
    const prevTs = new Float64Array(count * 16);
    buildPrevViewProjBatch(vpTs, deltas, prevWasm, count);
    setCameraWasmDisabledForTest(true);
    buildPrevViewProjBatch(vpTs, deltas, prevTs, count);
    setCameraWasmDisabledForTest(false);
    for (let i = 0; i < prevWasm.length; i++) {
      expect(Math.abs((prevWasm[i] ?? 0) - (prevTs[i] ?? 0))).toBeLessThanOrEqual(1e-13);
    }
  });

  it('meets @arcward/perfkit wall-clock budgets for scalar and batch pipelines', async () => {
    const count = MAX_BATCH_MAT4;
    const vecCount = MAX_BATCH_VEC4;
    const rng = mulberry32(0xf00dbabe);
    const yaws = new Float64Array(count);
    const pitches = new Float64Array(count);
    const fovs = new Float64Array(count);
    const aspects = new Float64Array(count);
    const deltas = new Float64Array(count * 5);
    const outMats = new Float64Array(count * 16);
    const invMats = new Float64Array(count * 16);
    const vecsIn = new Float64Array(vecCount * 4);
    const vecsOut = new Float64Array(vecCount * 4);
    for (let i = 0; i < count; i++) {
      yaws[i] = (rng() - 0.5) * 6;
      pitches[i] = (rng() - 0.5) * 2;
      fovs[i] = 1.1;
      aspects[i] = 16 / 9;
      deltas[i * 5] = 0.5;
      deltas[i * 5 + 1] = -0.1;
      deltas[i * 5 + 2] = 0.2;
      deltas[i * 5 + 3] = 1e6;
      deltas[i * 5 + 4] = 12;
    }
    for (let i = 0; i < vecsIn.length; i++) vecsIn[i] = rng() - 0.5;

    const scalarMatA = mat4();
    const scalarMatB = mat4();
    const scalarVec = new Float64Array(4);

    // Real scalar pipeline budget (500 frames * viewProjection+invert+applyJitter+buildPrevViewProj+transform): 2 ms
    setCameraWasmDisabledForTest(false);
    const scalarWasm = await measureBudget(
      () => {
        for (let i = 0; i < 500; i++) {
          viewProjection(0.3 + i * 0.001, -0.2, 1.2, 16 / 9, scalarMatA);
          invert(scalarMatA, scalarMatB);
          applyJitter(scalarMatA, 0.001, -0.001, scalarMatB);
          buildPrevViewProj(scalarMatA, 0.5, -0.1, 0.2, scalarMatB, 1e6, 12);
          transform(scalarMatA, 1, 2, 3, 1, scalarVec);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setCameraWasmDisabledForTest(true);
    const scalarTs = await measureBudget(
      () => {
        for (let i = 0; i < 500; i++) {
          viewProjection(0.3 + i * 0.001, -0.2, 1.2, 16 / 9, scalarMatA);
          invert(scalarMatA, scalarMatB);
          applyJitter(scalarMatA, 0.001, -0.001, scalarMatB);
          buildPrevViewProj(scalarMatA, 0.5, -0.1, 0.2, scalarMatB, 1e6, 12);
          transform(scalarMatA, 1, 2, 3, 1, scalarVec);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    // Real batch pipeline budget (8 * 256-matrix pipeline + 1024-vec4 transform): 2 ms
    setCameraWasmDisabledForTest(false);
    const batchWasm = await measureBudget(
      () => {
        for (let r = 0; r < 8; r++) {
          viewProjectionBatch(yaws, pitches, fovs, aspects, outMats, count);
          invertBatch(outMats, invMats, undefined, count);
          applyJitterBatch(outMats, 0.001, -0.001, invMats, count);
          buildPrevViewProjBatch(outMats, deltas, invMats, count);
          transformBatch(outMats.subarray(0, 16), vecsIn, vecsOut, vecCount);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setCameraWasmDisabledForTest(true);
    const batchTs = await measureBudget(
      () => {
        for (let r = 0; r < 8; r++) {
          viewProjectionBatch(yaws, pitches, fovs, aspects, outMats, count);
          invertBatch(outMats, invMats, undefined, count);
          applyJitterBatch(outMats, 0.001, -0.001, invMats, count);
          buildPrevViewProjBatch(outMats, deltas, invMats, count);
          transformBatch(outMats.subarray(0, 16), vecsIn, vecsOut, vecCount);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setCameraWasmDisabledForTest(false);

    const scalarSpeedup = scalarTs.normalisedMs / Math.max(scalarWasm.normalisedMs, 1e-6);
    const batchSpeedup = batchTs.normalisedMs / Math.max(batchWasm.normalisedMs, 1e-6);
    console.info(
      `camera WASM scalar: ${scalarWasm.ms.toFixed(3)}ms (norm=${scalarWasm.normalisedMs.toFixed(3)}ms vs TS ${scalarTs.normalisedMs.toFixed(3)}ms, ${scalarSpeedup.toFixed(2)}x) | ` +
        `batch: ${batchWasm.ms.toFixed(3)}ms (norm=${batchWasm.normalisedMs.toFixed(3)}ms vs TS ${batchTs.normalisedMs.toFixed(3)}ms, ${batchSpeedup.toFixed(2)}x)`,
    );

    // AGENTS.md Rule 9: assert constant 10x upper bound against real 2 ms budget (no relative speedup ratio assertions).
    expect(scalarWasm.normalisedMs).toBeLessThan(2 * 10);
    expect(batchWasm.normalisedMs).toBeLessThan(2 * 10);
  });
});
