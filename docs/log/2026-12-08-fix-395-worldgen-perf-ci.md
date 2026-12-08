# 2026-12-08 — fix #395: Eliminate CI contention and warmup gaps in `@arcward/worldgen` perf tests

Tool/model: Antigravity (`coordinator` / `gemini-flash-worker`)
Issue: `#395` (`main-red` at `8189236` and `f90ccee`)
Branch: `antigravity/fix-395-worldgen-perf-ci`

## Root Cause

Two consecutive `Main` runs (`pnpm check:all --concurrency=3` on 2-core GitHub Actions runners) failed solely on shared-CI contention in `@arcward/worldgen`:
1. `8189236` (`run 48077785037`): `packages/worldgen/src/climate/climate.test.ts:194` failed with `308.79 ms >= 200 ms` on `climate grid great (1024 x 25)`. All three retries ran back-to-back with `0 ms` pause inside one concurrent CPU burst (on `f90ccee`, the exact same check ran in `92.99 ms`).
2. `f90ccee` (`run 48078677025`): `packages/worldgen/src/terrain/perf.browser.test.ts:59` failed with `generateTile (great) L0 = 40.085 ms >= 40 ms` while `water/carve/perf.browser.test.ts` ran concurrently (that same run measured `uncarved height for a tile = 28.143–30.509 ms` and `network + carve prep = 285.7–679.7 ms`). Furthermore, `terrain/perf.browser.test.ts` warmed `{ ts: 0..5, tu: 0 }` instead of the timed wrap tiles `{ ts: (count0 - 3 + i) % count0, tu: i - 3 }` (leaving lazy province water-network prep unwarmed before timing), and `25 ms` pauses across `5` retries spanned only `100 ms` (inside a single `285–680 ms` concurrent burst).

## Changes

- `packages/worldgen/src/climate/climate.test.ts`:
  - Replaced synchronous 3-iteration loop with `bestOf(5, ..., 100)` (`100 ms` async spacing spanning `>400 ms`) across fresh `ctxFor('climate-perf-' + name + '-' + r, overrides)` contexts, and `bestOf(3, ..., 100)` for `climateInto`.
  - Kept the exact `10x` limits untouched (`200 ms` per grid, `10_000 ns` per sample).
- `packages/worldgen/src/terrain/perf.browser.test.ts`:
  - Added warmup of the timed wrap tiles (`{ ts: (count0 - 3 + i) % count0, tu: i - 3 }`) and exact `heightAt` stride (`(i * 19) % count0, ...`) so lazy province water-network prep runs before timing.
  - Increased spacing to `bestOf(6, ..., 100)` (`>500 ms` span) for `l0Ms` and `heightUs` while keeping the exact `BUDGETS.tileGenMs * 10` (`40 ms`) and `BUDGETS.heightAtUs * 10` (`50 us`) ceilings untouched.

## Verification

- `pnpm exec biome check packages/worldgen/src/climate/climate.test.ts packages/worldgen/src/terrain/perf.browser.test.ts`: clean (`0` fixes needed).
- `pnpm --filter @arcward/worldgen lint`: passed (`91` files checked).
- `pnpm --filter @arcward/worldgen typecheck`: passed (`0` errors).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/climate/climate.test.ts`: **9/9 passed** (`bishop 3.40 ms`, `great 12.06 ms`, `orbital 11.81 ms`, `small 9.14 ms`, `tuned 2.91 ms`, `climateInto 379 ns/sample`).
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/terrain/perf.browser.test.ts`: **1/1 passed** in `4.21 s` (`great 1.925 / 1.804 ms`, `orbital 1.627 / 1.479 ms`, `small 1.796 / 1.512 ms`, `tuned 1.654 / 1.347 ms`, `heightAt 0.847 us/call`, `sampleCoarse 0.173 us/call`).
