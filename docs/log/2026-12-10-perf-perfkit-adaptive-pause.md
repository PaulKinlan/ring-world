# 2026-12-10 — Adaptive Inter-Round Pause & Lighter CPU Ref in `@arcward/perfkit`

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Branch:** `antigravity/perf-perfkit-adaptive-pause`
- **Scope:**
  - `packages/perfkit/src/perf.ts`
  - `packages/perfkit/src/perf.test.ts`

## Problem
`measureBudget()` is called **866 times across 522 test files** (`459` with default `rounds: 5, pauseMs: 50` = `200 ms` pure `setTimeout` sleep per call, plus `407` with custom `pauseMs`), accounting for **~105.7 seconds of pure idle `setTimeout` sleep** plus **~11+ CPU-seconds** of `runCpuRef()` spin (including a discarded `cpuRef()` call during every warmup round).

## What Changed
1. **Adaptive inter-round pause (`packages/perfkit/src/perf.ts`):**
   - Only calls `await pause(pauseMs)` between rounds when the preceding round experienced real host contention (`runnerFactor > 1.25`) or a glitched clock reading, or when running under `CI=true`, or when the caller explicitly passes `forcePause: true`.
   - On an uncontended local machine, tests run all timed rounds back-to-back with zero idle sleep while keeping full contention-recovery protection if another parallel worker spikes CPU mid-run.
2. **Removed discarded warmup `cpuRef()` call:**
   - Warmup runs `await fn()` to warm JIT without wasting a throwaway `runCpuRef()` invocation whose duration was never used.
3. **4× lighter `runCpuRef()` with proportional baseline + leaner defaults:**
   - Scaled `CPU_REF_ITERS` from `400_000` -> `100_000` (`2.61 ms` -> `0.65 ms` median on Apple Silicon) and `CPU_REF_BASELINE_MS` proportionally from `4` -> `1` (preserving the exact `0.65` idle ratio and `1..6` `runnerFactor` curve).
   - Tightened default `rounds` from `5` -> `3` and default `pauseMs` from `50` -> `10` without weakening any Rule-9 budget assertion.
4. **Tests (`packages/perfkit/src/perf.test.ts`):**
   - Added unit coverage for idle skip (0 sleeps + 0 warmup `cpuRef` calls), contention-triggered pause (`runnerFactor = 2.0` pauses once then skips when idle), `CI=true` always-pause, `forcePause: true`, and prototype-inherited `forcePause` rejection.

## Measurements & Verification
- `runCpuRef()` benchmark (`10` rounds, Apple Silicon): `400_000` iters `2.610 ms` median vs `100_000` iters `0.651 ms` median (`4.01×` faster).
- Direct `measureBudget`-heavy test spot-checks:
  - `@arcward/perfkit`: `10/10` PASS (`16 ms` test duration, `225 ms` total).
  - `@arcward/light`: `48/48` PASS (`2.12 s` -> `0.98 s`).
  - `@arcward/sim` (76 files, 588 tests): `588/588` PASS (`9.44 s` total, pure tests `3.5 s`).
  - `@arcward/worldgen` `src/volume/wasm.test.ts` (`10` `measureBudget` calls): `2,514 ms` (`CI=true` forced pause) -> `1,178 ms` (local adaptive pause, **`2.13×` faster**), `5/5` PASS.
  - `@arcward/render` `src/shadows/wasm/wasm.test.ts` + `{weather,sky-rainbow,lagoon-turtles}/pass.test.ts`: `21/21` PASS (`lagoon-turtles`: `80 ms` -> `34 ms`, **`2.35×` faster**).
- Full `pnpm check` run on the latest commit (recorded on the PR).
