# 2026-12-15 · Frame-budget `flagMountQueue` across animation frames and yield before `applyFlagsStaggered` (`#6460`, `Refs #5374`)

## Root causes

Live production telemetry on `arcward.app` surfaced two boot LoAF chains:
1. **`boot-shell` `Scheduler.yield.then` (`62` LoAFs, `4,930 ms` total, `maxMs: 703 ms`):** `flagMountQueue` in `apps/web/src/skeleton/frame-yield.ts` used `yieldToMain()` (`scheduler.yield()`) both for `yieldBeforeJob` and when `budgetMs` (`4 ms`) was exceeded, which resumes inside the **same animation frame** before paint. It also reset `sliceStartMs` on intra-frame yields and promoted timed-out / exhausted `scheduleIdleTask` callbacks onto `yieldToMain()`.
2. **`start-view-client` `Worker.onmessage` (`maxMs: 183 ms`):** `apps/web/src/skeleton/wire.ts` resolved `app.started.then(async (ok) => ...)` and immediately ran `applyFlagsStaggered` inside the `Worker.onmessage` microtask chain whenever `lazyFlagsPromise` had already settled.

## Changes

- **`apps/web/src/skeleton/frame-yield.ts`**:
  - Added a `document.visibilityState === 'hidden'` fast path in `yieldAnimationFrame()` so background/hidden tabs yield immediately via `yieldAfterPaint()` instead of waiting on the `32 ms` fallback timer, while visible frames yield across `requestAnimationFrame`.
  - Extended `createBudgetedYieldQueue` with `frameYieldFn?: () => Promise<void>` and cumulative `frameWorkMs` tracking (`frameStartWallMs` resets passively after `>= 16 ms` elapsed, without resetting per microtask when `frameYieldFn` is set). Intra-frame `yieldBeforeJob` tasks still use `yieldFn` (`yieldToMain`) while budget remains; once cumulative frame work reaches `budgetMs` (`4 ms` on `flagMountQueue`), `drain()` and `scheduleSliceReset()` yield across `frameYieldFn` (`yieldAnimationFrame`) to close the animation frame and paint.
  - Updated `scheduleIdleTask` low-slack timed-out / max-defers handoff to use `yieldAnimationFrame()` so idle callbacks wait until the next animation frame when `requestAnimationFrame` is available.
- **`apps/web/src/skeleton/wire.ts`**:
  - Awaited `yieldToMain()` (checking `stopped` immediately afterward) right before `applyFlagsStaggered(...)` so immediate flags never stack onto `start-view-client`'s `Worker.onmessage` task.
- **Tests**:
  - Extended `apps/web/src/skeleton/chrome-perf.test.ts` with tests for cumulative intra-frame `frameWorkMs` hitting `frameYieldFn`, hidden-tab `yieldAnimationFrame()` fast path, and visible `scheduleIdleTask` `requestAnimationFrame` routing.
  - Added `apps/web/src/skeleton/wire-yield.test.ts` verifying `startSkeleton` yields via `yieldToMain()` before `applyFlagsStaggered` runs and aborts cleanly if stopped prior to resume.

## Checks run

- `pnpm --filter @arcward/web exec vitest run src/skeleton/chrome-perf.test.ts src/skeleton/wire-yield.test.ts src/skeleton/cold-boot-loaf.test.ts src/skeleton/flags.test.ts` -> PASS (`4` test files, `30/30` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` -> pending run on committed HEAD.
