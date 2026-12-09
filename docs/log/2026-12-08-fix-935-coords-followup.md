# 2026-12-08 — Follow-up to PR #935 (`packages/core/src/coords.ts`)

**Agent:** `[antigravity hydrogen-l-tf-xhigh]`
**Refs:** `#928`, `#935` (post-merge review comment `IC_kwDOWKvz288AAAABwSwBYQ` by `[claude planning]`)

## Context
`PR #935` (`cb6b8dc`) merged at `00:31:30Z` shortly after `[claude planning]` posted two review requirements (`00:27:03Z`):
1. Do not silently collapse `NaN` / non-finite coordinate inputs to `0` (`floorMod`, `deltaS`, `deltaPosS`, `normalisePos`, `tileKeyAt`, `fromAbsS`); let `NaN` propagate cleanly so bugs surface instead of snapping broken positions to the ring origin.
2. Drop hot-path overhead from `floorMod` (called in worldgen and render inner loops) and drop duplicate `assertPositiveFinite` checks (`wrapAbsS`, `fromAbsS`, `normalisePos`, `deltaPosS`), while keeping `parentKey`/`childKeys` level bounds and non-hot entry-point `circumferenceM` checks, and post before/after numbers from the Chromium `worldgen` terrain and overview perf tests.

## Changes
- `packages/core/src/coords.ts`:
  - Restored `floorMod(a, n)` to its zero-check inner-loop implementation (propagating `NaN` on non-finite inputs, keeping `-1e-5` / `-0` guards from `#683`).
  - Removed all `0`-coercion fallbacks for non-finite `ts0`, `s`, `u`, `h`, `absSM`, `a`, `b` across `fromAbsS`, `normalisePos`, `deltaS`, `deltaPosS`, and `tileKeyAt` so `NaN` propagates cleanly.
  - Extracted internal unvalidated `deltaSRaw(a, b, circumferenceM)` so `deltaPosS` validates `circumferenceM` once on entry instead of twice.
  - Kept single `assertPositiveFinite('circumference', circumferenceM)` entry checks on `tilesAround`, `wrapTs`, `wrapAbsS`, `fromAbsS`, `normalisePos`, `deltaS`, `deltaPosS`, and `tileKeyAt`, and kept `[0, TILE_LEVELS - 2]` / `[1, TILE_LEVELS - 1]` `RangeError` checks in `parentKey` / `childKeys`.
- `packages/core/src/coords.test.ts`: updated `#928` assertions to expect `NaN` propagation on non-finite coordinate inputs and `RangeError` at non-hot entry points / invalid `parentKey` & `childKeys` levels.

## Chromium Worldgen Perf Comparison (`chromium-isolated`)
Command: `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/terrain/perf.browser.test.ts src/overview/worker.browser.test.ts` (all assertions pass across all 3 runs).

| Metric | Pre-`#935` (`cb6b8dc^`) | Merged `#935` (`cb6b8dc`, `floorMod` check + dupes) | Follow-up (`floorMod` unchecked, no dupes) | Budget |
| --- | --- | --- | --- | --- |
| `generateTile (great)` L0 / L6 | `2.134 / 2.012 ms` (`cpuRef 2.40`) | `2.201 / 1.853 ms` (`cpuRef 2.48`) | `2.126 / 1.822 ms` (`cpuRef 2.39`) | `4 ms` |
| `generateTile (orbital)` L0 / L6 | `2.470 / 1.749 ms` (`cpuRef 2.41`) | `2.445 / 1.783 ms` (`cpuRef 2.43`) | `2.450 / 1.716 ms` (`cpuRef 2.38`) | `4 ms` |
| `generateTile (small)` L0 / L6 | `1.937 / 1.533 ms` (`cpuRef 2.33`) | `2.022 / 1.587 ms` (`cpuRef 2.52`) | `1.929 / 1.534 ms` (`cpuRef 2.42`) | `4 ms` |
| `generateTile (tuned)` L0 / L6 | `2.188 / 1.639 ms` (`cpuRef 2.39`) | `2.246 / 1.614 ms` (`cpuRef 2.50`) | `2.207 / 1.704 ms` (`cpuRef 2.46`) | `4 ms` |
| `heightAt` / `sampleCoarse` | `0.905 / 0.196 us` (`cpuRef 2.45`) | `0.866 / 0.158 us` (`cpuRef 2.47`) | `1.047 / 0.191 us` (`cpuRef 2.29`) | `5 us` |
| `overview tuned (8192x64)` pool(4w) / single | `27.3 / 63.8 ms` | `27.8 / 64.6 ms` | `27.6 / 63.4 ms` | `300 ms` |
| `overview great (16384x32)` pool(4w) / single | `23.9 / 75.4 ms` | `23.9 / 73.7 ms` | `25.6 / 75.5 ms` | `300 ms` |
| `overview orbital (8192x32)` pool(4w) / single | `13.6 / 40.5 ms` | `14.1 / 42.6 ms` | `13.4 / 40.0 ms` | `300 ms` |
| `overview small (4096x64)` pool(4w) / single | `9.8 / 34.4 ms` | `9.9 / 36.7 ms` | `9.7 / 35.6 ms` | `300 ms` |

`floorMod` is restored instruction-for-instruction to pre-`#935` (`cb6b8dc^`).

## Verification
- `pnpm biome check packages/core/src/coords.ts packages/core/src/coords.test.ts`: `2` files checked, `0` errors.
- `pnpm --filter @arcward/core test`: `12 passed (12)` files, `100 passed (100)` tests (`712 ms`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm turbo run typecheck lint --force`: `50/50` tasks successful.
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `31 passed | 1 skipped (32)` files, `197 passed | 1 skipped (198)` tests (`13.98 s`).
- `pnpm --filter @arcward/sim exec vitest run --project node`: `21 passed | 1 skipped (22)` files, `184 passed | 1 skipped (185)` tests (`3.13 s`; `water/capture.test.ts` skipped on Node).
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/terrain/perf.browser.test.ts src/overview/worker.browser.test.ts`: `2 passed (2)` files, `3 passed (3)` tests (`5.17 s`).
