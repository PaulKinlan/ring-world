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
- **Stage 1 check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`):** Passed on `4d59694eb` (`107 s`, `repo checks 23/23`, `@arcward/worldgen:test:node 173/174`, `@arcward/web:test:node 447/447`).

## Phase 2: Live Chromium CDP Heap Retainer Trace & Cache-Cap Fixes

After merging `43cee8962` and running live Apple Metal 3 `bench:attribution --residency-cycles 2` (`caves-lighting`, `great` <-> `small`):
- **Before Phase 2 fixes:** `Worker + WASM / UA Memory` improved from `+29.79 MiB (+10.5%)` to `+11.14 MiB (+3.7%)`, while main-thread `JS Heap Used` still spiked `50.31 -> 59.15 -> 94.39 -> 60.25 -> 96.68 MiB` (`+46.36 MiB`, `continued-growth`).
- **CDP `HeapProfiler.takeHeapSnapshot` retainers identified on live Chromium:**
  1. Main-thread `shared/raf-loop.ts` subscribers (`caves-lighting/boot.ts` + lazy `fauna/boot.ts`) + `@arcward/sim`'s `sharedRingContext(spec)` maintained two separate `RingContext` instances per `RingSpec` on the main thread, retaining duplicate `fineCarveCache` (`MAX_FINE_CARVE_BLOCKS = 2048`) + `subCache` (`MAX_SUB_LATTICES = 1024`) allocations (`~20-25 MiB` per `great` switch).
  2. `apps/web/src/audio/world-probe.worker.ts` constructed two separate `RingContext` instances per ring switch (`createWorldgenAcousticQueries` + `createWorldgenBuildersHallQueries`) and kept prior-ring entries in `hallCache`.
  3. `packages/worldgen/src/water/network/network.ts` (`MAX_CACHED = 32` full packed `ArrayBuffer`s per worker) and `packages/worldgen/src/features/sector.ts` (`MAX_CACHED_RINGS = 8`) retained cross-ring buffers across `A -> B -> A` switches in the 4 `worldgen` workers.
- **Phase 2 changes:**
  - `packages/sim/src/water/{state.ts,public.ts}` & `apps/web/src/fauna/boot.ts`: Exported `registerSharedRingContext(spec, ctx)` and registered `sharedMainRingContext(spec)` before `setRing(simWorld, ...)` so `fauna/boot.ts` + `simWorld` + `caves-lighting` share a single main-thread `RingContext`.
  - `apps/web/src/audio/{world-probe.ts,builders-hall.ts,world-probe.worker.ts}`: Added optional `existingCtx` parameter so `world-probe.worker.ts` constructs one `RingContext` per ring switch and clears `hallCache` on `ring` messages.
  - `packages/worldgen/src/water/fine/{carve.ts,sublattice.ts}`, `water/network/network.ts`, `features/sector.ts`: Bounded `MAX_FINE_CARVE_BLOCKS = 16`, `MAX_ROOT_GRIDS = 16`, `MAX_SUB_LATTICES = 128`, `packedWaterNetwork` `MAX_CACHED = 4`, and `ringSectorCache` `MAX_CACHED_RINGS = 2` (verified `L12 tile great warm = 1.02 ms` vs `4 ms` budget, `water network great = 0.6 ms` vs `50 ms` budget, zero benchmark regression in `terrain.bench.ts` / `water.bench.ts`).
  - Added regression tests in `packages/sim/src/water/water.test.ts` and `apps/web/src/audio/world-probe-worker.test.ts`.
- **Stage 2 live Metal 3 verification (`bench:attribution --feature caves-lighting --quality high --duration 4 --pairs 1 --residency-cycles 2 --host-class "apple-m3-pro-darwin-arm64"`, Chrome `159.0.8154.6`, Apple Metal 3, head `f3ff49cea`):**
  - **Overall residency classification:** **`high-water-plateau`** (`accept-within-budget`: *"Caves Lighting stays within hardware frame budget on tested scene and shows no continued residency growth across A->B->A switches"*).
  - **`Worker + WASM / UA Memory` (`ua-memory`):** `215,446,815` (`A0`, `205.47 MiB`) -> `245,363,929` (`B0`, `234.00 MiB`) -> `245,926,628` (`A1`, `234.53 MiB`) -> `220,242,955` (`B1`, `210.04 MiB`) -> `243,046,768` (`A2`, `231.79 MiB`); `stepDeltasA = [+30,479,813, -2,879,860]` (**`high-water-plateau`**, down from `+29.79 MiB` / `325.0 MB` `continued-growth`).
  - **`JS Heap Used` (Main Thread `performance.memory.usedJSHeapSize`):** `54,981,991` (`A0`, `52.43 MiB`) -> `58,973,808` (`B0`, `56.24 MiB`) -> `89,844,238` (`A1`, `85.68 MiB`) -> `58,277,071` (`B1`, `55.58 MiB`) -> `68,331,924` (`A2`, `65.17 MiB`); `stepDeltasA = [+34,862,247, -21,512,314]` (**`high-water-plateau`**, down from `96.68 MiB` `continued-growth`).
  - **`Network/Page Resource Entries`:** `250 -> 250` (`flat`); **`caves-lighting` steadyPlay Frame p50/p95:** `17.229 -> 17.237 ms` / `17.853 -> 17.867 ms` (`neutral`).
- **Stage 2 exact-head strict check (`env -u CI TURBO_FORCE=true pnpm check --strict`):** _Running on final pushed head._
