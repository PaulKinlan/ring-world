# 2026-12-10 — Decouple `overview-plants/tinter.ts` off `workers/render-boot.ts` and `integration/worldgen-link.ts` (`Refs #4765`)

- **Tool / Model:** Antigravity (`@render-trees`, `Refs #4765` audit item `#3` from `#11951` / `#12044`)
- **Branch:** `antigravity/perf-4765-render-boot-tinter`
- **Base `origin/main`:** `41ad3c5f2` (post-`#4815` / `#4816`, merged after initial branch off `1540618c9`)

## Problem

`apps/web/src/workers/render-boot.ts` statically imported `attachOverviewPlantsRenderBridge` from `apps/web/src/overview-plants/tinter.ts`, and `apps/web/src/integration/worldgen-link.ts` statically imported `createOverviewPlantsTinter` from the same file. Even when `?flags=overview-plants` is inactive (`99%` of boots, including bare `/`), that pulled `generateTreeOfLife`, `createEcologyGrid`, `buildOverviewPlantPalette`, `applyOverviewPlants`, and `@arcward/content` life/ecology tables (`23` `life`/`ecology` source files + `2` `packages/content/src/life/*` files) into `render-boot`’s static closure.

## What Was Done

1. **`apps/web/src/overview-plants/bridge.ts`:**
   - Extracted the zero-import control-message validator and worker listener (`isOverviewPlantsControlMessage`, `attachOverviewPlantsRenderBridge`, and types) out of `overview-plants/tinter.ts`.
   - Re-exported all bridge symbols from `apps/web/src/overview-plants/tinter.ts` for full caller/test compatibility.
2. **`apps/web/src/workers/render-boot.ts`:**
   - Switched `attachOverviewPlantsRenderBridge` import from `../overview-plants/tinter.ts` to `../overview-plants/bridge.ts`.
3. **`apps/web/src/integration/worldgen-link.ts`:**
   - Changed `../overview-plants/tinter.ts` import to `import type { OverviewPlantsTinter }`, eliminating the static `@arcward/worldgen` `ecology`/`tree-of-life` edge while keeping `opts.createOverviewPlantsTinter` 100% synchronous for tests.
   - Added lazy `ensureOverviewPlantsTinter()` (`import('../overview-plants/tinter.ts')` invoked only when `overviewPlantsEnabled` becomes `true`), uploading pristine base bands without duplicate emissions until `tinter.ts` resolves, upgrading cached `bands` once loaded only if still enabled, and resetting `overviewPlantsTinterPromise` on load error for clean retries.
   - Disjoint from `PR #4794`’s lines in `worldgen-link.ts` (clean `git merge --no-commit` verified).
4. **Tests:**
   - `apps/web/src/overview-plants/tinter.test.ts`: added static-graph guard ensuring neither `workers/render-boot.ts` nor `integration/worldgen-link.ts` statically value-imports `overview-plants/tinter.ts`.
   - `apps/web/src/integration/worldgen-link.test.ts`: added lazy `overview-plants/tinter.ts` load & mid-load disable cancellation test using real dry-land elevation bands (`heights.fill(120)`).

## Bundle Impact (`pnpm --filter @arcward/web build`)

- **On `origin/main` (`1540618c9`, before `PR #4794` adds `"sideEffects": false` on `@arcward/worldgen`):**
  - `render-boot` static closure: `898,449 B` raw / `302,032 B` gz (`tinter-*.js` split to `2,469 B`, waiting on `@arcward/worldgen` `"sideEffects": false` to drop the barrel’s `life`/`ecology` files).
- **Combined with `PR #4794` (`origin/antigravity/perf-4765-worldgen-lazy-generators`, temporary `--no-commit` measurement):**
  - `render-boot` static closure (without `tinter`): **`459,410 B` raw / `170,147 B` gz** (`lifeSrcs: 23 -> 0`, `wgSrcs: 155 -> 45`).
  - Lazy `tinter-*.js` closure when `?flags=overview-plants` turns on: **`548,900 B` raw / `202,873 B` gz** -> **`-89,490 B` (`-89.5 kB`) raw / `-32,726 B` (`-32.7 kB`) gz (`-16.3%` raw, `-16.1%` gz)** kept off bare `/` Render Worker boot (`23` `life`/`ecology` files + `2` `@arcward/content/life` files + WASM weights deferred until enabled).

## Verification

- `pnpm biome check` (`6` files): **passed** (`0` warnings/errors).
- `pnpm --filter @arcward/web typecheck`: **passed** (`0` errors).
- `vitest run --project node --repeats 5` (`overview-plants/tinter.test.ts`, `flags/overview-plants.test.ts`, `workers/render-stop.test.ts`, `integration/worldgen-link.test.ts`): **`4/4` files / `38/38` tests × 5 passed in `2.32 s`**.
- `pnpm check --browser=none` (`05ca24706`, uncached `4/4` turbo tasks): `pnpm check passed on 05ca24706 in 20 s` (`repo checks` 19/19 in `4.7 s`, `@arcward/web` lint `1010` files, typecheck, `test:node` **`279 passed (279)` files / `1576 passed (1576)` tests** in `12.36 s`, `build` in `13.926 s`). Full uncached `pnpm check` (with `@arcward/web:test:browser`) queued for `[chromium-slot]`.
