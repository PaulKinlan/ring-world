import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Clock } from '../../core/types.ts';
import {
  advanceClock,
  advanceClockBatch,
  advanceClockDts,
  advanceClockSteps,
  advanceClockTs,
  clampTimeScaleBatch,
  MAX_TIME_SCALE,
  setTime,
  setTimeScale,
  setTimeScaleTs,
  setTimeTs,
} from '../clock.ts';
import { CLOCK_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CLOCK_WASM_MEMORY_PAGES,
  decodeBase64,
  getClockKernel,
  MAX_CLOCK_BATCH,
  MAX_SYNC_CLOCK_WASM_BYTES,
  resetClockWasmForTest,
  setClockWasmDisabledForTest,
} from './runtime.ts';

function expectBitExactF64(
  actual: Float64Array,
  expected: Float64Array,
  len = actual.length,
): void {
  for (let i = 0; i < len; i++) {
    expect(Object.is(actual[i], expected[i])).toBe(true);
  }
}

describe('sim/clock WASM kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetClockWasmForTest();
  });

  it('binary matches disk, stays <= 4,096 B, has 0 imports and fixed 1-page static memory', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(dir, 'clock-kernel.wasm')));
    const decoded = decodeBase64(CLOCK_KERNEL_WASM_B64);

    expect(decoded.byteLength).toBe(diskBytes.byteLength);
    expect(Buffer.compare(decoded, diskBytes)).toBe(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(MAX_SYNC_CLOCK_WASM_BYTES);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const kernel = getClockKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(decoded.byteLength);
    expect(kernel?.exports.mem.buffer.byteLength).toBe(CLOCK_WASM_MEMORY_PAGES * 65536);
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    resetClockWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getClockKernel()).toBeNull();

    const c: Clock = { timeS: 10, scale: 1 };
    setTimeScale(c, 500);
    expect(c.scale).toBe(500);
    advanceClock(c, 0.5);
    expect(c.timeS).toBe(260);
    advanceClockSteps(c, 1 / 60, 60);
    expect(c.timeS).toBeCloseTo(760, 9);
    setTime(c, -0);
    expect(Object.is(c.timeS, -0)).toBe(true);
  });

  it('matches pure TS bit-for-bit across scalar edge cases (-0, NaN, ±Inf, overflow)', () => {
    expect(getClockKernel()).not.toBeNull();

    const scaleInputs = [
      -100,
      -0,
      0,
      Number.MIN_VALUE,
      0.5,
      1,
      MAX_TIME_SCALE,
      MAX_TIME_SCALE + 1,
      1e308,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const s of scaleInputs) {
      const cw: Clock = { timeS: 0, scale: 7 };
      const ct: Clock = { timeS: 0, scale: 7 };
      setTimeScale(cw, s);
      setTimeScaleTs(ct, s);
      expect(Object.is(cw.scale, ct.scale)).toBe(true);
    }

    const timeInputs = [
      -1e12,
      -0,
      0,
      3.15e9,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const t of timeInputs) {
      const cw: Clock = { timeS: 42, scale: 1 };
      const ct: Clock = { timeS: 42, scale: 1 };
      setTime(cw, t);
      setTimeTs(ct, t);
      expect(Object.is(cw.timeS, ct.timeS)).toBe(true);
    }

    const baseTimes = [0, -0, 12.5, 3.15e9, 1e308, Number.NaN, Number.POSITIVE_INFINITY];
    const scales = [-5, -0, 0, 1, 1000, MAX_TIME_SCALE, Number.NaN, Number.POSITIVE_INFINITY];
    const dts = [-1, -0, 0, 1 / 60, 1, 1e305, 1e308, Number.NaN, Number.POSITIVE_INFINITY];

    for (const timeS of baseTimes) {
      for (const scale of scales) {
        for (const dtS of dts) {
          const cw: Clock = { timeS, scale };
          const ct: Clock = { timeS, scale };
          advanceClock(cw, dtS);
          advanceClockTs(ct, dtS);
          expect(Object.is(cw.timeS, ct.timeS)).toBe(true);
        }
      }
    }

    // Multi-step fixed accumulation bit-exact parity including NaN base and overflow break.
    for (const [timeS, scale, dtS, steps] of [
      [0, 1, 1 / 60, 600],
      [-0, 2.5, 0.016, 120],
      [Number.NaN, 10, 0.25, 5],
      [Number.NaN, 0, 0.25, 5],
      [1e308, 1, 5e307, 10],
      [5, 1, -1, 10],
      [5, 1, 1, 0],
    ] as const) {
      const cw: Clock = { timeS, scale };
      const ct: Clock = { timeS, scale };
      advanceClockSteps(cw, dtS, steps);
      for (let i = 0; i < steps; i++) advanceClockTs(ct, dtS);
      expect(Object.is(cw.timeS, ct.timeS)).toBe(true);
    }
  });

  it('executes multi-chunk batch and variable-dt trajectories (> 2,048 items) identically to pure TS', () => {
    const count = MAX_CLOCK_BATCH + 253;
    const dts = new Float64Array(count);
    const timesWasm = new Float64Array(count);
    const timesTs = new Float64Array(count);
    const scalesWasm = new Float64Array(count);
    const scalesTs = new Float64Array(count);

    for (let i = 0; i < count; i++) {
      dts[i] = i % 37 === 0 ? Number.NaN : i % 29 === 0 ? -0.5 : 1 / 60 + (i % 7) * 0.001;
      const baseT = i % 41 === 0 ? Number.NaN : i % 53 === 0 ? 1e308 : i * 10.5;
      const rawS =
        i % 19 === 0 ? Number.NaN : i % 13 === 0 ? -2 : i % 17 === 0 ? 2e5 : 1 + (i % 100);
      timesWasm[i] = baseT;
      timesTs[i] = baseT;
      scalesWasm[i] = rawS;
      scalesTs[i] = rawS;
    }

    // clampTimeScaleBatch
    clampTimeScaleBatch(scalesWasm, count);
    setClockWasmDisabledForTest(true);
    clampTimeScaleBatch(scalesTs, count);
    setClockWasmDisabledForTest(false);
    expectBitExactF64(scalesWasm, scalesTs);

    // advanceClockBatch
    advanceClockBatch(timesWasm, scalesWasm, 1 / 60, count);
    setClockWasmDisabledForTest(true);
    advanceClockBatch(timesTs, scalesTs, 1 / 60, count);
    setClockWasmDisabledForTest(false);
    expectBitExactF64(timesWasm, timesTs);

    // advanceClockDts with per-tick output
    const trajWasm = new Float64Array(count);
    const trajTs = new Float64Array(count);
    const cw: Clock = { timeS: 100, scale: 60 };
    const ct: Clock = { timeS: 100, scale: 60 };
    const endWasm = advanceClockDts(cw, dts, trajWasm, count);
    setClockWasmDisabledForTest(true);
    const endTs = advanceClockDts(ct, dts, trajTs, count);
    setClockWasmDisabledForTest(false);
    expect(Object.is(endWasm, endTs)).toBe(true);
    expect(Object.is(cw.timeS, ct.timeS)).toBe(true);
    expectBitExactF64(trajWasm, trajTs);
  });

  it('meets @arcward/perfkit wall-clock budgets for fixed-step catch-up and batch clock stepping', async () => {
    const batchCount = 4096;
    const times = new Float64Array(batchCount);
    const scales = new Float64Array(batchCount);
    const dts = new Float64Array(batchCount);
    const traj = new Float64Array(batchCount);
    for (let i = 0; i < batchCount; i++) {
      times[i] = i * 100;
      scales[i] = 1 + (i % 60);
      dts[i] = 1 / 60;
    }

    // Real budget (100,000 fixed ticks in advanceClockSteps): 2 ms
    setClockWasmDisabledForTest(false);
    const stepsWasm = await measureBudget(
      () => {
        const c: Clock = { timeS: 0, scale: 60 };
        advanceClockSteps(c, 1 / 60, 100_000);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setClockWasmDisabledForTest(true);
    const stepsTs = await measureBudget(
      () => {
        const c: Clock = { timeS: 0, scale: 60 };
        advanceClockSteps(c, 1 / 60, 100_000);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    // Real budget (16x 4,096-clock batch + 4,096 variable-dt trajectory): 2 ms
    setClockWasmDisabledForTest(false);
    const batchWasm = await measureBudget(
      () => {
        const c: Clock = { timeS: 0, scale: 60 };
        for (let r = 0; r < 16; r++) {
          advanceClockBatch(times, scales, 1 / 60, batchCount);
          advanceClockDts(c, dts, traj, batchCount);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setClockWasmDisabledForTest(true);
    const batchTs = await measureBudget(
      () => {
        const c: Clock = { timeS: 0, scale: 60 };
        for (let r = 0; r < 16; r++) {
          advanceClockBatch(times, scales, 1 / 60, batchCount);
          advanceClockDts(c, dts, traj, batchCount);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    setClockWasmDisabledForTest(false);

    const stepsSpeedup = stepsTs.normalisedMs / Math.max(stepsWasm.normalisedMs, 1e-6);
    const batchSpeedup = batchTs.normalisedMs / Math.max(batchWasm.normalisedMs, 1e-6);
    console.info(
      `sim/clock WASM steps(100k): ${stepsWasm.ms.toFixed(3)}ms (norm=${stepsWasm.normalisedMs.toFixed(3)}ms vs TS ${stepsTs.normalisedMs.toFixed(3)}ms, ${stepsSpeedup.toFixed(2)}x) | ` +
        `batch(16x4096): ${batchWasm.ms.toFixed(3)}ms (norm=${batchWasm.normalisedMs.toFixed(3)}ms vs TS ${batchTs.normalisedMs.toFixed(3)}ms, ${batchSpeedup.toFixed(2)}x)`,
    );

    // AGENTS.md Rule 9: assert constant 10x upper bound against real 2 ms budgets (no relative ratio assertions).
    expect(stepsWasm.normalisedMs).toBeLessThan(2 * 10);
    expect(batchWasm.normalisedMs).toBeLessThan(2 * 10);
  });
});
