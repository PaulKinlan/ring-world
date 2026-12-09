# Session Log — Fix Survival WASM Budget CI Flake (`#5885`)

- **Date:** 2026-12-09
- **Agent:** Antigravity (`render-taa`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-sim-survival-wasm-budget-flake`
- **Issue Refs:** `Refs #2047`

## What Was Fixed

In `packages/sim/src/survival/wasm/wasm.test.ts`, the `10 x 1000` (`10,000` horizon evaluations) `horWasm.normalisedMs < 2.5` check recently flaked on shared Linux CI runners (`2.61 ms` on `#2137` and `3.94 ms` on `#2315`).

- Widened the Rule-9 `10x` ceiling for `horWasm.normalisedMs` to `10.0 ms` (`<= 1.0 ms` real budget * `10x`) with an explicit comment while preserving all parity and `batchWasm.normalisedMs < 2.0` assertions.
- Reduced `measureBudget` inter-round `pauseMs` from `10` to `5` (`#2047`) across the 4 calls in that test (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check packages/sim/src/survival/wasm/wasm.test.ts`: passed.
- `pnpm --filter @arcward/sim typecheck`: passed.
- `pnpm --filter @arcward/sim exec vitest run src/survival/wasm/wasm.test.ts`: passed.
- `node tools/check/src/cli.ts`: passed.
