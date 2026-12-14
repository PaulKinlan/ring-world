# Log: Fix `terrain/v2.test.ts` Rule 9 Wall-Clock Assertion (#6164)

- **Issue:** #6164 (`bug`, `size-S`, `found`)
- **Branch:** `antigravity/fix-6164-terrain-v2-test-rule9`
- **Tool / Model:** `antigravity hydrogen-l-tf-high`

## Root Cause & Change

`packages/worldgen/src/terrain/v2.test.ts` previously asserted the real `0.15 ms` incremental L0 tile cost budget (`deltaNormMs < 0.15`) directly in a unit test, violating `AGENTS.md` Rule 9 ("a test that measures wall-clock time may fail only at ten times its budget, with the real budget in a comment and the measured number printed") and blocking unrelated PRs (such as #5916) under parallel test load.

- Updated the timing test in `packages/worldgen/src/terrain/v2.test.ts` to document the real `0.15 ms` budget in a comment, print the measured `deltaNormMs` (plus `raw`, `runnerFactor`, `v1`, and `v2`) via `console.info`, and assert against the `10x` Rule 9 ceiling (`1.5 ms`).

## Verification

- `pnpm --filter @arcward/worldgen exec biome check src/terrain/v2.test.ts`: passed (`Checked 1 file in 40ms. No fixes applied.`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/v2.test.ts`: passed (`1/1` file, `8/8` tests in `3.49 s`), printing `[terrain-v2] delta norm=0.0625ms (raw=0.0672ms, factor=1.08, v1=0.3979ms, v2=0.4651ms, realBudget=0.15ms, rule9Ceiling=1.5ms)`.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: Stage 1 off-GPU verification recorded on the PR head (`0` Chromium launched); Stage 2 strict Metal 3 check (`pnpm check --strict`) recorded in the final PR check comment.
