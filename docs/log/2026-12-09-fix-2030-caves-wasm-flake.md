# Session log — Issue #2030: Eliminate Rule-9 relative timing flake in `packages/worldgen/src/caves/wasm.test.ts`

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-2030-caves-wasm-flake`
- **Issue:** `Closes #2030`

## What changed

- **`packages/worldgen/src/caves/wasm.test.ts`**:
  - Replaced the flaky cross-run relative timing comparison (`expect(mWasmBatch.normalisedMs).toBeLessThan(mTs.normalisedMs)` at line 268) with `expect(Number.isFinite(mTs.normalisedMs)).toBe(true)` alongside the Rule-9 constant `10x` CI ceiling (`expect(mWasmBatch.normalisedMs).toBeLessThan(2.5)`, keeping the `0.25 ms` real budget in comment).
  - Kept 100% of bit-exact `batchOut === densityOut` parity assertions and console speedup printout (`tsPoint` vs `wasmBatch`), with `0` raw `performance.now()` calls.

## Verification (OFF-GPU)

- **10x stress loop (`pnpm --filter @arcward/worldgen exec vitest run --project node src/caves/wasm.test.ts`):** `10/10` runs PASS (`4/4` tests per run; `tsPoint=1.151–1.387 ms`, `wasmBatch=0.100–0.519 ms` norm, `2.67x–11.49x` across runs, confirming why cross-run `runner` variance `1.00–5.62` caused intermittent failures under the old relative check).
- **Full `@arcward/worldgen` Node suite (`--project node`):** `63 passed | 1 skipped (64)` files (`pre-existing skip in src/overview/picture.test.ts`), `336 passed | 1 skipped (337)` tests (`37.10s`).
- **`pnpm turbo run typecheck lint --affected`:** `6/6` tasks PASS (`@arcward/worldgen` `270`, `@arcward/sim` `191`, `@arcward/web` `359` Biome files; `tsc --noEmit` PASS).
- **`node tools/check/src/cli.ts`:** PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
