# Session log: Fix `worker.browser.test.ts` cold-start flake (#3204)

- **Tool / Model:** Antigravity (`worldgen-terrain`, `[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/fix-3204-sim-worker-browser-flake`
- **Issue:** `Closes #3204` (`#9112` Step 1)

## Root cause & fix

- Under parallel `pnpm check` CI load, cold Vite transform of `test-sim.worker.ts` delayed the first `setRing` shared snapshot tick beyond the fixed `100 ms + 500 ms` sleeps in `packages/sim/src/core/worker.browser.test.ts`, causing `view.tick` to still read `0` (`AssertionError: expected 0 to be greater than 18.03`), while `elapsedS = (Date.now() - t0 + 100) / 1000` also inflated the elapsed window denominator by an arbitrary `100 ms`.
- Added `waitUntil(predicate, timeoutMs = 5_000, stepMs = 15)` in `packages/sim/src/core/worker.browser.test.ts`:
  - Shared-view test now waits up to `5_000 ms` for `readView(viewV, view) && view.tick > 0` before sampling `tick0` and `t0 = Date.now()`, drops the arbitrary `+ 100` from `elapsedS`, and keeps loose shared-CI bounds (`elapsedS * 60 * 0.2 .. 1.25`).
  - Copy-fallback test waits up to `5_000 ms` for `copies > 0` after `setRing` and waits cleanly for `copies > 5 && readView(snapshotViews(latest), view) && view.ts0 * 64 + view.s > 100 * 64` after sending the input snapshot.

## Verification (after final edit)

- `pnpm exec biome check packages/sim/src/core/worker.browser.test.ts`: PASS (`0` errors).
- `pnpm --filter @arcward/sim run typecheck` (`tsc --noEmit -p tsconfig.json`): PASS (`0` errors).
- `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated --no-file-parallelism src/core/worker.browser.test.ts`: **1/1 file passed, 3/3 tests passed** (`2573 ms`).
- `pnpm --filter @arcward/sim exec vitest run --project node`: **62 passed | 1 skipped (63)** files, **503 passed | 1 skipped (504)** tests (pre-existing skip in `src/water/capture.test.ts`).
- `pnpm --filter @arcward/tool-check test`: **10/10 files passed, 68/68 tests passed**.
- `pnpm --filter @arcward/web run build`: PASS (`built in 920ms`).
- `#8544` IP word-boundary grep: `IP_CHECK_CLEAN`.
