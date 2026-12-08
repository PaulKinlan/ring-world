# 2026-12-08 — Fix `#443`: raise cold sim worker `ready` timeout under parallel load

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **Issue:** `#443` (`sim: worker.browser.test waitFor 5000 ms ready timeout flakes under parallel turbo load`)
- **Branch:** `antigravity/fix-443-sim-worker-ready-timeout` (branched from `origin/main` `2ea1cc6`)

## Cause

`packages/sim/src/core/worker.browser.test.ts` waited at most `5000 ms` for `test-sim.worker.ts` (which pulls `@arcward/worldgen`) to post `ready`. During parallel `pnpm check` runs across multiple Chromium suites, cold Vite worker module transformation plus worker initialization occasionally exceeded `5000 ms`. The helper also left its `message` listener registered on timeout and did not fail fast on worker `error` events.

## Fix

- [`packages/sim/src/core/worker.browser.test.ts`](../../packages/sim/src/core/worker.browser.test.ts):
  - Raised the worker startup wait to `READY_TIMEOUT_MS = 20_000` (and default `waitFor` timeout from `5_000` to `10_000`) and set explicit per-test `TEST_TIMEOUT_MS = 30_000` headroom on all three tests so Vitest does not abort before `waitFor`'s diagnostic timeout fires.
  - Added listener cleanup on timeout and an `error` listener so worker module load/runtime crashes reject immediately with the underlying error.
  - All tick-rate, pacing, wrap-around, and copy-fallback assertions remain untouched; zero production files edited.

## Verification

- `npx biome check packages/sim/src/core/worker.browser.test.ts` — pass (0 errors/warnings).
- `pnpm --filter @arcward/sim exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass.
- Playwright Chromium browser execution runs in CI `check` (keeping the Mac Chromium slot free).
