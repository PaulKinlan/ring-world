# Fix #5123: Stabilize `caves/wasm.test.ts` sub-millisecond timing flake under parallel `pnpm check` load

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`render-trees`)
- **Issue:** `#5123` (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-5123-caves-wasm-timing-flake`

## Root Cause

In `packages/worldgen/src/caves/wasm.test.ts`, the `accelerates 18^3 chunk SDF evaluation below 0.5 ms vs pure TS via measureBudget` benchmark timed a single `18^3` chunk call (`~0.365 ms` uncontended) per `measureBudget` round without `forcePause`:

1. **Sub-millisecond preemption spikes:** Measuring one `~0.36 ms` call is shorter than a single OS scheduling quantum or GC interrupt (`~2-3 ms`). When one interrupt landed inside `[t0, t1]` while `runCpuRef()` immediately afterward ran uncontended (`runnerFactor = 1.00`), the spike added straight onto `normalisedMs` (`expected 3.25 to be less than 2.5`).
2. **Skipped adaptive pauses locally:** `packages/perfkit/src/perf.ts` only sleeps `pauseMs` when `forcePause || ciEnv || lastRunnerFactor > 1.25`. Locally without `CI=1`, back-to-back rounds ran with zero delay inside the same burst of parallel Vitest workers.
3. **Minimal warmup:** `warmups: 2` ran only two single chunk evaluations before timing began, before V8 TurboFan/Wasm tier-up fully settled.

## Changes

- `packages/worldgen/src/caves/wasm.test.ts`:
  - Batch `batchChunks = 8` chunk evaluations per timed `measureBudget` round (`evalPointBatch` / `evalWasmBatch`) and divide `normalisedMs` and `ms` by `batchChunks`, matching `packages/worldgen/src/volume/wasm.test.ts`.
  - Increase warmup/round pacing with explicit yields (`rounds: 5, warmups: 3, pauseMs: 5, forcePause: true` for TS; `rounds: 10, warmups: 4, pauseMs: 10, forcePause: true` for WASM batch).
  - Kept the exact `0.25 ms` budget and Rule-9 `10×` limit (`expect(wasmNormPerChunkMs).toBeLessThan(2.5)`) intact without skipping or weakening any assertion.

## Checks & Measurements

- `pnpm --filter @arcward/worldgen exec vitest run --project node --repeats 5 src/caves/wasm.test.ts`:
  - `6/6` iterations passed (`2.12 s` total; `~250 ms` average per test run).
  - Measured `wasmBatch` per-chunk normalised time across 6 consecutive runs: `0.274 ms` – `0.284 ms` (`runner 1.00`, `3.40x`–`3.67x` vs `tsPoint` `0.967 ms` – `1.023 ms`), tightly clustered vs single-call `0.365 ms`.
- `pnpm check --browser=none` (prior to log finalization, parallel load across 5 packages):
  - `[caves-wasm] 18^3 chunk: tsPoint=0.779 ms (raw 1.137), wasmBatch=0.131 ms (raw 0.318, 5.93x, runner 3.04)` — zero flake under 3.04× contention (`14/14` uncached tasks passed in `79 s`, `@arcward/worldgen:test:node` `144 passed | 1 skipped (145)` / `801 passed | 1 skipped (802)`).
- Re-verified `pnpm check --browser=none` cleanly on the final committed SHA after merging latest `origin/main` (`699b01607`); full Chromium/Metal `pnpm check --strict` (for `@arcward/worldgen:test:browser`) queued for `[chromium-slot]`.
