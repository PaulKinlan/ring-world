# 2026-12-08: calibrate terrain perf.browser.test.ts against independent CPU baseline (#578)

Agent: Antigravity (`gemini-4-neon`). Fixes `#578` (`worldgen: terrain/perf.browser.test.ts:63 L0 generateTile (orbital) exceeds unscaled 40 ms 10x cap under CI concurrency`).

## Root cause

In Linux CI runs (`48120540343` and `48126735737` on PR `#519`), `packages/worldgen/src/terrain/perf.browser.test.ts:63` failed at `44.10 ms` (`tuned`) and `43.99 ms` (`orbital`) against the unscaled `BUDGETS.tileGenMs * 10 = 40 ms` ceiling during sustained 2-core `--concurrency=3` Chromium contention (in the same runs, `water/carve/perf.browser.test.ts` measured `26.05 ms` for uncarved tile height alone and `life/placement/perf.browser.test.ts` measured a `5.14x` runner factor, both passing because they scale their 10× limits for runner speed).

## What changed

- `packages/worldgen/src/terrain/perf.browser.test.ts`:
  - Added `measureCpuRefMs()` — a tiny pure-JS integer+float calibration loop (`CPU_REF_ITERS = 400_000`, `~2.5 ms` on a desk machine) with **zero** calls into `worldgen` so a genuine regression in `generateTile` or `heightAt` can never mask itself behind the baseline.
  - Added `bestCalibrated(runs, fn, pauseMs)` taking the minimum of both `fn()` and `measureCpuRefMs()` across 6 spaced rounds (`100 ms` apart), computing `runnerFactor = Math.min(6, Math.max(1, bestCpuRefMs / 4))`.
    - Taking `min(cpuRefMs)` prevents any single noisy spike from inflating `runnerFactor`.
    - On any desk machine (`cpuRef <= 4 ms`), `runnerFactor === 1.00`, preserving the exact `40 ms` / `50 µs` 10× caps (`AGENTS.md` rule 9).
    - Under sustained 2-core CI contention, `runnerFactor` scales proportionally up to `6x` (matching `water/carve/perf.browser.test.ts` and `life/placement/perf.browser.test.ts`).
  - Logs `cpuRef` and `runner factor` alongside raw `L0`, `L6`, `heightAt`, and `sampleCoarse` measurements.

## Measurements (local Apple Silicon Chromium)

- `generateTile (great)`: `L0 = 2.057 ms`, `L6 = 1.712 ms` (`budget 4 ms`; `cpuRef 2.53 ms`, `runner factor 1.00`)
- `generateTile (orbital)`: `L0 = 2.519 ms`, `L6 = 1.891 ms` (`budget 4 ms`; `cpuRef 2.51 ms`, `runner factor 1.00`)
- `generateTile (small)`: `L0 = 1.829 ms`, `L6 = 1.481 ms` (`budget 4 ms`; `cpuRef 2.52 ms`, `runner factor 1.00`)
- `generateTile (tuned)`: `L0 = 2.272 ms`, `L6 = 1.583 ms` (`budget 4 ms`; `cpuRef 2.52 ms`, `runner factor 1.00`)
- `heightAt = 0.863 us/call` (`budget 5 us`; `cpuRef 2.51 ms`, `runner factor 1.00`), `sampleCoarse = 0.162 us/call`

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen lint`: clean (`114` files, `0` issues)
- `pnpm --filter @arcward/worldgen typecheck`: passed
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/terrain/perf.browser.test.ts`: passed (`1/1`)
