# 2026-12-13 — Fix `packages/sim/src/sim-tick.bench.ts` System Count (`#5865`)

## Problem

`packages/sim/src/sim-tick.bench.ts` hardcoded `expect(systems).toHaveLength(23)`, causing all four whole-sim 60 Hz benchmark scenarios (`stationary`, `cruise-60mps`, `fast-flight-150mps`, `cell-boundary-crossing`) to fail once auto-discovery grew to 24 systems (`sidekick` system added).

## Fix

- Replaced the hardcoded `23` count in `packages/sim/src/sim-tick.bench.ts` with `EXPECTED_SYSTEM_COUNT = discoverSystems().length`, asserting `>= 24` and `expect(systems).toHaveLength(EXPECTED_SYSTEM_COUNT)` across all scenario runs.
- Updated scenario test titles, banner labels, and comments dynamically so future auto-discovered systems remain covered automatically.

## Verification

- `ARCWARD_NODE_ONLY=1 pnpm --filter @arcward/sim exec vitest bench --run src/sim-tick.bench.ts`: **1/1 file, 5/5 tests passed** in `4.98 s` (`[24 systems]`):
  - `stationary`: Pure TS `p50=240.58 us` -> WASM `p50=125.98 us` (`1.91x`)
  - `cruise-60mps`: Pure TS `p50=183.81 us` -> WASM `p50=91.04 us` (`2.02x`)
  - `fast-flight-150mps`: Pure TS `p50=171.58 us` -> WASM `p50=89.19 us` (`1.92x`)
  - `cell-boundary-crossing`: Pure TS `p50=256.83 us` -> WASM `p50=129.42 us` (`1.98x`)
- Followed by `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on commit.
