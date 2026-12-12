# Session Log: Stabilize `arch-telescope/patch-worker.test.ts` Under Load (`Closes #5189`)

- **Date:** 2026-12-11
- **Author / Tool:** `[antigravity]` (Antigravity `render-trees`)
- **Branch:** `antigravity/fix-5189-patch-worker-test-timeout`
- **Issue:** `Closes #5189` (related perf finding filed as `#5193`)

## Root Cause

`apps/web/src/arch-telescope/patch-worker.test.ts:209` (`spawns lazily only on ground aim...`) timed out (`30,662 ms` in parallel `pnpm check`, `34,377 ms` standalone before this fix):
1. Using `presets.small` (`radiusM = 5,000,000 m`) at `zoom = 12` aimed at `pitch = 0.9` gave `sighting.distanceM = 7,843,569 m` (`fieldM = 320,000 m`), causing each settled `c.refresh(true)` call to invoke `readTelescopeSighting` -> `nearestTelescopeFeature` -> synchronous `featuresNear(ctx, sighting.pos, 40_000)` (~`20x20` sectors, **`1,216 ms`–`2,918 ms`** per call in Vite SSR, `8,044 ms` total across `4` settled refreshes in single-file runs, spilling past `30,000 ms` under Vitest worker pool load — filed as **`#5193`**).
2. Both async lifecycle tests also relied on fixed `setTimeout(r, 10)` sleeps instead of deterministic reply/response notifications.

## What Changed

- **`apps/web/src/arch-telescope/patch-worker.test.ts`:**
  - Switched the worker-lifecycle test (`spawns lazily only on ground aim...`) to a compact `8,000 m` closed-cylinder habitat (`fieldM = 738 m` at `zoom = 12`, `readTelescopeSighting = 39.9 ms` while still exercising real `ringContext`, `telescopePatch`, `collectPatchTransferBuffers` 5-buffer transfers, and synchronous `runSyncFallback`).
  - Adjusted the third step zoom (`c.zoomBy(-10)` + `ts0: 25`) with explicit `expect(fakeWorker.getGenerateCount()).toBe(3)` / `.toBe(4)` assertions so cancellation and error fallback paths never skip worker requests.
  - Replaced all fixed `setTimeout(r, 10)` waits with `vi.waitFor(...)` (test 2) and deterministic `fakeWorker.waitForReplyCount(targetCount)` promises backed by `workerScope.postMessage` delivery waiters.

## Verification

- Biome (`biome check --write apps/web/src/arch-telescope/patch-worker.test.ts`): **PASS (`0` issues)**.
- TypeScript (`pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json`): **PASS (`0` errors)**.
- Node Vitest (`vitest run --project node --repeats 5 src/arch-telescope/patch-worker.test.ts`): **`1/1` file / `3/3` tests PASS (`959 ms` test execution, `604 ms` across `6` runs of test 3, `3.99 s` total — down from `34,377 ms` timeout FAIL)**.
- Full off-GPU check (`pnpm check --strict --browser=none`) run on final clean commit SHA prior to opening Draft PR.
