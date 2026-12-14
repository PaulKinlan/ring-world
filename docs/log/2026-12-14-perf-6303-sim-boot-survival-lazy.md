# 2026-12-14 — `perf(sim)`: Unlink dormant `survival-death` static import from `sim-boot` worker (`#6303`)

- **Branch:** `antigravity/perf-6303-sim-boot-survival-lazy`
- **Issue:** `#6303` (`Closes #6303`)
- **Author:** `[antigravity wave40-builder]`

## What Was Done

1. Added `packages/sim/src/survival-death/system.ts` re-exporting `system` (`order: 231`) and registered `'survival-death': { flag: 'survival' }` in `packages/sim/src/core/systems-lazy.ts` (`LAZY_SYSTEM_METADATA`), keeping strict 1:1 parity with `discoverSystems()`.
2. Added lightweight zero-import hook registration in `packages/sim/src/core/systems-lazy.ts` (`registerDroppedPackViewHook`, `attachRegisteredDroppedPackViewMarker`) and registered `attachDroppedPackViewMarker` inside `stepSurvivalDeath` (`packages/sim/src/survival-death/step.ts`) so `@arcward/sim`'s `"sideEffects": false` cannot strip registration when the lazy chunk loads.
3. Unlinked `import { attachDroppedPackViewMarker, stepSurvivalDeath } from './survival-death/public.ts'` from `packages/sim/src/worker.ts`:
   - `sendView` calls `attachRegisteredDroppedPackViewMarker(world, msg)` (`null` fast-path when `?flags=survival` is inactive).
   - `stepSurvivalDeath` executes via `stepWorld(world, r.systems, ...)` when `?flags=survival` lazily loads `survival-death/system.ts`.
4. Added regression assertions in `packages/sim/src/core/systems-lazy.test.ts` verifying `survival-death` stays out of `DEFAULT_BOOT_LAZY_SYSTEM_IDS` and `packages/sim/src/worker.ts` has no static `./survival*` imports.
5. Verified `apps/web/src/webmcp/shadow-world.ts` (`discoverSystems()`) and `apps/web/vite.config.ts` (`SIM_SHARED_GROUP`) separately pull remaining dormant opt-in sim modules (`inventory`, `survival`, `thermals`, `pump-basin`, `weather-terminator`, `sidekick-terraform`) into `sim-shared` (`#6309`).

## Measurements (`apps/web` `bench:lifecycle`, Node V8 cold ESM parse)

- **Before (`origin/main@979a5be32`):**
  - `graph[sim]`: `8 chunks`, `raw=1040.0 KiB`, `gzip9=393.8 KiB`, `coldParseMs=11.672`, bench `mean=11.1923 ms` (`min 10.8998 ms`, `18` samples)
- **After (`antigravity/perf-6303-sim-boot-survival-lazy`):**
  - `graph[sim]`: `8 chunks`, `raw=1031.3 KiB` (**`-8.7 KiB`**), `gzip9=390.9 KiB` (**`-2.9 KiB`**), `coldParseMs=11.343`, bench `mean=11.6429 ms` (within V8 noise; full `~200 KiB` `sim-shared` cut tracked in `#6309`)
  - Built `sim-shared` verification: `warm-cloak: false`, `droppedPack: false`, `stepSurvivalDeath: false`, `attachDroppedPackViewMarker: false`.

## Verification

- `pnpm --filter @arcward/sim exec biome check` (`5` files), `pnpm --filter @arcward/sim typecheck`, and `vitest run --project node src/core/systems-lazy.test.ts src/survival-death/survival-death.test.ts src/worker.test.ts` (`3/3` files, `34/34` tests incl. `#5965` worker `droppedPack` sync) passed.
- Stage 1 strict off-GPU `pnpm check --strict --browser=none` receipt is posted on the PR.
