# Log: perf(web) unlink start-view-client & detmath-seed from default-boot barrel and run start-view on gen0 (#6371)

- **Branch:** `antigravity/perf-6371-start-view-gen0-unlink-barrel` (from `origin/main@ea305eb8d`, merged `origin/main@750a9a413`)
- **Issue:** `#6371` (`#5374` cold boot)
- **Role:** `[antigravity player-controller]`

## Problem

1. **Barrel waterfall before `findStartPlace` and `seedWorkerIfReady`:** `apps/web/dev/default-boot-barrel.ts` and `DEFAULT_MAIN_BOOT_RE` (`apps/web/vite.config.ts`) included `src/integration/start-view-client.ts` and `src/integration/detmath-seed.ts`. Dynamic imports of either module on bare `/` (`app.ts` `boot.workers` -> `seedWorkerIfReady` and `findStartPlace`) were rewritten into `virtual:arcward-default-boot-barrel` (`boot-features` static closure: `20` chunks, `2,213,403 B` raw / `760,892 B` gz including `boot-shell`), forcing the browser to fetch and parse the deferred feature barrel before `start-view` or `detmath` seeding could run. Because `packages/detmath/src/wasm/*` also matched `MAIN_BOOT_SHARED_GROUP` (`boot-shared`), unlinking `detmath-seed.ts` alone still pulled `boot-shared` -> `boot-features`.
2. **Redundant 5th `start-view` worker:** Bare `/` spawned an ephemeral `workers/start-view.ts` module worker (`3` chunks, `368,303 B` raw / `146,069 B` gz) solely to run `openStartForRing`, then terminated it while `worldgen` `gen0` was about to parse the exact same `@arcward/worldgen` + `@arcward/detmath` + generator code.

## Changes

1. **Unlinked `start-view-client.ts` & `detmath-seed.ts` (`apps/web/dev/default-boot-barrel.ts`, `apps/web/vite.config.ts`):**
   - Removed `src/integration/detmath-seed.ts` and `src/integration/start-view-client.ts` from `DEFAULT_BOOT_BARREL_MODULES` and `DEFAULT_MAIN_BOOT_RE`, and excluded `detmath-seed.ts` and `start-view-client.ts` alongside `start-view.ts` from `MAIN_LAZY_SHARED_GROUP`.
   - Added `MAIN_DETMATH_SEED_GROUP` (`detmath-seed`, `priority: 28`, strictly below `boot-shell`'s `priority: 40` subset and above `boot-shared`'s `priority: 26`) covering `src/integration/detmath-seed.ts` and remaining `packages/detmath/src/**`, while excluding `packages/detmath/src` from `MAIN_BOOT_SHARED_GROUP`. Result: bare `/` preloads remain unchanged, and `seedWorkerIfReady` loads only `detmath-seed` + `boot-shell`.
2. **`gen0` sideband host (`apps/web/src/workers/start-view-sideband.ts`, `worldgen-boot.ts`, `integration/start-view-worker.ts`):**
   - Added `StartViewSidebandRequest` (`{ __arcwardStartView: true, id, spec, from }`) and `StartViewSidebandResponse` (`{ __arcwardStartViewResult: true, id, ok, view | message }`) to `start-view-worker.ts`.
   - Added `withStartViewSidebandScope` in `workers/start-view-sideband.ts` wrapping `withWorldgenOpfsScope` inside `workers/worldgen-boot.ts`. It intercepts `__arcwardStartView` with `stopImmediatePropagation()`, dynamically imports `../integration/start-view-search.ts` (`openStartForRing`) only on `gen0` when requested (`gen1..gen3` and non-bare-ring boots never evaluate `@arcward/sim`), ensures generator load for `req.spec`, replies with `StartViewSidebandResponse`, forwards all non-sideband worker messages unchanged, and cleans up its outer listener on `.stop()`.
3. **`gen0` wiring & fallback chain (`apps/web/src/integration/start-view-client.ts`, `apps/web/src/skeleton/lazy-detmath-seed.ts`, `apps/web/src/app.ts`):**
   - Removed the static `detmath-seed.ts` import from `start-view-client.ts` (lazy-loaded only inside the `runInWorker` ephemeral fallback) and added `FindStartPlaceOptions.workerHost` (`runInHostWorker`), which cleans up event listeners without calling `terminate()` and ignores unrelated worker messages or non-matching request IDs.
   - Updated `seedWorkerIfReady` (`lazy-detmath-seed.ts`) with optional `markGen0Host` tagging + `realGen0Host`, and updated `apps/web/src/app.ts` (`1368` LOC) to spawn `spawnWorldgenPool` immediately before bare-ring `findStartPlace` and pass `workerHost: realGen0Host(live[gen0Idx])` (so synthetic/stub `FakeWorker` & test factories seamlessly keep existing ephemeral worker / main-thread fallback).
4. **Tests (`apps/web/dev/default-boot-barrel.test.ts`, `apps/web/vite.config.test.ts`, `apps/web/src/integration/start-view.test.ts`):**
   - Asserted `detmath-seed.ts` and `start-view-client.ts` stay excluded from `DEFAULT_BOOT_BARREL_MODULES`, `boot-features`, `boot-shared`, and `lazy-shared`, verified `detmath-seed` chunk isolation below `boot-shell`, and added built `dist` closure checks confirming `start-view-client-*` and `detmath-seed-*` have zero static edges to `boot-features`, `boot-shared`, `lazy-shared`, `sim-shared`, or `worldgen-shared`.
   - Added unit tests covering `findStartPlace(..., { workerHost })` (sideband messaging, ignoring unrelated messages/stale IDs, never calling `terminate()`, `detmath-seed`-free dispatch, transport-error fallback, abort listener cleanup) and `withStartViewSidebandScope` isolation.

## Measurements (`apps/web/dist` post-merge `750a9a413`)

- **Bare `/` `index.html` + initial JS preloads:** `7` JS files, `247,557 B` raw / `87,063 B` gz (`<= 92,000 B` target, `<= 10` preloads; `0 B` regression).
- **`start-view-client` emitted chunks:** `4,697 B` raw / `1,882 B` gz (`start-view-client-D172IHlr.js`) + `86 B` raw / `99 B` gz (`start-view-client-DmIcmgqe.js`), importing only `boot-shell`, `preload-helper`, and `rolldown-runtime` (unlinked from `2,213,403 B` raw / `760,892 B` gz default-boot barrel closure).
- **`detmath-seed` emitted chunks:** `22,270 B` raw / `10,479 B` gz (`detmath-seed-DXb5OzUB.js`) + `84 B` raw / `93 B` gz (`detmath-seed-ByThKPI8.js`), importing only `boot-shell` and `rolldown-runtime` (unlinked from `boot-features` and `boot-shared`).
- **Avoided 5th worker payload on `gen0` boots:** `start-view-worker` static closure (`3` chunks): `368,303 B` raw / `146,069 B` gz.
- **`worklet-dist.test.ts`:** `worklets=34 jsAssets=810 preloads=7 bootClosure=72` (`jsAssets <= 810`, `bootClosure <= 80`, `preloads <= 10`).

## Checks (Stage 1 Off-GPU, `--browser=none`)

- `pnpm --filter @arcward/web typecheck` (`0` errors) and `pnpm --filter @arcward/web build` (`3385` modules transformed, `3.92s`).
- `pnpm --filter @arcward/web exec vitest run --project node dev/default-boot-barrel.test.ts vite.config.test.ts dev/worklet-dist.test.ts src/skeleton/initial-preload.test.ts src/skeleton/cold-boot-loaf.test.ts src/integration/detmath-seed.test.ts src/integration/start-view.test.ts src/app.test.ts`: passed (`8/8` test files, `83/83` tests; `dev/worklet-dist.test.ts`: `jsAssets=810`, `bootClosure=72`, `preloads=7`).
- Full off-GPU `pnpm check --strict --browser=none` receipt recorded in the PR comments on the head commit; browser/GPU verification deferred to `[chromium-slot]`.
