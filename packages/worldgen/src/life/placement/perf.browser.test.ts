// Chromium performance budget test for `placePlants` (AGENTS.md rule 9: 2 ms budget, fail at 10x = 20 ms).
// Per terrain/perf.browser.test.ts (#588), the 10x cap is scaled on slow/contended CI runners
// against an independent pure-JS CPU loop (zero worldgen calls) paired across spaced rounds so
// brief CI preemption bursts do not flake the check and a real plant/terrain regression cannot
// mask itself behind an internal worldgen baseline.
import { floorMod, PLANT_TILE_LEVEL, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { placePlants } from './place.ts';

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

async function bestCalibrated(
  runs: number,
  fn: () => number,
  pauseMs = 100,
): Promise<CalibratedBest> {
  // Take the minimum of both `fn()` and `measureCpuRefMs()` across spaced rounds so a single
  // transient spike in the calibration loop cannot inflate `runnerFactor`, while sustained CI
  // contention across the >500 ms window scales both proportionally.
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

describe('plant placement performance budgets (Chromium)', () => {
  it('places a 256 m forested tile well within 10x of the 2 ms budget', async () => {
    // Warm up the independent CPU reference loop so V8 TurboFan compiles it before timing.
    measureCpuRefMs();
    measureCpuRefMs();

    const budgetMs = 2;
    for (const presetName of ['great', 'orbital', 'small', 'tuned'] as const) {
      const { spec } = ringSpecFromName(`plant-perf-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);

      // Find 4 populated land tiles (so we benchmark real work, not empty sea or lake tiles),
      // spread around the whole ring: on the great ring the first thousands of km are a lake.
      const keys: Array<{ level: number; ts: number; tu: number }> = [];
      for (let i = 0; i < 600 && keys.length < 4; i++) {
        const key = {
          level: PLANT_TILE_LEVEL,
          ts: floorMod(Math.floor((i * 0.618034 * count2) % count2), count2),
          tu: (i % 5) - 2,
        };
        if (placePlants(ctx, key).count >= 40) keys.push(key);
      }
      if (keys.length === 0) keys.push({ level: PLANT_TILE_LEVEL, ts: 0, tu: 0 });

      // Warm up JIT across all 4 tiles so V8 TurboFan stabilizes before measuring.
      let sink = 0;
      for (let w = 0; w < 4; w++) {
        for (let i = 0; i < 4; i++) {
          sink += placePlants(ctx, keys[i % keys.length] as (typeof keys)[number]).count;
        }
      }

      // Six spaced rounds (4 tiles each, spanning >500 ms) paired with the independent CPU
      // reference loop so concurrent 2-core CI contention scales the limit without masking
      // genuine plant-placement or terrain regressions.
      const result = await bestCalibrated(6, () => {
        const t0 = performance.now();
        for (let i = 0; i < 4; i++) {
          sink += placePlants(ctx, keys[i % keys.length] as (typeof keys)[number]).count;
        }
        return (performance.now() - t0) / 4;
      });

      console.log(
        `[chromium-plants] placePlants (${presetName}): ${result.ms.toFixed(3)} ms/tile (budget ${budgetMs} ms; ${keys.length} tiles; cpuRef ${result.cpuRefMs.toFixed(2)} ms, runner factor ${result.runnerFactor.toFixed(2)})`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      expect(Number.isFinite(cpuRefSink)).toBe(true);
      // Real budget: 2 ms/tile (12, performance table); fail only at 10x = 20 ms (AGENTS.md rule 9),
      // scaled up only when the independent CPU baseline shows shared CI runner contention.
      expect(result.ms).toBeLessThan(budgetMs * 10 * result.runnerFactor);
    }
  });
});
