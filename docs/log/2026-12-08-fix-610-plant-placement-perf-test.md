# 2026-12-08 — Fix `#610`: calibrate `life/placement/perf.browser.test.ts` against independent CPU loop

- **Tool / model:** Antigravity (`auto`, worker `worldgen-terrain`)
- **Issue:** `#610` (`bug(worldgen/plants): life/placement/perf.browser.test.ts:82 exceeds uncalibrated 20 ms 10x cap under CI concurrency`)
- **Branch:** `antigravity/fix-610-plant-placement-perf-test` (off `origin/main@a316a8b`)

## What changed

1. **`packages/worldgen/src/life/placement/perf.browser.test.ts`**
   - Replaced the short `bestOf(5, ..., 25)` loop + separate `evalBaseHeightNormalised` ratio (`slow = max(1, baseTileMs / BUDGETS.tileGenMs)`) with the independent pure-JS `measureCpuRefMs()` (`CPU_REF_ITERS = 400_000`, `DESKTOP_CPU_REF_MS = 4`, `MAX_RUNNER_FACTOR = 6`) and paired spaced `bestCalibrated(6, ..., 100)` pattern established in `#588` (`packages/worldgen/src/terrain/perf.browser.test.ts`).
   - Why:
     - Previously, `5` rounds spaced `25 ms` apart spanned only `100 ms`, allowing a single host/CI preemption burst to leave `perTileMs` above `20 ms` (`22.049 ms` on `PR #599` run `48132285493`) while a separate uncontended `evalBaseHeightNormalised` run collapsed `slow` to `1.0`.
     - Pairing `placePlants` and `measureCpuRefMs()` across `6` rounds spaced `100 ms` apart (`> 500 ms` per preset) and taking the minimum of both keeps `runnerFactor = 1.00` on desktop machines (preserving the unscaled `10× = 20 ms` cap under `AGENTS.md` rule 9), scales proportionally only under sustained 2-core CI contention (capped at `6×`), and uses zero worldgen calls in the calibration loop so a real plant-placement or terrain regression can never mask itself behind the baseline.

## Verification & measurements

- `pnpm exec biome check packages/worldgen/src/life/placement/perf.browser.test.ts` — PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/worldgen typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/worldgen exec vitest run src/life/placement/perf.browser.test.ts` (headless Chromium on Apple Silicon, `chromium-isolated`, **1/1 PASS in `2.72 s` / `3.71 s` total**):
  - `great`: `1.986 ms/tile` (budget `2 ms`, `4` tiles, `cpuRef 2.42 ms`, `runnerFactor 1.00`)
  - `orbital`: `2.128 ms/tile` (budget `2 ms`, `4` tiles, `cpuRef 2.18 ms`, `runnerFactor 1.00`)
  - `small`: `1.192 ms/tile` (budget `2 ms`, `4` tiles, `cpuRef 2.17 ms`, `runnerFactor 1.00`)
  - `tuned`: `1.621 ms/tile` (budget `2 ms`, `4` tiles, `cpuRef 2.17 ms`, `runnerFactor 1.00`)
