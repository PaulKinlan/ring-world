# 2026-12-15 — perf(render): slash & parallelize Stage-1 GPU pipeline compile barrier (#6555)

- **Author:** `[antigravity wave40-builder]`
- **Issue:** `#6555` (`Refs #5374`, `#5609`)
- **Branch:** `antigravity/perf-6555-stage1-pipeline-barrier` (branched from `origin/main@1e5e91e1e`, merged `origin/main@49ccce8e4`)

## Root Cause (Production Evidence, 48 h / 19 Sessions)

Across 18 of 19 real sessions, `boot.terrain_ready_ms` (emitted on the very first `genTile` completion in `apps/web/src/integration/worldgen-link.ts`) arrived `23–289 ms` (median `86.5 ms`) after `render.gpu_coalesced` (first frame with Stage-1 passes mounted), while mobile session `cd17bc52` took `4,449 ms` after `render.gpu_coalesced`. The remaining `89–99%` of `boot.terrain_ready_ms` (`0.5–42.8 s`, including `42,787 ms` on `cd17bc52`, `7.8–8.0 s` on `img-tec` phones, `3.0 s` on `qualcomm`, and `1.56 s` on desktop) elapsed before `TerrainPass` was mounted or received its `JobPool`.

`Renderer.#initPasses` awaited all 8 `STAGE1_DEFAULT_PASS_IDS` behind one `Promise.all` barrier containing **41 GPU pipelines** (`10` synchronous blocking `create*Pipeline` calls + `31` async, with serial `await` chains in `atmosphere-hifi` [5], `resolve` [2->2], and `createSharedColorPipelines` [1->1]).

## Changes

1. **Lazy baseline terrain pipelines & deferred rim-edge (`packages/render/src/terrain/pass.ts`, `rim-edge.ts`):**
   - `TerrainPass.init()` now compiles **only `terrain` (`fsM1`, `greater`)** eagerly (retaining `shader-f16 -> f32` fallback), down from 8 terrain pipelines + 3 `rim-edge` pipelines (`11 -> 1`).
   - `terrain.equal`, `terrain.surfaces`, `terrain.surfaces.equal`, `terrain.surfaces.far`, `terrain.surfaces.far.equal`, `terrain.prepass`, and `terrain.prepass.far` compile lazily via `createRenderPipelineAsync` (tracked in `#pendingSpecPromises`, guarded by `#initToken`, never retrying permanently rejected labels every frame) when `setSurfacesEnabled(true)` or `prepass()`/`prepassRan` arrives.
   - `prepass()` records `#prepassSkippedSeq` when returning early before `#prepassPipeline` is ready so `encode()` stays on `TERRAIN_DEPTH_GREATER` rather than `TERRAIN_DEPTH_EQUAL` against empty terrain depth on that frame.
   - `RimEdgeRenderer` adds `isVisibleAt(widthM, camU)`; `TerrainPass` kicks `rimEdge.init(device)` lazily in the background only once the camera enters rim visibility instead of awaiting it during `init()`.
2. **Parallelize `AtmosphereHifiPass` (`packages/render/src/atmosphere-hifi/pass.ts`):**
   - Replaced the 5 sequential `await compileCompute` calls (+ optional `initVolumetricPipeline`) with a single `Promise.all` after creating the shader modules.
3. **Single eager `HifiSkyPass` variant (`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`):**
   - Compiled only the initial inside-air sky variant (`initStarMode = windowBandPairCount(ring) > 0 ? 2 : 0`, `insideAir = true`) eagerly (`4 -> 1`); `#getPipeline` lazily builds the remaining star-mode and exosphere variants on demand.
4. **Async baseline `OverviewSkirtPass` (`packages/render/src/horizon-skirt/pipelines.ts`, `pass.ts`):**
   - Converted `createBaseSkirtPipelines` from 3 synchronous `createRenderPipeline` calls to `async` `Promise.all` using `createRenderPipelineAsync` when available, with `#initToken` fencing across the await and `f16 -> f32` fallback.
5. **Async `PostPass` compute pipelines (`packages/render/src/post/pipeline-init.ts`, `exposure.ts`, `bloom.ts`, `pass.ts`):**
   - Extracted sync/async compute-pipeline builders for `ExposureStage` (2 pipelines) and `BloomPyramid` (5 pipelines) into `pipeline-init.ts` (keeping `exposure.ts` and `bloom.ts` under their LOC caps).
   - Direct `new ExposureStage(device)` / `new BloomPyramid(device)` constructors stay synchronous for existing standalone callers/tests; `PostPass.init()` passes `deferPipelines = true` and awaits `Promise.all([exposure.initPipelines(), bloom.initPipelines()])` (0 synchronous `createComputePipeline` calls, `#initToken`-fenced).
6. **Parallelize `ResolvePass` & `createSharedColorPipelines` (`packages/render/src/resolve/pass.ts`, `packages/render/src/frame/hifi-hooks.ts`, `packages/render/src/water/pass.ts`):**
   - `ResolvePass.init()` compiles all 4 pipelines (`fsResolve`, `fsUpscale`, `csResolve`, `csUpscale`) in one `Promise.all` instead of `2 -> 2`.
   - `createSharedColorPipelines()` adds an opt-in `parallel = false` flag so `WaterPass.init()` (the sole Stage-1 caller) compiles its depthless and `depthReadOnly: true` underwater pipelines concurrently (`5` parallel async pipelines total in `WaterPass`), while Stage-2/opt-in callers retain their `#2080` sequential mid-init abort semantics.
7. **Stage-1A / Stage-1B decoupling & per-pass init telemetry (`packages/render/src/frame/boot-stages.ts`, `renderer.ts`):**
   - Kept `STAGE1_BOOT_PASS_IDS` and the single `default-passes` chunk intact (zero extra fetch).
   - Added `STAGE1B_DEFERRED_PASS_IDS` (`resolve`) and `partitionStage1Slots()` so Stage-1A (terrain + sky + water + post) mounts and invokes `onPasses` (handing `TerrainPass` its `JobPool` and registering `WaterPass` as `WaterTileTaker` on the very first `onPasses`) without waiting on `resolve` (TAA). `water` stays in Stage-1A because `apps/web/src/integration/worldgen-link.ts` only forwards `WaterTileTaker.upsertTile` from its `pool.submit` hook while `waterTakers.length > 0` (and does not replay already-resident tiles on subsequent `onPasses`, plus `suppressesFlatWater` and `needsHifiTargets` stay wired from Frame 1). `post` (now 7 parallel async compute pipelines, `0` sync) also stays in Stage-1A so Frame 1 uses metered exposure + filmic grade with zero exposure/grade pop and without shifting `ExposureStage`'s `adaptDownTauS` snap timing on `ref-into-the-ground` (see `#6591`).
   - Extended `Stage2BootScheduler` with ordered `queueDeferred(stage1b, stage2, ...)` so `whenPassesSettled()` and `captureOneShot()` wait for all of Stage-1A, Stage-1B, and Stage-2 in order.
   - Added `emitStageInitTelemetry()` emitting `render.stage1_init` (`{ stage, totalMs, passes }`) via `@arcward/obs` (zero `packages/core` changes).
   - Extracted `preloadPassSlots()` into `boot-stages.ts` to keep `renderer.ts` under its LOC cap.

## Pipeline Barrier Reduction (Default Bare `/` Boot)

- **Before (single Stage-1 barrier):** `41` pipelines (`10` sync blocking + `31` async, serial chains in `atmosphere-hifi` [5], `resolve` [2->2], `water` underwater [1->1]).
- **After (Stage-1A mount barrier):** `24` async pipelines (`0` sync blocking, `0` serial chains): `terrain` (`1`), `atmosphere-hifi` (`5` parallel), `hifi-sky` (`1`), `atmo-hifi-apply` (`2` parallel), `horizon-skirt` (`3` parallel), `water` (`5` parallel), `post` (`7` parallel). Stage-1B (`resolve` `4` async parallel) mounts right after Stage-1A without blocking `TerrainPass.setJobPool`. The remaining `13` pipelines (`terrain` other `7`, `rim-edge` `3`, `hifi-sky` other `3`) compile lazily on demand (`24 + 4 + 13 = 41`).

## Verification

- **Stage 1 (off-GPU, `0` Chromium):** `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`
  - Prior commit `d750247d7` (base `a544d1a3d`): `pnpm check passed on d750247d7 in 49 s` (`repo checks` `24/24` in `5.2 s`; affected `7/7` in `43.3 s`, `@arcward/render:test:node` `347/347` files / `2559/2559` tests, `@arcward/web:test:node` `470/470` files / `2838/2838` tests, `bundle-budget: passed`).
  - Part-1 review update: kept `water` in Stage-1A (`STAGE1B_DEFERRED_PASS_IDS = new Set(['resolve', 'post'])`) and updated `boot-stages.test.ts` so `water` is asserted in `onPassesHistory[0]` while `resolve` defers to Stage-1B; re-run exact-head Stage-1 receipt is recorded on `PR #6573`.
- **Stage 2 (Chromium / WebGPU):** Initial run on `8432621c9` (base `49ccce8e4`, `0` production-code delta vs Part-1 `5816d9766`) passed repo checks (`6.0 s`), affected `7/7` (`47.2 s`, `render` `347/2563`, `web` `471/2856`), `bundle-budget`, and `193/196` render browser files (`595/598` tests); 3 browser tests (`src/resolve/rebase.browser.test.ts`, `src/terrain/ocean-seam.browser.test.ts`, `src/terrain/surfaces-wiring.browser.test.ts`) captured before lazy async `terrain.prepass` / `terrain.surfaces*` baseline compilation settled and were updated with `await terrain.waitForPendingPipelines()`. On `419636c4f`, `pnpm check --strict` passed (`99 s`, `196/196` render browser files, `598/598` tests), while `@arcward/tool-bench test:browser` Run 1 hit `ref-into-the-ground` `22.44%` (Run 2 `17/17` passed, `0.09%`; standalone CLI `1200 ms` `0.01%`, `3000 ms` `7.26%`; filed `#6591`). To remove the exposure-adaptation snap shift and guarantee zero Frame-1 exposure/grade pop, `post` was moved back into Stage-1A (`STAGE1B_DEFERRED_PASS_IDS = new Set(['resolve'])`). Final exact-head Stage-1 and Stage-2 receipts are posted on `PR #6573`.
