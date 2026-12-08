# Fix worldgen perf.browser.test.ts CI contention flake (#216)

- **Tool / model:** Antigravity (`gemini-4-neon-high`)
- **Date:** 2026-12-08
- **Issue:** #216
- **Branch:** `antigravity/fix-216-worldgen-perf-ci-flake`

## Root cause

In `packages/worldgen/src/terrain/perf.browser.test.ts`, `bestOf(3, ...)` ran three back-to-back synchronous bursts of 12 tiles (~36 tiles straight). When all 9 packages run concurrently on GitHub Actions' 2-core runner (for example when `@arcward/detmath` changes), `packages/worldgen/src/overview/worker.browser.test.ts` runs its 4-worker overview pool inside the same Vitest Chromium session simultaneously, causing a single preset (`orbital L0`) to spike to `40.817 ms` vs the `40 ms` (`10x`) assertion limit.

## Changes

- `packages/worldgen/src/terrain/perf.browser.test.ts`: Made `bestOf` async with a 25 ms yield between rounds and used 5 spaced rounds of 6 tiles (`l0Ms`) and 15,000 samples (`heightUs`) so at least one measurement lands outside a brief concurrent worker burst on 2-core CI runners, without weakening either `10x` budget assertion (`40 ms` / `50 us`).

## Verification

- `pnpm --filter @arcward/worldgen typecheck && lint && test`
- `node tools/check/src/cli.ts`
