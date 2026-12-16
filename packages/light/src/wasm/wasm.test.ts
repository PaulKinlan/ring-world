/// <reference types="node" />
// Zero-ULP WAT/WASM parity, binary size, TS fallback, and measureBudget tests (#1599).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIGHT_BLOCK_FLOATS, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { artificialFlickerInto, artificialSegmentMasksInto } from '../artificial/artificial.ts';
import { createLightSample, lightAtInto, lightUniforms } from '../light.ts';
import { lightAtBatchInto } from './batch.ts';
import { LIGHT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeLightWasmInstance,
  evalArtificialLightWasmInto,
  evalOrbitalLightWasmInto,
  evalSquaresLightWasmInto,
  hasLightWasmRuntime,
  isLightWasmInstantiatedForTest,
  LIGHT_WASM_IDLE_MS,
  resetLightWasmForTest,
  setForceLightTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'light-kernel.wasm');

function hasWat2Wasm(): boolean {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      // Try next binary path.
    }
  }
  return false;
}

function makeArtificial(
  kind: 'axis-line' | 'track-sun',
  condition: number,
  seedName = 'light-art',
): RingSpec {
  const { spec } = ringSpecFromName(seedName, { ringClass: 'small', light: 'artificial' });
  if (spec.light.kind !== 'artificial') throw new Error('expected artificial');
  return {
    ...spec,
    light: { kind: 'artificial', artificial: { ...spec.light.artificial, kind, condition } },
  };
}

function expectBitEqual(actual: number, expected: number, context: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`Bit mismatch at ${context}: expected ${expected}, got ${actual}`);
  }
}

describe('light WAT/WASM kernel (#1599)', () => {
  afterEach(() => {
    setForceLightTsFallback(false);
  });

  it('keeps binary strictly <= 4,096 B with zero external imports and synchronous instantiation', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const decoded = Uint8Array.from(atob(LIGHT_KERNEL_WASM_B64), (c) => c.charCodeAt(0));
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasLightWasmRuntime()).toBe(true);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(2 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);

    if (hasWat2Wasm()) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('matches TS fallback bit-for-bit across all 5 ring classes, artificial kinds, and repaired masks', () => {
    const specs: RingSpec[] = [
      ringSpecFromName('light-great', presets.great).spec,
      ringSpecFromName('light-orbital', presets.orbital).spec,
      ringSpecFromName('light-small', presets.small).spec,
      ringSpecFromName('light-tuned', presets.tuned).spec,
      ringSpecFromName('light-bishop', presets.bishop).spec,
      makeArtificial('axis-line', 0.0, 'art-0'),
      makeArtificial('axis-line', 0.42, 'art-42'),
      makeArtificial('axis-line', 0.85, 'art-85'),
      makeArtificial('track-sun', 0.25, 'track-25'),
      makeArtificial('track-sun', 0.97, 'track-97'),
    ];

    const sWasm = createLightSample();
    const sTs = createLightSample();
    const uWasm = new Float32Array(LIGHT_BLOCK_FLOATS);
    const uTs = new Float32Array(LIGHT_BLOCK_FLOATS);
    const mWasm = { deadMask: 0, dimMask: 0 };
    const mTs = { deadMask: 0, dimMask: 0 };
    const fWasm = { globalFlicker: 1, dimGain: 1 };
    const fTs = { globalFlicker: 1, dimGain: 1 };

    const fracs = [0, 0.01, 0.125, 0.2499999, 0.25, 0.375, 0.5, 0.75, 0.9999999, -0.33, 1.41];
    const times = [-123.45, 0, 17.8, 1234.56, 86400.125];
    const us = [-180_000, -100, 0, 100, 180_000];
    const masks = [0, 0b101010101010101010101010, 0xffffff];

    for (const spec of specs) {
      for (const frac of fracs) {
        const s = frac * spec.circumferenceM;
        for (const u of us) {
          for (const t of times) {
            for (const mask of masks) {
              setForceLightTsFallback(false);
              lightAtInto(spec, s, u, t, sWasm, mask);
              lightUniforms(spec, t, uWasm, mask);

              setForceLightTsFallback(true);
              lightAtInto(spec, s, u, t, sTs, mask);
              lightUniforms(spec, t, uTs, mask);

              const ctx = `${spec.light.kind}:${frac}:${u}:${t}:${mask}`;
              expectBitEqual(sWasm.sunDirLocal[0], sTs.sunDirLocal[0], `${ctx}.x`);
              expectBitEqual(sWasm.sunDirLocal[1], sTs.sunDirLocal[1], `${ctx}.y`);
              expectBitEqual(sWasm.sunDirLocal[2], sTs.sunDirLocal[2], `${ctx}.z`);
              expectBitEqual(sWasm.sunVisible, sTs.sunVisible, `${ctx}.vis`);
              expectBitEqual(sWasm.skyLight, sTs.skyLight, `${ctx}.sky`);
              expect(uWasm).toEqual(uTs);

              if (spec.light.kind === 'artificial') {
                setForceLightTsFallback(false);
                artificialSegmentMasksInto(spec.seed, spec.light.artificial.condition, mWasm, mask);
                artificialFlickerInto(spec.seed, t, spec.light.artificial.condition, fWasm, mask);

                setForceLightTsFallback(true);
                artificialSegmentMasksInto(spec.seed, spec.light.artificial.condition, mTs, mask);
                artificialFlickerInto(spec.seed, t, spec.light.artificial.condition, fTs, mask);

                expect(mWasm).toEqual(mTs);
                expectBitEqual(fWasm.globalFlicker, fTs.globalFlicker, `${ctx}.gf`);
                expectBitEqual(fWasm.dimGain, fTs.dimGain, `${ctx}.dg`);
              }
            }
          }
        }
      }
    }
  });

  it('matches TS fallback bit-for-bit across >2,048 multi-chunk SoA batches and non-finite inputs', () => {
    const N = 2250; // Forces multi-chunk processing (> 2048 LIGHT_WASM_MAX_BATCH)
    const absS = new Float64Array(N);
    const uArr = new Float64Array(N);

    const specs: RingSpec[] = [
      ringSpecFromName('batch-great', presets.great).spec,
      ringSpecFromName('batch-orbital', presets.orbital).spec,
      makeArtificial('axis-line', 0.48, 'batch-axis'),
      makeArtificial('track-sun', 0.52, 'batch-track'),
    ];

    const dxW = new Float64Array(N);
    const dyW = new Float64Array(N);
    const dzW = new Float64Array(N);
    const visW = new Float64Array(N);
    const skyW = new Float64Array(N);
    const dxT = new Float64Array(N);
    const dyT = new Float64Array(N);
    const dzT = new Float64Array(N);
    const visT = new Float64Array(N);
    const skyT = new Float64Array(N);

    for (const spec of specs) {
      for (let i = 0; i < N; i++) {
        absS[i] = ((i - 300) / N) * spec.circumferenceM * 1.3;
        uArr[i] = ((i % 97) - 48) * 12_000;
      }
      // Inject non-finite edges cleanly handled by both WASM and TS fallback.
      absS[7] = Number.NaN;
      uArr[13] = Number.POSITIVE_INFINITY;
      absS[2048] = -spec.circumferenceM * 0.25;

      setForceLightTsFallback(false);
      lightAtBatchInto(spec, absS, uArr, 4321.5, dxW, dyW, dzW, visW, skyW, N, 0x050505);

      setForceLightTsFallback(true);
      lightAtBatchInto(spec, absS, uArr, 4321.5, dxT, dyT, dzT, visT, skyT, N, 0x050505);

      for (let i = 0; i < N; i++) {
        expectBitEqual(dxW[i] as number, dxT[i] as number, `batch.${spec.light.kind}[${i}].x`);
        expectBitEqual(dyW[i] as number, dyT[i] as number, `batch.${spec.light.kind}[${i}].y`);
        expectBitEqual(dzW[i] as number, dzT[i] as number, `batch.${spec.light.kind}[${i}].z`);
        expectBitEqual(visW[i] as number, visT[i] as number, `batch.${spec.light.kind}[${i}].vis`);
        expectBitEqual(skyW[i] as number, skyT[i] as number, `batch.${spec.light.kind}[${i}].sky`);
      }
    }
  });

  it('meets Rule-9 10x constant latency ceilings for both scalar and SoA batch paths', async () => {
    const great = ringSpecFromName('bench-great', presets.great).spec;
    const track = makeArtificial('track-sun', 0.45, 'bench-track');
    const N = 1024;
    const absS = new Float64Array(N);
    const uArr = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      absS[i] = (i / N) * great.circumferenceM;
      uArr[i] = ((i % 31) - 15) * 5_000;
    }
    const dx = new Float64Array(N);
    const dy = new Float64Array(N);
    const dz = new Float64Array(N);
    const vis = new Float64Array(N);
    const sky = new Float64Array(N);
    const out = createLightSample();

    setForceLightTsFallback(false);
    const mBatchSqWasm = await measureBudget(
      () => lightAtBatchInto(great, absS, uArr, 1234.5, dx, dy, dz, vis, sky, N),
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    const mBatchArtWasm = await measureBudget(
      () => lightAtBatchInto(track, absS, uArr, 1234.5, dx, dy, dz, vis, sky, N, 0b101),
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    const mScalarArtWasm = await measureBudget(
      () => {
        for (let i = 0; i < N; i++)
          lightAtInto(track, absS[i] as number, uArr[i] as number, 1234.5, out, 0b101);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );

    setForceLightTsFallback(true);
    const mBatchSqTs = await measureBudget(
      () => lightAtBatchInto(great, absS, uArr, 1234.5, dx, dy, dz, vis, sky, N),
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    const mBatchArtTs = await measureBudget(
      () => lightAtBatchInto(track, absS, uArr, 1234.5, dx, dy, dz, vis, sky, N, 0b101),
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    const mScalarArtTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++)
          lightAtInto(track, absS[i] as number, uArr[i] as number, 1234.5, out, 0b101);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );

    const ratioBatchSq = mBatchSqTs.normalisedMs / Math.max(mBatchSqWasm.normalisedMs, 1e-6);
    const ratioBatchArt = mBatchArtTs.normalisedMs / Math.max(mBatchArtWasm.normalisedMs, 1e-6);
    const ratioScalarArt = mScalarArtTs.normalisedMs / Math.max(mScalarArtWasm.normalisedMs, 1e-6);
    console.info(
      `[light-wasm] batch1024 squares: wasm=${mBatchSqWasm.normalisedMs.toFixed(4)}ms vs ts=${mBatchSqTs.normalisedMs.toFixed(4)}ms (${ratioBatchSq.toFixed(2)}x); ` +
        `track-sun batch: wasm=${mBatchArtWasm.normalisedMs.toFixed(4)}ms vs ts=${mBatchArtTs.normalisedMs.toFixed(4)}ms (${ratioBatchArt.toFixed(2)}x); ` +
        `track-sun scalar1024: wasm=${mScalarArtWasm.normalisedMs.toFixed(4)}ms vs ts=${mScalarArtTs.normalisedMs.toFixed(4)}ms (${ratioScalarArt.toFixed(2)}x)`,
    );

    // Real budgets: <= 0.5 ms per 1024-sample batch and <= 1.0 ms per 1024 scalar artificial calls;
    // Rule-9 10x CI constant ceilings keep shared runners deterministic.
    expect(mBatchSqWasm.normalisedMs).toBeLessThan(5.0);
    expect(mBatchArtWasm.normalisedMs).toBeLessThan(5.0);
    expect(mScalarArtWasm.normalisedMs).toBeLessThan(10.0);
  });

  it('guards batch count, buffer lengths, aliased forward overlaps, and nullish runtime inputs (#2108)', () => {
    const great = ringSpecFromName('guard-great', presets.great).spec;
    const absS = new Float64Array([
      0,
      great.circumferenceM * 0.25,
      great.circumferenceM * 0.5,
      great.circumferenceM * 0.75,
    ]);
    const uArr = new Float64Array([0, 10_000, -10_000, 25_000]);
    const dx = new Float64Array(4);
    const dy = new Float64Array(4);
    const dz = new Float64Array(4);
    const vis = new Float64Array(4);
    const sky = new Float64Array(4);

    // Non-positive or non-finite count returns cleanly without touching outputs.
    dx.fill(9);
    for (const ignored of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      lightAtBatchInto(great, absS, uArr, 100, dx, dy, dz, vis, sky, ignored);
      expect(dx[0]).toBe(9);
    }

    // Fractional, unsafe, or out-of-bounds count (including 2^32 + 1 that |0 used to truncate) throws RangeError before mutating outputs.
    for (const badCount of [1.5, Number.MAX_SAFE_INTEGER + 1, 2 ** 32 + 1, 5]) {
      expect(() =>
        lightAtBatchInto(great, absS, uArr, 100, dx, dy, dz, vis, sky, badCount),
      ).toThrow(RangeError);
    }
    expect(dx[0]).toBe(9);

    // Short output or nullish buffer throws RangeError before partial writes.
    expect(() =>
      lightAtBatchInto(great, absS, uArr, 100, dx, dy, dz, vis, new Float64Array(3), 4),
    ).toThrow(RangeError);
    expect(() =>
      lightAtBatchInto(great, null as unknown as Float64Array, uArr, 100, dx, dy, dz, vis, sky, 4),
    ).toThrow(RangeError);

    // Forward-overlapping aliased input/output buffers match non-aliased reference bit-for-bit across both WASM and TS fallback.
    const N = 2250; // > LIGHT_WASM_MAX_BATCH (2048) to test multi-chunk forward overlap
    const refS = new Float64Array(N);
    const refU = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      refS[i] = (i / N) * great.circumferenceM;
      refU[i] = ((i % 41) - 20) * 5000;
    }
    const rdx = new Float64Array(N);
    const rdy = new Float64Array(N);
    const rdz = new Float64Array(N);
    const rvis = new Float64Array(N);
    const rsky = new Float64Array(N);
    lightAtBatchInto(great, refS, refU, 1234.5, rdx, rdy, rdz, rvis, rsky, N);

    for (const forceTs of [false, true]) {
      setForceLightTsFallback(forceTs);
      const shared = new Float64Array(N + 8);
      const aliasedS = shared.subarray(0, N);
      const aliasedOutX = shared.subarray(4, N + 4); // dstStart > srcStart && dstStart < srcEnd
      aliasedS.set(refS);
      const ady = new Float64Array(N);
      const adz = new Float64Array(N);
      const avis = new Float64Array(N);
      const asky = new Float64Array(N);
      lightAtBatchInto(great, aliasedS, refU, 1234.5, aliasedOutX, ady, adz, avis, asky, N);
      for (let i = 0; i < N; i++) {
        expectBitEqual(aliasedOutX[i] as number, rdx[i] as number, `alias(${forceTs})[${i}].x`);
        expectBitEqual(avis[i] as number, rvis[i] as number, `alias(${forceTs})[${i}].vis`);
        expectBitEqual(asky[i] as number, rsky[i] as number, `alias(${forceTs})[${i}].sky`);
      }
    }
    setForceLightTsFallback(false);

    // Nullish spec or unknown light.kind fills safe finite zenith defaults in batch path.
    const unknownSpec = {
      ...great,
      light: { kind: 'mystery' } as unknown as RingSpec['light'],
    };
    for (const badSpec of [null as unknown as RingSpec, unknownSpec]) {
      lightAtBatchInto(badSpec, absS, uArr, 100, dx, dy, dz, vis, sky, 4);
      expect(Array.from(dx)).toEqual([0, 0, 0, 0]);
      expect(Array.from(dy)).toEqual([0, 0, 0, 0]);
      expect(Array.from(dz)).toEqual([1, 1, 1, 1]);
      expect(Array.from(vis)).toEqual([1, 1, 1, 1]);
      expect(Array.from(sky)).toEqual([1, 1, 1, 1]);
    }

    // WASM runtime single-sample bridges return false cleanly on nullish spec/out or subnormal plates.count.
    const dir: [number, number, number] = [0, 0, 1];
    const sample = { sunVisible: 1, skyLight: 1 };
    expect(evalSquaresLightWasmInto(null as never, 0, 0, 0, dir, sample)).toBe(false);
    expect(evalSquaresLightWasmInto(great, 0, 0, 0, null as never, sample)).toBe(false);
    expect(evalOrbitalLightWasmInto(null as never, 0, 0, dir, sample)).toBe(false);
    expect(evalArtificialLightWasmInto(0, null as never, 0, 0, 0, 0, dir, sample)).toBe(false);
    expect(evalSquaresLightWasmInto(great, 1e9, 0, 0, dir, sample)).toBe(false);
    expect(
      evalArtificialLightWasmInto(0, makeArtificial('axis-line', 0.5), 1e9, 0, 0, 0, dir, sample),
    ).toBe(false);

    // Non-Float64Array buffers reject cleanly with RangeError instead of TypeError.
    expect(() =>
      lightAtBatchInto(
        great,
        [0, 1, 2, 3] as unknown as Float64Array,
        uArr,
        100,
        dx,
        dy,
        dz,
        vis,
        sky,
        4,
      ),
    ).toThrow(RangeError);
    expect(() =>
      lightAtBatchInto(
        great,
        absS,
        uArr,
        100,
        new Float32Array(4) as unknown as Float64Array,
        dy,
        dz,
        vis,
        sky,
        4,
      ),
    ).toThrow(RangeError);
  });

  it('maintains 0-ULP WASM/TS parity on frozen shadow plates (periodS <= 0), overflowing pOverR, large orbital/squares timeS, and missing globalThis.atob', async () => {
    const great = ringSpecFromName('frozen-great', presets.great).spec;
    const orbital = ringSpecFromName('large-t-orbital', presets.orbital).spec;
    if (great.light.kind !== 'squares') throw new Error('expected squares');

    // 1. Frozen / degenerate shadow-plate rings (dayS <= 0) must match TS bit-for-bit at non-zero sNorm.
    const frozenSpecs: RingSpec[] = [
      { ...great, light: { kind: 'squares', plates: { ...great.light.plates, periodS: 0 } } },
      { ...great, light: { kind: 'squares', plates: { ...great.light.plates, periodS: -100 } } },
      {
        ...great,
        radiusM: 1e-10,
        light: { kind: 'squares', plates: { ...great.light.plates, plateRadiusM: 1e308 } },
      },
    ];
    const sW = createLightSample();
    const sT = createLightSample();
    const absS = new Float64Array([
      0,
      great.circumferenceM * 0.37,
      great.circumferenceM * 0.71,
      -great.circumferenceM * 0.19,
    ]);
    const uArr = new Float64Array([0, 1000, -2500, 5000]);
    const dxW = new Float64Array(4);
    const dyW = new Float64Array(4);
    const dzW = new Float64Array(4);
    const visW = new Float64Array(4);
    const skyW = new Float64Array(4);
    const dxT = new Float64Array(4);
    const dyT = new Float64Array(4);
    const dzT = new Float64Array(4);
    const visT = new Float64Array(4);
    const skyT = new Float64Array(4);

    for (const spec of frozenSpecs) {
      for (let i = 0; i < absS.length; i++) {
        setForceLightTsFallback(false);
        lightAtInto(spec, absS[i] as number, uArr[i] as number, 0, sW);
        setForceLightTsFallback(true);
        lightAtInto(spec, absS[i] as number, uArr[i] as number, 0, sT);
        expectBitEqual(sW.sunVisible, sT.sunVisible, `frozen scalar[${i}].vis`);
        expectBitEqual(sW.skyLight, sT.skyLight, `frozen scalar[${i}].sky`);
        expectBitEqual(sW.sunDirLocal[0], sT.sunDirLocal[0], `frozen scalar[${i}].x`);
        expectBitEqual(sW.sunDirLocal[1], sT.sunDirLocal[1], `frozen scalar[${i}].y`);
        expectBitEqual(sW.sunDirLocal[2], sT.sunDirLocal[2], `frozen scalar[${i}].z`);
      }

      setForceLightTsFallback(false);
      lightAtBatchInto(spec, absS, uArr, 0, dxW, dyW, dzW, visW, skyW, 4);
      setForceLightTsFallback(true);
      lightAtBatchInto(spec, absS, uArr, 0, dxT, dyT, dzT, visT, skyT, 4);
      for (let i = 0; i < 4; i++) {
        expectBitEqual(visW[i] as number, visT[i] as number, `frozen batch[${i}].vis`);
        expectBitEqual(skyW[i] as number, skyT[i] as number, `frozen batch[${i}].sky`);
      }
    }

    // 2. Large |timeS| > 1e9 on squares & orbital (plus huge uArr ignored by orbital) stays bit-exact.
    const hugeU = new Float64Array([1e200, -1e200, 1e308, Number.NaN]);
    for (const [spec, uInput] of [
      [great, uArr],
      [orbital, hugeU],
    ] as const) {
      setForceLightTsFallback(false);
      lightAtBatchInto(spec, absS, uInput, 2e11, dxW, dyW, dzW, visW, skyW, 4);
      setForceLightTsFallback(true);
      lightAtBatchInto(spec, absS, uInput, 2e11, dxT, dyT, dzT, visT, skyT, 4);
      for (let i = 0; i < 4; i++) {
        expectBitEqual(dxW[i] as number, dxT[i] as number, `largeT[${i}].x`);
        expectBitEqual(dyW[i] as number, dyT[i] as number, `largeT[${i}].y`);
        expectBitEqual(dzW[i] as number, dzT[i] as number, `largeT[${i}].z`);
        expectBitEqual(visW[i] as number, visT[i] as number, `largeT[${i}].vis`);
        expectBitEqual(skyW[i] as number, skyT[i] as number, `largeT[${i}].sky`);
      }
    }

    // 3. Pure-JS B64_LUT decode compiles light-kernel.wasm cleanly even when globalThis.atob is absent.
    const origAtob = globalThis.atob;
    (globalThis as { atob?: typeof atob }).atob = undefined;
    try {
      vi.resetModules();
      const freshRt = await import('./runtime.ts');
      expect(freshRt.hasLightWasmRuntime()).toBe(true);
    } finally {
      globalThis.atob = origAtob;
      vi.resetModules();
    }
  });

  it('uses Fixed-Width f64x2 v128 SIMD with zero Relaxed SIMD and invalidates WeakMap caches on mutation (#6099)', () => {
    const watSource = readFileSync(join(wasmDir, 'light-kernel.wat'), 'utf8');
    const wasmBytes = readFileSync(wasmPath);
    expect(watSource).toContain('v128');
    expect(watSource).toContain('f64x2.mul');
    expect(watSource).not.toMatch(/relaxed_/i);
    // Binary contains Fixed-Width SIMD prefix (0xfd).
    expect(wasmBytes.includes(0xfd)).toBe(true);

    // Odd & even batch counts across tail-lane scalar fallbacks (`$pair = 0` and `$pair = 1`) match TS 0-ULP.
    const sq = ringSpecFromName('odd-sq', presets.great).spec;
    const orb = ringSpecFromName('odd-orb', presets.orbital).spec;
    const ax = makeArtificial('axis-line', 0.42, 'odd-ax');
    const tr = makeArtificial('track-sun', 0.37, 'odd-tr');
    for (const n of [1, 2, 3, 5, 17]) {
      const s = new Float64Array(n);
      const u = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        s[i] = ((i + 0.37) / n) * sq.circumferenceM;
        u[i] = (i - 2) * 1200;
      }
      const dxW = new Float64Array(n);
      const dyW = new Float64Array(n);
      const dzW = new Float64Array(n);
      const visW = new Float64Array(n);
      const skyW = new Float64Array(n);
      const dxT = new Float64Array(n);
      const dyT = new Float64Array(n);
      const dzT = new Float64Array(n);
      const visT = new Float64Array(n);
      const skyT = new Float64Array(n);

      for (const spec of [sq, orb, ax, tr]) {
        setForceLightTsFallback(false);
        lightAtBatchInto(spec, s, u, 4321.25, dxW, dyW, dzW, visW, skyW, n, 0b101);
        setForceLightTsFallback(true);
        lightAtBatchInto(spec, s, u, 4321.25, dxT, dyT, dzT, visT, skyT, n, 0b101);
        for (let i = 0; i < n; i++) {
          const ctx = `odd(${spec.light.kind},n=${n})[${i}]`;
          expectBitEqual(dxW[i] as number, dxT[i] as number, `${ctx}.x`);
          expectBitEqual(dyW[i] as number, dyT[i] as number, `${ctx}.y`);
          expectBitEqual(dzW[i] as number, dzT[i] as number, `${ctx}.z`);
          expectBitEqual(visW[i] as number, visT[i] as number, `${ctx}.vis`);
          expectBitEqual(skyW[i] as number, skyT[i] as number, `${ctx}.sky`);
        }
      }
    }

    // Mutating RingSpec fields in-place invalidates WeakMap caches cleanly across both WASM & TS.
    const mutableSq = structuredClone(sq);
    const mutableOrb = structuredClone(orb);
    const sampleW = createLightSample();
    const sampleT = createLightSample();
    const uBufW = new Float32Array(LIGHT_BLOCK_FLOATS);
    const uBufT = new Float32Array(LIGHT_BLOCK_FLOATS);

    // Prime caches, then mutate plates.count, plates.periodS, spec.widthM, and orbit.tiltRad.
    lightAtInto(mutableSq, mutableSq.circumferenceM * 0.21, 500, 1200, sampleW);
    lightUniforms(mutableSq, 1200, uBufW);
    if (mutableSq.light.kind !== 'squares') throw new Error('expected squares');
    mutableSq.light.plates.count = 8;
    mutableSq.light.plates.periodS = 180_000;
    mutableSq.widthM = 95_000;

    setForceLightTsFallback(false);
    lightAtInto(mutableSq, mutableSq.circumferenceM * 0.21, 500, 1200, sampleW);
    lightUniforms(mutableSq, 1200, uBufW);
    setForceLightTsFallback(true);
    lightAtInto(mutableSq, mutableSq.circumferenceM * 0.21, 500, 1200, sampleT);
    lightUniforms(mutableSq, 1200, uBufT);
    expectBitEqual(sampleW.sunVisible, sampleT.sunVisible, 'mutated-sq.vis');
    expectBitEqual(sampleW.skyLight, sampleT.skyLight, 'mutated-sq.sky');
    expect(uBufW).toEqual(uBufT);

    // Mutating plates.periodS -> 0 switches cleanly to the frozen TS fallback.
    mutableSq.light.plates.periodS = 0;
    setForceLightTsFallback(false);
    lightAtInto(mutableSq, mutableSq.circumferenceM * 0.37, 500, 1200, sampleW);
    setForceLightTsFallback(true);
    lightAtInto(mutableSq, mutableSq.circumferenceM * 0.37, 500, 1200, sampleT);
    expectBitEqual(sampleW.sunVisible, sampleT.sunVisible, 'mutated-frozen-sq.vis');

    // Mutating orbital tiltRad updates both scalar WASM and uniform packing.
    setForceLightTsFallback(false);
    lightAtInto(mutableOrb, mutableOrb.circumferenceM * 0.14, 0, 900, sampleW);
    lightUniforms(mutableOrb, 900, uBufW);
    if (mutableOrb.light.kind !== 'orbital') throw new Error('expected orbital');
    mutableOrb.light.orbit.tiltRad = 0.42;
    lightAtInto(mutableOrb, mutableOrb.circumferenceM * 0.14, 0, 900, sampleW);
    lightUniforms(mutableOrb, 900, uBufW);
    setForceLightTsFallback(true);
    lightAtInto(mutableOrb, mutableOrb.circumferenceM * 0.14, 0, 900, sampleT);
    lightUniforms(mutableOrb, 900, uBufT);
    expectBitEqual(sampleW.sunDirLocal[1], sampleT.sunDirLocal[1], 'mutated-orb.y');
    expectBitEqual(sampleW.sunVisible, sampleT.sunVisible, 'mutated-orb.vis');
    expect(uBufW).toEqual(uBufT);
  });

  it('disposes live instance after 1000ms idle while retaining Module and preserves 0-ULP parity (#6833)', () => {
    resetLightWasmForTest();
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');
    try {
      const sq = ringSpecFromName('idle-sq', presets.great).spec;
      const dx1 = new Float64Array(4);
      const dy1 = new Float64Array(4);
      const dz1 = new Float64Array(4);
      const vis1 = new Float64Array(4);
      const sky1 = new Float64Array(4);
      const dx2 = new Float64Array(4);
      const dy2 = new Float64Array(4);
      const dz2 = new Float64Array(4);
      const vis2 = new Float64Array(4);
      const sky2 = new Float64Array(4);
      const absS = new Float64Array([0, 1200, 50_000, 200_000]);
      const uArr = new Float64Array([-1000, 0, 500, 2000]);

      expect(isLightWasmInstantiatedForTest()).toBe(false);
      lightAtBatchInto(sq, absS, uArr, 1234.5, dx1, dy1, dz1, vis1, sky1, 4);
      expect(isLightWasmInstantiatedForTest()).toBe(true);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(instSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(LIGHT_WASM_IDLE_MS - 1);
      expect(isLightWasmInstantiatedForTest()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(isLightWasmInstantiatedForTest()).toBe(false);

      // Re-instantiates cleanly from retained Module with zero recompilation and 0-ULP parity.
      lightAtBatchInto(sq, absS, uArr, 1234.5, dx2, dy2, dz2, vis2, sky2, 4);
      expect(isLightWasmInstantiatedForTest()).toBe(true);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(instSpy).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 4; i++) {
        expectBitEqual(dx2[i] as number, dx1[i] as number, `idle-reinst[${i}].x`);
        expectBitEqual(dy2[i] as number, dy1[i] as number, `idle-reinst[${i}].y`);
        expectBitEqual(dz2[i] as number, dz1[i] as number, `idle-reinst[${i}].z`);
        expectBitEqual(vis2[i] as number, vis1[i] as number, `idle-reinst[${i}].vis`);
        expectBitEqual(sky2[i] as number, sky1[i] as number, `idle-reinst[${i}].sky`);
      }

      // Manual disposal releases instance while retaining Module cleanly.
      disposeLightWasmInstance();
      expect(isLightWasmInstantiatedForTest()).toBe(false);
      lightAtBatchInto(sq, absS, uArr, 1234.5, dx2, dy2, dz2, vis2, sky2, 4);
      expect(isLightWasmInstantiatedForTest()).toBe(true);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(instSpy).toHaveBeenCalledTimes(3);
    } finally {
      modSpy.mockRestore();
      instSpy.mockRestore();
      resetLightWasmForTest();
      vi.useRealTimers();
    }
  });
});
