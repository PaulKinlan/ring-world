# Session log: hydrate Pass-2 scratch on `runPass2BatchWasm` fallback (#7011)

- **Date:** 2026-12-16
- **Issue:** #7011 (`bug`, `size-S`, `found`)
- **Branch:** `antigravity/fix-place-stale-scratch-7011`

## Root Cause & Fix

- **Root cause:** When `canUsePass2Batch` was `true` in `packages/worldgen/src/life/placement/place.ts`, Pass 1 skipped populating `orderIdx`, `preNTs0`, `preNS`, `preU`, `preUAbs`, and `preCellHi` for surviving candidates. If `runPass2BatchWasm(...)` subsequently returned `null`, execution fell through to the scalar Pass-2 path (`pass2` or pure-TS fallback) and read stale coordinates left in those module-level typed arrays from an earlier tile.
- **Fix (`place.ts`, `738 -> 721` LOC):** Tracked `skippedPreScratch` when Pass 1 skips coordinate hydration under `canUsePass2Batch`, extracted a shared `hydratePass2CoordScratch(startIdx, endIdx, ...)` helper reused by both the non-batch Pass-1 path and the `batchRes === null` fallback path, and deduplicated `ensureScratch` typed-array growth (`-17` net LOC). Zero extra writes occur on the normal `batchRes !== null` fast path.
- **Regression test (`place.test.ts`, `720` LOC):** Added a deterministic test that dirties Pass-1 -> Pass-2 module scratch with a prior V2 tile, then mocks `runPass2BatchWasm` to return `null` on a separate target tile and asserts byte-identical (`Uint8Array`) parity with the normal `runPass2BatchWasm` output.

## Checks & Budgets

- Targeted `@arcward/worldgen` `src/life/placement/`: `8 passed (8)` files, `46 passed (46)` tests in `2.97s` (`[pass2-batch-wasm]` `0.714 ms` norm, `[pass2-batch-wasm-v2]` `0.994 ms` norm, budget `2 ms`).
- `pnpm --filter @arcward/worldgen typecheck`: passed.
- `node tools/check/src/cli.ts`: `24/24` repo checks passed (`place.ts` `721 <= 738` LOC).
- **Stage-1 off-GPU check (`1ad6fa3c8`):** `env -u CI pnpm check --strict --browser=none` passed in `105 s` (`Tasks: 17 successful, 17 total`; `@arcward/worldgen:test:node` `182 passed | 1 skipped (183)` / `1068 passed | 1 skipped (1069)`).
- **Stage-2 full check (`origin/main@db1cbfd49` merged):** ran `pnpm install --frozen-lockfile && env -u CI pnpm check` (including affected Node + Chromium/WebGPU browser suites) on the final PR #7019 head, recorded on PR #7019.
