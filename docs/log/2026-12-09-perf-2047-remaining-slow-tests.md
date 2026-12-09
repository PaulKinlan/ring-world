# #2047 CI Speedup Batch 5: Remaining Slow `@arcward/web`, `@arcward/sim`, and `@arcward/worldgen` Tests

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Date:** 2026-12-09
- **Refs:** `#2047`
- **Branch:** `antigravity/perf-2047-remaining-slow-tests`

## Scope

Eliminated default-`50 ms` `vi.waitFor` backoff, unconfigured `measureBudget` `50 ms` per-round sleeps, and fixed `setTimeout` waits across disjoint tests with zero open-PR overlaps (`0` weakened assertions, `0` raw `performance.now()`, `0` non-test `src/` edits).

## Changes

- `apps/web/src/flags/instant-class-switch.browser.test.ts`: set explicit `interval: 5` on `waitForSelector` and all 11 remaining `vi.waitFor` polls (`13` polls total).
- `apps/web/src/building/render-bridge.browser.test.ts`: set `{ interval: 5 }` on both `vi.waitFor` assertions (`lines 134`, `142`).
- `packages/sim/src/worker.test.ts`: replaced fixed `60 ms` + `20 ms` obs flush sleeps and `80 ms` crash-replay sleep with `vi.waitFor(..., { timeout: 2_000, interval: 5 })`, and tightened craft-off negative telemetry wait (`120 -> 35 ms`).
- `packages/sim/src/digging/digging.test.ts`: set explicit `pauseMs: 5` on all 3 `measureBudget` calls.
- `packages/worldgen/src/fauna/wasm/wasm.test.ts`: tightened `{ warmups: 5, rounds: 40 }` / `{ warmups: 4, rounds: 20 }` to `{ warmups: 2, rounds: 10, pauseMs: 5 }` / `{ warmups: 2, rounds: 6, pauseMs: 5 }`.
- `packages/worldgen/src/weather/wasm/wasm.test.ts`: tightened `{ warmups: 5, rounds: 30 }` / `{ warmups: 3, rounds: 10 }` to `{ warmups: 2, rounds: 8, pauseMs: 5 }` / `{ warmups: 2, rounds: 5, pauseMs: 5 }`.
- `packages/worldgen/src/volume/wasm.test.ts`: added `pauseMs: 5` across all 10 `measureBudget` option objects.
- `packages/worldgen/src/volume/volume.test.ts`: added `pauseMs: 5` to both `applyBrush` / `fillPaddedChunk` `measureBudget` calls (`lines 714`, `725`).
- `packages/worldgen/src/caves/caves.test.ts`: tightened `mSample` and `mChunk` from `{ rounds: 6, warmups: 2, pauseMs: 40 }` to `{ rounds: 4, warmups: 1, pauseMs: 5 }`.
- `packages/worldgen/src/features/features.test.ts`: added `pauseMs: 5` to `warmM` and `lookupM` `measureBudget` calls.
- `packages/worldgen/src/water/network/network.test.ts`: added `pauseMs: 5` to the 5-class `measureBudget` benchmark loop.

## Measured `CI=1` Timings (`--maxWorkers=1`)

| Target | Baseline (`CI=1`) | After (`CI=1`) | Delta |
| --- | ---: | ---: | ---: |
| `packages/worldgen/src/weather/wasm/wasm.test.ts` (3) | 2,173 ms | **173 ms** | **`-92.0%`** |
| `packages/worldgen/src/fauna/wasm/wasm.test.ts` (4) | 3,395 ms | **339 ms** | **`-90.0%`** |
| `apps/web/src/building/render-bridge.browser.test.ts` (1) | 116 ms | **34 ms** | **`-70.7%`** |
| `packages/worldgen/src/volume/wasm.test.ts` (5) | 1,899 ms | **720 ms** | **`-62.1%`** |
| `packages/worldgen/src/water/network/network.test.ts` (21) | 3,989 ms | **2,534 ms** | **`-36.5%`** |
| `packages/worldgen/src/caves/caves.test.ts` (7) | 4,718 ms | **3,112 ms** | **`-34.0%`** |
| `packages/sim/src/digging/digging.test.ts` (20) | 895 ms | **625 ms** | **`-30.2%`** |
| `packages/sim/src/worker.test.ts` (13) | 853 ms | **664 ms** | **`-22.2%`** |
| `packages/worldgen/src/volume/volume.test.ts` (12) | 2,013 ms | **1,838 ms** | **`-8.7%`** |
| `packages/worldgen/src/features/features.test.ts` (15) | 5,860 ms | **5,392 ms** | **`-8.0%`** |
| `apps/web/src/flags/instant-class-switch.browser.test.ts` (2) | 1,728 ms | 2,138 ms | All 13 polls `interval: 5` (`798 -> 795 ms` stub test; live worker boot variance) |
| **Full `@arcward/sim` Node suite** (47 passed, 1 skipped) | **52.95 s** | **37.65 s** | **`-28.9%` (`405/406` PASS)** |
| **Full `@arcward/worldgen` Node suite** (65 passed, 1 skipped) | **100.83 s** | **89.85 s** | **`-10.9%` (`380/381` PASS)** |

## Verification

- `CI=1 pnpm --filter @arcward/web exec vitest run --project chromium-isolated --maxWorkers=1 src/flags/instant-class-switch.browser.test.ts`: `1/1 (2/2)` PASS (`2,138 ms`).
- `CI=1 pnpm --filter @arcward/web exec vitest run --project chromium-isolated --maxWorkers=1 src/building/render-bridge.browser.test.ts`: `1/1 (1/1)` PASS (`34 ms`).
- `CI=1 pnpm --filter @arcward/sim exec vitest run --project node --maxWorkers=1`: `47 passed | 1 skipped (48)` (`src/water/capture.test.ts` pre-existing skip), `405 passed | 1 skipped (406)` PASS (`37.65 s`).
- `CI=1 pnpm --filter @arcward/worldgen exec vitest run --project node --maxWorkers=1`: `65 passed | 1 skipped (66)` (`src/overview/picture.test.ts` pre-existing skip), `380 passed | 1 skipped (381)` PASS (`89.85 s`).
- `npx biome check`, `tsc --noEmit` (`@arcward/web`, `@arcward/sim`, `@arcward/worldgen`), `node tools/check/src/cli.ts`: PASS.
