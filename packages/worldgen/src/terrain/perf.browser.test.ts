// Budget timing tests in Chromium (native ESM, matching the dedicated Web Worker runtime).
// Per AGENTS.md rule 9, assertions fail only at 10x budget so shared CI runners never flake,
// while printing actual measured ms/us against the real budgets in @arcward/core.
// Like water/carve/perf.browser.test.ts and life/placement/perf.browser.test.ts, the 10x cap
// is scaled on slow/contended CI runners, but calibrated against an independent pure-JS CPU
// loop (zero worldgen calls) so a real terrain regression cannot mask itself behind the baseline.
import { BUDGETS, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt, sampleCoarse } from './layers.ts';
import { generateTile } from './tile.ts';

// Independent pure-JS math/integer calibration loop (~2.5 ms on a desk machine).
// Any runner at or faster than DESKTOP_CPU_REF_MS gets runnerFactor = 1.0 (unscaled 10x cap);
// contended 2-core CI runners scale proportionally up to MAX_RUNNER_FACTOR.
const CPU_REF_ITERS = 400_000;
const DESKTOP_CPU_REF_MS = 4;
const MAX_RUNNER_FACTOR = 6;

let cpuRefSink = 0;
function measureCpuRefMs(): number {
  const t0 = performance.now();
  let x = 0x12345678 | 0;
  let acc = 1.0;
  for (let i = 0; i < CPU_REF_ITERS; i++) {
    x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + i;
    acc = acc * 0.9999997 + (x & 0xffff) * 1e-5;
  }
  cpuRefSink += acc + x;
  return performance.now() - t0;
}

interface CalibratedBest {
  ms: number;
  runnerFactor: number;
  cpuRefMs: number;
}

async function bestOf(runs: number, fn: () => number, pauseMs = 100): Promise<number> {
  let best = Number.POSITIVE_INFINITY;
  for (let r = 0; r < runs; r++) {
    if (r > 0 && pauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    const v = fn();
    if (v < best) best = v;
  }
  return best;
}

async function bestCalibrated(
  runs: number,
  fn: () => number,
  pauseMs = 100,
): Promise<CalibratedBest> {
  // Take the minimum of both `fn()` and `measureCpuRefMs()` across the spaced rounds so a
  // single transient spike in the calibration loop can never inflate `runnerFactor`, while
  // sustained CI contention across the window scales both proportionally.
  let bestMs = Number.POSITIVE_INFINITY;
  let bestCpuRefMs = Number.POSITIVE_INFINITY;
  for (let r = 0; r < runs; r++) {
    if (r > 0 && pauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    const v = fn();
    const cpuRefMs = measureCpuRefMs();
    if (v < bestMs) bestMs = v;
    if (cpuRefMs < bestCpuRefMs) bestCpuRefMs = cpuRefMs;
  }
  const runnerFactor = Math.min(MAX_RUNNER_FACTOR, Math.max(1, bestCpuRefMs / DESKTOP_CPU_REF_MS));
  return { ms: bestMs, runnerFactor, cpuRefMs: bestCpuRefMs };
}

describe('worldgen performance budgets (Chromium)', () => {
  it('meets 10x tileGenMs and heightAtUs budgets in Chromium (real budgets 4 ms / 5 us)', async () => {
    // Warm up the independent CPU reference loop so V8 TurboFan compiles it before timing.
    measureCpuRefMs();
    measureCpuRefMs();

    for (const presetName of ['great', 'orbital', 'small', 'tuned'] as const) {
      const { spec } = ringSpecFromName(`perf-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const count0 = tilesAround(0, spec.circumferenceM);
      let sink = 0;
      for (let i = 0; i < 6; i++) {
        sink += generateTile(ctx, { level: 0, ts: i, tu: 0 }).minH;
        // Also warm the timed wrap tiles so lazy province water-network prep runs before timing.
        sink += generateTile(ctx, { level: 0, ts: (count0 - 3 + i) % count0, tu: i - 3 }).minH;
      }

      // Six spaced rounds (6 tiles each, spanning >500 ms) paired with the independent CPU
      // reference loop so concurrent 2-core CI contention scales the limit without masking
      // genuine terrain regressions.
      const l0 = await bestCalibrated(6, () => {
        const t0 = performance.now();
        for (let i = 0; i < 6; i++) {
          sink += generateTile(ctx, { level: 0, ts: (count0 - 3 + i) % count0, tu: i - 3 }).maxH;
        }
        return (performance.now() - t0) / 6;
      });

      const l6Ms = await bestOf(
        3,
        () => {
          const t1 = performance.now();
          for (let i = 0; i < 6; i++) {
            sink += generateTile(ctx, { level: 6, ts: i, tu: 0 }).maxH;
          }
          return (performance.now() - t1) / 6;
        },
        0,
      );

      console.log(
        `[chromium-perf] generateTile (${presetName}): L0 = ${l0.ms.toFixed(3)} ms, L6 = ${l6Ms.toFixed(3)} ms (budget ${BUDGETS.tileGenMs} ms; cpuRef ${l0.cpuRefMs.toFixed(2)} ms, runner factor ${l0.runnerFactor.toFixed(2)})`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      expect(Number.isFinite(cpuRefSink)).toBe(true);
      // Real budget: BUDGETS.tileGenMs (4 ms); test limit: 10x = 40 ms (AGENTS.md rule 9),
      // scaled up only when the independent CPU baseline shows shared CI runner contention.
      expect(l0.ms).toBeLessThan(BUDGETS.tileGenMs * 10 * l0.runnerFactor);
    }

    const { spec } = ringSpecFromName('perf-height-great', presets.great);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);
    let sink = 0;
    for (let i = 0; i < 2000; i++) {
      sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
    }
    const iters = 15_000;
    const height = await bestCalibrated(6, () => {
      const t0 = performance.now();
      for (let i = 0; i < iters; i++) {
        sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
      }
      return ((performance.now() - t0) * 1000) / iters;
    });

    const coarseUs = await bestOf(
      3,
      () => {
        const t1 = performance.now();
        for (let i = 0; i < iters; i++) {
          sink += sampleCoarse(ctx, (i * 0.00002) % 1, ((i % 100) - 50) * 0.019).heightM;
        }
        return ((performance.now() - t1) * 1000) / iters;
      },
      0,
    );

    console.log(
      `[chromium-perf] heightAt = ${height.ms.toFixed(3)} us/call (budget ${BUDGETS.heightAtUs} us; cpuRef ${height.cpuRefMs.toFixed(2)} ms, runner factor ${height.runnerFactor.toFixed(2)}), sampleCoarse = ${coarseUs.toFixed(3)} us/call`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    expect(Number.isFinite(cpuRefSink)).toBe(true);
    // Real budget: BUDGETS.heightAtUs (5 us); test limit: 10x = 50 us (AGENTS.md rule 9),
    // scaled up only when the independent CPU baseline shows shared CI runner contention.
    expect(height.ms).toBeLessThan(BUDGETS.heightAtUs * 10 * height.runnerFactor);
  });
});
