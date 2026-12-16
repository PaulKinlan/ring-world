// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/water.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, deltaPosS, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CapsuleState,
  createCapsuleState,
  createFlatGround,
  getFootPos,
} from '../../player/capsule.ts';
import { stepSwim, wadeFraction, wadeSpeedFactor } from '../controller.ts';
import { WATER_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeWaterWasmInstance,
  evalWaterWadeBatch,
  getWaterWasmRuntime,
  isWaterWasmActive,
  resetWaterWasmCacheForTests,
  setForceWaterTsFallback,
  stepFlatSwimBatch,
  WATER_WASM_IDLE_MS,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'water-kernel.wasm');

const SMALL_C = 16 * CIRC_QUANTUM_M;
const GREAT_C = 3_662_109 * CIRC_QUANTUM_M;
const DT = 1 / 60;

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

function decodeB64Fallback(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/u, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = chars.indexOf(clean[i] ?? 'A');
    const b = chars.indexOf(clean[i + 1] ?? 'A');
    const c = i + 2 < clean.length ? chars.indexOf(clean[i + 2] ?? 'A') : 0;
    const d = i + 3 < clean.length ? chars.indexOf(clean[i + 3] ?? 'A') : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    out[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) out[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) out[p++] = v & 0xff;
  }
  return out;
}

function expectCapsuleClose(actual: CapsuleState, expected: CapsuleState, tol = 1e-12): void {
  expect(actual.origin.ts0).toBe(expected.origin.ts0);
  expect(Math.abs(actual.origin.s - expected.origin.s)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.origin.u - expected.origin.u)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.origin.h - expected.origin.h)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.localS - expected.localS)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.localU - expected.localU)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.localH - expected.localH)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.velS - expected.velS)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.velU - expected.velU)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.velH - expected.velH)).toBeLessThanOrEqual(tol);
  expect(actual.rebaseCount).toBe(expected.rebaseCount);
  expect(actual.grounded).toBe(expected.grounded);
  expect(actual.onSteepSlope).toBe(expected.onSteepSlope);
}

describe('sim/water WAT/WASM physics kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setForceWaterTsFallback(false);
    resetWaterWasmCacheForTests();
  });

  it('ships a <= 4,096 B zero-import module matching water-kernel.wasm, bytes.ts, fixed-width SIMD (0 relaxed), and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = decodeB64Fallback(WATER_KERNEL_WASM_B64);
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const wat = readFileSync(join(wasmDir, 'water-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wat).toMatch(/\b(v128|f64x2|f32x4|i32x4|i8x16|i64x2)\./);
    expect(wat).not.toMatch(/relaxed_/);
    const idxSrc = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect(idxSrc).not.toContain('Date.now');

    expect(isWaterWasmActive()).toBe(true);
    const rt = getWaterWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setForceWaterTsFallback(true);
    expect(isWaterWasmActive()).toBe(false);
    expect(getWaterWasmRuntime()).toBeNull();
    setForceWaterTsFallback(false);

    // Verify clean decode when globalThis.atob is missing, and clean fallback when WebAssembly is absent.
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(decodeB64Fallback(WATER_KERNEL_WASM_B64)).toEqual(bytes);
      expect(getWaterWasmRuntime()).not.toBeNull();

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldMod = await import('./index.ts');
      expect(coldMod.isWaterWasmActive()).toBe(false);
      expect(coldMod.getWaterWasmRuntime()).toBeNull();
      const outS = new Float64Array(2);
      const outU = new Float64Array(2);
      expect(
        coldMod.evalWaterWadeBatch([0.9, 1.8], [1.4, 1.4], [0, 0], [0.5, 0], [0, 0], 2, {
          outMoveS: outS,
          outMoveU: outU,
        }),
      ).toBe(2);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }
  });

  it('matches Math.exp(-x) to <= 1e-13 across [0, 709] and guards non-finite inputs', () => {
    const rt = getWaterWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;

    const samples = [0, 1e-6, 0.01, 8 / 60, 0.5, Math.LN2, 1.0, 2.5, 10, 50, 500, 707.5, 709, -5];
    for (const x of samples) {
      const expected = x <= 0 ? 1 : Math.exp(-x);
      const actual = rt.exports.expNeg(x);
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-13);
    }
    expect(rt.exports.expNeg(Number.NaN)).toBe(0);
    expect(rt.exports.expNeg(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('matches pure-TS evalWaterWadeBatch bit-for-bit across walk/wade/swim, multi-chunk > 512, and NaN/Inf bounds', () => {
    const count = 700;
    const depths = new Float64Array(count);
    const ms = new Float64Array(count);
    const mu = new Float64Array(count);
    const fs = new Float64Array(count);
    const fu = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      depths[i] = (i % 25) * 0.1;
      ms[i] = ((i % 7) - 3) * 1.4;
      mu[i] = ((i % 5) - 2) * 1.4;
      fs[i] = ((i * 3) % 9) * 0.25 - 1.0;
      fu[i] = ((i * 5) % 7) * 0.2 - 0.6;
    }
    depths[1] = Number.NaN;
    depths[2] = Number.POSITIVE_INFINITY;
    depths[3] = -0.5;
    ms[4] = Number.NaN;
    fs[5] = Number.NEGATIVE_INFINITY;

    const outW = {
      outMoveS: new Float64Array(count),
      outMoveU: new Float64Array(count),
      outFactor: new Float64Array(count),
      outMode: new Uint8Array(count),
    };
    const outT = {
      outMoveS: new Float64Array(count),
      outMoveU: new Float64Array(count),
      outFactor: new Float64Array(count),
      outMode: new Uint8Array(count),
    };

    setForceWaterTsFallback(false);
    expect(evalWaterWadeBatch(depths, ms, mu, fs, fu, count, outW)).toBe(count);
    setForceWaterTsFallback(true);
    expect(evalWaterWadeBatch(depths, ms, mu, fs, fu, count, outT)).toBe(count);

    expect(
      Buffer.compare(Buffer.from(outW.outMoveS.buffer), Buffer.from(outT.outMoveS.buffer)),
    ).toBe(0);
    expect(
      Buffer.compare(Buffer.from(outW.outMoveU.buffer), Buffer.from(outT.outMoveU.buffer)),
    ).toBe(0);
    expect(
      Buffer.compare(Buffer.from(outW.outFactor.buffer), Buffer.from(outT.outFactor.buffer)),
    ).toBe(0);
    expect(Buffer.compare(outW.outMode, outT.outMode)).toBe(0);

    // Spot check against scalar wadeSpeedFactor & wadeFraction.
    expect(outW.outFactor[10]).toBe(wadeSpeedFactor(depths[10] ?? 0));
    expect(wadeFraction(0.9)).toBeCloseTo(0.5, 12);

    // Bounds & malformed output array guards.
    expect(evalWaterWadeBatch(depths, ms, mu, fs, fu, 0, outW)).toBe(0);
    expect(evalWaterWadeBatch(depths, ms, mu, fs, fu, Number.NaN, outW)).toBe(0);
    expect(
      evalWaterWadeBatch(depths, ms, mu, fs, fu, 4, {
        outMoveS: [] as unknown as Float64Array,
        outMoveU: outW.outMoveU,
      }),
    ).toBe(0);
  });

  it('matches pure-TS stepSwim across open-water float, seam wrap, 1 km rebases, rise/dive, and bed contact', () => {
    for (const C of [SMALL_C, GREAT_C]) {
      const flat = createFlatGround(C, -5);
      const lastTs0 = C / TILE_BASE_M - 2;
      for (const dir of [1, -1] as const) {
        const start: RingPos =
          dir > 0
            ? { ts0: lastTs0, s: TILE_BASE_M - 4, u: -10, h: -0.2 }
            : { ts0: 1, s: 4, u: 12, h: -2.0 };

        setForceWaterTsFallback(false);
        const wState = createCapsuleState(start, C, false);
        setForceWaterTsFallback(true);
        const tState = createCapsuleState(start, C, false);
        const bState = createCapsuleState(start, C, false);

        // 30,000 ticks at 2.15 m/s traverses ~1,075 m -> guarantees 1 km rebases & seam wraps across s = 0.
        setForceWaterTsFallback(false);
        const okWasm = stepFlatSwimBatch(
          wState,
          30_000,
          2.0,
          -5,
          0.35 * dir,
          -0.15,
          C,
          dir * 5.0,
          0.4,
          true,
          false,
          false,
          DT,
        );
        expect(okWasm).toBe(true);

        setForceWaterTsFallback(true);
        const okTs = stepFlatSwimBatch(
          tState,
          30_000,
          2.0,
          -5,
          0.35 * dir,
          -0.15,
          C,
          dir * 5.0,
          0.4,
          true,
          false,
          false,
          DT,
        );
        expect(okTs).toBe(true);

        for (let i = 0; i < 30_000; i++) {
          stepSwim(
            bState,
            flat,
            C,
            2.0,
            0.35 * dir,
            -0.15,
            { moveS: dir * 5.0, moveU: 0.4, run: true, rise: false, dive: false },
            DT,
          );
        }

        expect(wState.rebaseCount).toBeGreaterThanOrEqual(1);
        expectCapsuleClose(wState, tState, 1e-12);
        // stepSwim accumulates ~3.87e-11 m roundoff over 30,000 localToRingPos/ringPosToLocal roundtrips.
        expectCapsuleClose(wState, bState, 1e-9);

        const wFoot = getFootPos(wState, C);
        const bFoot = getFootPos(bState, C);
        expect(Math.abs(deltaPosS(wFoot, bFoot, C))).toBeLessThanOrEqual(1e-9);
      }

      // Dive to bed floor and rise back toward surface parity.
      setForceWaterTsFallback(false);
      const diveW = createCapsuleState({ ts0: 2, s: 10, u: 0, h: 0 }, C, false);
      setForceWaterTsFallback(true);
      const diveRef = createCapsuleState({ ts0: 2, s: 10, u: 0, h: 0 }, C, false);
      stepFlatSwimBatch(diveW, 240, 2.0, -3.0, 0.2, 0.1, C, 1.4, 0, false, false, true, DT);
      for (let i = 0; i < 240; i++) {
        stepSwim(
          diveRef,
          createFlatGround(C, -3.0),
          C,
          2.0,
          0.2,
          0.1,
          { moveS: 1.4, moveU: 0, run: false, rise: false, dive: true },
          DT,
        );
      }
      expectCapsuleClose(diveW, diveRef, 1e-11);
    }

    // Invalid argument guards leave state unchanged.
    const bad = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, false);
    expect(stepFlatSwimBatch(bad, 0, 2, -5, 0, 0, SMALL_C, 1, 0, false, false, false, DT)).toBe(
      false,
    );
    expect(
      stepFlatSwimBatch(bad, 10, Number.NaN, -5, 0, 0, SMALL_C, 1, 0, false, false, false, DT),
    ).toBe(false);
    expect(stepFlatSwimBatch(bad, 10, 2, -5, 0, 0, 0, 1, 0, false, false, false, DT)).toBe(false);
  });

  it('matches pure-TS stepSwim across sloped banks, extreme normals, and plain-array wade batches', () => {
    const normals: ReadonlyArray<readonly [number, number, number] | undefined> = [
      [1, 1, 2],
      [-0.6, 0.8, 0.5],
      [1e308, 0, 1e308],
      [0, 0, 0],
      undefined,
    ];
    for (const hitNormal of normals) {
      const makeGround = (): Ground => ({
        heightAt: () => -5,
        sweepCapsule: (from, to) => ({
          pos: {
            ts0: from.ts0,
            s: from.s + 0.35 * (to.s - from.s),
            u: from.u + 0.35 * (to.u - from.u),
            h: from.h + 0.35 * (to.h - from.h),
          },
          hitNormal,
        }),
      });
      setForceWaterTsFallback(false);
      const wCap = createCapsuleState({ ts0: 0, s: 10, u: 0, h: -0.5 }, SMALL_C, false);
      stepSwim(
        wCap,
        makeGround(),
        SMALL_C,
        1.5,
        0.4,
        -0.25,
        { moveS: 2.0, moveU: -1.0, run: true, rise: false, dive: true },
        DT,
      );

      setForceWaterTsFallback(true);
      const tCap = createCapsuleState({ ts0: 0, s: 10, u: 0, h: -0.5 }, SMALL_C, false);
      stepSwim(
        tCap,
        makeGround(),
        SMALL_C,
        1.5,
        0.4,
        -0.25,
        { moveS: 2.0, moveU: -1.0, run: true, rise: false, dive: true },
        DT,
      );
      setForceWaterTsFallback(false);

      expectCapsuleClose(wCap, tCap, 1e-12);
    }

    // Plain JS array inputs match typed-array path in evalWaterWadeBatch.
    const arrOut = {
      outMoveS: new Float64Array(3),
      outMoveU: new Float64Array(3),
      outFactor: new Float64Array(3),
      outMode: new Uint8Array(3),
    };
    const processed = evalWaterWadeBatch(
      [0.1, 0.9, 1.5],
      [1, 2, 3],
      [0.5, -0.5, 0],
      [0.2, 0.2, 0.2],
      [-0.1, -0.1, -0.1],
      3,
      arrOut,
    );
    expect(processed).toBe(3);
    expect(Array.from(arrOut.outMode)).toEqual([0, 1, 2]);
    expect(arrOut.outFactor[0]).toBe(wadeSpeedFactor(0.1));
    expect(arrOut.outFactor[1]).toBe(wadeSpeedFactor(0.9));
    expect(arrOut.outFactor[2]).toBe(wadeSpeedFactor(1.5));
  });

  it('meets Rule-9 10x constant CPU budgets and measures WASM vs TS speedup', async () => {
    const depths = new Float64Array(512);
    const ms = new Float64Array(512);
    const mu = new Float64Array(512);
    const fs = new Float64Array(512);
    const fu = new Float64Array(512);
    const out = {
      outMoveS: new Float64Array(512),
      outMoveU: new Float64Array(512),
      outFactor: new Float64Array(512),
      outMode: new Uint8Array(512),
    };
    for (let i = 0; i < 512; i++) {
      depths[i] = 0.2 + (i % 15) * 0.1;
      ms[i] = 1.4;
      mu[i] = 0.5;
      fs[i] = 0.3;
      fu[i] = -0.2;
    }

    setForceWaterTsFallback(false);
    const wadeWasm = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) {
          evalWaterWadeBatch(depths, ms, mu, fs, fu, 512, out);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceWaterTsFallback(true);
    const wadeTs = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) {
          evalWaterWadeBatch(depths, ms, mu, fs, fu, 512, out);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const st = createCapsuleState({ ts0: 100, s: 10, u: 0, h: 0 }, GREAT_C, false);
    setForceWaterTsFallback(false);
    const swimWasm = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          stepFlatSwimBatch(
            st,
            1000,
            2.0,
            -5.0,
            0.3,
            -0.1,
            GREAT_C,
            5.0,
            0,
            true,
            false,
            false,
            DT,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceWaterTsFallback(true);
    const swimTs = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          stepFlatSwimBatch(
            st,
            1000,
            2.0,
            -5.0,
            0.3,
            -0.1,
            GREAT_C,
            5.0,
            0,
            true,
            false,
            false,
            DT,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceWaterTsFallback(false);

    // eslint-disable-next-line no-console
    console.log(
      `[sim-water-wasm] wadeBatch(20x512): wasm=${wadeWasm.normalisedMs.toFixed(4)}ms ts=${wadeTs.normalisedMs.toFixed(4)}ms (${(wadeTs.ms / Math.max(1e-6, wadeWasm.ms)).toFixed(2)}x raw) | flatSwimBatch(10x1000): wasm=${swimWasm.normalisedMs.toFixed(4)}ms ts=${swimTs.normalisedMs.toFixed(4)}ms (${(swimTs.ms / Math.max(1e-6, swimWasm.ms)).toFixed(2)}x raw)`,
    );

    // Real budgets: <= 0.10 ms for 20x512 wadeBatch (10x cap 1.0 ms) and <= 0.30 ms for 10x1000 flatSwimBatch (10x cap 3.0 ms).
    expect(wadeWasm.normalisedMs).toBeLessThan(1.0);
    expect(swimWasm.normalisedMs).toBeLessThan(3.0);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    resetWaterWasmCacheForTests();
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    const r1 = getWaterWasmRuntime();
    expect(r1).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(WATER_WASM_IDLE_MS - 50);
    expect(getWaterWasmRuntime()).toBe(r1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(WATER_WASM_IDLE_MS + 10);
    const r2 = getWaterWasmRuntime();
    expect(r2).not.toBeNull();
    expect(r2).not.toBe(r1);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeWaterWasmInstance();
    const r3 = getWaterWasmRuntime();
    expect(r3).not.toBeNull();
    expect(r3).not.toBe(r2);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
