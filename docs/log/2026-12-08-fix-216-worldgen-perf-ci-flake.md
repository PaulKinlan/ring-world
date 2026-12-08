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

- `pnpm --filter @arcward/worldgen typecheck && lint && test`: 15 test files, 38/38 tests passed (5.21 s on macOS Apple Silicon):
  - `generateTile (great)`: `L0 = 1.647 ms`, `L6 = 1.502 ms` (budget `4 ms`, test cap `40 ms`)
  - `generateTile (orbital)`: `L0 = 1.386 ms`, `L6 = 1.091 ms` (budget `4 ms`, test cap `40 ms`)
  - `generateTile (small)`: `L0 = 1.626 ms`, `L6 = 1.213 ms` (budget `4 ms`, test cap `40 ms`)
  - `generateTile (tuned)`: `L0 = 1.269 ms`, `L6 = 1.038 ms` (budget `4 ms`, test cap `40 ms`)
  - `heightAt = 0.408 us/call` (budget `5 us`, test cap `50 us`), `sampleCoarse = 0.150 us/call`
- `node tools/check/src/cli.ts`: passed (layers, imports, determinism, task files).
