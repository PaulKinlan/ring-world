// Game time: float64 seconds since the ring's epoch. Time scale changes how fast game time
// runs (for day/night, seasons), never how fast the player moves.
// Hot scalar and batch operations execute in the zero-import WebAssembly kernel
// (`./wasm/clock-kernel.wat`) with transparent pure-TS fallback.
import type { Clock } from '../core/types.ts';
import { getClockKernel, MAX_CLOCK_BATCH } from './wasm/runtime.ts';

/** 100,000x: a 30-hour day passes in about a second. */
export const MAX_TIME_SCALE = 100_000;

/** Pure-TS reference implementation of {@link setTimeScale}. */
export function setTimeScaleTs(clock: Clock, x: number): void {
  clock.scale = Number.isFinite(x) ? Math.min(MAX_TIME_SCALE, Math.max(0, x)) : 1;
}

export function setTimeScale(clock: Clock, x: number): void {
  const kernel = getClockKernel();
  if (kernel !== null) {
    clock.scale = kernel.exports.clamp_time_scale(x, MAX_TIME_SCALE);
    return;
  }
  setTimeScaleTs(clock, x);
}

/** Pure-TS reference implementation of {@link setTime}. */
export function setTimeTs(clock: Clock, timeS: number): void {
  if (Number.isFinite(timeS)) clock.timeS = timeS;
}

export function setTime(clock: Clock, timeS: number): void {
  const kernel = getClockKernel();
  if (kernel !== null) {
    clock.timeS = kernel.exports.select_time(clock.timeS, timeS);
    return;
  }
  setTimeTs(clock, timeS);
}

/** Pure-TS reference implementation of {@link advanceClock}. */
export function advanceClockTs(clock: Clock, dtS: number): void {
  if (!Number.isFinite(dtS) || dtS <= 0) return;
  const scale = Number.isFinite(clock.scale) && clock.scale > 0 ? clock.scale : 0;
  if (scale === 0) return;
  const delta = dtS * scale;
  if (!Number.isFinite(delta)) return;
  const base = Number.isFinite(clock.timeS) ? clock.timeS : 0;
  const next = base + delta;
  if (Number.isFinite(next)) clock.timeS = next;
}

export function advanceClock(clock: Clock, dtS: number): void {
  const kernel = getClockKernel();
  if (kernel !== null) {
    clock.timeS = kernel.exports.advance_clock_once(clock.timeS, clock.scale, dtS);
    return;
  }
  advanceClockTs(clock, dtS);
}

/**
 * Advances `clock` for `steps` fixed ticks of `dtS` with bit-exact accumulation matching
 * `steps` calls to {@link advanceClock}.
 */
export function advanceClockSteps(clock: Clock, dtS: number, steps: number): void {
  const n = steps > 0 && Number.isFinite(steps) ? Math.floor(steps) : 0;
  if (n <= 0) return;
  const kernel = getClockKernel();
  if (kernel !== null && n <= 0x7fff_ffff) {
    clock.timeS = kernel.exports.advance_clock_steps(clock.timeS, clock.scale, dtS, n);
    return;
  }
  for (let i = 0; i < n; i++) advanceClockTs(clock, dtS);
}

/**
 * Advances `clock` across a variable `dts` sequence, optionally recording each tick's `timeS`
 * into `outTimes`, chunked in static WASM memory with pure-TS fallback.
 */
export function advanceClockDts(
  clock: Clock,
  dts: Float64Array,
  outTimes?: Float64Array,
  count = outTimes ? Math.min(dts.length, outTimes.length) : dts.length,
): number {
  const n = Math.max(0, count | 0);
  const kernel = getClockKernel();
  if (kernel !== null && n > 0) {
    const dtBuf = kernel.batchDtsF64;
    const trajBuf = kernel.batchTrajOutF64;
    let t = clock.timeS;
    const scale = clock.scale;
    for (let base = 0; base < n; base += MAX_CLOCK_BATCH) {
      const chunk = Math.min(MAX_CLOCK_BATCH, n - base);
      dtBuf.set(dts.subarray(base, base + chunk));
      t = kernel.exports.advance_clock_dts(t, scale, chunk);
      if (outTimes) outTimes.set(trajBuf.subarray(0, chunk), base);
    }
    clock.timeS = t;
    return t;
  }
  for (let i = 0; i < n; i++) {
    advanceClockTs(clock, dts[i] ?? 0);
    if (outTimes) outTimes[i] = clock.timeS;
  }
  return clock.timeS;
}

/** Advances `count` independent `(times[i], scales[i])` clocks in place by `dtS`. */
export function advanceClockBatch(
  times: Float64Array,
  scales: Float64Array,
  dtS: number,
  count = Math.min(times.length, scales.length),
): Float64Array {
  const n = Math.max(0, count | 0);
  const kernel = getClockKernel();
  if (kernel !== null && n > 0) {
    const tBuf = kernel.batchTimesF64;
    const sBuf = kernel.batchScalesF64;
    for (let base = 0; base < n; base += MAX_CLOCK_BATCH) {
      const chunk = Math.min(MAX_CLOCK_BATCH, n - base);
      tBuf.set(times.subarray(base, base + chunk));
      sBuf.set(scales.subarray(base, base + chunk));
      kernel.exports.advance_clock_batch(chunk, dtS);
      times.set(tBuf.subarray(0, chunk), base);
    }
    return times;
  }
  const tmp: Clock = { timeS: 0, scale: 0 };
  for (let i = 0; i < n; i++) {
    tmp.timeS = times[i] ?? 0;
    tmp.scale = scales[i] ?? 0;
    advanceClockTs(tmp, dtS);
    times[i] = tmp.timeS;
  }
  return times;
}

/** Clamps `count` scale values in place to `[0, MAX_TIME_SCALE]` (non-finite -> `1`). */
export function clampTimeScaleBatch(scales: Float64Array, count = scales.length): Float64Array {
  const n = Math.max(0, count | 0);
  const kernel = getClockKernel();
  if (kernel !== null && n > 0) {
    const sBuf = kernel.batchScalesF64;
    for (let base = 0; base < n; base += MAX_CLOCK_BATCH) {
      const chunk = Math.min(MAX_CLOCK_BATCH, n - base);
      sBuf.set(scales.subarray(base, base + chunk));
      kernel.exports.clamp_time_scale_batch(chunk, MAX_TIME_SCALE);
      scales.set(sBuf.subarray(0, chunk), base);
    }
    return scales;
  }
  const tmp: Clock = { timeS: 0, scale: 1 };
  for (let i = 0; i < n; i++) {
    setTimeScaleTs(tmp, scales[i] ?? Number.NaN);
    scales[i] = tmp.scale;
  }
  return scales;
}
