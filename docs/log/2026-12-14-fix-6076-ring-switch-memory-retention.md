# 2026-12-14 — Fix `#6076`: Memory Retention Across `A -> B -> A` Ring Switches

- **Tool / Model:** Antigravity (`gemini-4-hydrogen`, `@render-taa`)
- **Branch:** `antigravity/fix-6076-ring-switch-memory-retention`
- **Issue:** `#6076` (`Closes #6076`)

## Root Causes Identified (Off-GPU V8 Retainer Trace & Worker Ablation)

1. **Module-level `CarveSet` singletons & `pointBlockCache` pinned prior `RingContext` objects across ring switches (`packages/worldgen`):**
   - Reusable module-level `CarveSet` buffers (`tileSet` in `terrain/tile.ts`, `tileCarveSet` / `tileCarveFast` in `life/placement/place.ts`, `faunaCarveSet` in `fauna/place.ts`, `viewCarveSet` in `telescope/view.ts`, `walkCarveSet` / `diskCarveSet` in `features/walking.ts`, `rayCarveSet` in `volume/raycast.ts`, `carveSet` in `volume/column-cache.ts`, `apronCarveSet` in `volume/field.ts`) retained `set.ctx`, `set.provinces`, `set.fineGrid`, and `set.fineGridBuf.blocks` after queries returned.
   - `createPointBlockCache` (`water/carve/point-cache.ts`, 16-slot direct-mapped cache for `carvePoint`) held strong `slot.ctx` + `slot.set` references across ring switches until all 16 slots happened to be overwritten.
   - Every pinned `RingContext` kept its per-`RingContext` `WeakMap` tables alive (`fineCarveCache` up to 2,048 leaf `ProvinceCarve` blocks, `subCache` up to 1,024 `SubLattice` grids, `prepared` up to 192 provinces, `rootCache` up to 48 grids, and `ringWaterGraph`), both in the worldgen worker and on the main thread (via `caves-lighting`, `underground-caves`, `instant-class-switch`, `fauna`, etc.).
2. **Module-level `cachedCtx` / `lastCtx` / `lastCtxRef` strong caches (`packages/worldgen`):**
   - Strong `RingContext` refs in `caves/sdf.ts` (`lastColCtx`), `terrain/tile-base-ts.ts`, `terrain/tile-base-v2-ts.ts`, `terrain/wasm/{runtime,v2-runtime,scalar-runtime}.ts`, `fauna/wasm/runtime.ts`, `hull/wasm/runtime.ts`, `overview/wasm/runtime.ts`, and `volume/wasm/runtime.ts` prevented GC of prior `RingContext` instances after switching rings.
3. **Duplicate / un-cleared main-thread `RingContext` references (`apps/web`):**
   - `apps/web/src/integration/worldgen-link.ts` (`groveCtx`) was not cleared in `setRing`.
   - `apps/web/src/underground-caves/boot.ts` and `apps/web/src/instant-class-switch/swap.ts` called `ringContext(spec)` directly instead of reusing `sharedMainRingContext(spec)`, duplicating per-`RingContext` caches on the main thread; `underground-caves/boot.ts` also retained `cachedCtx` / `cachedSpec` across teardown.

## Changes

- **`packages/worldgen/src/water/carve/{valley.ts,index.ts,point-cache.ts}`:** Added `clearCarveSet` (clearing `ctx`, `provinces`, `fineGrid`, and `fineGridBuf.blocks` metadata) and updated `createPointBlockCache` to track `lastCtxRef: WeakRef<RingContext> | null`, use `WeakRef` slots, and `reset()` all prior-ring slots when switching rings.
- **`packages/worldgen/src/{terrain/tile.ts,life/placement/place.ts,fauna/place.ts,telescope/view.ts,features/walking.ts,volume/raycast.ts,volume/column-cache.ts,volume/field.ts}`:** Cleared module-level `CarveSet` (and `tileCarveFast.block` / `blockB`) in `try ... finally` blocks on every query exit.
- **`packages/worldgen/src/{caves/sdf.ts,terrain/tile-base-ts.ts,terrain/tile-base-v2-ts.ts,{terrain,fauna,hull,overview,volume}/wasm/*runtime*.ts}`:** Converted module-level `RingContext` cache tags to `WeakRef<RingContext>` so prior rings are never pinned across switches.
- **`apps/web/src/{integration/worldgen-link.ts,underground-caves/{boot.ts,worldgen-shim.ts},instant-class-switch/{swap.ts,worldgen-ground-shim.ts}}`:** Cleared `groveCtx` / `groveCtxKey` in `worldgen-link.ts` `setRing`, reused `sharedMainRingContext(spec)` in `underground-caves` and `instant-class-switch`, and cleared cached refs on `underground-caves` teardown.
- **Tests:**
  - `packages/worldgen/src/water/carve/point-cache.test.ts`: asserts `clearCarveSet` and `createPointBlockCache` clear prior-ring `CarveSet` and `fineGridBuf` references on ring switch.
  - `packages/worldgen/src/context/ring-switch-retention.test.ts`: exercises `carvePoint`, `generateTile`, `placePlants`, `caveSampleInto`, `telescopeView`, `featuresNear`, `generateOverview`, `fillPaddedChunk`, and `raycastVolume` across `great -> small -> great -> small` and verifies via `WeakRef` + GC that every prior `RingContext` is collected.
  - `apps/web/src/instant-class-switch/swap.test.ts`: verifies `A -> B -> A` swaps share `sharedMainRingContext(spec)` without duplicating `RingContext`.

## Stage 1 Off-GPU Node Measurements

- **Node full-pipeline harness (`startSkeleton` + `startWorldgenWorker` + `startSimWorker` + `startRenderWorker` + `linkWorldgen`, `?class=great&t=0.5&flags=caves-lighting,instant-class-switch`, switching `great <-> tuned`):**
  - Before fixes (`A1 -> A3` across 2 switches): `heapUsed 339.73 -> 524.94 MiB` (`+185.21 MiB`), `arrayBuffers 89.08 -> 325.67 MiB` (`+236.59 MiB`), with 46,545 retained `Float64Array` / `Float32Array` / `Uint8Array` / `ArrayBuffer` nodes pinned by `tileSet` and `tileCarveSet` into `fineCarveCache`.
  - After fixes (`all-real` ablation `A1 -> A3`): `heapUsed +1.25 MiB`, `arrayBuffers -4.36 MiB` (`no-wg-link`: `heapUsed -0.82 MiB`, `arrayBuffers -10.32 MiB`; `no-render`: `heapUsed -14.23 MiB`, `arrayBuffers -10.31 MiB`).
  - After fixes (5-cycle `A0 -> B0 -> ... -> A5` run): `arrayBuffers` stayed bounded (`A1 85.28 MiB -> A3 85.90 MiB -> A5 82.74 MiB`).
- **Stage 1 check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`):** _Running on merged head before Part-1 audit._
- **Stage 2 live Apple Metal 3 check (`bench:attribution --residency-cycles 2` + `pnpm check --strict`):** _Pending `[chromium-slot]`._
