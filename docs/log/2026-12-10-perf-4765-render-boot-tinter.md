# 2026-12-10 — Decouple `overview-plants/tinter.ts` off `workers/render-boot.ts` and `integration/worldgen-link.ts` (`Refs #4765`)

- **Tool / Model:** Antigravity (`@render-trees`, `Refs #4765` audit item `#3` from `#11951` / `#12044`)
- **Branch:** `antigravity/perf-4765-render-boot-tinter`
- **Base `origin/main`:** `9033395b6` (post-`#4794` / `#4809` / `#4804`, merged cleanly with `0` conflicts after initial branch off `1540618c9`)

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
   - Disjoint from `PR #4794`’s lines in `worldgen-link.ts` (`0`-conflict `ort` merge with landed `PR #4794` `396d57956`).
4. **Tests:**
   - `apps/web/src/overview-plants/tinter.test.ts`: added static-graph guard ensuring neither `workers/render-boot.ts` nor `integration/worldgen-link.ts` statically value-imports `overview-plants/tinter.ts`.
   - `apps/web/src/integration/worldgen-link.test.ts`: added lazy `overview-plants/tinter.ts` load & mid-load disable cancellation test using real dry-land elevation bands (`heights.fill(120)`).

## Bundle Impact (`pnpm --filter @arcward/web build`)

- **Measured on landed `origin/main` (`9033395b6`, post-`PR #4794` `"sideEffects": false`):**
  - Baseline `origin/main` `render-boot` transitive closure (`render-boot-BL8n72ON.js`, `15` chunks): **`576,238 B` raw / `213,647 B` gz** (`life`/`ecology` + `tinter` statically bundled).
  - After decoupling (`20964acb8`, `render-boot-ELiAc9WI.js`, `16` chunks): **`487,914 B` raw / `182,721 B` gz** (`lifeSrcs: 1` = `overview-plants/bridge.ts` only; `wgSrcs: 47`).
  - Lazy `tinter` closure when `?flags=overview-plants` activates (`tinter-vZKUX8Ux.js`, `17` chunks): **`577,430 B` raw / `215,495 B` gz** (`lifeSrcs: 16`, `wgSrcs: 65`).
  - **Net bare `/` Render Worker reduction:** **`-88,324 B` (`-88.3 kB`) raw (`-15.3%`) / `-30,926 B` (`-30.9 kB`) gz (`-14.5%`)**, deferring `15` `life`/`ecology` + `tinter` source modules and `18` transitive `@arcward/worldgen` modules off every bare `/` boot.
- **Earlier pre-`PR #4794` branch measurement (`1540618c9`):** `tinter-*.js` already split (`2,469 B`) while `@arcward/worldgen`'s barrel kept `render-boot` at `898,449 B` raw / `302,032 B` gz until `PR #4794` merged.

## Verification

- `pnpm biome check` (`6` files): **passed** (`0` warnings/errors).
- `pnpm --filter @arcward/web typecheck`: **passed** (`0` errors).
- `vitest run --project node --repeats 5` (`overview-plants/tinter.test.ts`, `flags/overview-plants.test.ts`, `workers/render-stop.test.ts`, `integration/worldgen-link.test.ts`): **`4/4` files / `38/38` tests × 5 passed in `2.32 s`**.
- `pnpm check --browser=none` (`05ca24706`, pre-`#4794` merge): `pnpm check passed on 05ca24706 in 20 s` (`repo checks` 19/19 in `4.7 s`, `@arcward/web` lint `1010` files, typecheck, `test:node` **`279 passed (279)` files / `1576 passed (1576)` tests** in `12.36 s`, `build` in `13.926 s`); `dfb5c5990`: `pnpm check passed on dfb5c5990 in 24 s`. Post-`9033395b6` uncached `pnpm check --browser=none` + full `[chromium-slot]` `pnpm check` run recorded below.
