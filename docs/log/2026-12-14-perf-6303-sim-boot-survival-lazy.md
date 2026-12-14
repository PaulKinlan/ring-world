# 2026-12-14 — `perf(sim)`: Unlink dormant `survival-death` static import from `sim-boot` worker (`#6303`)

- **Branch:** `antigravity/perf-6303-sim-boot-survival-lazy`
- **Issue:** `#6303` (`Closes #6303`)
- **PR:** `#6310`
- **Author:** `[antigravity wave40-builder]`

## What Was Done

1. Added `packages/sim/src/survival-death/system.ts` re-exporting `system` (`order: 231`) and `attachDroppedPackViewMarker`, and registered `'survival-death': { flag: 'survival' }` in `packages/sim/src/core/systems-lazy.ts` (`LAZY_SYSTEM_METADATA`), keeping strict 1:1 parity with `discoverSystems()`.
2. Unlinked `import { attachDroppedPackViewMarker, stepSurvivalDeath } from './survival-death/public.ts'` from `packages/sim/src/worker.ts`:
   - Added optional `attachDroppedPackViewMarker` onto `SystemModule` (`packages/sim/src/core/systems-lazy.ts`) and `Running.attachDroppedPack` (`packages/sim/src/worker.ts`), populated only when `survival-death/system.ts` lazily loads under `?flags=survival` (`null` fast-path when dormant, keeping `survival-death/step.ts` free of `systems-lazy.ts` client-bundle imports).
   - `stepSurvivalDeath` runs via `stepWorld(world, r.systems, ...)` once `survival-death/system.ts` loads.
3. Added regression assertions in `packages/sim/src/core/systems-lazy.test.ts` verifying `survival-death` stays out of `DEFAULT_BOOT_LAZY_SYSTEM_IDS` and `packages/sim/src/worker.ts` has no static `./survival*` imports.
4. Filed `#6309` for `apps/web/src/webmcp/shadow-world.ts` (`discoverSystems()`) + `apps/web/vite.config.ts` (`SIM_SHARED_GROUP`), which retain remaining dormant opt-in sim modules in `sim-shared`.

## Measurements (`apps/web` `bench:lifecycle`, Node V8 cold ESM parse)

- **Before (`origin/main@979a5be32`):**
  - `graph[sim]`: `8 chunks`, `raw=1040.0 KiB`, `gzip9=393.8 KiB`, `coldParseMs=11.672`, bench `mean=11.1923 ms` (`min 10.8998 ms`, `18` samples)
- **After (`antigravity/perf-6303-sim-boot-survival-lazy`):**
  - `graph[sim]`: `8 chunks`, `raw=1032.4 KiB` (**`-7.6 KiB`**), `gzip9=391.9 KiB` (**`-1.9 KiB`**), `coldParseMs=11.768`, bench `mean=11.1380 ms` (full `~200 KiB` `sim-shared` cut tracked in `#6309`)
  - `vite build` + `vite.config.test.ts` (`#5751`) + `dev/worklet-dist.test.ts`: passed cleanly (`warm-cloak: false`, `droppedPack: false`, `stepSurvivalDeath: false` in `sim-shared`).

## Verification

- `packages/sim` `biome check`, `typecheck`, and `vitest run --project node src/core/systems-lazy.test.ts src/survival-death/survival-death.test.ts src/worker.test.ts` (`3/3` files, `34/34` tests incl. `#5965` worker `droppedPack` sync) passed.
- Stage 1 strict off-GPU `pnpm check --strict --browser=none` receipt is posted on `PR #6310`.
